import { describe, expect, test } from 'vitest';
import { head, pokemonOf, read } from './logs';

const vgc = ['|player|p1|Alice|1|', '|player|p2|Bob|2|', '|gametype|doubles', '|gen|9', '|tier|[Gen 9] VGC 2025 Reg G',
  '|teampreview|4'];
const preview = (side: 'p1' | 'p2', ...species: string[]) => species.map(name => `|poke|${side}|${name}, L50|`);

describe('leads and the Pokémon brought', () => {
  test('in singles the first switch-in leads; one that comes in later does not', () => {
    const game = read([...head(), '|switch|p1a: Chomp|Garchomp, F|100/100', '|switch|p2a: Gholdengo|Gholdengo|100/100',
      '|turn|1', '|switch|p1a: Corv|Corviknight, M|100/100', '|turn|2']);
    expect(game.sides[0].team.map(pokemon => [pokemon.species, pokemon.lead, pokemon.brought]))
      .toEqual([['Garchomp', true, true], ['Corviknight', false, true]]);
  });

  test('with Team Preview the team holds all six, and only those that came in were brought', () => {
    const game = read([...vgc, ...preview('p1', 'Incineroar', 'Rillaboom', 'Flutter Mane', 'Amoonguss', 'Urshifu-*', 'Raging Bolt'),
      '|start', '|switch|p1a: Incineroar|Incineroar, L50, M|100/100', '|switch|p1b: Flutter Mane|Flutter Mane, L50|100/100',
      '|turn|1', '|switch|p1a: Urshifu|Urshifu-Rapid-Strike, L50, F|100/100', '|turn|2']);
    const team = game.sides[0].team;
    expect(team).toHaveLength(6);
    expect(team.filter(pokemon => pokemon.lead).map(pokemon => pokemon.species)).toEqual(['Incineroar', 'Flutter Mane']);
    expect(team.filter(pokemon => pokemon.brought).map(pokemon => pokemon.species))
      .toEqual(['Incineroar', 'Flutter Mane', 'Urshifu-Rapid-Strike']);
  });

  test('a forme the preview hid behind "-*" is the forme that came in', () => {
    const game = read([...vgc, ...preview('p1', 'Urshifu-*'), '|start', '|switch|p1a: Fist|Urshifu-Rapid-Strike, L50, F|100/100']);
    expect(game.sides[0].team[0]).toMatchObject({ species: 'Urshifu-Rapid-Strike', names: ['Fist'] });
  });
});

describe('names and formes', () => {
  test('a nickname is a name; a Pokémon without one has none, not even its base species', () => {
    const game = read([...head(), '|switch|p1a: Chomp|Garchomp, F|100/100', '|switch|p2a: Floette|Floette-Eternal, F|100/100']);
    expect(pokemonOf(game, 'p1', 'Garchomp').names).toEqual(['Chomp']);
    expect(pokemonOf(game, 'p2', 'Floette-Eternal').names).toEqual([]);
  });

  test('a Mega Evolution the log shows only as a details change gives the forme and its stone', () => {
    const game = read([...head('[Gen 6] OU', 6), '|switch|p1a: Venusaur|Venusaur, M|100/100', '|turn|1',
      '|detailschange|p1a: Venusaur|Venusaur-Mega, M']);
    expect(game.sides[0].team[0]).toMatchObject({ species: 'Venusaur', forme: 'Venusaur-Mega', items: ['Venusaurite'] });
  });

  test('an old Generation 1 log without the species names the Pokémon by its nickname', () => {
    const game = read([...head('[Gen 1] OU', 1), '|switch|p1a: Zapdos|, L68|100/100']);
    expect(game.sides[0].team.map(pokemon => pokemon.species)).toEqual(['Zapdos']);
  });

  test('two of one species under different nicknames stay apart', () => {
    const game = read([...head('[Gen 9] Anything Goes'), '|switch|p1a: One|Arceus-Fairy|100/100', '|turn|1',
      '|switch|p1a: Two|Arceus-Ground|100/100', '|turn|2', '|move|p1a: Two|Earthquake|p2a: Foe', '|turn|3',
      '|switch|p1a: One|Arceus-Fairy|100/100', '|move|p1a: One|Judgment|p2a: Foe']);
    expect(game.sides[0].team.map(pokemon => [pokemon.species, pokemon.moves]))
      .toEqual([['Arceus-Fairy', ['Judgment']], ['Arceus-Ground', ['Earthquake']]]);
  });
});

describe('Illusion', () => {
  test('what the disguise showed belongs to Zoroark, and so does the lead', () => {
    const game = read([...head(), ...preview('p1', 'Zoroark-Hisui', 'Gholdengo').map(line => line.replace(', L50', '')),
      '|switch|p1a: Gholdengo|Gholdengo|100/100', '|switch|p2a: Chomp|Garchomp, F|100/100', '|turn|1',
      '|move|p1a: Gholdengo|Shadow Ball|p2a: Chomp', '|-damage|p2a: Chomp|50/100',
      '|replace|p1a: Zoroark|Zoroark-Hisui, M', '|-end|p1a: Zoroark|Illusion', '|turn|2']);
    expect(pokemonOf(game, 'p1', 'Zoroark-Hisui')).toMatchObject({ moves: ['Shadow Ball'], lead: true, brought: true });
    expect(pokemonOf(game, 'p1', 'Gholdengo')).toMatchObject({ moves: [], lead: false, brought: false });
  });

  test('an item the disguise received by Trick is no item of Zoroark\'s, and the item it gave is', () => {
    const game = read([...head(), ...preview('p1', 'Zoroark-Hisui', 'Dragapult').map(line => line.replace(', L50', '')),
      '|switch|p1a: Dragapult|Dragapult, F|100/100', '|switch|p2a: Chomp|Garchomp, F|100/100', '|turn|1',
      '|move|p1a: Dragapult|Trick|p2a: Chomp', '|-activate|p1a: Dragapult|move: Trick|[of] p2a: Chomp',
      '|-item|p2a: Chomp|Choice Scarf|[from] move: Trick', '|-item|p1a: Dragapult|Custap Berry|[from] move: Trick',
      '|move|p2a: Chomp|Knock Off|p1a: Dragapult', '|replace|p1a: Zoroark|Zoroark-Hisui, M', '|-end|p1a: Zoroark|Illusion',
      '|-enditem|p1a: Zoroark|Custap Berry|[from] move: Knock Off|[of] p2a: Chomp']);
    expect(pokemonOf(game, 'p1', 'Zoroark-Hisui').items).toEqual(['Choice Scarf']);
    expect(pokemonOf(game, 'p1', 'Dragapult').items).toEqual([]);
    expect(pokemonOf(game, 'p2', 'Garchomp').items).toEqual(['Custap Berry']);
  });
});
