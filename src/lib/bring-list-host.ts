import type { BringMeter, BringRanking, BringRankingRequest } from '@fulllifegames/eval-engine';

export type BringSide = 'p1' | 'p2';

export interface BringListRun {
  status: 'running' | 'done' | 'failed';
  request: BringRankingRequest;
  meter: BringMeter | null;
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
