import type { Battle } from '@pkmn/sim';
import { classifyChild, observeOrder, planCellEvents, type CellEvent } from '../cell-blend.ts';
import { buildCellTree, MAX_TREE_PLAYS, mergeLeaves, type FallbackReason, type TreeLeaf } from '../dice/cell-tree.ts';
import type { SimPosition } from '../forward-model.ts';
import { toPosition } from '../forward/position.ts';
import { cellSeeds } from '../search/root-quantile.ts';
import { cellTurn } from './cell-turn.ts';
import type { EndgameChild, EndgameChildren } from './children.ts';
import { endgameKey } from './key.ts';

const PROVER_TREE_PLAYS = 48;

const lastPair = (battle: Battle): boolean => battle.sides.every(side => side.pokemon.filter(mon => !mon.fainted).length === 1);

function classKey(leaf: TreeLeaf, events: CellEvent[]): string | undefined {
  const log = leaf.battle.log.slice(leaf.logStart);
  const order = observeOrder([log], events);
  const key = order ? classifyChild(log, events, leaf.secondaries) : null;
  return key === null ? undefined : `${order}:${key}`;
}

export function treeChildren(root: SimPosition, battle: Battle, p1Choice: string, p2Choice: string): EndgameChildren | { fell: FallbackReason; plays: number } {
  const maxPlays = battle.gameType === 'doubles' && !lastPair(battle) ? PROVER_TREE_PLAYS : MAX_TREE_PLAYS;
  const tree = buildCellTree(cellTurn(root, p1Choice, p2Choice, cellSeeds(root, p1Choice, p2Choice)[0]), { representative: 'median', estimate: true, maxPlays });
  if (!tree.ok) return { fell: tree.reason, plays: tree.plays };
  const plan = planCellEvents(battle, p1Choice, p2Choice);
  const events = plan.kind === 'events' ? plan.events : null;
  const keyOf = (leaf: TreeLeaf): string | undefined => (events ? classKey(leaf, events) : undefined);
  const children: EndgameChild[] = mergeLeaves(tree.leaves, (position, leaf) => `${endgameKey(position)}|${keyOf(leaf) ?? ''}`).map(leaf => {
    const key = keyOf(leaf);
    return { position: toPosition(leaf.battle), weight: leaf.share, share: leaf.share, ended: leaf.battle.ended, ...(key ? { key } : {}), ...(leaf.rolled ? { rolled: true as const } : {}) };
  });
  return { children, unpriced: false, plain: events === null, spread: false, missing: [], events: events ?? [], tree: true, plays: tree.plays };
}
