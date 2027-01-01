import type { Battle, ID, Pokemon, PokemonSet } from '@pkmn/sim';
import { isChampionsSimFormat } from '../forward/sim-mods.ts';
import { twinBattle, twinFormat } from '../sim-ask/index.ts';
import { firstBlow, type FirstHit } from './first-hit.ts';
import { residualFraction, statusShare } from './status-factor.ts';
import { usableSlots } from './threat.ts';

export interface HealProfile {
  rate: number;
  absorb: number;
}

// The proxy rate when the simulator cannot be asked (Champions mod not yet registered, twin battle fails to build).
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

// The healer is set back to a quarter HP and the foe to full HP every turn, the foe clicking its idle move.
// Only the heals of the move itself count (a Wish's heal carries the move's id); a terrain's upkeep heal does not.
function cycleGain(dex: Battle['dex'], field: HealField, moveId: string, foeSpecies: string): number {
  const twin = twinBattle(field.format, {
    p1: { name: 'Twin', team: [twinSet(bodiesOf(dex).healer, [moveId], field.item)] },
    p2: { name: 'Foe', team: [twinSet(foeSpecies, [bodiesOf(dex).idle], '')] },
  });
  const foe = twin.sides[1].active[0];
  if (field.weather) {
    twin.field.setWeather(field.weather, foe);
    twin.field.weatherState.duration = 0;
  }
  if (field.terrain) {
    twin.field.setTerrain(field.terrain, foe);
    twin.field.terrainState.duration = 0;
  }
  const user = twin.sides[0].active[0];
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

const playedRates = new Map<string, number>();

// Asked once per format, move, weather, item and terrain; races-heal-sim.spec.ts plays every heal move of the Dex.
function playedRate(pokemon: Pokemon, battle: Battle, moveId: string): number {
  const format = twinFormat(battle.gen, isChampionsSimFormat(battle.format.id));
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

/** What the body's status takes from it each turn, as a fraction of its max HP. */
export function statusResidual(pokemon: Pokemon): number {
  const loss = residualFraction(pokemon.status, pokemon.battle.gen);
  return loss && loss * statusShare(pokemon);
}

export function healProfile(pokemon: Pokemon, battle: Battle): HealProfile {
  let rate = 0;
  let absorb = 0;
  for (const slot of usableSlots(pokemon)) {
    const move = battle.dex.moves.getByID(slot.id as ID);
    // Drain moves carry the heal flag too (Heal Block stops them) but heal as part of an attack: no turn spent healing.
    if (!move.flags['heal'] || move.drain) continue;
    const fraction = move.heal ? move.heal[0] / move.heal[1] : playedRate(pokemon, battle, slot.id);
    rate = Math.max(rate, fraction);
    absorb += (slot.pp ?? 8) * fraction;
  }
  return { rate, absorb };
}

/** Total usable PP, a coarse ceiling on the turns of pressure; the Struggle of a drained mon stays out. */
export function ppBudget(pokemon: Pokemon): number {
  let pp = 0;
  for (const slot of usableSlots(pokemon)) pp += slot.pp ?? 8;
  return pp;
}

export interface RaceSide {
  /** Starting HP fraction (the matchup term passes hazard-adjusted entry HP). */
  hp: number;
  /** Best per-turn damage fraction onto the opponent (boost-adjusted). */
  frac: number;
  residual: number;
  healRate: number;
  /** Total HP fraction the remaining heal PP can restore (Σ pp × rate). */
  healAbsorb: number;
  ppBudget: number;
  first?: FirstHit;
  met?: boolean;
  acted?: boolean;
}

interface Run { turns: number; pace: number; foeHeals?: number; ownHeals?: number }
type Runs = [Run, Run];

export interface RaceClocks {
  /** Turns side A needs to KO side B (Infinity = never lands). */
  turnsA: number;
  turnsB: number;
  effFracA: number;
  effFracB: number;
  runs: Runs;
}

export interface LastBlow { hp: number; unmet: boolean; opening: boolean; pace: number }

const harmless = (side: RaceSide, foe: RaceSide): RaceSide => (foe.first?.never && foe.residual <= 0 ? { ...side, frac: 0 } : side);

/** KO-race clocks for one pair: a healer attacks as often as its KO needs and heals just as often as that takes. */
export function raceClocks(left: RaceSide, right: RaceSide): RaceClocks {
  const [a, b] = [harmless(left, right), harmless(right, left)];
  const long: Runs = [runOf(a, sparePace(a, b), b), runOf(b, sparePace(b, a), a)];
  if (a.healRate <= 0 && b.healRate <= 0) return clocksOf(long, long[0].pace, long[1].pace);
  const [chargeA, chargeB] = [runOf(a, a.frac, b), runOf(b, b.frac, a)];
  const [planA, planB] = [planOf(a, b, chargeA, chargeB), planOf(b, a, chargeB, chargeA)];
  const runs = settled(planA, planB, long, a.healRate > 0 && b.healRate > 0);
  return clocksOf(runs, Math.max(long[0].pace, planA.pace), Math.max(long[1].pace, planB.pace));
}

const clocksOf = (runs: Runs, effFracA: number, effFracB: number): RaceClocks =>
  ({ turnsA: runs[0].turns, turnsB: runs[1].turns, effFracA, effFracB, runs });

const runOf = (attacker: RaceSide, pace: number, defender: RaceSide): Run => ({ turns: clock(attacker, pace, defender), pace });

const incomingOn = (side: RaceSide, foe: RaceSide): number => foe.frac + side.residual;

function sparePace(side: RaceSide, foe: RaceSide): number {
  const incoming = incomingOn(side, foe);
  return side.healRate > 0 && incoming > 0 ? side.frac * Math.max(0, 1 - incoming / side.healRate) : side.frac;
}

// `even` lands the KO no later than a foe that attacks every turn, `sure` a turn before it, `through` past its heals
interface Plan { pace: number; heals: number; even: Run | null; sure: Run | null; through: Run | null }

function settled(a: Plan, b: Plan, long: Runs, bothHeal: boolean): Runs {
  const winsA = !b.even || (a.sure && (!bothHeal || long[0].turns <= long[1].turns));
  const winsB = !a.even || (b.sure && (!bothHeal || long[1].turns <= long[0].turns));
  if (winsA && winsB) return long;
  if (winsA) return won(a, long[1]);
  if (winsB) return swap(won(b, long[0]));
  const turns = Math.min(a.even!.turns, b.even!.turns);
  if (a.through && b.through) {
    const through = Math.min(a.through.turns, b.through.turns);
    if (through > turns && through < Infinity) return [{ ...a.through, turns: through }, { ...b.through, turns: through }];
  }
  return [{ ...a.even!, turns, foeHeals: b.heals }, { ...b.even!, turns, foeHeals: a.heals }];
}

const swap = ([a, b]: Runs): Runs => [b, a];

function won(plan: Plan, loser: Run): Runs {
  const attacked = (plan.sure ?? plan.even)!;
  const run = plan.through && plan.through.turns > attacked.turns ? plan.through : attacked;
  return [run, { ...loser, turns: Math.max(loser.turns, run.turns + 1) }];
}

const EPS = 1e-9;

function planOf(side: RaceSide, foe: RaceSide, charge: Run, foeCharge: Run): Plan {
  if (side.healRate <= 0) return { pace: side.frac, heals: 0, even: charge.turns < Infinity ? charge : null, sure: null, through: null };
  const lost = lostToFirst(foe, side.frac);
  const pressure = side.frac + foe.residual;
  const hits = Math.max(lost < 0 || foe.hp <= 0 ? 1 : 0, (foe.hp + lost) / pressure);
  const turnsWith = (heals: number): number => Math.ceil(hits + heals * side.frac / pressure - EPS);
  const [even, sure] = [true, false].map(movesFirst => fewestHeals(side, foe, movesFirst, turnsWith));
  if (!even) return { pace: 0, heals: 0, even: null, sure: null, through: null };
  return {
    pace: side.frac * hits / (hits + even.heals), heals: even.heals, even: even.run,
    sure: sure?.run ?? (foeCharge.turns === Infinity ? even.run : null),
    through: foe.healRate > 0 && even.run.turns > 1 ? { turns: charge.turns + even.heals, pace: charge.pace, ownHeals: even.heals } : null,
  };
}

function fewestHeals(side: RaceSide, foe: RaceSide, movesFirst: boolean, turnsWith: (heals: number) => number): { heals: number; run: Run } | null {
  const incoming = incomingOn(side, foe);
  const tank = side.hp + lostToFirst(side, foe.frac) - EPS;
  if (side.frac <= 0 || (!movesFirst && incoming >= tank)) return null;
  for (let heals = 0; heals * side.healRate <= side.healAbsorb + EPS; heals++) {
    const turns = turnsWith(heals);
    if (turns > side.ppBudget || heals >= turns) return null;
    if ((movesFirst ? turns - 1 : turns) * incoming < tank + heals * side.healRate) {
      return { heals, run: { turns, pace: turns > 1 ? side.frac * (turns - heals - 1) / (turns - 1) : side.frac, foeHeals: 0 } };
    }
  }
  return null;
}

const NEVER: LastBlow = { hp: Infinity, unmet: false, opening: false, pace: 1 };

export const openingBlow = (user: Pick<RaceSide, 'acted'>, target: Pick<RaceSide, 'hp' | 'met'>): LastBlow => ({ hp: target.hp, unmet: !target.met, opening: !user.acted, pace: 1 });

/** The last hit of each clock that ends the race; the tick of its turn comes after it. */
export function lastBlows(a: RaceSide, b: RaceSide, { turnsA, turnsB, runs }: RaceClocks): { byA: LastBlow; byB: LastBlow } {
  return {
    byA: turnsA <= turnsB ? lastBlow(a, runs[0], b) : NEVER,
    byB: turnsB <= turnsA ? lastBlow(b, runs[1], a) : NEVER,
  };
}

function lastBlow(attacker: RaceSide, { turns: length, pace, foeHeals, ownHeals = 0 }: Run, defender: RaceSide): LastBlow {
  if (length <= 1) return openingBlow(attacker, defender);
  if (length === Infinity) return NEVER;
  const turns = length - ownHeals;
  const pressure = pace + defender.residual;
  const incoming = attacker.frac + defender.residual;
  const lost = lostToFirst(defender, attacker.frac);
  const taken = (turns - 1) * pressure;
  if (foeHeals !== undefined) return { hp: defender.hp + lost + Math.min(foeHeals, turns - 1) * defender.healRate - taken, unmet: false, opening: false, pace: 1 };
  const held = defender.hp + lost + absorbed(defender, incoming) - taken;
  const healed = healedSequence(defender, pressure, incoming, lost) === turns
    ? healedStart(defender, pressure, lost) + (turns - 1) * defender.healRate - taken : held;
  return { hp: Math.min(held, healed), unmet: false, opening: false, pace: pace / attacker.frac };
}

/** Whether the hit itself ends side A's clock; a KO that needs the foe's burn or poison tick comes after both moves. */
export function hitFinishes(a: RaceSide, b: RaceSide, { turnsA, runs }: RaceClocks): boolean {
  if (turnsA === Infinity) return false;
  if (b.residual <= 0) return true;
  if (turnsA <= 1) return a.frac - lostToFirst(b, a.frac) >= b.hp - EPS;
  const last = lastBlow(a, runs[0], b);
  return last.pace * a.frac >= last.hp - EPS;
}

export const lostToFirst = (side: RaceSide, frac: number): number => frac - firstBlow(frac, side.hp, side.first);

// Held heal PP realize only at healRate/incoming past the heal rate, so healing now beats holding (Slack Off).
const absorbed = ({ healRate, healAbsorb }: RaceSide, incoming: number): number =>
  (healRate > 0 && incoming > healRate ? healAbsorb * (healRate / incoming) : healAbsorb);

// The heal after a weakened first hit stops at full HP.
const healedStart = ({ hp, healRate }: RaceSide, pressure: number, lost: number): number => hp + Math.min(lost, 1 - hp + pressure - healRate);

function clock(attacker: RaceSide, effFrac: number, defender: RaceSide): number {
  if (attacker.frac <= 0) return Infinity;
  const incoming = incomingOn(defender, attacker);
  const pressure = effFrac + defender.residual;
  if (pressure <= 0) return Infinity;
  // The epsilon keeps float noise (0.1 - 0.45/0.5 is not exactly 0.02) from pushing a division over the next turn.
  const lost = lostToFirst(defender, attacker.frac);
  const hits = Math.ceil((defender.hp + lost + absorbed(defender, incoming)) / pressure - 1e-9);
  const held = lost < 0 ? Math.max(1, hits) : hits;
  const turns = Math.min(held, healedSequence(defender, pressure, incoming, lost));
  return turns > attacker.ppBudget ? Infinity : turns;
}

// As the simulator plays it: hit, heal, hit, ...; the KO lands at the first n with n * pressure >= hp + (n - 1) * rate.
function healedSequence(defender: RaceSide, pressure: number, incoming: number, lost: number): number {
  const rate = defender.healRate;
  if (rate <= 0 || incoming <= rate || pressure <= rate) return Infinity;
  const start = healedStart(defender, pressure, lost);
  const hits = Math.max(1, Math.ceil((start - rate) / (pressure - rate) - 1e-9));
  return (hits - 1) * rate <= defender.healAbsorb + 1e-9 ? hits : Infinity;
}

export function raceSide(
  pokemon: Pokemon,
  hp: number,
  frac: number,
  battle: Battle,
  first?: FirstHit,
): RaceSide {
  const heal = healProfile(pokemon, battle);
  return {
    hp,
    frac,
    residual: statusResidual(pokemon),
    healRate: heal.rate,
    healAbsorb: heal.absorb,
    ppBudget: ppBudget(pokemon),
    first,
  };
}
