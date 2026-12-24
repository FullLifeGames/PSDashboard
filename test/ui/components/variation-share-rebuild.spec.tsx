import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useEffect } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { toId, type ReplayData } from '@fulllifegames/replay-core';
import type { AppController } from '../../../src/hooks/useAppController';
import { evalResult } from '../fixtures/eval-result';
import { stubReplayFetch } from '../fixtures/network';
import { realReplayWorkerClient } from '../fixtures/worker';

const worker = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('../fixtures/worker').realReplayWorkerClient> }));
vi.mock('../../../src/hooks/useReplayWorker', () => ({ useReplayWorker: () => worker.current!.client }));

// Positions rebuild for real on the test thread; the live search answers from a script.
const SCORE = 0.79;
vi.mock('../../../src/lib/eval/worker-client', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../src/lib/eval/worker-client')>();
  class ScriptedEvalWorkerClient {
    async evaluate() { return evalResult('singles', { score: SCORE }); }
    async evalPair() { return SCORE; }
    cancel() {}
    dispose() {}
  }
  return { ...actual, EvalWorkerClient: ScriptedEvalWorkerClient };
});

const { useAppController } = await import('../../../src/hooks/useAppController');
const { WorkspaceEvalColumn } = await import('../../../src/components/WorkspaceEvalColumn');
const { unsavedVariation } = await import('../../../src/components/game-tip');
const { loadKeptVariation } = await import('../../../src/lib/kept-variation-store');

const kAt = (share: number) => 1.85 + 5 * Math.min(0.25, Math.max(0, share - 0.25));
const pct = (score: number, share = 0) => Math.round(100 / (1 + Math.exp(-kAt(share) * score)));

function Column({ latestRef }: { latestRef: { current: AppController | null } }) {
  const app = useAppController();
  useEffect(() => { latestRef.current = app; });
  const replay = app.ctx.replay.replayData;
  return replay ? <WorkspaceEvalColumn app={app} replayData={replay} /> : null;
}

beforeEach(() => {
  worker.current = realReplayWorkerClient();
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const shareOfBoard = (entry: { p1Pokemon: { fainted: boolean; hp: number }[]; p2Pokemon: { fainted: boolean; hp: number }[] }) => {
  const bodies = [...entry.p1Pokemon, ...entry.p2Pokemon];
  return bodies.filter(body => body.fainted || body.hp <= 0).length / bodies.length;
};

describe('the variation of a late position prints one number in the graph and in the panel', () => {
  test.each([
    ['singles', 'smogtours-gen6ou-655336'],
    ['doubles', 'gen9doublesou-2663093831'],
  ] as const)('%s (%s)', async (_kind, id) => {
    const replay = JSON.parse(readFileSync(join('test', 'e2e-feedback', 'fixtures', `${id}.json`), 'utf-8')) as ReplayData;
    stubReplayFetch([replay]);
    const latest = { current: null as AppController | null };
    const app = () => latest.current!;
    render(<Column latestRef={latest} />);
    await act(async () => { await app().ctx.replay.loadReplay(replay.id); });
    await waitFor(() => expect(app().engine.smogonPending).toBe(false));

    const snapshots = app().ctx.replay.snapshots;
    const lateTurn = snapshots.findIndex(snapshot => {
      const bodies = [...snapshot.p1.pokemon, ...snapshot.p2.pokemon];
      return bodies.length > 0 && bodies.filter(body => body.fainted).length / bodies.length >= 0.3;
    }) + 1;
    expect(lateTurn).toBeGreaterThan(1);

    act(() => app().board.timeline.navigateTo({ turn: lateTurn, line: 'main' }));
    act(() => app().board.deviation.requestDeviation(null));
    await waitFor(() => expect(app().board.timeline.liveEvalView).toBe(true), { timeout: 90_000 });
    await waitFor(() => expect(app().ctx.branch.simState).not.toBeNull(), { timeout: 90_000 });

    const sim = app().ctx.branch.simState!;
    const firstLegal = (moves: typeof sim.p1MovesBySlot[0]) => {
      const move = moves.find(candidate => !candidate.disabled && !candidate.requiresTarget) ?? moves.find(candidate => !candidate.disabled)!;
      const targetLoc = move.requiresTarget ? move.targetOptions[0]?.targetLoc : undefined;
      return { kind: 'move' as const, moveId: toId(move.name), moveName: move.name, ...(targetLoc !== undefined ? { targetLoc } : {}) };
    };
    for (const side of ['p1', 'p2'] as const) {
      sim[`${side}MovesBySlot`].forEach((moves, slot) => act(() => app().board.deviation.handleSetChoice(side, firstLegal(moves), slot)));
    }
    await act(async () => { await app().handleExecuteTurn(); });
    await waitFor(() => expect(app().ctx.branch.history.length).toBeGreaterThan(0), { timeout: 60_000 });
    await waitFor(() => expect(app().board.timeline.viewingVariation).toBe(true), { timeout: 30_000 });

    act(() => app().engine.evalView.handleEvaluate());
    await waitFor(() => expect(app().ctx.evaluation.status).toBe('done'), { timeout: 60_000 });

    const tip = app().ctx.branch.history.at(-1)!;
    const share = shareOfBoard(tip);
    expect(share, 'the variation board is late').toBeGreaterThanOrEqual(0.3);
    const expected = pct(SCORE, share);
    expect(expected, 'the scene tells the maps apart').not.toBe(pct(SCORE));

    const tooltip = document.querySelector('rect[data-line="variation"] title')!.textContent;
    expect(tooltip).toContain(`${replay.players[0]} ${expected}% · ${replay.players[1]} ${100 - expected}%`);
    expect(screen.getByRole('img', { name: /^Advantage estimate:/ })).toHaveAttribute(
      'aria-label', `Advantage estimate: ${replay.players[0]} ${expected}%, ${replay.players[1]} ${100 - expected}%`,
    );
  }, 240_000);
});

describe('a kept variation comes back after a reload', () => {
  async function mount(id: string) {
    const replay = JSON.parse(readFileSync(join('test', 'e2e-feedback', 'fixtures', `${id}.json`), 'utf-8')) as ReplayData;
    stubReplayFetch([replay]);
    worker.current = realReplayWorkerClient();
    const latest = { current: null as AppController | null };
    const view = render(<Column latestRef={latest} />);
    const app = () => latest.current!;
    await act(async () => { await app().ctx.replay.loadReplay(replay.id); });
    await waitFor(() => expect(app().engine.smogonPending).toBe(false));
    return { app, replay, unmount: view.unmount };
  }

  async function playTurns(app: () => AppController, from: number, turns: number) {
    act(() => app().board.timeline.navigateTo({ turn: from, line: 'main' }));
    act(() => app().board.deviation.requestDeviation(null));
    await waitFor(() => expect(app().ctx.branch.simState).not.toBeNull(), { timeout: 90_000 });
    await waitFor(() => expect(app().board.deviation.branchPreparing).toBe(false));
    for (let turn = 1; turn <= turns; turn += 1) {
      const sim = app().ctx.branch.simState!;
      for (const side of ['p1', 'p2'] as const) {
        sim[`${side}MovesBySlot`].forEach((moves, slot) => {
          if (moves.length === 0) return;
          const move = moves.find(candidate => candidate.name === 'Protect' && !candidate.disabled)
            ?? moves.find(candidate => !candidate.disabled && !candidate.requiresTarget) ?? moves.find(candidate => !candidate.disabled)!;
          const targetLoc = move.requiresTarget ? move.targetOptions[0]?.targetLoc : undefined;
          act(() => app().board.deviation.handleSetChoice(side, { kind: 'move', moveId: toId(move.name), moveName: move.name, ...(targetLoc !== undefined ? { targetLoc } : {}) }, slot));
        });
      }
      await act(async () => { await app().handleExecuteTurn(); });
      await waitFor(() => expect(app().ctx.branch.history).toHaveLength(turn), { timeout: 60_000 });
      await waitFor(() => expect(app().ctx.branch.executing).toBe(false));
    }
  }

  const boardOf = (app: () => AppController) => {
    const tip = app().ctx.branch.history.at(-1)!;
    return [tip.p1Pokemon, tip.p2Pokemon].map(team => team.map(body => `${body.species} ${body.hp}`));
  };

  async function restore(app: () => AppController, turns: number) {
    expect(app().ctx.branch.history).toHaveLength(0);
    act(() => app().board.keptRestore.restore());
    await waitFor(() => expect(app().ctx.branch.history).toHaveLength(turns), { timeout: 90_000 });
    await waitFor(() => expect(app().board.kept.offer).toBeNull());
    await waitFor(() => expect(app().board.timeline.viewingVariation).toBe(true), { timeout: 30_000 });
  }

  test.each([
    ['singles', 'smogtours-gen6ou-655336'],
    ['doubles', 'gen9doublesou-2663093831'],
  ] as const)('%s: the same board, turn count and not-saved state', async (_kind, id) => {
    const first = await mount(id);
    await playTurns(first.app, 3, 2);
    await waitFor(() => expect(loadKeptVariation(id)?.turns).toBe(2));
    const board = boardOf(first.app);
    expect(unsavedVariation(first.app())).toBe(true);
    first.unmount();

    const second = await mount(id);
    expect(second.app().board.kept.offer).toMatchObject({ startTurn: 3, turns: 2 });
    await restore(second.app, 2);
    expect(boardOf(second.app)).toEqual(board);
    expect(second.app().board.timeline.variationSpan).toMatchObject({ startTurn: 3, length: 2 });
    expect(unsavedVariation(second.app())).toBe(true);
    expect(second.app().board.keptRestore.note).toBeNull();
  }, 240_000);

  test('a set that no longer plays every turn restores what plays, says how much and keeps the record', async () => {
    const id = 'smogtours-gen6ou-655336';
    const first = await mount(id);
    await playTurns(first.app, 3, 2);
    await waitFor(() => expect(loadKeptVariation(id)?.turns).toBe(2));
    first.unmount();
    const record = loadKeptVariation(id)!;
    record.entries[1].p1SlotChoices = [{ kind: 'move', moveId: 'splash', moveName: 'Splash' }];
    localStorage.setItem(`ps-replay-interceptor:variation:${id}`, JSON.stringify(record));

    const second = await mount(id);
    await restore(second.app, 1);
    expect(second.app().board.keptRestore.note).toBe("1 of 2 turns still play with today's sets.");
    expect(loadKeptVariation(id)?.turns).toBe(2);
  }, 240_000);

  test('sets that lived in the session only ride along and are applied before the turns replay', async () => {
    const id = 'smogtours-gen6ou-655336';
    const first = await mount(id);
    const info = first.app().ctx.knowledge.effectiveP1Info!;
    const lead = first.app().ctx.replay.snapshots[2].p1.pokemon.find(body => body.isActive)!.speciesForme;
    act(() => first.app().ctx.knowledge.setEditedP1Info({
      pokemon: info.pokemon.map(mon => (mon.species === lead ? { ...mon, moves: [{ name: 'Splash', source: 'manual' }, ...mon.moves.slice(0, 3)] } : mon)),
    }));
    act(() => first.app().board.timeline.navigateTo({ turn: 3, line: 'main' }));
    act(() => first.app().board.deviation.requestDeviation(null));
    await waitFor(() => expect(first.app().ctx.branch.simState).not.toBeNull(), { timeout: 90_000 });
    await waitFor(() => expect(first.app().board.deviation.branchPreparing).toBe(false));
    act(() => first.app().board.deviation.handleSetChoice('p1', { kind: 'move', moveId: 'splash', moveName: 'Splash' }, 0));
    const foe = first.app().ctx.branch.simState!.p2MovesBySlot[0].find(move => !move.disabled)!;
    act(() => first.app().board.deviation.handleSetChoice('p2', { kind: 'move', moveId: toId(foe.name), moveName: foe.name }, 0));
    await act(async () => { await first.app().handleExecuteTurn(); });
    await waitFor(() => expect(loadKeptVariation(id)?.sets?.p1).toBeTruthy(), { timeout: 60_000 });
    first.unmount();

    const second = await mount(id);
    await restore(second.app, 1);
    expect(second.app().ctx.branch.history[0].p1Choice).toContain('move');
    expect(second.app().board.keptRestore.note).toBeNull();
  }, 240_000);
});
