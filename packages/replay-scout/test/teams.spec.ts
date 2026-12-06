import { describe, expect, test } from 'vitest';
import { mergeTeams, teamKey, type ScoutPokemon } from '../src/index';
import { head, read } from './logs';

const pokemon = (species: string, fields: Partial<ScoutPokemon> = {}): ScoutPokemon => ({
  species, names: [], abilities: [], items: [], teraTypes: [], moves: [], lead: false, brought: true, ...fields,
});

describe('the key of a Team', () => {
  const game = (tier: string, gen: number, lead: string, preview: boolean) => read([
    ...head(tier, gen), ...(preview ? ['|teampreview'] : []), `|switch|p1a: ${lead}|${lead}|100/100`, '|turn|1',
    `|switch|p1a: ${lead === 'Starmie' ? 'Snorlax' : 'Starmie'}|${lead === 'Starmie' ? 'Snorlax' : 'Starmie'}|100/100`]);

  test('without Team Preview the lead is part of the Team', () => {
    const [first, second] = [game('[Gen 1] OU', 1, 'Starmie', false), game('[Gen 1] OU', 1, 'Snorlax', false)];
    expect(teamKey(first, first.sides[0])).toBe('gen1ou|Snorlax,Starmie|Starmie');
    expect(teamKey(first, first.sides[0])).not.toBe(teamKey(second, second.sides[0]));
  });

  test('with Team Preview the lead is a choice, and the same species make the same Team', () => {
    const [first, second] = [game('[Gen 9] OU', 9, 'Starmie', true), game('[Gen 9] OU', 9, 'Snorlax', true)];
    expect(teamKey(first, first.sides[0])).toBe('gen9ou|Snorlax,Starmie|');
    expect(teamKey(first, first.sides[0])).toBe(teamKey(second, second.sides[0]));
  });
});

describe('merging the views of several Games', () => {
  test('a Pokémon gathers everything each Game showed of it', () => {
    const merged = mergeTeams([
      [pokemon('Garchomp', { moves: ['Earthquake'], items: ['Rocky Helmet'], lead: true })],
      [pokemon('Garchomp', { moves: ['Spikes', 'Earthquake'], abilities: ['Rough Skin'] })],
    ]);
    expect(merged).toEqual([pokemon('Garchomp', {
      moves: ['Earthquake', 'Spikes'], items: ['Rocky Helmet'], abilities: ['Rough Skin'], lead: true,
    })]);
  });

  test('a forme matches its forme first, then its species; a shared nickname picks between two', () => {
    const merged = mergeTeams([
      [pokemon('Arceus', { forme: 'Arceus-Fairy', names: ['One'] }), pokemon('Arceus', { forme: 'Arceus-Ground', names: ['Two'] })],
      [pokemon('Arceus', { names: ['Two'], moves: ['Earthquake'] }), pokemon('Arceus', { forme: 'Arceus-Fairy', moves: ['Judgment'] })],
    ]);
    expect(merged.map(entry => [entry.forme, entry.moves])).toEqual([['Arceus-Fairy', ['Judgment']], ['Arceus-Ground', ['Earthquake']]]);
  });

  test('merging leaves the Games\' teams as they were', () => {
    const first = [pokemon('Garchomp', { moves: ['Earthquake'] })];
    mergeTeams([first, [pokemon('Garchomp', { moves: ['Spikes'] })]]);
    expect(first[0].moves).toEqual(['Earthquake']);
  });
});
