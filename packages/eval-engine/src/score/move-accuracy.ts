import type { ActiveMove, Battle, Pokemon } from '@pkmn/sim';
import { callHandler, only } from '../sim-ask/index.ts';
import { DamageContext, type Body } from './damage-context.ts';
import { holds } from './grounding.ts';
import type { Handler } from './damage-hooks.ts';
import { Question } from './damage-modifiers.ts';
import { landedOrCatalog } from './move-facts.ts';

type DexMove = ReturnType<Battle['dex']['moves']['get']>;
type AccuracyEvent = 'ModifyAccuracy' | 'Accuracy';
type Seat = 'user' | 'foe' | 'beside' | 'field';

interface Entry { id: string; effectType?: string; flags?: { breakable?: 1 } }
interface Hook { event: AccuracyEvent; prefix: string; priority: number; handler: Handler }
interface Voice { entry: Entry; hook: Hook; holder: Body | null; state: Record<string, unknown> }

const HOOK = /^on(Any|Ally|Foe|Source)?(ModifyAccuracy|Accuracy)$/;
const SEATS: Readonly<Record<string, readonly Seat[]>> = { '': ['foe', 'field'], Any: ['user', 'foe', 'beside'], Source: ['user'], Foe: ['user'], Ally: ['foe'] };
const hooksOf = new WeakMap<object, readonly Hook[]>();

function readHooks(entry: object): readonly Hook[] {
  let hooks = hooksOf.get(entry);
  if (!hooks) {
    const fields = entry as Record<string, unknown>;
    hooks = Object.keys(fields).flatMap(name => {
      const match = HOOK.exec(name);
      return match && typeof fields[name] === 'function'
        ? [{ event: match[2] as AccuracyEvent, prefix: match[1] ?? '', priority: Number(fields[`${name}Priority`] ?? 0), handler: fields[name] as Handler }] : [];
    });
    hooksOf.set(entry, hooks);
  }
  return hooks;
}

function voicesOf(context: DamageContext, user: Body, foe: Body): Voice[] {
  const { battle } = context;
  const { dex, field } = battle;
  const voices: Voice[] = [];
  const add = (entry: object, seat: Seat, holder: Body | null, state: object): void => {
    for (const hook of readHooks(entry)) if (SEATS[hook.prefix].includes(seat)) voices.push({ entry: entry as Entry, hook, holder, state: state as Record<string, unknown> });
  };
  const addBody = (body: Body, seat: Seat): void => {
    const { mon } = body;
    if (!body.abilityMuted) add(dex.abilities.getByID(mon.ability), seat, body, mon.abilityState);
    if (mon.item && !body.itemMuted) add(dex.items.getByID(mon.item), seat, body, mon.itemState);
    for (const id in mon.volatiles) add(dex.conditions.get(id), seat, body, mon.volatiles[id]);
  };
  addBody(user, 'user');
  addBody(foe, 'foe');
  for (const body of [...context.beside(user), ...context.beside(foe)]) addBody(body, 'beside');
  for (const id in field.pseudoWeather) add(dex.conditions.get(id), 'field', null, field.pseudoWeather[id]);
  return voices;
}

class Asked {
  private readonly bodies = new Map<Pokemon, object>();
  private readonly context: DamageContext;
  private readonly weather: string;

  constructor(context: DamageContext, weather: string) {
    this.context = context;
    this.weather = weather;
  }

  standIn(body: Body): object {
    const { mon } = body;
    let known = this.bodies.get(mon);
    if (!known) {
      const volatiles = new Proxy({}, { get: (_target, name) => (String(name) in mon.volatiles ? only({}) : undefined) });
      known = only({
        volatiles, removeVolatile: () => true, isAlly: (other: object) => [...this.bodies].some(([one, standIn]) => standIn === other && one.side === mon.side),
        effectiveWeather: () => mon.effectiveWeather.call({
          hasItem: (ids: string | string[]) => !body.itemMuted && holds(ids, mon.item),
          battle: { field: { effectiveWeather: () => this.weather } },
        } as unknown as Pokemon),
      });
      this.bodies.set(mon, known);
    }
    return known;
  }

  self(voice: Voice | null, event: { modifier: number }): object {
    const { battle } = this.context;
    const held = (mon: unknown): object | undefined => this.bodies.get(mon as Pokemon);
    const effectState = voice ? { target: voice.holder && this.standIn(voice.holder), source: held(voice.state.source) } : {};
    return only({
      gen: battle.gen, dex: battle.dex, event, effectState: only(effectState), chainModify: battle.chainModify, trunc: battle.trunc, modify: battle.modify,
      field: only({ isWeather: (ids: string | string[]) => holds(ids, this.weather), effectiveWeather: () => this.weather }),
    });
  }
}

/** `true` where no roll is made, which no stage changes; else the rolled chance, above 1 where a handler lifts it. */
export type Accuracy = number | true;

const ROLLED_IN_GEN_1_AND_2 = 255;

const dexAccuracy = ({ accuracy }: DexMove): Accuracy => accuracy === true || accuracy / 100;

function unsilenced(context: DamageContext, attacker: Pokemon, defender: Pokemon, move: DexMove): Voice[] {
  const voices = voicesOf(context, context.body(attacker), context.body(defender));
  if (!voices.some(({ entry }) => entry.flags?.breakable)) return voices;
  const question = new Question(context, context.pair(attacker, defender)).about(move, move, 0);
  return voices.filter(({ entry, holder }) => !holder || !question.silences(entry, holder));
}

export function accuracyAtUse(context: DamageContext, attacker: Pokemon, defender: Pokemon, move: DexMove, weather = context.weather): Accuracy {
  const own = (move as { onModifyMove?: Handler }).onModifyMove;
  const voices = unsilenced(context, attacker, defender, move);
  if (move.ohko || (!voices.length && (!own || move.accuracy === true))) return dexAccuracy(move);
  const { battle } = context;
  const asked = new Asked(context, weather);
  const [source, target] = [attacker, defender].map(mon => asked.standIn(context.body(mon)));
  const { type, category } = landedOrCatalog(attacker, defender, move, battle);
  const active = Object.assign(Object.create(move) as ActiveMove, { type, category, flags: { ...move.flags } });
  if (own) callHandler(own, asked.self(null, { modifier: 1 }), [active, source, target]);
  const whole = battle.gen < 3 ? ROLLED_IN_GEN_1_AND_2 : 100;
  let accuracy: unknown = active.accuracy === true || Math.floor(active.accuracy * whole / 100);
  for (const event of ['ModifyAccuracy', 'Accuracy'] as const) accuracy = relayed(battle, asked, voices, event, accuracy, [target, source, active]);
  return accuracy === true || Number(accuracy) / whole;
}

export const landingChance = (context: DamageContext, attacker: Pokemon, defender: Pokemon, move: DexMove): number =>
  Math.min(1, Number(accuracyAtUse(context, attacker, defender, move)));

function relayed(battle: Battle, asked: Asked, voices: readonly Voice[], event: AccuracyEvent, start: unknown, args: [object, object, ActiveMove]): unknown {
  const frame = { modifier: 1 };
  let relay = start;
  for (const voice of voices.filter(({ hook }) => hook.event === event).sort((a, b) => b.hook.priority - a.hook.priority)) {
    const answer = callHandler(voice.hook.handler, asked.self(voice, frame), [relay, ...args]);
    if (!answer.ok || answer.value === undefined) continue;
    relay = answer.value;
    if (!relay) break;
  }
  return typeof relay === 'number' && Number.isInteger(relay) ? battle.modify(relay, frame.modifier) : relay;
}
