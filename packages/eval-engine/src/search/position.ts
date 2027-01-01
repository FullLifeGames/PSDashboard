import { createMatchupCache, unansweredMons, type MatchupCache, type StaticRuleset } from '../eval-function.ts';
import {
  advancePosition, createRootPosition, positionBattle, type ChoiceOption, type SimPosition,
} from '../forward-model.ts';
import {
  attachLines, cellKey, foldTrends, meanTrend, playedChoicesOf, rankFromMatrix,
  selectExpansionCells, selectTieProbeCells, toResult, TOP_EXPANSION, type PvStep, type Ranked,
} from '../rank.ts';
import { koOddsForOptions } from '../cell-blend.ts';
import { playedBoundsOf, rulesOfBattle } from '../branch/action-bound.ts';
import type { CellValue, SearchExecutor } from '../orchestrator.ts';
import type { CellDraw, EvalCellJob, EvalResult, EvalSettings, RankedChoice } from '../types.ts';
import { countFainted, leafValue } from './leaf.ts';
import { cellSeeds } from './root-quantile.ts';
import { sampleCell, type CellSample } from './cell-sampler.ts';
import { treeCellSample } from './tree-cell.ts';
import { probeDraw } from './trend-probe.ts';
import { cellValueOf, deepenVerifiedCell, lightOptions, VERIFY_CHEAP, VERIFY_DEEPEN_COVER, VERIFY_LIGHT, VERIFY_PLAIN_DRAWS, type CheapDeepening } from './verify-cell.ts';
import { isCombined } from './hints.ts';
import { rootPools, searchOptions } from './options.ts';
import { listDraw } from './root-list.ts';
import { attachRootPayload, type RootPayload } from './root-payload.ts';
import { FORCED_ROOT_LEVEL, deepenWholeLevel, recordDeepenedCell, withStaticPicks, type DeepeningState } from './deepening.ts';
import { deepenForcedRoot, isForcedRoot } from './forced-root.ts';
import { forcedWinFor } from './forced-win.ts';
import { rootListOf, rootOptions, rootPayload } from './root-setup.ts';
import { applyForcedWin, forcedWinInput } from './forced-win-apply.ts';
import { perfCount, perfSync } from '../perf-trace.ts';
import { buildMatrix, cellValueMemo, guaranteedValues, maximinRows, minimaxColumns, type Matrix, type SearchCallbacks } from './matrix.ts';
import { benchOrder, callbacksToGiven, executorToGiven, resultToGiven } from './bench-order.ts';
import { playLines } from './lines.ts';
import { replacementPicker, type TurnScore } from './line-replacement.ts';
import { turnSearch } from './turn-search.ts';


/** Depth-1 search with alpha/beta cutoffs: `searchPosition`'s score, interval and, with `rows`, its tops. */
export function subSearchDepth1(
  serializedBattle: string,
  settings: EvalSettings,
  matchupCache: MatchupCache = createMatchupCache(settings.ruleset),
  light: boolean | 'verify' = false,
  rows = true,
): EvalResult {
  const root = createRootPosition(serializedBattle, settings.ruleset);
  const battle = positionBattle(root);
  if (battle.ended) {
    return { score: leafValue(battle, matchupCache), interval: 0, depthCompleted: settings.depth, perSide: { p1: [], p2: [] } };
  }
  const tera = settings.tera ?? true;
  const full1 = searchOptions(root, 'p1', { tera, keep: settings.keepPlayed?.p1Slots, sleepClause: settings.sleepClause, played: settings.keepPlayed });
  const full2 = searchOptions(root, 'p2', { tera, keep: settings.keepPlayed?.p2Slots, sleepClause: settings.sleepClause, played: settings.keepPlayed });
  const p1Options = light ? lightOptions(root, 'p1', full1, light === 'verify') : full1;
  const p2Options = light ? lightOptions(root, 'p2', full2, light === 'verify') : full2;
  if (p1Options.length === 0 || p2Options.length === 0) {
    return searchOn(serializedBattle, settings, undefined, matchupCache);
  }

  const cellValue = cellValueMemo(root, countFainted(battle), p1Options, p2Options, settings.samples, matchupCache);
  if (!rows) return betweenBounds(guaranteedValues(cellValue, p1Options.length, p2Options.length), { p1: [], p2: [] });
  const { v1, bestI, bestIPunish } = maximinRows(cellValue, p1Options.length, p2Options.length);
  const { v2, bestJ, bestJPunish } = minimaxColumns(cellValue, p1Options.length, p2Options.length);
  const p1Top: RankedChoice = {
    choice: p1Options[bestI].choice, label: p1Options[bestI].label,
    worstCase: v1, expected: v1, ev: v1, punishedBy: p2Options[bestIPunish].label,
  };
  const p2Top: RankedChoice = {
    choice: p2Options[bestJ].choice, label: p2Options[bestJ].label,
    worstCase: -v2, expected: -v2, ev: -v2, punishedBy: p1Options[bestJPunish].label,
  };
  return betweenBounds({ v1, v2 }, { p1: [p1Top], p2: [p2Top] });
}

const betweenBounds = ({ v1, v2 }: { v1: number; v2: number }, perSide: EvalResult['perSide']): EvalResult =>
  ({ score: (v1 + v2) / 2, interval: Math.max(0, v2 - v1), depthCompleted: 1, perSide });

function subSearch(serializedBattle: string, settings: EvalSettings, matchupCache: MatchupCache): EvalResult {
  return settings.depth === 1
    ? subSearchDepth1(serializedBattle, settings, matchupCache)
    : searchOn(serializedBattle, settings, undefined, matchupCache, true);
}

interface Deepening extends DeepeningState {
  matrix: Matrix;
  root: SimPosition;
  baseDraws: Map<number, CellDraw[]>;
  rootValue: number;
  settings: EvalSettings;
  callbacks: SearchCallbacks | undefined;
  matchupCache: MatchupCache;
  ranked: Ranked;
}

// keepPlayed is a root-position hint: child positions have their own choice space.
function cellSubSearch(state: Deepening, i: number, j: number, depth: number): EvalResult {
  const child = state.matrix.children[i][j];
  return withStaticPicks(subSearch(child.serialized, { ...state.settings, depth: (depth - 1) as 1 | 2, samples: 1, keepPlayed: undefined }, state.matchupCache), child);
}

function deepenLevel(state: Deepening, depth: number, wholeLevel: boolean): boolean {
  if (wholeLevel) return deepenWholeLevel(state, depth, (i, j) => cellSubSearch(state, i, j, depth));
  const expandedThisLevel = new Set<number>();
  const budget = TOP_EXPANSION * 2;
  let used = 0;
  while (used < budget) {
    const wanted = selectExpansionCells(state.matrix, state.ranked, budget - used)
      .filter(([i, j]) => !expandedThisLevel.has(cellKey(i, j)));
    if (wanted.length === 0) break;

    for (const [i, j] of wanted) {
      if (state.callbacks?.shouldStop?.()) return true;
      recordDeepenedCell(state, i, j, cellSubSearch(state, i, j, depth), depth, expandedThisLevel);
      used += 1;
      state.callbacks?.onProgress?.({ done: used, total: budget, depth });
    }
    state.ranked = rankFromMatrix(state.matrix, state.rootValue);
  }
  return false;
}

// A decisive cell of several draws is probed from each base draw against its own leaf: one draw vs the mean is noise.
function applyTrendLayers(
  state: Deepening,
  result: EvalResult,
  p1Options: ChoiceOption[],
  p2Options: ChoiceOption[],
  restrictCandidates: boolean,
  stopped: boolean,
): EvalResult {
  if (!(!stopped && !restrictCandidates && !isCombined(p1Options) && !isCombined(p2Options))) return result;
  const settings: EvalSettings = { ...state.settings, depth: 1, samples: 1, keepPlayed: undefined };
  const search = (serialized: string) => subSearchDepth1(serialized, settings, state.matchupCache, false, false);
  const played = playedChoicesOf(result, state.settings.keepPlayed, rulesOfBattle(positionBattle(state.root)));
  const probes = selectTieProbeCells(state.matrix, result, state.trendMap, played);
  for (const [i, j] of probes) {
    const draws = state.baseDraws.get(cellKey(i, j));
    const trend = draws
      ? meanTrend(draws.map(draw => probeDraw(state.root, p1Options[i].choice, p2Options[j].choice, draw, search, state.matchupCache).trend))
      : search(state.matrix.children[i][j].serialized).score - state.staticValues[i][j];
    state.trendMap.set(cellKey(i, j), trend);
  }
  return foldTrends(state.matrix, result, state.trendMap, probes, played);
}

/** The root search on the canonical bench order; choices, partials included, come back in the given board's slots. */
export function searchPosition(
  serializedBattle: string,
  settings: EvalSettings,
  callbacks?: SearchCallbacks,
  matchupCache: MatchupCache = createMatchupCache(settings.ruleset),
  restrictCandidates = false,
): EvalResult {
  const order = restrictCandidates ? null : benchOrder(serializedBattle);
  if (!order) return searchOn(serializedBattle, settings, callbacks, matchupCache, restrictCandidates);
  return resultToGiven(order, searchOn(order.serialized, settings, callbacksToGiven(order, callbacks), matchupCache, restrictCandidates));
}

function replacementTurn(serialized: string, settings: EvalSettings, matchupCache: MatchupCache): EvalResult {
  return turnSearch(serialized, settings, matchupCache) ?? searchPosition(serialized, settings, undefined, matchupCache);
}

function deepenRoot(
  state: Deepening, root: SimPosition, payload: RootPayload, first: EvalResult, restrictCandidates: boolean,
): { result: EvalResult; stopped: boolean } {
  const { matrix, rootValue, callbacks, settings } = state;
  let result = first;
  let stopped = false;
  let firstLevel = 2;
  if (!restrictCandidates && isForcedRoot(root)) {
    firstLevel = FORCED_ROOT_LEVEL + 1;
    stopped = deepenForcedRoot(state, (serialized, turn) => replacementTurn(serialized, turn, state.matchupCache));
    if (!stopped) {
      state.ranked = rankFromMatrix(matrix, rootValue);
      attachLines(matrix, state.ranked, state.pvByCell);
      result = toResult(state.ranked, FORCED_ROOT_LEVEL);
      attachRootPayload(result, payload);
      callbacks?.onPartial?.(result);
    }
  }
  for (let depth = firstLevel; depth <= settings.depth && !stopped; depth++) {
    if (callbacks?.shouldStop?.()) break;
    if (deepenLevel(state, depth, !restrictCandidates && depth === 2)) {
      stopped = true;
      break;
    }
    state.ranked = rankFromMatrix(matrix, rootValue);
    attachLines(matrix, state.ranked, state.pvByCell);
    result = toResult(state.ranked, depth);
    attachRootPayload(result, payload);
    callbacks?.onPartial?.(result);
  }
  return { result, stopped };
}

function searchOn(
  serializedBattle: string,
  settings: EvalSettings,
  callbacks?: SearchCallbacks,
  matchupCache: MatchupCache = createMatchupCache(settings.ruleset),
  restrictCandidates = false,
): EvalResult {
  const root = createRootPosition(serializedBattle, settings.ruleset);
  const battle = positionBattle(root);
  if (battle.ended) {
    const score = leafValue(battle, matchupCache);
    return { score, interval: 0, depthCompleted: settings.depth, perSide: { p1: [], p2: [] } };
  }

  const rootValue = leafValue(battle, matchupCache);
  const { p1Options, p2Options } = rootOptions(root, settings, restrictCandidates, matchupCache);
  const progress = { done: 0, total: Math.max(p1Options.length * p2Options.length, 1) };

  const matrix = buildMatrix(root, p1Options, p2Options, settings.samples, 1, callbacks, progress, matchupCache, !restrictCandidates);
  const payload = rootPayload(battle, matrix, p1Options, p2Options, matchupCache, restrictCandidates, settings);
  const state: Deepening = {
    matrix, blends: matrix.blends, staticValues: matrix.values.map(row => [...row]), trendMap: new Map<number, number>(),
    pvByCell: new Map<number, PvStep[]>(), root, baseDraws: matrix.baseDraws, rootValue, settings, callbacks, matchupCache,
    ranked: rankFromMatrix(matrix, rootValue),
  };
  let result = toResult(state.ranked, 1);
  attachRootPayload(result, payload);
  callbacks?.onPartial?.(result);

  const levels = deepenRoot(state, root, payload, result, restrictCandidates);
  result = levels.result;
  const { stopped } = levels;

  const proverRanking = applyTrendLayers(state, result, p1Options, p2Options, restrictCandidates, stopped);
  if (!restrictCandidates && settings.prove !== false) {
    applyForcedWin(result, perfSync('prover', () => forcedWinFor(root, forcedWinInput(proverRanking, settings))));
  }
  return result;
}

const turnScore: TurnScore = (serialized, settings, matchupCache) => subSearchDepth1(serialized, settings, matchupCache, true).score;

/** The single-threaded SearchExecutor, the orchestrator's reference and fallback; one position under one rule set. */
export function createLocalExecutor(serializedBattle: string, ruleset: StaticRuleset = 'standard'): SearchExecutor {
  const order = benchOrder(serializedBattle);
  const lines: SearchExecutor['lines'] = async input => playLines(serializedBattle, ruleset, input, replacementPicker(ruleset, turnScore));
  if (!order) return { ...localExecutorOn(serializedBattle, ruleset), lines };
  // the lines replay on the given board (their choices and slot choices name its bench), not on the canonical one
  return { ...executorToGiven(order, localExecutorOn(order.serialized, ruleset)), lines };
}

function deepenVerifyJob(
  value: CellValue, cell: CellSample, deepen: EvalSettings, matchupCache: MatchupCache, gameType: 'singles' | 'doubles',
): void {
  const full = (child: SimPosition) => { perfCount('verify-sub-full'); return subSearch(child.serialized, deepen, matchupCache).score; };
  const mode = VERIFY_CHEAP[gameType];
  const cheap: CheapDeepening | undefined = mode === 'off' ? undefined : {
    price: child => { perfCount('verify-sub-light'); return subSearchDepth1(child.serialized, deepen, matchupCache, 'verify').score; },
    statesOnly: mode === 'states',
    minWeight: VERIFY_LIGHT.minWeight,
  };
  deepenVerifiedCell(value, cell, full, VERIFY_DEEPEN_COVER[gameType], cheap);
}

function plainValue(root: SimPosition, job: EvalCellJob, matchupCache: MatchupCache): { value: number; ended: boolean } {
  if (job.listDraw) return { value: listDraw(root, job.p1Choice, job.p2Choice, matchupCache), ended: false };
  const child = advancePosition(root, job.p1Choice, job.p2Choice, cellSeeds(root, job.p1Choice, job.p2Choice)[0]);
  const battle = positionBattle(child);
  const tree = job.deepen === undefined ? treeCellSample(root, job.p1Choice, job.p2Choice, matchupCache, () => child) : null;
  if (tree) return { value: tree.value, ended: tree.ended };
  if (job.deepen === undefined || battle.ended) return { value: leafValue(battle, matchupCache), ended: battle.ended };
  perfCount('answer-sub-light');
  return { value: subSearchDepth1(child.serialized, job.deepen, matchupCache, !job.everyAction).score, ended: false };
}

function localExecutorOn(serializedBattle: string, ruleset: StaticRuleset): SearchExecutor {
  const matchupCache = createMatchupCache(ruleset);
  const root = createRootPosition(serializedBattle, ruleset);
  return {
    async choices(tera, keepPlayed, sleepClause, order) {
      const battle = positionBattle(root);
      const { p1Options: p1, p2Options: p2 } = rootOptions(root, { depth: 1, samples: 1, tera, keepPlayed, sleepClause }, false, matchupCache, order);
      const playedBounds = playedBoundsOf(battle, keepPlayed);
      return {
        p1, p2,
        rootValue: leafValue(battle, matchupCache),
        rootEnded: battle.ended,
        koOdds: {
          p1: koOddsForOptions(battle, 'p1', p1.map(option => option.choice)),
          p2: koOddsForOptions(battle, 'p2', p2.map(option => option.choice)),
        },
        unanswered: unansweredMons(battle, matchupCache),
        ...(playedBounds ? { playedBounds } : {}),
        ...(keepPlayed?.prevented ? { rules: rulesOfBattle(battle) } : {}),
        ...(isForcedRoot(root) ? { forced: true } : {}),
      };
    },
    rootPools: async (tera, played, sleepClause) => rootPools(root, { tera, sleepClause, played }),
    rootList: async (settings, order) => rootListOf(root, settings, matchupCache, order),
    async evalCells(jobs, onDone) {
      const out: CellValue[] = [];
      const rootFainted = countFainted(positionBattle(root));
      const gameType = positionBattle(root).gameType === 'doubles' ? 'doubles' : 'singles';
      let completed = 0;
      for (const job of jobs) {
        if (job.plain) {
          out.push({ i: job.i, j: job.j, ...plainValue(root, job, matchupCache) });
          completed += 1;
          onDone?.(completed);
          continue;
        }
        const { deepen } = job;
        const cell = sampleCell(root, rootFainted, job.p1Choice, job.p2Choice, job.samples, matchupCache, true, deepen ? VERIFY_PLAIN_DRAWS : undefined);
        const value = cellValueOf(job, cell);
        if (deepen) deepenVerifyJob(value, cell, deepen, matchupCache, gameType);
        out.push(value);
        completed += 1;
        onDone?.(completed);
      }
      return out;
    },
    async subSearch(job) {
      if (job.draw) return probeDraw(root, job.p1Choice, job.p2Choice, job.draw, serialized => subSearchDepth1(serialized, job.settings, matchupCache, false, false), matchupCache);
      const child = advancePosition(root, job.p1Choice, job.p2Choice, cellSeeds(root, job.p1Choice, job.p2Choice)[0]);
      if (job.turn) return replacementTurn(child.serialized, job.settings, matchupCache);
      return withStaticPicks(subSearch(child.serialized, job.settings, matchupCache), child);
    },
    async prove(input) {
      return forcedWinFor(root, input);
    },
  };
}
