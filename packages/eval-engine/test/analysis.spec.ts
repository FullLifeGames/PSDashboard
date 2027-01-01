import { beforeAll, describe, expect, test } from 'vitest';
import { Battle, Dex } from '@pkmn/sim';
import { analyzeTurn, type GuessedSlot, type SideAnalysis, type AnalyzeTurnParams, type TurnAnalysis } from '../src/analysis';
import { summarizeTurn } from '../src/summary';
import { rankFromMatrix, toResult } from '../src/ranking/order';
import { loadSimMods } from '../src/forward/sim-mods';
import type { PlayedTurn } from '../src/played';
import type { EvalMatrix, EvalResult, RankedChoice } from '../src/types';
import type { TurnRolls } from '../src/dice-events';

const rowOf = (choice: string, label: string, ev: number): RankedChoice => ({ choice, label, worstCase: ev - 0.1, expected: ev, ev, punishedBy: 'Reply' });

type Cell = NonNullable<EvalMatrix['cells']>[number][number];
const SEEN: Cell = { visits: 20, verified: false };
const GUESS: Cell = { visits: 2, verified: false };
const PLAIN: Cell = { visits: 2, verified: false, plan: 'none' };
const ROLLED: Cell = { visits: 2, verified: false, plan: 'events', classes: [{ key: 'hit-nokill', weight: 0.6 }, { key: 'miss', weight: 0.4 }] };
const FAILED: Cell = { visits: 2, verified: false, plan: 'fail' };

interface Shape {
  p1Choices: string[]; p1Labels: string[]; p1Ev: number[];
  p2Choices: string[]; p2Labels: string[];
  values: number[][];
  played: PlayedTurn;
}

const doublesShape = (): Shape => ({
  p1Choices: ['move icywind, move protect', 'move tackle 1, move protect'],
  p1Labels: ['Icy Wind + Protect', 'Tackle→Incineroar + Protect'],
  p1Ev: [0.05, 0.10],
  p2Choices: ['move protect, move drainpunch 1', 'move rockslide, move ragefist 1'],
  p2Labels: ['Protect + Drain Punch→Incineroar', 'Rock Slide + Rage Fist→Incineroar'],
  values: [[-0.30, 0.20], [0.10, 0.10]],
  played: {
    p1: null, p2: null,
    p1Slots: [{ kind: 'move', name: 'Icy Wind', targetLoc: null }, { kind: 'move', name: 'Protect', targetLoc: null }],
    p2Slots: [{ kind: 'move', name: 'Protect', targetLoc: null }, { kind: 'move', name: 'Drain Punch', targetLoc: 1 }],
  },
});

const singlesShape = (): Shape => ({
  p1Choices: ['move ironhead', 'move earthpower'],
  p1Labels: ['Iron Head', 'Earth Power'],
  p1Ev: [0.05, 0.10],
  p2Choices: ['move seismictoss', 'switch 2'],
  p2Labels: ['Seismic Toss', '→ Clefable'],
  values: [[-0.25, 0.20], [0.10, 0.10]],
  played: { p1: { kind: 'move', name: 'Iron Head', tera: false }, p2: { kind: 'move', name: 'Seismic Toss', tera: false } },
});

const SHAPES: [string, () => Shape][] = [['doubles', doublesShape], ['singles', singlesShape]];

function readOf(make: () => Shape, cells?: Cell[][]): NonNullable<SideAnalysis['hindsightRead']> {
  const shape = make();
  const result: EvalResult = {
    score: 0.05, interval: 0.02, depthCompleted: 1,
    perSide: {
      p1: shape.p1Choices.map((choiceId, i) => rowOf(choiceId, shape.p1Labels[i], shape.p1Ev[i])).sort((a, b) => b.ev - a.ev),
      p2: shape.p2Choices.map((choiceId, j) => rowOf(choiceId, shape.p2Labels[j], -0.05 - j * 0.01)),
    },
    matrix: {
      p1Labels: shape.p1Labels, p2Labels: shape.p2Labels, p1Choices: shape.p1Choices, p2Choices: shape.p2Choices,
      values: shape.values,
      mixes: { p1: shape.p1Choices.map(() => 0.5), p2: shape.p2Choices.map(() => 0.5) },
      ...(cells ? { cells } : {}),
    },
  };
  const read = analyzeTurn({ turn: 6, result, played: shape.played, playedOutcome: 0, scoreBefore: 0.05, scoreAfter: 0.0 }).p1.hindsightRead;
  if (!read) throw new Error('the shape holds a read');
  return read;
}

const cellsOf = (bestAgainstClick: Cell, playedAgainstClick: Cell = SEEN): Cell[][] => [[playedAgainstClick, SEEN], [bestAgainstClick, SEEN]];

describe.each(SHAPES)('%s: a plain cell is no guess', (_name, make) => {
  test('the best row\'s cell the planner calls plain stands with 2 visits (red before: thin)', () => {
    const read = readOf(make, cellsOf(PLAIN));
    expect(read.thin).toBeUndefined();
    expect(read.shown).toBe(true);
    expect(read.line).toBeDefined();
  });

  test('a cell with a priced roll, a failed plan, or no plan answer is still a guess at 2 visits', () => {
    for (const guess of [ROLLED, FAILED, GUESS]) expect(readOf(make, cellsOf(guess)).thin).toBe(true);
  });

  test('a cell with visits or verified stands as before', () => {
    expect(readOf(make, cellsOf({ visits: 8, verified: false })).thin).toBeUndefined();
    expect(readOf(make, cellsOf({ visits: 2, verified: true })).thin).toBeUndefined();
    expect(readOf(make, cellsOf({ ...PLAIN, visits: 1 })).thin).toBeUndefined();
  });

  test('a plain cell no tree expanded is still a guess: it reads the root static, whatever the planner says', () => {
    expect(readOf(make, cellsOf({ ...PLAIN, visits: 0 })).thin).toBe(true);
  });
});

describe.each(SHAPES)('%s: the played row\'s cell gates the read too', (_name, make) => {
  test('a solid best cell with a guessed played cell leaves the read thin (red before: the read stood)', () => {
    const read = readOf(make, cellsOf(SEEN, GUESS));
    expect(read.thin).toBe(true);
    expect(read.shown).toBeUndefined();
    expect(read.response).toBe(make().p1Labels[1]);
  });

  test('a plain, a visited or a verified played cell stands', () => {
    for (const solid of [PLAIN, SEEN, { visits: 1, verified: true }]) {
      const read = readOf(make, cellsOf(SEEN, solid));
      expect(read.thin).toBeUndefined();
      expect(read.shown).toBe(true);
    }
  });

  test('a guess in either cell is a guess: the gate needs both', () => {
    expect(readOf(make, cellsOf(GUESS, GUESS)).thin).toBe(true);
    expect(readOf(make, cellsOf(PLAIN, ROLLED)).thin).toBe(true);
    expect(readOf(make, cellsOf(ROLLED, PLAIN)).thin).toBe(true);
    expect(readOf(make, cellsOf(PLAIN, PLAIN)).thin).toBeUndefined();
  });

  test('a result without cells (matrix mode, old cache) still passes', () => {
    expect(readOf(make).thin).toBeUndefined();
    expect(readOf(make).shown).toBe(true);
  });
});

const ranked = (choice: string, label: string, worstCase: number, expected: number, ev: number): RankedChoice =>
  ({ choice, label, worstCase, expected, ev, punishedBy: null });

const quiet: TurnRolls = { favored: { p1: false, p2: false }, hits: [] };
const rolled = (side: 'p1' | 'p2'): TurnRolls => ({ favored: { p1: side === 'p1', p2: side === 'p2' }, hits: [] });

// p1 view: best -0.1, played -0.1155 (regret 0.0155), safe floor -0.1307, window peak 0.2136.
function t19(side: 'p1' | 'p2', over: Partial<AnalyzeTurnParams> = {}, doubles = false) {
  const sign = side === 'p1' ? 1 : -1;
  const own = (value: number) => sign * value;
  const playedRow = doubles
    ? ranked('switch 3, move protect', '→ Weavile + Protect', -0.2, -0.12, -0.1155)
    : ranked('switch 3', '→ Weavile', -0.2, -0.12, -0.1155);
  const bestRow = ranked('move 1', 'Roost', -0.1307, -0.11, -0.1);
  const mine = [bestRow, playedRow];
  const foe = [ranked('move 1', 'Flare Blitz', 0.1, 0.1, 0.1)];
  const result: EvalResult = {
    score: own(-0.1753), interval: 0, depthCompleted: 2,
    perSide: side === 'p1' ? { p1: mine, p2: foe } : { p1: foe, p2: mine },
  };
  const weavile = { kind: 'switch' as const, name: 'Weavile', species: 'Weavile' };
  const protect = { kind: 'move' as const, name: 'Protect' };
  const flare = { kind: 'move' as const, name: 'Flare Blitz' };
  const mineAction = doubles ? { slots: [weavile, protect], raw: null } : { slots: undefined, raw: weavile };
  const played = side === 'p1'
    ? { p1: mineAction.raw, p2: flare, ...(mineAction.slots ? { p1Slots: mineAction.slots } : {}) }
    : { p1: flare, p2: mineAction.raw, ...(mineAction.slots ? { p2Slots: mineAction.slots } : {}) };
  return analyzeTurn({
    turn: 19, result, played,
    playedOutcome: own(-0.0927), futureOutcomes: [own(0.1764), own(0.2136)],
    scoreBefore: own(-0.1753), scoreAfter: own(0.0451),
    sacks: { [side]: { name: 'Weavile', species: 'Weavile', hpFraction: 63 / 281, healthy: true, hazard: true } },
    rolls: quiet,
    ...over,
  });
}

describe('the hazard sack reads the dice, not the gap between two searches', () => {
  for (const side of ['p1', 'p2'] as const) {
    for (const doubles of [false, true]) {
      const kind = doubles ? 'doubles' : 'singles';
      test(`${kind}, ${side}: no roll on the turn and a later root 0.138 better is still the hazard sack`, () => {
        const analysis = t19(side, {}, doubles);
        expect(analysis[side].regret).toBeCloseTo(0.0155, 4);
        expect(analysis[side].tier).toBeUndefined();
        expect(analysis[side].sacrifice).toMatchObject({ name: 'Weavile', hazard: true, verified: true });
      });

      test(`${kind}, ${side}: a roll in the side's favour on the turn earns no stamp`, () => {
        const analysis = t19(side, { rolls: rolled(side) }, doubles);
        expect(analysis[side].sacrifice).toBeUndefined();
      });

      test(`${kind}, ${side}: a roll for the opponent does not cost the stamp`, () => {
        const analysis = t19(side, { rolls: rolled(side === 'p1' ? 'p2' : 'p1') }, doubles);
        expect(analysis[side].sacrifice).toMatchObject({ hazard: true, verified: true });
      });
    }
  }

  test('without the turn\'s rolls the score test stays: a later root 0.138 above the pair earns no stamp', () => {
    expect(t19('p1', { rolls: undefined }).p1.sacrifice).toBeUndefined();
    expect(t19('p1', { rolls: undefined, scoreAfter: -0.0927 }).p1.sacrifice).toMatchObject({ hazard: true, verified: true });
  });
});

const choice = (choiceStr: string, label: string, worstCase: number): RankedChoice =>
  ({ choice: choiceStr, label, worstCase, expected: worstCase, ev: worstCase, punishedBy: 'Reply' });

test("the null guard reads the defender's Tera type from the other side", () => {
  const board: EvalResult = {
    score: 0.1, interval: 0, depthCompleted: 1,
    perSide: {
      p1: [choice('move shadowball', 'Shadow Ball', 0.2)],
      p2: [choice('move earthquake', 'Earthquake', -0.1)],
    },
  };
  const analysis = analyzeTurn({
    turn: 12,
    result: board,
    played: { p1: { kind: 'move', name: 'Shadow Ball', tera: false }, p2: { kind: 'move', name: 'Earthquake', tera: false } },
    playedOutcome: 0.0,
    scoreBefore: 0.1,
    scoreAfter: 0.1,
    actives: { p1: 'Gholdengo', p2: 'Snorlax', gen: 9, p1Tera: 'Flying', p2Tera: null },
  });
  expect(analysis.p2.bestNull?.reason).toBe('Gholdengo (Tera Flying) is immune to Ground-type moves');
  expect(analysis.p1.bestNull?.reason).toBe('Snorlax is immune to Ghost-type moves');
});

describe('doubles: the hindsight read of a side with a slot that fell before it moved', () => {
  const p1Choices = ['move icywind, move protect', 'move tackle 1, move protect', 'move icywind, move tackle 1'];
  const p1Labels = ['Icy Wind + Protect', 'Tackle→Incineroar + Protect', 'Icy Wind + Tackle→Incineroar'];
  const values = [[-0.30, 0.20], [0.40, 0.10], [0.00, 0.10]];
  const mark = { before: [], speedMoved: false, activations: [] };
  const readFor = (rows: number[], fell: boolean) => {
    const shape = doublesShape();
    const result: EvalResult = {
      score: 0.05, interval: 0.02, depthCompleted: 1,
      perSide: {
        p1: rows.map(i => rowOf(p1Choices[i], p1Labels[i], 0.10 - 0.05 * i)),
        p2: shape.p2Choices.map((choiceId, j) => rowOf(choiceId, shape.p2Labels[j], -0.05 - j * 0.01)),
      },
      matrix: {
        p1Labels: rows.map(i => p1Labels[i]), p2Labels: shape.p2Labels, p1Choices: rows.map(i => p1Choices[i]), p2Choices: shape.p2Choices,
        values: rows.map(i => values[i]),
        mixes: { p1: rows.map(() => 0.5), p2: shape.p2Choices.map(() => 0.5) },
      },
    };
    const played: PlayedTurn = { ...shape.played, p1Slots: [null, { kind: 'move', name: 'Protect', targetLoc: null }], ...(fell ? { fell: { p1: [mark, null] } } : {}) };
    return analyzeTurn({ turn: 6, result, played, playedOutcome: 0, scoreBefore: 0.05, scoreAfter: 0.0 }).p1.hindsightRead;
  };

  test('only rows that hold the stand-in at the fallen slot answer the click, and the response names the slot that moved', () => {
    expect(readFor([0, 1, 2], false)).toMatchObject({ response: 'Tackle→Incineroar + Protect', gain: 0.7 });
    const read = readFor([0, 1, 2], true);
    expect(read).toMatchObject({ response: 'Tackle→Incineroar', playedValue: -0.3 });
    expect(read?.gain).toBeCloseTo(0.3, 10);
  });

  test('a better row that differs only in the fallen slot is no read', () => {
    expect(readFor([0, 1], false)?.gain).toBeCloseTo(0.7, 10);
    expect(readFor([0, 1], true)).toBeUndefined();
  });
});

type TableRow = [choice: string, label: string, ownValues: number[], ownTrend?: number];
interface GradeTable {
  side: 'p1' | 'p2';
  rows: TableRow[];
  replies: [choice: string, label: string][];
  played: PlayedTurn;
  scoreBefore: number;
  gen: number;
  mod?: 'champions';
  guessed: GuessedSlot[];
}

const move = (name: string, targetLoc: number | null = null, pivotTarget?: string) =>
  ({ kind: 'move' as const, name, tera: false, targetLoc, ...(pivotTarget ? { pivotTarget } : {}) });

function resultOf({ side, rows, replies }: GradeTable): EvalResult {
  const own = rows.map(([choice, label]) => ({ choice, label }));
  const foe = replies.map(([choice, label]) => ({ choice, label }));
  const values = side === 'p1' ? rows.map(row => row[2]) : replies.map((_, j) => rows.map(row => -row[2][j]));
  const matrix = { p1Options: side === 'p1' ? own : foe, p2Options: side === 'p1' ? foe : own, values, ended: values.map(row => row.map(() => false)) };
  const result = toResult(rankFromMatrix(matrix, 0), 1);
  for (const option of result.perSide[side]) option.ev += rows.find(row => row[0] === option.choice)?.[3] ?? 0;
  result.perSide[side].sort((a, b) => b.ev - a.ev);
  return result;
}

function turnOf(table: GradeTable, guessed: GuessedSlot[] | null = table.guessed, more: Partial<AnalyzeTurnParams> = {}): TurnAnalysis {
  return analyzeTurn({
    turn: 1, result: resultOf(table), played: table.played, playedOutcome: null, scoreBefore: table.scoreBefore, scoreAfter: null,
    actives: { p1: null, p2: null, gen: table.gen, mod: table.mod },
    ...(guessed ? { guessedMoves: { p1: [], p2: [], [table.side]: guessed } } : {}), ...more,
  });
}

const gradeOf = (...args: Parameters<typeof turnOf>): SideAnalysis => turnOf(...args)[args[0].side];

const cardOf = (...args: Parameters<typeof turnOf>): string => summarizeTurn(turnOf(...args), ['BKC', 'Foe']);

const TORNADUS: GradeTable = {
  side: 'p1', gen: 6, scoreBefore: -0.019,
  rows: [
    ['move hiddenpower', 'Hidden Power Ice', [-1, -0.134, 0.01, 0.502]],
    ['move uturn', 'U-turn', [0.252, -0.177, 0.035, 0.107]],
    ['move knockoff', 'Knock Off', [-0.065, -0.134, 0.281, 0.621]],
    ['move hurricane', 'Hurricane', [0.1, 0.108, 0.4, 0.573]],
    ['switch 4', '→ Cofagrigus', [-0.069, -0.183, 0.156, -0.172]],
    ['switch 3', '→ Volcanion', [0.035, -0.302, 0.021, 0.185]],
  ],
  replies: [['move dragonclaw', 'Dragon Claw'], ['move dragondance', 'Dragon Dance'], ['move extremespeed', 'Extreme Speed'], ['move earthquake', 'Earthquake']],
  played: { p1: move('Hidden Power'), p2: move('Dragon Dance') },
  guessed: [{ slot: 0, species: 'Tornadus-Therian', moves: ['hurricane'] }],
};

const LANDORUS: GradeTable = {
  side: 'p2', gen: 6, scoreBefore: -0.456,
  rows: [
    ['move earthquake', 'Earthquake', [-0.072, 0.312, 0.713, 0.676, 0.521]],
    ['move stoneedge', 'Stone Edge', [0.369, 0.746, 0.513, 0.591, 0.505]],
    ['switch 2', '→ Klefki', [0.393, 0.421, 0.342, 0.358, 0.523]],
  ],
  replies: [['move hiddenpower', 'Hidden Power Ice'], ['move knockoff', 'Knock Off'], ['switch 6', '→ Lopunny-Mega'], ['switch 3', '→ Volcanion'], ['switch 4', '→ Weavile']],
  played: { p1: move('Hidden Power'), p2: move('Earthquake') },
  guessed: [{ slot: 0, species: 'Landorus-Therian', moves: ['stoneedge', 'uturn'] }],
};

const DOUBLES_OU: GradeTable = {
  side: 'p2', gen: 9, scoreBefore: 0.109,
  rows: [
    ['move uturn 1, move matchagotcha', 'U-turn→Sinistcha + Matcha Gotcha', [-0.216, -0.305, -0.317]],
    ['move uturn 1, move trickroom', 'U-turn→Sinistcha + Trick Room', [-0.177, -0.224, -0.071]],
    ['move rockslide, move shadowball 1', 'Rock Slide + Shadow Ball→Sinistcha', [-0.279, -0.163, -0.402]],
    ['move rockslide, move trickroom', 'Rock Slide + Trick Room', [0.031, 0.241, -0.133]],
  ],
  replies: [
    ['move trickroom, move scaleshot 1', 'Trick Room + Scale Shot→Landorus-Therian'],
    ['move shadowball 1, move scaleshot 1', 'Shadow Ball→Landorus-Therian + Scale Shot→Landorus-Therian'],
    ['switch 6, move extremespeed 1', '→ Chien-Pao + Extreme Speed→Landorus-Therian'],
  ],
  played: { p1: null, p2: null, p1Slots: [null, null], p2Slots: [move('Rock Slide', 2), move('Shadow Ball', 1)] },
  guessed: [
    { slot: 0, species: 'Landorus-Therian', moves: ['stompingtantrum', 'earthquake'] },
    { slot: 1, species: 'Sinistcha', moves: ['ragepowder', 'trickroom'] },
  ],
};

const CHAMPIONS_VGC: GradeTable = {
  side: 'p1', gen: 9, mod: 'champions', scoreBefore: -0.218,
  rows: [
    ['move flareblitz 1, move matchagotcha', 'Flare Blitz→Indeedee-F + Matcha Gotcha', [-0.302, -0.388, -0.401, -0.063]],
    ['move flareblitz 1, move protect', 'Flare Blitz→Indeedee-F + Protect', [-0.114, -0.473, -0.107, -0.365]],
    ['move flareblitz 2, move matchagotcha', 'Flare Blitz→Kingambit + Matcha Gotcha', [-0.241, -0.462, 0.213, -0.033]],
    ['move flareblitz 2, move trickroom', 'Flare Blitz→Kingambit + Trick Room', [-0.219, -0.272, 0.237, -0.086]],
    ['move flareblitz 2, switch 4', 'Flare Blitz→Kingambit + → Delphox', [-0.774, -0.323, -0.263, -0.345]],
    ['move throatchop 1, move protect', 'Throat Chop→Indeedee-F + Protect', [-0.038, -0.539, -0.12, -0.098]],
    ['move throatchop 1, move trickroom', 'Throat Chop→Indeedee-F + Trick Room', [0.039, -0.107, -0.799, 0.222]],
  ],
  replies: [
    ['move followme, move kowtowcleave 2', 'Follow Me + Kowtow Cleave→Sinistcha'],
    ['switch 4, move protect', '→ Charizard + Protect'],
    ['move helpinghand -2, move kowtowcleave 2', 'Helping Hand + Kowtow Cleave→Sinistcha'],
    ['move followme, move suckerpunch 2', 'Follow Me + Sucker Punch→Sinistcha'],
  ],
  played: { p1: null, p2: null, p1Slots: [move('Flare Blitz', 1), move('Protect')], p2Slots: [move('Follow Me'), move('Kowtow Cleave', 2)] },
  guessed: [{ slot: 1, species: 'Sinistcha', moves: ['trickroom'] }],
};

const VGC: GradeTable = {
  side: 'p2', gen: 9, scoreBefore: -0.847,
  rows: [
    ['move taunt 2, move heavyslam 2', 'Taunt→Terapagos-Stellar + Heavy Slam→Terapagos-Stellar', [0.208, 0.208, 0.208]],
    ['move astralbarrage, move bodypress 2', 'Astral Barrage + Body Press→Terapagos-Stellar', [0.884, 0.959, 0.959]],
    ['move taunt 1, move bodypress 2', 'Taunt→Calyrex-Ice + Body Press→Terapagos-Stellar', [-0.237, 0.208, 0.798]],
    ['move protect, move wideguard', 'Protect + Wide Guard', [0.578, 0.208, 0.568]],
  ],
  replies: [
    ['move glaciallance, move protect', 'Glacial Lance + Protect'],
    ['switch 3, move terastarstorm', '→ Rillaboom + Tera Starstorm'],
    ['move protect, move earthpower 1', 'Protect + Earth Power→Calyrex-Shadow'],
  ],
  played: { p1: null, p2: null, p1Slots: [move('Glacial Lance', 2), move('Protect')], p2Slots: [move('Taunt', 1), move('Body Press', 2)] },
  guessed: [{ slot: 1, species: 'Zamazenta-Crowned', moves: ['heavyslam'] }],
};

const CHAMPIONS_OU: GradeTable = {
  side: 'p2', gen: 9, mod: 'champions', scoreBefore: -0.316,
  rows: [
    ['move powergem', 'Power Gem', [0.115, 0.494]],
    ['move earthpower', 'Earth Power', [0.406, 0.235]],
    ['move sludgebomb', 'Sludge Bomb', [0.406, 0.235], 0.041],
    ['switch 2', '→ Meowscarada', [0.173, 0.225], -0.02],
  ],
  replies: [['move earthquake', 'Earthquake'], ['switch 4', '→ Corviknight']],
  played: { p1: move('Earthquake'), p2: { kind: 'switch', name: 'Meowscarada', species: 'Meowscarada' } },
  guessed: [{ slot: 0, species: 'Glimmora-Mega', moves: ['sludgebomb', 'mortalspin'] }],
};

const PIVOT: GradeTable = {
  side: 'p2', gen: 6, scoreBefore: -0.036,
  rows: [
    ['move uturn > switch 3', 'U-turn → Clefable', [0.032, -0.087, -0.031]],
    ['move uturn > switch 2', 'U-turn → Lopunny', [-0.472, -0.338, -0.247]],
    ['move stoneedge', 'Stone Edge', [0.04, 0.086, 0.036]],
  ],
  replies: [['move dragondance', 'Dragon Dance'], ['move dragonclaw', 'Dragon Claw'], ['move firepunch', 'Fire Punch']],
  played: { p1: move('Dragon Dance'), p2: move('U-turn', null, 'Lopunny') },
  guessed: [{ slot: 0, species: 'Landorus-Therian', moves: ['stoneedge'] }],
};

const KYUREM: GradeTable = {
  side: 'p1', gen: 8, scoreBefore: 0.017,
  rows: [['move freezedry', 'Freeze-Dry', [-0.186, 0.659]], ['move dragondance', 'Dragon Dance', [0.029, 0.249]]],
  replies: [['move uturn', 'U-turn'], ['switch 5', '→ Zapdos-Galar']],
  played: { p1: move('Freeze-Dry'), p2: null },
  guessed: [{ slot: 0, species: 'Kyurem', moves: ['substitute', 'roost', 'dragondance'] }],
};

describe('a grade that rests on a move the app guessed', () => {
  beforeAll(() => loadSimMods('gen9championsvgc2026regmc'));

  test.each([
    ['singles: Hurricane, and the reply that answered it', TORNADUS, 'blunder', 0.739, 0, [['Tornadus-Therian', 'Hurricane']]],
    ['singles: the better switch leaned on the guessed Stone Edge', LANDORUS, 'mistake', 0.367, 0.035, [['Landorus-Therian', 'Stone Edge']]],
    ['Doubles OU: Trick Room in the second slot', DOUBLES_OU, 'mistake', 0.278, 0.085, [['Sinistcha', 'Trick Room']]],
    ['Champions VGC: Trick Room in the second slot', CHAMPIONS_VGC, 'mistake', 0.222, 0.037, [['Sinistcha', 'Trick Room']]],
  ] as const)('%s: no grade is left', (_name, table, tier, before, after, moves) => {
    const shown = gradeOf(table, null);
    expect(shown.tier).toBe(tier);
    expect(shown.regret).toBeCloseTo(before, 2);
    const checked = gradeOf(table);
    expect(checked.tier).toBeUndefined();
    expect(checked.regret).toBeCloseTo(after, 2);
    expect(checked.guess).toEqual({ tier, regret: shown.regret, moves: moves.map(([species, name]) => ({ species, move: name })) });
    expect(checked.best).toEqual(shown.best);
  });

  test.each([
    ['singles: a pivot row, 0.283 to 0.251', PIVOT, 'mistake'],
    ['VGC: no row of weight leaves', VGC, 'mistake'],
    ['Champions OU: a trend stays with its row, 0.176 to 0.138', CHAMPIONS_OU, 'inaccuracy'],
  ] as const)('%s: the grade and the whole record stay', (_name, table, tier) => {
    const checked = gradeOf(table);
    expect(checked.tier).toBe(tier);
    expect(checked).toEqual(gradeOf(table, null));
  });

  test('VGC: the mistake falls once Astral Barrage counts as a guess, and the better choice\'s move is named first', () => {
    const checked = gradeOf(VGC, [{ slot: 0, species: 'Calyrex-Shadow', moves: ['astralbarrage'] }, ...VGC.guessed]);
    expect(checked.tier).toBeUndefined();
    expect(checked.guess).toEqual({
      tier: 'mistake', regret: expect.any(Number), moves: [{ species: 'Calyrex-Shadow', move: 'Astral Barrage' }, { species: 'Zamazenta-Crowned', move: 'Heavy Slam' }],
    });
  });

  test.each([['singles', TORNADUS], ['doubles', DOUBLES_OU]] as const)('%s: without a guess of this side or without a matrix the record is the same', (_name, table) => {
    const plain = gradeOf(table, null);
    expect(gradeOf(table, [])).toEqual(plain);
    const other = table.side === 'p1' ? 'p2' : 'p1';
    expect(gradeOf(table, null, { guessedMoves: { p1: [], p2: [], [other]: table.guessed } })).toEqual(plain);
    const bare = { ...resultOf(table), matrix: undefined };
    expect(gradeOf(table, table.guessed, { result: bare })).toEqual(gradeOf(table, null, { result: bare }));
  });

  test('a blunder that is still a mistake without the guess shows the mistake and keeps the blunder in `guess`', () => {
    const table = { ...PIVOT, rows: [PIVOT.rows[0], PIVOT.rows[1], ['move stoneedge', 'Stone Edge', [0.24, 0.286, 0.236]] as TableRow] };
    expect(gradeOf(table, null).tier).toBe('blunder');
    const checked = gradeOf(table);
    expect(checked).toMatchObject({ tier: 'mistake', guess: { tier: 'blunder', moves: [{ species: 'Landorus-Therian', move: 'Stone Edge' }] } });
    expect(checked.regret).toBeCloseTo(0.251, 2);
  });

  test.each([['singles', TORNADUS, [0, 3]], ['doubles', DOUBLES_OU, [2, 3]]] as const)('%s: only the played row is left: no regret', (_name, table, kept) => {
    const checked = gradeOf({ ...table, rows: kept.map(i => table.rows[i]) });
    expect(checked).toMatchObject({ regret: 0, guess: { tier: expect.any(String) } });
    expect(checked.tier).toBeUndefined();
  });

  test('doubles: a fallen slot keeps its stand-in in the recheck too, so a row that changes that slot is no better choice', () => {
    const table: GradeTable = {
      ...CHAMPIONS_VGC,
      rows: [
        ['move flareblitz 1, move protect', 'Flare Blitz→Indeedee-F + Protect', [-0.3, -0.3]],
        ['move throatchop 1, move protect', 'Throat Chop→Indeedee-F + Protect', [0, 0]],
        ['move flareblitz 2, move matchagotcha', 'Flare Blitz→Kingambit + Matcha Gotcha', [0.2, 0.2]],
      ],
      replies: CHAMPIONS_VGC.replies.slice(0, 2),
      played: { ...CHAMPIONS_VGC.played, p1Slots: [move('Flare Blitz', 1), null], fell: { p1: [null, { before: [], speedMoved: false, activations: [] }] } },
      guessed: [{ slot: 0, species: 'Incineroar', moves: ['throatchop'] }],
    };
    expect(gradeOf(table, null)).toMatchObject({ tier: 'mistake', noChoiceSlots: [{ slot: 1, reason: 'fell' }] });
    expect(gradeOf(table)).toMatchObject({ regret: 0, guess: { tier: 'mistake' }, safe: gradeOf(table, null).safe });
  });

  test('a grade the second look already lowered falls below its regret, and never goes back above it', () => {
    const verified = { p1: { playedDeep: -0.292, bestDeep: -0.146 } };
    expect(gradeOf(KYUREM, null, { verified })).toMatchObject({ tier: 'inaccuracy', verifiedAtDepth: true });
    const checked = gradeOf(KYUREM, KYUREM.guessed, { verified });
    expect(checked).toMatchObject({ regret: 0, guess: { tier: 'inaccuracy' } });
    const wider = { ...KYUREM, rows: [...KYUREM.rows, ['switch 2', '→ Toxapex', [0.1, 0.2]] as TableRow] };
    expect(gradeOf(wider, KYUREM.guessed, { verified })).toEqual(gradeOf(wider, null, { verified }));
  });

  test('the new regret softens near a decided game, and a grade the item check lowered as far keeps its record', () => {
    const table = { ...PIVOT, rows: [PIVOT.rows[0], PIVOT.rows[1], ['move stoneedge', 'Stone Edge', [0.24, 0.286, 0.236]] as TableRow] };
    expect(gradeOf(table, table.guessed, { scoreBefore: -0.75 })).toMatchObject({ tier: 'inaccuracy', guess: { tier: 'mistake' } });
    const sensitivity = { p2: [{ species: 'Dragonite', item: 'Leftovers', playedEv: 0, bestEv: 0.15 }] };
    const shown = gradeOf(PIVOT, null, { sensitivity });
    expect(shown).toMatchObject({ tier: 'inaccuracy', sensitivity: { species: 'Dragonite' } });
    expect(gradeOf(PIVOT, PIVOT.guessed, { sensitivity })).toEqual(shown);
  });

  test('every typed Hidden Power: the simulator offers the generic id, and the guessed type still takes the row out', () => {
    const names = Dex.forGen(6).moves.all().map(entry => entry.name).filter(name => name.startsWith('Hidden Power '));
    expect(names).toHaveLength(16);
    for (const name of names) {
      const battle = new Battle({ formatid: 'gen6customgame' as never, p1: { team: [{ species: 'Tornadus-Therian', ability: 'Regenerator', moves: [name, 'U-turn'], evs: {}, ivs: {} }] as never }, p2: { team: [{ species: 'Dragonite', ability: 'Multiscale', moves: ['Dragon Dance'], evs: {}, ivs: {} }] as never } });
      battle.makeChoices('team 1', 'team 1');
      const { id } = battle.p1.active[0].getMoveRequestData().moves[0];
      const table: GradeTable = {
        ...TORNADUS,
        rows: [['move uturn', 'U-turn', [0.2, 0.2, 0.2, 0.2]], [`move ${id}`, name, [0.5, 0.5, 0.5, 0.5]]],
        played: { ...TORNADUS.played, p1: move('U-turn') }, guessed: [{ slot: 0, species: 'Tornadus-Therian', moves: [name.toLowerCase().replaceAll(' ', '')] }],
      };
      expect(gradeOf(table, null).tier).toBe('mistake');
      expect(gradeOf(table)).toMatchObject({ regret: 0, guess: { tier: 'mistake', moves: [{ species: 'Tornadus-Therian', move: name }] } });
    }
  });

  test.each([
    ['singles', TORNADUS, "BKC's Hidden Power Ice would be a blunder only with a move the replay never shows: Tornadus-Therian's Hurricane. That grade would rest on a guess."],
    ['doubles', CHAMPIONS_VGC, "BKC's Flare Blitz→Indeedee-F + Protect would be a mistake only with a move the replay never shows: Sinistcha's Trick Room. That grade would rest on a guess."],
  ] as const)('%s: the card says the grade would rest on a guess, in place of a quiet verdict', (_name, table, sentence) => {
    const card = cardOf(table);
    expect(card).toContain(sentence);
    expect(card).not.toMatch(/Neither side made a mistake|A quiet turn|picked reasonable options/);
  });

  test('a chance swing beside a taken-back grade calls no option reasonable', () => {
    const card = cardOf(TORNADUS, TORNADUS.guessed, { playedOutcome: 0, scoreAfter: -0.6 });
    expect(card).toContain('The swing came from how the turn rolled');
    expect(card).not.toContain('reasonable');
  });

  test.each([
    ['singles, a pivot', 'U-turn → Heatran', "BKC's U-turn → Heatran would be"],
    ['singles, a switch', '→ Klefki', 'BKC switching to Klefki would be'],
    ['doubles, a pair with a switch', 'Heat Wave + → Incineroar', 'BKC playing Heat Wave and switching to Incineroar would be'],
  ])('%s: the guess sentence names the click', (_name, label, words) => {
    const turn = turnOf(TORNADUS);
    const named = { ...turn, p1: { ...turn.p1, played: { ...turn.p1.played!, label } } };
    expect(summarizeTurn(named, ['BKC', 'Foe'])).toContain(words);
  });

  test('two guessed moves: the card names the first as one of them', () => {
    const card = cardOf(VGC, [{ slot: 0, species: 'Calyrex-Shadow', moves: ['astralbarrage'] }, ...VGC.guessed]);
    expect(card).toContain("only with moves the replay never shows, such as Calyrex-Shadow's Astral Barrage.");
  });

  const STILL_A_MISTAKE: GradeTable = { ...PIVOT, rows: [PIVOT.rows[0], PIVOT.rows[1], ['move stoneedge', 'Stone Edge', [0.24, 0.286, 0.236]]] };

  test('a fall by one step: the better choice is no guess, its value spans the new regret, and its sentence comes first', () => {
    const checked = gradeOf(STILL_A_MISTAKE);
    expect(checked.best?.label).toBe('U-turn → Clefable');
    expect(checked.best!.ev - checked.played!.ev).toBeCloseTo(checked.regret!, 6);
    const card = cardOf(STILL_A_MISTAKE);
    expect(card).toMatch(/safer was U-turn → Clefable.*would be a blunder only with a move the replay never shows/);
  });

  test('doubles: a safe line with a guessed move is recommended nowhere', () => {
    expect(gradeOf(CHAMPIONS_VGC, null).safe?.label).toContain('Trick Room');
    expect(gradeOf(CHAMPIONS_VGC).safe).toBeNull();
    expect(cardOf(CHAMPIONS_VGC, CHAMPIONS_VGC.guessed, { playedOutcome: 0.5, scoreAfter: 0.5 })).not.toMatch(/safe [^.]*Trick Room/);
  });

  test('singles: a safe line with a guessed move is recommended nowhere', () => {
    expect(gradeOf(TORNADUS, null).safe?.label).toBe('Hurricane');
    expect(gradeOf(TORNADUS).safe).toBeNull();
  });

  test('singles: the hindsight line of a guessed move is silent', () => {
    expect(gradeOf(TORNADUS, null).hindsightRead?.response).toBe('Hurricane');
    expect(gradeOf(TORNADUS).hindsightRead).toBeUndefined();
  });

  test('doubles: the forced switch beside a guessed move is silent', () => {
    const table: GradeTable = {
      ...CHAMPIONS_VGC,
      rows: [['switch 4, move trickroom', '→ Delphox + Trick Room', [0.5, 0.5, 0.5, 0.5]], ...CHAMPIONS_VGC.rows.slice(1, 2)],
    };
    expect(gradeOf(table, null).forcedMix?.label).toBe('→ Delphox + Trick Room');
    expect(gradeOf(table).forcedMix).toBeUndefined();
    expect(cardOf(table)).not.toContain('all but commits');
  });
});
