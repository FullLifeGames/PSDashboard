import { describe, expect, test } from 'vitest';
import { playTurnWith } from '../src/dice/likeliest';
import { luckPath } from '../src/endgame/win-paths/luck';
import { playOf } from '../src/endgame/win-paths/luck-path';
import { evenValues, rollShare } from '../src/endgame/win-paths/roll-share';
import type { Battle } from '@pkmn/sim';
import { set } from './move-oracle';
import { mon, REQUEST, serializedBoard, won, type Board } from './win-paths-support';

describe('a path\'s damage rolls are counted over all its turns', () => {
  type Choices = [string, string];
  const playsOf = (choices: Choices) => playOf({ choice: choices[0], label: 'x' }, { choice: choices[1], label: 'y' });
  const liveOf = async (board: Board) => (await serializedBoard(board)).runtime.battleStream.battle!;
  const seatOf = (battle: Battle, slot: string) => battle.sides[Number(slot[1]) - 1].pokemon['ab'.indexOf(slot[2])];

  function table(live: Battle, choices: Choices, slot: string, target: string): number[] {
    const roll = playTurnWith(live, playsOf(choices), []).dice.find(entry => entry.die.name.kind === 'damage-roll' && entry.die.name.slot === slot && entry.die.name.targetSlot === target)!;
    return Array.from({ length: 16 }, (_, step) => {
      const after = playTurnWith(live, playsOf(choices), [{ die: { name: roll.die.name, result: { step } } }]).battle;
      return seatOf(live, target).hp - seatOf(after, target).hp;
    });
  }

  const sums = (...tables: number[][]): number[] => tables.reduce((all, next) => all.flatMap(a => next.map(b => a + b)), [0]);
  const shareOf = (values: number[], wins: (value: number) => boolean): number => values.filter(wins).length / values.length;
  const fallsToBurn = (battle: Battle, slot: string) => { seatOf(battle, slot).hp = 1; seatOf(battle, slot).setStatus('brn'); };

  async function pathOf(board: Board, turns: number, first?: Choices) {
    const { serialized } = await serializedBoard(board);
    const step = luckPath(serialized, REQUEST('p1', { turns, ...(first ? { first: { p1: first[0], p2: first[1] } } : {}) }));
    expect(step.status).toBe('found');
    expect(step.line!.steps).toHaveLength(turns);
    return step;
  }

  test('singles: the first of the foe\'s two hits counts at its own roll, not at the middle one', async () => {
    const base: Board = { format: 'gen9customgame', p1: [mon('Snorlax', ['Seismic Toss'])], p2: [mon('Pikachu', ['Thunder Shock'], { level: 100 })], prepare: battle => { battle.sides[1].pokemon[0].hp = 60; } };
    const hits = table(await liveOf(base), ['move 1', 'move 1'], 'p2a', 'p1a');
    const hp = hits[8] + hits[15] + 1;
    const step = await pathOf({ ...base, prepare: battle => { base.prepare!(battle); battle.sides[0].pokemon[0].hp = hp; } }, 2);
    expect(step.chance).toBeCloseTo((23 / 24) ** 2 * 0.9 * shareOf(sums(hits, hits), taken => taken < hp), 12);
  }, 120_000);

  test('doubles OU: both of the own hits and the foe\'s one are counted together', async () => {
    const board: Board = {
      format: 'gen9doublesou',
      p1: [set('Ursaluna-Bloodmoon', ['Vacuum Wave']), set('Pidgeot', ['Splash'])],
      p2: [set('Corviknight', ['Drill Peck']), set('Pidgeot', ['Splash'])],
      prepare: battle => { fallsToBurn(battle, 'p1b'); fallsToBurn(battle, 'p2b'); },
    };
    const choices: Choices = ['move 1 1, move 1', 'move 1 1, move 1'];
    const live = await liveOf(board);
    const own = table(live, choices, 'p1a', 'p2a');
    const foe = table(live, choices, 'p2a', 'p1a');
    const ownHp = own[8] + own[0];
    const foeHp = foe[8] + foe[15] + 1;
    const step = await pathOf({ ...board, prepare: battle => { board.prepare!(battle); seatOf(battle, 'p2a').hp = ownHp; seatOf(battle, 'p1a').hp = foeHp; } }, 2);
    const share = shareOf(sums(own, own), dealt => dealt >= ownHp) * shareOf(sums(foe), taken => taken < foeHp);
    expect(step.chance).toBeCloseTo((23 / 24) ** 2 * share, 12);
  }, 120_000);

  test('VGC: four rolls of two foes that no single one decides', async () => {
    const board: Board = {
      format: 'gen9vgc2025regi',
      p1: [mon('Snorlax', ['Earthquake']), mon('Pidgeot', ['Splash'])],
      p2: [mon('Dragapult', ['Quick Attack']), mon('Incineroar', ['Vine Whip'])],
      prepare: battle => { fallsToBurn(battle, 'p1b'); },
    };
    const choices: Choices = ['move 1, move 1', 'move 1 1, move 1 1'];
    const live = await liveOf(board);
    const [first, second] = [table(live, choices, 'p2a', 'p1a'), table(live, choices, 'p2b', 'p1a')];
    const [quake, other] = [table(live, choices, 'p1a', 'p2a'), table(live, choices, 'p1a', 'p2b')];
    const turn = first.flatMap(a => second.map(b => a + b - first[8]));
    const hp = first[8] + Math.max(first[15], second[15]) + 1;
    const step = await pathOf({ ...board, prepare: battle => { board.prepare!(battle); seatOf(battle, 'p1a').hp = hp; seatOf(battle, 'p2a').hp = quake[15] + 1; seatOf(battle, 'p2b').hp = other[15] + 1; } }, 2);
    expect(Math.abs(step.chance! - (23 / 24) ** 6 * shareOf(sums(turn, turn), taken => taken < hp))).toBeLessThan(0.01);
  }, 200_000);

  test('singles: a hit that already knocks out with 3 rolls in 16 costs the path nothing when the next one is sure', async () => {
    const base: Board = { format: 'gen9customgame', p1: [mon('Snorlax', ['Tackle'])], p2: [mon('Slowpoke', ['Splash'], { ability: 'Shell Armor' })] };
    const hits = table(await liveOf(base), ['move 1', 'move 1'], 'p1a', 'p2a');
    const hp = [...hits].sort((a, b) => a - b)[13];
    expect(shareOf(hits, dealt => dealt >= hp)).toBe(3 / 16);
    expect(2 * Math.min(...hits)).toBeGreaterThanOrEqual(hp);
    const step = await pathOf({ ...base, prepare: battle => { battle.sides[1].pokemon[0].hp = hp; } }, 2);
    expect(step.chance).toBeCloseTo(1, 12);
  }, 120_000);

  test('doubles: two allies whose rolls fail only when both are low cost the path those rolls', async () => {
    const board: Board = {
      format: 'gen9doublescustomgame',
      p1: [mon('Snorlax', ['Tackle']), mon('Snorlax', ['Tackle'])],
      p2: [mon('Slowpoke', ['Splash'], { ability: 'Shell Armor' }), mon('Pidgeot', ['Splash'])],
      prepare: battle => { fallsToBurn(battle, 'p2b'); },
    };
    const choices: Choices = ['move 1 1, move 1 1', 'move 1, move 1'];
    const live = await liveOf(board);
    const [left, right] = [table(live, choices, 'p1a', 'p2a'), table(live, choices, 'p1b', 'p2a')];
    const both = left.flatMap(a => right.map(b => a + b - right[8]));
    const hp = both[3 * 16 + 3] + 1;
    expect(Math.min(left[0], right[0])).toBeGreaterThanOrEqual(hp);
    const step = await pathOf({ ...board, prepare: battle => { board.prepare!(battle); seatOf(battle, 'p2a').hp = hp; } }, 1, choices);
    expect(step.chance).toBeLessThan(1);
    expect(Math.abs(step.chance! - shareOf(both, dealt => dealt >= hp))).toBeLessThan(0.01);
  }, 120_000);

  test('singles: a recoil hit that wins only with the rolls in the middle is counted roll by roll', async () => {
    const base: Board = { format: 'gen9customgame', p1: [mon('Snorlax', ['Double-Edge'])], p2: [mon('Snorlax', ['Splash'], { ability: 'Shell Armor' })], prepare: battle => { battle.sides[1].pokemon[0].setStatus('brn'); } };
    const choices: Choices = ['move 1', 'move 1'];
    const live = await liveOf(base);
    const burn = Math.floor(live.sides[1].pokemon[0].maxhp / 16);
    const hits = table(live, choices, 'p1a', 'p2a').map(taken => taken - burn);
    const board: Board = { ...base, prepare: battle => { base.prepare!(battle); battle.sides[1].pokemon[0].hp = hits[15] + 1; battle.sides[0].pokemon[0].hp = Math.round(hits[12] * 0.33); } };
    const sized = await liveOf(board);
    const roll = playTurnWith(sized, playsOf(choices), []).dice.find(entry => entry.die.name.kind === 'damage-roll')!;
    const wins = Array.from({ length: 16 }, (_, step) => won(playTurnWith(sized, playsOf(choices), [{ die: { name: roll.die.name, result: { step } } }]).battle, 'p1'));
    expect([wins[0], wins[8], wins[15]]).toEqual([false, true, false]);
    const step = await pathOf(board, 1);
    expect(step.chance).toBeCloseTo(wins.filter(Boolean).length / 16, 12);
  }, 120_000);

  test.each([[48, 16], [48, 39], [192, 16]])('no two of a turn\'s twelve rolls carry the same values at every one of %i points of %i steps', (points, steps) => {
    const values = Array.from({ length: points }, (_, point) => evenValues(point, points, 12, steps));
    expect(new Set(Array.from({ length: 12 }, (_, roll) => values.map(at => at[roll]).join())).size).toBe(12);
  });

  test('doubles: the fifth roll of a turn is not the first one again', async () => {
    const board: Board = {
      format: 'gen9doublescustomgame',
      p1: [mon('Jolteon', ['Dazzling Gleam']), mon('Starmie', ['Surf'])],
      p2: [mon('Snorlax', ['Splash']), mon('Snorlax', ['Splash'])],
    };
    const choices: Choices = ['move 1, move 1', 'move 1, move 1'];
    const live = await liveOf(board);
    const rolls = playTurnWith(live, playsOf(choices), []).dice.filter(entry => entry.die.name.kind === 'damage-roll');
    const hits = (foe: 'p2a' | 'p2b') => rolls.filter(entry => entry.die.name.targetSlot === foe).map(entry => table(live, choices, entry.die.name.slot, foe));
    const [left, right] = (['p2a', 'p2b'] as const).map(foe => {
      const [first, second] = hits(foe);
      return { turn: first.flatMap(a => second.map(b => a + b - first[8])), needed: 2 * first[8] - 4 };
    });
    const start = await liveOf({ ...board, prepare: battle => { seatOf(battle, 'p2a').hp = left.needed; seatOf(battle, 'p2b').hp = right.needed; } });
    const [p1, p2] = [{ choice: choices[0], label: 'x' }, { choice: choices[1], label: 'y' }];
    const one = playTurnWith(start, playsOf(choices), []);
    const two = playTurnWith(one.battle, playsOf(choices), []);
    const path = [{ start, p1, p2, turn: one, turnsDone: 1 }, { start: one.battle, p1, p2, turn: two, turnsDone: 2 }];
    const share = [left, right].reduce((product, foe) => product * shareOf(sums(foe.turn, foe.turn), dealt => dealt >= foe.needed), 1);
    expect(one.dice.filter(entry => entry.die.name.kind === 'damage-roll')).toHaveLength(5);
    expect(Math.abs(rollShare(path, 'p1', () => {}) - share)).toBeLessThan(0.03);
  }, 200_000);
});
