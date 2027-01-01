import type { Battle, ID, Pokemon, PokemonSet } from '@pkmn/sim';
import { isChampionsSimFormat } from '../forward/sim-mods.ts';
import { twinBattle, twinFormat } from '../sim-ask/index.ts';
import { usableSlots } from './threat.ts';

export interface HealProfile {
  rate: number;
  absorb: number;
  lump?: HealLump;
}

export interface HealLump {
  /** Fraction of the max HP one click restores; 1 fills the bar. */
  size: number;
  delay: number;
  /** Turns without an attack: the first click's (a Chesto Berry wakes it) and every later one's. */
  spent: [first: number, later: number];
}

const HEAL_FRACTION_DEFAULT = 0.5;

// A whole cycle of the slowest healer: Rest sleeps three turns after the click, Wish takes two.
const HEAL_CYCLE = 12;

const HEAL_FOE_TOLERANCE = 0.005;

const twinBodies = new WeakMap<object, TwinBodies>();

interface TwinBodies { healer: string; weak: string; strong: string; idle: string }

const REACH_FIELDS = ['heal', 'volatileStatus', 'sideCondition', 'slotCondition', 'status', 'weather', 'terrain', 'pseudoWeather'] as const;

function isIdleMove(move: ReturnType<Battle['dex']['moves']['all']>[number], gen: number): boolean {
  if (!move.exists || move.isNonstandard || move.gen > gen || move.isMax || move.isZ) return false;
  if (move.category !== 'Status' || move.target !== 'self' || Object.keys(move.boosts ?? {}).join() !== 'def') return false;
  return !move.flags['heal'] && REACH_FIELDS.every(field => !move[field]);
}

function bodiesOf(dex: Battle['dex']): TwinBodies {
  let bodies = twinBodies.get(dex);
  if (!bodies) {
    const all = dex.species.all().filter(species => species.exists && !species.isNonstandard && !species.forme && species.gen <= dex.gen);
    const by = (stat: 'hp' | 'atk', sign: 1 | -1) => all.reduce((best, species) => (sign * (species.baseStats[stat] - best.baseStats[stat]) > 0 ? species : best)).name;
    const idle = dex.moves.all().find(move => isIdleMove(move, dex.gen));
    if (!idle) throw new Error('the twin has no idle move');
    twinBodies.set(dex, bodies = { healer: by('hp', 1), weak: by('atk', -1), strong: by('atk', 1), idle: idle.id });
  }
  return bodies;
}

const twinSet = (species: string, moves: string[], item: string): PokemonSet => ({
  name: 'Twin', species, item, ability: '', moves, nature: '', gender: '',
  evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, level: 100,
});

interface HealField { format: string; weather: string; item: string; terrain: string }

function twinOn(field: HealField, healer: PokemonSet, other: PokemonSet): Battle {
  const twin = twinBattle(field.format, { p1: { name: 'Twin', team: [healer] }, p2: { name: 'Foe', team: [other] } });
  const foe = twin.sides[1].active[0];
  if (field.weather) {
    twin.field.setWeather(field.weather, foe);
    twin.field.weatherState.duration = 0;
  }
  if (field.terrain) {
    twin.field.setTerrain(field.terrain, foe);
    twin.field.terrainState.duration = 0;
  }
  return twin;
}

// Only the heals of the move itself count (a Wish's heal carries the move's id); a terrain's upkeep heal does not.
function cycleGain(dex: Battle['dex'], field: HealField, moveId: string, foeSpecies: string): number {
  const twin = twinOn(field, twinSet(bodiesOf(dex).healer, [moveId], field.item), twinSet(foeSpecies, [bodiesOf(dex).idle], ''));
  const [user, foe] = twin.sides.map(side => side.active[0]);
  for (const slot of user.moveSlots) slot.pp = slot.maxpp = 99;
  let total = 0;
  const heal = user.heal.bind(user);
  user.heal = (amount, source, effect) => {
    const healed = heal(amount, source, effect);
    if (effect?.id === moveId && typeof healed === 'number') total += healed;
    return healed;
  };
  for (let turn = 0; turn < HEAL_CYCLE && !twin.ended; turn++) {
    user.sethp(Math.floor(user.maxhp / 4));
    foe.sethp(foe.maxhp);
    twin.makeChoices('move 1', 'move 1');
  }
  return total / (HEAL_CYCLE * user.maxhp);
}

interface LumpField extends HealField { ability: string; grounded: boolean }

interface Landing { click: number; lands: number; size: number; acts: number }

const ON_TIME = 1;

function landingsOf(dex: Battle['dex'], field: LumpField, moveId: string): Landing[] {
  const { healer, weak, idle } = bodiesOf(dex);
  const twin = twinOn(field, { ...twinSet(healer, [moveId, idle], field.item), ability: field.ability }, twinSet(weak, [idle], ''));
  const user = twin.sides[0].active[0];
  if (!field.weather) twin.field.clearWeather();
  if (!field.terrain) twin.field.clearTerrain();
  user.isGrounded = () => field.grounded;
  // The simulator heals whole HP: an even bar reads half as half, and `lumpOf` rounds down for the body.
  user.maxhp = user.baseMaxhp = user.maxhp - user.maxhp % 2;
  // Shed Skin wakes by chance: the twin counts on none.
  twin.randomChance = () => false;
  const landings: Landing[] = [];
  let turn = 0;
  let open: Landing | null = null;
  const heal = user.heal.bind(user);
  user.heal = (amount, source, effect) => {
    const healed = heal(amount, source, effect);
    if (effect?.id === moveId && open && typeof healed === 'number' && healed > 0) {
      Object.assign(open, { lands: turn, size: user.hp >= user.maxhp ? 1 : healed / user.maxhp });
    }
    return healed;
  };
  const [healSlot, idleSlot] = user.moveSlots;
  for (; turn < HEAL_CYCLE && !twin.ended; turn++) {
    const click = open === null;
    open ??= { click: turn, lands: -1, size: 0, acts: -1 };
    healSlot.pp = idleSlot.pp = idleSlot.maxpp;
    user.sethp(Math.floor(user.maxhp / 4));
    // Generation 1 offers a sleeping body its first slot alone.
    if (!twin.choose('p1', click ? 'move 1' : 'move 2')) twin.choose('p1', 'move 1');
    twin.choose('p2', 'move 1');
    if (!click && open.acts < 0 && idleSlot.pp < idleSlot.maxpp) open.acts = turn;
    if (open.acts < 0 || (open.lands < 0 && turn < open.acts + 1)) continue;
    if (open.lands < 0) break;
    landings.push(open);
    open = null;
  }
  return landings;
}

function lumpOn(dex: Battle['dex'], field: LumpField, moveId: string): HealLump | null {
  const [first, later] = landingsOf(dex, field, moveId);
  if (!later) return null;
  return { size: later.size, delay: later.lands - later.click, spent: [first.acts - first.click, later.acts - later.click] };
}

const playedLumps = new Map<string, HealLump | null>();

function playedLump(dex: Battle['dex'], field: LumpField, moveId: string): HealLump | null {
  const key = `${field.format}|${moveId}|${field.weather}|${field.item}|${field.terrain}|${field.ability}|${field.grounded}`;
  let lump = playedLumps.get(key);
  if (lump === undefined) {
    try {
      lump = lumpOn(dex, field, moveId);
    } catch {
      lump = null;
    }
    playedLumps.set(key, lump);
  }
  return lump;
}

const twinFormats = new WeakMap<object, string>();

function formatOf({ gen, format }: Battle): string | null {
  const known = twinFormats.get(format);
  if (known) return known;
  const asked = twinFormat(gen, isChampionsSimFormat(format.id));
  if (asked) twinFormats.set(format, asked);
  return asked;
}

const lumpMoves = new Map<string, boolean>();

function comesInLumps(dex: Battle['dex'], format: string, moveId: string): boolean {
  const key = `${format}|${moveId}`;
  let inLumps = lumpMoves.get(key);
  if (inLumps === undefined) {
    const lump = playedLump(dex, { format, weather: '', item: '', terrain: '', ability: '', grounded: true }, moveId);
    lumpMoves.set(key, inLumps = !!lump && (lump.delay > 0 || lump.spent[1] > ON_TIME));
  }
  return inLumps;
}

function lumpOf(pokemon: Pokemon, battle: Battle, moveId: string): HealLump | null | undefined {
  const format = formatOf(battle);
  if (!format || !comesInLumps(battle.dex, format, moveId)) return undefined;
  const lump = playedLump(battle.dex, {
    format, weather: battle.field.effectiveWeather(), item: pokemon.ignoringItem() ? '' : pokemon.item, terrain: battle.field.terrain,
    ability: pokemon.ignoringAbility() ? '' : pokemon.ability, grounded: !battle.field.terrain || !!pokemon.isGrounded(),
  }, moveId);
  return lump && { ...lump, size: Math.floor(lump.size * pokemon.maxhp) / pokemon.maxhp };
}

const playedRates = new Map<string, number>();

function playedRate(pokemon: Pokemon, battle: Battle, moveId: string): number {
  const format = formatOf(battle);
  if (!format) return HEAL_FRACTION_DEFAULT;
  const field: HealField = { format, weather: battle.field.effectiveWeather(), item: pokemon.item, terrain: battle.field.terrain };
  const key = `${field.format}|${moveId}|${field.weather}|${field.item}|${field.terrain}`;
  let rate = playedRates.get(key);
  if (rate === undefined) {
    try {
      const { weak, strong } = bodiesOf(battle.dex);
      const [low, high] = [weak, strong].map(foe => cycleGain(battle.dex, field, moveId, foe));
      // A heal that follows the foe (Strength Sap takes its Attack) is no rate of the healer alone: the proxy stays.
      rate = Math.abs(low - high) > HEAL_FOE_TOLERANCE ? HEAL_FRACTION_DEFAULT : low;
    } catch {
      rate = HEAL_FRACTION_DEFAULT;
    }
    playedRates.set(key, rate);
  }
  return rate;
}

export function healProfile(pokemon: Pokemon, battle: Battle): HealProfile {
  let rate = 0;
  let absorb = 0;
  let lump: HealLump | undefined;
  for (const slot of usableSlots(pokemon)) {
    const move = battle.dex.moves.getByID(slot.id as ID);
    // Drain moves carry the heal flag too (Heal Block stops them) but heal as part of an attack: no turn spent healing.
    if (!move.flags['heal'] || move.drain) continue;
    const inLumps = move.heal ? undefined : lumpOf(pokemon, battle, slot.id);
    if (inLumps === null) continue;
    const size = inLumps ? inLumps.size : move.heal ? move.heal[0] / move.heal[1] : playedRate(pokemon, battle, slot.id);
    const fraction = inLumps ? size / inLumps.spent[1] : size;
    if (fraction > rate || (fraction === rate && !inLumps)) lump = inLumps;
    rate = Math.max(rate, fraction);
    absorb += (slot.pp ?? 8) * size;
  }
  return lump ? { rate, absorb, lump } : { rate, absorb };
}
