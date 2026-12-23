import type { Battle, BoostsTable, Pokemon } from '@pkmn/sim';
import { movesFirst } from '../speed.ts';
import { EVAL_WEIGHTS } from './weights.ts';
import { openingEdge, priorityEdge, type Duel } from './first-move.ts';
import { arrivalHp, hazardEntryFraction } from './hazards.ts';
import { DamageContext } from './damage-context.ts';
import { firstBlow, firstOf, type FirstHit } from './first-hit.ts';
import { bestMoveId, boostedFraction, livingMons, threatGetter, type MatchupCache, type PairThreat, type ThreatGetter } from './threat.ts';
import { idleHolders, withoutRaises } from './boost-race.ts';
import { healProfile, lastBlows, ppBudget, raceClocks, raceSide, statusResidual, type RaceClocks, type RaceSide } from './races.ts';

interface Pairing { a: Pokemon; b: Pokemon; threat: ThreatGetter; threatA: PairThreat; threatB: PairThreat }

const firstOnA = ({ a, b, threat, threatB }: Pairing, viewA = a): FirstHit | undefined => firstOf(threat, b, a, a.hp / a.maxhp, () => bestMoveId(threatB, b, viewA));
const firstOnB = ({ a, b, threat, threatA }: Pairing, viewA = a): FirstHit | undefined => firstOf(threat, a, b, b.hp / b.maxhp, () => bestMoveId(threatA, viewA, b));

function beatsPair(a: Pokemon, pairing: Pairing, battle: Battle): boolean {
  const { b, threat, threatA, threatB } = pairing;
  const [sideA, sideB] = [
    raceSide(a, a.hp / a.maxhp, boostedFraction(threatA, a, b), battle, firstOnA(pairing, a)),
    raceSide(b, b.hp / b.maxhp, boostedFraction(threatB, b, a), battle, firstOnB(pairing, a)),
  ];
  const clocks = raceClocks(sideA, sideB);
  const { turnsA, turnsB } = clocks;
  if (turnsA < turnsB) return true;
  if (turnsB < turnsA || turnsA === Infinity) return false;
  const edge = priorityEdge({ threat, a: pairing.a, b, viewA: a }, lastBlows(sideA, sideB, clocks));
  return movesFirst(a, b, edge.a, edge.b, battle);
}

interface SweepCells { fastKo: number; fastChip: number; slowKo: number; slowChip: number }

const NO_STAGES: Readonly<BoostsTable> = Object.freeze({ atk: 0, def: 0, spa: 0, spd: 0, spe: 0, accuracy: 0, evasion: 0 });

// No stages at all: resetting only Attack and Special Attack would keep a Calm Mind's Special Defense in the race.
const unboosted = (pokemon: Pokemon): Pokemon => Object.create(pokemon, { boosts: { value: NO_STAGES } }) as Pokemon;

export function sweepCells(
  sideIndex: 0 | 1,
  battle: Battle,
  threat: ThreatGetter,
  idle: ReadonlySet<Pokemon>,
): SweepCells {
  const mine = livingMons(battle, sideIndex);
  const theirs = livingMons(battle, 1 - sideIndex);
  const cells: SweepCells = { fastKo: 0, fastChip: 0, slowKo: 0, slowChip: 0 };
  if (theirs.length === 0) return cells;
  for (const a of mine) {
    if ((a.boosts.atk ?? 0) <= 0 && (a.boosts.spa ?? 0) <= 0) continue;
    if (idle.has(a)) continue;
    for (const b of theirs) {
      const threatA = threat(a, b);
      const threatB = threat(b, a);
      const pairing: Pairing = { a, b, threat, threatA, threatB };
      if (!beatsPair(a, pairing, battle) || beatsPair(unboosted(a), pairing, battle)) continue;
      const weight = (1 / theirs.length) * (a.hp / a.maxhp);
      const edge = openingEdge(pairing, a.hp / a.maxhp, b.hp / b.maxhp);
      const fast = movesFirst(a, b, edge.a, edge.b, battle);
      const ko = firstBlow(boostedFraction(threatA, a, b), b.hp / b.maxhp, firstOnB(pairing)) >= b.hp / b.maxhp;
      if (fast && ko) cells.fastKo += weight;
      else if (fast) cells.fastChip += weight;
      else if (ko) cells.slowKo += weight;
      else cells.slowChip += weight;
    }
  }
  return cells;
}

interface RaceInputs {
  /** Hazard-adjusted arrival HP of a benched mon, live HP of an active one. */
  effHp: (pokemon: Pokemon) => number;
  raceSideOf: (pokemon: Pokemon, frac: number, first: FirstHit | undefined) => RaceSide;
}

function raceInputs(battle: Battle): RaceInputs {
  const effHpMemo = new Map<Pokemon, number>();
  const effHp = (pokemon: Pokemon): number => {
    let value = effHpMemo.get(pokemon);
    if (value === undefined) {
      const hp = pokemon.hp / pokemon.maxhp;
      value = pokemon.isActive
        ? hp
        : Math.max(0, hp - hazardEntryFraction(pokemon, pokemon.side, battle));
      effHpMemo.set(pokemon, value);
    }
    return value;
  };

  const profiles = new Map<Pokemon, { rate: number; absorb: number }>();
  const profileOf = (pokemon: Pokemon): { rate: number; absorb: number } => {
    let value = profiles.get(pokemon);
    if (value === undefined) {
      value = healProfile(pokemon, battle);
      profiles.set(pokemon, value);
    }
    return value;
  };
  const budgets = new Map<Pokemon, number>();
  const budgetOf = (pokemon: Pokemon): number => {
    let value = budgets.get(pokemon);
    if (value === undefined) {
      value = ppBudget(pokemon);
      budgets.set(pokemon, value);
    }
    return value;
  };
  const raceSideOf = (pokemon: Pokemon, frac: number, first: FirstHit | undefined): RaceSide => ({
    hp: effHp(pokemon), frac, residual: statusResidual(pokemon),
    healRate: profileOf(pokemon).rate, healAbsorb: profileOf(pokemon).absorb, ppBudget: budgetOf(pokemon), first,
  });
  return { effHp, raceSideOf };
}

function pairSign(duel: Duel, sideA: RaceSide, sideB: RaceSide, clocks: RaceClocks, battle: Battle): number {
  const { a, b } = duel;
  const { turnsA, turnsB } = clocks;
  if (turnsA < turnsB) return 1;
  if (turnsB < turnsA) return -1;
  if (turnsA === Infinity) return 0;
  const order = priorityEdge(duel, lastBlows(sideA, sideB, clocks));
  if (order.guess) return 0;
  if (movesFirst(a, b, order.a, order.b, battle)) return 1;
  return movesFirst(b, a, order.b, order.a, battle) ? -1 : 0;
}

function unhealedIfBeaten(side: RaceSide, foeFrac: number, foeFirst: () => boolean): RaceSide {
  if (side.healRate <= 0 && side.healAbsorb <= 0) return side;
  if (firstBlow(foeFrac, side.hp, side.first) < side.hp || !foeFirst()) return side;
  return { ...side, healRate: 0, healAbsorb: 0 };
}

function pairValue(sign: number, hpA: number, hpB: number): number {
  return sign > 0 ? hpA : sign < 0 ? -hpB : 0;
}

function coverageFrom(
  bestAnswerToP2: Map<Pokemon, number>,
  bestAnswerToP1: Map<Pokemon, number>,
  effHp: (pokemon: Pokemon) => number,
): number {
  let coverage = 0;
  for (const [enemy, margin] of bestAnswerToP2) {
    if (margin < 0) coverage -= Math.min(-margin, 1) * effHp(enemy);
  }
  for (const [enemy, margin] of bestAnswerToP1) {
    if (margin < 0) coverage += Math.min(-margin, 1) * effHp(enemy);
  }
  return coverage;
}

/** `matchup` is in [-1, +1], pairs weighted by both HP fractions; `coverage` is max-based per enemy (deficit × HP). */
export function matchupTerms(
  battle: Battle,
  cache?: MatchupCache,
  idle: ReadonlySet<Pokemon> | undefined = undefined,
  threat: ThreatGetter = threatGetter(battle, cache, new DamageContext(battle)),
): { matchup: number; coverage: number } {
  const p1Living = livingMons(battle, 0);
  const p2Living = livingMons(battle, 1);
  if (p1Living.length === 0 || p2Living.length === 0) return { matchup: 0, coverage: 0 };

  const idleBodies = idle ?? idleHolders(battle, threat);
  // A body that never acts is read on its drops only: Foul Play would price the target's stage.
  const offence = (mon: Pokemon): Pokemon => (idleBodies.has(mon) ? withoutRaises(mon) : mon);
  const inputs = raceInputs(battle);
  let sum = 0;
  let totalWeight = 0;
  const bestAnswerToP2 = new Map<Pokemon, number>();
  const bestAnswerToP1 = new Map<Pokemon, number>();
  for (const a of p1Living) {
    for (const b of p2Living) {
      const threatA = threat(a, b);
      const threatB = threat(b, a);
      const [viewA, viewB] = [offence(a), offence(b)];
      const fracA = boostedFraction(threatA, viewA, viewB);
      const fracB = boostedFraction(threatB, viewB, viewA);
      const firstA = firstOf(threat, b, a, arrivalHp(a, battle), () => bestMoveId(threatB, viewB, viewA));
      const firstB = firstOf(threat, a, b, arrivalHp(b, battle), () => bestMoveId(threatA, viewA, viewB));
      const duel: Duel = { threat, a, b, viewA, viewB };
      const opening = () => openingEdge(duel, inputs.effHp(a), inputs.effHp(b));
      const [livingA, livingB] = [inputs.raceSideOf(a, fracA, firstA), inputs.raceSideOf(b, fracB, firstB)];
      const whileAlive = raceClocks(livingA, livingB);
      const sideA = unhealedIfBeaten(livingA, fracB, () => { const edge = opening(); return movesFirst(b, a, edge.b, edge.a, battle); });
      const sideB = unhealedIfBeaten(livingB, fracA, () => { const edge = opening(); return movesFirst(a, b, edge.a, edge.b, battle); });
      const clocks = raceClocks(sideA, sideB);
      bestAnswerToP2.set(b, Math.max(bestAnswerToP2.get(b) ?? -Infinity, whileAlive.effFracA - whileAlive.effFracB));
      bestAnswerToP1.set(a, Math.max(bestAnswerToP1.get(a) ?? -Infinity, whileAlive.effFracB - whileAlive.effFracA));
      const sign = pairSign(duel, sideA, sideB, clocks, battle);
      const weight = a.isActive && b.isActive ? EVAL_WEIGHTS.activePair : 1;
      sum += weight * pairValue(sign, inputs.effHp(a), inputs.effHp(b));
      totalWeight += weight;
    }
  }
  const coverage = coverageFrom(bestAnswerToP2, bestAnswerToP1, inputs.effHp);
  return { matchup: totalWeight > 0 ? sum / totalWeight : 0, coverage };
}
