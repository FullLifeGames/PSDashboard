import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { readGame, toId, type ScoutGame, type ScoutPokemon } from '../src/index';

const FIXTURES = new URL('./fixtures/csharp-reference/', import.meta.url);

interface ReferencePokemon {
  name: string;
  formName?: string;
  ability?: string;
  item?: string;
  teraType?: string;
  lead: boolean;
  moves: string[];
}

interface ReferenceSide {
  player: string;
  rating?: number;
  leads: string[];
  brought: string[];
  tera?: { pokemon: string; type: string; turn: number };
}

interface Reference {
  details: {
    gen: number; gameType: string; rated: boolean; teamPreview: boolean; turns: number; winner?: string; end: string;
    sides: ReferenceSide[]; faints: { side: string; pokemon: string; turn: number }[];
  };
  teams: ReferencePokemon[][];
}

type Facts = Record<string, unknown>;

const alternatives = (value?: string): string[] => (value ? value.split(' | ') : []);
const sorted = (values: string[]): string[] => [...values].sort();

const gameFacts = (game: ScoutGame): Facts => ({
  gen: game.gen, gameType: game.gameType, rated: game.rated, teamPreview: game.teamPreview, turns: game.turns,
  winner: game.winner ?? undefined, end: game.end, faints: game.faints.map(faint => `${faint.side} ${faint.pokemon} ${faint.turn}`),
});

const referenceGameFacts = ({ details }: Reference): Facts => ({
  gen: details.gen, gameType: details.gameType, rated: details.rated, teamPreview: details.teamPreview, turns: details.turns,
  winner: details.winner, end: details.end, faints: details.faints.map(faint => `${faint.side} ${faint.pokemon} ${faint.turn}`),
});

function sideFacts(game: ScoutGame, index: number): Facts {
  const side = game.sides[index];
  return {
    player: side.player, rating: side.rating,
    leads: side.team.filter(pokemon => pokemon.lead).map(pokemon => pokemon.species),
    brought: side.team.filter(pokemon => pokemon.brought).map(pokemon => pokemon.species),
    tera: side.tera && `${side.tera.pokemon} ${side.tera.type} ${side.tera.turn}`,
  };
}

const referenceSideFacts = (side: ReferenceSide): Facts => ({
  player: side.player, rating: side.rating, leads: side.leads, brought: side.brought,
  tera: side.tera && `${side.tera.pokemon} ${side.tera.type} ${side.tera.turn}`,
});

const pokemonFacts = (pokemon: ScoutPokemon, teamPreview: boolean): Facts => ({
  abilities: sorted(pokemon.abilities), items: sorted(pokemon.items), tera: sorted(pokemon.teraTypes),
  moves: sorted(pokemon.moves), lead: pokemon.lead && !teamPreview,
});

const referencePokemonFacts = (pokemon: ReferencePokemon): Facts => ({
  abilities: sorted(alternatives(pokemon.ability)), items: sorted(alternatives(pokemon.item)),
  tera: sorted(alternatives(pokemon.teraType)), moves: sorted(pokemon.moves), lead: pokemon.lead,
});

function compare(where: string, ours: Facts, theirs: Facts): string[] {
  return Object.keys(theirs).filter(key => JSON.stringify(ours[key]) !== JSON.stringify(theirs[key]))
    .map(key => `${where} ${key}: replay-scout ${JSON.stringify(ours[key])}, C# ${JSON.stringify(theirs[key])}`);
}

function teamDifferences(where: string, game: ScoutGame, index: number, reference: ReferencePokemon[]): string[] {
  const team = game.sides[index].team;
  const name = (pokemon: ScoutPokemon) => toId(pokemon.forme ?? pokemon.species);
  const matched = new Set<ScoutPokemon>();
  const differences = reference.flatMap(theirs => {
    const id = toId(theirs.formName ?? theirs.name);
    const ours = team.find(pokemon => !matched.has(pokemon) && name(pokemon) === id);
    if (!ours) return [`${where} ${theirs.formName ?? theirs.name}: only C#`];
    matched.add(ours);
    return compare(`${where} ${theirs.formName ?? theirs.name}`, pokemonFacts(ours, game.teamPreview), referencePokemonFacts(theirs));
  });
  return [...differences, ...team.filter(pokemon => !matched.has(pokemon)).map(pokemon => `${where} ${pokemon.forme ?? pokemon.species}: only replay-scout`)];
}

function differencesOf(id: string): string[] {
  const game = readGame(readFileSync(new URL(`logs/${id}.log`, FIXTURES), 'utf8'));
  const reference = JSON.parse(readFileSync(new URL(`expected/${id}.json`, FIXTURES), 'utf8')) as Reference;
  return [
    ...compare(id, gameFacts(game), referenceGameFacts(reference)),
    ...[0, 1].flatMap(index => [
      ...compare(`${id} p${index + 1}`, sideFacts(game, index), referenceSideFacts(reference.details.sides[index])),
      ...teamDifferences(`${id} p${index + 1}`, game, index, reference.teams[index]),
    ]),
  ];
}

const KNOWN: Record<string, string> = {};

test('replay-scout reads the reference logs as the C# Replay Scouter does, but for the known differences', () => {
  const ids = readdirSync(new URL('logs/', FIXTURES)).filter(file => file.endsWith('.log')).map(file => file.slice(0, -4));
  expect(ids.length).toBeGreaterThan(30);
  const found = ids.flatMap(differencesOf);
  expect(found.filter(difference => !(difference in KNOWN)), 'rewrite expected/ with the C# reader: Cmd reference logs expected').toEqual([]);
  expect(Object.keys(KNOWN).filter(difference => !found.includes(difference))).toEqual([]);
});
