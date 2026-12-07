import { buildCellTree } from '../dice/cell-tree.ts';
import { cellTurn } from '../endgame/cell-turn.ts';
import type { MatchupCache } from '../eval-function.ts';
import { positionBattle, type SimPosition } from '../forward-model.ts';
import { isDrag } from '../pair/log.ts';
import { leafValue } from './leaf.ts';
import { cellSeeds } from './root-quantile.ts';
import type { CellSample } from './cell-sampler.ts';

export const SEARCH_TREE_PLAYS = 48;

export const PAIR_TREE_PLAYS = 8;

export function treeCellSample(
  root: SimPosition, p1Choice: string, p2Choice: string, matchupCache: MatchupCache, firstChild: () => SimPosition, tied = false,
): CellSample | null {
  const maxPlays = positionBattle(root).gameType === 'doubles' ? PAIR_TREE_PLAYS : SEARCH_TREE_PLAYS;
  const tree = buildCellTree(cellTurn(root, p1Choice, p2Choice, cellSeeds(root, p1Choice, p2Choice)[0]), {
    representative: 'seed', maxPlays, estimate: true, holdRolls: true,
  });
  if (!tree.ok || tree.leaves.length < 2) return null;
  // A drag-in can sit on a branch the seed never took: the seed's own pick stays with the seeds
  if (tree.leaves.some(leaf => leaf.battle.log.slice(leaf.logStart).some(isDrag))) return null;
  const values = tree.leaves.map(leaf => leafValue(leaf.battle, matchupCache));
  // Leaves that read alike give that value exactly: a sum of shares can land one ulp off, and cells tie by exact value
  const value = values.every(read => read === values[0]) ? values[0] : tree.leaves.reduce((sum, leaf, index) => sum + leaf.share * values[index], 0);
  const ended = tree.leaves.every(leaf => leaf.battle.ended);
  const seed = { index: 0 };
  return { value, ended, firstChild: firstChild(), baseDraws: tied ? [{ ...seed, first: 'p1' }, { ...seed, first: 'p2' }] : [seed] };
}
