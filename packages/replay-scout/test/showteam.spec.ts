import { expect, test } from 'vitest';
import { pokemonOf, read } from './logs';

const vgc = ['|player|p1|Alice|1|', '|player|p2|Bob|2|', '|gametype|doubles', '|gen|9', '|tier|[Gen 9] VGC 2025 Reg G (Bo3)',
  '|poke|p1|Ogerpon-Hearthflame, L50, F|', '|poke|p1|Rillaboom, L50, M|', '|teampreview|4'];
const sheet = '|showteam|p1|Ogerpon-Hearthflame||HearthflameMask|MoldBreaker|IvyCudgel,FollowMe,SpikyShield,HornLeech|'
  + 'Adamant||F|||50|,,,,,Fire]Bushy|Rillaboom|AssaultVest|GrassySurge|FakeOut,WoodHammer,GrassyGlide,HighHorsepower|'
  + 'Adamant||M|||50|,,,,,Fire';

test('an Open Team Sheet gives each Pokémon its set, nickname and Tera type', () => {
  const game = read([...vgc, sheet, '|start', '|switch|p1a: Bushy|Rillaboom, L50, M|100/100']);
  expect(pokemonOf(game, 'p1', 'Ogerpon-Hearthflame')).toMatchObject({
    items: ['Hearthflame Mask'], abilities: ['Mold Breaker'], teraTypes: ['Fire'],
    moves: ['Ivy Cudgel', 'Follow Me', 'Spiky Shield', 'Horn Leech'],
  });
  expect(pokemonOf(game, 'p1', 'Rillaboom')).toMatchObject({
    names: ['Bushy'], items: ['Assault Vest'], abilities: ['Grassy Surge'],
    moves: ['Fake Out', 'Wood Hammer', 'Grassy Glide', 'High Horsepower'],
  });
});

test('a packed name that splitting at capitals cannot restore comes from the Dex table or from what the log showed', () => {
  const game = read([...vgc, '|start', '|switch|p1a: Ogerpon|Ogerpon-Hearthflame, L50, F|100/100',
    '|move|p1a: Ogerpon|U-turn|p2a: Foe', '|showteam|p1|Ogerpon-Hearthflame||HeavyDutyBoots|MoldBreaker|Uturn,WillOWisp|||F|||50|']);
  expect(pokemonOf(game, 'p1', 'Ogerpon-Hearthflame')).toMatchObject({ items: ['Heavy-Duty Boots'], moves: ['U-turn', 'Will-O-Wisp'] });
});

test('a sheet names the forme the team preview hid, and the Pokémon stays one', () => {
  const game = read([...vgc, '|poke|p1|Urshifu-*, L50, F|',
    '|showteam|p1|Urshifu-Rapid-Strike||ChoiceScarf|UnseenFist|SurgingStrikes,CloseCombat,Uturn,AquaJet||||||50|,,,,,Water']);
  expect(game.sides[0].team.map(pokemon => pokemon.species))
    .toEqual(['Ogerpon-Hearthflame', 'Rillaboom', 'Urshifu-Rapid-Strike']);
  expect(pokemonOf(game, 'p1', 'Urshifu-Rapid-Strike')).toMatchObject({ items: ['Choice Scarf'], abilities: ['Unseen Fist'] });
});
