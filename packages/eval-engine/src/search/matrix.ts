import type { MatchupCache } from '../eval-function.ts';
import { positionBattle, type ChoiceOption, type SimPosition } from '../forward-model.ts';
import { cellKey, type ValueMatrix } from '../rank.ts';
import type { CellBlend, CellDraw, EvalResult, KoOddsMismatch, SearchProgress } from '../types.ts';
import { countFainted } from './leaf.ts';
import { sampleCell } from './cell-sampler.ts';


/** The progress, partial-result and stop hooks a search calls. */
export interface SearchCallbacks {
  onProgress?(progress: SearchProgress): void;
  onPartial?(result: EvalResult): void;
  /** Checked between matrix cells; returning true stops deepening (current result is returned). */
  shouldStop?(): boolean;
}

export interface Matrix extends ValueMatrix {
  /** children[i][j]: first-seed child position (kept for deepening). */
  children: SimPosition[][];
  blends: Map<number, CellBlend>;
  diagnostics: KoOddsMismatch[];
  /** cellKey(i, j) to the base draws behind the cell, where it has more than the first seed's. */
  baseDraws: Map<number, CellDraw[]>;
}

export function buildMatrix(
  position: SimPosition,
  p1Options: ChoiceOption[],
  p2Options: ChoiceOption[],
  samples: number,
  depth: number,
  callbacks: SearchCallbacks | undefined,
  progress: { done: number; total: number },
  matchupCache: MatchupCache,
  blendRoot = false,
): Matrix {
  const rootFainted = countFainted(positionBattle(position));
  const values: number[][] = [];
  const ended: boolean[][] = [];
  const children: SimPosition[][] = [];
  const blends = new Map<number, CellBlend>();
  const diagnostics: KoOddsMismatch[] = [];
  const baseDraws = new Map<number, CellDraw[]>();

  for (let i = 0; i < p1Options.length; i++) {
    values.push([]);
    ended.push([]);
    children.push([]);
    for (let j = 0; j < p2Options.length; j++) {
      const cell = sampleCell(position, rootFainted, p1Options[i].choice, p2Options[j].choice, samples, matchupCache, blendRoot);
      values[i].push(cell.value);
      ended[i].push(cell.ended);
      children[i].push(cell.firstChild);
      if (cell.blend) blends.set(cellKey(i, j), cell.blend);
      if (cell.baseDraws) baseDraws.set(cellKey(i, j), cell.baseDraws);
      if (cell.diagnostic) diagnostics.push({ ...cell.diagnostic, i, j });
      progress.done += 1;
      callbacks?.onProgress?.({ done: progress.done, total: progress.total, depth });
    }
  }

  return { p1Options, p2Options, values, ended, children, blends, diagnostics, baseDraws };
}

/** Memoized cell sampler over the root's option lists: the plain seed average, or a root cell with `blendRoot`. */
export function cellValueMemo(
  root: SimPosition,
  rootFainted: number,
  p1Options: ChoiceOption[],
  p2Options: ChoiceOption[],
  samples: number,
  matchupCache: MatchupCache,
  blendRoot = false,
): (i: number, j: number) => number {
  const cellMemo = new Map<number, number>();
  return (i, j) => {
    const key = cellKey(i, j);
    let value = cellMemo.get(key);
    if (value === undefined) {
      value = sampleCell(root, rootFainted, p1Options[i].choice, p2Options[j].choice, samples, matchupCache, blendRoot).value;
      cellMemo.set(key, value);
    }
    return value;
  };
}

/** Pass A: v1 = max_i min_j with alpha cutoffs (first encounter wins ties). */
export function maximinRows(
  cellValue: (i: number, j: number) => number,
  rows: number,
  cols: number,
): { v1: number; bestI: number; bestIPunish: number } {
  let v1 = -Infinity;
  let bestI = 0;
  let bestIPunish = 0;
  for (let i = 0; i < rows; i++) {
    let rowMin = Infinity;
    let punish = 0;
    let cut = false;
    for (let j = 0; j < cols; j++) {
      const value = cellValue(i, j);
      if (value < rowMin) {
        rowMin = value;
        punish = j;
      }
      if (rowMin < v1) {
        cut = true;
        break;
      }
    }
    if (!cut && rowMin > v1) {
      v1 = rowMin;
      bestI = i;
      bestIPunish = punish;
    }
  }
  return { v1, bestI, bestIPunish };
}

export function minimaxColumns(
  cellValue: (i: number, j: number) => number,
  rows: number,
  cols: number,
): { v2: number; bestJ: number; bestJPunish: number } {
  let v2 = Infinity;
  let bestJ = 0;
  let bestJPunish = 0;
  for (let j = 0; j < cols; j++) {
    let colMax = -Infinity;
    let punish = 0;
    let cut = false;
    for (let i = 0; i < rows; i++) {
      const value = cellValue(i, j);
      if (value > colMax) {
        colMax = value;
        punish = i;
      }
      if (colMax > v2) {
        cut = true;
        break;
      }
    }
    if (!cut && colMax < v2) {
      v2 = colMax;
      bestJ = j;
      bestJPunish = punish;
    }
  }
  return { v2, bestJ, bestJPunish };
}

function bestFloor(
  value: (own: number, other: number) => number, owns: number[], others: number[],
): { floor: number; best: number; floors: number[]; order: number[] } {
  const order = [...others];
  const floors: number[] = [];
  let floor = -Infinity;
  let best = owns[0];
  for (const own of owns) {
    let low = Infinity;
    let refuting = 0;
    for (let at = 0; at < order.length && low > floor; at++) {
      const cell = value(own, order[at]);
      if (cell < low) { low = cell; refuting = at; }
    }
    order.unshift(...order.splice(refuting, 1));
    floors[own] = low;
    if (low > floor) { floor = low; best = own; }
  }
  return { floor, best, floors, order };
}

/** Both sides' guaranteed values, v1 <= v2, the last refuting answer asked first; a tie names no fixed row. */
export function guaranteedValues(
  cellValue: (i: number, j: number) => number, rows: number, cols: number,
): { v1: number; v2: number; row: number; column: number } {
  const indices = (length: number) => Array.from({ length }, (_, index) => index);
  const p1 = bestFloor(cellValue, indices(rows), indices(cols));
  const strongest = indices(rows).sort((a, b) => p1.floors[b] - p1.floors[a]);
  const p2 = bestFloor((j, i) => -cellValue(i, j), p1.order, strongest);
  return { v1: p1.floor, v2: -p2.floor, row: p1.best, column: p2.best };
}
