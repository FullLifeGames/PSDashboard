import { describe, expect, test } from 'vitest';
import { luckPath } from '../src/endgame/win-paths/luck';
import { WinMeter } from '../src/endgame/win-paths/budget';
import { dieKey } from '../src/dice/types';
import type { EvalLine } from '../src/types';
import { fingerprint } from './power-oracle';
import { set } from './move-oracle';
import { mon, playLine, REQUEST, serializedBoard, won, type Board, playLineOn } from './win-paths-support';
import { searchPosition } from '../src/search/position';
import { mistakeStep } from '../src/endgame/win-paths/mistake';
import { strongerStep } from '../src/endgame/win-paths/stronger';
import { WIN_STEPS, winPaths } from '../src/endgame/win-paths/index';
import type { WinStep } from '../src/endgame/win-paths/types';
import { readFileSync } from 'node:fs';
import type { ReplayData } from '@fulllifegames/replay-core';
import { loadSimMods } from '../src/forward/sim-mods';
import { serializeLiveBattle } from '../src/serialize';
import { reconstruct } from './arrival-turn';
import { playTurnWith } from '../src/dice/likeliest';
import { playOf } from '../src/endgame/win-paths/luck-path';
import type { Battle } from '@pkmn/sim';

const COIN: Board = {
  format: 'gen9customgame',
  p1: [mon('Snorlax', ['High Jump Kick'])],
  p2: [mon('Pikachu', ['Hydro Pump'])],
  prepare: battle => { battle.sides[0].pokemon[0].hp = 1; battle.sides[1].pokemon[0].hp = 1; },
};

const TWO_TURNS: Board = {
  format: 'gen9customgame',
  p1: [mon('Snorlax', ['Seismic Toss'])],
  p2: [mon('Pikachu', ['Hydro Pump'])],
  prepare: battle => { battle.sides[0].pokemon[0].hp = 1; battle.sides[1].pokemon[0].hp = 100; },
};

const diceOf = (line: EvalLine) => line.steps.flatMap(step => step.dice);
const named = (line: EvalLine, kind: string) => diceOf(line).filter(entry => entry.die.name.kind === kind);

describe('the luck step, singles', () => {
  test('(a) a win that needs the foe\'s 80 percent move to miss and the own 90 percent move to hit pins those two dice', async () => {
    const { serialized } = await serializedBoard(COIN);
    const step = luckPath(serialized, REQUEST('p1'));
    expect(step.status).toBe('found');
    expect(step.chance).toBeCloseTo(0.2 * 0.9, 12);
    const accuracy = named(step.line!, 'accuracy');
    expect(accuracy.map(entry => [entry.die.name.slot, 'happens' in entry.die.result && entry.die.result.happens])).toEqual([['p2a', false], ['p1a', true]]);
    expect(accuracy.map(entry => entry.chance)).toEqual([expect.closeTo(0.2, 12), expect.closeTo(0.9, 12)]);
    expect(step.line!.steps).toHaveLength(1);
    expect(step.spent.cells).toBeGreaterThan(0);
    expect(step.spent.turns).toBeGreaterThan(0);
  }, 60_000);

  test('(a) the same board for the other side: the faster side wins at its likeliest dice, so the path is its 80 percent hit', async () => {
    const { serialized } = await serializedBoard(COIN);
    const step = luckPath(serialized, REQUEST('p2'));
    expect(step.status).toBe('found');
    expect(step.chance).toBeCloseTo(0.8, 12);
  }, 60_000);

  test('(b) a path of two turns: the foe misses twice, the own fixed hit lands twice', async () => {
    const { serialized } = await serializedBoard(TWO_TURNS);
    const step = luckPath(serialized, REQUEST('p1'));
    expect(step.status).toBe('found');
    expect(step.chance).toBeCloseTo(0.2 * 0.2, 12);
    expect(step.line!.steps).toHaveLength(2);
    for (const entry of step.line!.steps) expect(entry.dice.map(item => [item.die.name.kind, 'happens' in item.die.result && item.die.result.happens])).toEqual([['accuracy', false]]);
  }, 60_000);

  test('(e) none: four fixed hits are needed and the path may take three turns', async () => {
    const board: Board = { ...TWO_TURNS, prepare: battle => { battle.sides[0].pokemon[0].hp = 1000; battle.sides[1].pokemon[0].hp = 200; } };
    const { serialized } = await serializedBoard({ ...board, p2: [mon('Pikachu', ['Splash'])] });
    const step = luckPath(serialized, REQUEST('p1'));
    expect(step).toMatchObject({ kind: 'luck', status: 'none' });
    expect(step.line).toBeUndefined();
    const four = luckPath(serialized, REQUEST('p1', { turns: 4 }));
    expect(four.status).toBe('found');
    expect(four.chance).toBe(1);
    expect(four.line!.steps).toHaveLength(4);
  }, 60_000);

  test('(f) a budget the search cannot finish in stops it at the cap and says so', async () => {
    const { serialized } = await serializedBoard(TWO_TURNS);
    const meter = new WinMeter({ turns: 2 });
    const step = luckPath(serialized, REQUEST('p1'), meter);
    expect(step.status).toBe('stopped');
    expect(step.line).toBeUndefined();
    expect(step.spent.turns).toBeGreaterThanOrEqual(2);
    expect(step.spent.turns).toBeLessThanOrEqual(2 + 12);
  }, 60_000);

  test('(f) a floor above the path leaves nothing to search', async () => {
    const { serialized } = await serializedBoard(TWO_TURNS);
    expect(luckPath(serialized, REQUEST('p1', { floor: 0.05 })).status).toBe('none');
    expect(luckPath(serialized, REQUEST('p1', { floor: 0.039 })).status).toBe('found');
  }, 60_000);

  test('(g) the live battle stays as it was, two runs agree', async () => {
    const { runtime, serialized } = await serializedBoard(COIN);
    const battle = runtime.battleStream.battle!;
    const before = fingerprint(battle, battle.sides.flatMap(side => side.pokemon), 'highjumpkick');
    const one = luckPath(serialized, REQUEST('p1'));
    const two = luckPath(serialized, REQUEST('p1'));
    expect(fingerprint(battle, battle.sides.flatMap(side => side.pokemon), 'highjumpkick')).toBe(before);
    expect(JSON.stringify(two)).toBe(JSON.stringify(one));
  }, 60_000);

  test('(h) the line plays through the branch engine to the win under two seeds', async () => {
    for (const [board, side] of [[COIN, 'p1'], [TWO_TURNS, 'p1']] as const) {
      const { serialized } = await serializedBoard(board);
      const step = luckPath(serialized, REQUEST(side));
      expect(step.status).toBe('found');
      for (const seed of ['1,2,3,4', '905,17,333,4096']) {
        const end = await playLine(board, step.line!, seed);
        expect(won(end, side), `${seed}: ${side} wins`).toBe(true);
      }
    }
  }, 120_000);
});

describe('the luck step, a speed tie', () => {
  const TIE: Board = {
    format: 'gen9customgame',
    p1: [mon('Pikachu', ['Tackle'])],
    p2: [mon('Pikachu', ['Tackle'])],
    prepare: battle => { battle.sides[0].pokemon[0].hp = 1; battle.sides[1].pokemon[0].hp = 1; },
  };

  test.each(['p1', 'p2'] as const)('(d) %s wins on the tie\'s half, and the line pins the order', async side => {
    const { serialized } = await serializedBoard(TIE);
    const step = luckPath(serialized, REQUEST(side));
    expect(step.status).toBe('found');
    // Tackle never misses and no roll spares a 1 HP body: only the speed tie prices.
    expect(step.chance).toBeCloseTo(0.5, 12);
    const tie = named(step.line!, 'speed-tie');
    expect(tie).toHaveLength(1);
    expect(tie[0].die.result).toEqual({ first: `${side}a` });
    for (const seed of ['1,2,3,4', '905,17,333,4096']) expect(won(await playLine(TIE, step.line!, seed), side)).toBe(true);
  }, 60_000);
});

describe('the luck step names the duration draws its path leaves to the seed', () => {
  const TRAP: Board = {
    format: 'gen6customgame',
    p1: [mon('Heatran', ['Magma Storm'])],
    p2: [mon('Snorlax', ['Splash'])],
    prepare: battle => { battle.sides[1].pokemon[0].hp = 170; },
  };

  test('a win through a partial trap reads "partiallytrapped turns" on the step\'s line, not an unnamed draw', async () => {
    const { serialized } = await serializedBoard(TRAP);
    const step = luckPath(serialized, REQUEST('p1', { turns: 4 }));
    expect(step.status).toBe('found');
    expect(step.line!.steps.length).toBeGreaterThan(1);
    expect(step.line!.unforced).toEqual(['partiallytrapped turns']);
  }, 120_000);
});

describe('the luck step, doubles (2 v 2 bodies: the engine fixture builder cannot start a doubles game with one body)', () => {
  const DOUBLES: Board = {
    format: 'gen9doublescustomgame',
    p1: [mon('Pikachu', ['Earthquake']), mon('Pidgeot', ['Splash'])],
    p2: [mon('Pikachu', ['Splash']), mon('Pikachu', ['Splash'])],
  };

  test('(c) a crit that alone knocks the second foe out is the crit die with the chance of its draw', async () => {
    const probe = await serializedBoard(DOUBLES);
    const { playTurnWith } = await import('../src/dice/likeliest');
    const { playOf } = await import('../src/endgame/win-paths/luck-path');
    const battle = probe.runtime.battleStream.battle!;
    const play = playOf({ choice: 'move 1, move 1', label: 'x' }, { choice: 'move 1, move 1', label: 'y' });
    const turn = playTurnWith(battle, play, []);
    const roll = turn.dice.find(entry => entry.die.name.kind === 'damage-roll' && entry.die.name.targetSlot === 'p2b')!;
    const high = playTurnWith(battle, play, [{ die: { name: roll.die.name, result: { step: 15 } } }]);
    const target = high.battle.sides[1].pokemon[1];
    const damage = battle.sides[1].pokemon[1].hp - target.hp;
    expect(damage).toBeGreaterThan(0);
    const board: Board = { ...DOUBLES, prepare: b => { b.sides[1].pokemon[0].hp = 1; b.sides[1].pokemon[1].hp = damage + 1; } };
    const { serialized } = await serializedBoard(board);
    const step = luckPath(serialized, REQUEST('p1', { turns: 1 }));
    expect(step.status).toBe('found');
    const crits = named(step.line!, 'crit').filter(entry => 'happens' in entry.die.result && entry.die.result.happens);
    expect(crits).toHaveLength(1);
    expect(crits[0].die.name.targetSlot).toBe('p2b');
    expect(crits[0].chance).toBeCloseTo(1 / 24, 12);
    // 1/24 is the Gen 9 crit chance: the crit alone prices the path.
    expect(step.chance).toBeCloseTo(1 / 24, 12);
    expect(new Set(diceOf(step.line!).map(entry => dieKey(entry.die.name))).size).toBe(diceOf(step.line!).length);
    for (const seed of ['1,2,3,4', '905,17,333,4096']) expect(won(await playLine(board, step.line!, seed), 'p1')).toBe(true);
  }, 120_000);
});

describe('the luck step prices a die that decides a later turn', () => {
  const hpForOneCrit = async (board: Board, choices: [string, string], later: string, target: { side: 0 | 1; index: number; slot: string }): Promise<number> => {
    const { runtime } = await serializedBoard(board);
    const live = runtime.battleStream.battle!;
    const hit = (from: Battle, step: number, crit: boolean, second = false) => {
      const play = playOf({ choice: choices[0], label: 'x' }, { choice: second ? later : choices[1], label: 'y' });
      const forced = playTurnWith(from, play, []).dice.filter(entry => entry.die.name.targetSlot === target.slot).flatMap(entry => {
        if (entry.die.name.kind === 'damage-roll') return [{ die: { name: entry.die.name, result: { step } } }];
        return entry.die.name.kind === 'crit' ? [{ die: { name: entry.die.name, result: { happens: crit } } }] : [];
      });
      const turn = playTurnWith(from, play, forced);
      return { battle: turn.battle, damage: from.sides[target.side].pokemon[target.index].hp - turn.battle.sides[target.side].pokemon[target.index].hp };
    };
    const plainHigh = hit(live, 15, false);
    const hp = plainHigh.damage + hit(plainHigh.battle, 15, false, true).damage + 1;
    const critLow = hit(live, 0, true).damage + hit(hit(live, 0, false).battle, 0, false, true).damage;
    expect(hp).toBeLessThanOrEqual(critLow);
    expect(hp).toBeLessThanOrEqual(live.sides[target.side].pokemon[target.index].maxhp);
    return hp;
  };

  const crit = (step: { line?: EvalLine }) => named(step.line!, 'crit').filter(entry => 'happens' in entry.die.result && entry.die.result.happens);

  test('singles: a crit that knocks nobody out but that the second turn needs is priced at its 1 in 24, not at 1', async () => {
    const board: Board = { format: 'gen9customgame', p1: [mon('Snorlax', ['Tackle'])], p2: [mon('Slowpoke', ['Splash'])] };
    const hp = await hpForOneCrit(board, ['move 1', 'move 1'], 'move 1', { side: 1, index: 0, slot: 'p2a' });
    const sized: Board = { ...board, prepare: battle => { battle.sides[1].pokemon[0].hp = hp; } };
    const { serialized } = await serializedBoard(sized);
    const step = luckPath(serialized, REQUEST('p1', { turns: 2 }));
    expect(step.status).toBe('found');
    expect(crit(step)).toHaveLength(1);
    expect(step.chance).toBeCloseTo(1 / 24, 12);
    for (const seed of ['1,2,3,4', '905,17,333,4096']) expect(won(await playLine(sized, step.line!, seed), 'p1')).toBe(true);
  }, 120_000);

  test('doubles: the same crit on the second foe, while the first foe falls to its burn', async () => {
    const board: Board = {
      format: 'gen9doublescustomgame',
      p1: [mon('Snorlax', ['Earthquake']), mon('Pidgeot', ['Splash'])],
      p2: [mon('Swellow', ['Splash']), mon('Slowpoke', ['Splash'])],
      prepare: battle => { battle.sides[1].pokemon[0].hp = 1; battle.sides[1].pokemon[0].setStatus('brn'); },
    };
    const hp = await hpForOneCrit(board, ['move 1, move 1', 'move 1, move 1'], 'move 1', { side: 1, index: 1, slot: 'p2b' });
    const sized: Board = { ...board, prepare: battle => { board.prepare!(battle); battle.sides[1].pokemon[1].hp = hp; } };
    const { serialized } = await serializedBoard(sized);
    const step = luckPath(serialized, REQUEST('p1', { turns: 2 }));
    expect(step.status).toBe('found');
    expect(crit(step)).toHaveLength(1);
    expect(crit(step)[0].die.name.targetSlot).toBe('p2b');
    expect(step.chance).toBeCloseTo(1 / 24, 12);
    for (const seed of ['1,2,3,4', '905,17,333,4096']) expect(won(await playLine(sized, step.line!, seed), 'p1')).toBe(true);
  }, 120_000);

  test('singles: a crit on a foe that falls either way does not cost the path anything', async () => {
    const board: Board = {
      format: 'gen9customgame',
      p1: [mon('Snorlax', ['Tackle'])],
      p2: [mon('Slowpoke', ['Splash']), mon('Slowpoke', ['Splash'])],
      prepare: battle => { battle.sides[1].pokemon[0].hp = 1; battle.sides[1].pokemon[1].hp = 1; },
    };
    const { serialized } = await serializedBoard(board);
    const step = luckPath(serialized, REQUEST('p1', { turns: 2 }));
    expect(step.status).toBe('found');
    expect(step.line!.steps.length).toBeGreaterThan(2);
    expect(step.chance).toBeCloseTo(1, 12);
    for (const seed of ['1,2,3,4', '905,17,333,4096']) expect(won(await playLine(board, step.line!, seed), 'p1')).toBe(true);
  }, 120_000);

  test('doubles: a crit on a first foe that falls either way does not cost the path anything', async () => {
    const board: Board = {
      format: 'gen9doublescustomgame',
      p1: [mon('Snorlax', ['Earthquake']), mon('Pidgeot', ['Splash'])],
      p2: [mon('Pikachu', ['Splash']), mon('Slowpoke', ['Splash'])],
      prepare: battle => { battle.sides[1].pokemon[0].hp = 1; },
    };
    const hp = await hpForOneCrit(board, ['move 1, move 1', 'move 1, move 1'], 'move 1', { side: 1, index: 1, slot: 'p2b' });
    const sized: Board = { ...board, prepare: battle => { board.prepare!(battle); battle.sides[1].pokemon[1].hp = hp; } };
    const { serialized } = await serializedBoard(sized);
    const step = luckPath(serialized, REQUEST('p1', { turns: 2 }));
    expect(step.status).toBe('found');
    expect(step.chance).toBeCloseTo(1 / 24, 12);
    for (const seed of ['1,2,3,4', '905,17,333,4096']) expect(won(await playLine(sized, step.line!, seed), 'p1')).toBe(true);
  }, 120_000);
});

describe('the luck step prices a damage roll that decides a later turn', () => {
  type Choices = [string, string];
  const playsOf = (choices: Choices) => playOf({ choice: choices[0], label: 'x' }, { choice: choices[1], label: 'y' });
  const liveOf = async (board: Board) => (await serializedBoard(board)).runtime.battleStream.battle!;
  const seatOf = (battle: Battle, slot: string) => battle.sides[Number(slot[1]) - 1].pokemon['ab'.indexOf(slot[2])];

  /** What each of the sixteen rolls of `slot` takes from `target` in one turn, the other dice at their likeliest. */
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
    // The foe's two hits without a crit (23 in 24 each) and no full paralysis on the turn between them (9 in 10).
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
    // The foe's Drill Peck without a crit on both turns.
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
    // Each table holds the turn's whole loss, so the other foe's middle hit comes off once.
    const turn = first.flatMap(a => second.map(b => a + b - first[8]));
    const hp = first[8] + Math.max(first[15], second[15]) + 1;
    const step = await pathOf({ ...board, prepare: battle => { board.prepare!(battle); seatOf(battle, 'p1a').hp = hp; seatOf(battle, 'p2a').hp = quake[15] + 1; seatOf(battle, 'p2b').hp = other[15] + 1; } }, 2);
    // Six hits without a crit (23 in 24 each) change who faints.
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
    // Each table holds the other ally's middle hit, so one turn of middle hits comes off each pair.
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
    // The foe falls to its burn after a high enough hit; Double-Edge's recoil fells the striker above that first.
    const board: Board = { ...base, prepare: battle => { base.prepare!(battle); battle.sides[1].pokemon[0].hp = hits[15] + 1; battle.sides[0].pokemon[0].hp = Math.round(hits[12] * 0.33); } };
    const sized = await liveOf(board);
    const roll = playTurnWith(sized, playsOf(choices), []).dice.find(entry => entry.die.name.kind === 'damage-roll')!;
    const wins = Array.from({ length: 16 }, (_, step) => won(playTurnWith(sized, playsOf(choices), [{ die: { name: roll.die.name, result: { step } } }]).battle, 'p1'));
    expect([wins[0], wins[8], wins[15]]).toEqual([false, true, false]);
    const step = await pathOf(board, 1);
    expect(step.chance).toBeCloseTo(wins.filter(Boolean).length / 16, 12);
  }, 120_000);
});

describe('the luck step takes the winning paths in the order of their counted chances', () => {
  // p1 moves first on a tied turn at its likeliest; Seismic Toss takes 50 and Tackle's rolls decide the rest.
  const GAMES = [
    { game: 'singles', format: 'gen9customgame', partners: [], choices: ['move 1', 'move 1'] },
    { game: 'doubles', format: 'gen9doublescustomgame', partners: ['Pidgeot'], choices: ['move 1 1, move 1', 'move 1 1, move 1'] },
  ] as const;

  /** `p2` needs `hits` Seismic Tosses; its HP outlasts `hits` Tackles at all rolls but the highest ones. */
  async function tied(game: typeof GAMES[number], hits: number) {
    const board: Board = {
      format: game.format,
      p1: [mon('Pikachu', ['Tackle']), ...game.partners.map(name => mon(name, ['Splash']))],
      p2: [mon('Pikachu', ['Seismic Toss'], { ability: 'Shell Armor' }), ...game.partners.map(name => mon(name, ['Splash']))],
      prepare: battle => {
        for (const side of [0, 1]) {
          const partner = battle.sides[side].pokemon[1];
          if (!partner) continue;
          partner.hp = 1;
          partner.setStatus('brn');
        }
      },
    };
    const live = (await serializedBoard(board)).runtime.battleStream.battle!;
    const play = playOf({ choice: game.choices[0], label: 'x' }, { choice: game.choices[1], label: 'y' });
    const roll = playTurnWith(live, play, []).dice.find(entry => entry.die.name.kind === 'damage-roll')!;
    const taken = Array.from({ length: 16 }, (_, step) => live.sides[1].pokemon[0].hp - playTurnWith(live, play, [{ die: { name: roll.die.name, result: { step } } }]).battle.sides[1].pokemon[0].hp);
    const hp = (hits - 1) * taken[8] + taken[15] + 1;
    const own = 50 * (hits - 1) + 1;
    const sized: Board = { ...board, prepare: battle => { board.prepare!(battle); battle.sides[0].pokemon[0].hp = own; battle.sides[1].pokemon[0].hp = hp; } };
    const sums = Array.from({ length: hits }, () => taken).reduce((all, next) => all.flatMap(a => next.map(b => a + b)), [0]);
    return { board: sized, share: sums.filter(dealt => dealt < hp).length / sums.length, serialized: (await serializedBoard(sized)).serialized };
  }

  /** Who moves first on each turn of the line. */
  const order = (line: EvalLine) => named(line, 'speed-tie').filter(entry => entry.die.name.slot.endsWith('a')).map(entry => 'first' in entry.die.result && entry.die.result.first);

  test.each(GAMES)('$game: a path that reads lower once its rolls are counted gives way to the sure one behind it', async game => {
    const { serialized, share } = await tied(game, 2);
    expect(share).toBeLessThan(1);
    const step = luckPath(serialized, REQUEST('p2', { turns: 2 }));
    expect(step.status).toBe('found');
    // Only the last turn's tie changes who faints; with p2 first there no roll matters.
    expect(step.chance).toBeCloseTo(0.5, 12);
    expect(order(step.line!)[1]).toBe('p2a');
  }, 120_000);

  test.each(GAMES)('$game: a budget that ends with a winning path in the queue finds it at its counted chance', async game => {
    const { serialized, share } = await tied(game, 2);
    // The root's turn takes three of the four turns: the second turn is played, nothing behind it.
    const step = luckPath(serialized, REQUEST('p2', { turns: 2 }), new WinMeter({ turns: 4 }));
    expect(step.status).toBe('found');
    expect(step.chance).toBeCloseTo(0.5 * share, 12);
  }, 120_000);

  test.each(GAMES)('$game: a step that has counted its turns up shows the best counted path', async game => {
    const { serialized, share } = await tied(game, 3);
    const meter = new WinMeter({ turns: 10_000 });
    const step = luckPath(serialized, REQUEST('p2'), meter);
    expect(step.status).toBe('found');
    expect(order(step.line!)[2]).toBe('p1a');
    // Two ties matter; the sure path behind it, worth a quarter, is not counted any more.
    expect(Math.abs(step.chance! - 0.25 * share)).toBeLessThan(0.005);
    expect(step.spent.turns).toBeGreaterThanOrEqual(170);
    expect(step.spent.turns).toBeLessThan(1_000);
  }, 200_000);
});

const DOUBLES: Board = {
  format: 'gen9doublescustomgame',
  p1: [mon('Pikachu', ['Splash', 'Earthquake']), mon('Pidgeot', ['Splash'])],
  p2: [mon('Pikachu', ['Splash', 'Growl']), mon('Pikachu', ['Splash', 'Growl'])],
  prepare: battle => { battle.sides[1].pokemon[0].hp = 1; battle.sides[1].pokemon[1].hp = 1; },
};
const DOUBLES_ORDER = ['move splash, move splash', 'move earthquake, move splash'];


type Seen = { reading: true; step: WinStep['kind']; percent: number } | { reading: false; step: WinStep['kind'] };

function withReadings(serialized: string, request: ReturnType<typeof REQUEST>) {
  const seen: Seen[] = [];
  const result = winPaths(serialized, request, step => seen.push({ reading: false, step: step.kind }), WIN_STEPS, meter => seen.push({ reading: true, ...meter }));
  return { seen, result };
}

function expectOrderedReadings(seen: Seen[], kinds: WinStep['kind'][]) {
  const steps = seen.filter(entry => !entry.reading).map(entry => entry.step);
  expect(steps).toEqual(kinds);
  let from = 0;
  for (const kind of kinds) {
    const end = seen.findIndex((entry, index) => index >= from && !entry.reading);
    const percents = seen.slice(from, end).map(entry => (entry.reading ? entry.percent : NaN));
    expect(seen.slice(from, end).every(entry => entry.reading && entry.step === kind), `${kind}: every reading before its step names it`).toBe(true);
    expect(percents[0], `${kind}: the first reading names the step at 0`).toBe(0);
    for (let index = 1; index < percents.length; index++) expect(percents[index], `${kind}: the readings rise`).toBeGreaterThan(percents[index - 1]);
    expect(Math.max(...percents), `${kind}: below 100`).toBeLessThanOrEqual(99);
    from = end + 1;
  }
  return seen.filter(entry => entry.reading) as Extract<Seen, { reading: true }>[];
}

describe('the win-paths job', () => {
  test('the steps come in their ruled order, each reported when it is done', async () => {
    const { serialized } = await serializedBoard(COIN);
    const log: string[] = [];
    const runners = WIN_STEPS.map(runner => ({ ...runner, run: (...args: Parameters<typeof runner.run>) => { log.push(`run ${runner.kind}`); return runner.run(...args); } }));
    const result = winPaths(serialized, REQUEST('p1', { turn: 7, rootOrder: ['move highjumpkick'] }), step => log.push(`step ${step.kind} ${step.status}`), runners);
    expect(WIN_STEPS.map(runner => runner.kind)).toEqual(['stronger', 'luck', 'mistake']);
    expect(result.steps.map(step => step.kind)).toEqual(['stronger', 'luck', 'mistake']);
    expect(log).toEqual(['run stronger', 'step stronger found', 'run luck', 'step luck found', 'run mistake', 'step mistake none']);
    expect(result.side).toBe('p1');
    expect(result.turn).toBe(7);
  }, 240_000);

  test('each step has a meter of its own: the job spends what the step alone spends', async () => {
    const { serialized } = await serializedBoard(COIN);
    const request = REQUEST('p1', { rootOrder: ['move highjumpkick'] });
    const result = winPaths(serialized, request);
    expect(result.steps[0]).toEqual(strongerStep(serialized, request));
    expect(result.steps[1]).toEqual(luckPath(serialized, request));
    expect(result.steps[2]).toEqual(mistakeStep(serialized, request));
  }, 240_000);

  test('the third step is the mistake step: an opponent with one choice has no slip to make', async () => {
    const { serialized } = await serializedBoard(COIN);
    const third = winPaths(serialized, REQUEST('p1')).steps[2];
    expect(third).toMatchObject({ kind: 'mistake', status: 'none' });
    expect(third.line).toBeUndefined();
  }, 240_000);

  test('a step reads its work against its limit: 0 at its start, rising, below 100, all before its result, the result unchanged', async () => {
    const { serialized } = await serializedBoard(COIN);
    const request = REQUEST('p1', { rootOrder: ['move highjumpkick'] });
    const { seen, result } = withReadings(serialized, request);
    expectOrderedReadings(seen, ['stronger', 'luck', 'mistake']);
    expect(result).toEqual(winPaths(serialized, request));
  }, 240_000);

  test('a step that stops at its small limit reads 90 or more and never 100', async () => {
    const { serialized } = await serializedBoard(COIN);
    const request = REQUEST('p1', { rootOrder: ['move highjumpkick'], budget: { cells: 20, turns: 2 } });
    const { seen, result } = withReadings(serialized, request);
    const readings = expectOrderedReadings(seen, ['stronger', 'luck', 'mistake']);
    const stopped = result.steps.filter(step => step.status === 'stopped').map(step => step.kind);
    expect(stopped.length, 'a limit this small stops a step').toBeGreaterThan(0);
    for (const kind of stopped) expect(Math.max(...readings.filter(entry => entry.step === kind).map(entry => entry.percent))).toBeGreaterThanOrEqual(90);
  }, 240_000);

  test('proof mode runs the stronger step alone and streams that one step', async () => {
    const { serialized } = await serializedBoard(COIN);
    const request = REQUEST('p1', { rootOrder: ['move highjumpkick'], proof: {} });
    const seen: string[] = [];
    const result = winPaths(serialized, request, step => seen.push(step.kind));
    expect(seen).toEqual(['stronger']);
    expect(result.steps).toEqual([strongerStep(serialized, request)]);
    expect(result.steps[0].status).toBe('found');
  }, 240_000);

  test('a step that throws leaves the others: it reads failed with the message, the rest run', async () => {
    const { serialized } = await serializedBoard(COIN);
    const seen: WinStep[] = [];
    const runners = WIN_STEPS.map(runner => runner.kind === 'stronger' ? { ...runner, run: () => { throw new Error('the prover broke'); } } : runner);
    const result = winPaths(serialized, REQUEST('p1'), step => seen.push(step), runners);
    expect(result.steps.map(step => step.status)).toEqual(['failed', 'found', 'none']);
    expect(result.steps[0]).toMatchObject({ kind: 'stronger', error: 'the prover broke', spent: { cells: 0, turns: 0 } });
    expect(seen).toEqual(result.steps);
  }, 240_000);

  test('a search result is equal with and without a job between two runs of it', async () => {
    const { serialized } = await serializedBoard(COIN);
    const settings = { depth: 1 as const, samples: 1, mode: 'matrix' as const, ruleset: 'standard' as const, tera: false };
    const before = JSON.stringify(searchPosition(serialized, settings));
    winPaths(serialized, REQUEST('p1', { rootOrder: ['move highjumpkick'] }));
    expect(JSON.stringify(searchPosition(serialized, settings))).toBe(before);
  }, 240_000);

  test('the job leaves the serialized position as it was (a string it only reads)', async () => {
    const { serialized } = await serializedBoard(COIN);
    const copy = `${serialized}`;
    winPaths(serialized, REQUEST('p1'));
    expect(serialized).toBe(copy);
  }, 240_000);
});

describe('the win-paths job, doubles', () => {
  test('the same readings: 0 first, rising, below 100, at least one inside a step', async () => {
    const { serialized } = await serializedBoard(DOUBLES);
    const request = REQUEST('p1', { rootOrder: DOUBLES_ORDER, played: DOUBLES_ORDER[0] });
    const { seen, result } = withReadings(serialized, request);
    const readings = expectOrderedReadings(seen, ['stronger', 'luck', 'mistake']);
    expect(readings.some(entry => entry.percent > 0), 'a step moves the bar before it ends').toBe(true);
    expect(result).toEqual(winPaths(serialized, request));
  }, 240_000);

  test('the same order and the same lines: the stronger step finds nothing above the played pair, luck reports its own meter', async () => {
    const { serialized } = await serializedBoard(DOUBLES);
    const seen: string[] = [];
    const result = winPaths(serialized, REQUEST('p1', { rootOrder: DOUBLES_ORDER, played: DOUBLES_ORDER[0] }), step => seen.push(step.kind));
    expect(seen).toEqual(['stronger', 'luck', 'mistake']);
    const stronger = result.steps[0];
    expect(stronger.status).toBe('none');
    expect(stronger.line).toBeUndefined();
    expect(result.steps[1]).toEqual(luckPath(serialized, REQUEST('p1', { rootOrder: DOUBLES_ORDER, played: DOUBLES_ORDER[0] })));
    expect(result.steps[2]).toEqual(mistakeStep(serialized, REQUEST('p1', { rootOrder: DOUBLES_ORDER, played: DOUBLES_ORDER[0] })));
  }, 240_000);

  test('proof mode runs the stronger step alone and streams that one step', async () => {
    const { serialized } = await serializedBoard(DOUBLES);
    const request = REQUEST('p1', { rootOrder: DOUBLES_ORDER, played: DOUBLES_ORDER[1], proof: {} });
    const seen: string[] = [];
    const result = winPaths(serialized, request, step => seen.push(step.kind));
    expect(seen).toEqual(['stronger']);
    expect(result.steps).toEqual([strongerStep(serialized, request)]);
    expect(result.steps[0]).toMatchObject({ status: 'found', played: 1 });
  }, 240_000);
});

await loadSimMods('gen9championsou');

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../../test/e2e-feedback/fixtures/${name}.json`, import.meta.url), 'utf-8')) as ReplayData;

const SCENES = [
  { id: '649664 t23, devin (singles)', name: 'smogtours-gen6ou-649664', turn: 23, side: 'p2', ruleset: 'standard' },
  { id: 'Champions VGC 2695803506 t10, juacox300 (doubles 1 v 1)', name: 'gen9championsvgc2026regmc-2695803506', turn: 10, side: 'p2', ruleset: 'champions', champions: true },
] as const;

const shownDice = (line: EvalLine): string[] => line.steps.flatMap(step => step.dice.filter(entry => entry.shown).map(entry => {
  const result = entry.die.result;
  const text = 'happens' in result ? (result.happens ? 'happens' : 'does not happen') : JSON.stringify(result);
  return `${entry.die.name.kind} ${text} (${Math.round((entry.chance ?? 1) * 1000) / 10} %)`;
}));

async function run(scene: typeof SCENES[number]) {
  const rebuild = () => reconstruct(('champions' in scene ? 'champions/' : '') + scene.name, scene.turn, fixture(scene.name));
  const { runtime } = await rebuild();
  const serialized = serializeLiveBattle(runtime.battleStream.battle!);
  const ranking = searchPosition(serialized, { depth: 1, samples: 1, mode: 'matrix', ruleset: scene.ruleset, tera: true });
  const first = { p1: ranking.perSide.p1[0].choice, p2: ranking.perSide.p2[0].choice };
  const step = luckPath(serialized, REQUEST(scene.side, { first, ruleset: scene.ruleset, tera: true }));
  return { step, rebuild };
}

describe('the luck step on the corpus', () => {
  test('649664 t23: devin wins when the shown dice go his way, and the line replays to the win', async () => {
    const { step, rebuild } = await run(SCENES[0]);
    expect(step.status).toBe('found');
    const line = step.line!;
    const dice = shownDice(line);
    console.info(`649664 t23 for devin: ${line.steps.map(entry => `${entry.p1.label} / ${entry.p2.label}`).join(' > ')} · ${dice.join(' · ')} · this sequence: ${Math.round((step.chance ?? 0) * 1000) / 10} %`);
    expect(line.steps.at(-1)!.p2.label).toBe('High Jump Kick');
    const last = line.steps.at(-1)!.dice;
    const accuracies = last.filter(entry => entry.die.name.kind === 'accuracy');
    expect(accuracies.map(entry => entry.die.name.slot)).toEqual(['p1a', 'p2a']);
    expect(accuracies.map(entry => ('happens' in entry.die.result ? entry.die.result.happens : null))).toEqual([false, true]);
    // Hydro Pump's 80 percent and High Jump Kick's 90 percent are the Gen 6 Dex's
    expect(accuracies[0].chance).toBeCloseTo(0.2, 9);
    expect(accuracies[1].chance).toBeCloseTo(0.9, 9);
    expect(step.chance).toBeGreaterThan(0);
    expect(step.chance).toBeLessThanOrEqual(0.2 * 0.9 + 1e-12);
    expect(step.spent.cells).toBeLessThan(600);
    expect(won((await playLineOn((await rebuild()).runtime, line)), 'p2')).toBe(true);
  }, 300_000);

  test('Champions VGC 2695803506 t10: both sides on their first choice leave juacox300 a second Protect that holds 1 time in 3, then Sucker Punch before Heat Wave, inside the budget', async () => {
    const { step } = await run(SCENES[1]);
    expect(step.status).toBe('found');
    expect(step.chance).toBeCloseTo(1 / 3, 9);
    expect(step.line!.steps.at(-1)!.p2.label).toBe('Sucker Punch');
    expect(shownDice(step.line!)).toEqual(['stalling happens (33.3 %)']);
    expect(step.spent.cells).toBeLessThan(600);
    expect(step.spent.turns).toBeLessThan(400);
  }, 300_000);
});
