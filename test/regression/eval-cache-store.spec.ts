import { test, expect, describe, vi, afterEach } from 'vitest';
import type { BringRanking, BringRankingRequest, WinPaths, WinPathsRequest } from '@fulllifegames/eval-engine';
import type { OpponentTeamInfo } from '@fulllifegames/replay-core';
import { bringStoreKey, evalStoreKey, evalStorePrefix, loadStoredBringRanking, loadStoredEvalsByPrefix, loadStoredWinPaths, saveStoredBringRanking, saveStoredWinPaths, winPathsStoreKey } from '../../src/lib/eval-cache-store';

const request = (turn: number, extra: Partial<WinPathsRequest> = {}): WinPathsRequest =>
  ({ side: 'p1', turn, tera: true, sleepClause: true, ruleset: 'standard', ...extra });
const paths: WinPaths = { side: 'p1', turn: 7, steps: [{ kind: 'stronger', status: 'found', spent: { cells: 3, turns: 2 } }] };

function stubIndexedDb(): Map<string, { key: string; kind?: string }> {
  const rows = new Map<string, { key: string; kind?: string }>();
  const request = <T>(value: () => T) => {
    const req: { result?: T; onsuccess?: () => void; onerror?: () => void } = {};
    queueMicrotask(() => { req.result = value(); req.onsuccess?.(); });
    return req;
  };
  const objectStore = {
    createIndex: () => ({}),
    index: () => ({ openCursor: () => ({}) }),
    get: (key: string) => request(() => rows.get(key)),
    getAll: (range: { low: string; high: string }) => request(() => [...rows.values()].filter(row => row.key >= range.low && row.key <= range.high)),
    put: (value: { key: string }) => { rows.set(value.key, structuredClone(value)); },
  };
  const transaction = () => {
    const tx: { oncomplete?: () => void; objectStore: () => typeof objectStore } = { objectStore: () => objectStore };
    queueMicrotask(() => queueMicrotask(() => tx.oncomplete?.()));
    return tx;
  };
  vi.stubGlobal('IDBKeyRange', { bound: (low: string, high: string) => ({ low, high }), upperBound: () => ({}) });
  vi.stubGlobal('indexedDB', {
    open: () => {
      const req: { result: unknown; onupgradeneeded?: () => void; onsuccess?: () => void } = { result: { createObjectStore: () => objectStore, transaction } };
      queueMicrotask(() => { req.onupgradeneeded?.(); req.onsuccess?.(); });
      return req;
    },
  });
  return rows;
}

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

describe('eval cache store keys', () => {
  test('the store prefix covers every turn and engine of one replay and nothing else', () => {
    const prefix = evalStorePrefix('smogtours-gen8ou-573756');
    expect(prefix).toMatch(/^v\d+\|smogtours-gen8ou-573756:$/);
    const key = evalStoreKey('smogtours-gen8ou-573756:12:abc', 1, 1, 'mcts', true);
    expect(key.startsWith(prefix)).toBe(true);
    expect(evalStoreKey('smogtours-gen8ou-573756:0:abc', 2, 3, 'matrix', { p1: ['Garchomp'], p2: [] }).startsWith(prefix)).toBe(true);
    expect(evalStoreKey('smogtours-gen8ou-5737560:1:abc', 1, 1, 'matrix', true).startsWith(prefix)).toBe(false);
    // The IDBKeyRange upper bound: prefix + U+FFFF sorts after every real key.
    expect(key < `${prefix}￿`).toBe(true);
    expect(key > prefix).toBe(true);
  });

  test('the batch read degrades to null without IndexedDB', async () => {
    expect(await loadStoredEvalsByPrefix(evalStorePrefix('any'))).toBeNull();
  });
});

describe('win-paths store keys and records', () => {
  test('the key reads cache version, turn key, win-paths version and a digest of the rule set and the request', () => {
    const key = winPathsStoreKey('smogtours-gen6ou-649664:7:abc', 'standard', request(7));
    expect(key).toMatch(/^v\d+\|smogtours-gen6ou-649664:7:abc\|winpaths\d+:[0-9a-f]{16}$/);
    expect(key.startsWith(evalStorePrefix('smogtours-gen6ou-649664'))).toBe(true);
  });

  test('another rule set, turn or request gives another key, and the same question the same key', () => {
    const base = winPathsStoreKey('r:7:abc', 'standard', request(7));
    expect(winPathsStoreKey('r:7:abc', 'standard', request(7))).toBe(base);
    expect(winPathsStoreKey('r:7:abc', 'champions', request(7))).not.toBe(base);
    expect(winPathsStoreKey('r:8:abc', 'standard', request(7))).not.toBe(base);
    expect(winPathsStoreKey('r:7:abc', 'standard', request(7, { played: 'move scald' }))).not.toBe(base);
    expect(winPathsStoreKey('r:7:abc', 'standard', request(7, { tera: false }))).not.toBe(base);
  });

  test('reading and writing degrade to nothing without IndexedDB', async () => {
    expect(await loadStoredWinPaths('v1|r:7:abc|winpaths1:0')).toBeNull();
    await expect(saveStoredWinPaths({ key: 'v1|r:7:abc|winpaths1:0', kind: 'winPaths', paths, savedAt: 1 })).resolves.toBeUndefined();
  });

  test.each([['singles', 'move scald'], ['doubles', 'move scald 1, move protect']])('a saved %s answer reads back under its key; another key or another win-paths version reads nothing', async (_type, played) => {
    const rows = stubIndexedDb();
    const store = await import('../../src/lib/eval-cache-store');
    const key = store.winPathsStoreKey('r:7:abc', 'standard', request(7, { played }));
    await store.saveStoredWinPaths({ key, kind: 'winPaths', paths, savedAt: 5 });
    expect(rows.size).toBe(1);
    expect(await store.loadStoredWinPaths(key)).toMatchObject({ key, kind: 'winPaths', paths });
    expect(await store.loadStoredWinPaths(store.winPathsStoreKey('r:7:abc', 'standard', request(7)))).toBeNull();
    expect(await store.loadStoredWinPaths(key.replace(/\|winpaths\d+:/, '|winpaths999:'))).toBeNull();
    expect(await store.loadStoredWinPaths(key.replace(/^v\d+/, 'v0'))).toBeNull();
  });

  test('the prefix read of a replay leaves its win-paths records out, and their own prefix read returns only them', async () => {
    const rows = stubIndexedDb();
    const store = await import('../../src/lib/eval-cache-store');
    const evalKey = store.evalStoreKey('r:7:abc', 1, 1, 'matrix', true);
    rows.set(evalKey, { key: evalKey });
    const key = store.winPathsStoreKey('r:7:abc', 'standard', request(7));
    await store.saveStoredWinPaths({ key, kind: 'winPaths', paths, savedAt: 5 });
    const map = await store.loadStoredEvalsByPrefix(store.evalStorePrefix('r'));
    expect([...map!.keys()]).toEqual([evalKey]);
    expect((await store.loadStoredWinPathsByPrefix(store.evalStorePrefix('r')))!.map(record => record.key)).toEqual([key]);
  });
});

describe('bring-ranking store keys and records', () => {
  const bring = (extra: Partial<BringRankingRequest> = {}): BringRankingRequest => ({
    side: 'p1', count: 4, format: 'gen9vgc2025regg', teams: { p1: [], p2: [] }, foe: [{ list: ['A', 'B', 'C', 'D'], guessed: 0, weight: 1 }],
    always: [3], tera: true, sleepClause: false, ...extra,
  });
  const ranking: BringRanking = { side: 'p1', count: 4, sets: [{ set: 3, bodies: ['A', 'B', 'C', 'D'], first: 0.1, value: 0.2, lead: ['A', 'B'], close: [] }] };

  test('the key reads cache version, turn key, bring version and a digest of the rule set and the request', () => {
    const key = bringStoreKey('r:0:abc', 'vgc', bring());
    expect(key).toMatch(/^v\d+\|r:0:abc\|bring\d+:[0-9a-f]{16}$/);
    expect(key.startsWith(evalStorePrefix('r'))).toBe(true);
  });

  test('another rule set, side, team or list gives another key, and the same question the same key', () => {
    const base = bringStoreKey('r:0:abc', 'vgc', bring());
    expect(bringStoreKey('r:0:abc', 'vgc', bring())).toBe(base);
    expect(bringStoreKey('r:0:abc', 'champions', bring())).not.toBe(base);
    expect(bringStoreKey('r:0:abc', 'vgc', bring({ side: 'p2' }))).not.toBe(base);
    expect(bringStoreKey('r:0:abc', 'vgc', bring({ foe: [{ list: ['A', 'B', 'C', 'E'], guessed: 0, weight: 1 }] }))).not.toBe(base);
    expect(bringStoreKey('r:0:abc', 'vgc', bring({ teams: { p1: [{ species: 'Garchomp' } as never], p2: [] } }))).not.toBe(base);
    expect(bringStoreKey('r:0:abc', 'vgc', bring())).not.toBe(winPathsStoreKey('r:0:abc', 'standard', request(0)));
  });

  test('reading and writing degrade to nothing without IndexedDB', async () => {
    expect(await loadStoredBringRanking('v1|r:0:abc|bring1:0')).toBeNull();
    await expect(saveStoredBringRanking({ key: 'v1|r:0:abc|bring1:0', kind: 'bringRanking', ranking, savedAt: 1 })).resolves.toBeUndefined();
  });

  test('a saved list reads back under its key and under no other; the win-paths read never returns it', async () => {
    const rows = stubIndexedDb();
    const store = await import('../../src/lib/eval-cache-store');
    const key = store.bringStoreKey('r:0:abc', 'vgc', bring());
    await store.saveStoredBringRanking({ key, kind: 'bringRanking', ranking, savedAt: 5 });
    expect(rows.size).toBe(1);
    expect(await store.loadStoredBringRanking(key)).toMatchObject({ key, kind: 'bringRanking', ranking });
    expect(await store.loadStoredBringRanking(store.bringStoreKey('r:0:abc', 'vgc', bring({ side: 'p2' })))).toBeNull();
    expect(await store.loadStoredWinPaths(key)).toBeNull();
    expect(await store.loadStoredBringRanking(key.replace(/\|bring\d+:/, '|bring999:'))).toBeNull();
  });

  test('the prefix read of win paths leaves a bring record out, and the eval prefix read leaves both out', async () => {
    const rows = stubIndexedDb();
    const store = await import('../../src/lib/eval-cache-store');
    const evalKey = store.evalStoreKey('r:0:abc', 1, 1, 'matrix', true);
    rows.set(evalKey, { key: evalKey });
    const pathsKey = store.winPathsStoreKey('r:0:abc', 'standard', request(0));
    await store.saveStoredWinPaths({ key: pathsKey, kind: 'winPaths', paths, savedAt: 5 });
    const bringKey = store.bringStoreKey('r:0:abc', 'vgc', bring());
    await store.saveStoredBringRanking({ key: bringKey, kind: 'bringRanking', ranking, savedAt: 5 });
    expect((await store.loadStoredWinPathsByPrefix(store.evalStorePrefix('r')))!.map(record => record.key)).toEqual([pathsKey]);
    expect([...(await store.loadStoredEvalsByPrefix(store.evalStorePrefix('r')))!.keys()]).toEqual([evalKey]);
    expect((await store.loadStoredBringRankingsByPrefix(store.evalStorePrefix('r')))!.map(record => record.key)).toEqual([bringKey]);
  });
});

describe('a saved result and the guessed sets', () => {
  const species = 'Keldeo';
  const info = { pokemon: [{ species }] } as unknown as OpponentTeamInfo;
  const usage = (item: string) => ({
    format: 'gen6ou', month: 'test', source: 'test',
    pokemon: { keldeo: { species, rawCount: 1, abilities: [], items: [{ value: item, probability: 1, sourceDetail: 'test' }], spreads: [], moves: [] } },
  });

  test('is read back under the sets it was made with, and under no other guess', async () => {
    stubIndexedDb();
    const store = await import('../../src/lib/eval-cache-store');
    const { guessedSetsDigest, fingerprintWithSets } = await import('../../src/lib/team-knowledge');
    const keyFor = (digest: string) => store.evalStoreKey(`g:24:${fingerprintWithSets('edits', digest, null)}`, 1, 1, 'matrix', true);
    const unguessed = keyFor(guessedSetsDigest([info], null, null));
    const scarfed = keyFor(guessedSetsDigest([info], usage('Choice Specs'), null));
    await store.saveStoredEval({ key: unguessed, result: { score: 1 } as never, depth: 1, samples: 1, mode: 'matrix', tera: true, savedAt: Date.now() });
    expect(await store.loadStoredEval(scarfed)).toBeNull();
    expect(await store.loadStoredEval(unguessed)).not.toBeNull();
    expect(keyFor(guessedSetsDigest([info], usage('Choice Specs'), null))).toBe(scarfed);
  });

  test('a pinned team plays its own sets, so the guesses leave its key alone', async () => {
    const { fingerprintWithSets } = await import('../../src/lib/team-knowledge');
    expect(fingerprintWithSets('edits', 'ab', 'c0')).toBe(fingerprintWithSets('edits', '', 'c0'));
    expect(fingerprintWithSets('edits', 'ab', null)).not.toBe(fingerprintWithSets('edits', '', null));
    expect(fingerprintWithSets('edits', '', null)).toBe('edits');
  });
});

