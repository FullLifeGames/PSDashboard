import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { NewGameRecord } from '../../../src/lib/new-game/record';
import { keepVariation, loadKeptVariation } from '../../../src/lib/kept-variation-store';
import { GAMES_INDEX_KEY, MAX_SAVED_GAMES, deleteGame, findGame, gameKey, listGames, loadGame, onGameEvicted, saveGame, type SavedGameRow } from '../../../src/lib/new-game/store';

const stand = (n: number, turns: number, format = '[Gen 9] OU'): NewGameRecord => ({
  recordVersion: 1, id: `newgame-${n}`, format: format === '[Gen 9] OU' ? 'gen9ou' : 'gen9doublesou', formatName: format,
  players: [`P${n}`, `Q${n}`], turns, seed: '1,2,3,4', updatedAt: new Date(Date.UTC(2026, 10, 1, 0, n)).toISOString(),
} as unknown as NewGameRecord);

const ids = () => listGames().map(row => row.id);

beforeEach(() => localStorage.clear());

describe('the 20-game store', () => {
  test('without a played turn goes first: the oldest game with no turn leaves, not the oldest game', () => {
    for (let n = 1; n <= MAX_SAVED_GAMES; n += 1) expect(saveGame(stand(n, n === 2 ? 0 : 5))).toBe(true);
    const gone: SavedGameRow[][] = [];
    const off = onGameEvicted(rows => gone.push(rows));
    expect(saveGame(stand(21, 3))).toBe(true);
    off();
    expect(listGames()).toHaveLength(MAX_SAVED_GAMES);
    expect(ids()).toContain('newgame-1');
    expect(ids()).not.toContain('newgame-2');
    expect(localStorage.getItem(gameKey('newgame-2'))).toBeNull();
    expect(gone).toHaveLength(1);
    expect(gone[0].map(row => row.id)).toEqual(['newgame-2']);
  });

  test('with every game played, the oldest leaves (doubles format rows included) and the notice carries its names and turns', () => {
    for (let n = 1; n <= MAX_SAVED_GAMES; n += 1) saveGame(stand(n, n, n === 1 ? '[Gen 9] Doubles OU' : '[Gen 9] OU'));
    const listener = vi.fn();
    const off = onGameEvicted(listener);
    saveGame(stand(21, 1));
    off();
    expect(ids()).not.toContain('newgame-1');
    expect(loadGame('newgame-1')).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][0][0]).toMatchObject({ id: 'newgame-1', formatName: '[Gen 9] Doubles OU', players: ['P1', 'Q1'], turns: 1 });
  });

  test('the game just saved never leaves, even when it has no turn and is the only one without', () => {
    for (let n = 1; n <= MAX_SAVED_GAMES; n += 1) saveGame(stand(n, 4));
    saveGame(stand(21, 0));
    expect(ids()[0]).toBe('newgame-21');
    expect(ids()).not.toContain('newgame-1');
  });

  test('a save below the limit evicts nothing and a re-save of a listed game keeps the count', () => {
    const listener = vi.fn();
    const off = onGameEvicted(listener);
    for (let n = 1; n <= MAX_SAVED_GAMES; n += 1) saveGame(stand(n, 2));
    saveGame(stand(7, 3));
    off();
    expect(listener).not.toHaveBeenCalled();
    expect(listGames()).toHaveLength(MAX_SAVED_GAMES);
  });
});

describe('a damaged list of saved games', () => {
  const damaged = [null, 7, 'x', [], {}, { id: 'newgame-90' }, { id: 'newgame-91', formatName: '[Gen 9] OU', players: null, turns: 1, updatedAt: '' }];

  test('keeps the good rows, singles and doubles, for the list, a find and a delete', () => {
    saveGame(stand(1, 3));
    saveGame(stand(2, 4, '[Gen 9] Doubles OU'));
    const good = listGames();
    localStorage.setItem(GAMES_INDEX_KEY, JSON.stringify([...damaged, ...good]));
    expect(listGames()).toEqual(good);
    expect(findGame(record => record.id === 'newgame-1')?.id).toBe('newgame-1');
    expect(deleteGame('newgame-2').map(row => row.id)).toEqual(['newgame-1']);
  });

  test('saves the next game, and a bad row takes no place in the 20', () => {
    for (let n = 1; n < MAX_SAVED_GAMES; n += 1) saveGame(stand(n, 4));
    localStorage.setItem(GAMES_INDEX_KEY, JSON.stringify([...damaged, ...listGames()]));
    const listener = vi.fn();
    const off = onGameEvicted(listener);
    expect(saveGame(stand(MAX_SAVED_GAMES, 4))).toBe(true);
    off();
    expect(listener).not.toHaveBeenCalled();
    expect(listGames()).toHaveLength(MAX_SAVED_GAMES);
  });
});

describe('a game takes its kept variation with it', () => {
  const keep = (n: number) => keepVariation(`newgame-${n}`, {
    version: 1, startTurn: 1, entries: [{ turnNumber: 1 }], turns: 1, updatedAt: n, logLength: 1, tipHp: '',
  });

  test('on delete', () => {
    saveGame(stand(1, 3));
    keep(1);
    deleteGame('newgame-1');
    expect(loadKeptVariation('newgame-1')).toBeNull();
  });

  test('on eviction by the 21st game', () => {
    for (let n = 1; n <= MAX_SAVED_GAMES; n += 1) saveGame(stand(n, 4));
    keep(1);
    keep(2);
    saveGame(stand(MAX_SAVED_GAMES + 1, 4));
    expect(loadKeptVariation('newgame-1')).toBeNull();
    expect(loadKeptVariation('newgame-2')).not.toBeNull();
  });
});
