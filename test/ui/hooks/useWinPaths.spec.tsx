import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { EvalResult, WinPaths, WinPathsMeter, WinPathsRequest, WinStep } from '@fulllifegames/eval-engine';
import type { PokemonSnapshot, ReplayData, TurnSnapshot } from '@fulllifegames/replay-core';
import type { AppController } from '../../../src/hooks/useAppController';
import { useWinPaths } from '../../../src/hooks/useWinPaths';
import { turnCacheKey } from '../../../src/hooks/useEvalView';
import { winPathsStoreKey, type StoredWinPaths } from '../../../src/lib/eval-cache-store';
import { evalResult, rankedChoice } from '../fixtures/eval-result';
import { misplayedSide, turnAnalysis } from '../fixtures/analysis';
import { QUIET, settleAfterUnmount } from '../fixtures/after-unmount';

interface Call { position: string; request: WinPathsRequest; ruleset: string; signal: AbortSignal; onStep: (step: WinStep) => void; onMeter: (meter: WinPathsMeter) => void; finish: (paths: WinPaths) => void; fail: (error: Error) => void }
const calls: Call[] = [];
const disposed = vi.fn();

vi.mock('../../../src/lib/eval/worker-client', () => ({
  EvalWorkerClient: class {
    winPaths(position: string, request: WinPathsRequest, ruleset: string, handlers: { signal: AbortSignal; onStep: (step: WinStep) => void; onMeter: (meter: WinPathsMeter) => void }) {
      return new Promise<WinPaths>((resolve, reject) => {
        calls.push({ position, request, ruleset, signal: handlers.signal, onStep: handlers.onStep, onMeter: handlers.onMeter, finish: resolve, fail: reject });
      });
    }
    dispose() { disposed(); }
  },
}));

const stored = new Map<string, StoredWinPaths>();
const saved: StoredWinPaths[] = [];
const loaded: string[] = [];
vi.mock('../../../src/lib/eval-cache-store', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/lib/eval-cache-store')>(),
  loadStoredWinPaths: vi.fn(async (key: string) => { loaded.push(key); return stored.get(key) ?? null; }),
  saveStoredWinPaths: vi.fn(async (value: StoredWinPaths) => { saved.push(value); }),
}));

const mon = (fainted: boolean): PokemonSnapshot => ({ name: 'x', speciesForme: 'x', hp: fainted ? 0 : 100, maxhp: 100, hpPercent: fainted ? 0 : 100, status: '', fainted, isActive: false, boosts: {}, moves: [], ability: '', item: '', terastallized: '', level: 50, gender: '' });
const side = (id: 'p1' | 'p2', fallen: number) => ({ name: id, id, pokemon: Array.from({ length: 6 }, (_, index) => mon(index < fallen)), sideConditions: {} });
const snapshot = (turn: number, fallen1: number, fallen2: number): TurnSnapshot => ({ turn, p1: side('p1', fallen1), p2: side('p2', fallen2), field: { weather: '', terrain: '', pseudoWeather: {} }, log: [] });
// turns 1 and 2 hold many bodies; turns 3 and 4 hold three and two
const SNAPSHOTS = [snapshot(1, 0, 0), snapshot(2, 3, 3), snapshot(3, 4, 5), snapshot(4, 5, 5)];
const REPLAY = (id: string, winner = 'devin'): ReplayData => ({ id, format: 'gen6ou', formatid: 'gen6ou', players: ['BKC', 'devin'], log: `|turn|4\n|win|${winner}`, uploadtime: 0, views: 0 });

const result: EvalResult = { ...evalResult('singles'), perSide: {
  p1: [rankedChoice('move scald', 'Scald', 0.3), rankedChoice('move hydropump', 'Hydro Pump', 0.2)],
  p2: [rankedChoice('move bulletpunch', 'Bullet Punch', -0.2), rankedChoice('move highjumpkick', 'High Jump Kick', -0.4)],
} };

function app(extra: { oneTurn?: number; doubles?: boolean; played?: string; neverActed?: boolean; noChoiceSlots?: { slot: number; reason: 'fell' | 'ended' }[]; heldSlots?: { slot: number; reason: string }[]; smogonPending?: boolean; snapshots?: TurnSnapshot[]; acquire?: () => Promise<string>; ranking?: EvalResult; results?: (EvalResult | null)[]; fingerprint?: string } = {}): AppController {
  const analyses = [null, null, turnAnalysis(3, { p2: { ...misplayedSide('mistake'), played: rankedChoice('move highjumpkick', extra.played ?? 'High Jump Kick', -0.4), ...(extra.neverActed ? { neverActed: true } : {}), ...(extra.noChoiceSlots ? { noChoiceSlots: extra.noChoiceSlots } : {}), ...(extra.heldSlots ? { heldSlots: extra.heldSlots } : {}) } }), null];
  return {
    ctx: { meta: { evalIsDoubles: extra.doubles ?? false }, replay: { snapshots: extra.snapshots ?? SNAPSHOTS }, knowledge: { setsFingerprint: extra.fingerprint ?? 'fp' }, evaluation: { graph: { results: extra.results ?? [null, null, extra.ranking ?? result, null] } } },
    board: { timeline: { analyzableTurns: 4 } },
    analysis: extra.oneTurn === undefined ? { gameAnalyses: analyses, turnAnalysis: null } : { gameAnalyses: null, turnAnalysis: analyses[extra.oneTurn - 1] },
    engine: {
      smogonPending: extra.smogonPending ?? false,
      acquire: { makeReplayAcquire: () => () => (extra.acquire ? extra.acquire() : Promise.resolve('{"position":true}')) },
      evalView: { effectiveTera: true, effectiveSleepClause: true, effectiveRuleset: 'standard' },
    },
  } as unknown as AppController;
}

const step = (kind: WinStep['kind'], status: WinStep['status'] = 'found'): WinStep => ({ kind, status, spent: { cells: 1, turns: 1 } });
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

beforeEach(() => { calls.length = 0; disposed.mockClear(); stored.clear(); saved.length = 0; loaded.length = 0; });
afterEach(() => vi.clearAllMocks());

describe('useWinPaths', () => {
  test('the endgame is the loser\'s and holds the turns that start with three bodies or fewer', () => {
    const { result: hook } = renderHook(() => useWinPaths(app(), REPLAY('g1')));
    expect(hook.current.endgame).toEqual({ loser: 'p1', turns: [3, 4] });
    expect(hook.current.run).toBeNull();
    expect(hook.current.unavailable).toBeNull();
  });

  test.each([['singles', 'singles' as const], ['doubles', 'doubles' as const]])('%s: the card offers the loser\'s turns 0.3 or more behind as well as the endgame turns, the review keeps the endgame turns', (_type, kind) => {
    const results = [evalResult(kind, { score: -0.4 }), evalResult(kind, { score: -0.29 }), null, null];
    const { result: hook } = renderHook(() => useWinPaths(app({ results }), REPLAY('g13')));
    expect(hook.current.endgame).toEqual({ loser: 'p1', turns: [3, 4] });
    expect(hook.current.offered).toEqual({ loser: 'p1', turns: [1, 3, 4] });
  });

  test('a game that fell behind but never reached its endgame offers those turns, and show searches one for the loser', async () => {
    const results = [null, evalResult('singles', { score: -0.4 }), null, null];
    const { result: hook } = renderHook(() => useWinPaths(app({ snapshots: SNAPSHOTS.slice(0, 2), results }), REPLAY('g14')));
    expect(hook.current.endgame).toBeNull();
    expect(hook.current.offered).toEqual({ loser: 'p1', turns: [2] });
    act(() => hook.current.show(2, 'card'));
    await flush();
    expect(hook.current.run).toMatchObject({ turn: 2, side: 'p1', from: 'card' });
    expect(calls).toHaveLength(1);
    expect(calls[0].request).toMatchObject({ side: 'p1', turn: 2 });
  });

  test('a loser who never fell behind and never reached its endgame, and a game with no loser, offer nothing', () => {
    const level = renderHook(() => useWinPaths(app({ snapshots: SNAPSHOTS.slice(0, 2), results: [null, evalResult('singles', { score: -0.1 }), null, null] }), REPLAY('g15')));
    expect(level.result.current.offered).toBeNull();
    const tie = renderHook(() => useWinPaths(app({ results: [evalResult('singles', { score: -0.9 }), null, null, null] }), { ...REPLAY('g16'), log: '|turn|4\n|tie' }));
    expect(tie.result.current.offered).toBeNull();
  });

  test('a loser knocked out before it moved is named so: its played choice is a stand-in', () => {
    const { result: hook } = renderHook(() => useWinPaths(app({ neverActed: true }), REPLAY('g5', 'BKC')));
    expect(hook.current.playedNeverActed?.(3, 'p2')).toBe(true);
  });

  test('a doubles slot with no logged action is named by turn and side, and a side without one has none', () => {
    const { result: hook } = renderHook(() => useWinPaths(app({ noChoiceSlots: [{ slot: 1, reason: 'fell' }] }), REPLAY('g5b', 'BKC')));
    expect(hook.current.playedNoChoice?.(3, 'p2')).toEqual([{ slot: 1, reason: 'fell' }]);
    expect(hook.current.playedNoChoice?.(3, 'p1')).toEqual([]);
  });

  test('a held slot is named by turn and side like a fallen one', () => {
    const { result: hook } = renderHook(() => useWinPaths(app({ heldSlots: [{ slot: 1, reason: 'flinch' }] }), REPLAY('g5c', 'BKC')));
    expect(hook.current.playedHeld?.(3, 'p2')).toEqual([{ slot: 1, reason: 'flinch' }]);
    expect(hook.current.playedHeld?.(3, 'p1')).toEqual([]);
  });

  test('a turn analyzed alone, before the game has a report, gives its played choice, its stand-ins and the request like the whole game', async () => {
    const stand = { neverActed: true, noChoiceSlots: [{ slot: 0, reason: 'fell' as const }], heldSlots: [{ slot: 1, reason: 'flinch' }] };
    const read = async (extra: Parameters<typeof app>[0], id: string) => {
      const { result: hook } = renderHook(() => useWinPaths(app({ ...stand, ...extra }), REPLAY(id, 'BKC')));
      act(() => hook.current.show(3, 'card'));
      await flush();
      const { playedLabel, playedNeverActed, playedNoChoice, playedHeld } = hook.current;
      return { label: playedLabel(3, 'p2'), neverActed: playedNeverActed?.(3, 'p2'), noChoice: playedNoChoice?.(3, 'p2'), held: playedHeld?.(3, 'p2'), other: playedLabel(4, 'p2'), request: calls.at(-1)?.request };
    };
    const alone = await read({ oneTurn: 3 }, 'g5d');
    expect(alone).toMatchObject({ label: 'High Jump Kick', neverActed: true, noChoice: stand.noChoiceSlots, held: stand.heldSlots, other: null, request: { played: 'move highjumpkick' } });
    expect(alone).toEqual(await read({}, 'g5e'));
  });

  test.each([
    { game: 'singles', name: 'the body fell before it moved', extra: { neverActed: true }, standsIn: true },
    { game: 'singles', name: 'the move stands in the log', extra: {}, standsIn: undefined },
    { game: 'doubles and VGC', name: 'one slot fell, the other was held', extra: { doubles: true, played: 'Protect + Protect', noChoiceSlots: [{ slot: 0, reason: 'fell' as const }], heldSlots: [{ slot: 1, reason: 'flinch' }] }, standsIn: true },
    { game: 'doubles and VGC', name: 'one slot fell, the other moved', extra: { doubles: true, played: 'Protect + Protect', noChoiceSlots: [{ slot: 0, reason: 'fell' as const }] }, standsIn: undefined },
  ])('$game: the request says whether the played choice is a stand-in: $name', async ({ extra, standsIn }) => {
    const { result: hook } = renderHook(() => useWinPaths(app(extra), REPLAY('g5f', 'BKC')));
    act(() => hook.current.show(3, 'card'));
    await flush();
    expect(calls[0].request.playedStandsIn).toBe(standsIn);
    act(() => hook.current.show(3, 'card', 'proof'));
    await flush();
    expect(calls.slice(1).every(call => call.request.playedStandsIn === undefined)).toBe(true);
  });

  test('a game with no winner, or one that never reached its endgame, has no endgame and show starts nothing', async () => {
    const tie = renderHook(() => useWinPaths(app(), { ...REPLAY('g2'), log: '|turn|4\n|tie' }));
    expect(tie.result.current.endgame).toBeNull();
    const early = renderHook(() => useWinPaths(app({ snapshots: SNAPSHOTS.slice(0, 2) }), REPLAY('g3')));
    expect(early.result.current.endgame).toBeNull();
    act(() => early.result.current.show(2, 'review'));
    await flush();
    expect(calls).toHaveLength(0);
    expect(early.result.current.run).toBeNull();
  });

  test('the search for a turn asks the worker with the turn\'s ranking and shows the steps as they arrive', async () => {
    const { result: hook } = renderHook(() => useWinPaths(app(), REPLAY('g4', 'BKC')));
    expect(hook.current.endgame?.loser).toBe('p2');
    act(() => hook.current.show(3, 'review'));
    expect(hook.current.run).toMatchObject({ turn: 3, side: 'p2', steps: [], status: 'positioning', from: 'review', question: 'lost' });
    await flush();
    expect(hook.current.run?.status).toBe('searching');
    expect(calls).toHaveLength(1);
    expect(calls[0].position).toBe('{"position":true}');
    expect(calls[0].ruleset).toBe('standard');
    expect(calls[0].request).toEqual({
      side: 'p2', turn: 3, rootOrder: ['move bulletpunch', 'move highjumpkick'], first: { p1: 'move scald', p2: 'move bulletpunch' },
      foeRanking: [{ choice: 'move scald', ev: 0.3 }, { choice: 'move hydropump', ev: 0.2 }], played: 'move highjumpkick', tera: true, sleepClause: true, ruleset: 'standard',
    });
    expect(hook.current.playedLabel(3, 'p2')).toBe('High Jump Kick');
    expect(hook.current.playedNeverActed?.(3, 'p2')).toBe(false);
    expect(hook.current.run?.running, 'no reading before the worker sends one').toBeUndefined();
    expect(hook.current.reading?.get()).toBe(0);
    act(() => calls[0].onMeter({ step: 'stronger', percent: 40 }));
    expect(hook.current.run?.running).toBe('stronger');
    expect(hook.current.reading?.get()).toBe(40);
    act(() => calls[0].onStep(step('stronger')));
    expect(hook.current.run?.steps.map(item => item.kind)).toEqual(['stronger']);
    expect(hook.current.run?.running, 'a step that ends takes its reading with it').toBeUndefined();
    expect(hook.current.reading?.get()).toBe(0);
    act(() => calls[0].onMeter({ step: 'luck', percent: 0 }));
    expect(hook.current.run?.running).toBe('luck');
    act(() => calls[0].onStep(step('luck', 'none')));
    act(() => calls[0].onStep(step('mistake')));
    expect(hook.current.run?.steps.map(item => item.kind)).toEqual(['stronger', 'luck', 'mistake']);
    expect(hook.current.run?.status).toBe('searching');
    act(() => calls[0].onMeter({ step: 'mistake', percent: 99 }));
    await act(async () => { calls[0].finish({ side: 'p2', turn: 3, steps: [] }); });
    expect(hook.current.run?.status).toBe('done');
    expect(hook.current.run?.running, 'done leaves no reading').toBeUndefined();
    expect(calls[0].signal.aborted).toBe(false);
  });

  test('a reading inside a step renders no hook consumer again; only the step changing does', async () => {
    let renders = 0;
    const { result: hook } = renderHook(() => { renders += 1; return useWinPaths(app(), REPLAY('g4', 'BKC')); });
    act(() => hook.current.show(3, 'review'));
    await flush();
    act(() => calls[0].onMeter({ step: 'stronger', percent: 0 }));
    const heard: number[] = [];
    const stop = hook.current.reading!.subscribe(() => heard.push(hook.current.reading!.get()));
    const before = renders;
    for (let percent = 1; percent <= 40; percent++) act(() => calls[0].onMeter({ step: 'stronger', percent }));
    expect(renders, 'forty readings of one step').toBe(before);
    expect(heard).toHaveLength(40);
    expect(heard.at(-1)).toBe(40);
    act(() => calls[0].onMeter({ step: 'luck', percent: 0 }));
    expect(renders, 'a new step is one render').toBe(before + 1);
    stop();
  });

  test('closing the panel stops the worker, and a late step of that search is dropped', async () => {
    const { result: hook } = renderHook(() => useWinPaths(app(), REPLAY('g5')));
    act(() => hook.current.show(3, 'review'));
    await flush();
    const [call] = calls;
    act(() => hook.current.hide());
    expect(call.signal.aborted).toBe(true);
    expect(hook.current.run).toBeNull();
    act(() => call.onStep(step('stronger')));
    act(() => call.onMeter({ step: 'luck', percent: 17 }));
    await act(async () => { call.fail(new Error('cancelled')); });
    expect(hook.current.run).toBeNull();
  });

  test('the run remembers the place that opened it: the turn card or the Game review', () => {
    const { result: hook } = renderHook(() => useWinPaths(app(), REPLAY('g4', 'BKC')));
    act(() => hook.current.show(3, 'card'));
    expect(hook.current.run).toMatchObject({ turn: 3, from: 'card' });
    act(() => hook.current.show(3, 'review'));
    expect(hook.current.run).toMatchObject({ turn: 3, from: 'review' });
  });

  test('asking for another turn stops the first search; only the second one\'s steps are shown', async () => {
    const { result: hook } = renderHook(() => useWinPaths(app(), REPLAY('g6')));
    act(() => hook.current.show(3, 'review'));
    await flush();
    act(() => hook.current.show(4, 'review'));
    await flush();
    expect(calls).toHaveLength(2);
    expect(calls[0].signal.aborted).toBe(true);
    expect(calls[1].signal.aborted).toBe(false);
    act(() => calls[0].onStep(step('stronger')));
    act(() => calls[0].onMeter({ step: 'luck', percent: 60 }));
    act(() => calls[1].onStep(step('luck', 'none')));
    expect(hook.current.run).toMatchObject({ turn: 4, steps: [{ kind: 'luck' }] });
    expect(hook.current.run?.running, 'the first search\'s reading is not the second one\'s').toBeUndefined();
    expect(hook.current.reading?.get()).toBe(0);
  });

  test('a job that breaks reads failed', async () => {
    const { result: hook } = renderHook(() => useWinPaths(app(), REPLAY('g7')));
    act(() => hook.current.show(3, 'review'));
    await flush();
    act(() => calls[0].onMeter({ step: 'stronger', percent: 20 }));
    await act(async () => { calls[0].fail(new Error('the worker broke')); });
    expect(hook.current.run?.status).toBe('failed');
    expect(hook.current.run?.running, 'a failed search leaves no reading').toBeUndefined();
  });

  test('a position that cannot be rebuilt reads failed and starts no worker', async () => {
    const { result: hook } = renderHook(() => useWinPaths(app({ acquire: () => Promise.reject(new Error('no position')) }), REPLAY('g8')));
    act(() => hook.current.show(3, 'review'));
    await flush();
    expect(hook.current.run?.status).toBe('failed');
    expect(calls).toHaveLength(0);
  });

  test('another replay shows no search of the previous one, and stops it', async () => {
    const { result: hook, rerender } = renderHook(({ replay }) => useWinPaths(app(), replay), { initialProps: { replay: REPLAY('g9') } });
    act(() => hook.current.show(3, 'review'));
    await flush();
    expect(hook.current.run).not.toBeNull();
    rerender({ replay: REPLAY('g10') });
    expect(hook.current.run).toBeNull();
    expect(calls[0].signal.aborted).toBe(true);
  });

  test('the sets still loading make the search unavailable', () => {
    const { result: hook } = renderHook(() => useWinPaths(app({ smogonPending: true }), REPLAY('g11')));
    expect(hook.current.unavailable).toMatch(/Smogon/);
  });

  test('leaving the page stops the search and ends the client', async () => {
    const { result: hook, unmount } = renderHook(() => useWinPaths(app(), REPLAY('g12')));
    act(() => hook.current.show(3, 'review'));
    await flush();
    unmount();
    expect(calls[0].signal.aborted).toBe(true);
    expect(disposed).toHaveBeenCalledTimes(1);
  });
});

describe('useWinPaths, the winner\'s line', () => {
  const proofOf = (extra: Partial<NonNullable<EvalResult['forcedWin']>> = {}): NonNullable<EvalResult['forcedWin']> =>
    ({ side: 'p1', turns: 2, mass: 0.8, caveat: 'none', engineScore: 1, states: 6, ...extra });

  test.each([['singles', 'move scald'], ['doubles', 'move scald 1, move protect']])('%s: opening the line asks the worker for the proof\'s side, its turns, the prover\'s own root order and its sure strike, and stops a running loser\'s search', async (kind, choice) => {
    const rows = (label: string, first: string, second: string) => [rankedChoice(first, label, 0.3), rankedChoice(second, 'Hydro Pump', 0.29)];
    const own = rows('Scald', choice, kind === 'singles' ? 'move hydropump' : 'move hydropump 1, move protect');
    const proved: EvalResult = { ...evalResult(kind as 'singles' | 'doubles'), perSide: { ...evalResult('singles').perSide, p1: own }, forcedWin: proofOf({ choice }) };
    const results = [null, null, proved, null];
    const { result: hook } = renderHook(() => useWinPaths(app({ results }), REPLAY('g30', 'BKC')));
    expect(hook.current.proofAt(3)).toEqual({ side: 'p1', turns: 2, mass: 0.8 });
    expect(hook.current.proofAt(2)).toBeNull();
    act(() => hook.current.show(3, 'card'));
    await flush();
    act(() => hook.current.show(3, 'card', 'proof'));
    await flush();
    expect(calls).toHaveLength(2);
    expect(calls[0].signal.aborted).toBe(true);
    expect(calls[1].signal.aborted).toBe(false);
    expect(hook.current.run).toMatchObject({ turn: 3, side: 'p1', from: 'card', question: 'proof', status: 'searching' });
    expect(calls[1].request).toMatchObject({ side: 'p1', turn: 3, turns: 2, rootOrder: [own[1].choice, own[0].choice], proof: { choice }, tera: true, sleepClause: true, ruleset: 'standard' });
    expect(calls[0].request.proof).toBeUndefined();
    act(() => hook.current.show(3, 'card'));
    await flush();
    expect(calls[1].signal.aborted).toBe(true);
    expect(hook.current.run).toMatchObject({ question: 'lost', side: 'p2' });
  });

  test.each([['singles', 'move scald', 'move hydropump'], ['doubles', 'move scald 1, move protect', 'move hydropump 1, move protect']])('%s: a proof whose root choice is in the list asks with that choice first', async (kind, first, second) => {
    const own = [rankedChoice(first, 'Scald', 0.3), rankedChoice(second, 'Hydro Pump', 0.29)];
    const proved: EvalResult = { ...evalResult(kind as 'singles' | 'doubles'), perSide: { ...evalResult('singles').perSide, p1: own }, forcedWin: proofOf({ rootChoice: second }) };
    const { result: hook } = renderHook(() => useWinPaths(app({ results: [null, null, proved, null] }), REPLAY(`g33${kind}`, 'BKC')));
    act(() => hook.current.show(3, 'card', 'proof'));
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0].request).toMatchObject({ side: 'p1', turns: 2, rootOrder: [own[1].choice, own[0].choice], proof: { choice: second } });
  });

  test('a proof without a sure strike asks with an empty proof, and a game without a loser still offers it', async () => {
    const results = [null, null, { ...evalResult('singles'), forcedWin: proofOf({ side: 'p2', turns: 1 }) }, null];
    const { result: hook } = renderHook(() => useWinPaths(app({ results }), { ...REPLAY('g31'), log: '|turn|4\n|tie' }));
    expect(hook.current.offered).toBeNull();
    act(() => hook.current.show(3, 'card', 'proof'));
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0].request).toMatchObject({ side: 'p2', turns: 1, proof: {} });
    expect(hook.current.playedLabel(3, 'p2')).toBe('High Jump Kick');
    expect(hook.current.playedLabel(3, 'p1')).toBe('Earthquake');
  });

  test('a turn without a proof starts nothing, and a finished proof is kept under a key of its own', async () => {
    const results = [null, null, { ...evalResult('singles'), forcedWin: proofOf() }, null];
    const { result: hook } = renderHook(() => useWinPaths(app({ results }), REPLAY('g32', 'BKC')));
    act(() => hook.current.show(2, 'card', 'proof'));
    await flush();
    expect(calls).toHaveLength(0);
    expect(hook.current.run).toBeNull();
    act(() => hook.current.show(3, 'card', 'proof'));
    await flush();
    await act(async () => { calls[0].finish({ side: 'p1', turn: 3, steps: [step('stronger')] }); });
    act(() => hook.current.show(3, 'card'));
    await flush();
    expect(saved).toHaveLength(1);
    const keyFor = (request: WinPathsRequest) => winPathsStoreKey(turnCacheKey('g32', 3, SNAPSHOTS.length, 'fp'), 'standard', request);
    expect(saved[0].key).toBe(keyFor(calls[0].request));
    expect(saved[0].key).not.toBe(keyFor(calls[1].request));
    expect(calls[1].request.proof).toBeUndefined();
  });
});

const doublesResult: EvalResult = { ...evalResult('doubles'), perSide: {
  p1: [rankedChoice('move scald 1, move protect', 'Scald, Protect', 0.3)],
  p2: [rankedChoice('move bulletpunch 1, move protect', 'Bullet Punch, Protect', -0.2), rankedChoice('move highjumpkick 1, move protect', 'High Jump Kick, Protect', -0.4)],
} };

describe('useWinPaths keeps a finished answer', () => {
  const answer = (turn: number): WinPaths => ({ side: 'p2', turn, steps: [step('stronger'), step('luck', 'none')] });
  const keyOf = (id: string, request: WinPathsRequest, fingerprint = 'fp') => winPathsStoreKey(turnCacheKey(id, request.turn, SNAPSHOTS.length, fingerprint), 'standard', request);

  test.each([['singles', undefined], ['doubles', doublesResult]])('a stored %s answer shows its steps and reads done without rebuilding the position or asking the worker', async (_type, ranking) => {
    const probe = vi.fn(() => Promise.resolve('{"position":true}'));
    const { result: hook } = renderHook(() => useWinPaths(app({ ranking, acquire: probe }), REPLAY('g20', 'BKC')));
    act(() => hook.current.show(3, 'review'));
    await flush();
    const request = calls[0].request;
    calls[0].fail(new Error('cancelled'));
    calls.length = 0;
    probe.mockClear();
    stored.set(keyOf('g20', request), { key: keyOf('g20', request), kind: 'winPaths', paths: answer(3), savedAt: 1 });
    act(() => hook.current.show(3, 'card'));
    await flush();
    expect(hook.current.run).toMatchObject({ turn: 3, side: 'p2', from: 'card', status: 'done', steps: [{ kind: 'stronger' }, { kind: 'luck' }] });
    expect(probe).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  test.each([['singles', undefined], ['doubles', doublesResult]])('a finished %s search saves its answer under the turn\'s key', async (_type, ranking) => {
    const { result: hook } = renderHook(() => useWinPaths(app({ ranking }), REPLAY('g21', 'BKC')));
    act(() => hook.current.show(3, 'review'));
    await flush();
    await act(async () => { calls[0].finish(answer(3)); });
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ key: keyOf('g21', calls[0].request), kind: 'winPaths', paths: answer(3) });
    expect(hook.current.run?.status).toBe('done');
  });

  test('a failed or a stopped search saves nothing', async () => {
    const { result: hook } = renderHook(() => useWinPaths(app(), REPLAY('g22', 'BKC')));
    act(() => hook.current.show(3, 'review'));
    await flush();
    await act(async () => { calls[0].fail(new Error('the worker broke')); });
    act(() => hook.current.show(3, 'review'));
    await flush();
    act(() => hook.current.hide());
    await act(async () => { calls[1].fail(new Error('cancelled')); });
    expect(saved).toHaveLength(0);
  });

  test('another sets fingerprint reads another key and so finds nothing', async () => {
    const first = renderHook(() => useWinPaths(app(), REPLAY('g23', 'BKC')));
    act(() => first.result.current.show(3, 'review'));
    await flush();
    const key = keyOf('g23', calls[0].request);
    stored.set(key, { key, kind: 'winPaths', paths: answer(3), savedAt: 1 });
    const other = renderHook(() => useWinPaths(app({ fingerprint: 'fp2' }), REPLAY('g23', 'BKC')));
    act(() => other.result.current.show(3, 'review'));
    await flush();
    expect(other.result.current.run?.status).toBe('searching');
    expect(loaded).toContain(keyOf('g23', calls[0].request, 'fp2'));
    expect(loaded.at(-1)).not.toBe(key);
  });

  test.each(['resolves', 'rejects'] as const)('a search that %s after the page is gone sets no state', async outcome => {
    const { result: hook, unmount } = renderHook(() => useWinPaths(app(), REPLAY('g-gone')), { reactStrictMode: true });
    act(() => hook.current.show(3, 'card'));
    await flush();
    unmount();
    const paths = { steps: [step('forced')] } as unknown as WinPaths;
    expect(await settleAfterUnmount(() => {
      calls[0].onMeter({ step: 'forced', percent: 50 } as unknown as WinPathsMeter);
      calls[0].onStep(step('forced'));
      if (outcome === 'resolves') calls[0].finish(paths);
      else calls[0].fail(new Error('late'));
    })).toEqual(QUIET);
    expect(saved.map(entry => entry.paths)).toEqual(outcome === 'resolves' ? [paths] : []);
  });
});
