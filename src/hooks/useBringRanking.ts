import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BringRankingRequest, BringWorld, EvalResult, StaticRuleset } from '@fulllifegames/eval-engine';
import { getBranchSimulatorFormat, type ReplayData } from '@fulllifegames/replay-core';
import type { AppController } from './useAppController';
import type { BringListHost, BringListRun, BringSide } from '../lib/bring-list-host';
import { EvalWorkerClient } from '../lib/eval/worker-client';
import { buildReplayTeams } from '../lib/eval-acquire';
import { bringStoreKey, loadStoredBringRanking, saveStoredBringRanking } from '../lib/eval-cache-store';
import { turnCacheKey } from './useEvalView';

interface Prepared { scope: string; requests: Record<BringSide, BringRankingRequest | null> }
interface Held { scope: string; runs: Record<BringSide, BringListRun | null> }

const SIDES: BringSide[] = ['p1', 'p2'];
const NO_RUNS: Record<BringSide, BringListRun | null> = { p1: null, p2: null };

function worldsOf(meta: AppController['ctx']['meta']): readonly BringWorld[] | null {
  if (meta.bringWorlds) return meta.bringWorlds;
  const lists = meta.bringOnlyLists;
  return lists ? [{ p1: lists.p1, p2: lists.p2, guessed: 'guessed' in lists ? lists.guessed : { p1: 0, p2: 0 }, weight: 1 }] : null;
}

function usePreparedRequests(app: AppController, replayData: ReplayData, enabled: boolean) {
  const { meta, teamSources } = app.ctx;
  const { setsFingerprint } = app.ctx.knowledge;
  const { effectiveTera, effectiveSleepClause, effectiveRuleset } = app.engine.evalView;
  const count = meta.bringCount;
  const worlds = useMemo(() => worldsOf(meta), [meta]);
  const format = useMemo(() => getBranchSimulatorFormat(replayData), [replayData]);
  const scope = useMemo(
    () => JSON.stringify([replayData.id, setsFingerprint, count, format, effectiveTera, effectiveSleepClause, effectiveRuleset, worlds]),
    [replayData.id, setsFingerprint, count, format, effectiveTera, effectiveSleepClause, effectiveRuleset, worlds],
  );
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const latest = useRef({ replayData, teamSources, count, format, worlds, effectiveTera, effectiveSleepClause });
  useEffect(() => {
    latest.current = { replayData, teamSources, count, format, worlds, effectiveTera, effectiveSleepClause };
  });

  useEffect(() => {
    const input = latest.current;
    if (!enabled || input.count === null || !input.worlds) return;
    const { count: bring, worlds: lists } = input;
    let live = true;
    void Promise.all([buildReplayTeams(input.replayData, input.teamSources), import('../lib/lazy/branch-engine')]).then(([{ p1Team, p2Team }, { bringRequestOf }]) => {
      if (!live) return;
      const game = { count: bring, format: input.format, teams: { p1: p1Team, p2: p2Team }, tera: input.effectiveTera, sleepClause: input.effectiveSleepClause };
      setPrepared({ scope, requests: { p1: bringRequestOf({ ...game, side: 'p1' }, lists), p2: bringRequestOf({ ...game, side: 'p2' }, lists) } });
    }, () => { if (live) setPrepared(null); });
    return () => { live = false; };
  }, [enabled, scope]);

  return { scope, requests: enabled && prepared?.scope === scope ? prepared.requests : null };
}

interface Answering {
  request: BringRankingRequest;
  key: string;
  ruleset: StaticRuleset;
  leads: EvalResult | null;
  controller: AbortController;
  client(): EvalWorkerClient;
  update(change: (run: BringListRun) => BringListRun): void;
}

async function answer({ request, key, ruleset, leads, controller, client, update }: Answering): Promise<void> {
  let shown = -1;
  try {
    const kept = await loadStoredBringRanking(key);
    if (controller.signal.aborted) return;
    if (kept) {
      update(run => ({ ...run, status: 'done', ranking: kept.ranking }));
      return;
    }
    const ranking = await client().bringRanking(request, ruleset, {
      signal: controller.signal,
      leads,
      onPartial: partial => update(run => ({ ...run, ranking: partial })),
      onMeter: meter => {
        const mark = (meter.pass === 'first' ? 0 : 1000) + Math.round((100 * meter.done) / Math.max(1, meter.total));
        if (mark === shown) return;
        shown = mark;
        update(run => ({ ...run, meter }));
      },
    });
    if (controller.signal.aborted) return;
    update(run => ({ ...run, status: 'done', ranking }));
    void saveStoredBringRanking({ key, kind: 'bringRanking', ranking, savedAt: Date.now() });
  } catch {
    if (!controller.signal.aborted) update(run => ({ ...run, status: 'failed' }));
  }
}

/** The Turn 0 bring ranking: one job per player on workers of its own, kept in the evaluation store. */
export function useBringRanking(app: AppController, replayData: ReplayData, enabled: boolean, leads: EvalResult | null = null): BringListHost {
  const { snapshots } = app.ctx.replay;
  const { setsFingerprint } = app.ctx.knowledge;
  const { effectiveRuleset } = app.engine.evalView;
  const unavailable = app.engine.smogonPending ? 'Waiting for Smogon data: the sets are still loading.' : null;
  const { scope, requests } = usePreparedRequests(app, replayData, enabled);
  const [held, setHeld] = useState<Held | null>(null);
  const clientRef = useRef<EvalWorkerClient | null>(null);
  const aborts = useRef<Record<BringSide, AbortController | null>>({ p1: null, p2: null });
  const calls = useRef<Record<BringSide, number>>({ p1: 0, p2: 0 });

  useEffect(() => () => {
    for (const side of SIDES) {
      aborts.current[side]?.abort();
      aborts.current[side] = null;
    }
  }, [scope]);
  useEffect(() => () => {
    clientRef.current?.dispose();
    clientRef.current = null;
  }, []);

  const runs = held?.scope === scope ? held.runs : NO_RUNS;
  const put = useCallback((side: BringSide, next: (run: BringListRun | null) => BringListRun | null, call?: number) => {
    if (call !== undefined && calls.current[side] !== call) return;
    setHeld(current => {
      const base = current?.scope === scope ? current.runs : NO_RUNS;
      return { scope, runs: { ...base, [side]: next(base[side]) } };
    });
  }, [scope]);

  const start = useCallback((side: BringSide) => {
    const request = requests?.[side];
    if (!request || unavailable || runs[side]?.status === 'running') return;
    aborts.current[side]?.abort();
    const controller = new AbortController();
    aborts.current[side] = controller;
    const call = ++calls.current[side];
    put(side, () => ({ status: 'running', request, meter: null, ranking: null }));
    const key = bringStoreKey(turnCacheKey(replayData.id, 0, snapshots.length, setsFingerprint), effectiveRuleset, request);
    void answer({
      request, key, ruleset: effectiveRuleset, leads, controller, client: () => (clientRef.current ??= new EvalWorkerClient()),
      update: change => put(side, run => (run ? change(run) : run), call),
    });
  }, [requests, unavailable, runs, put, replayData.id, snapshots.length, setsFingerprint, effectiveRuleset, leads]);

  const stop = useCallback((side: BringSide) => {
    aborts.current[side]?.abort();
    aborts.current[side] = null;
    calls.current[side] += 1;
    put(side, () => null);
  }, [put]);

  const count = app.ctx.meta.bringCount;
  return useMemo(() => ({ count, offered: { p1: requests?.p1 != null, p2: requests?.p2 != null }, unavailable, runs, start, stop }), [count, requests, unavailable, runs, start, stop]);
}
