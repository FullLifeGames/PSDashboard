import { describe, expect, test } from 'vitest';
import { duel, head, pokemonOf, read } from './logs';

const abilitiesOf = (lines: string[]) => {
  const game = duel(...lines);
  return [pokemonOf(game, 'p1', 'Garchomp').abilities, pokemonOf(game, 'p2', 'Gholdengo').abilities];
};
const swapIn = (side: 'p1' | 'p2', nickname: string, species: string) => `|switch|${side}a: ${nickname}|${species}|100/100`;

describe('who an ability belongs to', () => {
  test.each([
    ['an ability that shows itself', ['|-ability|p1a: Chomp|Rough Skin'], [['Rough Skin'], []]],
    ['an ability that hurts the attacker, held by [of]', ['|-damage|p2a: Gholdengo|90/100|[from] ability: Rough Skin|[of] p1a: Chomp'],
      [['Rough Skin'], []]],
    ['an ability that heals its holder, with the attacker as [of]',
      ['|-heal|p1a: Chomp|100/100|[from] ability: Water Absorb|[of] p2a: Gholdengo'], [['Water Absorb'], []]],
    ['an ability as an argument', ['|-activate|p2a: Gholdengo|ability: Good as Gold'], [[], ['Good as Gold']]],
    ['Frisk, held by [of]', ['|-item|p2a: Gholdengo|Choice Scarf|[from] ability: Frisk|[of] p1a: Chomp'], [['Frisk'], []]],
  ])('%s', (_name, lines, expected) => {
    expect(abilitiesOf(lines)).toEqual(expected);
  });
});

describe('abilities a Pokémon did not bring', () => {
  test('Trace shows the copied ability for the other Pokémon; the copy is none of the tracer\'s until it switches out', () => {
    const game = read([...head(), swapIn('p1', 'Gardevoir', 'Gardevoir, F'), swapIn('p2', 'Lando', 'Landorus-Therian, M'),
      '|-ability|p1a: Gardevoir|Intimidate|[from] ability: Trace|[of] p2a: Lando', '|-unboost|p2a: Lando|atk|1',
      '|-ability|p1a: Gardevoir|Intimidate|boost', '|turn|1', swapIn('p1', 'Corv', 'Corviknight, M'), '|turn|2',
      swapIn('p1', 'Gardevoir', 'Gardevoir, F'), '|-ability|p1a: Gardevoir|Trace']);
    expect(pokemonOf(game, 'p1', 'Gardevoir').abilities).toEqual(['Trace']);
    expect(pokemonOf(game, 'p2', 'Landorus-Therian').abilities).toEqual(['Intimidate']);
  });

  test('a copied ability that announced itself on the line before Trace\'s is none of the tracer\'s', () => {
    const game = read([...head(), swapIn('p1', 'Gardevoir', 'Gardevoir, F'), swapIn('p2', 'Wo-Chien', 'Wo-Chien'),
      '|-ability|p1a: Gardevoir|Tablets of Ruin', '|-ability|p1a: Gardevoir|Tablets of Ruin|[from] ability: Trace|[of] p2a: Wo-Chien']);
    expect(pokemonOf(game, 'p1', 'Gardevoir').abilities).toEqual(['Trace']);
    expect(pokemonOf(game, 'p2', 'Wo-Chien').abilities).toEqual(['Tablets of Ruin']);
  });

  test.each(['move: Skill Swap', 'Skill Swap'])('%s shows both abilities, and neither swapped one belongs to its new holder', effect => {
    expect(abilitiesOf(['|move|p2a: Gholdengo|Skill Swap|p1a: Chomp',
      `|-activate|p2a: Gholdengo|${effect}|Rough Skin|Good as Gold|[of] p1a: Chomp`,
      '|-damage|p2a: Gholdengo|90/100|[from] ability: Rough Skin|[of] p2a: Gholdengo']))
      .toEqual([['Rough Skin'], ['Good as Gold']]);
  });

  test('Skill Swap between allies shows no ability, and neither shows its own until it switches out', () => {
    const game = read([...head('[Gen 9] Doubles OU', 9, 'doubles'), swapIn('p1', 'Medicham', 'Medicham, M'), swapIn('p1', 'Regi', 'Regigigas'),
      '|turn|1', '|move|p1a: Medicham|Skill Swap|p1b: Regi', '|-activate|p1a: Medicham|Skill Swap|||[of] p1b: Regi',
      '|-start|p1a: Medicham|ability: Slow Start', '|-ability|p1b: Regi|Pure Power']);
    expect([pokemonOf(game, 'p1', 'Medicham').abilities, pokemonOf(game, 'p1', 'Regigigas').abilities]).toEqual([[], []]);
  });

  test.each([
    ['Role Play', '|-ability|p2a: Gholdengo|Rough Skin|Good as Gold|[from] move: Role Play|[of] p1a: Chomp', [['Rough Skin'], ['Good as Gold']]],
    ['an old Role Play line', '|-ability|p2a: Gholdengo|Rough Skin|[from] move: Role Play|[of] p1a: Chomp', [['Rough Skin'], []]],
  ])('%s shows the abilities from before, and the copy is none of the copier\'s', (_name, line, expected) => {
    expect(abilitiesOf([line, '|-damage|p1a: Chomp|90/100|[from] ability: Rough Skin|[of] p2a: Gholdengo'])).toEqual(expected);
  });

  test('Simple Beam shows the ability from before, and Simple is none of the target\'s', () => {
    expect(abilitiesOf(['|-ability|p1a: Chomp|Simple|Rough Skin|[from] move: Simple Beam', '|-ability|p1a: Chomp|Simple']))
      .toEqual([['Rough Skin'], []]);
  });

  test.each([
    ['an old', '|-activate|p2a: Gholdengo|ability: Mummy|Rough Skin|[of] p1a: Chomp'],
    ['a', '|-activate|p2a: Gholdengo|ability: Mummy|p1a: Chomp|[ability] Rough Skin'],
  ])('%s Mummy line shows the attacker\'s ability, and the Mummy it caught is none of its own', (_name, line) => {
    expect(abilitiesOf([line, '|-activate|p1a: Chomp|ability: Mummy|p2a: Gholdengo|[ability] Mummy'])).toEqual([['Rough Skin'], ['Mummy']]);
  });

  test('Imposter is Ditto\'s; an ability Ditto shows once transformed is the copied Pokémon\'s', () => {
    const game = read([...head('[Gen 9] VGC 2025 Reg G', 9, 'doubles'), swapIn('p1', 'Ditto', 'Ditto'), swapIn('p2', 'Calyrex', 'Calyrex-Shadow'),
      '|-transform|p1a: Ditto|p2a: Calyrex|[from] ability: Imposter', '|-ability|p1a: Ditto|As One', '|-ability|p1a: Ditto|Unnerve']);
    expect(pokemonOf(game, 'p1', 'Ditto').abilities).toEqual(['Imposter']);
    expect(pokemonOf(game, 'p2', 'Calyrex-Shadow').abilities).toEqual(['As One (Spectrier)']);
  });
});

describe('abilities that tell nothing of the set', () => {
  test('an ability shown after a Mega Evolution is the Mega\'s', () => {
    const game = read([...head('[Gen 6] OU', 6), swapIn('p1', 'Gyarados', 'Gyarados, M'), swapIn('p2', 'Lando', 'Landorus-Therian, M'),
      '|-ability|p1a: Gyarados|Intimidate|boost', '|turn|1', '|detailschange|p1a: Gyarados|Gyarados-Mega, M',
      '|-mega|p1a: Gyarados|Gyarados|Gyaradosite', '|-ability|p1a: Gyarados|Mold Breaker']);
    expect(pokemonOf(game, 'p1', 'Gyarados').abilities).toEqual(['Intimidate']);
  });

  test('a forme change that keeps the abilities keeps showing them', () => {
    const game = read([...head(), swapIn('p1', 'Palafin', 'Palafin, M'), swapIn('p2', 'Lando', 'Landorus-Therian, M'), '|turn|1',
      '|detailschange|p1a: Palafin|Palafin-Hero, M', swapIn('p1', 'Corv', 'Corviknight, M'), '|turn|2',
      swapIn('p1', 'Palafin', 'Palafin-Hero, M'), '|-activate|p1a: Palafin|ability: Zero to Hero']);
    expect(pokemonOf(game, 'p1', 'Palafin').abilities).toEqual(['Zero to Hero']);
  });

  test('As One shows by its full name, without the abilities it announces', () => {
    const game = read([...head(), swapIn('p1', 'Calyrex', 'Calyrex-Ice'), swapIn('p2', 'Lando', 'Landorus-Therian, M'),
      '|-ability|p1a: Calyrex|As One', '|-ability|p1a: Calyrex|Unnerve', '|turn|1', '|-ability|p1a: Calyrex|Chilling Neigh|boost']);
    expect(pokemonOf(game, 'p1', 'Calyrex-Ice').abilities).toEqual(['As One (Glastrier)']);
  });
});
