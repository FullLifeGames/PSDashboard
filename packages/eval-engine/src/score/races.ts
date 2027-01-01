import type { Battle, Pokemon } from '@pkmn/sim';
import { firstBlow, type FirstHit } from './first-hit.ts';
import { healProfile, type HealLump } from './heal-profile.ts';
import { lasts, lumpRun, type LumpRun } from './lump-run.ts';
import { residualFraction, statusShare } from './status-factor.ts';
import { usableSlots } from './threat.ts';

/** What the body's status takes from it each turn, as a fraction of its max HP. */
export function statusResidual(pokemon: Pokemon): number {
  const loss = residualFraction(pokemon.status, pokemon.battle.gen);
  return loss && loss * statusShare(pokemon);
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
  /** Total HP fraction the remaining heal PP can restore. */
  healAbsorb: number;
  lump?: HealLump;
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

export function raceClocks(left: RaceSide, right: RaceSide): RaceClocks {
  const [a, b] = [harmless(left, right), harmless(right, left)];
  const [spareA, spareB] = [sparePace(a, b), sparePace(b, a)];
  const long: Runs = [runOf(a, longPace(a, spareA, b, spareB), b), runOf(b, longPace(b, spareB, a, spareA), a)];
  if (a.healRate <= 0 && b.healRate <= 0) return clocksOf(long, spareA, spareB);
  const [chargeA, chargeB] = [chargeOf(a, long[0], b), chargeOf(b, long[1], a)];
  const [planA, planB] = [planOf(a, b, chargeA, chargeB), planOf(b, a, chargeB, chargeA)];
  const runs = settled(planA, planB, long, a.healRate > 0 && b.healRate > 0);
  return clocksOf(runs, Math.max(spareA, planA.pace), Math.max(spareB, planB.pace));
}

const clocksOf = (runs: Runs, effFracA: number, effFracB: number): RaceClocks =>
  ({ turnsA: runs[0].turns, turnsB: runs[1].turns, effFracA, effFracB, runs });

const runOf = (attacker: RaceSide, pace: number, defender: RaceSide): Run => ({ turns: clock(attacker, pace, defender), pace });

const chargeOf = (attacker: RaceSide, long: Run, defender: RaceSide): Run => (long.pace === attacker.frac ? long : runOf(attacker, attacker.frac, defender));

const incomingOn = (side: RaceSide, foe: RaceSide): number => foe.frac + side.residual;

const lumpIn = (side: RaceSide): HealLump | undefined => (side.healRate > 0 ? side.lump : undefined);

function sparePace(side: RaceSide, foe: RaceSide): number {
  const incoming = incomingOn(side, foe);
  if (side.healRate <= 0 || incoming <= 0) return side.frac;
  return side.lump && !lasts(side.lump, incoming) ? 0 : side.frac * Math.max(0, 1 - incoming / side.healRate);
}

function longPace(side: RaceSide, spare: number, foe: RaceSide, foeSpare: number): number {
  const foeOnlyHeals = spare > 0 && foeSpare <= 0 && foe.frac > 0 && side.healRate > 0 && foe.healRate > 0;
  return foeOnlyHeals && (side.lump ?? foe.lump) ? side.frac : spare;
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
  const outlasting = side.lump ? { ...even.run, turns: side.ppBudget } : even.run;
  return {
    pace: side.frac * hits / (hits + even.heals), heals: even.heals, even: even.run,
    sure: sure?.run ?? (foeCharge.turns === Infinity ? outlasting : null),
    through: foe.healRate > 0 && even.run.turns > 1 ? { turns: charge.turns + even.heals, pace: charge.pace, ownHeals: even.heals } : null,
  };
}

function fewestHeals(side: RaceSide, foe: RaceSide, movesFirst: boolean, turnsWith: (heals: number) => number): { heals: number; run: Run } | null {
  const incoming = incomingOn(side, foe);
  const tank = side.hp + lostToFirst(side, foe.frac) - EPS;
  if (side.frac <= 0 || (!movesFirst && incoming >= tank)) return null;
  const lump = lumpIn(side);
  if (lump) {
    const { turns, spent, fell } = lumpRun(lump, {
      hp: side.hp + lostToFirst(side, foe.frac), absorb: side.healAbsorb, incoming, movesFirst, budget: side.ppBudget, turnsWith,
    });
    return fell ? null : { heals: spent, run: { turns, pace: turns > 1 ? side.frac * Math.max(0, turns - spent - 1) / (turns - 1) : side.frac, foeHeals: 0 } };
  }
  for (let heals = 0; heals * side.healRate <= side.healAbsorb + EPS; heals++) {
    const turns = turnsWith(heals);
    if (turns > side.ppBudget || heals >= turns) return null;
    if ((movesFirst ? turns - 1 : turns) * incoming < tank + heals * side.healRate) {
      return { heals, run: { turns, pace: turns > 1 ? side.frac * (turns - heals - 1) / (turns - 1) : side.frac, foeHeals: 0 } };
    }
  }
  return null;
}

const never = (): number => Infinity;

const heldOut = (side: RaceSide, lump: HealLump, incoming: number, lost: number, longest: number): LumpRun =>
  lumpRun(lump, { hp: side.hp + lost, absorb: side.healAbsorb, incoming, movesFirst: false, budget: longest, turnsWith: never });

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
  const lump = lumpIn(defender);
  if (foeHeals !== undefined) {
    const left = defender.hp + lost + Math.min(foeHeals, turns - 1) * defender.healRate - taken;
    return { hp: lump ? Math.min(1, left) : left, unmet: false, opening: false, pace: 1 };
  }
  const held = defender.hp + lost + absorbed(defender, incoming) - taken;
  const healed = healedSequence(defender, pressure, incoming, lost, turns) !== turns ? held
    : lump ? heldOut(defender, lump, pressure, lost, turns).left : healedStart(defender, pressure, lost) + (turns - 1) * defender.healRate - taken;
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
  const turns = Math.min(held, healedSequence(defender, pressure, incoming, lost, held));
  return turns > attacker.ppBudget ? Infinity : turns;
}

function healedSequence(defender: RaceSide, pressure: number, incoming: number, lost: number, longest: number): number {
  const lump = lumpIn(defender);
  if (lump) return lasts(lump, pressure) ? Infinity : heldOut(defender, lump, pressure, lost, longest).turns;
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
    lump: heal.lump,
    ppBudget: ppBudget(pokemon),
    first,
  };
}
