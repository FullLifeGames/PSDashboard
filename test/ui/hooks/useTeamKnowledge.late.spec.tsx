import { describe, expect, test, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { inferOpponentTeam } from '@fulllifegames/replay-core';
import { useTeamKnowledge, type TeamKnowledgeInputs } from '../../../src/hooks/useTeamKnowledge';
import { replayFixture } from '../fixtures/replay';
import { fakeReplayWorkerClient } from '../fixtures/worker';
import { QUIET, deferred, settleAfterUnmount } from '../fixtures/after-unmount';

const heldPools = vi.hoisted(() => ({ gate: null as Promise<void> | null, asked: 0 }));
vi.mock('../../../src/lib/sets-io', async importOriginal => {
  const real = await importOriginal<typeof import('../../../src/lib/sets-io')>();
  return {
    ...real,
    loadImportPools: async (...args: Parameters<typeof real.loadImportPools>) => {
      heldPools.asked += 1;
      if (heldPools.gate) await heldPools.gate;
      return real.loadImportPools(...args);
    },
  };
});

const { replayData, observations, speedOrders, hpEvidence } = replayFixture('singles');
const p1Info = inferOpponentTeam(replayData.log, 'p1');
const opponentInfo = inferOpponentTeam(replayData.log, 'p2');

const inputs = (replayWorker: TeamKnowledgeInputs['replayWorker']): TeamKnowledgeInputs => ({
  replayData, p1Info, opponentInfo, observations, speedOrders, hpEvidence, replayWorker,
  usageStats: { stats: null, loading: false, error: null }, setAssumptions: { assumptions: null, loading: false, error: null },
  onTeamsEdited: vi.fn(),
});

describe('a panel asked for before the page goes', () => {
  test.each([['editor', 'resolves'], ['editor', 'rejects'], ['sets panel', 'resolves'], ['sets panel', 'rejects']] as const)(
    'the %s does not open when the solve %s late',
    async (kind, outcome) => {
      const solve = deferred<Map<string, never>>();
      const wired = inputs({ solveSpreads: () => solve.promise } as unknown as TeamKnowledgeInputs['replayWorker']);
      const { result, unmount } = renderHook(() => useTeamKnowledge(wired), { reactStrictMode: true });
      const asked = heldPools.asked;
      act(() => { void (kind === 'editor' ? result.current.setEditorSide('p1') : result.current.setSetsPanelOpen(true)); });
      unmount();
      expect(await settleAfterUnmount(() => solve.settle(outcome, new Map()))).toEqual(QUIET);
      expect(heldPools.asked).toBe(asked);
    },
  );

  test.each(['resolves', 'rejects'] as const)('the sets panel stays shut when its pools load %s late', async outcome => {
    const pools = deferred<void>();
    heldPools.gate = pools.promise;
    try {
      const wired = inputs(fakeReplayWorkerClient(() => [{ type: 'solveSpreadsResult', entries: [] }]).client);
      const { result, unmount } = renderHook(() => useTeamKnowledge(wired), { reactStrictMode: true });
      const asked = heldPools.asked;
      act(() => result.current.setSetsPanelOpen(true));
      await waitFor(() => expect(heldPools.asked).toBe(asked + 1));
      unmount();
      expect(await settleAfterUnmount(() => pools.settle(outcome, undefined))).toEqual(QUIET);
    } finally {
      heldPools.gate = null;
    }
  });
});
