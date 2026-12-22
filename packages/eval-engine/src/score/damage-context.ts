import type { Battle, ID, Pokemon } from '@pkmn/sim';
import { toId } from '@fulllifegames/replay-core';
import { damageHooks, FACT, type DamageHooks, type DamageModifiers, type Hook, type Seat, type Speaker } from './damage-hooks.ts';
import { typesNow } from './move-facts.ts';
import type { ExpectedHit, PairThreat } from './threat.ts';

type State = Record<string, unknown>;

export interface Voice { speaker: Speaker; holder: Body | null; state: State }

interface Part { marks: Voice[]; hooks: { voice: Voice; hook: Hook }[]; modifiers: Voice[]; user: number; foe: number; key: string }

export interface Body {
  mon: Pokemon;
  tera: string | undefined;
  abilityMuted: boolean;
  itemMuted: boolean;
  voices: Voice[];
  parts: Partial<Record<Seat, Part>>;
  beside: Body[] | null;
  factKeys: Map<number, string>;
  halves: { user?: string; foe?: string };
  aims?: string;
  raisesFirst?: boolean;
  meetsFirst?: boolean;
}

export interface FirstAnswer { share: number; guards: boolean; toll: number }

export interface Pair {
  user: Body;
  foe: Body;
  parts: Part[];
  suffix: string;
  question?: object;
  answers?: Map<string, DamageModifiers>;
  threat?: PairThreat;
  expected?: ExpectedHit;
  firsts?: Map<string, FirstAnswer | null>;
}

const SILENT: Part = { marks: [], hooks: [], modifiers: [], user: 0, foe: 0, key: '' };

export const holds = (ids: string | string[], id: string): boolean => (Array.isArray(ids) ? ids.some(name => toId(name) === id) : toId(ids) === id);
/** HP as classes: the key prints what the handler sees, and a full body reads below full, as after a first hit. */
export const HP_CLASS = { third: 4, half: 6, above: 11, of: 12 } as const;
export const hpClass = ({ hp, maxhp }: Pokemon): number => (hp * 3 <= maxhp ? HP_CLASS.third : hp * 2 <= maxhp ? HP_CLASS.half : HP_CLASS.above);
/** The simulator's grounding; its own hasType would run the Type event, which only Roost's one turn answers. */
export const isGrounded = ({ mon, abilityMuted, itemMuted }: Body): boolean => !!mon.isGrounded.call({
  battle: mon.battle, item: mon.item, volatiles: mon.volatiles, ignoringItem: () => itemMuted,
  hasType: (type: string) => typesNow(mon).includes(type), hasAbility: (ids: string | string[]) => !abilityMuted && holds(ids, mon.ability),
} as unknown as Pokemon);

// From Generation 5 the simulator reads a benched body as ability- and itemless: it is asked as entered.
function asEntered<T>(mon: Pokemon, ask: () => T): T {
  if (mon.isActive) return ask();
  mon.isActive = true;
  try {
    return ask();
  } finally {
    mon.isActive = false;
  }
}

const stands = (body: Pokemon | null): boolean => !!body && !body.fainted;

/** What one position says to the damage handlers, read once per static call or hint board; a Tera click is noticed. */
export class DamageContext {
  readonly battle: Battle;
  readonly hooks: DamageHooks;
  readonly weather: string;
  readonly terrain: string;
  private readonly fieldVoices: Voice[] = [];
  private readonly sky: string;
  private field: Part = SILENT;
  private version = -1;
  private readonly bodies = new Map<Pokemon, Body>();
  private readonly pairs = new Map<Pokemon, Map<Pokemon, Pair>>();

  constructor(battle: Battle) {
    this.battle = battle;
    this.hooks = damageHooks(battle.dex);
    const { field } = battle;
    this.weather = field.weather && field.effectiveWeather();
    this.terrain = field.terrain;
    this.sky = this.weather || this.terrain ? this.hooks.shortOf(`${this.weather}/${this.terrain}`) : '';
    if (this.weather) this.addField(field.getWeather(), field.weatherState);
    if (this.terrain) this.addField(field.getTerrain(), field.terrainState);
    for (const id in field.pseudoWeather) this.addField(battle.dex.conditions.getByID(id as ID), field.pseudoWeather[id]);
  }

  private addField(entry: object, state: object): void {
    const speaker = this.hooks.speakerOf(entry);
    if (speaker?.hooks.field.length) this.fieldVoices.push({ speaker, holder: null, state: state as State });
  }

  body(mon: Pokemon): Body {
    const known = this.bodies.get(mon);
    if (known && known.tera === mon.terastallized) return known;
    const { dex } = this.battle;
    const [abilityMuted, itemMuted] = asEntered(mon, () => [!!mon.ignoringAbility(), !!mon.item && !!mon.ignoringItem()]);
    const body: Body = { mon, tera: mon.terastallized, abilityMuted, itemMuted, voices: [], parts: {}, beside: null, factKeys: new Map(), halves: {} };
    const add = (entry: object, state: object): void => {
      const speaker = this.hooks.speakerOf(entry);
      if (speaker) body.voices.push({ speaker, holder: body, state: state as State });
    };
    if (!body.abilityMuted) add(dex.abilities.getByID(mon.ability), mon.abilityState);
    if (mon.item && !body.itemMuted) add(dex.items.getByID(mon.item), mon.itemState);
    for (const id in mon.volatiles) add(dex.conditions.getByID(id as ID), mon.volatiles[id]);
    this.bodies.set(mon, body);
    return body;
  }

  /** The living bodies beside one; a benched body takes the first free slot of its side, else the first. */
  beside(body: Body): Body[] {
    if (body.beside) return body.beside;
    const { active } = body.mon.side;
    const free = active.findIndex(other => !stands(other));
    const slot = body.mon.isActive ? active.indexOf(body.mon) : Math.max(free, 0);
    return body.beside = active.filter((other, index) => index !== slot && stands(other)).map(other => this.body(other));
  }

  private partOf(voices: readonly Voice[], seat: Seat): Part {
    let part = SILENT;
    let key = '';
    for (const voice of voices) {
      const { speaker, holder, state } = voice;
      const modifies = seat === 'user' && speaker.modifiesMove !== null;
      if (!speaker.hooks[seat].length && !speaker.marksMove && !modifies) continue;
      if (part === SILENT) part = { marks: [], hooks: [], modifiers: [], user: 0, foe: 0, key: '' };
      for (const hook of speaker.hooks[seat]) part.hooks.push({ voice, hook });
      if (speaker.marksMove) part.marks.push(voice);
      if (modifies) part.modifiers.push(voice);
      part.user |= speaker.reads.user;
      part.foe |= speaker.reads.foe;
      key += `;${speaker.entry.id}`;
      if (holder && (seat === 'userAlly' || seat === 'foeAlly')) key += `@${holder.mon.item}@${holder.mon.baseSpecies.id}`;
      for (const name of speaker.state) key += `,${name}=${String(state[name])}`;
    }
    if (part !== SILENT) part.key = this.hooks.shortOf(key);
    return part;
  }

  private part(body: Body, seat: 'user' | 'foe'): Part {
    return body.parts[seat] ??= this.partOf(body.voices, seat);
  }

  private besidePart(body: Body, seat: 'userAlly' | 'foeAlly'): Part {
    return body.parts[seat] ??= this.partOf(this.beside(body).flatMap(ally => ally.voices), seat);
  }

  private refresh(): void {
    this.version = this.hooks.version;
    this.pairs.clear();
    for (const body of this.bodies.values()) {
      body.parts = {};
      body.factKeys.clear();
    }
    this.field = this.fieldVoices.length ? this.partOf(this.fieldVoices, 'field') : SILENT;
  }

  pair(attacker: Pokemon, defender: Pokemon): Pair {
    if (this.version !== this.hooks.version) this.refresh();
    let row = this.pairs.get(attacker);
    if (!row) this.pairs.set(attacker, row = new Map());
    const known = row.get(defender);
    if (known && known.user.tera === attacker.terastallized && known.foe.tera === defender.terastallized) return known;
    const pair = this.readPair(this.body(attacker), this.body(defender));
    row.set(defender, pair);
    return pair;
  }

  withVolatile(pair: Pair, id: ID): Pair {
    const speaker = this.hooks.speakerOf(this.battle.dex.conditions.getByID(id));
    if (!speaker) return pair;
    const { user, foe } = pair;
    return { user, foe, suffix: '', parts: [...pair.parts, this.partOf([{ speaker, holder: user, state: {} }], 'user')] };
  }

  half(mon: Pokemon, seat: 'user' | 'foe', print: () => string): string {
    return this.body(mon).halves[seat] ??= this.hooks.shortOf(print());
  }

  /** The new terms of a pair's memo key: empty where no handler speaks in its hits. */
  suffix(attacker: Pokemon, defender: Pokemon): string {
    return this.pair(attacker, defender).suffix;
  }

  private readPair(user: Body, foe: Body): Pair {
    const parts = [this.part(user, 'user'), this.part(foe, 'foe'), this.besidePart(user, 'userAlly'), this.besidePart(foe, 'foeAlly'), this.field];
    const pair: Pair = { user, foe, parts, suffix: '' };
    if (!parts.some(part => part.hooks.length)) return pair;
    let [key, userReads, foeReads] = [`#${this.sky}`, 0, 0];
    for (const part of parts) {
      key += `.${part.key}`;
      userReads |= part.user;
      foeReads |= part.foe;
    }
    pair.suffix = `${key}.${this.bodyKey(user, userReads)}.${this.bodyKey(foe, foeReads)}`;
    return pair;
  }

  private bodyKey(body: Body, facts: number): string {
    let key = body.factKeys.get(facts);
    if (key === undefined) body.factKeys.set(facts, key = this.hooks.shortOf(this.printBody(body, facts)));
    return key;
  }

  private printBody(body: Body, facts: number): string {
    const { mon } = body;
    let key = `${mon.baseSpecies.id}${body.abilityMuted ? '-' : '+'}${body.itemMuted ? '-' : '+'}${facts}`;
    if (facts & FACT.hp) key += `/${hpClass(mon)}`;
    if (facts & FACT.status) key += `/${mon.status}`;
    if (facts & FACT.gender) key += `/${mon.gender}`;
    if (facts & FACT.transformed) key += `/${mon.transformed}`;
    if (facts & FACT.semiInvulnerable) key += `/${!!mon.isSemiInvulnerable()}`;
    if (facts & FACT.grounded) key += `/${isGrounded(body)}`;
    if (facts & FACT.allies) key += `/${this.beside(body).map(ally => (ally.abilityMuted ? '-' : ally.mon.ability)).join(',')}`;
    if (facts & FACT.volatiles) key += `/${this.hooks.volatiles.length}:${this.hooks.volatiles.filter(name => name in mon.volatiles).join(',')}`;
    return key;
  }
}
