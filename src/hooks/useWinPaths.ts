import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StaticRuleset, WinPathsRequest } from '@fulllifegames/eval-engine';
import type { ReplayData } from '@fulllifegames/replay-core';
import type { AppController } from './useAppController';
import { EvalWorkerClient } from '../lib/eval/worker-client';
import { endgameTurns, loserOf, offeredTurns } from '../lib/endgame-scope';
import { winPathsRequest } from '../lib/win-paths-request';
import { noChoiceInLog } from '../lib/win-paths-view';
import { loadStoredWinPaths, saveStoredWinPaths, winPathsStoreKey } from '../lib/eval-cache-store';
import { turnCacheKey } from './useEvalView';
import type { WinPathsFrom, WinPathsHost, WinPathsQuestion, WinPathsReading, WinPathsRun, WinPathsSide } from '../lib/win-paths-host';

interface Held { replayId: string; call: number; run: WinPathsRun }

function useTurnScope(app: AppController, replayData: ReplayData): Pick<WinPathsHost, 'endgame' | 'offered'> {
  const { snapshots } = app.ctx.replay;
  const { analyzableTurns } = app.board.timeline;
  const { results } = app.ctx.evaluation.graph;
  const loser = useMemo(() => loserOf(replayData.log, replayData.players), [replayData.log, replayData.players]);
  return useMemo(() => {
    if (!loser) return { endgame: null, offered: null };
    const turns = endgameTurns(snapshots, analyzableTurns);
    const offered = offeredTurns(turns, results, loser);
    return { endgame: turns.length > 0 ? { loser, turns } : null, offered: offered.length > 0 ? { loser, turns: offered } : null };
  }, [loser, snapshots, analyzableTurns, results]);
}

interface Reading extends WinPathsReading { set(percent: number): void }

function createReading(): Reading {
  let value = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    set: next => {
      if (next === value) return;
      value = next;
      listeners.forEach(listener => listener());
    },
  };
}

interface Answering {
  reading: Reading;
  controller: AbortController;
  update(change: (run: WinPathsRun) => WinPathsRun): void;
  client(): EvalWorkerClient;
  position(onProgress: () => void): Promise<string>;
}

function withoutRunning(run: WinPathsRun): WinPathsRun {
  const rest = { ...run };
  delete rest.running;
  return rest;
}

async function answer(key: string, request: WinPathsRequest, ruleset: StaticRuleset, { reading, controller, update, client, position }: Answering): Promise<void> {
  try {
    const kept = await loadStoredWinPaths(key);
    if (controller.signal.aborted) return;
    if (kept) {
      update(run => ({ ...run, steps: kept.paths.steps, status: 'done' }));
      return;
    }
    const serialized = await position(() => {});
    if (controller.signal.aborted) return;
    update(run => ({ ...run, status: 'searching' }));
    let shown: WinPathsRun['running'];
    const paths = await client().winPaths(serialized, request, ruleset, {
      signal: controller.signal,
      onStep: step => {
        if (!controller.signal.aborted) reading.set(0);
        shown = undefined;
        update(run => ({ ...withoutRunning(run), steps: [...run.steps, step] }));
      },
      onMeter: meter => {
        if (!controller.signal.aborted) reading.set(meter.percent);
        if (shown === meter.step) return;
        shown = meter.step;
        update(run => ({ ...run, running: meter.step }));
      },
    });
    update(run => ({ ...withoutRunning(run), status: 'done' }));
    void saveStoredWinPaths({ key, kind: 'winPaths', paths, savedAt: Date.now() });
  } catch {
    update(run => ({ ...withoutRunning(run), status: 'failed' }));
  }
}

function usePlayedChoices(app: AppController) {
  const { gameAnalyses, turnAnalysis } = app.analysis;
  const doubles = app.ctx.meta.evalIsDoubles;
  return useMemo(() => {
    const analysisAt = (turn: number) => gameAnalyses?.[turn - 1] ?? (turnAnalysis?.turn === turn ? turnAnalysis : null);
    const played: Pick<WinPathsHost, 'playedLabel' | 'playedNeverActed' | 'playedNoChoice' | 'playedHeld'> = {
      playedLabel: (turn, side) => analysisAt(turn)?.[side].played?.label ?? null,
      playedNeverActed: (turn, side) => analysisAt(turn)?.[side].neverActed === true,
      playedNoChoice: (turn, side) => analysisAt(turn)?.[side].noChoiceSlots ?? [],
      playedHeld: (turn, side) => analysisAt(turn)?.[side].heldSlots ?? [],
    };
    const standsInAt = (turn: number, side: WinPathsSide): boolean => noChoiceInLog({
      doubles, playedLabel: played.playedLabel(turn, side), playedNeverActed: played.playedNeverActed?.(turn, side),
      playedNoChoice: played.playedNoChoice?.(turn, side), playedHeld: played.playedHeld?.(turn, side),
    });
    return { analysisAt, standsInAt, played };
  }, [gameAnalyses, turnAnalysis, doubles]);
}

/** The win-path job of the Game review and the turn card: one search at a time, on its own worker. */
export function useWinPaths(app: AppController, replayData: ReplayData): WinPathsHost {
  const { endgame, offered } = useTurnScope(app, replayData);
  const { graph } = app.ctx.evaluation;
  const { snapshots } = app.ctx.replay;
  const { setsFingerprint } = app.ctx.knowledge;
  const { analysisAt, standsInAt, played } = usePlayedChoices(app);
  const { makeReplayAcquire } = app.engine.acquire;
  const { effectiveTera, effectiveSleepClause, effectiveRuleset } = app.engine.evalView;
  const unavailable = app.engine.smogonPending ? 'Waiting for Smogon data: the position would be built without the guessed sets.' : null;

  const clientRef = useRef<EvalWorkerClient | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const calls = useRef(0);
  const [held, setHeld] = useState<Held | null>(null);
  const [reading] = useState(createReading);
  const replayId = replayData.id;

  useEffect(() => () => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, [replayId]);
  useEffect(() => () => {
    clientRef.current?.dispose();
    clientRef.current = null;
  }, []);

  const hide = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    calls.current += 1;
    setHeld(null);
  }, []);

  const proofAt = useCallback((turn: number) => {
    const forced = graph.results[turn - 1]?.forcedWin;
    return forced ? { side: forced.side, turns: forced.turns, mass: forced.mass } : null;
  }, [graph.results]);

  const show = useCallback((turn: number, from: WinPathsFrom, question: WinPathsQuestion = 'lost') => {
    const side = question === 'proof' ? proofAt(turn)?.side : offered?.loser;
    if (!side) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const call = ++calls.current;
    reading.set(0);
    const update = (change: (run: WinPathsRun) => WinPathsRun) => {
      if (controller.signal.aborted) return;
      setHeld(current => {
        if (!current || current.call !== call) return current;
        const next = change(current.run);
        return next === current.run ? current : { ...current, run: next };
      });
    };
    setHeld({ replayId, call, run: { turn, side, steps: [], status: 'positioning', from, question } });
    const request = winPathsRequest({
      side, turn, result: graph.results[turn - 1], analysis: analysisAt(turn),
      tera: effectiveTera, sleepClause: effectiveSleepClause, ruleset: effectiveRuleset, proof: question === 'proof', playedStandsIn: standsInAt(turn, side),
    });
    const key = winPathsStoreKey(turnCacheKey(replayId, turn, snapshots.length, setsFingerprint), effectiveRuleset, request);
    void answer(key, request, effectiveRuleset, { reading, controller, update, client: () => (clientRef.current ??= new EvalWorkerClient()), position: makeReplayAcquire(turn) });
  }, [reading, offered, proofAt, replayId, snapshots.length, setsFingerprint, graph.results, analysisAt, standsInAt, effectiveTera, effectiveSleepClause, effectiveRuleset, makeReplayAcquire]);

  const run = held && held.replayId === replayId ? held.run : null;
  return useMemo(() => ({ endgame, offered, run, reading, unavailable, proofAt, ...played, show, hide }), [endgame, offered, run, reading, unavailable, proofAt, played, show, hide]);
}
