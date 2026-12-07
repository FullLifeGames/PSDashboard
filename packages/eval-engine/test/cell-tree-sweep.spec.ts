import { writeFileSync } from 'node:fs';
import type { Battle } from '@pkmn/sim';
import { afterAll, describe, expect, test } from 'vitest';
import { genShape } from '../src/dice/recognize';
import { boardFacts } from '../src/endgame/board-facts';
import { loadSimMods } from '../src/forward/sim-mods';
import { PROCS, labelOf, present, procBoard } from './dice-ability-support';
import { playClicks, stableLog, SWEEPS_FULL, sweepSelection } from './dice-fixtures';
import { CHECK_MOVES, CHECKS } from './dice-status-support';
import {
  clicksAccepted, dexOfRules, dieOf, forcedOn, isCharge, isDelayed, monOf, outfitBoard, SWEEP_CASES, sweepBoard, sweepClicks, sweepMoves, type DexMove,
} from './dice-sweep-support';
import type { Rules } from './dice-fixtures';
import { disagreement, lightOutcome, outcomeOf as outcome, rolloutsOf, sharesBy, total, treeOf, type Clicks } from './cell-tree-support';
import { liveState, turnOf } from './flip-turn-support';

await loadSimMods('gen9championsou');

const logPath = process.env.DICE_SWEEP_LOG;
const summaries: string[] = [];
afterAll(() => {
  if (logPath) writeFileSync(logPath, summaries.join('\n') + '\n', 'utf8');
});

const ROLLOUTS = SWEEPS_FULL ? 400 : 120;
const SEED = '1,2,3,4';
const playable = (move: DexMove): boolean => !isCharge(move) && !isDelayed(move);
const dataOf = (move: DexMove) => move as unknown as { secondary?: { chance?: number } | null; multihit?: number | number[]; critRatio?: number };

interface Counts { cells: number; leaves: number; capped: number }
const counts = new Map<string, Counts>();
function count(name: string, leaves: number, capped: boolean): void {
  const row = counts.get(name) ?? { cells: 0, leaves: 0, capped: 0 };
  row.cells++;
  row.leaves += leaves;
  if (capped) row.capped++;
  counts.set(name, row);
  summaries.push(`${name}: ${leaves} leaves${capped ? ' (capped)' : ''}`);
}

const outcomeOfCrittingGens = (rules: Rules, battle: Battle, start: number): string => outcome(battle, start, rules.generation !== 2);

function structure(rules: Rules, name: string, board: Battle, clicks: Clicks) {
  const before = liveState(board);
  const median = treeOf(board, clicks);
  const seed = treeOf(board, clicks, { representative: 'seed' });
  expect(liveState(board), `${name}: the live board`).toBe(before);
  expect(median.ok, `${name}: a cell falls back only on the plays cap`).toBe(seed.ok);
  if (!median.ok || !seed.ok) {
    expect(median.ok ? 'none' : median.reason, `${name}: the reason`).toBe('cap');
    count(name, 0, true);
    return null;
  }
  count(name, median.leaves.length, false);
  expect(total(median.leaves), `${name}: the shares`).toBeCloseTo(1, 9);
  const a = sharesBy(median.leaves, leaf => outcomeOfCrittingGens(rules, leaf.battle, leaf.logStart));
  const b = sharesBy(seed.leaves, leaf => outcomeOfCrittingGens(rules, leaf.battle, leaf.logStart));
  expect([...a.keys()].sort(), `${name}: the classes`).toEqual([...b.keys()].sort());
  for (const [key, share] of a) expect(b.get(key), `${name}: ${key.slice(-40)}`).toBeCloseTo(share, 9);
  if (seed.leaves.length === 1) {
    const battle = turnOf(board, clicks).fork();
    playClicks(battle, clicks);
    expect(stableLog(seed.leaves[0].battle), `${name}: a cell without a chance die`).toBe(stableLog(battle));
  }
  return median.leaves;
}

function against(rules: Rules, name: string, board: Battle, clicks: Clicks): void {
  const leaves = structure(rules, name, board, clicks);
  if (!leaves || leaves.some(leaf => leaf.unnamed > 0)) return;
  const light = (battle: Battle, start: number): string => lightOutcome(battle, start, rules.generation !== 2);
  const shares = sharesBy(leaves, leaf => light(leaf.battle, leaf.logStart));
  expect(disagreement(shares, rolloutsOf(board, clicks, ROLLOUTS, light), ROLLOUTS), `${name} against ${ROLLOUTS} rollouts`).toEqual([]);
}

const firstPerValue = (moves: DexMove[], value: (move: DexMove) => unknown): DexMove[] => {
  const seen = new Set<unknown>();
  return moves.filter(move => {
    const key = value(move);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

describe.each(SWEEP_CASES)('the dice tree over every move: $name', ({ rules, mode, name }) => {
  const { moves } = sweepMoves(rules, playable);
  test.each(moves.map(move => [move.id, move] as const))('%s', (_id, move) => {
    const board = sweepBoard(rules, move.id, mode, SEED);
    const clicks = sweepClicks(mode, move.target);
    if (!clicksAccepted(board, clicks)) return;
    structure(rules, `${name} ${move.id}`, board, clicks);
  });
});

describe.each(SWEEP_CASES)('the dice tree against rollouts, by die kind: $name', ({ rules, mode, name }) => {
  const dex = dexOfRules(rules);
  const { moves } = sweepMoves(rules, playable, true, true);
  const single = (move: DexMove): boolean => !dataOf(move).multihit;
  const accuracies = firstPerValue(moves.filter(move => typeof move.accuracy === 'number' && move.accuracy < 100 && !dataOf(move).secondary && single(move)), move => move.accuracy);
  const secondaries = firstPerValue(moves.filter(move => dataOf(move).secondary?.chance !== undefined && move.accuracy === 100 && single(move)), move => dataOf(move).secondary!.chance);
  const hits = firstPerValue(moves.filter(move => dataOf(move).multihit !== undefined && move.accuracy === 100 && !dataOf(move).secondary), move => JSON.stringify(dataOf(move).multihit));

  const rows: [string, DexMove[]][] = [['accuracy', accuracies], ['secondary', secondaries], ['hit count', hits]];
  describe.each(rows)('%s', (kind, list) => {
    if (list.length === 0) test('no such move in this rule set', () => expect(dex.gen).toBeGreaterThan(0));
    test.each(sweepSelection(list, 'seeds').map(move => [move.id, move] as const))('%s', (_id, move) => {
      const board = sweepBoard(rules, move.id, mode, SEED);
      const clicks = sweepClicks(mode, move.target);
      if (!clicksAccepted(board, clicks)) return;
      against(rules, `${name} ${kind} ${move.id}`, board, clicks);
    });
  });

  const stages = [['tackle', false], ['slash', false], ['tackle', true], ['slash', true]] as const;
  test.each(sweepSelection(stages, 'seeds').map(([move, focus]) => [`${move}${focus ? ' with Focus Energy' : ''}`, move, focus] as const))('crit stage of %s', (_label, move, focus) => {
    if (!dex.moves.get(move).exists || (focus && rules.generation < 3)) return;
    const board = outfitBoard(rules, mode, { species: 'Snorlax', moves: [move] }, { species: 'Vaporeon' });
    if (focus) monOf(board, 'p1a').addVolatile('focusenergy');
    against(rules, `${name} crit ${move} ${focus}`, board, sweepClicks(mode, 'normal'));
  });
});

describe.each(SWEEP_CASES)('the dice tree against rollouts, status checks and procs: $name', ({ rules, mode, name }) => {
  const checks = CHECKS.filter(check => rules.generation >= check.from);
  test.each(sweepSelection(checks.flatMap(check => CHECK_MOVES.map(move => [check.id, move, check] as const)), 'rows'))('%s, %s', (id, moveId, check) => {
    const move = dexOfRules(rules).moves.get(moveId);
    if (!move.exists || move.gen > rules.generation) return;
    const board = sweepBoard(rules, moveId, mode, SEED, false, 'Snorlax');
    check.start(board);
    const clicks = sweepClicks(mode, move.target);
    if (!clicksAccepted(board, clicks)) return;
    against(rules, `${name} ${id} ${moveId}`, board, clicks);
  });

  const stalls = sweepMoves(rules, move => !!(move as unknown as { stallingMove?: boolean }).stallingMove, false).moves;
  test.each(sweepSelection(stalls, 'seeds').map(move => [move.id, move] as const))('the second use of %s', (_id, move) => {
    const board = outfitBoard(rules, mode, { species: 'Snorlax', moves: [move.id, 'splash'] }, { species: 'Vaporeon' });
    const clicks = sweepClicks(mode, move.target);
    if (!clicksAccepted(board, clicks)) return;
    playClicks(board, clicks);
    if (board.ended || !clicksAccepted(board, clicks)) return;
    against(rules, `${name} stall ${move.id}`, board, clicks);
  });

  test.each(sweepSelection(PROCS.filter(proc => present(rules, proc.kind, proc.id)), 'seeds').map(proc => [proc.id, proc] as const))('proc %s', (_id, proc) => {
    const board = procBoard(rules, mode, proc);
    against(rules, `${name} proc ${labelOf(rules, proc.kind, proc.id)}`, board, sweepClicks(mode, 'normal'));
  });
});

describe.each(SWEEP_CASES.filter(entry => entry.rules.generation >= 3))('the damage roll classes: $name', ({ rules, mode, name }) => {
  const shape = genShape(rules.generation).roll;
  const scenes = [{ id: 'a physical move', move: 'strength' }, { id: 'a special move', move: 'thunderbolt' }, { id: 'a move with a high crit stage', move: 'slash' }];

  test.each(scenes.map(scene => [scene.id, scene.move] as const))('%s knocks out by exactly the steps that reach the target\'s hp', (_id, move) => {
    const clicks = sweepClicks(mode, 'normal');
    const board = sweepBoard(rules, move, mode, SEED);
    const steps = Array.from({ length: shape.steps }, (_, step) => step);
    const damageOf = (crit: boolean, step: number) => {
      const { battle, report } = forcedOn(board, clicks, [{ name: dieOf(move, 'p2a', 'crit'), result: { happens: crit } }, { name: dieOf(move, 'p2a', 'damage-roll'), result: { step } }]);
      const target = monOf(battle, 'p2a');
      return { damage: target.maxhp - target.hp, chance: report.forced[0].chance };
    };
    const plain = steps.map(step => damageOf(false, step).damage);
    const crits = steps.map(step => damageOf(true, step).damage);
    const chance = damageOf(true, 0).chance!;
    const hp = plain[Math.floor((shape.steps - 1) / 2)];
    monOf(board, 'p2a').hp = hp;
    const knockedOut = ((1 - chance) * plain.filter(damage => damage >= hp).length + chance * crits.filter(damage => damage >= hp).length) / shape.steps;
    const leaves = structure(rules, `${name} ${move} knock-out`, board, clicks);
    expect(leaves).not.toBeNull();
    expect(sharesBy(leaves!, leaf => `${monOf(leaf.battle, 'p2a').fainted}`).get('true') ?? 0).toBeCloseTo(knockedOut, 9);
  });
});

describe.each(SWEEP_CASES)('the facts of a body change with damage in runs: $name', ({ rules, mode, name }) => {
  const shape = genShape(rules.generation).roll;
  const rows = [['strength', 'Sitrus Berry'], ['thunderbolt', ''], ['strength', 'Focus Sash']];

  test.each(rows)('%s into a body with %s', (move, item) => {
    const board = outfitBoard(rules, mode, { species: 'Snorlax', moves: [move] }, { species: 'Vaporeon', item });
    const target = monOf(board, 'p2a');
    if (item && !target.item) return;
    const clicks = sweepClicks(mode, 'normal');
    const played = (step: number) => forcedOn(board, clicks, [{ name: dieOf(move, 'p2a', 'damage-roll'), result: { step } }]).battle;
    const damage = monOf(played(Math.floor((shape.steps - 1) / 2)), 'p2a');
    const threshold = damage.maxhp - damage.hp;
    if (item === 'Focus Sash') target.maxhp = target.hp = threshold;
    else target.hp = threshold + (item ? Math.floor(target.maxhp / 2) : 0);
    const facts = Array.from({ length: shape.steps }, (_, step) => boardFacts(played(step)));
    const changes = facts.filter((fact, step) => step > 0 && fact !== facts[step - 1]).length;
    expect(new Set(facts).size, `${name} ${move} into ${item}: every facts value forms one run`).toBe(changes + 1);
  });
});
