import { createMatchupCache, type MatchupCache } from '../eval-function.ts';
import { advancePosition, positionBattle, type SimPosition } from '../forward-model.ts';
import { perfCount } from '../perf-trace.ts';
import { solveMatrixGame } from '../rank.ts';
import { leafValue } from './leaf.ts';
import { cellSeeds } from './root-quantile.ts';

const POOL = 48;
const START = 6;
const JOIN = 3;
const SUPPORT = 3;
const MIN_SHARE = 0.02;
const FIRST_ANSWERS = 8;
// Slot 0 prices the root cell: a list picked on the draw that later grades it would favour that draw's luck.
const DRAW_SLOT = 7;

type Two<T> = readonly [T, T];
interface Rated { index: number; value: number }

const byValue = (rated: Rated[]): number[] => [...rated].sort((a, b) => b.value - a.value).map(entry => entry.index);

function heaviest(indices: number[], mix: number[]): { index: number; share: number }[] {
  const kept = indices.map((index, at) => ({ index, share: mix[at] })).filter(entry => entry.share > MIN_SHARE)
    .sort((a, b) => b.share - a.share).slice(0, SUPPORT);
  const total = kept.reduce((sum, entry) => sum + entry.share, 0);
  return kept.map(({ index, share }) => ({ index, share: share / total }));
}

/** Orders the first 48 pairs a side (choices, best hint first) by a small game of one draw a cell: best index first. */
export function smallGameOrder(position: SimPosition, choices: Two<string[]>, cache: MatchupCache = createMatchupCache(position.ruleset)): Two<number[]> {
  const pools = [choices[0].slice(0, POOL), choices[1].slice(0, POOL)] as const;
  const cells = new Map<number, number>();
  const at = (i: number, j: number): number => {
    const key = i * POOL + j;
    let value = cells.get(key);
    if (value === undefined) {
      const child = advancePosition(position, pools[0][i], pools[1][j], cellSeeds(position, pools[0][i], pools[1][j])[DRAW_SLOT]);
      cells.set(key, value = leafValue(positionBattle(child), cache));
    }
    return value;
  };
  const rate = (against: Two<{ index: number; share: number }[]>): Two<Rated[]> => [
    pools[0].map((_, i) => ({ index: i, value: against[1].reduce((sum, foe) => sum + foe.share * at(i, foe.index), 0) })),
    pools[1].map((_, j) => ({ index: j, value: -against[0].reduce((sum, foe) => sum + foe.share * at(foe.index, j), 0) })),
  ];
  const solved = (rows: Two<number[]>): Two<Rated[]> => {
    const { p1Mix, p2Mix } = solveMatrixGame(rows[0].map(i => rows[1].map(j => at(i, j))));
    return rate([heaviest(rows[0], p1Mix), heaviest(rows[1], p2Mix)]);
  };

  const lead = [{ index: 0, share: 1 }];
  const [first1, first2] = rate([lead, lead]).map(byValue);
  const start = (order: number[]): number[] => [...new Set([0, ...order])].slice(0, START);
  const rows: Two<number[]> = [start(first1), start(first2)];
  const asked = solved(rows).map(byValue);
  const joined = (side: 0 | 1): number[] => [...rows[side], ...asked[side].filter(index => !rows[side].includes(index)).slice(0, JOIN)];
  const [last1, last2] = solved([joined(0), joined(1)]).map(byValue);
  perfCount('root-list-games');
  perfCount('root-list-plays', cells.size);
  const order = (answers: number[], first: number[]): number[] => [...new Set([...answers.slice(0, FIRST_ANSWERS), ...first])];
  return [order(last1, first1), order(last2, first2)];
}
