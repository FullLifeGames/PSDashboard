import type { ActiveMove, Battle, BoostsTable, Pokemon } from '@pkmn/sim';
import { callHandler, only } from '../sim-ask/index.ts';
import { groundedIn, HP_CLASS, hpClass, type Body, type DamageContext, type Pair, type Voice } from './damage-context.ts';
import { FACT, SPEAKS, type DamageEvent, type HitEvent, type DamageModifiers, type Handler, type Speaker } from './damage-hooks.ts';
import { holds, isGrounded, typesNow } from './grounding.ts';
import type { Landed } from './move-facts.ts';

type DexMove = ReturnType<Battle['dex']['moves']['get']>;

const NONE: DamageModifiers = { power: 1, stat: 1, early: 1, late: 1 };
const RELAY = 40960;
const MEMO_PAIRS = 60_000;

interface Unspent { full: boolean; eats: boolean }

interface TypeAsks { silenced: () => boolean; own: (typeMod: number, type: string) => number; run: (typeMod: number, type: string) => number }
const CHART: TypeAsks = { silenced: () => false, own: typeMod => typeMod, run: typeMod => typeMod };

export function effectivenessOn({ mon, abilityMuted }: Body, move: object, full: boolean, { silenced, own, run }: TypeAsks = CHART): number {
  return mon.runEffectiveness.call({
    battle: {
      dex: mon.battle.dex, add: () => undefined, suppressingAbility: silenced,
      singleEvent: (...args: unknown[]) => own(args[6] as number, args[4] as string), runEvent: (...args: unknown[]) => run(args[4] as number, args[2] as string),
    },
    hp: full ? 2 : 1, maxhp: 2, species: mon.species, terastallized: mon.terastallized, abilityState: {}, getTypes: () => typesNow(mon),
    hasAbility: (name: string) => !abilityMuted && holds(name, mon.ability), runImmunity: () => true,
  } as unknown as Pokemon, move as ActiveMove);
}

/** One hit put to the handlers of a pair; with `unspent` the hit is the first the foe takes. */
export class Question {
  private readonly context: DamageContext;
  private readonly pair: Pair;
  private readonly bodies = new Map<Body, object>();
  private readonly selves = new Map<Voice, object>();
  private readonly user: object;
  private readonly foe: object;
  private speaker: Speaker | null = null;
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

  private get parts() {
    return this.context.partsOf(this.pair);
  }

  get active(): ActiveMove {
    return this.move;
  }

  about(move: DexMove, use: Landed, typeMod: number): this {
    this.typeMod = typeMod;
    this.move = this.moveOf(move, use, this.parts[0].modifiers);
    for (const part of this.parts) {
      for (const voice of part.marks) this.ask(voice, voice.speaker.marksMove!, null, [this.foe, this.user, this.move]);
    }
    return this;
  }

  // A handler that throws leaves no half-written move: the copy is made again without it.
  private moveOf(move: DexMove, use: Landed, modifiers: readonly Voice[]): ActiveMove {
    const active = Object.assign(Object.create(move) as ActiveMove, { type: use.type, category: use.category, basePower: use.basePower });
    // A future move lands as a hit of its own, which its target's types stop (`moveData` of Future Sight's onTry).
    if (move.flags.futuremove) active.ignoreImmunity = false;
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
    const { battle, hooks } = this.context;
    const effectState = new Proxy({}, {
      get: (_target, name) => {
        if (name === 'target' && holder) return this.standIn(holder);
        const value = state[String(name)];
        if (typeof value === 'object' && value !== null) throw new Error(`the handler reads the state ${String(name)}`);
        hooks.learnState(speaker, String(name));
        return value;
      },
    });
    const frame = () => this.event;
    return only({
      gen: battle.gen, dex: battle.dex, effect: speaker.entry, effectState, field: this.field(), get event() { return frame(); },
      modify: battle.modify, trunc: battle.trunc, chainModify: battle.chainModify, getAllActive: () => this.everyone(), heal: () => 1, boost: () => true,
      activePokemon: this.user, activeTarget: this.foe,
    });
  }

  private field(): object {
    const { battle, hooks, weather, terrain } = this.context;
    return only({
      isWeather: (ids: string | string[]) => holds(ids, weather), isTerrain: (ids: string | string[]) => holds(ids, terrain),
      effectiveWeather: () => weather,
      getPseudoWeather: (id: string) => {
        hooks.learnRoom(id);
        return battle.field.getPseudoWeather(id);
      },
    });
  }

  // The hit's own move has no key term for a fact of its own: its handler may read none.
  private learn(seat: 'user' | 'foe', fact: number): void {
    if (!this.speaker) throw new Error('the move reads a fact the key does not print');
    this.context.hooks.learnFact(this.speaker, seat, fact);
  }

  private everyone(): object[] {
    const { user, foe } = this.pair;
    this.learn('user', FACT.allies);
    this.learn('foe', FACT.allies);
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
        hasItem, battle: { effect: this.speaker?.entry, field: { effectiveWeather: () => this.context.weather }, activePokemon: this.user },
      } as unknown as Pokemon),
    };
  }

  private withFacts(fields: object, body: Body): object {
    const { mon } = body;
    const seat = body === this.pair.user ? 'user' : body === this.pair.foe ? 'foe' : null;
    if (!seat) return fields;
    const { hooks } = this.context;
    const read = <T>(fact: number, value: () => T) => (): T => {
      this.learn(seat, fact);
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
      isGrounded: read(FACT.grounded, () => groundedIn(body).plain),
      allies: read(FACT.allies, () => this.context.beside(body).map(ally => this.standIn(ally))),
      maxhp: HP_CLASS.of,
      baseMaxhp: HP_CLASS.of,
      addVolatile: () => true,
      getTypes: () => [...typesNow(mon)],
      runEffectiveness: () => this.typeModAt(false),
      runImmunity: (source: ActiveMove | string) => this.reaches(source),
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

  private relayed(event: HitEvent, start: unknown, argsOf: (relay: unknown) => unknown[], frame: { modifier: number } = { modifier: 1 }, of?: Body): unknown {
    const asked = this.parts.flatMap(part => part.hooks.filter(({ voice, hook }) => hook.event === event && (!of || hook.any || voice.holder === of)));
    if (asked.length > 1) asked.sort((a, b) => b.hook.priority - a.hook.priority);
    let relay = start;
    for (const { voice, hook } of asked) {
      if (this.suppressed(voice)) continue;
      const before = frame.modifier;
      const answer = this.ask(voice, hook.handler, frame, argsOf(relay));
      if (!answer.ok) frame.modifier = before;
      if (!answer.ok || answer.value === undefined) continue;
      relay = answer.value;
      if (!relay || event === 'WeatherModifyDamage') break;
    }
    return relay;
  }

  factor(event: DamageEvent, start = RELAY, modifier = 1): number {
    const [target, source] = event === 'ModifyDef' || event === 'ModifySpD' ? [this.foe, this.user] : [this.user, this.foe];
    const frame = { id: event, target, source, effect: this.move, modifier };
    const relay = this.relayed(event, start, value => [value, target, source, this.move], frame);
    return typeof relay === 'number' ? relay * frame.modifier / (start * modifier) : 0;
  }

  stages(seat: 'user' | 'foe', boosts: Readonly<BoostsTable>): BoostsTable {
    const body = this.pair[seat];
    return this.relayed('ModifyBoost', { ...boosts }, relay => [relay, this.standIn(body)], undefined, body) as BoostsTable;
  }

  lands(): boolean {
    return !!this.relayed('TryHit', true, () => [this.foe, this.user, this.move]) && this.reaches(this.move);
  }

  private reaches(source: ActiveMove | string): boolean {
    const { mon } = this.pair.foe;
    return !!mon.runImmunity.call({
      battle: { dex: this.context.battle.dex, runEvent: (_event: string, _target: unknown, type: string) => this.relayed('NegateImmunity', true, () => [this.foe, type]) },
      getTypes: () => typesNow(mon), isGrounded: (negateImmunity: boolean) => this.foeGrounded(negateImmunity),
    } as unknown as Pokemon, source);
  }

  private foeGrounded(negateImmunity: boolean): boolean {
    return isGrounded(this.pair.foe, { silenced: this.foeSilenced(), negateImmunity, struck: !this.unspent });
  }

  private foeSilenced(): boolean {
    const { foe } = this.pair;
    return this.silences(this.context.battle.dex.abilities.getByID(foe.mon.ability), foe);
  }

  typeModAt(full: boolean): number {
    return effectivenessOn(this.pair.foe, this.move, full, {
      silenced: () => this.foeSilenced(),
      own: (typeMod, type) => this.ownEffectiveness(typeMod, type),
      run: (typeMod, type) => Number(this.relayed('Effectiveness', typeMod, relay => [relay, this.foe, type, this.move])),
    });
  }

  private ownEffectiveness(typeMod: number, type: string): number {
    const { onEffectiveness } = this.move as { onEffectiveness?: unknown };
    if (typeof onEffectiveness !== 'function') return typeMod;
    this.speaker = null;
    const { gen, dex } = this.context.battle;
    const answer = callHandler(onEffectiveness as Handler, only({ gen, dex, field: this.field() }), [typeMod, this.foe, type, this.move]);
    return answer.ok && typeof answer.value === 'number' ? answer.value : typeMod;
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

const bodyId = (body: Body): string => {
  const { species, types, terastallized, ability, item } = body.mon;
  return body.id ??= `${species.id}:${types.join('/')}:${terastallized ?? ''}:${ability}:${item}`;
};

export const pairId = (pair: Pair): string => pair.id ??= `${bodyId(pair.user)}>${bodyId(pair.foe)}${pair.suffix}`;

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

export function damageModifiers(
  context: DamageContext, attacker: Pokemon, defender: Pokemon, move: DexMove, use: Landed, defense: string, typeMod: number,
): DamageModifiers {
  const pair = context.pair(attacker, defender);
  if (!(pair.speaks & SPEAKS.damage)) return NONE;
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
