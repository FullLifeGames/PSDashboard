import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { logRules } from '@fulllifegames/replay-core';
import { configureSearchBudget, loadSimMods, parsePlayedActions, parseSearchBudget, replacementRounds, type EvalResult } from '@fulllifegames/eval-engine';
import { useFormatOffersTera } from '../../../src/hooks/useFormatOffersTera';
import { useEvalView, type EvalViewInputs } from '../../../src/hooks/useEvalView';
import type { useEvaluation } from '../../../src/hooks/useEvaluation';
import type { TeamBuildSources } from '../../../src/lib/eval-acquire';
import { evalGraph, evalResult } from '../fixtures/eval-result';
import { replayFixture } from '../fixtures/replay';

type Evaluation = ReturnType<typeof useEvaluation>;

await loadSimMods('gen9championsou');

const { replayData, snapshots } = replayFixture('singles');

interface EvalShape {
  status?: Evaluation['status'];
  result?: EvalResult | null;
  resultTag?: string | null;
  graph?: Evaluation['graph'];
  prefs?: Partial<Evaluation['prefs']>;
  stopped?: Evaluation['stopped'];
}

function evaluationOf(shape: EvalShape = {}) {
  const spies = { evaluate: vi.fn(), runGraphSweep: vi.fn(), markStale: vi.fn(), reset: vi.fn(), clearGraph: vi.fn(), dropGraphFrom: vi.fn(), setPrefs: vi.fn() };
  const prefs = { depth: 1, samples: 1, mode: 'matrix', autoAnalyze: false, tera: 'auto', ...shape.prefs } as Evaluation['prefs'];
  const evaluation = {
    ...spies, prefs, status: shape.status ?? 'idle', result: shape.result ?? null, resultTag: shape.resultTag ?? null, stopped: shape.stopped ?? null,
    graph: shape.graph ?? evalGraph('singles', { scores: Array(10).fill(null), results: Array(10).fill(null), settings: Array(10).fill(null) }),
  } as unknown as Evaluation;
  return { evaluation, spies };
}

const sources = { teamText: '', effectiveP1Info: null, effectiveP2Info: null, usageStats: { stats: null }, setAssumptions: { assumptions: null }, hpEvidence: [], getInferredSpreads: async () => undefined } as unknown as TeamBuildSources;

function inputs(evaluation: Evaluation, overrides: Partial<EvalViewInputs> = {}): EvalViewInputs {
  return {
    replayData, snapshots, evaluation, replayGameType: 'singles', evalIsDoubles: false, viewTurn: 3, viewLine: 'main',
    viewingVariation: false, liveTip: false, liveEvalView: false, evalViewKey: 'main:3', serializedAtView: null,
    liveEvalStatus: 'idle', tip: null, tipEvalStatus: 'idle', analysisTurn: 3, analyzableTurns: 6, branching: false, executing: false, branchPreparing: false,
    playOutActive: false, replacementPending: false, smogonPending: false, ended: false,
    acquire: { acquireBranchPosition: vi.fn(), acquireReplayPosition: vi.fn(), makeReplayAcquire: vi.fn(), makeSweepAcquireAll: vi.fn(() => vi.fn()) },
    sources, bringOnlyLists: null, setsFingerprint: 'fp1', sensitivityTargetsFor: vi.fn(async () => []), editedP1Info: null, editedP2Info: null,
    historyLength: 0, setVariationScores: vi.fn(),
    ...overrides,
  };
}

describe('useEvalView', () => {
  test('resolves the format switches: Tera, Sleep Clause, and whether the format is evaluable', () => {
    const { evaluation } = evaluationOf();
    const singles = renderHook(() => useEvalView(inputs(evaluation)));
    expect(singles.result.current).toMatchObject({ effectiveSleepClause: true, evalAvailable: true });
    expect(singles.result.current.effectiveTera).toBe(false);
    const triples = renderHook(() => useEvalView(inputs(evaluation, { replayGameType: 'triples' })));
    expect(triples.result.current.evalAvailable).toBe(false);
    const empty = renderHook(() => useEvalView(inputs(evaluation, { replayData: null, snapshots: [] })));
    expect(empty.result.current.evalAvailable).toBe(false);
    const undeclared = { ...replayData, log: replayData.log.replace(/^\|rule\|Sleep Clause Mod:.*\n/m, '') };
    expect(renderHook(() => useEvalView(inputs(evaluation, { replayData: undeclared }))).result.current.effectiveSleepClause).toBe(false);
  });

  test('resolves the rule set from the replay format and hands it to Evaluate and the sweep', () => {
    const { evaluation, spies } = evaluationOf();
    const standard = renderHook(() => useEvalView(inputs(evaluation)));
    expect(standard.result.current.effectiveRuleset).toBe('standard');
    const champions = { ...replayData, id: 'gen9championsou-2695399689', formatid: 'gen9championsou' };
    const view = renderHook(() => useEvalView(inputs(evaluation, { replayData: champions })));
    expect(view.result.current.effectiveRuleset).toBe('champions');
    act(() => view.result.current.handleEvaluate());
    expect(spies.evaluate.mock.calls[0][0]).toMatchObject({ ruleset: 'champions' });
    act(() => view.result.current.handleAnalyzeGame());
    expect(spies.runGraphSweep.mock.calls[0][0]).toMatchObject({ ruleset: 'champions' });
    const vgc = { ...replayData, id: 'gen9vgc2026regi-2630181744', formatid: 'gen9vgc2026regi' };
    expect(renderHook(() => useEvalView(inputs(evaluation, { replayData: vgc }))).result.current.effectiveRuleset).toBe('vgc');
  });

  test('a new game keys its tip apart from the turn once it is played; a replay keeps every key', () => {
    const { evaluation, spies } = evaluationOf();
    const game = { ...replayData, id: 'newgame-abcdefghij', formatid: 'gen9ou' };
    const atTip = renderHook(() => useEvalView(inputs(evaluation, { replayData: game, viewTurn: snapshots.length, evalViewKey: `main:${snapshots.length}` })));
    act(() => atTip.result.current.handleEvaluate());
    expect(spies.evaluate.mock.calls.at(-1)![0]).toMatchObject({ cacheKey: `newgame-abcdefghij:${snapshots.length}t:fp1` });
    const played = renderHook(() => useEvalView(inputs(evaluation, { replayData: game, viewTurn: 3, evalViewKey: 'main:3' })));
    act(() => played.result.current.handleEvaluate());
    expect(spies.evaluate.mock.calls.at(-1)![0]).toMatchObject({ cacheKey: 'newgame-abcdefghij:3:fp1' });
    const replay = renderHook(() => useEvalView(inputs(evaluation, { viewTurn: snapshots.length, evalViewKey: `main:${snapshots.length}` })));
    act(() => replay.result.current.handleEvaluate());
    expect(spies.evaluate.mock.calls.at(-1)![0]).toMatchObject({ cacheKey: `${replayData.id}:${snapshots.length}:fp1` });
  });

  test('the sweeps of a game key its open tip apart too, so an analysis made before the turn was played never serves the played turn', () => {
    const { evaluation, spies } = evaluationOf();
    const game = { ...replayData, id: 'newgame-abcdefghij', formatid: 'gen9ou' };
    const tip = snapshots.length;
    const view = renderHook(() => useEvalView(inputs(evaluation, { replayData: game, viewTurn: tip, evalViewKey: `main:${tip}` })));
    act(() => view.result.current.handleAnalyzeGame());
    const sweep = spies.runGraphSweep.mock.calls.at(-1)![0] as { cacheKeyFor: (turn: number) => string };
    expect(sweep.cacheKeyFor(tip)).toBe(`newgame-abcdefghij:${tip}t:fp1`);
    expect(sweep.cacheKeyFor(tip - 1)).toBe(`newgame-abcdefghij:${tip - 1}:fp1`);
    act(() => view.result.current.analyzeTurnNow(tip));
    expect((spies.runGraphSweep.mock.calls.at(-1)![0] as { cacheKeyFor: (turn: number) => string }).cacheKeyFor(tip)).toBe(`newgame-abcdefghij:${tip}t:fp1`);
    const replay = renderHook(() => useEvalView(inputs(evaluation, { viewTurn: tip, evalViewKey: `main:${tip}` })));
    act(() => replay.result.current.handleAnalyzeGame());
    expect((spies.runGraphSweep.mock.calls.at(-1)![0] as { cacheKeyFor: (turn: number) => string }).cacheKeyFor(tip)).toBe(`${replayData.id}:${tip}:fp1`);
  });

  test('a game that grows drops the graph entry of its old tip, which was swept before the turn was played; a replay and a shrinking record keep theirs', () => {
    const { evaluation, spies } = evaluationOf();
    const game = { ...replayData, id: 'newgame-abcdefghij', formatid: 'gen9ou' };
    const tip = snapshots.length;
    const grown = [...snapshots, { ...snapshots[snapshots.length - 1], turn: tip + 1 }];
    const { rerender } = renderHook((props: EvalViewInputs) => useEvalView(props), { initialProps: inputs(evaluation, { replayData: game }) });
    expect(spies.dropGraphFrom).not.toHaveBeenCalled();
    rerender(inputs(evaluation, { replayData: game, snapshots: grown }));
    expect(spies.dropGraphFrom).toHaveBeenCalledTimes(1);
    expect(spies.dropGraphFrom).toHaveBeenCalledWith(tip);
    rerender(inputs(evaluation, { replayData: game, snapshots: grown }));
    expect(spies.dropGraphFrom).toHaveBeenCalledTimes(1);
    const replay = renderHook((props: EvalViewInputs) => useEvalView(props), { initialProps: inputs(evaluation) });
    replay.rerender(inputs(evaluation, { snapshots: grown }));
    expect(spies.dropGraphFrom).toHaveBeenCalledTimes(1);
  });

  test('Evaluate targets the position under the pointer: live sim, recorded variation, or cached main line', async () => {
    const { evaluation, spies } = evaluationOf();
    const wired = inputs(evaluation, { liveTip: true, liveEvalView: true, evalViewKey: 'variation:3' });
    const { result, rerender } = renderHook((props: EvalViewInputs) => useEvalView(props), { initialProps: wired });

    act(() => result.current.handleEvaluate());
    expect(spies.evaluate).toHaveBeenLastCalledWith(expect.objectContaining({ cacheKey: null, tag: 'variation:3', acquire: wired.acquire.acquireBranchPosition }));

    rerender(inputs(evaluation, { viewingVariation: true, liveEvalView: true, serializedAtView: '{"turn":3}', evalViewKey: 'variation:3' }));
    act(() => result.current.handleEvaluate());
    const recorded = spies.evaluate.mock.calls.at(-1)![0] as { cacheKey: string | null; acquire: () => Promise<string> };
    expect(recorded).toMatchObject({ transient: true, cacheKey: expect.stringContaining('{"turn":3}') });
    await expect(recorded.acquire()).resolves.toBe('{"turn":3}');

    const main = inputs(evaluation);
    rerender(main);
    act(() => result.current.handleEvaluate());
    expect(spies.evaluate).toHaveBeenLastCalledWith(expect.objectContaining({ cacheKey: `${replayData.id}:3:fp1`, tag: 'main:3', acquire: main.acquire.acquireReplayPosition }));
  });

  // A click event (the Evaluate button) carries no callback.
  test('Evaluate passes a result callback on to the run at every position and never sets Auto', () => {
    const { evaluation, spies } = evaluationOf();
    const onResult = vi.fn();
    const { result, rerender } = renderHook((props: EvalViewInputs) => useEvalView(props), {
      initialProps: inputs(evaluation, { liveTip: true, liveEvalView: true, evalViewKey: 'variation:3' }),
    });
    act(() => result.current.handleEvaluate({ onResult }));
    expect(spies.evaluate.mock.calls.at(-1)![0]).toMatchObject({ cacheKey: null, tag: 'variation:3', onResult });
    rerender(inputs(evaluation, { viewingVariation: true, liveEvalView: true, serializedAtView: '{"turn":3}', evalViewKey: 'variation:3' }));
    act(() => result.current.handleEvaluate({ onResult }));
    expect(spies.evaluate.mock.calls.at(-1)![0]).toMatchObject({ onResult });
    rerender(inputs(evaluation));
    act(() => result.current.handleEvaluate({ onResult }));
    expect(spies.evaluate.mock.calls.at(-1)![0]).toMatchObject({ tag: 'main:3', onResult });
    expect(spies.setPrefs).not.toHaveBeenCalled();

    rerender(inputs(evaluation, { liveTip: true, liveEvalView: true, evalViewKey: 'variation:3' }));
    act(() => (result.current.handleEvaluate as unknown as (event: unknown) => void)({ type: 'click', target: {} }));
    expect((spies.evaluate.mock.calls.at(-1)![0] as { onResult?: unknown }).onResult).toBeUndefined();
  });

  test('Evaluate on a replay turn hands the search the played action the sweep would; live and variation evaluations none', () => {
    const { evaluation, spies } = evaluationOf();
    const expected = parsePlayedActions(snapshots[3]?.log ?? [], logRules(''));
    expect(expected.p1 ?? expected.p2).toBeTruthy();
    const { result, rerender } = renderHook((props: EvalViewInputs) => useEvalView(props), { initialProps: inputs(evaluation) });
    act(() => result.current.handleEvaluate());
    expect((spies.evaluate.mock.calls.at(-1)![0] as { keepPlayed?: unknown }).keepPlayed).toEqual(expected);
    rerender(inputs(evaluation, { liveTip: true, liveEvalView: true, evalViewKey: 'variation:3' }));
    act(() => result.current.handleEvaluate());
    expect((spies.evaluate.mock.calls.at(-1)![0] as { keepPlayed?: unknown }).keepPlayed).toBeUndefined();
  });

  test('a finished evaluation on the variation feeds the graph overlay at its own turn only', () => {
    const done = evalResult('singles', { score: 0.42 });
    const { evaluation } = evaluationOf({ status: 'done', result: done, resultTag: 'variation:4' });
    const setVariationScores = vi.fn();
    renderHook(() => useEvalView(inputs(evaluation, { viewingVariation: true, viewTurn: 4, evalViewKey: 'variation:4', setVariationScores })));
    const updater = setVariationScores.mock.calls[0][0] as (previous: (number | null)[]) => (number | null)[];
    expect(updater([0.1, null, null])).toEqual([0.1, null, null, 0.42]);

    const stale = vi.fn();
    renderHook(() => useEvalView(inputs(evaluation, { viewingVariation: true, viewTurn: 5, evalViewKey: 'variation:5', setVariationScores: stale })));
    expect(stale).not.toHaveBeenCalled();
  });

  test("Analyze game sweeps every played turn; a single turn's analysis covers the turn and its follow-up", () => {
    const { evaluation, spies } = evaluationOf();
    const { result } = renderHook(() => useEvalView(inputs(evaluation, { analyzableTurns: 6 })));
    act(() => result.current.handleAnalyzeGame());
    const sweep = spies.runGraphSweep.mock.calls[0][0] as { turns: number; cacheKeyFor: (turn: number) => string; storePrefix: string; from?: number };
    expect(sweep.turns).toBe(6);
    expect(sweep.from).toBeUndefined();
    expect(sweep.cacheKeyFor(3)).toBe(`${replayData.id}:3:fp1`);
    const withRounds = sweep as typeof sweep & { replacementRounds: unknown; replacementKeyFor: (turn: number, ordinal: number) => string };
    expect(withRounds.replacementRounds).toEqual(replacementRounds(replayData.log));
    expect(withRounds.replacementKeyFor(3, 1)).toBe(`${replayData.id}:3r1:fp1`);
    const withStage = sweep as typeof sweep & { rolledCopy: { keyFor: (turn: number) => string; namedRoll: unknown; playCopy: unknown } };
    expect(withStage.rolledCopy.keyFor(3)).toBe(`${replayData.id}:3x:fp1`);
    expect(withStage.rolledCopy).toEqual({ keyFor: expect.any(Function), namedRoll: expect.any(Function), playCopy: expect.any(Function) });

    act(() => result.current.analyzeTurnNow(5));
    expect(spies.runGraphSweep.mock.calls[1][0]).toMatchObject({ from: 5, to: 6 });
    expect(spies.runGraphSweep.mock.calls[1][0]).not.toHaveProperty('replacementRounds');
    expect(spies.runGraphSweep.mock.calls[1][0]).not.toHaveProperty('rolledCopy');
    act(() => result.current.analyzeTurnNow(6));
    expect(spies.runGraphSweep.mock.calls[2][0]).toMatchObject({ from: 6, to: 6 });
  });

  test('a gap turn offers its analysis at the current settings, a turn analyzed at them offers nothing', () => {
    const graph = evalGraph('singles', {
      settings: [
        { depth: 1, samples: 1, mode: 'matrix' }, { depth: 2, samples: 3, mode: 'matrix' }, { depth: 3, samples: 1, mode: 'matrix' },
        { depth: 1, samples: 1, mode: 'mcts' }, null, null, null, null, null, null,
      ],
      faintedFractions: [0, 0.1, 0.2, 0.3, 0.1, 0.5, null, null, null, null],
    });
    const { evaluation } = evaluationOf({ graph, prefs: { depth: 2, samples: 3, mode: 'matrix' } });
    const targetAt = (analysisTurn: number | null, extra: Partial<EvalViewInputs> = {}) =>
      renderHook(() => useEvalView(inputs(evaluation, { analysisTurn, ...extra }))).result.current.analyzeTarget;
    const again = { depth: 2, samples: 3, mode: 'matrix', again: true };
    const asDoubles = { replayGameType: 'doubles', evalIsDoubles: true } as const;
    expect([1, 2, 3, 4, 5, null].map(turn => targetAt(turn)).concat(targetAt(5, { liveEvalView: true }), targetAt(1, asDoubles), targetAt(2, asDoubles)))
      .toEqual([again, null, null, again, { depth: 2, samples: 3, mode: 'matrix' }, null, null, again, null]);

    const auto = evaluationOf({ graph, prefs: { mode: 'auto' } }).evaluation;
    const autoAt = (analysisTurn: number, extra: Partial<EvalViewInputs> = {}) =>
      renderHook(() => useEvalView(inputs(auto, { analysisTurn, ...extra }))).result.current.analyzeTarget;
    const doublesAt5 = autoAt(5, { replayGameType: 'doubles', evalIsDoubles: true });
    expect([autoAt(5), doublesAt5, autoAt(6), autoAt(4), autoAt(1), autoAt(7)]).toEqual([
      { depth: 1, samples: 3, mode: 'matrix' }, { depth: 1, samples: 1, mode: 'mcts' }, { depth: 1, samples: 1, mode: 'mcts' }, null,
      { depth: 1, samples: 3, mode: 'matrix', again: true }, { mode: 'auto' },
    ]);
  });

  test('the analyze click sweeps the gap turn and its follow-up at the current settings', () => {
    const graph = evalGraph('singles', { settings: Array(10).fill(null), faintedFractions: Array(10).fill(null) });
    const { evaluation, spies } = evaluationOf({ graph, prefs: { depth: 2, samples: 3, mode: 'matrix' } });
    const { result } = renderHook(() => useEvalView(inputs(evaluation, { analysisTurn: 4 })));
    act(() => result.current.handleAnalyzeTurn());
    const sweep = spies.runGraphSweep.mock.calls[0][0] as Record<string, unknown>;
    expect(sweep).toMatchObject({ from: 4, to: 5 });
    expect('settings' in sweep).toBe(false);
  });

  test("auto resolves by the replay's game type: both sweeps carry it and a gap turn's target follows it", () => {
    configureSearchBudget(parseSearchBudget('singles-tree-from=0.25,singles-early-samples=1'));
    onTestFinished(() => configureSearchBudget(null));
    const tree = { depth: 1, samples: 1, mode: 'mcts' } as const;
    const graph = evalGraph('singles', {
      settings: [tree, null, null, null, null, null, null, null, null, null],
      faintedFractions: [0.1, 0.1, null, null, null, null, null, null, null, null],
    });
    const { evaluation, spies } = evaluationOf({ graph, prefs: { mode: 'auto' } });
    const singles = renderHook(() => useEvalView(inputs(evaluation, { analysisTurn: 2 })));
    act(() => singles.result.current.handleAnalyzeGame());
    act(() => singles.result.current.analyzeTurnNow(2));
    const doubles = renderHook(() => useEvalView(inputs(evaluation, { analysisTurn: 2, replayGameType: 'doubles', evalIsDoubles: true })));
    act(() => doubles.result.current.handleAnalyzeGame());
    act(() => doubles.result.current.analyzeTurnNow(2));
    expect(spies.runGraphSweep.mock.calls.map(call => (call[0] as { doubles: boolean }).doubles)).toEqual([false, false, true, true]);
    expect(singles.result.current.analyzeTarget).toEqual({ depth: 1, samples: 1, mode: 'matrix' });
    expect(doubles.result.current.analyzeTarget).toEqual(tree);
    expect(renderHook(() => useEvalView(inputs(evaluation, { analysisTurn: 1 }))).result.current.analyzeTarget).toEqual({ depth: 1, samples: 1, mode: 'matrix', again: true });
  });

  test('the analyzed result follows the selected turn in replay view and the live result on the sim', () => {
    const graph = evalGraph('singles');
    const live = evalResult('singles', { score: 0.9 });
    const { evaluation } = evaluationOf({ graph, result: live });
    const stored = renderHook(() => useEvalView(inputs(evaluation, { analysisTurn: 2 })));
    expect(stored.result.current.analyzedResult).toBe(graph.results[1]);
    expect(stored.result.current.analyzedSettings).toEqual(graph.settings[1]);
    const onSim = renderHook(() => useEvalView(inputs(evaluation, { liveEvalView: true, analysisTurn: 2 })));
    expect(onSim.result.current.analyzedResult).toBe(live);
    expect(onSim.result.current.analyzedSettings).toBeNull();
    const lead = renderHook(() => useEvalView(inputs(evaluation, { analysisTurn: 0 })));
    expect(lead.result.current.analyzedResult).toBeNull();
  });

  test('housekeeping: position changes mark the result stale, a new replay resets, new set knowledge clears the graph', () => {
    const { evaluation, spies } = evaluationOf();
    const { rerender } = renderHook((props: EvalViewInputs) => useEvalView(props), { initialProps: inputs(evaluation) });
    const counts = () => ({ stale: spies.markStale.mock.calls.length, reset: spies.reset.mock.calls.length, clear: spies.clearGraph.mock.calls.length });
    const before = counts();

    rerender(inputs(evaluation, { viewTurn: 4 }));
    rerender(inputs(evaluation, { viewTurn: 4, viewLine: 'variation' }));
    expect(counts().stale).toBe(before.stale);
    rerender(inputs(evaluation, { viewTurn: 4, historyLength: 1 }));
    expect(counts().stale).toBe(before.stale + 1);
    rerender(inputs(evaluation, { viewTurn: 4, historyLength: 1, editedP1Info: { name: 'edited' } as never }));
    expect(counts().stale).toBe(before.stale + 2);
    rerender(inputs(evaluation, { viewTurn: 4, replayData: { ...replayData, id: 'other' } }));
    expect(counts().reset).toBe(before.reset + 1);
    rerender(inputs(evaluation, { viewTurn: 4, replayData: { ...replayData, id: 'other' }, setsFingerprint: 'fp2' }));
    expect(counts().clear).toBe(before.clear + 2);
  });

  test('a stale live position in a variation evaluates by itself; always-on starts the sweep once per replay and set knowledge', () => {
    const { evaluation, spies } = evaluationOf();
    renderHook(() => useEvalView(inputs(evaluation, { branching: true, liveEvalView: true, liveTip: true, liveEvalStatus: 'stale', evalViewKey: 'variation:3' })));
    expect(spies.evaluate).toHaveBeenCalledTimes(1);

    const always = evaluationOf({ prefs: { autoAnalyze: true } });
    const { rerender } = renderHook((props: EvalViewInputs) => useEvalView(props), { initialProps: inputs(always.evaluation) });
    expect(always.spies.runGraphSweep).toHaveBeenCalledTimes(1);
    rerender(inputs(always.evaluation, { viewTurn: 5 }));
    expect(always.spies.runGraphSweep).toHaveBeenCalledTimes(1);

    const pending = evaluationOf({ prefs: { autoAnalyze: true } });
    renderHook(() => useEvalView(inputs(pending.evaluation, { smogonPending: true })));
    expect(pending.spies.runGraphSweep).not.toHaveBeenCalled();
  });

  // The view does not read the game type here, so one row serves singles and doubles.
  test.each([['A stale position', {}], ['Always on', { autoAnalyze: true }]] as const)('%s leaves a position the user stopped alone, and takes the next one', (_name, prefs) => {
    const live = { branching: true, liveEvalView: true, liveTip: true, liveEvalStatus: 'stale' as const, evalViewKey: 'variation:3' };
    const stopped = evaluationOf({ prefs, status: 'stale', result: evalResult(), resultTag: 'variation:3', stopped: { tag: 'variation:3' } });
    const { rerender } = renderHook((props: EvalViewInputs) => useEvalView(props), { initialProps: inputs(stopped.evaluation, live) });
    expect(stopped.spies.evaluate).not.toHaveBeenCalled();
    rerender(inputs(stopped.evaluation, { ...live, evalViewKey: 'variation:4' }));
    expect(stopped.spies.evaluate).toHaveBeenCalledTimes(1);
  });

  test.each([['kept nothing', { tag: 'variation:3', empty: true as const }], ['kept a result', { tag: 'variation:3' }]] as const)(
    'Always on leaves a position whose stop %s alone and starts the game analysis, not a search', (_name, mark) => {
      const live = { branching: true, liveEvalView: true, liveTip: true, liveEvalStatus: 'idle' as const, evalViewKey: 'variation:3' };
      const stopped = evaluationOf({ prefs: { autoAnalyze: true }, status: 'idle', stopped: mark });
      const { rerender } = renderHook((props: EvalViewInputs) => useEvalView(props), { initialProps: inputs(stopped.evaluation, live) });
      expect(stopped.spies.runGraphSweep).toHaveBeenCalledTimes(1);
      expect(stopped.spies.evaluate).not.toHaveBeenCalled();
      rerender(inputs(stopped.evaluation, { ...live, evalViewKey: 'variation:4' }));
      expect(stopped.spies.evaluate).toHaveBeenCalledTimes(1);
    });

  describe.each(['singles', 'doubles'] as const)('a run with the pointer behind the tip, %s', kind => {
    const fixture = replayFixture(kind);
    const behind = (evaluation: Evaluation, overrides: Partial<EvalViewInputs> = {}) => inputs(evaluation, {
      replayData: fixture.replayData, snapshots: fixture.snapshots, replayGameType: kind, evalIsDoubles: kind === 'doubles',
      viewTurn: 3, viewLine: 'variation', viewingVariation: true, liveEvalView: true, evalViewKey: 'variation:3',
      serializedAtView: '{"turn":3}', branching: true, tip: { key: 'variation:4', turn: 4, variation: true }, ...overrides,
    });

    test('Evaluate asks for the live sim and tags the tip; without a run the pointer decides', async () => {
      const { evaluation, spies } = evaluationOf();
      const run = behind(evaluation, { playOutActive: true });
      const view = renderHook(() => useEvalView(run));
      act(() => view.result.current.handleEvaluate());
      expect(spies.evaluate).toHaveBeenLastCalledWith(expect.objectContaining({ cacheKey: null, tag: 'variation:4', acquire: run.acquire.acquireBranchPosition }));

      const idle = renderHook(() => useEvalView(behind(evaluation)));
      act(() => idle.result.current.handleEvaluate());
      const recorded = spies.evaluate.mock.calls.at(-1)![0] as { tag: string; acquire: () => Promise<string> };
      expect(recorded.tag).toBe('variation:3');
      await expect(recorded.acquire()).resolves.toBe('{"turn":3}');
    });

    test('a stale tip re-evaluates during a run, whatever the pointer shows', () => {
      const { evaluation, spies } = evaluationOf({ status: 'done', resultTag: 'variation:3' });
      const stale = { liveEvalStatus: 'done' as const, tipEvalStatus: 'stale' as const };
      renderHook(() => useEvalView(behind(evaluation, { ...stale, playOutActive: false })));
      expect(spies.evaluate).not.toHaveBeenCalled();
      renderHook(() => useEvalView(behind(evaluation, { ...stale, playOutActive: true })));
      expect(spies.evaluate).toHaveBeenCalledTimes(1);
      expect(spies.evaluate).toHaveBeenLastCalledWith(expect.objectContaining({ tag: 'variation:4' }));
    });

    test("the tip's finished evaluation fills the tip's score slot", () => {
      const { evaluation } = evaluationOf({ status: 'done', result: evalResult(kind, { score: 0.42 }), resultTag: 'variation:4' });
      const setVariationScores = vi.fn();
      renderHook(() => useEvalView(behind(evaluation, { playOutActive: true, setVariationScores })));
      const updater = setVariationScores.mock.calls[0][0] as (previous: (number | null)[]) => (number | null)[];
      expect(updater([0.1, null, null])).toEqual([0.1, null, null, 0.42]);
    });
  });
});

test.each(['singles', 'doubles'] as const)('the sets that arrive with the Smogon data clear the graph before Always on starts, %s', kind => {
  const { evaluation, spies } = evaluationOf({ prefs: { autoAnalyze: true } });
  const view = (smogonPending: boolean, setsFingerprint: string) =>
    inputs(evaluation, { replayGameType: kind, evalIsDoubles: kind === 'doubles', smogonPending, setsFingerprint });
  const { rerender } = renderHook((props: EvalViewInputs) => useEvalView(props), { initialProps: view(true, 'fp1') });
  spies.clearGraph.mockClear();
  rerender(view(false, 'fp1|sets:ab'));
  expect(spies.clearGraph).toHaveBeenCalledTimes(1);
  expect(spies.runGraphSweep).toHaveBeenCalledTimes(1);
  expect(spies.clearGraph.mock.invocationCallOrder[0]).toBeLessThan(spies.runGraphSweep.mock.invocationCallOrder[0]);
});

describe.each(['singles', 'doubles'] as const)('a variation position, %s', kind => {
  const fixture = replayFixture(kind);
  const at = (evaluation: Evaluation, overrides: Partial<EvalViewInputs> = {}) => inputs(evaluation, {
    replayData: fixture.replayData, snapshots: fixture.snapshots, replayGameType: kind, evalIsDoubles: kind === 'doubles',
    viewTurn: 3, viewLine: 'variation', viewingVariation: true, liveEvalView: true, evalViewKey: 'variation:3',
    serializedAtView: '{"turn":3}', branching: true, tip: { key: 'variation:5', turn: 5, variation: true }, ...overrides,
  });

  test('an unevaluated position behind the tip evaluates by itself, whichever way the pointer got there', () => {
    const { evaluation, spies } = evaluationOf({ status: 'idle' });
    renderHook(() => useEvalView(at(evaluation)));
    expect(spies.evaluate).toHaveBeenCalledTimes(1);
    expect(spies.evaluate).toHaveBeenLastCalledWith(expect.objectContaining({ tag: 'variation:3' }));
  });

  test('a position the user stopped, one that waits for the branch or a run, and the main line start nothing at idle', () => {
    const stopped = evaluationOf({ status: 'idle', stopped: { tag: 'variation:3', empty: true } });
    renderHook(() => useEvalView(at(stopped.evaluation)));
    const waiting = evaluationOf({ status: 'idle' });
    renderHook(() => useEvalView(at(waiting.evaluation, { branchPreparing: true })));
    renderHook(() => useEvalView(at(waiting.evaluation, { playOutActive: true, tip: null })));
    renderHook(() => useEvalView(at(waiting.evaluation, { executing: true })));
    renderHook(() => useEvalView(inputs(waiting.evaluation)));
    expect(stopped.spies.evaluate).not.toHaveBeenCalled();
    expect(waiting.spies.evaluate).not.toHaveBeenCalled();
  });

  test('a position keeps its result in memory under its own serialized state: the same position asks for the same key, a replayed variation for another', () => {
    const { evaluation, spies } = evaluationOf();
    const { result, rerender } = renderHook((props: EvalViewInputs) => useEvalView(props), { initialProps: at(evaluation) });
    const keyOf = () => (spies.evaluate.mock.calls.at(-1)![0] as { cacheKey: string; transient?: boolean });
    act(() => result.current.handleEvaluate());
    const first = keyOf();
    expect(first.transient).toBe(true);
    expect(first.cacheKey).toContain('{"turn":3}');
    rerender(at(evaluation, { viewTurn: 4, evalViewKey: 'variation:4', serializedAtView: '{"turn":4}' }));
    act(() => result.current.handleEvaluate());
    expect(keyOf().cacheKey).not.toBe(first.cacheKey);
    rerender(at(evaluation));
    act(() => result.current.handleEvaluate());
    expect(keyOf().cacheKey).toBe(first.cacheKey);
    rerender(at(evaluation, { serializedAtView: '{"turn":3,"other":true}' }));
    act(() => result.current.handleEvaluate());
    expect(keyOf().cacheKey).not.toBe(first.cacheKey);
  });

  test('the live tip remembers its result too, also while the sim waits for a replacement, and keeps the replacement mark', () => {
    const { evaluation, spies } = evaluationOf();
    const tip = (overrides: Partial<EvalViewInputs> = {}) => at(evaluation, { liveTip: true, tip: { key: 'variation:3', turn: 3, variation: true }, ...overrides });
    const { result, rerender } = renderHook((props: EvalViewInputs) => useEvalView(props), { initialProps: tip() });
    act(() => result.current.handleEvaluate());
    expect(spies.evaluate.mock.calls.at(-1)![0]).toMatchObject({ transient: true, cacheKey: expect.stringContaining('{"turn":3}') });
    rerender(tip({ replacementPending: true }));
    act(() => result.current.handleEvaluate());
    expect(spies.evaluate.mock.calls.at(-1)![0]).toMatchObject({ transient: true, cacheKey: expect.stringContaining('{"turn":3}'), replacement: true });
  });
});

describe('useEvalView replacement mark', () => {
  test('Evaluate marks a run that starts while the live sim waits for a replacement; no other position carries the mark', () => {
    const { evaluation, spies } = evaluationOf();
    const { result, rerender } = renderHook((props: EvalViewInputs) => useEvalView(props), {
      initialProps: inputs(evaluation, { liveTip: true, liveEvalView: true, evalViewKey: 'variation:3', replacementPending: true }),
    });
    act(() => result.current.handleEvaluate());
    expect(spies.evaluate.mock.calls.at(-1)![0]).toMatchObject({ tag: 'variation:3', replacement: true });
    rerender(inputs(evaluation, { liveTip: true, liveEvalView: true, evalViewKey: 'variation:3' }));
    act(() => result.current.handleEvaluate());
    expect(spies.evaluate.mock.calls.at(-1)![0].replacement ?? false).toBe(false);
    rerender(inputs(evaluation, { viewingVariation: true, liveEvalView: true, serializedAtView: '{"turn":3}', evalViewKey: 'variation:3', replacementPending: true }));
    act(() => result.current.handleEvaluate());
    expect(spies.evaluate.mock.calls.at(-1)![0].replacement ?? false).toBe(false);
    rerender(inputs(evaluation, { replacementPending: true }));
    act(() => result.current.handleEvaluate());
    expect(spies.evaluate.mock.calls.at(-1)![0].replacement ?? false).toBe(false);
  });
});

describe('useEvalView Tera Auto', () => {
  test.each([
    ['singles', 'gen9ou', 'singles', true],
    ['doubles', 'gen9doublesou', 'doubles', true],
    ['vgc', 'gen9vgc2025regi', 'doubles', true],
    ['a Custom Game', 'gen9customgame', 'singles', false],
    ['a Terastal Clause format', 'gen9monotype', 'singles', false],
  ] as const)('Tera Auto in a new game of %s follows the format; the replay of the same log stays off', async (_kind, formatid, replayGameType, allowed) => {
    const { evaluation } = evaluationOf();
    const tera = (id: string) => renderHook(() => useEvalView(inputs(evaluation, { replayData: { ...replayData, id, formatid }, replayGameType }))).result;
    const game = tera('newgame-abcdefghij');
    await waitFor(() => expect(game.current.effectiveTera).toBe(allowed));
    expect(tera('gen9ou-1234567890').current.effectiveTera).toBe(false);
  });
});

describe('useFormatOffersTera', () => {
  test.each([
    ['singles', 'gen9ou', true],
    ['doubles', 'gen9doublesou', true],
    ['a Terastal Clause format', 'gen9monotype', false],
  ] as const)('a new game of %s reads pending until the probe answers, then follows the format', async (_kind, formatid, offers) => {
    const { result } = renderHook(() => useFormatOffersTera(formatid, true));
    expect(result.current).toEqual({ offers: false, pending: true });
    await waitFor(() => expect(result.current).toEqual({ offers, pending: false }));
  });

  test('a switch that is off never asks and is never pending', () => {
    const { result } = renderHook(() => useFormatOffersTera('gen9ou', false));
    expect(result.current).toEqual({ offers: false, pending: false });
  });
});

describe('useEvalView analyze again', () => {
  test('a held result offers analyze again only where the click can replace it', () => {
    const held = [{ depth: 2, samples: 3, mode: 'matrix' }, { depth: 1, samples: 1, mode: 'matrix' }, { depth: 1, samples: 1, mode: 'mcts' }, { depth: 3, samples: 3, mode: 'matrix' }];
    const graph = evalGraph('singles', { settings: [...held, ...Array(6).fill(null)], faintedFractions: Array(10).fill(0.1) });
    const at = (prefs: object, turn: number, extra: object) =>
      renderHook(() => useEvalView(inputs(evaluationOf({ graph, prefs }).evaluation, { analysisTurn: turn, ...extra }))).result.current.analyzeTarget;
    for (const extra of [{}, { replayGameType: 'doubles', evalIsDoubles: true }]) {
      const m = (depth: number, mode = 'matrix') => ({ depth, samples: 3, mode });
      expect([at(m(1), 1, extra), at(m(1), 4, extra), at(m(2), 2, extra), at(m(2, 'mcts'), 1, extra), at(m(2), 3, extra)])
        .toEqual([null, null, { ...m(2), again: true }, { ...m(2, 'mcts'), again: true }, { ...m(2), again: true }]);
    }
  });
});

describe('useEvalView at an ended tip', () => {
  test.each([['On load', { autoAnalyze: true }, 'idle'], ['a stale position', {}, 'stale']] as const)('%s starts no evaluation at an ended variation tip, and one at the position before it', (_name, prefs, liveEvalStatus) => {
    const live = { branching: true, liveEvalView: true, liveTip: true, liveEvalStatus, evalViewKey: 'variation:3' };
    const ended = evaluationOf({ prefs, status: liveEvalStatus });
    const { rerender } = renderHook((props: EvalViewInputs) => useEvalView(props), { initialProps: inputs(ended.evaluation, { ...live, ended: true }) });
    expect(ended.spies.evaluate).not.toHaveBeenCalled();
    rerender(inputs(ended.evaluation, { ...live, evalViewKey: 'variation:2', ended: false }));
    expect(ended.spies.evaluate).toHaveBeenCalledTimes(1);
  });
});
