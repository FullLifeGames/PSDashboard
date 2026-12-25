import type { MatchupCache } from '../eval-function.ts';
import { advancePosition, positionBattle, type SimPosition } from '../forward-model.ts';
import type { RootList } from '../types.ts';
import { leafValue } from './leaf.ts';
import { cellSeeds } from './root-quantile.ts';
import { smallGame } from './small-game.ts';

const DRAW_SLOT = 7;

/** One draw of the turn in a slot of its own: a list picked on slot 0, the root cell's, would favour its luck. */
export function listDraw(position: SimPosition, p1Choice: string, p2Choice: string, cache: MatchupCache): number {
  const child = advancePosition(position, p1Choice, p2Choice, cellSeeds(position, p1Choice, p2Choice)[DRAW_SLOT]);
  return leafValue(positionBattle(child), cache);
}

/** The pair clicks no move but stalling ones (Dex flag `stallingMove`): its turn is put off, and its static with it. */
export function putsOff(dex: ReturnType<typeof positionBattle>['dex'], choice: string): boolean {
  const moves = choice.split(',').map(part => part.trim().split(' ')).filter(([verb]) => verb === 'move');
  return moves.length > 0 && moves.every(([, id]) => dex.moves.get(id).stallingMove === true);
}

export function smallGameOrder(position: SimPosition, pools: RootList, cache: MatchupCache): RootList {
  const game = smallGame(pools);
  let step = game.next();
  while (!step.done) step = game.next(step.value.map(([i, j]) => listDraw(position, pools.p1[i], pools.p2[j], cache)));
  return step.value;
}
