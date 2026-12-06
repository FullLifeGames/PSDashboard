import type { Battle } from '@pkmn/sim';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { mergeLeaves } from '../src/dice/cell-tree';
import { genShape } from '../src/dice/recognize';
import { boardFacts } from '../src/endgame/board-facts';
import { serializeBattleStable } from '../src/forward/serialize';
import { loadSimMods } from '../src/forward/sim-mods';
import { boardOf, CHAMPIONS, clicksOf, PIKACHU, playClicks, RULES, stableLog, type Mode, type Rules } from './dice-fixtures';
import { dieOf, forcedOn, monOf, outfitBoard } from './dice-sweep-support';
import { chancesCalled, liveState, turnOf } from './flip-turn-support';
import { critCount, leavesOf, moverOrder, sharesBy, total, treeOf, type Clicks } from './cell-tree-support';

await loadSimMods('gen9championsou');

const GEN9 = RULES[8];
const MODES: Mode[] = ['singles', 'doubles'];
const clicksFor = (mode: Mode, aimed = true): Clicks => (mode === 'singles' ? { p1: 'move 1', p2: 'move 1' } : { p1: `move 1${aimed ? ' 1' : ''}, move 1`, p2: 'move 1, move 1' });

function boardFor(rules: Rules, mode: Mode, move: string, setup?: (battle: Battle) => void, extra: { species?: string; item?: string; foeItem?: string; foe?: string } = {}): Battle {
  const board = outfitBoard(rules, mode, { species: extra.species ?? 'Pikachu', moves: [move], item: extra.item }, { species: extra.foe ?? 'Vaporeon', item: extra.foeItem });
  setup?.(board);
  return board;
}

const naturalOf = (board: Battle, clicks: Clicks): Battle => {
  const battle = turnOf(board, clicks).fork();
  playClicks(battle, clicks);
  return battle;
};

const damageOf = (board: Battle, clicks: Clicks, move: string, crit: boolean, step: number): number => {
  const { battle } = forcedOn(board, clicks, [
    { name: dieOf(move, 'p2a', 'crit'), result: { happens: crit } }, { name: dieOf(move, 'p2a', 'damage-roll'), result: { step } },
  ]);
  const target = monOf(battle, 'p2a');
  return target.maxhp - target.hp;
};

describe.each(MODES)('the dice tree of one cell, %s', mode => {
  const clicks = clicksFor(mode);

  test.each(['seed', 'median'] as const)('a cell without a chance die gives one leaf that is the seed\'s play (%s)', representative => {
    // The sim logs the wall-clock second of every turn: the leaf's play and the natural play can read different ones.
    let second = 1_700_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => (second += 1000));
    onTestFinished(() => clock.mockRestore());
    const board = boardFor(GEN9, mode, 'splash', undefined, { foe: 'Chansey' });
    const clicks = clicksFor(mode, false);
    const before = liveState(board);
    const tree = treeOf(board, clicks, { representative });
    expect(tree.ok && tree.leaves).toHaveLength(1);
    const leaf = tree.ok ? tree.leaves[0] : null!;
    const natural = naturalOf(board, clicks);
    expect(leaf.share).toBe(1);
    expect(stableLog(leaf.battle)).toBe(stableLog(natural));
    expect(serializeBattleStable(leaf.battle)).toBe(serializeBattleStable(natural));
    expect(leaf.battle.prng.getSeed()).toEqual(natural.prng.getSeed());
    expect(tree.ok && tree.plays).toBe(1);
    expect(liveState(board), 'the live board').toBe(before);
  });

  test('a roll that decides nothing keeps the seed\'s step in seed mode and the median step in median mode', () => {
    const board = boardFor(GEN9, mode, 'wickedblow');
    const [seeded] = leavesOf(board, clicks, { representative: 'seed' });
    expect(stableLog(seeded.battle)).toBe(stableLog(naturalOf(board, clicks)));
    const leaves = leavesOf(board, clicks, { representative: 'median' });
    const median = Math.floor((genShape(9).roll.steps - 1) / 2);
    const target = monOf(leaves[0].battle, 'p2a');
    expect(leaves).toHaveLength(1);
    expect(target.maxhp - target.hp).toBe(damageOf(board, clicks, 'wickedblow', false, median));
  });

  test('the natural answer of a die takes its parent\'s play: one chance die costs two plays', () => {
    const board = boardFor(GEN9, mode, 'willowisp');
    const tree = treeOf(board, clicks);
    const leaves = tree.ok ? tree.leaves : [];
    expect(leaves.map(leaf => leaf.share).sort()).toEqual([0.15, 0.85].map(share => expect.closeTo(share, 12)));
    expect(tree.plays).toBe(2);
    const natural = stableLog(naturalOf(board, clicks));
    expect(leaves.filter(leaf => stableLog(leaf.battle) === natural)).toHaveLength(1);
  });

  test('a crit is its own child and rolls that decide nothing stay on the median step', () => {
    const board = boardFor(GEN9, mode, 'tackle');
    const [crit] = chancesCalled(board, clicks).filter(entry => entry.denominator === 24).map(entry => entry.chance);
    const leaves = leavesOf(board, clicks);
    const byCrit = sharesBy(leaves, leaf => `crit ${critCount(leaf.battle, leaf.logStart)}`);
    expect(leaves).toHaveLength(2);
    expect(byCrit.get('crit 1')).toBeCloseTo(crit, 12);
    expect(byCrit.get('crit 0')).toBeCloseTo(1 - crit, 12);
    const median = Math.floor((genShape(9).roll.steps - 1) / 2);
    for (const leaf of leaves) {
      const target = monOf(leaf.battle, 'p2a');
      expect(target.maxhp - target.hp, `crit ${critCount(leaf.battle, leaf.logStart)}`).toBe(damageOf(board, clicks, 'tackle', critCount(leaf.battle, leaf.logStart) === 1, median));
    }
  });

  test('a leaf says its roll stood in for steps that leave different HP: a hit that leaves the target up does, a knock-out and a move without a roll do not', () => {
    expect(leavesOf(boardFor(GEN9, mode, 'wickedblow'), clicks).every(leaf => leaf.rolled)).toBe(true);
    const board = boardFor(GEN9, mode, 'tackle');
    monOf(board, 'p2a').hp = damageOf(board, clicks, 'tackle', true, genShape(9).roll.steps - 3);
    const leaves = leavesOf(board, clicks);
    expect(leaves.some(leaf => monOf(leaf.battle, 'p2a').fainted)).toBe(true);
    for (const leaf of leaves) expect(leaf.rolled, `target down ${monOf(leaf.battle, 'p2a').fainted}`).toBe(!monOf(leaf.battle, 'p2a').fainted);
    expect(leavesOf(boardFor(GEN9, mode, 'splash', undefined, { foe: 'Chansey' }), clicksFor(mode, false)).some(leaf => leaf.rolled)).toBe(false);
  });

  test('a crit with one of the top three rolls knocks the target out in 1 of 128', () => {
    const board = boardFor(GEN9, mode, 'tackle');
    const top = genShape(9).roll.steps - 1;
    const hp = damageOf(board, clicks, 'tackle', true, top - 2);
    expect(damageOf(board, clicks, 'tackle', false, top), 'the plain top roll leaves the target up').toBeLessThan(hp);
    monOf(board, 'p2a').hp = hp;
    const leaves = leavesOf(board, clicks);
    const knockedOut = sharesBy(leaves, leaf => `out ${monOf(leaf.battle, 'p2a').fainted}`);
    expect(knockedOut.get('out true')).toBeCloseTo(1 / 128, 12);
    expect(knockedOut.get('out false')).toBeCloseTo(127 / 128, 12);
    expect(leaves).toHaveLength(3);
    expect(total(leaves)).toBeCloseTo(1, 12);
  });

  test('with the damage roll held, a knock-out that rests on the roll gives one leaf per crit branch and plays no roll probe', () => {
    const board = boardFor(GEN9, mode, 'tackle');
    const steps = genShape(9).roll.steps;
    monOf(board, 'p2a').hp = damageOf(board, clicks, 'tackle', true, steps - 3);
    const open = treeOf(board, clicks);
    const held = treeOf(board, clicks, { holdRolls: true });
    expect(open.ok && open.leaves, 'the roll splits the crit branch in two without the hold').toHaveLength(3);
    expect(held.ok && held.leaves).toHaveLength(2);
    expect(held.ok && held.plays, 'one play per leaf').toBe(2);
    expect(held.plays).toBeLessThan(open.plays);
    const leaves = held.ok ? held.leaves : [];
    const median = Math.floor((steps - 1) / 2);
    for (const leaf of leaves) {
      const crit = critCount(leaf.battle, leaf.logStart) > 0;
      expect(monOf(leaf.battle, 'p2a').maxhp - monOf(leaf.battle, 'p2a').hp, `crit ${crit}`).toBe(damageOf(board, clicks, 'tackle', crit, median));
      expect(monOf(leaf.battle, 'p2a').fainted).toBe(false);
    }
    expect(sharesBy(leaves, leaf => `crit ${critCount(leaf.battle, leaf.logStart)}`).get('crit 1')).toBeCloseTo(1 / 24, 12);
    expect(total(leaves)).toBeCloseTo(1, 12);
  });

  test('a Sitrus Berry threshold splits the roll in two classes by the steps that eat the berry', () => {
    const board = boardFor(GEN9, mode, 'wickedblow', undefined, { foeItem: 'Sitrus Berry' });
    const steps = genShape(9).roll.steps;
    const target = monOf(board, 'p2a');
    const half = Math.floor(target.maxhp / 2);
    const damages = Array.from({ length: steps }, (_, step) => damageOf(board, clicks, 'wickedblow', false, step));
    const threshold = damages[Math.floor((steps - 1) / 2)];
    target.hp = half + threshold;
    const eaten = damages.filter(damage => damage >= threshold).length;
    const leaves = leavesOf(board, clicks);
    const byBerry = sharesBy(leaves, leaf => `berry ${monOf(leaf.battle, 'p2a').item === ''}`);
    expect(leaves).toHaveLength(2);
    expect(byBerry.get('berry true')).toBeCloseTo(eaten / steps, 12);
  });

  test('a top roll that knocks the foe out before its own crit is drawn leaves the shares exact', () => {
    const scene = { id: 'a foe that answers', a: PIKACHU(['wickedblow']), t: { species: 'Vaporeon', moves: ['tackle'] }, tMove: true };
    const board = boardOf(GEN9, scene, mode, '1,2,3,4')!;
    const both = clicksOf(scene, mode);
    const steps = genShape(9).roll.steps;
    const hp = damageOf(board, both, 'wickedblow', false, steps - 4);
    monOf(board, 'p2a').hp = hp;
    const tree = treeOf(board, both);
    expect(tree.ok).toBe(true);
    const leaves = tree.ok ? tree.leaves : [];
    expect(sharesBy(leaves, leaf => `${monOf(leaf.battle, 'p2a').fainted}`).get('true')).toBeCloseTo(4 / steps, 12);
    expect(total(leaves)).toBeCloseTo(1, 12);
  });

  test('a multi-hit move\'s crits are one die per hit', () => {
    const board = boardFor(GEN9, mode, 'doublekick');
    const [crit] = chancesCalled(board, clicks).filter(entry => entry.denominator === 24).map(entry => entry.chance);
    const byCrits = sharesBy(leavesOf(board, clicks), leaf => `crits ${critCount(leaf.battle, leaf.logStart)}`);
    expect(byCrits.get('crits 0')).toBeCloseTo((1 - crit) ** 2, 12);
    expect(byCrits.get('crits 1')).toBeCloseTo(2 * crit * (1 - crit), 12);
    expect(byCrits.get('crits 2')).toBeCloseTo(crit ** 2, 12);
  });

  test('a hit count splits by its draw\'s items: twenty of them, seven each of 2 and 3 hits and three each of 4 and 5', () => {
    const board = boardFor(GEN9, mode, 'bulletseed');
    const tree = treeOf(board, clicks, { maxPlays: 1000 });
    expect(tree.ok).toBe(true);
    const leaves = tree.ok ? tree.leaves : [];
    const hits = sharesBy(leaves, leaf => `hits ${leaf.battle.log.slice(leaf.logStart).find(line => line.startsWith('|-hitcount|'))?.split('|')[3]}`);
    for (const [count, share] of [[2, 0.35], [3, 0.35], [4, 0.15], [5, 0.15]]) expect(hits.get(`hits ${count}`), `${count} hits`).toBeCloseTo(share, 12);
    expect(total(leaves)).toBeCloseTo(1, 12);
  });

  test('a speed tie splits in the two orders at one half', () => {
    const board = outfitBoard(GEN9, mode, { species: 'Pikachu', moves: ['splash'] }, { species: 'Pikachu' });
    const orders = sharesBy(leavesOf(board, clicksFor(mode, false)), leaf => moverOrder(leaf.battle, leaf.logStart));
    expect([...orders.values()].sort()).toEqual([expect.closeTo(0.5, 12), expect.closeTo(0.5, 12)]);
  });

  test('the plays cap gives the cell back with the reason', () => {
    const board = boardFor(GEN9, mode, 'willowisp');
    expect(treeOf(board, clicks).ok, 'the default cap holds the cell').toBe(true);
    expect(treeOf(board, clicks, { maxPlays: 1 })).toMatchObject({ ok: false, reason: 'cap' });
  });

  test('a cell whose first play draws more dice than the cap allows stops after one play', () => {
    const board = boardFor(GEN9, mode, 'flamethrower');
    expect(treeOf(board, clicks, { maxPlays: 3, estimate: true })).toMatchObject({ ok: false, reason: 'cap', plays: 1 });
    expect(treeOf(board, clicks, { maxPlays: 100, estimate: true }).ok).toBe(true);
  });

  test('merged leaves say their roll stood in when any member did', () => {
    const [crit, plain] = leavesOf(boardFor(GEN9, mode, 'tackle'), clicks);
    expect(mergeLeaves([{ ...crit, rolled: false }, { ...plain, rolled: true }], boardFacts)[0].rolled).toBe(true);
    expect(mergeLeaves([{ ...crit, rolled: true }, { ...plain, rolled: false }], boardFacts)[0].rolled).toBe(true);
    expect(mergeLeaves([{ ...crit, rolled: false }, { ...plain, rolled: false }], boardFacts)[0].rolled).toBe(false);
  });

  test('leaves merged by board facts sum to one and keep the heaviest leaf', () => {
    const leaves = leavesOf(boardFor(GEN9, mode, 'tackle'), clicks);
    const merged = mergeLeaves(leaves, boardFacts);
    expect(merged).toHaveLength(1);
    expect(merged[0].share).toBeCloseTo(1, 12);
    expect(merged[0].merged).toBe(2);
    expect(critCount(merged[0].battle, merged[0].logStart), 'the heaviest leaf has no crit').toBe(0);
  });
});

test('a draw that no die names stays on the seed and the leaf says so: Gen 2 Tri Attack picks its status unnamed', () => {
  const board = boardFor(RULES[1], 'singles', 'triattack');
  const leaves = leavesOf(board, clicksFor('singles'));
  expect(leaves.some(leaf => leaf.unnamed > 0)).toBe(true);
  expect(leavesOf(boardFor(GEN9, 'singles', 'tackle'), clicksFor('singles')).every(leaf => leaf.unnamed === 0)).toBe(true);
});

describe.each(MODES)('the dice tree of a freeze, %s', mode => {
  const thaws = (rules: Rules): string => {
    const board = boardFor(rules, mode, 'icebeam');
    const clicks = clicksFor(mode);
    const leaves = leavesOf(board, clicks);
    const byDice = sharesBy(leaves, leaf => leaf.path.filter(step => /:secondary:|:status-check:/.test(step)).join(' '));
    return [...byDice.values()].sort((a, b) => a - b).map(share => share.toFixed(4)).join(', ');
  };

  test('Ice Beam\'s freeze then the thaw in the same turn splits 0.9, 0.02, 0.08', () => {
    expect(thaws(GEN9)).toBe('0.0200, 0.0800, 0.9000');
  });

  test('the Champions thaw splits 0.025, 0.075', () => {
    expect(thaws(CHAMPIONS)).toBe('0.0250, 0.0750, 0.9000');
  });
});
