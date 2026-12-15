import { describe, expect, test } from 'vitest';
import { editDistance, findSide, type ScoutGame } from '../src/index';
import { head, read } from './logs';

const between = (first: string, second: string): ScoutGame =>
  read(head().map(line => line.replace('|Alice|', `|${first}|`).replace('|Bob|', `|${second}|`)));

test('the edit distance counts insertions, deletions and replacements', () => {
  expect([editDistance('', 'abc'), editDistance('kitten', 'sitting'), editDistance('same', 'same')]).toEqual([3, 3, 0]);
});

describe('the side a searched user played', () => {
  test.each([
    ['the exact name', 'Soulwind', 'Someone', 'soulwind', 'p1'],
    ['a name that holds the search', 'Someone', 'Soulwind Alt', 'soulwind', 'p2'],
    ['a name a typo away', 'Soulwlnd', 'Someone', 'soulwind', 'p1'],
    ['the closer of two names a typo away', 'Soulwlnd', 'Soulwind', 'soulwinf', 'p2'],
    ['a name that holds the search before one a typo away', 'Soulwinds', 'Soulwlnd', 'soulwind', 'p1'],
    ['no side for a short search that is a typo away', 'tom', 'Alice', 'bob', null],
    ['no side for an empty search', 'Alice', 'Bob', '  ', null],
  ])('%s', (_name, first, second, user, side) => {
    expect(findSide(between(first, second), user)).toBe(side);
  });
});
