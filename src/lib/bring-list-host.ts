import type { BringMeter, BringRanking, BringRankingRequest } from '@fulllifegames/eval-engine';

export type BringSide = 'p1' | 'p2';

export type BringProgressMeter = BringMeter & { beyondBest?: number };

export interface BringListRun {
  status: 'running' | 'done' | 'failed';
  request: BringRankingRequest;
  meter: BringProgressMeter | null;
  ranking: BringRanking | null;
}

export interface BringRowPicks {
  lead: string[];
  back: string[];
}

export interface BringListHost {
  count: number | null;
  offered: Record<BringSide, boolean>;
  unavailable: string | null;
  runs: Record<BringSide, BringListRun | null>;
  start(side: BringSide): void;
  stop(side: BringSide): void;
  onTake?: (side: BringSide, picks: BringRowPicks) => void;
}
