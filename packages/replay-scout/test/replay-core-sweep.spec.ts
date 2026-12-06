import { readdirSync, readFileSync } from 'node:fs';
import * as championsMod from '@pkmn/mods/champions';
import { inferOpponentTeam, registerChampionsDex } from '@fulllifegames/replay-core';
import { expect, test } from 'vitest';
import { readGame, toId, type ScoutPokemon, type Side } from '../src/index';

registerChampionsDex(championsMod as never, (championsMod as unknown as { Formats: never }).Formats);

const FIXTURES = new URL('../../replay-core/test/fixtures/', import.meta.url);

type CoreTeam = ReturnType<typeof inferOpponentTeam>;
type CorePokemon = CoreTeam['pokemon'][number];

const known = (source: string) => source === 'revealed' || source === 'sheet';
const ids = (values: string[]) => new Set(values.map(toId));
const only = (first: Set<string>, second: Set<string>) => [...first].filter(value => !second.has(value)).sort();

function coreFacts(pokemon: CorePokemon): Record<string, Set<string>> {
  const item = pokemon.item.value.replace(/ \(consumed\)$/, '');
  return {
    moves: ids(pokemon.moves.filter(move => known(move.source)).map(move => move.name)),
    ability: ids(known(pokemon.ability.source) ? [pokemon.ability.value] : []),
    item: ids(known(pokemon.item.source) && item !== '(has item)' ? [item] : []),
    tera: ids(known(pokemon.teraType.source) ? [pokemon.teraType.value] : []),
  };
}

const scoutFacts = (pokemon: ScoutPokemon): Record<string, Set<string>> => ({
  moves: ids(pokemon.moves), ability: ids(pokemon.abilities), item: ids(pokemon.items), tera: ids(pokemon.teraTypes),
});

function differences(file: string, side: Side, core: CoreTeam, scout: ScoutPokemon[]): string[] {
  return core.pokemon.flatMap(pokemon => {
    const species = toId(pokemon.species.replace(/-\*$/, ''));
    // replay-core names a Pokémon that came in as a Mega by its base species.
    const twin = scout.find(entry => [entry.species, entry.forme ?? ''].some(name => toId(name) === species))
      ?? scout.find(entry => species.startsWith(toId(entry.species)) || toId(entry.species).startsWith(species));
    const where = `${file} ${side} ${pokemon.species}`;
    if (!twin) return [`${where}: missing`];
    const [ours, theirs] = [scoutFacts(twin), coreFacts(pokemon)];
    return Object.keys(ours).flatMap(kind => [
      ...only(theirs[kind], ours[kind]).map(value => `${where}: ${kind} only replay-core ${value}`),
      ...only(ours[kind], theirs[kind]).map(value => `${where}: ${kind} only replay-scout ${value}`),
    ]);
  });
}

// Each difference with the reason replay-scout reads it otherwise; a new or a vanished one fails the sweep.
const KNOWN: Record<string, string> = {
  'gen9natdexdraft-2713067801.json p1 Mesprit: item only replay-core lightclay': 'replay-core infers it from a screen\'s length',
  'gen9terapreviewdraft-2182991758.json p2 Latias: item only replay-core lightclay': 'replay-core infers it from a screen\'s length',
  'gen9natdexdraft-2713067801.json p1 Dragalge: ability only replay-core poisonpoint':
    'replay-core infers it from the species; replay-scout lists only what the log showed',
};

test('replay-scout shows what replay-core shows of each Pokémon in its fixtures, but for the known differences', () => {
  const found = readdirSync(FIXTURES).filter(file => file.endsWith('.json')).flatMap(file => {
    const log = (JSON.parse(readFileSync(new URL(file, FIXTURES), 'utf8')) as { log?: string }).log;
    if (!log) return [];
    const game = readGame(log);
    return game.sides.flatMap(side => differences(file, side.side, inferOpponentTeam(log, side.side), side.team));
  });
  expect(found.sort()).toEqual(Object.keys(KNOWN).sort());
});
