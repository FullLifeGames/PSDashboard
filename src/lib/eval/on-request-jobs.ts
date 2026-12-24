import {
  BRING_CUT, bringRanking, type BringMeter, type BringRanking, type BringRankingRequest, type BringReading, type BringShare, type EvalResult,
  type EvalWorkerRequest, type EvalWorkerResponse, type StaticRuleset, type WinPaths, type WinPathsMeter, type WinPathsRequest, type WinStep,
} from '@fulllifegames/eval-engine';
import type { BringProgressMeter } from '../bring-list-host';
import { evalPoolSize } from './pool-size';
import { searchBudgetStamp } from './search-budget-setting';
import { simFastLevers } from './sim-fast-setting';
import { spawnWorker, type WorkerHandle } from './worker-handle';

export interface WinPathsHandlers {
  onStep?(step: WinStep): void;
  onMeter?(meter: WinPathsMeter): void;
  signal?: AbortSignal;
}

export interface BringHandlers {
  leads?: EvalResult | null;
  onMeter?(meter: BringProgressMeter): void;
  onPartial?(ranking: BringRanking): void;
  signal?: AbortSignal;
}

const MEMO_SIZE = 16;
const BRING_WORKERS = 2;

function keep<T>(memo: Map<string, T>, key: string, value: T): void {
  memo.set(key, value);
  if (memo.size > MEMO_SIZE) memo.delete(memo.keys().next().value!);
}

/** The user's on-request jobs, each on a worker of its own outside the pool: a sweep's `cancel` never ends one. */
// A finished answer is kept per question (position, rule set, request) and replays at once; a failed job keeps nothing.
export class OnRequestJobs {
  private nextId = 1;
  private running = new Set<WorkerHandle>();
  private memo = new Map<string, WinPaths>();
  private bringMemo = new Map<string, BringRanking>();
  private bringReadings = new Map<string, Map<string, BringReading>>();

  /** Steps arrive through `onStep`; the promise settles with the whole answer or rejects with "cancelled". */
  async winPaths(serializedBattle: string, request: WinPathsRequest, ruleset: StaticRuleset, handlers: WinPathsHandlers = {}): Promise<WinPaths> {
    const { onStep, onMeter, signal } = handlers;
    if (signal?.aborted) throw new Error('cancelled');
    const key = JSON.stringify([ruleset, serializedBattle, request]);
    const kept = this.memo.get(key);
    if (kept) {
      await Promise.resolve();
      if (signal?.aborted) throw new Error('cancelled');
      for (const step of kept.steps) onStep?.(step);
      return kept;
    }
    const paths = await this.run<WinPaths>(
      { type: 'job', serializedBattle, job: { kind: 'winPaths', request }, ruleset },
      response => (response.type === 'jobResult' && response.result.kind === 'winPaths' ? response.result.paths : null),
      response => {
        if (response.type === 'jobStep' && response.step.kind === 'winPaths') onStep?.(response.step.step);
        else if (response.type === 'jobMeter' && response.meter.kind === 'winPaths') onMeter?.(response.meter.meter);
      },
      signal,
    );
    keep(this.memo, key, paths);
    return paths;
  }

  /** Ranks the sets a player could have brought; a pass splits over up to two workers, an abort ends them all. */
  async bringRanking(request: BringRankingRequest, ruleset: StaticRuleset, handlers: BringHandlers = {}): Promise<BringRanking> {
    const { leads, onMeter, onPartial, signal } = handlers;
    if (signal?.aborted) throw new Error('cancelled');
    const key = JSON.stringify([ruleset, request]);
    const answered = this.bringMemo.get(key);
    if (answered) {
      await Promise.resolve();
      if (signal?.aborted) throw new Error('cancelled');
      return answered;
    }
    const group = new AbortController();
    const stop = () => group.abort();
    signal?.addEventListener('abort', stop);
    try {
      let held = this.bringReadings.get(key);
      if (!held) keep(this.bringReadings, key, held = new Map());
      const kept = held;
      const ranking = await bringRanking(request, (share, onReading) => this.readKept(kept, share, onReading, (missing, onSeen) => this.readShare(request, ruleset, missing, group, onMeter, onSeen)), onPartial, leads);
      keep(this.bringMemo, key, ranking);
      return ranking;
    } catch (error) {
      stop();
      throw error;
    } finally {
      signal?.removeEventListener('abort', stop);
    }
  }

  private async readKept(
    held: Map<string, BringReading>, share: BringShare, onReading: (reading: BringReading) => void,
    read: (missing: BringShare, onSeen: (reading: BringReading) => void) => Promise<BringReading[]>,
  ): Promise<BringReading[]> {
    const slot = (set: number) => `${share.pass}:${set}`;
    const have = share.sets.flatMap(set => held.get(slot(set)) ?? []);
    if (share.pass === 'played') for (const reading of have) onReading(reading);
    const missing = share.sets.filter(set => !held.has(slot(set)));
    if (missing.length === 0) return have;
    const remember = (reading: BringReading) => { held.set(slot(reading.set), reading); };
    const fresh = await read({ pass: share.pass, sets: missing }, reading => { remember(reading); onReading(reading); });
    fresh.forEach(remember);
    return [...have, ...fresh];
  }

  private async readShare(
    request: BringRankingRequest, ruleset: StaticRuleset, share: BringShare, group: AbortController, onMeter: BringHandlers['onMeter'],
    onReading: (reading: BringReading) => void,
  ): Promise<BringReading[]> {
    const count = Math.max(1, Math.min(BRING_WORKERS, evalPoolSize(), share.sets.length));
    const parts = Array.from({ length: count }, (_, worker) => share.sets.filter((_, index) => index % count === worker));
    const meters: (BringMeter | null)[] = parts.map(() => null);
    const beyondBest = Math.max(0, share.sets.length - BRING_CUT.best);
    if (share.pass === 'played') onMeter?.({ pass: 'played', done: 0, total: 0, beyondBest });
    const read = parts.map((sets, worker) => this.run<BringReading[]>(
      { type: 'job', serializedBattle: '', job: { kind: 'bringRanking', request, share: { pass: share.pass, sets } }, ruleset },
      response => (response.type === 'jobResult' && response.result.kind === 'bringRanking' ? response.result.readings : null),
      response => {
        if (response.type === 'jobStep' && response.step.kind === 'bringRanking') onReading(response.step.step);
        if (response.type !== 'jobMeter' || response.meter.kind !== 'bringRanking') return;
        meters[worker] = response.meter.meter;
        if (meters.some(meter => meter === null)) return;
        const held = meters as BringMeter[];
        onMeter?.({
          pass: share.pass, done: held.reduce((sum, meter) => sum + meter.done, 0), total: held.reduce((sum, meter) => sum + meter.total, 0),
          ...(share.pass === 'played' ? { beyondBest } : {}),
        });
      },
      group.signal,
    ));
    return (await Promise.all(read)).flat();
  }

  private run<T>(
    message: Omit<Extract<EvalWorkerRequest, { type: 'job' }>, 'id'>,
    answer: (response: EvalWorkerResponse) => T | null,
    onStream: (response: EvalWorkerResponse) => void,
    signal: AbortSignal | undefined,
  ): Promise<T> {
    const handle = spawnWorker(crashed => { this.running.delete(crashed); });
    this.running.add(handle);
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      let open = true;
      const close = (settle: () => void) => {
        if (!open) return;
        open = false;
        signal?.removeEventListener('abort', onAbort);
        handle.pending.clear();
        handle.worker.terminate();
        this.running.delete(handle);
        settle();
      };
      const onAbort = () => close(() => reject(new Error('cancelled')));
      signal?.addEventListener('abort', onAbort);
      handle.pending.set(id, {
        resolve: response => close(() => {
          const result = answer(response);
          if (result === null) reject(new Error('unexpected worker response'));
          else resolve(result);
        }),
        reject: error => close(() => reject(error)),
        onStream: response => { if (open) onStream(response); },
      });
      handle.worker.postMessage({ ...message, id, simFast: simFastLevers(), searchBudget: searchBudgetStamp() } satisfies EvalWorkerRequest);
    });
  }

  dispose(): void {
    for (const handle of this.running) {
      handle.worker.terminate();
      for (const entry of handle.pending.values()) entry.reject(new Error('cancelled'));
      handle.pending.clear();
    }
    this.running.clear();
  }
}
