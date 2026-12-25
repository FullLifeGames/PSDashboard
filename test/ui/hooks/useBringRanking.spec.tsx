import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { PokemonSet } from '@pkmn/sim';
import type { BringMeter, BringRanking, BringRankingRequest, EvalResult } from '@fulllifegames/eval-engine';
import type { ReplayData } from '@fulllifegames/replay-core';
import type { AppController } from '../../../src/hooks/useAppController';
import { useBringRanking } from '../../../src/hooks/useBringRanking';
import { turnCacheKey } from '../../../src/hooks/useEvalView';
import { bringStoreKey, type StoredBringRanking } from '../../../src/lib/eval-cache-store';

interface Call { leads?: EvalResult | null; request: BringRankingRequest; ruleset: string; signal: AbortSignal; onMeter: (meter: BringMeter) => void; onPartial: (ranking: BringRanking) => void; finish: (ranking: BringRanking) => void; fail: (error: Error) => void }
const calls: Call[] = [];
const disposed = vi.fn();

vi.mock('../../../src/lib/eval/worker-client', () => ({
  EvalWorkerClient: class {
    bringRanking(request: BringRankingRequest, ruleset: string, handlers: Pick<Call, 'leads' | 'signal' | 'onMeter' | 'onPartial'>) {
      return new Promise<BringRanking>((resolve, reject) => {
        calls.push({ request, ruleset, ...handlers, finish: resolve, fail: reject });
      });
    }
    dispose() { disposed(); }
  },
}));

const stored = new Map<string, StoredBringRanking>();
const saved: StoredBringRanking[] = [];
vi.mock('../../../src/lib/eval-cache-store', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/lib/eval-cache-store')>(),
  loadStoredBringRanking: vi.fn(async (key: string) => stored.get(key) ?? null),
  saveStoredBringRanking: vi.fn(async (value: StoredBringRanking) => { saved.push(value); }),
}));

const built: { teams: { p1Team: PokemonSet[]; p2Team: PokemonSet[] } } = { teams: { p1Team: [], p2Team: [] } };
vi.mock('../../../src/lib/eval-acquire', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/lib/eval-acquire')>(),
  buildReplayTeams: vi.fn(async () => built.teams),
}));

const team = (prefix: string, size: number): PokemonSet[] => Array.from({ length: size }, (_, index) => ({ name: `${prefix}${index}`, species: `${prefix}${index}`, moves: [] }) as unknown as PokemonSet);
const REPLAY = (id: string, formatid = 'gen9vgc2025regg'): ReplayData => ({ id, format: formatid, formatid, players: ['Ava', 'Ben'], log: '', uploadtime: 0, views: 0 });
const world = (p1: string[], p2: string[], weight = 1, guessed = { p1: 0, p2: 0 }) => ({ p1, p2, guessed, weight });

interface Extra { count?: number | null; worlds?: ReturnType<typeof world>[] | null; fingerprint?: string; smogonPending?: boolean }
function app(extra: Extra = {}): AppController {
  const count = extra.count === undefined ? 4 : extra.count;
  const worlds = extra.worlds === undefined ? [world(['a0', 'a1', 'a2', 'a3'], ['b0', 'b1', 'b2', 'b3'])] : extra.worlds;
  return {
    ctx: {
      replay: { snapshots: [{}, {}] },
      knowledge: { setsFingerprint: extra.fingerprint ?? 'fp' },
      meta: { bringCount: count, bringWorlds: worlds && worlds.length > 1 ? worlds : null, bringOnlyLists: worlds?.[0] ? { p1: worlds[0].p1, p2: worlds[0].p2, guessed: worlds[0].guessed } : null },
      teamSources: {},
    },
    engine: { smogonPending: extra.smogonPending ?? false, evalView: { effectiveTera: true, effectiveSleepClause: false, effectiveRuleset: 'vgc' } },
  } as unknown as AppController;
}

const ranking: BringRanking = { side: 'p1', count: 4, sets: [{ set: 0, bodies: ['a0', 'a1', 'a2', 'a3'], first: 0.1, value: 0.2, lead: ['a0', 'a1'], close: [] }] };
const flush = () => act(async () => { for (let i = 0; i < 3; i++) await new Promise(resolve => setTimeout(resolve, 0)); });

beforeAll(async () => { await import('../../../src/lib/lazy/branch-engine'); }, 60_000);
beforeEach(() => {
  calls.length = 0; disposed.mockClear(); stored.clear(); saved.length = 0;
  built.teams = { p1Team: team('a', 6), p2Team: team('b', 6) };
});
afterEach(() => vi.clearAllMocks());

describe('useBringRanking', () => {
  test('nothing is offered or built while the card does not ask for it', async () => {
    const { result } = renderHook(() => useBringRanking(app(), REPLAY('g1'), false));
    await flush();
    expect(result.current.offered).toEqual({ p1: false, p2: false });
    expect(result.current.runs).toEqual({ p1: null, p2: null });
  });

  test.each([
    ['VGC: four of six', 'gen9vgc2025regg', 4, 6, true],
    ['Battle Stadium Singles: three of six', 'gen9bssregi', 3, 6, true],
    ['a team no larger than the count', 'gen9vgc2025regg', 4, 4, false],
    ['a format without a bring count', 'gen9ou', null, 6, false],
  ])('%s: the list is offered or not', async (_title, formatid, count, size, offered) => {
    built.teams = { p1Team: team('a', size), p2Team: team('b', size) };
    const worlds = count === null ? null : [world(['a0', 'a1', 'a2', 'a3'].slice(0, count), ['b0', 'b1', 'b2', 'b3'].slice(0, count))];
    const { result } = renderHook(() => useBringRanking(app({ count, worlds }), REPLAY('g2', formatid), true));
    await flush();
    expect(result.current.offered).toEqual({ p1: offered, p2: offered });
  });

  test.each([['VGC', 'gen9vgc2025regg', 4], ['Battle Stadium Singles', 'gen9bssregi', 3]])('%s: a click starts the job for one side with the whole teams, the engine settings and the Turn 0 result', async (_type, formatid, count) => {
    const worlds = [world(['a0', 'a1', 'a2', 'a3'].slice(0, count), ['b0', 'b1', 'b2', 'b3'].slice(0, count))];
    const leads: EvalResult = { score: 0.1, interval: 0, depthCompleted: 2, perSide: { p1: [], p2: [] }, leadsPlayed: true };
    const { result } = renderHook(() => useBringRanking(app({ count, worlds }), REPLAY('g3', formatid), true, leads));
    await flush();
    act(() => result.current.start('p2'));
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0].ruleset).toBe('vgc');
    expect(calls[0].leads).toBe(leads);
    expect(calls[0].request).toMatchObject({ side: 'p2', count, tera: true, sleepClause: false, always: [0], foe: [{ list: ['a0', 'a1', 'a2', 'a3'].slice(0, count), guessed: 0, weight: 1 }] });
    expect(calls[0].request.teams.p1).toHaveLength(6);
    expect(result.current.runs.p2).toMatchObject({ status: 'running', meter: null, ranking: null });
    expect(result.current.runs.p1).toBeNull();
  });

  test('the meter reaches the run, one update per whole percent; the result closes it and is saved under its key', async () => {
    const { result } = renderHook(() => useBringRanking(app(), REPLAY('g4'), true));
    await flush();
    act(() => result.current.start('p1'));
    await flush();
    act(() => calls[0].onMeter({ pass: 'first', done: 1, total: 540 }));
    expect(result.current.runs.p1?.meter).toEqual({ pass: 'first', done: 1, total: 540 });
    act(() => calls[0].onMeter({ pass: 'first', done: 2, total: 540 }));
    expect(result.current.runs.p1?.meter?.done, 'the same percent changes nothing').toBe(1);
    act(() => calls[0].onMeter({ pass: 'first', done: 270, total: 540 }));
    expect(result.current.runs.p1?.meter?.done).toBe(270);
    await act(async () => { calls[0].finish(ranking); await Promise.resolve(); });
    expect(result.current.runs.p1).toMatchObject({ status: 'done', ranking });
    expect(saved).toHaveLength(1);
    expect(saved[0].key).toBe(bringStoreKey(turnCacheKey('g4', 0, 2, 'fp'), 'vgc', calls[0].request));
    expect(saved[0]).toMatchObject({ kind: 'bringRanking', ranking });
  });

  test('the rows of a running list reach the run as each set finishes; only the whole list is saved', async () => {
    const { result } = renderHook(() => useBringRanking(app(), REPLAY('g4'), true));
    await flush();
    act(() => result.current.start('p1'));
    await flush();
    const partial: BringRanking = { ...ranking, playing: ranking.sets.length, sets: ranking.sets.map(({ set, bodies, first }) => ({ set, bodies, first })) };
    act(() => calls[0].onPartial(partial));
    expect(result.current.runs.p1).toMatchObject({ status: 'running', ranking: partial });
    expect(saved).toHaveLength(0);
    await act(async () => { calls[0].finish(ranking); await Promise.resolve(); });
    expect(result.current.runs.p1).toMatchObject({ status: 'done', ranking });
    expect(saved.map(record => record.ranking)).toEqual([ranking]);
  });

  test('a kept list shows at once and starts no job', async () => {
    const { result } = renderHook(() => useBringRanking(app(), REPLAY('g5'), true));
    await flush();
    act(() => result.current.start('p1'));
    await flush();
    const { request } = calls[0];
    act(() => result.current.stop('p1'));
    stored.set(bringStoreKey(turnCacheKey('g5', 0, 2, 'fp'), 'vgc', request), { key: 'k', kind: 'bringRanking', ranking, savedAt: 1 });
    calls.length = 0;
    act(() => result.current.start('p1'));
    await flush();
    expect(calls).toHaveLength(0);
    expect(result.current.runs.p1).toMatchObject({ status: 'done', ranking });
  });

  test('a stop aborts the job, clears the run, and a late answer shows nothing', async () => {
    const { result } = renderHook(() => useBringRanking(app(), REPLAY('g6'), true));
    await flush();
    act(() => result.current.start('p1'));
    await flush();
    act(() => result.current.stop('p1'));
    expect(calls[0].signal.aborted).toBe(true);
    expect(result.current.runs.p1).toBeNull();
    await act(async () => { calls[0].finish(ranking); await Promise.resolve(); });
    expect(result.current.runs.p1).toBeNull();
    expect(saved).toHaveLength(0);
  });

  test('the two sides run beside each other and stop alone', async () => {
    const { result } = renderHook(() => useBringRanking(app(), REPLAY('g7'), true));
    await flush();
    act(() => { result.current.start('p1'); result.current.start('p2'); });
    await flush();
    expect(calls.map(call => call.request.side)).toEqual(['p1', 'p2']);
    act(() => result.current.stop('p1'));
    expect(calls[0].signal.aborted).toBe(true);
    expect(calls[1].signal.aborted).toBe(false);
    expect(result.current.runs.p2?.status).toBe('running');
  });

  test('an edited set changes the key: the old run ends and the new list is read under a new key', async () => {
    let fingerprint = 'fp1';
    const { result, rerender } = renderHook(() => useBringRanking(app({ fingerprint }), REPLAY('g8'), true));
    await flush();
    act(() => result.current.start('p1'));
    await flush();
    built.teams = { p1Team: team('a', 6).map(set => ({ ...set, item: 'Leftovers' })), p2Team: team('b', 6) };
    fingerprint = 'fp2';
    rerender();
    await flush();
    expect(calls[0].signal.aborted).toBe(true);
    expect(result.current.runs.p1).toBeNull();
    act(() => result.current.start('p1'));
    await flush();
    await act(async () => { calls[1].finish(ranking); await Promise.resolve(); });
    expect(saved[0].key).toBe(bringStoreKey(turnCacheKey('g8', 0, 2, 'fp2'), 'vgc', calls[1].request));
    expect(saved[0].key).not.toBe(bringStoreKey(turnCacheKey('g8', 0, 2, 'fp1'), 'vgc', calls[0].request));
  });

  test('another replay ends the run and shows none of the first replay\'s lists', async () => {
    let replay = REPLAY('g9');
    const { result, rerender } = renderHook(() => useBringRanking(app(), replay, true));
    await flush();
    act(() => result.current.start('p1'));
    await flush();
    replay = REPLAY('g10');
    rerender();
    await flush();
    expect(calls[0].signal.aborted).toBe(true);
    expect(result.current.runs.p1).toBeNull();
  });

  test('a failed job shows as failed, and a new click may start again', async () => {
    const { result } = renderHook(() => useBringRanking(app(), REPLAY('g11'), true));
    await flush();
    act(() => result.current.start('p1'));
    await flush();
    await act(async () => { calls[0].fail(new Error('boom')); await Promise.resolve(); });
    expect(result.current.runs.p1?.status).toBe('failed');
    act(() => result.current.start('p1'));
    await flush();
    expect(calls).toHaveLength(2);
  });

  test('a short side hands the worlds to the request: the lists, their guesses and their weights', async () => {
    const worlds = [
      world(['a0', 'a1', 'a2', 'a3'], ['b0', 'b1', 'b2', 'b4'], 0.6, { p1: 0, p2: 1 }),
      world(['a0', 'a1', 'a2', 'a3'], ['b0', 'b1', 'b2', 'b5'], 0.4, { p1: 0, p2: 1 }),
    ];
    const { result } = renderHook(() => useBringRanking(app({ worlds }), REPLAY('g12'), true));
    await flush();
    act(() => result.current.start('p1'));
    await flush();
    expect(calls[0].request.foe).toEqual([
      { list: ['b0', 'b1', 'b2', 'b4'], guessed: 1, weight: 0.6 }, { list: ['b0', 'b1', 'b2', 'b5'], guessed: 1, weight: 0.4 },
    ]);
  });

  test('waiting for the Smogon data blocks the start and says why', async () => {
    const { result } = renderHook(() => useBringRanking(app({ smogonPending: true }), REPLAY('g13'), true));
    await flush();
    expect(result.current.unavailable).toMatch(/Smogon/);
    act(() => result.current.start('p1'));
    await flush();
    expect(calls).toHaveLength(0);
  });

  test('the client is disposed with the hook', async () => {
    const { result, unmount } = renderHook(() => useBringRanking(app(), REPLAY('g14'), true));
    await flush();
    act(() => result.current.start('p1'));
    await flush();
    unmount();
    expect(disposed).toHaveBeenCalled();
  });
});
