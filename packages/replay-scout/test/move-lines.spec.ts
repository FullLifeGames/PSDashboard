import { describe, expect, test } from 'vitest';
import { duel, head, pokemonOf, read } from './logs';

const chomp = (lines: string[]) => pokemonOf(duel(...lines), 'p1', 'Garchomp');

describe('moves of the set', () => {
  test('a used move is one; Struggle is none', () => {
    expect(chomp(['|move|p1a: Chomp|Earthquake|p2a: Gholdengo', '|move|p1a: Chomp|Struggle|p2a: Gholdengo']).moves)
      .toEqual(['Earthquake']);
  });

  test('a Max move hides the move it came from', () => {
    expect(chomp(['|move|p1a: Chomp|Max Quake|p2a: Gholdengo', '|move|p1a: Chomp|G-Max Wildfire|p2a: Gholdengo']).moves)
      .toEqual([]);
  });

  test('a Z-move shows its crystal; a Z status move shows the move and the crystal of its type', () => {
    const game = read([...head('[Gen 7] OU', 7), '|switch|p1a: Tapu Lele|Tapu Lele|100/100', '|switch|p2a: Arceus|Arceus|100/100',
      '|turn|1', '|-zpower|p1a: Tapu Lele', '|move|p1a: Tapu Lele|Shattered Psyche|p2a: Arceus|[zeffect]',
      '|move|p2a: Arceus|Z-Refresh|p2a: Arceus|[anim]Refresh']);
    expect(pokemonOf(game, 'p1', 'Tapu Lele')).toMatchObject({ moves: [], items: ['Psychium Z'] });
    expect(pokemonOf(game, 'p2', 'Arceus')).toMatchObject({ moves: ['Refresh'], items: ['Normalium Z'] });
  });

  test('a move another move called or an ability used is none, and the ability shows', () => {
    const game = duel('|move|p1a: Chomp|Metronome|p1a: Chomp', '|move|p1a: Chomp|Flamethrower|p2a: Gholdengo|[from]move: Metronome',
      '|move|p2a: Gholdengo|Stealth Rock|p1a: Chomp|[from]ability: Magic Bounce');
    expect(pokemonOf(game, 'p1', 'Garchomp').moves).toEqual(['Metronome']);
    expect(pokemonOf(game, 'p2', 'Gholdengo')).toMatchObject({ moves: [], abilities: ['Magic Bounce'] });
  });

  test('a move that could not be used is one; a status that stopped the Pokémon is none', () => {
    expect(chomp(['|cant|p1a: Chomp|move: Taunt|Swords Dance', '|cant|p1a: Chomp|slp']).moves).toEqual(['Swords Dance']);
  });

  test('Forewarn names a move of the Pokémon given as [of]', () => {
    const game = duel('|-activate|p2a: Gholdengo|ability: Forewarn|Earthquake|[of] p1a: Chomp');
    expect(pokemonOf(game, 'p1', 'Garchomp').moves).toEqual(['Earthquake']);
  });
});

describe('Transform', () => {
  test('a transformed Pokémon uses the moves of the one it copied, through a copy of a copy', () => {
    const game = read([...head('[Gen 9] Anything Goes'), '|switch|p1a: Ditto|Ditto|100/100', '|switch|p2a: Gholdengo|Gholdengo|100/100',
      '|-transform|p1a: Ditto|p2a: Gholdengo|[from] ability: Imposter', '|turn|1', '|move|p1a: Ditto|Make It Rain|p2a: Gholdengo',
      '|switch|p2a: Mew|Mew|100/100', '|move|p2a: Mew|Transform|p1a: Ditto', '|-transform|p2a: Mew|p1a: Ditto', '|turn|2',
      '|move|p2a: Mew|Shadow Ball|p1a: Ditto']);
    expect(pokemonOf(game, 'p1', 'Ditto').moves).toEqual([]);
    expect(pokemonOf(game, 'p2', 'Gholdengo').moves).toEqual(['Make It Rain', 'Shadow Ball']);
    expect(pokemonOf(game, 'p2', 'Mew').moves).toEqual(['Transform']);
  });

  test('a switch-out ends it', () => {
    const game = read([...head(), '|switch|p1a: Mew|Mew|100/100', '|switch|p2a: Chomp|Garchomp, F|100/100', '|turn|1',
      '|move|p1a: Mew|Transform|p2a: Chomp', '|-transform|p1a: Mew|p2a: Chomp', '|switch|p1a: Corv|Corviknight, M|100/100',
      '|turn|2', '|switch|p1a: Mew|Mew|100/100', '|turn|3', '|move|p1a: Mew|Psychic|p2a: Chomp']);
    expect(pokemonOf(game, 'p1', 'Mew').moves).toEqual(['Transform', 'Psychic']);
    expect(pokemonOf(game, 'p2', 'Garchomp').moves).toEqual([]);
  });
});
