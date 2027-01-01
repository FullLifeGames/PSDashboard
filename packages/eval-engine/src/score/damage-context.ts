import type { Battle, ID, Pokemon, Side, StatIDExceptHP } from '@pkmn/sim';
import { damageHooks, FACT, SPEAKS, type DamageHooks, type DamageModifiers, type Hook, type Seat, type Speaker } from './damage-hooks.ts';
import { goesWithHit, isGrounded, mutedOf, type Muted } from './grounding.ts';
import type { ExpectedHit, PairThreat } from './threat.ts';

type State = Record<string, unknown>;

export interface Voice { speaker: Speaker; holder: Body | null; state: State }

interface Part { speaks: number; marks: Voice[]; hooks: { voice: Voice; hook: Hook }[]; modifiers: Voice[]; user: number; foe: number; key: string }

/** Grounded with its item, and against a hit once a first one has taken it: plain, and with the ability silenced. */
export interface Grounded { plain: boolean; silenced: boolean; struck: boolean; struckSilenced: boolean }

interface Stand { beside: Body[]; user: Part | undefined; foe: Part | undefined }

interface Said { own: Part; beside: Part; hooked: boolean; speaks: number; user: number; foe: number; tails: string[] }

export interface Body extends Muted {
  tera: string | undefined;
  index: number;
  id: string | undefined;
  pairs: (Pair | undefined)[];
  grounded: Grounded | undefined;
  voices: Voice[];
  stand: Stand | undefined;
  user: Said | undefined;
  foe: Said | undefined;
  asUser: string | undefined;
  asFoe: string | undefined;
  slots: Pokemon['moveSlots'] | undefined;
  plain: boolean | undefined;
  priorities: Map<string, number> | undefined;
  aims: string | undefined;
  differsFirst: boolean | undefined;
  meetsFirst: boolean | undefined;
}

export interface FirstAnswer { share: number; guards: boolean; toll: number }

export interface Pair {
  user: Body;
  foe: Body;
  speaks: number;
  suffix: string;
  parts: Part[] | undefined;
  id: string | undefined;
  question: object | undefined;
  answers: Map<string, DamageModifiers> | undefined;
  typeMods: Map<string, number | null> | undefined;
  threat: PairThreat | undefined;
  expected: ExpectedHit | undefined;
  now: Map<string, number> | undefined;
  firsts: Map<string, FirstAnswer | null> | undefined;
}

const pairOf = (user: Body, foe: Body, speaks: number, suffix: string, parts?: Part[]): Pair => ({
  user, foe, speaks, suffix, parts, id: undefined, question: undefined, answers: undefined, typeMods: undefined, threat: undefined,
  expected: undefined, now: undefined, firsts: undefined,
});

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
  private readonly benches = new Map<Side, Stand>();
  private read = 0;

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
    const { abilityMuted, itemMuted } = mutedOf(mon);
    const body: Body = {
      mon, abilityMuted, itemMuted, tera: mon.terastallized, index: this.read++, id: undefined, pairs: [], grounded: undefined, voices: [], stand: undefined,
      user: undefined, foe: undefined, asUser: undefined, asFoe: undefined, slots: undefined, plain: undefined, priorities: undefined, aims: undefined,
      differsFirst: undefined, meetsFirst: undefined,
    };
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
    return this.stand(body).beside;
  }

  private stand(body: Body): Stand {
    if (body.stand) return body.stand;
    const { isActive, side } = body.mon;
    const bench = isActive ? undefined : this.benches.get(side);
    if (bench) return body.stand = bench;
    const { active } = side;
    const slot = isActive ? active.indexOf(body.mon) : Math.max(active.findIndex(other => !stands(other)), 0);
    body.stand = { beside: active.filter((other, index) => index !== slot && stands(other)).map(other => this.body(other)), user: undefined, foe: undefined };
    if (!isActive) this.benches.set(side, body.stand);
    return body.stand;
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
    if (part !== SILENT) part.key = key;
    return part;
  }

  private said(body: Body, seat: 'user' | 'foe'): Said {
    if (body[seat]) return body[seat];
    const stand = this.stand(body);
    const own = this.partOf(body.voices, seat);
    const beside = stand[seat] ??= stand.beside.length === 0 ? SILENT : this.partOf(stand.beside.flatMap(ally => ally.voices), `${seat}Ally`);
    return body[seat] = {
      own, beside, hooked: own.hooks.length + beside.hooks.length > 0, speaks: own.speaks | beside.speaks, user: own.user | beside.user, foe: own.foe | beside.foe,
      tails: [],
    };
  }

  private refresh(): void {
    this.version = this.hooks.version;
    for (const body of this.bodies.values()) {
      body.pairs = [];
      body.user = body.foe = undefined;
      if (body.stand) body.stand.user = body.stand.foe = undefined;
    }
    const rooms = this.rooms && this.hooks.rooms.filter(id => id in this.battle.field.pseudoWeather).join();
    this.sky = this.weather || this.terrain || rooms ? `${this.weather}/${this.terrain}/${rooms}` : '';
    this.field = this.fieldVoices.length ? this.partOf(this.fieldVoices, 'field') : SILENT;
  }

  pair(attacker: Pokemon, defender: Pokemon): Pair {
    if (this.version !== this.hooks.version) this.refresh();
    const [user, foe] = [this.body(attacker), this.body(defender)];
    return user.pairs[foe.index] ??= this.readPair(user, foe);
  }

  withVolatile(pair: Pair, id: ID): Pair {
    const speaker = this.hooks.speakerOf(this.battle.dex.conditions.getByID(id));
    if (!speaker) return pair;
    const { user, foe } = pair;
    return pairOf(user, foe, pair.speaks | SPEAKS.damage, '', [...this.partsOf(pair), this.partOf([{ speaker, holder: user, state: {} }], 'user')]);
  }

  partsOf(pair: Pair): Part[] {
    if (pair.parts) return pair.parts;
    const [user, foe] = [this.said(pair.user, 'user'), this.said(pair.foe, 'foe')];
    return pair.parts = [user.own, foe.own, user.beside, foe.beside, this.field];
  }

  private readPair(user: Body, foe: Body): Pair {
    const { field } = this;
    const [by, on] = [this.said(user, 'user'), this.said(foe, 'foe')];
    const suffix = by.hooked || on.hooked || field.hooks.length > 0
      ? `#${this.tail(user, 'user', by, by.user | on.user | field.user)}.${this.tail(foe, 'foe', on, by.foe | on.foe | field.foe)}` : '';
    return pairOf(user, foe, by.speaks | on.speaks | field.speaks, suffix);
  }

  private tail(body: Body, seat: 'user' | 'foe', { own, beside, tails }: Said, facts: number): string {
    return tails[facts] ??= this.hooks.shortOf(`${seat === 'user' ? `${this.sky}|${this.field.key}` : ''}|${own.key}|${beside.key}|${this.printBody(body, facts)}`);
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
