import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import { toId } from '@fulllifegames/replay-core';
import type { EvalResult } from '@fulllifegames/eval-engine';
import { evalResult, rankedChoice } from '../fixtures/eval-result';
import { VariationPanel } from '../../../src/components/VariationPanel';
import { replayData, singlesReplay } from '../fixtures/replay';
import { stubReplayFetch } from '../fixtures/network';
import { realReplayWorkerClient } from '../fixtures/worker';
import { SIX, startedRecord } from '../fixtures/new-game';
import { KEPT_VARIATION_VERSION, dropKeptVariation, keepVariation, loadKeptVariation, type KeptVariation } from '../../../src/lib/kept-variation-store';
import type { AppController } from '../../../src/hooks/useAppController';

const worker = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('../fixtures/worker').realReplayWorkerClient> }));
vi.mock('../../../src/hooks/useReplayWorker', () => ({ useReplayWorker: () => worker.current!.client }));

const live = vi.hoisted(() => ({ app: null as null | (() => AppController), evaluations: [] as string[], answers: Infinity, held: [] as (() => void)[], firstMoves: false }));
vi.mock('../../../src/lib/eval/worker-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/lib/eval/worker-client')>();
  class ScriptedEvalWorkerClient {
    async evaluate(): Promise<EvalResult> {
      const sim = live.app?.().ctx.branch.simState ?? null;
      const forced = !!sim && sim.p1ForceSwitches.some(Boolean);
      live.evaluations.push(forced ? 'forced' : 'normal');
      if (live.firstMoves && sim) {
        const [p1, p2] = [sim.p1MovesBySlot, sim.p2MovesBySlot].map(slots => {
          const moves = slots.map(slot => slot.find(move => !move.disabled)!);
          return [rankedChoice(moves.map(move => `move ${toId(move.name)}`).join(', '), moves.map(move => move.name).join(', '), 0)];
        });
        const answer = evalResult('singles', { perSide: { p1, p2 } });
        if (live.answers-- > 0) return answer;
        return new Promise<EvalResult>(resolve => { live.held.push(() => resolve(answer)); });
      }
      if (sim?.p1MovesBySlot.every(moves => moves.length === 1 && moves[0].name === 'Swords Dance')) {
        const all = [rankedChoice(sim.p1MovesBySlot.map(() => 'move swordsdance').join(', '), 'Swords Dance', 0.3)];
        const answer = evalResult('singles', { perSide: { p1: all, p2: all } });
        if (live.answers-- > 0) return answer;
        return new Promise<EvalResult>(resolve => { live.held.push(() => resolve(answer)); });
      }
      if (forced) {
        const target = sim!.p1SwitchesBySlot[0].find(option => !option.fainted)!;
        return evalResult('singles', {
          perSide: { p1: [rankedChoice(`switch ${toId(target.species)}`, `→ ${target.species}`, 0.1)], p2: [rankedChoice('wait', 'wait', 0)] },
        });
      }
      const mover = sim?.p1MovesBySlot[0].find(move => move.name === 'U-turn');
      const reply = sim?.p2MovesBySlot[0][0];
      return evalResult('singles', {
        perSide: {
          p1: mover ? [rankedChoice('move uturn', 'U-turn → Heatran', 0.3)] : [rankedChoice('move swordsdance', 'Swords Dance', 0.3)],
          p2: reply ? [rankedChoice(`move ${toId(reply.name)}`, reply.name, -0.3)] : [rankedChoice('move ironhead', 'Iron Head', -0.3)],
        },
      });
    }
    async evalPair() { return 0.2; }
    cancel() {}
    dispose() {}
  }
  return { ...actual, EvalWorkerClient: ScriptedEvalWorkerClient };
});

const { useAppController } = await import('../../../src/hooks/useAppController');
const { ReplayWorkspace } = await import('../../../src/components/ReplayWorkspace');

function Workspace({ latestRef }: { latestRef: { current: AppController | null } }) {
  const app = useAppController();
  useEffect(() => { latestRef.current = app; });
  const replay = app.ctx.replay.replayData;
  return replay ? <ReplayWorkspace app={app} replayData={replay} /> : null;
}

beforeEach(() => {
  worker.current = realReplayWorkerClient();
  stubReplayFetch([singlesReplay()]);
  window.history.replaceState(null, '', '/');
  live.evaluations = [];
  live.answers = Infinity;
  live.firstMoves = false;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function variationWithPivot() {
  const replay = singlesReplay();
  const { result } = renderHook(() => useAppController());
  live.app = () => result.current;
  await act(async () => { await result.current.ctx.replay.loadReplay(replay.id); });
  await waitFor(() => expect(result.current.engine.smogonPending).toBe(false));
  act(() => result.current.board.timeline.navigateTo({ turn: 2, line: 'main' }));
  const lead = result.current.ctx.knowledge.effectiveP1Info!.pokemon[0];
  act(() => result.current.handleHypotheticalMove('p1', 0, { species: lead.species, move: 'U-turn', replace: null }));
  await waitFor(() => expect(result.current.ctx.branch.branching).toBe(true), { timeout: 60_000 });
  await waitFor(() => expect(result.current.ctx.refreshQueue.pendingBranchRefresh).toBeNull());
  await waitFor(() => expect(result.current.ctx.branch.simState?.p1MovesBySlot[0].map(move => move.name)).toContain('U-turn'), { timeout: 20_000 });

  const playQuietTurn = async () => {
    await waitFor(() => expect(result.current.ctx.branch.simState?.p2MovesBySlot[0]?.some(move => !move.disabled)).toBe(true), { timeout: 60_000 });
    const sim = result.current.ctx.branch.simState!;
    const quiet = sim.p1MovesBySlot[0].find(move => move.name === 'Swords Dance')!;
    act(() => result.current.ctx.branch.setChoice('p1', { kind: 'move', moveId: toId(quiet.name), moveName: quiet.name }, 0));
    // Sucker Punch fails against a status move: the quiet turns hurt nobody.
    const reply = sim.p2MovesBySlot[0].find(move => move.name === 'Sucker Punch')!;
    act(() => result.current.ctx.branch.setChoice('p2', { kind: 'move', moveId: toId(reply.name), moveName: reply.name }, 0));
    const before = result.current.ctx.branch.history.length;
    await act(async () => { await result.current.handleExecuteTurn(); });
    await waitFor(() => expect(result.current.ctx.branch.history.length).toBe(before + 1), { timeout: 60_000 });
  };
  await playQuietTurn();
  await playQuietTurn();
  await waitFor(() => expect(result.current.board.timeline.liveTip).toBe(true));
  return { app: () => result.current };
}

describe('a play-out with the frame parked behind the tip', () => {
  test('the run keeps playing turns on the live sim', async () => {
    const { app } = await variationWithPivot();
    const before = app().ctx.branch.history.length;
    const tip = app().board.timeline.viewTurn;
    act(() => app().engine.playOutControls.startPlayOut());
    // The frame reports an earlier turn after the timeline's 20 s play-in guard: the pointer follows the report.
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 25_000);
    act(() => app().board.timeline.handleReplayTurn(tip - 1));
    clock.mockRestore();
    expect(app().board.timeline.viewTurn).toBe(tip - 1);
    expect(app().board.timeline.liveTip).toBe(false);
    await waitFor(() => expect(app().ctx.branch.history.length).toBeGreaterThanOrEqual(before + 2), { timeout: 120_000 });
    act(() => app().engine.playOutControls.stopPlayOut());
  }, 240_000);
});

const dancers = (slots: number) => Array.from({ length: slots }, () => ({ ...SIX[4], moves: ['Swords Dance'] }));

async function newGame(format: string, slots: number) {
  const record = await startedRecord(format, dancers(slots));
  const { result } = renderHook(() => useAppController());
  live.app = () => result.current;
  await act(async () => { await result.current.ctx.newGame.startGame(record); });
  const leads = Array.from({ length: slots }, () => 'Snorlax');
  act(() => result.current.board.deviation.startLeadVariation({ p1: leads, p2: leads }));
  await waitFor(() => expect(result.current.board.timeline.liveTip).toBe(true), { timeout: 60_000 });
  return { app: () => result.current };
}

type App = Awaited<ReturnType<typeof newGame>>['app'];

async function playOutTwoTurns(app: App, played: () => number, view: number, keptIn: 'game' | 'variation') {
  const before = played();
  live.answers = 2;
  act(() => app().engine.playOutControls.startPlayOut());
  await waitFor(() => expect(played()).toBeGreaterThanOrEqual(before + 2), { timeout: 120_000 });
  expect(app().board.timeline.viewTurn).toBe(view);
  act(() => app().engine.playOutControls.stopPlayOut());
  await waitFor(() => expect(app().transients.playOut).toBeNull(), { timeout: 60_000 });
  expect(app().transients.playOutNotice?.text).toMatch(new RegExp(`^Play-out stopped: \\d+ turns played \\(they stay in the ${keptIn}\\)\\.$`));
  await waitFor(() => expect(app().ctx.branch.executing).toBe(false));
  live.answers = Infinity;
  await act(async () => { for (const release of live.held.splice(0)) release(); });
  expect(app().board.timeline.viewTurn).toBe(view);
}

describe.each([['singles', 'gen9customgame', 1], ['doubles', 'gen9doublescustomgame', 2]] as const)(
  'Let it play out leaves the view where it is, %s', (_, format, slots) => {
    const turns = (app: App) => () => app().ctx.newGame.record!.turns;

    test('from the tip of a new game: the game grows, the view stays', async () => {
      const { app } = await newGame(format, slots);
      await playOutTwoTurns(app, turns(app), 1, 'game');
    }, 240_000);

    test('from an earlier turn of a game: the variation grows, the view stays', async () => {
      const { app } = await newGame(format, slots);
      await playOutTwoTurns(app, turns(app), 1, 'game');
      act(() => app().board.timeline.navigateTo({ turn: 2, line: 'main' }));
      await playOutTwoTurns(app, () => app().ctx.branch.history.length, 2, 'variation');
      expect(app().board.timeline.viewLine).toBe('variation');
    }, 240_000);
  });

test.each(['singles', 'doubles'] as const)('a play-out from turn 0 of a loaded %s replay plays past the leads while the view stays there', async kind => {
  const replay = replayData(kind);
  stubReplayFetch([replay]);
  live.firstMoves = true;
  const { result } = renderHook(() => useAppController());
  live.app = () => result.current;
  await act(async () => { await result.current.ctx.replay.loadReplay(replay.id); });
  await waitFor(() => expect(result.current.engine.smogonPending).toBe(false));
  act(() => result.current.board.timeline.handleGraphSelect(0));
  act(() => result.current.transients.setLeadPicks(result.current.board.deviation.defaultLeadSelection()));
  live.answers = 2;
  act(() => result.current.engine.playOutControls.startPlayOut());
  await waitFor(() => expect(result.current.transients.playOut?.turns).toBe(2), { timeout: 120_000 });
  expect(result.current.board.timeline.viewT0).toBe(true);
  expect(result.current.board.timeline.viewLine).toBe('main');
  act(() => result.current.engine.playOutControls.stopPlayOut());
  await waitFor(() => expect(result.current.transients.playOut).toBeNull(), { timeout: 60_000 });
  const { variationStartTurn, history } = result.current.ctx.branch;
  render(<VariationPanel branchStartTurn={variationStartTurn!} history={history} span={result.current.board.timeline.variationSpan} viewTurn={1} maxTurn={9} viewingVariation={false} playOut={null} slots={{ actions: null, status: () => null, saved: null }} snapshots={[]} onDiscard={() => {}} />);
  expect(screen.getByText(/^Variation from turn 0/)).toHaveTextContent('Variation from turn 0 · 2 turns');
  expect(screen.getByRole('button', { name: /Variation moves/ })).toHaveTextContent('Variation moves · 2 turns');
  expect(result.current.transients.playOutNotice?.text).toContain('2 turns played');
  live.answers = Infinity;
  await act(async () => { for (const release of live.held.splice(0)) release(); });
  expect(result.current.board.timeline.viewT0).toBe(true);
}, 240_000);

describe.each(['singles', 'doubles'] as const)('a play-out of a loaded %s replay stopped before its first turn', kind => {
  async function loaded() {
    const replay = replayData(kind);
    stubReplayFetch([replay]);
    live.firstMoves = true;
    live.answers = 0;
    const { result } = renderHook(() => useAppController());
    live.app = () => result.current;
    await act(async () => { await result.current.ctx.replay.loadReplay(replay.id); });
    await waitFor(() => expect(result.current.engine.smogonPending).toBe(false));
    return { app: () => result.current, id: replay.id };
  }

  async function stopAndSettle(app: App) {
    act(() => app().engine.playOutControls.stopPlayOut());
    await waitFor(() => expect(app().transients.playOut).toBeNull(), { timeout: 60_000 });
    await act(async () => { for (const release of live.held.splice(0)) release(); });
    await waitFor(() => expect(app().board.deviation.branchPreparing).toBe(false), { timeout: 60_000 });
    expect(app().transients.playOutNotice?.text).toBe('Play-out stopped before its first turn.');
    expect(app().ctx.branch.branching).toBe(false);
    expect(app().ctx.branch.history).toHaveLength(0);
  }

  test.each([['turn 0', 0], ['a turn of the main line', kind === 'doubles' ? 1 : 2]] as const)('from %s: no variation stays, open or kept', async (_from, turn) => {
    const { app, id } = await loaded();
    const start = () => act(() => app().engine.playOutControls.startPlayOut());
    if (turn === 0) {
      act(() => app().board.timeline.handleGraphSelect(0));
      act(() => app().transients.setLeadPicks(app().board.deviation.defaultLeadSelection()));
    } else {
      act(() => app().board.timeline.navigateTo({ turn, line: 'main' }));
    }
    start();
    await waitFor(() => expect(app().ctx.branch.branching).toBe(true), { timeout: 60_000 });
    await waitFor(() => expect(live.held.length).toBeGreaterThan(0), { timeout: 60_000 });
    await stopAndSettle(app);
    expect(app().board.timeline.viewT0).toBe(turn === 0);
    if (turn > 0) expect(app().board.timeline).toMatchObject({ viewTurn: turn, viewLine: 'main' });
    expect(loadKeptVariation(id)).toBeNull();
  }, 240_000);

  test('the kept variation that the start replaced is offered again', async () => {
    const record: KeptVariation = { version: KEPT_VARIATION_VERSION, startTurn: 1, entries: [{ turnNumber: 1 }], turns: 1, updatedAt: 1, logLength: 1, tipHp: '' };
    keepVariation(replayData(kind).id, record);
    const { app, id } = await loaded();
    act(() => app().engine.playOutControls.startPlayOut());
    act(() => app().transients.pendingConfirm!.proceed());
    await waitFor(() => expect(live.held.length).toBeGreaterThan(0), { timeout: 60_000 });
    expect(app().board.kept.offer).toBeNull();
    await stopAndSettle(app);
    expect(app().board.kept.offer).toMatchObject({ startTurn: 1, turns: 1 });
    dropKeptVariation(id);
  }, 240_000);

  test('a stop while the position still loads leaves none either', async () => {
    const { app } = await loaded();
    act(() => app().board.timeline.navigateTo({ turn: 2, line: 'main' }));
    act(() => app().engine.playOutControls.startPlayOut());
    expect(app().board.deviation.branchPreparing).toBe(true);
    await stopAndSettle(app);
  }, 240_000);
});

describe.each(['singles', 'doubles'] as const)('Cancel ends a play-out of a loaded %s replay before its first turn, as Stop does', kind => {
  test.each([
    ['the top bar while the position loads, from the main line', '.ps-topbar', false],
    ['the top bar while the position loads, from turn 0', '.ps-topbar', true],
    ['the Evaluation panel while the first position is searched, from the main line', '.ps-eval-panel', false],
  ] as const)('%s', async (_name, place, fromLeads) => {
    let count = 0;
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => `blob:test/${++count}`), revokeObjectURL: vi.fn() }));
    const replay = replayData(kind);
    stubReplayFetch([replay]);
    live.firstMoves = true;
    live.answers = 0;
    const latest = { current: null as AppController | null };
    const app = () => latest.current!;
    live.app = app;
    render(<Workspace latestRef={latest} />);
    await act(async () => { await app().ctx.replay.loadReplay(replay.id); });
    await waitFor(() => expect(app().engine.smogonPending).toBe(false));
    act(() => (fromLeads ? app().board.timeline.handleGraphSelect(0) : app().board.timeline.navigateTo({ turn: 1, line: 'main' })));
    const cancel = () => within(document.querySelector<HTMLElement>(place)!).findByRole('button', { name: 'Cancel' }, { timeout: 60_000 });
    fireEvent.click(await screen.findByRole('button', { name: /Let it play out/ }));
    if (place === '.ps-eval-panel') await waitFor(() => expect(live.held.length).toBeGreaterThan(0), { timeout: 60_000 });
    fireEvent.click(await cancel());

    await waitFor(() => expect(app().board.deviation.branchPreparing).toBe(false), { timeout: 60_000 });
    live.answers = 2;
    await act(async () => { for (const release of live.held.splice(0)) release(); });
    await waitFor(() => expect(app().transients.playOut).toBeNull());
    expect(app().transients.playOutNotice?.text).toBe('Play-out stopped before its first turn.');
    expect(app().ctx.branch.branching).toBe(false);
    expect(app().ctx.branch.history).toHaveLength(0);
    expect(app().board.timeline.viewT0).toBe(fromLeads);
  }, 240_000);
});
