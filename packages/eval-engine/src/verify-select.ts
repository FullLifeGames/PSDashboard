import { cellKey, gradedEv } from './rank.ts';
import { matchPlayedSide } from './turn-analysis/played-match.ts';
import { TIER_THRESHOLDS } from './turn-analysis/types.ts';
import type { EvalCellJob, EvalResult, EvalSettings, MctsTreeStats, RankedChoice } from './types.ts';

export const VERIFY_MIN_VISITS = 8;
/** Minimum independent chance samples: trees that expanded the cell. */
export const VERIFY_MIN_TREES = 3;
/** Disagreement beyond which a cell is chance-suspect: visit-weighted mean absolute deviation of the per-tree means. */
export const VERIFY_DISAGREEMENT = 0.075;

export function weightedDisagreement(entries: { mean: number; weight: number }[]): number {
  const weight = entries.reduce((sum, entry) => sum + entry.weight, 0);
  if (weight <= 0) return 0;
  const mean = entries.reduce((sum, entry) => sum + entry.mean * entry.weight, 0) / weight;
  return entries.reduce((sum, entry) => sum + Math.abs(entry.mean - mean) * entry.weight, 0) / weight;
}

export const VERIFY_SAMPLES = 3;
/** At most this many cell jobs per search, doubles boundary cells included. */
export const VERIFY_CELL_CAP = 12;
const ROW_RICH_VISITS = 50;
const SUPPORT_MIX = 0.05;

/** What verify adds to the trees' view: the played option per side (nominal mass) and the plan's boundary cells. */
export interface VerifyFocus {
  played?: { p1?: number; p2?: number };
  boundary?: ReadonlySet<number>;
}

interface PoolStats {
  /** key → prior-blended mean and weight (visits + 1) per expanding tree. */
  perTree: Map<number, { mean: number; weight: number }[]>;
  pooledVisits: Map<number, number>;
  endedCells: Set<number>;
}

function poolStats(trees: MctsTreeStats[]): PoolStats {
  const perTree = new Map<number, { mean: number; weight: number }[]>();
  const pooledVisits = new Map<number, number>();
  const endedCells = new Set<number>();
  for (const tree of trees) {
    for (const cell of tree.cells) {
      pooledVisits.set(cell.key, (pooledVisits.get(cell.key) ?? 0) + cell.visits);
      if (cell.ended) endedCells.add(cell.key);
      const entries = perTree.get(cell.key) ?? [];
      entries.push({ mean: (cell.total + cell.value) / (cell.visits + 1), weight: cell.visits + 1 });
      perTree.set(cell.key, entries);
    }
  }
  return { perTree, pooledVisits, endedCells };
}

function suspectFor(trees: MctsTreeStats[], stats: PoolStats, boundary: ReadonlySet<number>): (key: number) => boolean {
  return (key: number): boolean => {
    // A boundary cell's fixed per-tree outcomes cannot represent its accuracy×killFraction split: always suspect.
    if (boundary.has(key)) return true;
    if ((stats.pooledVisits.get(key) ?? 0) < VERIFY_MIN_VISITS) return true;
    const entries = stats.perTree.get(key) ?? [];
    if (entries.length < Math.min(VERIFY_MIN_TREES, trees.length)) return true;
    return weightedDisagreement(entries) > VERIFY_DISAGREEMENT;
  };
}

// The ranked top three and the played option join at a nominal mass: a row the solve DEMOTED on noise still verifies.
function supportMass(
  mix: number[],
  ranked: EvalResult['perSide']['p1'],
  byChoice: Map<string, number>,
  played: number | undefined,
): Map<number, number> {
  const mass = new Map<number, number>();
  mix.forEach((weight, index) => {
    if (weight >= SUPPORT_MIX) mass.set(index, weight);
  });
  for (const entry of ranked.slice(0, 3)) {
    const index = byChoice.get(entry.choice);
    if (index !== undefined && !mass.has(index)) mass.set(index, SUPPORT_MIX / 2);
  }
  if (played !== undefined && !mass.has(played)) mass.set(played, SUPPORT_MIX / 2);
  return mass;
}

// Each top entry's floor is a single cell: a starved one makes the floor (and punishedBy) a coin flip too.
// `key` maps (own index, opponent index) onto the cell key for the entry's side.
function addPunisherCells(
  candidates: Map<number, number>,
  entries: RankedChoice[],
  ownByChoice: Map<string, number>,
  oppByLabel: Map<string, number>,
  key: (own: number, opp: number) => number,
): void {
  for (const entry of entries.slice(0, 3)) {
    const own = ownByChoice.get(entry.choice);
    const opp = entry.punishedBy !== null ? oppByLabel.get(entry.punishedBy) : undefined;
    if (own !== undefined && opp !== undefined) {
      const cell = key(own, opp);
      candidates.set(cell, Math.max(candidates.get(cell) ?? 0, SUPPORT_MIX * SUPPORT_MIX));
    }
  }
}

interface Support {
  p1Mass: Map<number, number>;
  p2Mass: Map<number, number>;
  /** cellKey → priority mass: support rows × support columns, plus the punisher cells. */
  candidates: Map<number, number>;
}

function supportOf(base: MctsTreeStats, merged: EvalResult, mixes: { p1: number[]; p2: number[] }, focus?: VerifyFocus): Support {
  const p1ByChoice = new Map(base.p1Options.map((option, index) => [option.choice, index]));
  const p2ByChoice = new Map(base.p2Options.map((option, index) => [option.choice, index]));
  const p1Mass = supportMass(mixes.p1, merged.perSide.p1, p1ByChoice, focus?.played?.p1);
  const p2Mass = supportMass(mixes.p2, merged.perSide.p2, p2ByChoice, focus?.played?.p2);
  const candidates = new Map<number, number>();
  for (const [i, massI] of p1Mass) {
    for (const [j, massJ] of p2Mass) {
      candidates.set(cellKey(i, j), massI * massJ);
    }
  }
  const p1ByLabel = new Map(base.p1Options.map((option, index) => [option.label, index]));
  const p2ByLabel = new Map(base.p2Options.map((option, index) => [option.label, index]));
  addPunisherCells(candidates, merged.perSide.p1, p1ByChoice, p2ByLabel, (own, opp) => cellKey(own, opp));
  addPunisherCells(candidates, merged.perSide.p2, p2ByChoice, p1ByLabel, (own, opp) => cellKey(opp, own));
  return { p1Mass, p2Mass, candidates };
}

function cellJob(base: MctsTreeStats, key: number): EvalCellJob {
  const i = Math.floor(key / 10_000);
  const j = key % 10_000;
  return { i, j, p1Choice: base.p1Options[i].choice, p2Choice: base.p2Options[j].choice, samples: VERIFY_SAMPLES };
}

const boundaryOf = (trees: MctsTreeStats[], focus?: VerifyFocus): Set<number> =>
  new Set([...(trees[0].boundaryCells ?? []), ...(focus?.boundary ?? [])]);

/** The starved support cells (unexpanded ones read the bare root static), heaviest first, capped at VERIFY_CELL_CAP. */
export function starvedSupportCells(trees: MctsTreeStats[], merged: EvalResult, focus?: VerifyFocus): EvalCellJob[] {
  const mixes = merged.matrix?.mixes;
  if (!mixes) return [];
  const stats = poolStats(trees);
  const boundary = boundaryOf(trees, focus);
  const suspect = suspectFor(trees, stats, boundary);
  return [...supportOf(trees[0], merged, mixes, focus).candidates.entries()]
    // Boundary cells bypass the ended exclusion: a game-ending kill range is ended in its drawn class only,
    // which the pool cannot see. `sampleCell`'s own ended semantics (ALL children ended) replace the pooled flag.
    .filter(([key]) => suspect(key) && (boundary.has(key) || !stats.endedCells.has(key)))
    .sort((a, b) => b[1] - a[1])
    .slice(0, VERIFY_CELL_CAP)
    .map(([key]) => cellJob(trees[0], key));
}

/** Where a played choice reads an inaccuracy behind: the cells of its played and mix rows against the other mix. */
export function decidingCells(trees: MctsTreeStats[], current: EvalResult, focus: VerifyFocus): EvalCellJob[] {
  const matrix = current.matrix;
  if (!matrix) return [];
  const base = trees[0];
  const ended = new Set(trees.flatMap(tree => tree.cells.filter(cell => cell.ended).map(cell => cell.key)));
  const mass = new Map<number, number>();
  for (const side of ['p1', 'p2'] as const) {
    const played = focus.played?.[side];
    const ranked = current.perSide[side];
    if (played === undefined || ranked.length === 0) continue;
    const row = ranked.find(entry => entry.choice === (side === 'p1' ? base.p1Options : base.p2Options)[played].choice);
    if (!row || ranked[0].ev - gradedEv(row) < TIER_THRESHOLDS.inaccuracy) continue;
    const own = matrix.mixes[side];
    const opponent = matrix.mixes[side === 'p1' ? 'p2' : 'p1'];
    const rows = new Set([played, ...own.flatMap((weight, index) => (weight >= SUPPORT_MIX ? [index] : []))]);
    for (const r of rows) {
      opponent.forEach((weight, c) => {
        if (weight < SUPPORT_MIX) return;
        const key = side === 'p1' ? cellKey(r, c) : cellKey(c, r);
        if (ended.has(key)) return;
        mass.set(key, Math.max(mass.get(key) ?? 0, weight * (r === played ? 1 : own[r])));
      });
    }
  }
  return [...mass.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([key]) => cellJob(base, key));
}

/** Doubles: the support and played cells the visit stats leave ineligible, for the pair plan; empty for singles. */
export function boundaryCheckCells(trees: MctsTreeStats[], merged: EvalResult, focus?: VerifyFocus): EvalCellJob[] {
  const mixes = merged.matrix?.mixes;
  if (!mixes || trees[0].boundaryCells !== undefined) return [];
  const stats = poolStats(trees);
  const suspect = suspectFor(trees, stats, new Set());
  return [...supportOf(trees[0], merged, mixes, focus).candidates.entries()]
    .filter(([key]) => !suspect(key) || stats.endedCells.has(key))
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, VERIFY_CELL_CAP)
    .map(([key]) => cellJob(trees[0], key));
}

/** The jobs plus the other support cells of each row and column that mixes a rich cell with a starved one. */
export function rowCompletedCells(trees: MctsTreeStats[], merged: EvalResult, jobs: EvalCellJob[], focus?: VerifyFocus): EvalCellJob[] {
  const base = trees[0];
  const mixes = merged.matrix?.mixes;
  if (!mixes || jobs.length === 0) return jobs;
  const stats = poolStats(trees);
  const rich = (i: number, j: number) => (stats.pooledVisits.get(cellKey(i, j)) ?? 0) >= ROW_RICH_VISITS;
  const { p1Mass, p2Mass } = supportOf(base, merged, mixes, focus);
  const taken = new Set(jobs.map(job => cellKey(job.i, job.j)));
  const extra = new Map<number, number>();
  const consider = (i: number, j: number, mass: number) => {
    const key = cellKey(i, j);
    if (taken.has(key) || rich(i, j) || stats.endedCells.has(key)) return;
    extra.set(key, Math.max(extra.get(key) ?? 0, mass));
  };
  for (const job of jobs) {
    const rowRich = [...p2Mass.keys()].some(j => rich(job.i, j));
    const columnRich = [...p1Mass.keys()].some(i => rich(i, job.j));
    if (rowRich) for (const [j, massJ] of p2Mass) consider(job.i, j, (p1Mass.get(job.i) ?? SUPPORT_MIX / 2) * massJ);
    if (columnRich) for (const [i, massI] of p1Mass) consider(i, job.j, massI * (p2Mass.get(job.j) ?? SUPPORT_MIX / 2));
  }
  const completions = [...extra.entries()]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .map(([key]) => cellJob(base, key));
  return [...jobs, ...completions].slice(0, VERIFY_CELL_CAP);
}

/** The played option per side as an index into the base tree's lists, from keepPlayed; unmatched sides are left out. */
export function playedIndices(
  trees: MctsTreeStats[], merged: EvalResult, keepPlayed: EvalSettings['keepPlayed'],
): { p1?: number; p2?: number } {
  if (!keepPlayed) return {};
  const played = { p1: keepPlayed.p1 ?? null, p2: keepPlayed.p2 ?? null, p1Slots: keepPlayed.p1Slots, p2Slots: keepPlayed.p2Slots };
  const out: { p1?: number; p2?: number } = {};
  for (const side of ['p1', 'p2'] as const) {
    const match = matchPlayedSide(merged, side, played, merged.playedBounds);
    const options = side === 'p1' ? trees[0].p1Options : trees[0].p2Options;
    const index = match ? options.findIndex(option => option.choice === match.choice) : -1;
    if (index >= 0) out[side] = index;
  }
  return out;
}
