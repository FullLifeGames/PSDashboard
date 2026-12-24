import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { State, type Battle } from '@pkmn/sim';
import { createRootPosition, legalChoices, positionBattle, type SimPosition } from '../src/forward-model';
import { deserializeBattleExact } from '../src/forward/serialize';
import { loadSimMods } from '../src/forward/sim-mods';
import type { StaticRuleset } from '../src/eval-function';
import { findConsistentOptions } from '../src/analysis';
import { perfReset, perfSummary } from '../src/perf-trace';
import { createLocalExecutor } from '../src/search/position';
import { restrictOptions, searchOptions } from '../src/search/options';
import { smallGameOrder } from '../src/search/root-list';
import type { EvalSettings } from '../src/types';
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

// The pairs carry 0.44 to 0.75 of the equilibrium over every legal pair of the board.
const FOUND = [
  { game: 'Doubles OU', board: 'gen9doublesou-2693724757-t2', side: 'p1', pair: 'Protect + Moonblast→Sinistcha' },
  { game: 'VGC', board: 'gen9vgc2025regi-2391438311-t2', side: 'p1', pair: 'Sludge Bomb→Smeargle + Fake Out→Calyrex-Ice' },
  { game: 'Champions VGC', board: 'gen9championsvgc2026regmb-2677132694-t2', side: 'p1', pair: 'Light Screen + Mega + Brave Bird→Ninetales-Alola' },
] as const;

describe('a small game of single draws picks the pairs of a doubles root', () => {
  test.each(FOUND)('$game: the list holds the pair the whole turn plays most, on either bench order', async ({ board: name, side, pair }) => {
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
  ] as const)('$game $name, $side: the list holds $pairs', async ({ name, side, pairs }) => {
    const board = boardOf(name);
    expect((await namedRows(board, board.serialized))[side]).toEqual(expect.arrayContaining([...pairs]));
  }, PATIENT);

  test.each(FOUND)('$game: the game leaves the live battle as it was, and the played pair stands', ({ board: name }) => {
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

describe('who plays no small game', () => {
  test.each(FOUND)('$game: the list of a tree node', ({ board: name }) => {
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
  test('it names every pair of both pools once', () => {
    const body = (species: string) => set(species, ['splash', 'tackle', 'protect']);
    const root = createRootPosition(textOf(battleOf('gen9doublesou', [body('Pikachu'), body('Snorlax')], [body('Blissey'), body('Chansey')])));
    const pools = SIDES.map(side => legalChoices(root, side, { tera: false }).map(option => option.choice)) as [string[], string[]];
    const orders = smallGameOrder(root, pools);
    orders.forEach((order, side) => expect([...order].sort((a, b) => a - b)).toEqual(pools[side].map((_, index) => index)));
  });
});
