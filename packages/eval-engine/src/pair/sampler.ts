import type { Battle, PRNGSeed } from '@pkmn/sim';
import type { MatchupCache } from '../eval-function.ts';
import { advancePosition, positionBattle, type SimPosition } from '../forward-model.ts';
import type { CellBlendClass } from '../types.ts';
import { BASE_DRAWS, leafValue } from '../search/leaf.ts';
import type { CellSample } from '../search/cell-sampler.ts';
import { drawPlain, firstDraw, outcomeGroups, stateGroups, VERIFY_STATE_RULE, type StateGroup } from '../search/verify-cell.ts';
import { cellSeeds } from '../search/root-quantile.ts';
import { treeCellSample } from '../search/tree-cell.ts';
import { drawPair, type PairDraw } from './draw.ts';
import { parsePairChoice, planTimeFallback, SEED_BOUND } from './guards.ts';
import { memoKillTable, type KillTable } from './kill-table.ts';
import { readPattern, type EntriesFor, type PairEvent, type PairOutcome, type Pattern, type PatternRead, type TableFor } from './pattern.ts';
import { eventSecondaries } from '../search/secondary-classes.ts';
import type { PairScript } from './prng.ts';

export const PAIR_DRAW_BUDGET = 16;
export const FALLBACK_DRAWS = BASE_DRAWS + 3;
const COVER_TARGET = 0.95;
const COVER_MIN = 0.8;
const COVER_MAX = 1.02;
const MIN_MASS = 0.01;
const NO_SCRIPTS: ReadonlyMap<string, PairScript> = new Map();

export interface FirstDraw { child: SimPosition; leaf: number; ended: boolean; log?: readonly string[] }

export type PairCell =
  | { kind: 'skip' }
  | { kind: 'plain'; first: FirstDraw }
  | { kind: 'sample'; sample: CellSample; via: 'plan' | 'fallback'; reason: string | null; draws: number };

interface Branch { seed: PRNGSeed; scripts: ReadonlyMap<string, PairScript>; from: number }
interface Found {
  key: string; weight: number; leafSum: number; count: number; ended: boolean; hasFirst: boolean; events: PairEvent[]; branch: Branch; child: SimPosition;
  draws: PairDraw[];
}
interface Candidate { parent: string; id: string; prior: number; branch: Branch; prefix: PairEvent[]; flipKey: string; outcome: PairOutcome; tokens?: string[] }
interface Cell {
  root: SimPosition; p1Choice: string; p2Choice: string; samples: number; matchupCache: MatchupCache; tableFor: TableFor; entriesFor: EntriesFor; plainDraws?: number; byDice: boolean;
  /** The cell's own seed list, slot s where slot s of the fixed lists stood (the matrix's first draw is slot 0). */
  seeds: readonly PRNGSeed[];
}

const memos = new WeakMap<SimPosition, Map<string, KillTable | null>>();

export function tablesFor(root: SimPosition): TableFor {
  let memo = memos.get(root);
  if (!memo) {
    memo = new Map();
    memos.set(root, memo);
  }
  const perRoot = memo;
  return snapshot => memoKillTable(perRoot, snapshot);
}

const drawn = (cell: Cell, seed: PRNGSeed, scripts: ReadonlyMap<string, PairScript>): PairDraw =>
  drawPair(cell.root, cell.p1Choice, cell.p2Choice, seed, scripts, cell.matchupCache);

const read = (cell: Cell, draw: PairDraw): PatternRead =>
  readPattern(draw.records, draw.log, positionBattle(cell.root).dex, cell.tableFor, cell.entriesFor);

export function entriesOf(battle: Battle): EntriesFor {
  return key => {
    const [user, rest = ''] = key.split(':');
    const [moveId, target = ''] = rest.split('>');
    const defender = battle.getAtSlot(target as never);
    return defender ? eventSecondaries(battle, user, moveId, defender) : null;
  };
}

// Rule F: the cell's dice tree, else the mean of the eight fallback seeds; a verify cell draws `plainDraws` seeds.
function fallbackCell(cell: Cell, first: PairDraw | null, reason: string, spent: number): PairCell {
  if (cell.byDice && !cell.plainDraws && !SEED_BOUND.has(reason)) {
    const seedChild = (): SimPosition => first?.child ?? advancePosition(cell.root, cell.p1Choice, cell.p2Choice, cell.seeds[0]);
    const tree = treeCellSample(cell.root, cell.p1Choice, cell.p2Choice, cell.matchupCache, seedChild);
    if (tree) return { kind: 'sample', sample: tree, via: 'fallback', reason, draws: spent + 1 };
  }
  if (cell.plainDraws) {
    const draws = cell.seeds.slice(0, cell.plainDraws).map((seed, index) =>
      (index === 0 && first ? first : drawPlain(cell.root, cell.p1Choice, cell.p2Choice, seed, cell.matchupCache)));
    const value = draws.reduce((sum, draw) => sum + draw.leaf, 0) / draws.length;
    const sample: CellSample = { value, ended: draws[0].ended, firstChild: draws[0].child, outcomes: outcomeGroups(draws) };
    return { kind: 'sample', sample, via: 'fallback', reason, draws: spent + draws.length - (first ? 1 : 0) };
  }
  const leaves: number[] = [];
  let firstChild = first?.child;
  let ended = first?.ended ?? false;
  cell.seeds.slice(0, FALLBACK_DRAWS).forEach((seed, index) => {
    if (index === 0 && first) {
      leaves.push(first.leaf);
      return;
    }
    const child = advancePosition(cell.root, cell.p1Choice, cell.p2Choice, seed);
    const battle = positionBattle(child);
    if (index === 0) {
      firstChild = child;
      ended = battle.ended;
    }
    leaves.push(leafValue(battle, cell.matchupCache));
  });
  const value = leaves.reduce((sum, leaf) => sum + leaf, 0) / leaves.length;
  const draws = spent + FALLBACK_DRAWS - (first ? 1 : 0);
  return { kind: 'sample', sample: { value, ended, firstChild: firstChild! }, via: 'fallback', reason, draws };
}

function candidatesOf(found: Found): Candidate[] {
  const out: Candidate[] = [];
  let prefix = 1;
  found.events.forEach((event, index) => {
    for (const alternative of index > found.branch.from ? event.alternatives : []) {
      const prior = prefix * alternative.probability;
      if (prior < MIN_MASS) continue;
      const scripts = new Map(found.branch.scripts).set(event.key, alternative.script);
      const id = `${found.branch.seed}#${[...scripts].map(([key, script]) => `${key}=${JSON.stringify(script)}`).sort().join(';')}`;
      out.push({
        parent: found.key, id, prior, branch: { seed: found.branch.seed, scripts, from: index }, prefix: found.events.slice(0, index), flipKey: event.key,
        outcome: alternative.outcome, ...(alternative.tokens ? { tokens: alternative.tokens } : {}),
      });
    }
    prefix *= event.probability;
  });
  return out;
}

// Ties go to the smaller id, so every run draws the same.
function nextCandidate(candidates: Map<string, Candidate>, tried: Set<string>): Candidate | null {
  let best: Candidate | null = null;
  for (const candidate of candidates.values()) {
    if (tried.has(candidate.id)) continue;
    if (!best || candidate.prior > best.prior || (candidate.prior === best.prior && candidate.id < best.id)) best = candidate;
  }
  return best;
}

const sameTokens = (a: readonly string[], b: readonly string[]): boolean => a.join('+') === b.join('+');

// Rule F7: the prefix replayed as drawn and the flipped event came out as asked. The prefix compares keys and outcomes:
// a flip that drops a later hit's damage roll moves the stream under an earlier secondary die, so effects may differ.
function landed(events: PairEvent[], candidate: Candidate): boolean {
  const index = candidate.prefix.length;
  for (let i = 0; i < index; i++) {
    const asked = candidate.prefix[i];
    if (events[i]?.key !== asked.key || events[i].outcome !== asked.outcome) return false;
  }
  const flipped = events[index];
  if (!flipped || flipped.key !== candidate.flipKey) return false;
  if (candidate.tokens && !sameTokens(flipped.tokens, candidate.tokens)) return false;
  return candidate.outcome === 'hit' ? flipped.outcome !== 'miss' : flipped.outcome === candidate.outcome;
}

function record(found: Map<string, Found>, candidates: Map<string, Candidate>, pattern: Pattern, draw: PairDraw, branch: Branch, isFirst: boolean): void {
  let entry = found.get(pattern.key);
  if (!entry) {
    entry = { key: pattern.key, weight: pattern.weight, leafSum: 0, count: 0, ended: true, hasFirst: false, events: pattern.events, branch, child: draw.child, draws: [] };
    found.set(pattern.key, entry);
    for (const candidate of candidatesOf(entry)) if (!candidates.has(candidate.id)) candidates.set(candidate.id, candidate);
  }
  entry.draws.push(draw);
  entry.leafSum += draw.leaf;
  entry.count += 1;
  entry.ended = entry.ended && draw.ended;
  entry.hasFirst = entry.hasFirst || isFirst;
}

const coverage = (found: Map<string, Found>) => [...found.values()].reduce((sum, entry) => sum + entry.weight, 0);

// A verify cell's classes take the doubles pool's remaining natural seeds; a draw reading into a found class joins it.
function poolStates(cell: Cell, found: Map<string, Found>, natural: number): Map<string, StateGroup[]> {
  for (const seed of cell.seeds.slice(natural, VERIFY_STATE_RULE.doubles.pool)) {
    const draw = drawn(cell, seed, NO_SCRIPTS);
    const pattern = read(cell, draw);
    if (pattern.kind === 'pattern') found.get(pattern.key)?.draws.push(draw);
  }
  const states = new Map<string, StateGroup[]>();
  for (const [key, entry] of found) {
    const groups = stateGroups(entry.draws, firstDraw);
    if (groups) states.set(key, groups);
  }
  return states;
}

interface Outcome { event?: PairEvent; chance: number; owed: number; under: Found[] }

const branchName = (key: string, outcome: PairOutcome, tokens: readonly string[] = []): string => `${key}=${outcome}+${tokens.join('+')}`;

const likeliest = (branches: readonly Outcome[]): Outcome => branches.reduce((best, branch) => (branch.chance > best.chance ? branch : best));

function oweUndrawn(branches: ReadonlyMap<string, Outcome>): number {
  const list = [...branches.values()];
  const undrawn = new Map(list.flatMap(({ event }) => (event?.alternatives ?? []).map(other =>
    [branchName(event!.key, other.outcome, other.tokens), { key: event!.key, ...other }] as const)).filter(([name]) => !branches.has(name)));
  let owed = 0;
  for (const other of undrawn.values()) {
    const near = list.filter(({ event }) => event?.key === other.key && event.outcome === other.outcome);
    likeliest(near.length > 0 ? near : list).owed += other.probability;
    owed += other.probability;
  }
  return owed;
}

function classWeights(classes: readonly Found[], depth = 0, mass = 1, out = new Map<string, number>()): Map<string, number> {
  const branches = new Map<string, Outcome>();
  for (const entry of classes) {
    const event = entry.events[depth];
    const name = event ? branchName(event.key, event.outcome, event.tokens) : '';
    const branch = branches.get(name);
    if (branch) branch.under.push(entry);
    else branches.set(name, { event, chance: event?.probability ?? 1, owed: 0, under: [entry] });
  }
  const drawn = [...branches.values()].reduce((sum, branch) => sum + branch.chance, 0);
  const owed = oweUndrawn(branches);
  const [rest, whole] = owed > 0 ? [Math.max(0, 1 - drawn), Math.max(1, drawn)] : [0, drawn];
  for (const [name, branch] of branches) {
    const share = mass * (branch.chance + (owed > 0 ? rest * branch.owed / owed : 0)) / whole;
    if (name) classWeights(branch.under, depth + 1, share, out);
    else out.set(branch.under[0].key, share);
  }
  return out;
}

function blended(found: Map<string, Found>, first: PairDraw, weights: Map<string, number>, classGroups?: Map<string, StateGroup[]>): CellSample {
  const classes: CellBlendClass[] = [...found.values()].map(entry => ({
    key: entry.key, weight: weights.get(entry.key)!, leafSum: entry.leafSum, count: entry.count, hasFirst: entry.hasFirst, ended: entry.ended,
  }));
  const value = classes.reduce((sum, cls) => sum + cls.weight * (cls.leafSum / cls.count), 0);
  const classChildren = new Map([...found.values()].map(entry => [entry.key, entry.child]));
  return {
    value, ended: classes.every(cls => cls.ended), firstChild: first.child, blend: { classes, firstLeaf: first.leaf }, classChildren,
    ...(classGroups && classGroups.size > 0 ? { classGroups } : {}),
  };
}

function plan(cell: Cell, first: PairDraw, firstPattern: Pattern): PairCell {
  const found = new Map<string, Found>();
  const candidates = new Map<string, Candidate>();
  record(found, candidates, firstPattern, first, { seed: cell.seeds[0], scripts: NO_SCRIPTS, from: -1 }, true);
  let draws = 1;
  const base = Math.max(1, Math.min(cell.samples, BASE_DRAWS));
  for (let s = 1; s < base; s++) {
    const draw = drawn(cell, cell.seeds[s], NO_SCRIPTS);
    draws += 1;
    const pattern = read(cell, draw);
    if (pattern.kind === 'fallback') return fallbackCell(cell, first, pattern.reason, draws);
    record(found, candidates, pattern, draw, { seed: cell.seeds[s], scripts: NO_SCRIPTS, from: -1 }, false);
  }
  const tried = new Set<string>();
  while (draws < PAIR_DRAW_BUDGET && coverage(found) < COVER_TARGET) {
    const next = nextCandidate(candidates, tried);
    if (!next) break;
    tried.add(next.id);
    const draw = drawn(cell, next.branch.seed, next.branch.scripts);
    draws += 1;
    const pattern = read(cell, draw);
    if (pattern.kind === 'fallback') return fallbackCell(cell, first, pattern.reason, draws);
    if (!landed(pattern.events, next)) return fallbackCell(cell, first, 'flip-missed', draws);
    record(found, candidates, pattern, draw, next.branch, false);
  }
  const cover = coverage(found);
  if (cover < COVER_MIN || cover > COVER_MAX) return fallbackCell(cell, first, cover < COVER_MIN ? 'low-cover' : 'over-cover', draws);
  const states = cell.plainDraws ? poolStates(cell, found, base) : undefined;
  return { kind: 'sample', sample: blended(found, first, classWeights([...found.values()]), states), via: 'plan', reason: null, draws };
}

export function pairCellSample(
  root: SimPosition, p1Choice: string, p2Choice: string, samples: number, matchupCache: MatchupCache, plainDraws?: number, byDice = false,
): PairCell {
  const battle = positionBattle(root);
  const p1 = parsePairChoice(battle, 0, p1Choice);
  const p2 = parsePairChoice(battle, 1, p2Choice);
  if (!p1 || !p2) return { kind: 'skip' };
  const cell: Cell = { root, p1Choice, p2Choice, samples, matchupCache, tableFor: tablesFor(root), entriesFor: entriesOf(battle), seeds: cellSeeds(root, p1Choice, p2Choice), byDice, ...(plainDraws ? { plainDraws } : {}) };
  const early = planTimeFallback(battle, [p1, p2]);
  if (early) return fallbackCell(cell, null, early, 0);
  const first = drawn(cell, cell.seeds[0], NO_SCRIPTS);
  const pattern = read(cell, first);
  if (pattern.kind === 'fallback') return fallbackCell(cell, first, pattern.reason, 1);
  if (pattern.events.length === 0) return { kind: 'plain', first: { child: first.child, leaf: first.leaf, ended: first.ended, log: first.log } };
  return plan(cell, first, pattern);
}
