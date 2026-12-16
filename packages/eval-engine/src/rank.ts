/** Pure ranking math over a computed value matrix; no @pkmn/sim import, so the main bundle can rank worker values. */

export { cellKey, reblendValue, TOP_EXPANSION } from './ranking/matrix.ts';
export type { PvStep, Ranked, ValueMatrix } from './ranking/matrix.ts';
export { solveMatrixGame } from './ranking/solve.ts';
export { attachLines, rankFromMatrix, selectExpansionCells, toResult } from './ranking/order.ts';
export { coreOf, GIMMICK_TOKENS, playedChoicesOf, selectTieProbeCells, TIE_EPSILON, TREND_MARGIN } from './ranking/ties.ts';
export { applyTrendExtrapolation, applyTrendTiebreak, foldTrends, meanTrend } from './ranking/trend.ts';
