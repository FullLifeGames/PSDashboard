import { perfCount } from '../perf-trace.ts';
import { solveMatrixGame } from '../rank.ts';
import type { RootList } from '../types.ts';

/** The rounds of the small game that orders the pairs of a doubles root; pure, so any realm can drive it. */

const START = 6;
const JOIN = 3;
const SUPPORT = 3;
const MIN_SHARE = 0.02;
const SAME_TURN = 0.01;

type Two<T> = readonly [T, T];
interface Rated { index: number; value: number }
interface Share { index: number; share: number }

/** A pair of side 1 against a pair of side 2, by their places in the two pools. */
export type PairCell = readonly [number, number];
/** Hands out the cells it needs, takes their values in the same order, and ends with both pools, best pair first. */
export type SmallGame = Generator<PairCell[], RootList, number[]>;

const byValue = (rated: Rated[]): number[] => [...rated].sort((a, b) => b.value - a.value).map(entry => entry.index);

function heaviest(indices: number[], mix: number[]): Share[] {
  const kept = indices.map((index, at) => ({ index, share: mix[at] })).filter(entry => entry.share > MIN_SHARE)
    .sort((a, b) => b.share - a.share).slice(0, SUPPORT);
  const total = kept.reduce((sum, entry) => sum + entry.share, 0);
  return kept.map(({ index, share }) => ({ index, share: share / total }));
}

// One of two pairs that share a click often never gets to its other one: Trick Room beside Protect under a knock-out.
function sameTurns(choices: readonly string[], values: number[][]): Set<number> {
  const clicks = choices.map(choice => choice.split(',').map(part => part.trim()));
  const same = new Set<number>();
  const ahead: number[] = [];
  for (const index of choices.keys()) {
    const twin = ahead.some(other => clicks[other].some((click, slot) => click === clicks[index][slot]) &&
      values[index].every((value, foe) => Math.abs(value - values[other][foe]) <= SAME_TURN));
    if (twin) same.add(index);
    else ahead.push(index);
  }
  return same;
}

function inTurn(answers: number[], first: number[], same: Set<number>): number[] {
  const waiting = (order: number[]): number[] => [...order.filter(index => !same.has(index)), ...order.filter(index => same.has(index))];
  const orders = [waiting(answers), waiting(first)];
  const placed = new Set<number>();
  while (placed.size < first.length) {
    for (const order of orders) {
      const next = order.find(index => !placed.has(index));
      if (next !== undefined) placed.add(next);
    }
  }
  return [...placed];
}

/** The game over both sides' pools, each in the order of its hints. */
export function* smallGame({ p1, p2 }: RootList): SmallGame {
  const cells = new Map<number, number>();
  const at = (i: number, j: number): number => cells.get(i * p2.length + j)!;
  function* price(wanted: PairCell[]): Generator<PairCell[], void, number[]> {
    const open = [...new Map(wanted.map(cell => [cell[0] * p2.length + cell[1], cell])).entries()].filter(([key]) => !cells.has(key));
    if (open.length === 0) return;
    const values = yield open.map(([, cell]) => cell);
    open.forEach(([key], index) => cells.set(key, values[index]));
  }
  const pools = [[...p1.keys()], [...p2.keys()]] as const;
  function* rate(against: Two<Share[]>): Generator<PairCell[], Two<Rated[]>, number[]> {
    yield* price([
      ...pools[0].flatMap(i => against[1].map(foe => [i, foe.index] as const)),
      ...pools[1].flatMap(j => against[0].map(foe => [foe.index, j] as const)),
    ]);
    return [
      pools[0].map(index => ({ index, value: against[1].reduce((sum, foe) => sum + foe.share * at(index, foe.index), 0) })),
      pools[1].map(index => ({ index, value: -against[0].reduce((sum, foe) => sum + foe.share * at(foe.index, index), 0) })),
    ];
  }
  function* solved(rows: Two<number[]>): Generator<PairCell[], { mix: Two<Share[]>; rated: Two<Rated[]> }, number[]> {
    yield* price(rows[0].flatMap(i => rows[1].map(j => [i, j] as const)));
    const { p1Mix, p2Mix } = solveMatrixGame(rows[0].map(i => rows[1].map(j => at(i, j))));
    const mix = [heaviest(rows[0], p1Mix), heaviest(rows[1], p2Mix)] as const;
    return { mix, rated: yield* rate(mix) };
  }

  const lead = [{ index: 0, share: 1 }];
  const [first1, first2] = (yield* rate([lead, lead])).map(byValue);
  const start = (order: number[]): number[] => [...new Set([0, ...order])].slice(0, START);
  const rows: Two<number[]> = [start(first1), start(first2)];
  const asked = (yield* solved(rows)).rated.map(byValue);
  const joined = (side: 0 | 1): number[] => [...rows[side], ...asked[side].filter(index => !rows[side].includes(index)).slice(0, JOIN)];
  const { mix, rated: [last1, last2] } = yield* solved([joined(0), joined(1)]);
  perfCount('root-list-games');
  perfCount('root-list-plays', cells.size);
  const same1 = sameTurns(p1, pools[0].map(i => mix[1].map(foe => at(i, foe.index))));
  const same2 = sameTurns(p2, pools[1].map(j => mix[0].map(foe => at(foe.index, j))));
  return { p1: inTurn(byValue(last1), first1, same1).map(index => p1[index]), p2: inTurn(byValue(last2), first2, same2).map(index => p2[index]) };
}
