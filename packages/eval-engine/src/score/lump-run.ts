import type { HealLump } from './heal-profile.ts';

const EPS = 1e-9;

export interface LumpRace {
  hp: number;
  absorb: number;
  incoming: number;
  movesFirst: boolean;
  budget: number;
  turnsWith: (spent: number) => number;
}

export interface LumpRun { turns: number; spent: number; left: number; fell: boolean }

export const lasts = ({ size, delay, spent }: HealLump, incoming: number): boolean => incoming * Math.max(delay + 1, spent[1]) < size - EPS;

// `landing` is the HP the heal meets: a click waits until it wastes nothing, as long as its user lives to see it.
const worthAClick = (landing: number, size: number, incoming: number): boolean =>
  landing > EPS && landing < 1 - EPS && (landing + size <= 1 + EPS || landing - incoming <= EPS);

function idleBeforeFall(asleep: number, turn: number, spent: number, turnsWith: LumpRace['turnsWith']): number {
  let idle = 0;
  while (idle < asleep && turnsWith(spent + idle) >= turn + idle) idle++;
  return idle;
}

/** A healer whose heals come in lumps against a foe that hits every turn, with the fewest heals its knockout needs. */
export function lumpRun({ size, delay, spent: costs }: HealLump, { hp, absorb, incoming, movesFirst, budget, turnsWith }: LumpRace): LumpRun {
  const healsAtOnce = movesFirst && delay === 0;
  const hitsToLand = healsAtOnce ? 0 : delay + 1;
  let spent = 0;
  let clicks = 0;
  let asleep = 0;
  let pending = 0;
  for (let turn = 1; turn <= budget; turn++) {
    const idle = idleBeforeFall(asleep, turn, spent, turnsWith);
    const turns = turnsWith(spent + idle);
    if (hp - (turns - turn + (movesFirst ? 0 : 1)) * incoming > EPS) return { turns, spent: spent + idle, left: hp, fell: turns > budget };
    const awake = asleep === 0 && pending === 0;
    if (awake && size <= absorb + EPS && worthAClick(hp - hitsToLand * incoming, size, incoming)) {
      absorb -= size;
      asleep = costs[Math.min(clicks++, 1)];
      if (healsAtOnce) hp = Math.min(1, hp + size);
      else pending = delay + 1;
    }
    if (asleep > 0) {
      asleep--;
      spent++;
    }
    if (hp - incoming <= EPS) return { turns: turn, spent, left: hp, fell: true };
    hp -= incoming;
    if (pending > 0 && --pending === 0) hp = Math.min(1, hp + size);
  }
  return { turns: Infinity, spent, left: hp, fell: true };
}
