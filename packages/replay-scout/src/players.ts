import { toId } from './ids.ts';
import type { ScoutGame, Side } from './types.ts';

/** The number of single-character edits that turn one text into the other. */
export function editDistance(first: string, second: string): number {
  if (!first.length) return second.length;
  let previous = Array.from({ length: second.length + 1 }, (_, index) => index);
  for (let row = 1; row <= first.length; row++) {
    const current = [row];
    for (let column = 1; column <= second.length; column++) {
      const cost = first[row - 1] === second[column - 1] ? 0 : 1;
      current[column] = Math.min(previous[column] + 1, current[column - 1] + 1, previous[column - 1] + cost);
    }
    previous = current;
  }
  return previous[second.length];
}

// A typo counts relative to the name's length, so a short name like "bob" does not match "tom".
const MAX_TYPOS = 3;
const acceptedTypos = (user: string): number => Math.min(MAX_TYPOS, Math.floor(user.length / 4));

/** The side a searched user played: a name that holds the search, else the closest one within a few typos. */
export function findSide(game: ScoutGame, user: string): Side | null {
  const wanted = toId(user);
  if (!wanted) return null;
  let found: { side: Side; name: string } | null = null;
  for (const { side, player } of game.sides) {
    const name = toId(player);
    const distance = editDistance(name, wanted);
    const closer = !found || editDistance(found.name, wanted) > distance;
    const take = name.includes(wanted)
      ? !found || !found.name.includes(wanted) || closer
      : distance <= acceptedTypos(wanted) && closer && !found?.name.includes(wanted);
    if (take) found = { side, name };
  }
  return found?.side ?? null;
}
