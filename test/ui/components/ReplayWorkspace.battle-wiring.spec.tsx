import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { analyzeLeads } from '@fulllifegames/eval-engine';
import { useEffect } from 'react';
import type { AppController } from '../../../src/hooks/useAppController';
import { replayData, type ReplayKind } from '../fixtures/replay';
import { stubReplayFetch } from '../fixtures/network';
import { realReplayWorkerClient } from '../fixtures/worker';

const worker = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('../fixtures/worker').realReplayWorkerClient> }));
const panel = vi.hoisted(() => ({ props: [] as Array<{ source?: string; getBattle?: () => unknown; replayLog?: string }> }));
vi.mock('../../../src/hooks/useReplayWorker', () => ({ useReplayWorker: () => worker.current!.client }));
vi.mock('../../../src/lib/pokemon-options', () => ({ getMovePool: async () => ['Dragon Claw'] }));
vi.mock('../../../src/components/dock/TurnDock', () => ({
  TurnDock: (props: { source?: string; getBattle?: () => unknown; replayLog?: string }) => {
    panel.props.push(props);
    return <div data-testid="turn-dock-spy" />;
  },
}));

const { useAppController } = await import('../../../src/hooks/useAppController');
const { ReplayWorkspace } = await import('../../../src/components/ReplayWorkspace');

const ranked = vi.hoisted(() => ({ current: null as null | { p1: string[]; p2: string[] } }));

function withRankedLeads(app: AppController): AppController {
  if (!ranked.current) return app;
  const row = (names: string[]) => [{ choice: 'lead', label: `Lead ${names.join(' + ')}`, ev: 0.2, expected: 0.2, worstCase: 0.2, punishedBy: null }];
  const result = { score: 0, interval: 0, depthCompleted: 1, perSide: { p1: row(ranked.current.p1), p2: row(ranked.current.p2) } };
  const graph = { ...app.ctx.evaluation.graph, lead: { result, played: { p1: null, p2: null } } };
  return {
    ...app,
    ctx: { ...app.ctx, evaluation: { ...app.ctx.evaluation, graph } },
    analysis: { ...app.analysis, leadAnalysisData: analyzeLeads(result, { p1: null, p2: null }) },
  };
}

function Workspace({ latestRef }: { latestRef: { current: AppController | null } }) {
  const app = useAppController();
  useEffect(() => { latestRef.current = app; });
  const replay = app.ctx.replay.replayData;
  return replay ? <ReplayWorkspace app={withRankedLeads(app)} replayData={replay} /> : <p>No replay loaded</p>;
}

beforeEach(() => {
  worker.current = realReplayWorkerClient();
  panel.props.length = 0;
  ranked.current = null;
  window.history.replaceState(null, '', '/');
  let counter = 0;
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => `blob:test/${++counter}`), revokeObjectURL: vi.fn() }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function mountLoaded(kind: ReplayKind) {
  const replay = replayData(kind);
  stubReplayFetch([replay]);
  const latest = { current: null as AppController | null };
  render(<Workspace latestRef={latest} />);
  await act(async () => { await latest.current!.ctx.replay.loadReplay(replay.id); });
  await waitFor(() => expect(latest.current!.engine.smogonPending).toBe(false));
  return () => latest.current!;
}

const lastProps = () => panel.props[panel.props.length - 1];

describe('ReplayWorkspace hands the battle to the picker', () => {
  for (const kind of ['singles', 'doubles'] as const) {
    test(`${kind}: the live tip gets the branch's getBattle, a stored position its own battle and the replay's log`, async () => {
      const app = await mountLoaded(kind);
      await waitFor(() => expect(screen.getByTestId('turn-dock-spy')).toBeInTheDocument());
      expect(app().board.timeline.liveTip).toBe(false);
      expect(lastProps().getBattle).toBeUndefined();

      act(() => app().board.timeline.navigateTo({ turn: kind === 'singles' ? 2 : 1, line: 'main' }));
      act(() => app().board.deviation.requestDeviation(null));
      await waitFor(() => expect(app().board.timeline.liveTip).toBe(true), { timeout: 60_000 });
      await waitFor(() => expect(lastProps().getBattle).toBe(app().ctx.branch.getBattle));

      expect(lastProps().replayLog).toBeUndefined();

      if (kind === 'singles') {
        act(() => app().board.timeline.navigateTo({ turn: 1, line: 'main' }));
        await waitFor(() => expect(app().board.timeline.liveTip).toBe(false));
        await waitFor(() => expect(lastProps().source).toBe('stored'));
        expect(lastProps().getBattle).not.toBe(app().ctx.branch.getBattle);
        expect((lastProps().getBattle!() as { turn: number }).turn).toBe(1);
        expect(lastProps().replayLog).toBe(app().ctx.replay.replayData!.log);
      }
    }, 90_000);
  }
});

describe('ReplayWorkspace hands the engine’s leads to the picker', () => {
  test.each([['singles', 1], ['vgc', 4]] as const)('%s: Use engine’s leads fills the picks a play-out reads', async (kind, picks) => {
    const app = await mountLoaded(kind);
    act(() => app().board.timeline.handleGraphSelect(0));
    const published = () => app().transients.leadPicksRef.current;
    await waitFor(() => expect(published()).not.toBeNull());
    expect(screen.getByRole('button', { name: "Use engine's leads" })).toBeDisabled();
    const lead = (side: 'p1' | 'p2') => (kind === 'vgc'
      ? app().ctx.meta.bringOnlyLists![side].slice(-2)
      : [app().board.deviation.leadOptions[side].at(-1)!.species]);
    ranked.current = { p1: lead('p1'), p2: lead('p2') };
    act(() => app().transients.setFastPlayOut(true));
    await userEvent.click(screen.getByRole('button', { name: "Use engine's leads" }));
    for (const side of ['p1', 'p2'] as const) {
      await waitFor(() => expect(published()![side].slice(0, ranked.current![side].length)).toEqual(ranked.current![side]));
      expect(published()![side]).toHaveLength(picks);
    }
    expect(app().ctx.branch.history).toHaveLength(0);
  }, 90_000);
});
