import type { MatchupCache } from '../eval-function.ts';
import type { positionBattle, SimPosition } from '../forward-model.ts';
import type { RollScripts } from '../forward/scripted-prng.ts';
import type { CellBlend, CellBlendClass, CellDraw } from '../types.ts';
import type { CellSample } from './cell-sampler.ts';
import { randomCallPair, tieOrderScripts } from './leaf.ts';
import { treeCellSample } from './tree-cell.ts';

// Class keys carry the order prefix (`p1:hit-kill`), as the pair plan's tie cells and the tree's root keys write them.
function mixOrders(first: CellSample, second: CellSample): CellSample {
  const mixed: CellSample = { value: (first.value + second.value) / 2, ended: first.ended && second.ended, firstChild: first.firstChild };
  const diagnostic = first.diagnostic ?? second.diagnostic;
  if (diagnostic) mixed.diagnostic = diagnostic;
  const ordered = (order: 'p1' | 'p2', sample: CellSample): CellDraw[] => (sample.baseDraws ?? [{ index: 0 }]).map(draw => ({ ...draw, first: order }));
  mixed.baseDraws = [...ordered('p1', first), ...ordered('p2', second)];
  if (!first.blend || !second.blend) return mixed;
  const prefixed = (order: string, blend: CellBlend, hasFirst: boolean): CellBlendClass[] =>
    blend.classes.map(cls => ({ ...cls, key: `${order}:${cls.key}`, weight: cls.weight / 2, hasFirst: hasFirst && cls.hasFirst }));
  mixed.blend = { classes: [...prefixed('p1', first.blend, true), ...prefixed('p2', second.blend, false)], firstLeaf: first.blend.firstLeaf };
  const children = (order: string, sample: CellSample) => [...(sample.classChildren ?? [])].map(([key, child]) => [`${order}:${key}`, child] as const);
  mixed.classChildren = new Map([...children('p1', first), ...children('p2', second)]);
  return mixed;
}

export function tiedSample(
  root: SimPosition, rootBattle: ReturnType<typeof positionBattle>, p1Choice: string, p2Choice: string, matchupCache: MatchupCache,
  classPlan: boolean, price: (scripts: RollScripts) => CellSample, firstChild: (scripts: RollScripts) => SimPosition,
): CellSample {
  const orders = tieOrderScripts(p1Choice, p2Choice);
  const tree = !classPlan && !randomCallPair(rootBattle, p1Choice, p2Choice) ? treeCellSample(root, p1Choice, p2Choice, matchupCache, () => firstChild(orders.p1), true) : null;
  return tree ?? mixOrders(price(orders.p1), price(orders.p2));
}
