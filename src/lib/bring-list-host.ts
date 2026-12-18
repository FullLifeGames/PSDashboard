import type { BringMeter, BringRanking, BringRankingRequest } from '@fulllifegames/eval-engine';

export type BringSide = 'p1' | 'p2';

/** A meter of the list; `outside` counts the sets the played pass reads beyond the best of the first. */
export type BringProgressMeter = BringMeter & { outside?: number };

export interface BringListRun {
  status: 'running' | 'done' | 'failed';
  request: BringRankingRequest;
  meter: BringProgressMeter | null;
  ranking: BringRanking | null;
}

export interface BringListHost {
  count: number | null;
  offered: Record<BringSide, boolean>;
  unavailable: string | null;
  runs: Record<BringSide, BringListRun | null>;
  start(side: BringSide): void;
  stop(side: BringSide): void;
}
