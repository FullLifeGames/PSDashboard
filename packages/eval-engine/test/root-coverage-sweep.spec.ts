import { describe, expect, test } from 'vitest';
import { Dex, PRNG, State, type Battle, type PokemonSet } from '@pkmn/sim';
import { sideIndex } from '@fulllifegames/replay-core';
import { createRootPosition, legalChoices, positionBattle, type ChoiceOption, type SimPosition } from '../src/forward-model';
import { loadSimMods } from '../src/forward/sim-mods';
import { searchOptions } from '../src/search/options';
import { rootOptions } from '../src/search/root-setup';
import { createLocalExecutor } from '../src/search/position';
import { mctsRoot } from '../src/mcts';
import { playLines } from '../src/search/lines';
import { engineRequestFor } from '../src/engine-api/request';
import { refusedByBody } from '../src/sim-ask/index';
import { copyOf, FixedDice } from '../src/sim-ask/copy';
import { parsePlayedActionsDoubles } from '../src/played';
import { playedBoundsOf } from '../src/branch/action-bound';
import { rowsWithinBounds } from '../src/turn-analysis/played-match';
import type { EvalSettings } from '../src/types';
import { CHAMPIONS, RULES, type Rules } from './dice-fixtures';
import { battleOf } from './power-oracle';
import { set } from './move-oracle';

await loadSimMods('gen9championsou');

const GEN9 = RULES.find(entry => entry.generation === 9 && entry !== CHAMPIONS)!;
const GAMES: Rules[] = [GEN9, CHAMPIONS];
const SIDES = ['p1', 'p2'] as const;
const BOARDS_PER_GAME = 12;

const partsOf = (option: ChoiceOption): string[] => option.choice.split(',').map(part => part.trim());
const moveAt = (option: ChoiceOption, slot: number): string | undefined => {
  const [verb, id] = (partsOf(option)[slot] ?? '').split(' ');
  return verb === 'move' ? id : undefined;
};

function movesOffered(position: SimPosition, side: 'p1' | 'p2', slot: number): string[] {
  const battle = positionBattle(position);
  const body = battle.sides[sideIndex(side)].active[slot];
  const foeBody = battle.sides[1 - sideIndex(side)].active.find(each => each && !each.fainted);
  const offered = [...new Set(legalChoices(position, side, { tera: true }).flatMap(option => moveAt(option, slot) ?? []))];
  if (!body || body.fainted || !foeBody) return offered;
  const usable = offered.filter(id => !refusedByBody(battle, body, foeBody, id, false));
  return usable.length > 0 ? usable : offered;
}

function missingMoves(position: SimPosition, side: 'p1' | 'p2', options: ChoiceOption[]): string[] {
  const battle = positionBattle(position);
  return battle.sides[sideIndex(side)].active.flatMap((body, slot) => {
    const standing = new Set(options.map(option => moveAt(option, slot)));
    return movesOffered(position, side, slot).filter(id => !standing.has(id)).map(id => `${body?.name} ${id}`);
  });
}

const rootRows = (position: SimPosition, side: 'p1' | 'p2'): ChoiceOption[] =>
  searchOptions(position, side, { tera: true, root: true });

const boardOf = (rules: Rules, p1: PokemonSet[], p2: PokemonSet[], setup?: (battle: Battle) => void): SimPosition => {
  const battle = battleOf(rules.doubles!, p1, p2);
  setup?.(battle);
  return createRootPosition(JSON.stringify(State.serializeBattle(battle)));
};

const sceneSet = (species: string, moves: string[], ability: string): PokemonSet =>
  set(species, moves, { ability, level: CHAMPIONS.level, evs: CHAMPIONS.evs });

const SCENE_P1 = [
  sceneSet('Rillaboom', ['Fake Out', 'Wood Hammer', 'High Horsepower', 'Grassy Glide'], 'Grassy Surge'),
  sceneSet('Basculegion', ['Wave Crash', 'Flip Turn', 'Last Respects', 'Aqua Jet'], 'Adaptability'),
  sceneSet('Excadrill', ['Iron Head', 'High Horsepower', 'Rock Slide', 'Protect'], 'Mold Breaker'),
  sceneSet('Incineroar', ['Fake Out', 'Flare Blitz', 'Parting Shot', 'Knock Off'], 'Intimidate'),
];
const SCENE_P2 = [
  sceneSet('Whimsicott', ['Tailwind', 'Moonblast', 'Encore', 'Protect'], 'Prankster'),
  sceneSet('Sneasler', ['Protect', 'Dire Claw', 'Close Combat', 'Taunt'], 'Unburden'),
  sceneSet('Charizard', ['Heat Wave', 'Air Slash', 'Protect', 'Solar Beam'], 'Solar Power'),
  sceneSet('Gholdengo', ['Make It Rain', 'Shadow Ball', 'Nasty Plot', 'Protect'], 'Good as Gold'),
];
const sceneRoot = (): SimPosition => boardOf(CHAMPIONS, SCENE_P1, SCENE_P2);

type FormatDex = ReturnType<typeof Dex.forFormat>;

const learnable = (dex: FormatDex, speciesId: string): string[] =>
  Object.keys(dex.species.getLearnsetData(speciesId).learnset ?? {}).filter(id => {
    const move = dex.moves.get(id);
    return move.exists && !move.isNonstandard && !move.isZ && !move.isMax;
  });

function seededTeams(rules: Rules, format: string, seed: number, size: number): [PokemonSet[], PokemonSet[]] {
  const dex = Dex.forFormat(Dex.formats.get(format));
  const pool = dex.species.all()
    .filter(species => species.exists && !species.isNonstandard && !species.battleOnly && !species.requiredItem && !species.requiredItems &&
      learnable(dex, species.id).length >= 4)
    .map(species => species.id);
  const prng = new PRNG(`${seed},${seed + 1},${seed + 2},${seed + 3}`);
  const one = (): PokemonSet => {
    const species = dex.species.get(prng.sample(pool));
    const moves = learnable(dex, species.id);
    const picked: string[] = [];
    while (picked.length < 4) {
      const pick = prng.sample(moves);
      if (!picked.includes(pick)) picked.push(pick);
    }
    return set(species.name, picked, { ability: species.abilities['0'], level: rules.level, ...(rules.evs ? { evs: rules.evs } : {}) });
  };
  const team = () => Array.from({ length: size }, one);
  return [team(), team()];
}

const randomBoard = (rules: Rules, seed: number): SimPosition => boardOf(rules, ...seededTeams(rules, rules.doubles!, seed, 4));

describe('every move of each active body stands in at least one root row of a doubles search', () => {
  test.each(SIDES)('the synthetic Turn 1 board: %s offers Tailwind, Encore, Grassy Glide and Aqua Jet at the root', side => {
    const root = sceneRoot();
    expect(missingMoves(root, side, rootRows(root, side))).toEqual([]);
  });

  test('the synthetic Turn 1 board: the cut alone leaves a move out, so the rows stand on top of it', () => {
    const root = sceneRoot();
    const cut = { p1: searchOptions(root, 'p1', { tera: true }), p2: searchOptions(root, 'p2', { tera: true }) };
    expect([...missingMoves(root, 'p1', cut.p1), ...missingMoves(root, 'p2', cut.p2)].length).toBeGreaterThan(0);
  });

  const cases = GAMES.flatMap(rules => Array.from({ length: BOARDS_PER_GAME }, (_, index) => ({ game: rules.name, rules, seed: 1000 + 17 * index })));
  test.each(cases)('$game, seeded board $seed: every move stands, at most one row per move behind the 16', ({ rules, seed }) => {
    const root = randomBoard(rules, seed);
    for (const side of SIDES) {
      const rows = rootRows(root, side);
      expect(missingMoves(root, side, rows), side).toEqual([]);
      expect(rows.length, side).toBeLessThanOrEqual(16 + movesOffered(root, side, 0).length + movesOffered(root, side, 1).length);
    }
  });

  test.each(GAMES)('$name singles: the root flag leaves the list as it is', rules => {
    const battle = battleOf(rules.singles, ...seededTeams(rules, rules.singles, 7, 2));
    const root = createRootPosition(JSON.stringify(State.serializeBattle(battle)));
    for (const side of SIDES) expect(rootRows(root, side)).toEqual(searchOptions(root, side, { tera: true }));
  });
});

describe('a held slot keeps its bound in the root rows', () => {
  test('Whimsicott flinched to Fake Out: the added rows hold moves after Fake Out, never a switch or Prankster Protect', () => {
    const root = sceneRoot();
    const battle = copyOf(positionBattle(root));
    battle.prng = new FixedDice({ chance: true });
    const mark = battle.log.length;
    battle.choose('p1', 'move fakeout 1, move wavecrash 2');
    battle.choose('p2', 'move tailwind, move protect');
    const played = parsePlayedActionsDoubles(battle.log.slice(mark));
    expect(played.held?.p2?.[0]).toBeTruthy();
    const rows = searchOptions(root, 'p2', { tera: true, keep: played.p2Slots, played, root: true });
    // The cut comes in the order of the legal list; a row behind it is an added one.
    const legal = legalChoices(root, 'p2', { tera: true, partner: played.p2Slots }).map(option => option.choice);
    const places = rows.map(row => legal.indexOf(row.choice));
    const added = rows.slice(places.findIndex((place, index) => index > 0 && place < places[index - 1]));
    const bound = playedBoundsOf(positionBattle(root), played)!.p2!;
    expect(added.length).toBeGreaterThan(0);
    expect(rowsWithinBounds(added, played.p2Slots!, bound)).toEqual(added);
    expect(added.every(row => moveAt(row, 0) !== undefined)).toBe(true);
    const standing = new Set(rowsWithinBounds(rows, played.p2Slots!, bound).map(row => moveAt(row, 0)));
    expect(['encore', 'moonblast', 'tailwind'].filter(id => !standing.has(id))).toEqual([]);
  });
});

describe('every reader of the doubles root holds the added rows', () => {
  const settings: EvalSettings = { depth: 1, samples: 1, mode: 'mcts', tera: true };
  const serialized = (): string => sceneRoot().serialized;

  test('the matrix root and the worker-pool root', async () => {
    const root = sceneRoot();
    const { p1Options, p2Options } = rootOptions(root, settings, false);
    expect(missingMoves(root, 'p1', p1Options)).toEqual([]);
    expect(missingMoves(root, 'p2', p2Options)).toEqual([]);
    const info = await createLocalExecutor(serialized()).choices(true);
    expect(info.p1.map(option => option.choice)).toEqual(p1Options.map(option => option.choice));
    expect(info.p2.map(option => option.choice)).toEqual(p2Options.map(option => option.choice));
  });

  test('the tree root', () => {
    const root = sceneRoot();
    const tree = mctsRoot(serialized(), settings);
    expect(missingMoves(root, 'p1', tree.p1Options)).toEqual([]);
    expect(missingMoves(root, 'p2', tree.p2Options)).toEqual([]);
  }, 300_000);

  test('the engine request', () => {
    const root = sceneRoot();
    const request = engineRequestFor(serialized());
    const asOptions = (list: { id: string; label: string }[]): ChoiceOption[] => list.map(({ id, label }) => ({ choice: id, label }));
    expect(missingMoves(root, 'p1', asOptions(request.options.p1))).toEqual([]);
    expect(missingMoves(root, 'p2', asOptions(request.options.p2))).toEqual([]);
  });

  test('a played line whose first step is an added row resolves', () => {
    const root = sceneRoot();
    const added = rootRows(root, 'p2').find(option => moveAt(option, 0) === 'tailwind')!;
    const reply = rootRows(root, 'p1')[0];
    const lines = playLines(serialized(), 'standard', {
      tera: true,
      requests: [{ side: 'p2', label: added.label, for: ['engine'], visits: 1, donors: [[{ p1: reply.label, p2: added.label, visits: 1 }]] }],
    });
    expect(lines[0]?.cut).toBeUndefined();
    expect(lines[0]?.steps.length).toBe(1);
  });
});
