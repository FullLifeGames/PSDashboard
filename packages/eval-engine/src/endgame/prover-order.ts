import type { Battle, Pokemon } from '@pkmn/sim';
import { sideIndex } from '@fulllifegames/replay-core';
import { planCellEvents, type CellEvent } from '../cell-blend.ts';
import { standingBody } from '../cell-defender.ts';
import type { MatchupCache } from '../eval-function.ts';
import { positionBattle, type ChoiceOption } from '../forward-model.ts';
import { boundaryEvent, moveAccuracy } from '../ko-odds.ts';
import { leafValue } from '../search/leaf.ts';
import { singleMoveFraction } from '../score/threat.ts';
import type { ForcedWinCaveat, ForcedWinOpen, ForcedWinProof } from '../types.ts';
import { percentBelowSure } from '../prose/phrases.ts';
import type { EndgameChildren } from './children.ts';
import { splitOutcome } from '../search/secondary-classes.ts';
import { splitClassKey } from './prover-helping.ts';


export type Side = 'p1' | 'p2';
export interface Proven {
  mass: number;
  turns: number;
  caveat: ForcedWinCaveat;
  within: number[];
  /** The most the mass can still reach: dice no pass has played count as won. */
  reach: number;
  /** The stalling move whose repeat the proof delays; absent when no cell of the proof leans on a delay. */
  delay?: string;
}
export interface Cell extends EndgameChildren { reply: ChoiceOption; p1Choice: string; p2Choice: string }
export interface CellProof { cell: Cell; proofs: Proven[]; proven: Proven }

export const NONE: Proven = { mass: 0, turns: 0, caveat: 'none', within: [0], reach: 0 };
export const OPEN: Proven = { ...NONE, reach: 1 };
export const WON: Proven = { mass: 1, turns: 0, caveat: 'none', within: [1], reach: 1 };
export const SURE = 1 - 1e-9;

export const withinAt = (within: number[], turn: number): number => within[Math.min(Math.max(turn, 0), within.length - 1)];

export const minWithin = (all: number[][], turns: number): number[] =>
  Array.from({ length: turns + 1 }, (_, turn) => Math.min(...all.map(won => withinAt(won, turn))));

export function sumWithin(credited: Array<[number, number[]]>, delayShare: number, turns: number): number[] {
  const within = [0];
  for (let turn = 1; turn <= turns; turn++) within.push(credited.reduce((sum, [share, won]) => sum + share * withinAt(won, turn - 1), delayShare * within[turn - 1]));
  return within;
}

export const proofCaveat = (proven: Proven): ForcedWinCaveat => (proofTurns(proven) === 1 && proven.caveat === 'middle-roll' ? 'none' : proven.caveat);

export function proofTurns({ mass, turns, within }: Proven): number {
  if (mass >= 1) return turns;
  const printed = percentBelowSure(mass);
  const first = within.findIndex(share => percentBelowSure(share) === printed);
  return first >= 0 && first < turns ? first : turns;
}

export const other = (side: Side): Side => (side === 'p1' ? 'p2' : 'p1');

/** Won by the side: `battle.winner` is the player's name ('' on a tie). */
export const wonBy = (battle: Battle, side: Side): boolean => battle.ended && battle.winner === battle.sides[sideIndex(side)].name;

export function firstMoveId(choice: string): string | null {
  for (const part of choice.split(',')) {
    const tokens = part.trim().split(' ');
    if (tokens[0] === 'move' && tokens[1]) return tokens[1];
  }
  return null;
}

export function critable(battle: Battle, choice: string): boolean {
  const id = firstMoveId(choice);
  if (!id) return false;
  const move = battle.dex.moves.get(id);
  return move.exists && move.basePower > 0;
}

export function orderByRanking(options: ChoiceOption[], rootOrder: string[]): ChoiceOption[] {
  const rank = new Map(rootOrder.map((choice, index) => [choice, index]));
  return [...options].sort((a, b) => (rank.get(a.choice) ?? rootOrder.length) - (rank.get(b.choice) ?? rootOrder.length));
}

/** A move's place in the prover's order: kill odds, else damage, else the rest; `rivals` are the side's other moves. */
export function moveScore(battle: Battle, attacker: Pokemon, defender: Pokemon, id: string, rivals: readonly string[]): number {
  const event = boundaryEvent(battle, attacker, defender, id);
  if (event) return 3 + event.pKill;
  const move = battle.dex.moves.get(id);
  const share = ownDamage(move) ? singleMoveFraction(attacker, defender, id, battle) : 0;
  if (!share) return powerScore(move);
  if (Math.round(share * defender.maxhp) >= defender.hp) return 3 + moveAccuracy(battle, move, attacker, defender);
  const weaker = rivals.map(rival => battle.dex.moves.get(rival))
    .filter(rival => !ownDamage(rival) && rival.basePower > 0 && singleMoveFraction(attacker, defender, rival.id, battle) < share);
  return Math.max(2, ...weaker.map(powerScore)) + share / 1e4;
}

type DexMove = ReturnType<Battle['dex']['moves']['get']>;
const ownDamage = (move: DexMove): boolean => !!move.damage || !!move.damageCallback;
const powerScore = (move: DexMove): number => (move.exists && move.basePower > 0 ? 2 + move.basePower / 1000 : 1);

/** Inner nodes: moves by `moveScore` of the first slot, switches last. */
export function orderByOdds(battle: Battle, side: Side, options: ChoiceOption[]): ChoiceOption[] {
  const attacker = standingBody(battle.sides[sideIndex(side)]);
  const defender = standingBody(battle.sides[sideIndex(other(side))]);
  const rivals = [...new Set(options.flatMap(option => firstMoveId(option.choice) ?? []))];
  const score = (option: ChoiceOption): number => {
    const id = firstMoveId(option.choice);
    if (!id) return 0;
    return attacker && defender ? moveScore(battle, attacker, defender, id, rivals) : powerScore(battle.dex.moves.get(id));
  };
  return options.map(option => ({ option, score: score(option) })).sort((a, b) => b.score - a.score).map(entry => entry.option);
}

export function openOf(root: Battle, cell: Cell, key: string | undefined, side: Side): ForcedWinOpen | undefined {
  const plan = planCellEvents(root, cell.p1Choice, cell.p2Choice);
  if (plan.kind !== 'events' || !key) return undefined;
  // An outcome keeps its effects behind a plus (`hit-nokill+brn`); the open class is read by its base outcome.
  const outcomes = splitClassKey(key)?.outcomes ?? [];
  return plan.events.map((event: CellEvent, index: number) => ({ event, outcome: outcomes[index] && splitOutcome(outcomes[index], event.secondary).base }))
    .filter(({ event }) => event.side === side)
    .map(({ event, outcome }): ForcedWinOpen | undefined => {
      const label = root.dex.moves.get(event.moveId).name;
      if (outcome === 'miss') return { side, moveId: event.moveId, label, odds: event.event.accuracy, kind: 'hit' };
      if (outcome === 'hit-nokill') return { side, moveId: event.moveId, label, odds: event.event.killFraction, kind: 'kill' };
      return undefined;
    })
    .find(open => open !== undefined);
}

export function openFields(root: Battle, side: Side, cells: CellProof[], cache: MatchupCache): Pick<ForcedWinProof, 'open' | 'openValue'> {
  if (cells.length === 0) return { openValue: null };
  const binding = cells.reduce((worst, proof) => (proof.proven.mass < worst.proven.mass ? proof : worst), cells[0]);
  let weight = 0;
  let sum = 0;
  let heaviest: { weight: number; key?: string } = { weight: 0 };
  binding.cell.children.forEach((child, index) => {
    const openShare = child.share * (1 - (binding.proofs[index]?.mass ?? 0));
    if (openShare <= 0) return;
    weight += openShare;
    sum += openShare * leafValue(positionBattle(child.position), cache);
    if (openShare > heaviest.weight) heaviest = { weight: openShare, key: child.key };
  });
  if (weight === 0) return { openValue: null };
  const open = openOf(root, binding.cell, heaviest.key, side);
  return { ...(open ? { open } : {}), openValue: sum / weight };
}

/** A drawn class dominates an unseen one that differs in one event: the side's own move knocked the target out. */
export function dominates(drawnKey: string, missingKey: string, events: CellEvent[], side: Side): boolean {
  const [drawnClass, missingClass] = [splitClassKey(drawnKey), splitClassKey(missingKey)];
  if (!drawnClass || !missingClass || drawnClass.order !== missingClass.order) return false;
  const [drawn, missing] = [drawnClass.outcomes, missingClass.outcomes];
  if (drawn.length !== missing.length || drawn.length !== events.length) return false;
  let differing = -1;
  for (let index = 0; index < drawn.length; index++) {
    if (drawn[index] === missing[index]) continue;
    if (differing >= 0) return false;
    differing = index;
  }
  if (differing < 0) return false;
  return events[differing].side === side && missing[differing] === 'hit-kill' && drawn[differing] === 'hit-nokill';
}
