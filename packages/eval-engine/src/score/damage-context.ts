import type { Battle, ID, Pokemon, StatIDExceptHP } from '@pkmn/sim';
import { damageHooks, FACT, SPEAKS, type DamageHooks, type DamageModifiers, type Hook, type Seat, type Speaker } from './damage-hooks.ts';
import { goesWithHit, isGrounded, mutedOf, type Muted } from './grounding.ts';
import type { ExpectedHit, PairThreat } from './threat.ts';

type State = Record<string, unknown>;

export interface Voice { speaker: Speaker; holder: Body | null; state: State }

interface Part { speaks: number; marks: Voice[]; hooks: { voice: Voice; hook: Hook }[]; modifiers: Voice[]; user: number; foe: number; key: string }

/** Grounded with its item, and against a hit once a first one has taken it: plain, and with the ability silenced. */
export interface Grounded { plain: boolean; silenced: boolean; struck: boolean; struckSilenced: boolean }

export interface Body extends Muted {
  tera: string | undefined;
  grounded?: Grounded;
  voices: Voice[];
  parts: Partial<Record<Seat, Part>>;
  beside: Body[] | null;
  factKeys: Map<number, string>;
  halves: { user?: string; foe?: string };
  priorities?: Map<string, number>;
  aims?: string;
  raisesFirst?: boolean;
  meetsFirst?: boolean;
}

export interface FirstAnswer { share: number; guards: boolean; toll: number }

export interface Pair {
  user: Body;
  foe: Body;
  parts: Part[];
  speaks: number;
  suffix: string;
  id?: string;
  question?: object;
  answers?: Map<string, DamageModifiers>;
  typeMods?: Map<string, number | null>;
  threat?: PairThreat;
  expected?: ExpectedHit;
  now?: Map<string, number>;
  firsts?: Map<string, FirstAnswer | null>;
}

const SILENT: Part = { speaks: 0, marks: [], hooks: [], modifiers: [], user: 0, foe: 0, key: '' };

/** HP as classes: the key prints what the handler sees, and a full body reads below full, as after a first hit. */
export const HP_CLASS = { third: 4, half: 6, above: 11, of: 12 } as const;
export const hpClass = ({ hp, maxhp }: Pokemon): number => (hp * 3 <= maxhp ? HP_CLASS.third : hp * 2 <= maxhp ? HP_CLASS.half : HP_CLASS.above);
export function groundedIn(body: Body): Grounded {
  if (!body.grounded) {
    const plain = isGrounded(body);
    const silenced = plain || isGrounded(body, { silenced: true });
    const goes = !silenced && goesWithHit(body.mon);
    const struck = goes ? isGrounded(body, { struck: true }) : plain;
    body.grounded = { plain, silenced, struck, struckSilenced: goes ? struck || isGrounded(body, { silenced: true, struck: true }) : silenced };
  }
  return body.grounded;
}

export const heldUp = (body: Body): boolean => {
  const { plain, silenced, struck, struckSilenced } = groundedIn(body);
  return plain !== struck || silenced !== struckSilenced;
};

const stands = (body: Pokemon | null): boolean => !!body && !body.fainted;

/** What one position says to the damage handlers, read once per static call or hint board; a Tera click is noticed. */
export class DamageContext {
  readonly battle: Battle;
  readonly hooks: DamageHooks;
  readonly weather: string;
  readonly terrain: string;
  private readonly fieldVoices: Voice[] = [];
  private readonly rooms: boolean;
  private sky = '';
  private field: Part = SILENT;
  private readonly swapped = new Map<string, StatIDExceptHP>();
  private version = -1;
  private readonly bodies = new Map<Pokemon, Body>();
  private readonly pairs = new Map<Pokemon, Map<Pokemon, Pair>>();

  constructor(battle: Battle) {
    this.battle = battle;
    this.hooks = damageHooks(battle.dex);
    const { field } = battle;
    this.weather = field.weather && field.effectiveWeather();
    this.terrain = field.terrain;
    if (this.weather) this.addField(field.getWeather(), field.weatherState);
    if (this.terrain) this.addField(field.getTerrain(), field.terrainState);
    this.rooms = Object.keys(field.pseudoWeather).length > 0;
    for (const id in field.pseudoWeather) this.addField(battle.dex.conditions.getByID(id as ID), field.pseudoWeather[id]);
  }

  /** The stat a body defends or attacks with while the rooms stand: Wonder Room trades the two defences. */
  stat(mon: Pokemon, name: StatIDExceptHP): number {
    return mon.storedStats[this.rooms ? this.inRoom(mon, name) : name];
  }

  private inRoom(mon: Pokemon, name: StatIDExceptHP): StatIDExceptHP {
    let read = this.swapped.get(name);
    if (!read) {
      const storedStats = { atk: 1, def: 2, spa: 3, spd: 4, spe: 5 };
      const { battle: { field } } = this;
      const taken = mon.calculateStat.call({ storedStats, battle: { field, runEvent: (...args: unknown[]) => args[4], modify: (value: number) => value } } as unknown as Pokemon, name, 0);
      this.swapped.set(name, read = (Object.keys(storedStats) as StatIDExceptHP[]).find(stat => storedStats[stat] === taken) ?? name);
    }
    return read;
  }

  private addField(entry: object, state: object): void {
    const speaker = this.hooks.speakerOf(entry);
    if (speaker?.hooks.field.length) this.fieldVoices.push({ speaker, holder: null, state: state as State });
  }

  body(mon: Pokemon): Body {
    const known = this.bodies.get(mon);
    if (known && known.tera === mon.terastallized) return known;
    const { dex } = this.battle;
    const body: Body = { ...mutedOf(mon), tera: mon.terastallized, voices: [], parts: {}, beside: null, factKeys: new Map(), halves: {} };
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
      if (part === SILENT) part = { speaks: 0, marks: [], hooks: [], modifiers: [], user: 0, foe: 0, key: '' };
      for (const hook of speaker.hooks[seat]) {
        part.hooks.push({ voice, hook });
        part.speaks |= hook.speaks;
      }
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
    const rooms = this.rooms && this.hooks.rooms.filter(id => id in this.battle.field.pseudoWeather).join();
    this.sky = this.weather || this.terrain || rooms ? this.hooks.shortOf(`${this.weather}/${this.terrain}/${rooms}`) : '';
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
    return { user, foe, speaks: pair.speaks | SPEAKS.damage, suffix: '', parts: [...pair.parts, this.partOf([{ speaker, holder: user, state: {} }], 'user')] };
  }

  half(mon: Pokemon, seat: 'user' | 'foe', print: () => string): string {
    return this.body(mon).halves[seat] ??= this.hooks.shortOf(print());
  }

  suffix(attacker: Pokemon, defender: Pokemon): string {
    return this.pair(attacker, defender).suffix;
  }

  private readPair(user: Body, foe: Body): Pair {
    const parts = [this.part(user, 'user'), this.part(foe, 'foe'), this.besidePart(user, 'userAlly'), this.besidePart(foe, 'foeAlly'), this.field];
    const pair: Pair = { user, foe, parts, speaks: parts.reduce((all, part) => all | part.speaks, 0), suffix: '' };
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
    if (facts & FACT.grounded) key += `/${groundedIn(body).plain}`;
    if (facts & FACT.allies) key += `/${this.beside(body).map(ally => (ally.abilityMuted ? '-' : ally.mon.ability)).join(',')}`;
    if (facts & FACT.volatiles) key += `/${this.hooks.volatiles.length}:${this.hooks.volatiles.filter(name => name in mon.volatiles).join(',')}`;
    return key;
  }
}
