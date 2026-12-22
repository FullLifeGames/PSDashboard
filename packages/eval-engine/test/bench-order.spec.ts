import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { Battle, State, Teams, type ID, type PokemonSet } from '@pkmn/sim';
import { createRootPosition, legalChoices } from '../src/forward-model';
import { loadSimMods } from '../src/forward/sim-mods';
import { deserializeBattleExact } from '../src/forward/serialize';
import { createLocalTreeExecutor, searchTreesOrchestrated } from '../src/tree-orchestrator';
import { searchPosition } from '../src/search';
import { configureSearchBudget, parseSearchBudget } from '../src/search/budget';
import { splitCombinedLabel } from '../src/turn-analysis/played-match';
import { benchOrder, choiceToCanonical, choiceToGiven } from '../src/search/bench-order';
import type { StaticRuleset } from '../src/eval-function';
import type { EvalResult, EvalSettings } from '../src/types';

interface Position {
  serialized: string;
  tera?: boolean;
  sleepClause?: boolean;
  ruleset?: StaticRuleset;
  keepPlayed?: EvalSettings['keepPlayed'] | null;
}

const fixture = (name: string): Position =>
  JSON.parse(readFileSync(new URL(`./fixtures/positions/${name}.json`, import.meta.url), 'utf-8')) as Position;

const settingsOf = (position: Position, mode: 'mcts' | 'matrix'): EvalSettings => ({
  depth: 1, samples: mode === 'mcts' ? 1 : 3, mode, tera: position.tera ?? false, sleepClause: position.sleepClause ?? false,
  ruleset: position.ruleset, keepPlayed: position.keepPlayed ?? undefined,
});

function reverseBench(serialized: string): string {
  const battle = deserializeBattleExact(serialized);
  for (const side of battle.sides) {
    const actives = side.active.length;
    side.pokemon = [...side.pokemon.slice(0, actives), ...side.pokemon.slice(actives).reverse()];
    side.pokemon.forEach((pokemon, index) => { pokemon.position = index; });
  }
  return JSON.stringify(State.serializeBattle(battle));
}

const memo = (results: Map<string, Promise<EvalResult>>, serialized: string, settings: EvalSettings, search: () => Promise<EvalResult>) => {
  const key = `${JSON.stringify(settings)}\u0000${serialized}`;
  let result = results.get(key);
  if (!result) {
    result = search();
    results.set(key, result);
  }
  return result;
};
const treeResults = new Map<string, Promise<EvalResult>>();
const tree = (serialized: string, position: Position): Promise<EvalResult> => {
  const settings = settingsOf(position, 'mcts');
  return memo(treeResults, serialized, settings, () => searchTreesOrchestrated(createLocalTreeExecutor(serialized, position.ruleset), settings));
};
const matrixResults = new Map<string, Promise<EvalResult>>();
const matrix = (serialized: string, position: Position): Promise<EvalResult> => {
  const settings = settingsOf(position, 'matrix');
  return memo(matrixResults, serialized, settings, () => Promise.resolve(searchPosition(serialized, settings)));
};

const ranking = (result: EvalResult) => ({
  score: result.score,
  gameValue: result.gameValue,
  p1: result.perSide.p1.map(row => [row.label, row.ev, row.worstCase]),
  p2: result.perSide.p2.map(row => [row.label, row.ev, row.worstCase]),
});

function expectSlotsNameTheirSpecies(result: EvalResult, serialized: string): void {
  const battle = deserializeBattleExact(serialized);
  (['p1', 'p2'] as const).forEach((side, sideIndex) => {
    const species = (slot: string) => battle.sides[sideIndex].pokemon[Number(slot) - 1].species.name;
    for (const row of result.perSide[side]) {
      const labels = splitCombinedLabel(row.label);
      row.choice.split(',').forEach((part, index) => {
        const target = part.trim().match(/switch (\d+)$/);
        if (target) expect(labels[index]?.replace(/^.*→ /, ''), `${side} ${row.choice}`).toBe(species(target[1]));
      });
    }
  });
}

describe('the canonical bench', () => {
  test('two bench orders of one board give one canonical board; a canonical board is searched as given', () => {
    for (const name of ['smogtours-gen6ou-649664-t14-g1', 'gen9vgc2026regi-2629703929-t6']) {
      const { serialized } = fixture(name);
      const given = benchOrder(serialized);
      const reversed = benchOrder(reverseBench(serialized));
      const canonical = given?.serialized ?? serialized;
      expect(reversed?.serialized ?? reverseBench(serialized), name).toBe(canonical);
      expect(benchOrder(canonical), name).toBeNull();
      const battle = deserializeBattleExact(canonical);
      for (const side of battle.sides) {
        side.active.forEach((pokemon, slot) => expect(side.pokemon[slot]).toBe(pokemon));
        const bench = side.pokemon.slice(side.active.length).map(pokemon => `${pokemon.species.id}\u0000${pokemon.set.name}`);
        expect(bench, name).toEqual([...bench].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
      }
    }
  });

  test('slots map both ways in every choice shape; move targets stay', () => {
    const order = benchOrder(reverseBench(fixture('smogtours-gen6ou-649664-t14-g1').serialized))!;
    const shapes = ['switch 3', 'move uturn > switch 4', 'move scald', 'move thunderbolt 1, switch 5', 'switch 3, pass', 'move pollenpuff -2', 'team 3', 'team 135'];
    for (const side of ['p1', 'p2'] as const) {
      for (const choice of shapes) {
        expect(choiceToCanonical(order, side, choiceToGiven(order, side, choice)), choice).toBe(choice);
      }
      expect(choiceToGiven(order, side, 'move scald')).toBe('move scald');
      expect(choiceToGiven(order, side, 'move pollenpuff -2')).toBe('move pollenpuff -2');
    }
    const slot = (choice: string, side: 'p1' | 'p2') => Number(choiceToGiven(order, side, choice).match(/\d+$/)![0]);
    expect(slot('switch 1', 'p1')).toBe(1);
    expect(new Set([2, 3, 4, 5, 6].map(n => slot(`switch ${n}`, 'p1'))).size).toBe(5);
  });
});

describe('one board in two bench orders', () => {
  beforeAll(() => configureSearchBudget(parseSearchBudget('trees=1,iterations=50')));
  afterAll(() => configureSearchBudget(null));

  test('649664 t14 (singles tree): its two boards read the same ranking', { timeout: 120_000 }, async () => {
    const g1 = fixture('smogtours-gen6ou-649664-t14-g1');
    const g2 = fixture('smogtours-gen6ou-649664-t14-g2');
    expect(ranking(await tree(g2.serialized, g2))).toEqual(ranking(await tree(g1.serialized, g1)));
  });

  test('751466 t2 (singles matrix): the board and its reversed bench read the same ranking', { timeout: 120_000 }, async () => {
    const position = fixture('smogtours-gen9ou-751466-t2');
    expect(ranking(await matrix(reverseBench(position.serialized), position))).toEqual(ranking(await matrix(position.serialized, position)));
  });

  test('2629703929 t6 (VGC tree): the board and its reversed bench read the same ranking', { timeout: 300_000 }, async () => {
    const position = fixture('gen9vgc2026regi-2629703929-t6');
    expect(ranking(await tree(reverseBench(position.serialized), position))).toEqual(ranking(await tree(position.serialized, position)));
  });

  test('every switch a ranking names brings in the species of its label on the board it was asked about', { timeout: 120_000 }, async () => {
    const g2 = fixture('smogtours-gen6ou-649664-t14-g2');
    const reversed = reverseBench(g2.serialized);
    expectSlotsNameTheirSpecies(await tree(g2.serialized, g2), g2.serialized);
    expectSlotsNameTheirSpecies(await tree(reversed, g2), reversed);
    const singles = fixture('smogtours-gen9ou-751466-t2');
    expectSlotsNameTheirSpecies(await matrix(reverseBench(singles.serialized), singles), reverseBench(singles.serialized));
    const doubles = fixture('gen9vgc2026regi-2629703929-t6');
    expectSlotsNameTheirSpecies(await tree(reverseBench(doubles.serialized), doubles), reverseBench(doubles.serialized));
  });
});

describe('a six body preview that brings fewer', () => {
  const team = (names: string[]): PokemonSet[] => names.map(name => ({
    name, species: name, item: '', ability: 'No Ability', moves: ['tackle'], nature: 'Hardy', gender: '', evs: {}, ivs: {}, level: 50,
  }));
  const previewOf = (format: string, names: string[]): string => {
    const battle = new Battle({
      formatid: format as ID, seed: [1, 2, 3, 4],
      p1: { name: 'p1', team: Teams.pack(team(names)) }, p2: { name: 'p2', team: Teams.pack(team(names)) },
    });
    return JSON.stringify(State.serializeBattle(battle));
  };
  const brought = (serialized: string, p1Choice: string): string[] => {
    const battle = deserializeBattleExact(serialized);
    battle.choose('p1', p1Choice);
    battle.choose('p2', 'default');
    return battle.sides[0].pokemon.map(pokemon => pokemon.species.name);
  };
  const names = ['Pikachu', 'Eevee', 'Raichu', 'Jolteon', 'Bulbasaur', 'Charmander'];

  test.each([
    { game: 'doubles, brings 4', format: 'gen9vgc2025regi', pick: 4 },
    { game: 'singles, brings 3', format: 'gen9bssregi', pick: 3 },
  ])('every returned choice brings the priced party on the given board, $game', async ({ format, pick }) => {
    await loadSimMods(format);
    const given = previewOf(format, names);
    const order = benchOrder(given)!;
    expect(order).not.toBeNull();
    const canonical = legalChoices(createRootPosition(order.serialized), 'p1');
    expect(canonical.length).toBeGreaterThan(5);
    for (const option of canonical) {
      const priced = brought(order.serialized, option.choice).slice(0, pick);
      const named = brought(given, choiceToGiven(order, 'p1', option.choice)).slice(0, pick);
      expect(named, option.choice).toEqual(priced);
      expect(choiceToCanonical(order, 'p1', choiceToGiven(order, 'p1', option.choice)), option.choice).toBe(option.choice);
    }
  });
});
