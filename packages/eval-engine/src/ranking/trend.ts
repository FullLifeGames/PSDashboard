import { PROVER_ROOT_ROWS, type EvalResult } from '../types.ts';
import { cellKey, type ValueMatrix } from './matrix.ts';
import { MIN_TREND_WEIGHT, selectTieProbeCells, tieGroups, TREND_MARGIN, type PlayedChoices, type TieGroup, type TieRow } from './ties.ts';

/** The mean of a cell's trends in one shared sum order, so the sync search and the orchestrator book the same bits. */
export function meanTrend(trends: number[]): number {
  return trends.reduce((sum, trend) => sum + trend, 0) / trends.length;
}

const TREND_LAMBDA = 0.5;
// Shifts below this stay unapplied: single-seed trend probes carry sampling noise on this scale.
const TREND_SHIFT_FLOOR = 0.005;

function rowTrendValue(row: TieRow, matrix: ValueMatrix, trends: Map<number, number>, oppMix: number[]): number | null {
  let weightSum = 0;
  let weighted = 0;
  for (const [i, j] of row.cells) {
    const trend = matrix.ended[i][j] ? 0 : trends.get(cellKey(i, j));
    if (trend === undefined) return null;
    const weight = Math.max(oppMix[row.side === 'p1' ? j : i] ?? 0, MIN_TREND_WEIGHT);
    weightSum += weight;
    weighted += weight * trend;
  }
  if (weightSum === 0) return null;
  return weighted / weightSum;
}

function groupShifts(
  group: TieGroup,
  matrix: ValueMatrix,
  trends: Map<number, number>,
  oppMix: number[],
  lambda: number,
): { row: TieRow; shift: number }[] | null {
  const shifts: { row: TieRow; shift: number }[] = [];
  for (const row of group.outside ? [...group.rows, group.outside] : group.rows) {
    const value = rowTrendValue(row, matrix, trends, oppMix);
    if (value === null) return null;
    // Trends and matrix values are both p1-perspective, so the shift applies unsigned for both sides' groups.
    shifts.push({ row, shift: lambda * value });
  }
  return shifts;
}

function applyRowShift(matrix: ValueMatrix, side: 'p1' | 'p2', row: TieRow, shift: number): boolean {
  const own = side === 'p1'
    ? matrix.p1Options.findIndex(option => option.choice === row.entry.choice)
    : matrix.p2Options.findIndex(option => option.choice === row.entry.choice);
  if (own < 0) return false;
  if (side === 'p1') {
    for (let j = 0; j < matrix.values[own].length; j++) {
      matrix.values[own][j] = Math.max(-1, Math.min(1, matrix.values[own][j] + shift));
    }
  } else {
    for (let i = 0; i < matrix.values.length; i++) {
      matrix.values[i][own] = Math.max(-1, Math.min(1, matrix.values[i][own] + shift));
    }
  }
  const ownShift = side === 'p1' ? shift : -shift;
  row.entry.ev += ownShift;
  return true;
}

/** Folds the one-ply trend of the tied rows and the played row into `ev`; floors and the equilibrium stay unsolved. */
export function applyTrendExtrapolation(
  matrix: ValueMatrix,
  result: EvalResult,
  trends: Map<number, number>,
  lambda = TREND_LAMBDA,
  played?: PlayedChoices,
  limit?: number,
): boolean {
  if (lambda === 0) return false;
  const mixes = result.matrix?.mixes;
  if (!mixes) return false;
  let applied = false;
  for (const group of tieGroups(matrix, result, played, limit)) {
    const side = group.side;
    const oppMix = side === 'p1' ? mixes.p2 : mixes.p1;
    const shifts = groupShifts(group, matrix, trends, oppMix, lambda);
    if (!shifts) continue;
    for (const { row, shift } of shifts) {
      if (Math.abs(shift) < TREND_SHIFT_FLOOR) continue;
      if (applyRowShift(matrix, side, row, shift)) applied = true;
    }
  }
  if (applied) {
    for (const side of ['p1', 'p2'] as const) {
      result.perSide[side].sort((a, b) => b.ev - a.ev || b.worstCase - a.worstCase);
    }
  }
  return applied;
}

// Own-perspective trends; null when any row is unpriced, since a partial comparison is the asymmetry to avoid.
function groupRowTrends(
  group: TieRow[],
  matrix: ValueMatrix,
  trends: Map<number, number>,
  oppMix: number[],
): Map<string, number> | null {
  const rowTrend = new Map<string, number>();
  for (const row of group) {
    const value = rowTrendValue(row, matrix, trends, oppMix);
    if (value === null) return null;
    rowTrend.set(row.entry.choice, (row.side === 'p1' ? 1 : -1) * value);
  }
  return rowTrend;
}

/** Reorders the tied prefix by own-perspective trend; every trend is 1-ply vs static (mixed depths are the trap). */
export function applyTrendTiebreak(
  matrix: ValueMatrix,
  result: EvalResult,
  trends: Map<number, number>,
  limit?: number,
): void {
  const mixes = result.matrix?.mixes;
  if (!mixes) return;
  for (const { rows: group, side } of tieGroups(matrix, result, undefined, limit)) {
    const oppMix = side === 'p1' ? mixes.p2 : mixes.p1;
    const rowTrend = groupRowTrends(group, matrix, trends, oppMix);
    if (!rowTrend || rowTrend.size < group.length) continue;
    const spread = Math.max(...rowTrend.values()) - Math.min(...rowTrend.values());
    if (spread < TREND_MARGIN) continue;
    // Write back into the group's own slots: core-deduping can leave gaps in the tied prefix.
    const slots = group.map(row => row.listIndex).sort((a, b) => a - b);
    const reordered = group.map(row => row.entry)
      .sort((a, b) => rowTrend.get(b.choice)! - rowTrend.get(a.choice)!);
    const list = result.perSide[side];
    slots.forEach((slot, index) => { list[slot] = reordered[index]; });
  }
}

/** Shifts and reorders the whole tie groups in place; returns a copy ranked with the prover's root rows alone. */
export function foldTrends(
  matrix: ValueMatrix, result: EvalResult, trends: Map<number, number>, probes: [number, number][], played: PlayedChoices,
): EvalResult {
  const rows = (side: 'p1' | 'p2') => result.perSide[side].map(entry => ({ ...entry }));
  const proverMatrix = { ...matrix, values: matrix.values.map(row => [...row]) };
  const proverResult = { ...result, perSide: { p1: rows('p1'), p2: rows('p2') } };
  const own = new Set(selectTieProbeCells(matrix, result, new Map(), played, PROVER_ROOT_ROWS).map(([i, j]) => cellKey(i, j)));
  const proverTrends = new Map(trends);
  for (const [i, j] of probes) if (!own.has(cellKey(i, j))) proverTrends.delete(cellKey(i, j));
  applyTrendExtrapolation(proverMatrix, proverResult, proverTrends, undefined, played, PROVER_ROOT_ROWS);
  applyTrendTiebreak(proverMatrix, proverResult, proverTrends, PROVER_ROOT_ROWS);
  applyTrendExtrapolation(matrix, result, trends, undefined, played);
  applyTrendTiebreak(matrix, result, trends);
  return proverResult;
}
