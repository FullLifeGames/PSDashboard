import { describe, expect, test } from 'vitest';
import { duel, pokemonOf } from './logs';

const itemsOf = (lines: string[]) => {
  const game = duel(...lines);
  return [pokemonOf(game, 'p1', 'Garchomp').items, pokemonOf(game, 'p2', 'Gholdengo').items];
};

describe('items of the set', () => {
  test.each([
    ['an item shown on its own', ['|-item|p1a: Chomp|Air Balloon'], [['Air Balloon'], []]],
    ['an item used up', ['|-enditem|p2a: Gholdengo|Shuca Berry|[eat]'], [[], ['Shuca Berry']]],
    ['an item knocked off', ['|-enditem|p1a: Chomp|Rocky Helmet|[from] move: Knock Off|[of] p2a: Gholdengo'], [['Rocky Helmet'], []]],
    ['an item that heals its holder', ['|-heal|p2a: Gholdengo|100/100|[from] item: Leftovers'], [[], ['Leftovers']]],
    ['an item that hurts its holder', ['|-damage|p1a: Chomp|90/100|[from] item: Life Orb'], [['Life Orb'], []]],
    ['an item that hurts the attacker, held by [of]', ['|-damage|p2a: Gholdengo|83/100|[from] item: Rocky Helmet|[of] p1a: Chomp'],
      [['Rocky Helmet'], []]],
    ['an item Poltergeist names', ['|-activate|p2a: Gholdengo|move: Poltergeist|Choice Specs'], [[], ['Choice Specs']]],
    ['an item Frisk names', ['|-item|p2a: Gholdengo|Choice Scarf|[from] ability: Frisk|[of] p1a: Chomp'], [[], ['Choice Scarf']]],
  ])('%s', (_name, lines, expected) => {
    expect(itemsOf(lines)).toEqual(expected);
  });

  test('Trick shows the items each brought, and the item a Pokémon received is none of its set', () => {
    expect(itemsOf(['|move|p2a: Gholdengo|Trick|p1a: Chomp', '|-activate|p2a: Gholdengo|move: Trick|[of] p1a: Chomp',
      '|-item|p1a: Chomp|Choice Scarf|[from] move: Trick', '|-item|p2a: Gholdengo|Leftovers|[from] move: Trick',
      '|-heal|p2a: Gholdengo|100/100|[from] item: Leftovers']))
      .toEqual([['Leftovers'], ['Choice Scarf']]);
  });

  test('Thief shows the item of the Pokémon it took the item from', () => {
    expect(itemsOf(['|move|p1a: Chomp|Thief|p2a: Gholdengo', '|-item|p1a: Chomp|Leftovers|[from] move: Thief|[of] p2a: Gholdengo',
      '|-heal|p1a: Chomp|100/100|[from] item: Leftovers']))
      .toEqual([[], ['Leftovers']]);
  });

  test('a berry eaten by Bug Bite or flung at a Pokémon is the item of the one that lost it', () => {
    expect(itemsOf(['|move|p1a: Chomp|Bug Bite|p2a: Gholdengo',
      '|-enditem|p2a: Gholdengo|Sitrus Berry|[from] stealeat|[move] Bug Bite|[of] p1a: Chomp',
      '|-heal|p1a: Chomp|100/100|[from] item: Sitrus Berry']))
      .toEqual([[], ['Sitrus Berry']]);
    expect(itemsOf(['|move|p1a: Chomp|Fling|p2a: Gholdengo', '|-enditem|p1a: Chomp|Petaya Berry|[from] move: Fling',
      '|-boost|p2a: Gholdengo|spa|1|[from] item: Petaya Berry']))
      .toEqual([['Petaya Berry'], []]);
    expect(itemsOf(['|move|p1a: Chomp|Fling|p2a: Gholdengo', '|-damage|p2a: Gholdengo|97/100',
      '|-boost|p2a: Gholdengo|spa|1|[from] item: Petaya Berry', '|-enditem|p2a: Gholdengo|Weakness Policy',
      '|-boost|p2a: Gholdengo|atk|2|[from] item: Weakness Policy']))
      .toEqual([['Petaya Berry'], ['Weakness Policy']]);
  });

  test('a Mega Stone shows with the Mega Evolution', () => {
    expect(itemsOf(['|detailschange|p1a: Chomp|Garchomp-Mega, F', '|-mega|p1a: Chomp|Garchomp|Garchompite'])[0])
      .toEqual(['Garchompite']);
  });

  test('Sticky Barb belongs to the Pokémon that showed no other item, not to one that caught it', () => {
    expect(itemsOf(['|-damage|p2a: Gholdengo|88/100|[from] item: Sticky Barb',
      '|-enditem|p1a: Chomp|Rocky Helmet|[from] move: Knock Off|[of] p2a: Gholdengo',
      '|move|p1a: Chomp|Earthquake|p2a: Gholdengo', '|-damage|p1a: Chomp|88/100|[from] item: Sticky Barb']))
      .toEqual([['Rocky Helmet'], ['Sticky Barb']]);
  });
});
