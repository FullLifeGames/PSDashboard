import type { Battle } from '@pkmn/sim';
import { boardFacts } from '../endgame/board-facts.ts';
import type { SecondaryDie } from '../search/secondary-classes.ts';
import { CHANCE_KINDS } from './answer.ts';
import { chanceDie, type FlipTurn } from './flip.ts';
import { genShape } from './recognize.ts';
import { medianStep, TreePRNG, type Drawn, type RollStand } from './tree-prng.ts';
import { dieKey, tieName, type DieResult, type ForcedDie } from './types.ts';
import { watchBattle } from './watch.ts';

export interface TreeLeaf {
  battle: Battle;
  logStart: number;
  share: number;
  path: readonly string[];
  unnamed: number;
  secondaries: readonly SecondaryDie[];
  rolled: boolean;
}

export type FallbackReason = 'untaken' | 'sum' | 'cap';

export type CellTree = { ok: true; leaves: TreeLeaf[]; plays: number } | { ok: false; reason: FallbackReason; plays: number };

export interface TreeOptions {
  representative: RollStand;
  maxPlays?: number;
  estimate?: boolean;
  holdRolls?: boolean;
}

export const MAX_TREE_PLAYS = 160;

interface Played { battle: Battle; logStart: number; drawn: readonly Drawn[]; tied: readonly string[][]; unnamed: number }

interface Node {
  answers: ReadonlyMap<string, DieResult>;
  settled: ReadonlySet<string>;
  ties: readonly ForcedDie[];
  share: number;
  path: readonly string[];
  fresh: readonly string[];
  played?: Played;
  rolled?: boolean;
}

interface Branch { result: DieResult; share: number; natural: boolean; label: string }

class Abort extends Error {
  readonly reason: FallbackReason;

  constructor(reason: FallbackReason) {
    super(reason);
    this.reason = reason;
  }
}

export function heldTies(tied: readonly (readonly string[])[], first: 'p1' | 'p2'): ForcedDie[] {
  const dice = new Map<string, ForcedDie>();
  for (const slots of tied) {
    for (const a of slots.filter(slot => slot.startsWith(first))) {
      for (const b of slots.filter(slot => !slot.startsWith(first))) dice.set(`${a}|${b}`, { name: tieName(a, b), result: { first: a } });
    }
  }
  return [...dice.values()];
}

function hitBranches(entry: Drawn): Branch[] | null {
  const { draw, natural } = entry;
  if (draw.call === 'sample' && draw.items && draw.items.length > 0 && draw.items.every(item => typeof item === 'number')) {
    const counts = new Map<number, number>();
    for (const item of draw.items as number[]) counts.set(item, (counts.get(item) ?? 0) + 1);
    return [...counts].map(([hits, count]) => ({ result: { hits }, share: count / draw.items!.length, natural: hits === draw.items![natural], label: `${hits} hits` }));
  }
  if (draw.call === 'random' && draw.from !== undefined && draw.to !== undefined && draw.to > draw.from) {
    return Array.from({ length: draw.to - draw.from }, (_, index) => draw.from! + index).map(hits => ({ result: { hits }, share: 1 / (draw.to! - draw.from!), natural: hits === natural, label: `${hits} hits` }));
  }
  return null;
}

function branchesOf(entry: Drawn): Branch[] | null {
  const { name, draw } = entry;
  if (name.kind === 'hit-count') return hitBranches(entry);
  if (!CHANCE_KINDS.has(name.kind)) return null;
  const die = chanceDie(entry.id, name, draw, { from: draw.from, to: draw.to, value: entry.natural });
  if (!die) return null;
  return [
    { result: { happens: true }, share: die.chance, natural: die.drew, label: 'yes' },
    { result: { happens: false }, share: 1 - die.chance, natural: !die.drew, label: 'no' },
  ];
}

interface Run { from: number; to: number; spread: boolean }

function leavesOf(played: Played): number {
  const open = new Set<string>();
  for (const slots of played.tied) {
    for (const a of slots.filter(slot => slot.startsWith('p1'))) {
      for (const b of slots.filter(slot => slot.startsWith('p2'))) open.add(dieKey(tieName(a, b)));
    }
  }
  let leaves = 2 ** open.size;
  for (const entry of played.drawn) {
    if (entry.name.kind === 'damage-roll') continue;
    leaves *= branchesOf(entry)?.length ?? 1;
  }
  return leaves;
}

const hpOf = (battle: Battle): string => battle.sides.map(side => side.pokemon.map(mon => mon.hp).join(',')).join('|');

class Walker {
  plays = 0;
  readonly leaves: TreeLeaf[] = [];

  private readonly turn: Pick<FlipTurn, 'fork' | 'play' | 'ties'>;
  private readonly stand: RollStand;
  private readonly max: number;
  private readonly estimating: boolean;
  private readonly holdRolls: boolean;

  constructor(turn: Pick<FlipTurn, 'fork' | 'play' | 'ties'>, stand: RollStand, max: number, estimating: boolean, holdRolls: boolean) {
    this.turn = turn;
    this.stand = stand;
    this.max = max;
    this.estimating = estimating;
    this.holdRolls = holdRolls;
  }

  start(node: Node): void {
    const played = this.play(node);
    if (this.estimating && leavesOf(played) > this.max) throw new Abort('cap');
    this.expand({ ...node, played });
  }

  private play(node: Node, probe?: 'low' | 'high'): Played {
    if (++this.plays > this.max) throw new Abort('cap');
    const battle = this.turn.fork();
    const logStart = battle.log.length;
    const inner = battle.prng;
    const watch = watchBattle(battle);
    const prng = new TreePRNG({ inner, watch, ties: node.ties, answers: node.answers, settled: node.settled, stand: this.stand, probe });
    battle.prng = prng;
    try {
      this.turn.play(battle);
    } finally {
      watch.uninstall();
      battle.prng = inner;
    }
    if (!probe && (prng.refused || node.fresh.some(id => !prng.reached.has(id)))) throw new Abort('untaken');
    return { battle, logStart, drawn: prng.drawn, tied: prng.tied, unnamed: prng.unnamed };
  }

  private leaf(node: Node, played: Played): void {
    const secondaries = played.drawn.flatMap((entry): SecondaryDie[] => {
      if (entry.name.kind !== 'secondary' || !entry.name.effectId) return [];
      const answer = node.answers.get(entry.id);
      const happened = answer && 'happens' in answer ? answer.happens : (chanceDie(entry.id, entry.name, entry.draw, { from: entry.draw.from, to: entry.draw.to, value: entry.natural })?.drew ?? false);
      return [{ slot: entry.name.slot, moveId: entry.name.moveId, effectId: entry.name.effectId, happened }];
    });
    this.leaves.push({ battle: played.battle, logStart: played.logStart, share: node.share, path: node.path, unnamed: played.unnamed, secondaries, rolled: node.rolled === true });
  }

  expand(node: Node): void {
    const played = node.played ?? this.play(node);
    if (this.hasOpenTie(node, played)) {
      for (const first of ['p1', 'p2'] as const) {
        const held = new Map([...heldTies(played.tied, first), ...node.ties].map(die => [dieKey(die.name), die]));
        this.expand({ ...node, ties: [...held.values()], share: node.share * 0.5, path: [...node.path, `${first} first`], fresh: [], played: undefined });
      }
      return;
    }
    for (const entry of played.drawn) {
      if (node.answers.has(entry.id) || entry.name.kind === 'damage-roll') continue;
      const branches = branchesOf(entry);
      if (!branches) continue;
      for (const branch of branches) {
        const answers = new Map([...node.answers, [entry.id, branch.result]]);
        this.expand({ ...node, answers, share: node.share * branch.share, path: [...node.path, `${entry.id}=${branch.label}`], fresh: [entry.id], played: branch.natural ? played : undefined });
      }
      return;
    }
    this.rolls(node, played);
  }

  private hasOpenTie(node: Node, played: Played): boolean {
    const held = new Set(node.ties.map(die => dieKey(die.name)));
    return played.tied.some(slots => slots.some(a => a.startsWith('p1') && slots.some(b => b.startsWith('p2') && !held.has(dieKey(tieName(a, b))))));
  }

  private rolls(node: Node, played: Played): void {
    const open = played.drawn.filter(entry => entry.name.kind === 'damage-roll' && !node.answers.has(entry.id) && !node.settled.has(entry.id));
    if (open.length === 0 || this.holdRolls) return this.leaf(node, played);
    const [low, high] = [this.play(node, 'low').battle, this.play(node, 'high').battle];
    if (boardFacts(low) === boardFacts(high)) return this.leaf({ ...node, rolled: node.rolled || hpOf(low) !== hpOf(high) }, played);
    let settled = node.settled;
    let rolled = node.rolled ?? false;
    for (const entry of open) {
      const runs = this.runsOf({ ...node, settled }, entry, played);
      if (runs.length > 1) return this.splitRoll({ ...node, settled, rolled }, entry, played, runs);
      settled = new Set([...settled, entry.id]);
      rolled ||= runs[0].spread;
    }
    this.leaf({ ...node, settled, rolled }, played);
  }

  private runsOf(node: Node, entry: Drawn, played: Played): Run[] {
    const steps = genShape(played.battle.gen).roll.steps;
    const memo = new Map<number, { facts: string; hp: string }>();
    const read = (step: number) => {
      let held = memo.get(step);
      if (held === undefined) {
        const answers = new Map([...node.answers, [entry.id, { step }]]);
        const battle = this.play({ ...node, answers, fresh: [entry.id], played: undefined }).battle;
        held = { facts: boardFacts(battle), hp: hpOf(battle) };
        memo.set(step, held);
      }
      return held;
    };
    const at = (step: number): string => read(step).facts;
    const spread = (from: number, to: number): boolean => read(from).hp !== read(to).hp;
    const runs = (low: number, high: number): Run[] => {
      if (at(low) === at(high)) return [{ from: low, to: high, spread: spread(low, high) }];
      if (high - low === 1) return [{ from: low, to: low, spread: false }, { from: high, to: high, spread: false }];
      const mid = (low + high) >> 1;
      const left = runs(low, mid);
      const right = runs(mid, high);
      const [from, to] = [left[left.length - 1].from, right[0].to];
      return [...left.slice(0, -1), { from, to, spread: spread(from, to) }, ...right.slice(1)];
    };
    return runs(0, steps - 1);
  }

  private splitRoll(node: Node, entry: Drawn, played: Played, runs: Run[]): void {
    const shape = genShape(played.battle.gen).roll;
    const own = Array.from({ length: shape.steps }, (_, step) => step).find(step => shape.raw(step) === entry.natural) ?? -1;
    const standing = this.stand === 'median' ? medianStep(shape.steps) : own;
    for (const run of runs) {
      const share = node.share * ((run.to - run.from + 1) / shape.steps);
      const path = [...node.path, `${entry.id}=steps ${run.from}-${run.to}`];
      const rolled = node.rolled || run.spread;
      if (run.from <= standing && standing <= run.to) {
        this.expand({ ...node, settled: new Set([...node.settled, entry.id]), share, path, fresh: [], played, rolled });
      } else {
        const answers = new Map([...node.answers, [entry.id, { step: (run.from + run.to) >> 1 }]]);
        this.expand({ ...node, answers, share, path, fresh: [entry.id], played: undefined, rolled });
      }
    }
  }
}

export function buildCellTree(turn: Pick<FlipTurn, 'fork' | 'play' | 'ties'>, options: TreeOptions): CellTree {
  const walker = new Walker(turn, options.representative, options.maxPlays ?? MAX_TREE_PLAYS, options.estimate === true, options.holdRolls === true);
  try {
    walker.start({ answers: new Map(), settled: new Set(), ties: turn.ties ?? [], share: 1, path: [], fresh: [] });
    const total = walker.leaves.reduce((sum, leaf) => sum + leaf.share, 0);
    if (Math.abs(total - 1) > 1e-9) throw new Abort('sum');
    return { ok: true, leaves: walker.leaves, plays: walker.plays };
  } catch (error) {
    if (error instanceof Abort) return { ok: false, reason: error.reason, plays: walker.plays };
    throw error;
  }
}

export function mergeLeaves(leaves: readonly TreeLeaf[], key: (battle: Battle, leaf: TreeLeaf) => string): (TreeLeaf & { merged: number })[] {
  const classes = new Map<string, TreeLeaf & { merged: number }>();
  const tops = new Map<string, number>();
  for (const leaf of leaves) {
    const id = key(leaf.battle, leaf);
    const held = classes.get(id);
    if (!held) {
      classes.set(id, { ...leaf, merged: 1 });
      tops.set(id, leaf.share);
    } else {
      held.share += leaf.share;
      held.merged += 1;
      held.rolled ||= leaf.rolled;
      if (leaf.share > tops.get(id)!) {
        Object.assign(held, { battle: leaf.battle, logStart: leaf.logStart, path: leaf.path, unnamed: leaf.unnamed, secondaries: leaf.secondaries });
        tops.set(id, leaf.share);
      }
    }
  }
  return [...classes.values()];
}
