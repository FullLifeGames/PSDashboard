import { readBringSets } from './bring-readings.ts';
import type { BringMeter, BringRankingRequest, BringReading, BringShare } from './bring-ranking.ts';
import { winPaths } from './endgame/win-paths/index.ts';
import type { WinPaths, WinPathsMeter, WinPathsRequest, WinStep } from './endgame/win-paths/types.ts';
import type { StaticRuleset } from './score/weights.ts';

// Worker messages are internal, so a new job kind keeps ENGINE_PROTOCOL; no job writes into an EvalResult.
/** A job the app starts on request: it runs on its own worker, streams steps, and is stopped by ending the worker. */
export type OnRequestJob =
  | { kind: 'winPaths'; request: WinPathsRequest }
  | { kind: 'bringRanking'; request: BringRankingRequest; share: BringShare };
/** One streamed step of a job. */
export type OnRequestStep = { kind: 'winPaths'; step: WinStep } | { kind: 'bringRanking'; step: BringReading };
export type OnRequestMeter = { kind: 'winPaths'; meter: WinPathsMeter } | { kind: 'bringRanking'; meter: BringMeter };
/** The whole result a job ends with. */
export type OnRequestResult = { kind: 'winPaths'; paths: WinPaths } | { kind: 'bringRanking'; readings: BringReading[] };

export type OnRequestOf<Union extends { kind: OnRequestJob['kind'] }, Kind extends OnRequestJob['kind']> = Extract<Union, { kind: Kind }>;

/** Runs a job under the rule set the message names; a bring ranking builds its own positions and reads no `serialized`. */
export function runOnRequestJob(
  serialized: string, ruleset: StaticRuleset, job: OnRequestOf<OnRequestJob, 'winPaths'>,
  onStep: (step: OnRequestOf<OnRequestStep, 'winPaths'>) => void, onMeter?: (meter: OnRequestOf<OnRequestMeter, 'winPaths'>) => void,
): OnRequestOf<OnRequestResult, 'winPaths'>;
export function runOnRequestJob(
  serialized: string, ruleset: StaticRuleset, job: OnRequestJob,
  onStep: (step: OnRequestStep) => void, onMeter?: (meter: OnRequestMeter) => void,
): OnRequestResult | Promise<OnRequestResult>;
export function runOnRequestJob(
  serialized: string, ruleset: StaticRuleset, job: OnRequestJob,
  onStep: (step: never) => void, onMeter?: (meter: never) => void,
): OnRequestResult | Promise<OnRequestResult> {
  const emitStep = onStep as (step: OnRequestStep) => void;
  const emitMeter = onMeter as ((meter: OnRequestMeter) => void) | undefined;
  switch (job.kind) {
    case 'winPaths':
      return {
        kind: 'winPaths',
        paths: winPaths(serialized, { ...job.request, ruleset }, step => emitStep({ kind: 'winPaths', step }), undefined, emitMeter && (meter => emitMeter({ kind: 'winPaths', meter }))),
      };
    case 'bringRanking':
      return readBringSets(job.request, ruleset, job.share, step => emitStep({ kind: 'bringRanking', step }), emitMeter && (meter => emitMeter({ kind: 'bringRanking', meter })))
        .then(readings => ({ kind: 'bringRanking', readings }));
  }
}
