import { afterEach, describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { State, type Battle } from '@pkmn/sim';
import { createRootPosition, legalChoices, positionBattle, type SimPosition } from '../src/forward-model';
import { deserializeBattleExact } from '../src/forward/serialize';
import { loadSimMods } from '../src/forward/sim-mods';
import { createMatchupCache, type StaticRuleset } from '../src/eval-function';
import { rootOrder, searchOrchestrated, type SearchExecutor } from '../src/orchestrator';
import { findConsistentOptions } from '../src/analysis';
import { rootChoice } from '../src/endgame/win-paths/luck';
import type { WinPathsRequest } from '../src/endgame/win-paths/types';
import { engineRequestFor } from '../src/engine-api/request';
import { perfReset, perfSummary } from '../src/perf-trace';
import { configureSearchBudget, SEARCH_BUDGET_DEFAULT } from '../src/search/budget';
import { playLines } from '../src/search/lines';
import { createLocalExecutor, searchPosition } from '../src/search/position';
import { restrictOptions, searchOptions } from '../src/search/options';
import { putsOff, smallGameOrder } from '../src/search/root-list';
import { createLocalTreeExecutor, searchTreesOrchestrated, type TreeExecutor } from '../src/tree-orchestrator';
import type { EvalSettings, MctsTreeStats } from '../src/types';
import { set } from './move-oracle';
import { battleOf } from './power-oracle';

await loadSimMods('gen9championsou');

interface Board { serialized: string; tera: boolean; sleepClause: boolean; ruleset: StaticRuleset; keepPlayed: EvalSettings['keepPlayed'] }

const SIDES = ['p1', 'p2'] as const;
const PATIENT = 300_000;
const boardOf = (name: string): Board =>
  JSON.parse(readFileSync(new URL(`./fixtures/root-list/${name}.json`, import.meta.url), 'utf-8')) as Board;
const textOf = (battle: Battle): string => JSON.stringify(State.serializeBattle(battle));

const optionsOf = (board: Board, side: 'p1' | 'p2', root: boolean) => ({
  tera: board.tera, sleepClause: board.sleepClause, root, ...(root ? { keep: board.keepPlayed?.[`${side}Slots`], played: board.keepPlayed } : {}),
});
const rootOf = (board: Board): SimPosition => createRootPosition(board.serialized, board.ruleset);

function reverseBench(serialized: string): string {
  const battle = deserializeBattleExact(serialized);
  for (const side of battle.sides) {
    const actives = side.active.length;
    side.pokemon = [...side.pokemon.slice(0, actives), ...side.pokemon.slice(actives).reverse()];
    side.pokemon.forEach((pokemon, index) => { pokemon.position = index; });
  }
  return textOf(battle);
}

async function namedRows(board: Board, serialized: string): Promise<{ p1: string[]; p2: string[] }> {
  const info = await createLocalExecutor(serialized, board.ruleset).choices(board.tera, board.keepPlayed, board.sleepClause);
  return { p1: info.p1.map(option => option.label), p2: info.p2.map(option => option.label) };
}

const playsOf = (run: () => void): number => {
  perfReset();
  run();
  return perfSummary('').counters['root-list-plays'] ?? 0;
};

const HEAVIEST_MISSED_PAIRS = [
  { game: 'Doubles OU', board: 'gen9doublesou-2693724757-t2', side: 'p1', pair: 'Protect + Moonblast→Sinistcha' },
  { game: 'VGC', board: 'gen9vgc2025regi-2391438311-t2', side: 'p1', pair: 'Sludge Bomb→Smeargle + Fake Out→Calyrex-Ice' },
  { game: 'Champions VGC', board: 'gen9championsvgc2026regmb-2677132694-t2', side: 'p1', pair: 'Light Screen + Mega + Brave Bird→Ninetales-Alola' },
] as const;

describe('a small game of single draws picks the pairs of a doubles root', () => {
  test.each(HEAVIEST_MISSED_PAIRS)('$game: the list holds the pair the whole turn plays most, on either bench order', async ({ board: name, side, pair }) => {
    const board = boardOf(name);
    const rows = await namedRows(board, board.serialized);
    expect(rows[side]).toContain(pair);
    const reversed = await namedRows(board, reverseBench(board.serialized));
    for (const who of SIDES) expect([...reversed[who]].sort(), who).toEqual([...rows[who]].sort());
  }, PATIENT);

  test.each([
    { game: 'VGC', name: 'gen9vgc2026regi-2629703929-t1', side: 'p1', pairs: ['→ Chi-Yu + Solar Beam→Groudon'] },
    { game: 'Doubles OU', name: 'gen9doublesou-2663093831-t10', side: 'p2', pairs: ['Rock Slide + Trick Room'] },
    { game: 'Doubles OU', name: 'gen9doublesou-2663093831-t10', side: 'p1', pairs: ['→ Chien-Pao + Extreme Speed→Landorus-Therian'] },
    { game: 'Champions VGC', name: 'gen9championsvgc2026regmc-2695803506-t6', side: 'p2', pairs: ['Weather Ball→Incineroar + → Basculegion'] },
    { game: 'Champions VGC', name: 'gen9championsvgc2026regmc-2695803506-t6', side: 'p1', pairs: ['Throat Chop→Charizard-Mega-Y + Heat Wave'] },
  ] as const)('$game $name, $side: the list holds $pairs', async ({ name, side, pairs }) => {
    const board = boardOf(name);
    expect((await namedRows(board, board.serialized))[side]).toEqual(expect.arrayContaining([...pairs]));
  }, PATIENT);

  test('VGC 2630685175 t8: Protect + Protect, which only puts the turn off, takes no place, and Protect beside a move does', async () => {
    const file = new URL('./fixtures/positions/gen9vgc2026regi-2630685175-t8.json', import.meta.url);
    const board = JSON.parse(readFileSync(file, 'utf-8')) as Board;
    const { p1 } = await namedRows(board, board.serialized);
    expect(p1).not.toContain('Protect + Protect');
    expect(p1).toContain('Glacial Lance + Protect');
  }, PATIENT);

  test.each(HEAVIEST_MISSED_PAIRS)('$game: the game leaves the live battle as it was, and the played pair stands', ({ board: name }) => {
    const board = boardOf(name);
    const root = rootOf(board);
    const before = textOf(positionBattle(root));
    for (const side of SIDES) {
      const rows = searchOptions(root, side, optionsOf(board, side, true));
      const keep = board.keepPlayed?.[`${side}Slots`];
      expect(findConsistentOptions(rows, keep).length, side).toBeGreaterThan(0);
    }
    expect(textOf(positionBattle(root))).toBe(before);
  }, PATIENT);
});

const HIDDEN_TARGETS = [
  {
    game: 'Champions VGC', board: 'gen9championsvgc2026regmc-2695803506-t9', side: 'p2', slot: 1, shown: 1,
    kept: 'Last Respects→Sinistcha + Sucker Punch→Sinistcha', other: 'Last Respects→Sinistcha + Sucker Punch→Delphox-Mega',
  },
  {
    game: 'Doubles OU', board: 'gen9doublesou-2663093831-t1', side: 'p2', slot: 1, shown: 1,
    kept: 'U-turn→Orthworm + Tera + Meteor Beam→Ting-Lu', other: 'U-turn→Orthworm + Tera + Meteor Beam→Orthworm',
  },
  {
    game: 'VGC', board: 'gen9vgc2026regi-2629703929-t1', side: 'p1', slot: 1, shown: 1,
    kept: 'Tailwind + Solar Beam→Groudon', other: 'Tailwind + Solar Beam→Jumpluff',
  },
] as const;

function withTarget(board: Board, side: 'p1' | 'p2', slot: number, targetLoc: number): Board {
  const keepPlayed = structuredClone(board.keepPlayed)!;
  keepPlayed[`${side}Slots`]![slot]!.targetLoc = targetLoc;
  return { ...board, keepPlayed };
}

describe('a click whose target the log leaves open stands in the root list with every target', () => {
  const labelsOf = (board: Board, side: 'p1' | 'p2'): string[] =>
    searchOptions(rootOf(board), side, optionsOf(board, side, true)).map(option => option.label);

  test.each(HIDDEN_TARGETS)('$game $board, $side: both targets; a target the log shows stands alone', ({ board: name, side, slot, shown, kept, other }) => {
    const board = boardOf(name);
    expect(labelsOf(board, side)).toEqual(expect.arrayContaining([kept, other]));
    const named = labelsOf(withTarget(board, side, slot, shown), side);
    expect(named).toContain(kept);
    expect(named).not.toContain(other);
  }, PATIENT);

  test('singles has one foe and cuts no list: every legal move stands once', () => {
    const team = () => ['Kingambit', 'Snorlax'].map(species => set(species, ['suckerpunch', 'tackle', 'protect', 'toxic']));
    const root = createRootPosition(textOf(battleOf('gen9ou', team(), team())));
    const keep = [{ kind: 'move' as const, name: 'Sucker Punch', targetLoc: null }];
    const rows = searchOptions(root, 'p1', { tera: false, root: true, keep }).map(option => option.choice);
    expect(rows).toEqual(legalChoices(root, 'p1', { tera: false }).map(option => option.choice));
  });
});

describe('who plays no small game', () => {
  test.each(HEAVIEST_MISSED_PAIRS)('$game: the list of a tree node',({ board: name }) => {
    const board = boardOf(name);
    const root = rootOf(board);
    expect(playsOf(() => { for (const side of SIDES) searchOptions(root, side, optionsOf(board, side, false)); })).toBe(0);
  });

  test('a doubles root whose sides have 16 legal pairs or fewer', () => {
    const body = (species: string) => set(species, ['splash', 'tackle']);
    const board = battleOf('gen9vgc2025regi', [body('Pikachu'), body('Snorlax')], [body('Blissey'), body('Chansey')]);
    const root = createRootPosition(textOf(board), 'vgc');
    expect(playsOf(() => { for (const side of SIDES) expect(searchOptions(root, side, { tera: false, root: true }).length).toBeGreaterThan(1); })).toBe(0);
  });

  test('a singles root and its short list', () => {
    const team = () => ['Pikachu', 'Snorlax', 'Garchomp', 'Blissey', 'Chansey', 'Dragonite'].map(species => set(species, ['tackle', 'bodyslam', 'protect', 'toxic']));
    const root = createRootPosition(textOf(battleOf('gen9ou', team(), team())));
    expect(playsOf(() => {
      const rows = searchOptions(root, 'p1', { tera: true, root: true });
      expect(rows.length).toBeGreaterThan(8);
      expect(restrictOptions(root, 'p1', rows)).toHaveLength(8);
    })).toBe(0);
  });
});

describe('the order the small game gives', () => {
  const body = (species: string) => set(species, ['splash', 'tackle', 'protect']);
  const root = createRootPosition(textOf(battleOf('gen9doublesou', [body('Pikachu'), body('Snorlax')], [body('Blissey'), body('Chansey')])));

  test('it names every pair of both pools once', () => {
    const pools = { p1: [] as string[], p2: [] as string[] };
    for (const side of SIDES) pools[side] = legalChoices(root, side, { tera: false }).map(option => option.choice);
    const orders = smallGameOrder(root, pools, createMatchupCache('standard'));
    for (const side of SIDES) expect([...orders[side]].sort(), side).toEqual([...pools[side]].sort());
  });

  test('a pair puts the turn off when it clicks stalling moves alone; beside an attack or Wide Guard it does not', () => {
    const { dex } = positionBattle(root);
    expect(['move protect, move protect', 'move spikyshield, switch 3', 'pass, move endure'].map(choice => putsOff(dex, choice))).toEqual([true, true, true]);
    expect(['move protect, move tackle 1', 'move protect, move wideguard', 'switch 3, switch 4', 'pass, pass'].map(choice => putsOff(dex, choice)))
      .toEqual([false, false, false, false]);
  });

  test.each(HEAVIEST_MISSED_PAIRS)('$game: a pool of workers that answers out of order gives the list one realm gives', async ({ board: name }) => {
    const board = boardOf(name);
    const local = createLocalExecutor(board.serialized, board.ruleset);
    const settings: EvalSettings = { depth: 1, samples: 1, tera: board.tera, sleepClause: board.sleepClause, keepPlayed: board.keepPlayed };
    const batches: number[] = [];
    const pooled: SearchExecutor = { ...local, evalCells: async jobs => { batches.push(jobs.length); return (await local.evalCells(jobs)).reverse(); } };
    const order = await rootOrder(pooled, settings);
    expect(batches.length).toBeGreaterThan(2);
    const other = createLocalExecutor(board.serialized, board.ruleset);
    const alone = await other.choices(board.tera, board.keepPlayed, board.sleepClause);
    perfReset();
    const given = await createLocalExecutor(board.serialized, board.ruleset).choices(board.tera, board.keepPlayed, board.sleepClause, order);
    expect(perfSummary('').counters['root-list-games'] ?? 0).toBe(0);
    expect(given).toEqual(alone);
  }, PATIENT);
});

describe('the sketch of a turn', () => {
  test.each(HEAVIEST_MISSED_PAIRS)('$game: it reads the list of the hints and plays no small game', async ({ board: name, side, pair }) => {
    const board = boardOf(name);
    const settings: EvalSettings = {
      depth: 1, samples: 1, mode: 'matrix', prove: false, tera: board.tera, sleepClause: board.sleepClause, ruleset: board.ruleset, keepPlayed: board.keepPlayed,
    };
    perfReset();
    const sketch = await searchOrchestrated(createLocalExecutor(board.serialized, board.ruleset), { ...settings, hintList: true });
    expect(perfSummary('').counters['root-list-plays'] ?? 0).toBe(0);
    const labels = { p1: sketch.matrix!.p1Labels, p2: sketch.matrix!.p2Labels };
    expect(labels[side]).not.toContain(pair);
    const alone = searchPosition(board.serialized, { ...settings, hintList: true });
    expect(labels).toEqual({ p1: alone.matrix!.p1Labels, p2: alone.matrix!.p2Labels });
  }, PATIENT);
});

describe('one search makes the root list once', () => {
  afterEach(() => configureSearchBudget(null));

  test.each(HEAVIEST_MISSED_PAIRS)('$game: the four trees read the rows of the matrix, on either bench order', async ({ board: name }) => {
    const board = boardOf(name);
    configureSearchBudget({ ...SEARCH_BUDGET_DEFAULT, iterations: 8 });
    const serialized = reverseBench(board.serialized);
    const settings: EvalSettings = {
      depth: 1, samples: 1, mode: 'mcts', prove: false, tera: board.tera, sleepClause: board.sleepClause, ruleset: board.ruleset, keepPlayed: board.keepPlayed,
    };
    const local = createLocalTreeExecutor(serialized, board.ruleset);
    const trees: MctsTreeStats[] = [];
    const executor: TreeExecutor = { ...local, tree: async (...asked) => { const tree = await local.tree(...asked); trees.push(tree); return tree; } };
    perfReset();
    await searchTreesOrchestrated(executor, settings, { shouldStop: () => trees.length === 4 });
    expect(perfSummary('').counters['root-list-games']).toBe(1);
    const matrix = await local.choices(board.tera, board.keepPlayed, board.sleepClause);
    expect(trees).toHaveLength(4);
    for (const tree of trees) {
      expect(tree.p1Options).toEqual(matrix.p1);
      expect(tree.p2Options).toEqual(matrix.p2);
    }
  }, PATIENT);

  test('a list that names a choice the board does not have is made again', () => {
    const board = boardOf(HEAVIEST_MISSED_PAIRS[1].board);
    const root = rootOf(board);
    const options = optionsOf(board, 'p1', true);
    const rows = searchOptions(root, 'p1', options);
    const given = rows.map(option => option.choice);
    expect(searchOptions(root, 'p1', { ...options, given: given.slice(0, 3) })).toEqual(rows.slice(0, 3));
    expect(searchOptions(root, 'p1', { ...options, given: ['move nosuchmove, move nosuchmove'] })).toEqual(rows);
    expect(searchOptions(root, 'p1', { ...options, root: false, given: given.slice(0, 3) }).length).toBeGreaterThan(3);
  }, PATIENT);

  test('a search in singles asks for no list', async () => {
    const body = (species: string) => set(species, ['tackle', 'splash']);
    const executor = createLocalTreeExecutor(textOf(battleOf('gen9ou', [body('Pikachu')], [body('Snorlax')])));
    expect(await executor.rootList!({ depth: 1, samples: 1, tera: false }, null)).toBeNull();
  });
});

describe('who only looks a root row up plays no small game', () => {
  const board = boardOf(HEAVIEST_MISSED_PAIRS[0].board);
  const label = (side: 'p1' | 'p2') => legalChoices(rootOf(board), side, { tera: board.tera }).at(-1)!;

  test('the first step of a line', () => {
    const [own, reply] = [label('p1').label, label('p2').label];
    let lines: ReturnType<typeof playLines> = [];
    expect(playsOf(() => {
      lines = playLines(board.serialized, board.ruleset, {
        tera: board.tera, requests: [{ side: 'p1', label: own, for: ['engine'], visits: 1, donors: [[{ p1: own, p2: reply, visits: 1 }]] }],
      });
    })).toBe(0);
    expect(lines[0]?.steps.map(step => step.p1.label)).toEqual([own]);
  });

  test('the first choice of a win path', () => {
    const own = label('p1');
    const request: WinPathsRequest = { side: 'p1', turns: 1, tera: board.tera, ruleset: board.ruleset, first: { p1: own.choice, p2: label('p2').choice } };
    expect(playsOf(() => expect(rootChoice(rootOf(board), request, 'p1')).toEqual(own))).toBe(0);
  });
});

test('the engine request names the rows of the dashboard on a bench out of order', async () => {
  const board = boardOf(HEAVIEST_MISSED_PAIRS[1].board);
  const serialized = reverseBench(board.serialized);
  const request = engineRequestFor(serialized, 5000, board.tera);
  const info = await createLocalExecutor(serialized).choices(board.tera);
  expect(request.options.p1.map(option => option.id)).toEqual(info.p1.map(option => option.choice));
  expect(request.options.p2.map(option => option.id)).toEqual(info.p2.map(option => option.choice));
}, PATIENT);
