import { describe, expect, test } from 'vitest';
import { parsePostedSets } from '../src/index';
import { head, pokemonOf, read } from './logs';

const infobox = (body: string) => `/raw <div class="infobox">${body}</div>`;
const gliscor = 'Gliscor (M) @ Toxic Orb  <br />Ability: Poison Heal  <br />EVs: 248 HP &#x2f; 244 SpD &#x2f; 16 Spe  <br />'
  + 'Careful Nature  <br />- Swords Dance  <br />- Facade  <br />- Protect  <br />- Taunt  <br /><br />';
const glimmora = 'Rocks (Glimmora) (F) @ Focus Sash  <br />Ability: Toxic Debris  <br />Tera Type: Grass  <br />'
  + '- Stealth Rock  <br />- Mortal Spin  <br /><br />';
const team = (...sets: string[]) => infobox(`<details><summary>View team</summary>${sets.join('')}</details>`);

describe('parsing a post', () => {
  test('reads species, nickname, item, ability, Tera type and moves of each set', () => {
    expect(parsePostedSets(team(gliscor, glimmora))).toEqual([
      { nickname: null, species: 'Gliscor', item: 'Toxic Orb', ability: 'Poison Heal', teraType: null,
        moves: ['Swords Dance', 'Facade', 'Protect', 'Taunt'] },
      { nickname: 'Rocks', species: 'Glimmora', item: 'Focus Sash', ability: 'Toxic Debris', teraType: 'Grass',
        moves: ['Stealth Rock', 'Mortal Spin'] },
    ]);
  });

  test('a post of something else holds no sets', () => {
    expect(parsePostedSets(infobox('Pok&eacute;mon Showdown! damage calculator.'))).toEqual([]);
    expect(parsePostedSets('gg')).toEqual([]);
  });
});

describe('posts in a Game', () => {
  const game = (...chat: string[]) => read([...head(), '|switch|p1a: Gliscor|Gliscor, M|100/100',
    '|switch|p2a: Chomp|Garchomp, F|100/100', '|turn|1', '|move|p1a: Gliscor|Earthquake|p2a: Chomp', '|win|Alice', ...chat]);

  test('a player\'s posted set replaces what the log showed of that Pokémon', () => {
    expect(pokemonOf(game(`|c|+Alice|${infobox(gliscor)}`), 'p1', 'Gliscor'))
      .toMatchObject({ items: ['Toxic Orb'], abilities: ['Poison Heal'], moves: ['Swords Dance', 'Facade', 'Protect', 'Taunt'] });
  });

  test('a single set of a Pokémon the Game never showed is left out; a posted team adds it', () => {
    expect(game(`|c|☆Alice|${infobox(glimmora)}`).sides[0].team.map(pokemon => pokemon.species)).toEqual(['Gliscor']);
    const posted = game(`|c|☆Alice|${team(gliscor, glimmora)}`);
    expect(pokemonOf(posted, 'p1', 'Glimmora')).toMatchObject({ names: ['Rocks'], brought: false, moves: ['Stealth Rock', 'Mortal Spin'] });
  });

  test('a spectator\'s post changes no team', () => {
    expect(pokemonOf(game(`|c| Carol|${team(gliscor)}`), 'p1', 'Gliscor').moves).toEqual(['Earthquake']);
  });
});
