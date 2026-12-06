import { describe, expect, test } from 'vitest';
import { head, read } from './logs';

const opening = ['|switch|p1a: Chomp|Garchomp, F|100/100', '|switch|p2a: Gholdengo|Gholdengo|100/100', '|turn|1'];

describe('the header of a Game', () => {
  test('names the players, the rating, the format and whether the Game was rated', () => {
    const game = read([...head(), ...opening, '|win|Alice']);
    expect(game.sides.map(side => [side.side, side.player, side.rating])).toEqual([['p1', 'Alice', 1500], ['p2', 'Bob', undefined]]);
    expect(game).toMatchObject({ format: '[Gen 9] OU', formatId: 'gen9ou', gen: 9, gameType: 'singles', rated: true });
  });

  test('a tournament Game is not rated, and a Game with Team Preview says so', () => {
    const game = read(['|player|p1|Alice|1|', '|player|p2|Bob|2|', '|gametype|doubles', '|gen|9',
      '|tier|[Gen 9] VGC 2025 Reg G', '|rated|Tournament battle', '|teampreview', '|start']);
    expect(game).toMatchObject({ gameType: 'doubles', rated: false, teamPreview: true });
  });

  test('a player line without a name, written when a player leaves, keeps the name', () => {
    const game = read([...head(), ...opening, '|player|p2|', '|win|Alice']);
    expect(game.sides[1].player).toBe('Bob');
  });

  test('a log without a generation line takes the generation from the format', () => {
    const game = read(['|player|p1|Alice|1|', '|player|p2|Bob|2|', '|tier|[Gen 4] OU', '|start']);
    expect(game.gen).toBe(4);
  });
});

describe('how a Game ended', () => {
  test.each([
    ['faint', ['|faint|p2a: Gholdengo', '|win|Alice'], 'p1'],
    ['forfeit', ['|-message|Bob forfeited.', '|win|Alice'], 'p1'],
    ['timer', ['|-message|Alice lost due to inactivity.', '|win|Bob'], 'p2'],
    ['tie', ['|tie'], null],
    ['unfinished', [], null],
  ] as const)('%s', (end, lines, winner) => {
    const game = read([...head(), ...opening, ...lines]);
    expect([game.end, game.winner]).toEqual([end, winner]);
  });

  test('the winner line may spell the name otherwise', () => {
    expect(read([...head(), ...opening, '|win|alice']).winner).toBe('p1');
  });

  test('counts the turns and lists the faints with their turn', () => {
    const game = read([...head(), ...opening, '|turn|2', '|faint|p2a: Gholdengo', '|switch|p2a: Kingambit|Kingambit, M|100/100',
      '|turn|3', '|faint|p1a: Chomp', '|win|Bob']);
    expect(game.turns).toBe(3);
    expect(game.faints).toEqual([{ side: 'p2', pokemon: 'Gholdengo', turn: 2 }, { side: 'p1', pokemon: 'Garchomp', turn: 3 }]);
  });
});

describe('Terastallization', () => {
  test('the side keeps which Pokémon, into which type and on which turn; the Pokémon keeps its Tera type', () => {
    const game = read([...head(), ...opening, '|turn|2', '|-terastallize|p2a: Gholdengo|Fairy', '|win|Alice']);
    expect(game.sides[1].tera).toEqual({ pokemon: 'Gholdengo', type: 'Fairy', turn: 2 });
    expect(game.sides[1].team[0].teraTypes).toEqual(['Fairy']);
    expect(game.sides[0].tera).toBeUndefined();
  });
});
