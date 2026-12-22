import type { ActiveMove, Battle, Pokemon } from '@pkmn/sim';
import { callHandler, only } from '../sim-ask/index.ts';
import { holds, HP_CLASS, hpClass, isGrounded, type Body, type DamageContext, type Pair, type Voice } from './damage-context.ts';
import { FACT, type DamageEvent, type DamageModifiers, type Handler, type Speaker } from './damage-hooks.ts';
import { typesNow, type Landed } from './move-facts.ts';

type DexMove = ReturnType<Battle['dex']['moves']['get']>;

const NONE: DamageModifiers = { power: 1, stat: 1, early: 1, late: 1 };
const RELAY = 40960;
const MEMO_PAIRS = 60_000;

interface Unspent { full: boolean; eats: boolean }

/** One hit put to the handlers of a pair; with `unspent` the hit is the first the foe takes. */
export class Question {
  private readonly context: DamageContext;
  private readonly pair: Pair;
  private readonly bodies = new Map<Body, object>();
  private readonly selves = new Map<Voice, object>();
  private readonly user: object;
  private readonly foe: object;
  private speaker!: Speaker;
  private event: { modifier: number } | null = null;
  private typeMod = 0;
  private move!: ActiveMove;
  private readonly unspent: Unspent | null;

  constructor(context: DamageContext, pair: Pair, unspent: Unspent | null = null) {
    this.unspent = unspent;
    this.context = context;
    this.pair = pair;
    this.user = this.standIn(pair.user);
    this.foe = this.standIn(pair.foe);
  }

  get active(): ActiveMove {
    return this.move;
  }

  about(move: DexMove, use: Landed, typeMod: number): this {
    this.typeMod = typeMod;
    this.move = this.moveOf(move, use, this.pair.parts[0].modifiers);
    for (const part of this.pair.parts) {
      for (const voice of part.marks) this.ask(voice, voice.speaker.marksMove!, null, [this.foe, this.user, this.move]);
    }
    return this;
  }

  // A handler that throws leaves no half-written move: the copy is made again without it.
  private moveOf(move: DexMove, use: Landed, modifiers: readonly Voice[]): ActiveMove {
    const active = Object.assign(Object.create(move) as ActiveMove, { type: use.type, category: use.category, basePower: use.basePower });
    if (!modifiers.length) return active;
    active.flags = { ...move.flags };
    if (move.secondaries) active.secondaries = move.secondaries.map(secondary => ({ ...secondary }));
    if (typeof move.ignoreImmunity === 'object') active.ignoreImmunity = { ...move.ignoreImmunity };
    for (const voice of modifiers) {
      if (!this.ask(voice, voice.speaker.modifiesMove!, null, [active, this.user, this.foe]).ok) return this.moveOf(move, use, modifiers.filter(other => other !== voice));
    }
    return active;
  }

  private ask(voice: Voice, handler: Handler, event: { modifier: number } | null, args: unknown[]) {
    this.speaker = voice.speaker;
    this.event = event;
    let self = this.selves.get(voice);
    if (!self) this.selves.set(voice, self = this.selfOf(voice));
    return callHandler(handler, self, args);
  }

  private selfOf({ speaker, holder, state }: Voice): object {
    const { battle, hooks, weather, terrain } = this.context;
    const effectState = new Proxy({}, {
      get: (_target, name) => {
        if (name === 'target' && holder) return this.standIn(holder);
        const value = state[String(name)];
        if (typeof value === 'object' && value !== null) throw new Error(`the handler reads the state ${String(name)}`);
        hooks.learnState(speaker, String(name));
        return value;
      },
    });
    const field = only({
      isWeather: (ids: string | string[]) => holds(ids, weather), isTerrain: (ids: string | string[]) => holds(ids, terrain),
      effectiveWeather: () => weather,
    });
    const frame = () => this.event;
    return only({
      gen: battle.gen, dex: battle.dex, effect: speaker.entry, effectState, field, get event() { return frame(); },
      modify: battle.modify, trunc: battle.trunc, chainModify: battle.chainModify, getAllActive: () => this.everyone(),
    });
  }

  private everyone(): object[] {
    const { user, foe } = this.pair;
    this.context.hooks.learnFact(this.speaker, 'user', FACT.allies);
    this.context.hooks.learnFact(this.speaker, 'foe', FACT.allies);
    return [user, ...this.context.beside(user), foe, ...this.context.beside(foe)].map(body => this.standIn(body));
  }

  private standIn(body: Body): object {
    let known = this.bodies.get(body);
    if (!known) this.bodies.set(body, known = only(this.withFacts(this.anyBody(body), body)));
    return known;
  }

  private anyBody(body: Body) {
    const { mon } = body;
    const hasItem = (ids: string | string[]) => !body.itemMuted && holds(ids, mon.item);
    return {
      isActive: true, fainted: false, species: mon.species, baseSpecies: mon.baseSpecies, hasItem,
      hasAbility: (ids: string | string[]) => !body.abilityMuted && holds(ids, mon.ability),
      ignoringAbility: () => body.abilityMuted,
      isAlly: (other: object) => [...this.bodies].some(([one, standIn]) => standIn === other && one.mon.side === mon.side),
      effectiveWeather: () => mon.effectiveWeather.call({
        hasItem, battle: { effect: this.speaker.entry, field: { effectiveWeather: () => this.context.weather }, activePokemon: this.user },
      } as unknown as Pokemon),
    };
  }

  private withFacts(fields: object, body: Body): object {
    const { mon } = body;
    const seat = body === this.pair.user ? 'user' : body === this.pair.foe ? 'foe' : null;
    if (!seat) return fields;
    const { hooks } = this.context;
    const read = <T>(fact: number, value: () => T) => (): T => {
      hooks.learnFact(this.speaker, seat, fact);
      return value();
    };
    const volatiles = new Proxy({}, {
      get: (_target, name) => {
        hooks.learnVolatile(String(name));
        return String(name) in mon.volatiles ? only({}) : undefined;
      },
    });
    Object.assign(fields, {
      hasType: (type: string) => typesNow(mon).includes(type),
      getMoveHitData: () => ({ crit: false, typeMod: this.typeMod }),
      isSemiInvulnerable: read(FACT.semiInvulnerable, () => !!mon.isSemiInvulnerable()),
      isGrounded: read(FACT.grounded, () => isGrounded(body)),
      allies: read(FACT.allies, () => this.context.beside(body).map(ally => this.standIn(ally))),
      maxhp: HP_CLASS.of,
    });
    if (seat === 'foe' && this.unspent) Object.assign(fields, this.eater(body, this.unspent.eats));
    return Object.defineProperties(fields, {
      hp: { get: read(FACT.hp, () => (seat === 'foe' && this.unspent?.full ? HP_CLASS.of : hpClass(mon))) },
      status: { get: read(FACT.status, () => mon.status) },
      gender: { get: read(FACT.gender, () => mon.gender) },
      transformed: { get: read(FACT.transformed, () => mon.transformed) },
      volatiles: { get: read(FACT.volatiles, () => volatiles) },
    });
  }

  private eater(body: Body, eats: boolean): object {
    const { dex } = this.context.battle;
    const onEatItem = body.abilityMuted ? undefined : (dex.abilities.getByID(body.mon.ability) as { onEatItem?: unknown }).onEatItem;
    return {
      abilityState: {},
      eatItem: () => {
        if (eats && typeof onEatItem === 'function') callHandler(onEatItem as Handler, only({}), [dex.items.getByID(body.mon.item), this.standIn(body)]);
        return eats;
      },
    };
  }

  factor(event: DamageEvent, start = RELAY, modifier = 1): number {
    const asked = this.pair.parts.flatMap(part => part.hooks.filter(({ hook }) => hook.event === event));
    if (!asked.length) return 1;
    asked.sort((a, b) => b.hook.priority - a.hook.priority);
    const [target, source] = event === 'ModifyDef' || event === 'ModifySpD' ? [this.foe, this.user] : [this.user, this.foe];
    const frame = { id: event, target, source, effect: this.move, modifier };
    let relay: unknown = start;
    for (const { voice, hook } of asked) {
      if (this.suppressed(voice)) continue;
      const before = frame.modifier;
      const answer = this.ask(voice, hook.handler, frame, [relay, target, source, this.move]);
      if (!answer.ok) frame.modifier = before;
      if (!answer.ok || answer.value === undefined) continue;
      relay = answer.value;
      if (!relay || event === 'WeatherModifyDamage') break;
    }
    return typeof relay === 'number' ? relay * frame.modifier / (start * modifier) : 0;
  }

  private suppressed({ speaker, holder }: Voice): boolean {
    return !!holder && speaker.entry.effectType === 'Ability' && this.silences(speaker.entry, holder);
  }

  silences(ability: { flags?: { breakable?: 1 } } | null, holder: Body): boolean {
    if (!ability?.flags?.breakable || !this.move.ignoreAbility) return false;
    const { battle } = this.context;
    const self = { activePokemon: this.user, activeMove: this.move, gen: battle.gen };
    return !!battle.suppressingAbility.call(self as unknown as Battle, this.standIn(holder) as Pokemon);
  }
}

const bodyId = ({ species, types, terastallized, ability, item }: Pokemon): string => `${species.id}:${types.join('/')}:${terastallized ?? ''}:${ability}:${item}`;

export const pairId = (pair: Pair): string => `${bodyId(pair.user.mon)}>${bodyId(pair.foe.mon)}${pair.suffix}`;

function answersOf(context: DamageContext, pair: Pair): Map<string, DamageModifiers> {
  const { answers } = context.hooks;
  const key = pairId(pair);
  let held = answers.get(key);
  if (!held) {
    if (answers.size >= MEMO_PAIRS) answers.clear();
    answers.set(key, held = new Map<string, DamageModifiers>());
  }
  return held;
}

export function modifiersOf(question: Question, gen: number, use: Landed, defense: string): DamageModifiers {
  const attack = question.factor(use.category === 'Physical' ? 'ModifyAtk' : 'ModifySpA');
  const old = gen === 3 || gen === 4;
  return {
    power: question.factor('BasePower', use.basePower, use.powerMult ?? 1),
    stat: attack / question.factor(defense === 'def' ? 'ModifyDef' : 'ModifySpD'),
    early: old ? question.factor('ModifyDamagePhase1') * question.factor('WeatherModifyDamage') : 1,
    late: question.factor(old ? 'ModifyDamagePhase2' : 'WeatherModifyDamage') * question.factor('ModifyDamage'),
  };
}

/** The modifiers of one hit, asked of the Dex handlers and kept for the life of the worker. */
export function damageModifiers(
  context: DamageContext, attacker: Pokemon, defender: Pokemon, move: DexMove, use: Landed, defense: string, typeMod: number,
): DamageModifiers {
  const pair = context.pair(attacker, defender);
  if (!pair.suffix) return NONE;
  const answers = pair.answers ??= answersOf(context, pair);
  const key = `${move.id}/${use.type}/${use.category}/${use.basePower}/${use.powerMult ?? 1}`;
  let known = answers.get(key);
  if (!known) {
    const { version } = context.hooks;
    known = modifiersOf(((pair.question ??= new Question(context, pair)) as Question).about(move, use, typeMod), context.battle.gen, use, defense);
    // An answer that learned a fact belongs under the key that prints it, which the next question builds.
    if (context.hooks.version === version) answers.set(key, known);
  }
  return known;
}
