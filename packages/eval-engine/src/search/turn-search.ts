import type { MatchupCache } from '../eval-function.ts';
import { createRootPosition, positionBattle } from '../forward-model.ts';
import { rankFromMatrix, toResult } from '../rank.ts';
import type { EvalResult, EvalSettings } from '../types.ts';
import { benchOrder, resultToGiven } from './bench-order.ts';
import { isForcedRoot } from './forced-root.ts';
import { isCombined } from './hints.ts';
import { countFainted, leafValue } from './leaf.ts';
import { cellValueMemo, guaranteedValues } from './matrix.ts';
import { rootOptions } from './root-setup.ts';

const NO_ROWS: EvalResult['perSide'] = { p1: [], p2: [] };

/** The solved value of the turn after a replacement, rows for combined lists only; null: `searchPosition` answers. */
export function turnSearch(serializedBattle: string, settings: EvalSettings, matchupCache: MatchupCache): EvalResult | null {
  const order = benchOrder(serializedBattle);
  const root = createRootPosition(order?.serialized ?? serializedBattle, settings.ruleset);
  const battle = positionBattle(root);
  if (battle.ended || isForcedRoot(root)) return null;
  const { p1Options, p2Options } = rootOptions(root, settings, false, matchupCache);
  if (p1Options.length === 0 || p2Options.length === 0) return null;

  const cellValue = cellValueMemo(root, countFainted(battle), p1Options, p2Options, settings.samples, matchupCache, true);
  const named = isCombined(p1Options) || isCombined(p2Options);
  // Rows need the whole matrix; single-slot rows would also need the trend layer, which does not run here.
  if (!named) {
    const { v1, v2 } = guaranteedValues(cellValue, p1Options.length, p2Options.length);
    // Exact equality: `toResult` clamps the solved value to [v1, v2], so only a closed interval fixes the score.
    if (v1 === v2) return { score: v1, interval: 0, depthCompleted: 1, perSide: NO_ROWS };
  }
  const values = p1Options.map((_, i) => p2Options.map((__, j) => cellValue(i, j)));
  const ended = values.map(cells => cells.map(() => false));
  const result = toResult(rankFromMatrix({ p1Options, p2Options, values, ended }, leafValue(battle, matchupCache)), 1);
  if (!named) return { ...result, perSide: NO_ROWS };
  return order ? resultToGiven(order, result) : result;
}
