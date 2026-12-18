import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { loadSimMods } from '@fulllifegames/eval-engine';
import type { ReplayData } from '@fulllifegames/replay-core';
import { doublesReplay, singlesReplay } from '../../fixtures/replay';
import { stubReplayFetch } from '../../fixtures/network';
import { realReplayWorkerClient } from '../../fixtures/worker';
import { startedRecord } from '../../fixtures/new-game';
import { encodeBranchShare } from '../../../../src/lib/branch-share';

const worker = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('../../fixtures/worker').realReplayWorkerClient> }));
vi.mock('../../../../src/hooks/useReplayWorker', () => ({ useReplayWorker: () => worker.current!.client }));

const { useReplayContext } = await import('../../../../src/hooks/controller/replay-context');

beforeEach(() => {
  worker.current = realReplayWorkerClient();
  stubReplayFetch([singlesReplay(), doublesReplay(), championsOpenGame()]);
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const championsOpenGame = () => JSON.parse(readFileSync('test/e2e/fixtures/dock-championsvgc-2625939941.json', 'utf-8')) as ReplayData;

describe('useReplayContext', () => {
  test('starts with every section in its neutral state', () => {
    const { result } = renderHook(() => useReplayContext());
    const ctx = result.current;
    expect(ctx.replay.replayData).toBeNull();
    expect(ctx.replay.loadedReplayUrl).toBeNull();
    expect(ctx.replay.embed).toBe(false);
    expect(ctx.branch.branching).toBe(false);
    expect(ctx.evaluation.status).toBe('idle');
    expect(ctx.smogon.usageStats).toEqual({ stats: null, loading: false, error: null });
    expect(ctx.shared.sharedBranch).toBeNull();
    expect(ctx.refreshQueue.pendingBranchRefresh).toBeNull();
    expect(ctx.knowledge.effectiveP1Info).toBeNull();
    expect(ctx.meta).toEqual({ replayGen: 9, bringCount: null, bringOnlyLists: null, bringWorlds: null, bench: null, replayGameType: null, evalIsDoubles: false });
    expect(ctx.animateBranchTurns).toBe(true);
    expect(ctx.branchWindowOpenRef.current).toBe(false);
    expect(ctx.positions.getExact(1)).toBeNull();
  });

  test('a game opens as the context\'s game; a replay loaded after it is a replay again: no record, its own link, its own positions', async () => {
    const { result } = renderHook(() => useReplayContext());
    const record = await startedRecord('gen9ou');
    await act(async () => { await result.current.newGame.openRecord(record); });
    await waitFor(() => expect(result.current.replay.replayData?.id).toBe(record.id));
    expect(result.current.newGame.record?.id).toBe(record.id);
    expect(result.current.replay.loadedReplayUrl).toBeNull();

    const replay = singlesReplay();
    await act(async () => { await result.current.replay.loadReplay(replay.id); });
    expect(result.current.replay.replayData?.id).toBe(replay.id);
    expect(result.current.newGame.record).toBeNull();
    expect(result.current.replay.loadedReplayUrl).toBe(`https://replay.pokemonshowdown.com/${replay.id}`);
    expect(result.current.positions.exactKeyFor(2)).toBe(`${replay.id}:2:${result.current.knowledge.setsFingerprint}`);

    await act(async () => { await result.current.newGame.openRecord(record); });
    await waitFor(() => expect(result.current.replay.replayData?.id).toBe(record.id));
    await act(async () => { await result.current.replay.loadReplay('no-such-replay-at-all'); });
    expect(result.current.newGame.record?.id).toBe(record.id);
  });

  test.each([['singles', singlesReplay], ['doubles', doublesReplay]] as const)('%s: New Replay in a shared branch link clears the link and the replay loaded before it, so the loader comes up', async (_kind, make) => {
    const replay = make();
    const { result } = renderHook(() => useReplayContext());
    await act(async () => { await result.current.replay.loadReplay(replay.id); });
    expect(result.current.replay.replayData?.id).toBe(replay.id);
    const branch = {
      version: 1 as const, replayId: replay.id, format: '[Gen 9] OU', formatid: 'gen9ou', players: ['Alice', 'Bob'] as [string, string], branchTurn: 2,
      createdAt: '2026-04-29T08:00:00.000Z', choices: [{ turnNumber: 2, p1Choice: 'move 1', p2Choice: 'move 2' }],
      finalLog: '|player|p1|Alice|\n|player|p2|Bob|\n|turn|1\n|turn|2',
    };
    act(() => {
      window.location.hash = `#branch=${encodeBranchShare(branch)}`;
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(result.current.shared.sharedBranch?.replayId).toBe(replay.id);
    act(() => result.current.shared.handleNewReplay());
    expect(result.current.shared.sharedBranch).toBeNull();
    expect(result.current.replay.replayData).toBeNull();
    expect(result.current.newGame.record).toBeNull();
    expect(window.location.hash).toBe('');
  });

  test('a loaded replay fills the meta, the team knowledge, and the sources; the Smogon data settles as absent', async () => {
    const replay = singlesReplay();
    const { result } = renderHook(() => useReplayContext());
    await act(async () => { await result.current.replay.loadReplay(replay.id); });

    const ctx = result.current;
    expect(ctx.replay.replayData?.id).toBe(replay.id);
    expect(ctx.replay.loadedReplayUrl).toBe(`https://replay.pokemonshowdown.com/${replay.id}`);
    expect(ctx.replay.snapshots.length).toBeGreaterThan(1);
    expect(ctx.meta.replayGameType).toBe('singles');
    expect(ctx.meta.evalIsDoubles).toBe(false);
    expect(ctx.knowledge.effectiveP1Info?.pokemon.length).toBeGreaterThan(0);
    expect(ctx.teamSources.effectiveP2Info).toBe(ctx.knowledge.effectiveP2Info);
    expect(ctx.positions.exactKeyFor(2)).toBe(`${replay.id}:2:${ctx.knowledge.setsFingerprint}`);

    await waitFor(() => expect(result.current.smogon.usageStats.loading).toBe(false));
    expect(result.current.smogon.usageStats.error).toMatch(/No Smogon usage stats/);
    await waitFor(() => expect(result.current.smogon.setAssumptions.loading).toBe(false));
  });

  test('an open bring-limited game rebuilds its heaviest world and hands the bench of both sides to the branch', async () => {
    await loadSimMods('gen9championsvgc2026regma');
    const replay = championsOpenGame();
    const { result } = renderHook(() => useReplayContext());
    await act(async () => { await result.current.replay.loadReplay(replay.id); });
    expect(result.current.meta.bringOnlyLists?.p1).toHaveLength(4);
    expect(result.current.meta.bringOnlyLists?.guessed).toEqual({ p1: 1, p2: 0 });
    expect(result.current.meta.bench?.lists.p1).toEqual(result.current.meta.bringOnlyLists?.p1);
    expect([...(result.current.meta.bench?.lists.p2 ?? [])].sort()).toEqual(['Aerodactyl', 'Farigiraf', 'Kingambit', 'Sylveon']);
  });

  test('a doubles replay reads as doubles for the evaluation', async () => {
    const replay = doublesReplay();
    const { result } = renderHook(() => useReplayContext());
    await act(async () => { await result.current.replay.loadReplay(replay.id); });
    expect(result.current.meta.replayGameType).toBe('doubles');
    expect(result.current.meta.evalIsDoubles).toBe(true);
  });

  test('team edits queue a branch refresh only while a branch window is open', async () => {
    const { result } = renderHook(() => useReplayContext());
    await act(async () => { await result.current.replay.loadReplay(singlesReplay().id); });
    const teams = { p1: result.current.knowledge.effectiveP1Info!, p2: result.current.knowledge.effectiveP2Info! };
    act(() => result.current.refreshQueue.handleTeamsEdited(teams));
    expect(result.current.refreshQueue.pendingBranchRefresh).toBeNull();

    result.current.branchWindowOpenRef.current = true;
    act(() => result.current.refreshQueue.handleTeamsEdited(teams));
    expect(result.current.refreshQueue.pendingBranchRefresh).toMatchObject({ p1Info: teams.p1, p2Info: teams.p2, history: [], p1Choices: [], p2Choices: [] });
    act(() => result.current.refreshQueue.clearRefreshRequest());
    expect(result.current.refreshQueue.pendingBranchRefresh).toBeNull();
  });

  test('opening the original of a shared branch clears the share and loads the replay', async () => {
    const replay = singlesReplay();
    const { result } = renderHook(() => useReplayContext());
    await act(async () => { result.current.shared.handleLoadSharedOriginal(replay.id); });
    await waitFor(() => expect(result.current.replay.replayData?.id).toBe(replay.id));
    expect(result.current.shared.sharedBranch).toBeNull();
    act(() => result.current.setAnimateBranchTurns(false));
    expect(result.current.animateBranchTurns).toBe(false);
  });
});
