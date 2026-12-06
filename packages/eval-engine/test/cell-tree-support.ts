import { PRNG, type Battle } from '@pkmn/sim';
import { buildCellTree, type CellTree, type TreeLeaf, type TreeOptions } from '../src/dice/cell-tree';
import { boardFacts } from '../src/endgame/board-facts';
import { playClicks } from './dice-fixtures';
import { monOf } from './dice-sweep-support';
import { turnOf } from './flip-turn-support';

export type Clicks = { p1: string; p2: string };

export function treeOf(board: Battle, clicks: Clicks, options: Partial<TreeOptions> = {}): CellTree {
  return buildCellTree(turnOf(board, clicks), { representative: 'median', ...options });
}

export function leavesOf(board: Battle, clicks: Clicks, options: Partial<TreeOptions> = {}): TreeLeaf[] {
  const tree = treeOf(board, clicks, options);
  if (!tree.ok) throw new Error(`the tree fell back: ${tree.reason}`);
  return tree.leaves;
}

const streamOf = (index: number): [number, number, number, number] => {
  let state = Math.imul(index + 1, 0x9e3779b9);
  const next = (): number => {
    state = Math.imul(state ^ (state >>> 15), 0x85ebca6b) ^ (state >>> 13);
    return (state >>> 0) & 0xffff;
  };
  return [next(), next(), next(), next()];
};

export const critCount = (battle: Battle, start: number): number => battle.log.slice(start).filter(line => line.startsWith('|-crit|')).length;

export const moverOrder = (battle: Battle, start: number): string => battle.log.slice(start).filter(line => line.startsWith('|move|')).map(line => line.split('|')[2].slice(0, 3)).join(',');

export const outcomeOf = (battle: Battle, start: number, crits = true): string => {
  const target = monOf(battle, 'p2a');
  return `${boardFacts(battle)}|hurt ${target.hp < target.maxhp}${crits ? `|crits ${critCount(battle, start)}` : ''}`;
};

export const lightOutcome = (battle: Battle, start: number, crits = true): string => {
  const bodies = battle.sides.map(side => side.pokemon.map(body => [body.fainted, body.status, body.item, body.boosts, Object.keys(body.volatiles).sort(), body.hp < body.maxhp]));
  const conditions = battle.sides.map(side => Object.keys(side.sideConditions).sort());
  const field = [battle.field.weather, battle.field.terrain, Object.keys(battle.field.pseudoWeather).sort()];
  return JSON.stringify([bodies, conditions, field, battle.ended, crits ? critCount(battle, start) : 0]);
};

export function sharesBy(leaves: readonly TreeLeaf[], key: (leaf: TreeLeaf) => string): Map<string, number> {
  const shares = new Map<string, number>();
  for (const leaf of leaves) shares.set(key(leaf), (shares.get(key(leaf)) ?? 0) + leaf.share);
  return shares;
}

export const total = (leaves: readonly TreeLeaf[]): number => leaves.reduce((sum, leaf) => sum + leaf.share, 0);

export function rolloutsOf(board: Battle, clicks: Clicks, count: number, outcome: (battle: Battle, start: number) => string): Map<string, number> {
  const tally = new Map<string, number>();
  const turn = turnOf(board, clicks);
  for (let index = 0; index < count; index++) {
    const copy = turn.fork();
    copy.prng = new PRNG(streamOf(index));
    const start = copy.log.length;
    playClicks(copy, clicks);
    const key = outcome(copy, start);
    tally.set(key, (tally.get(key) ?? 0) + 1);
  }
  return tally;
}

export function disagreement(shares: ReadonlyMap<string, number>, tally: ReadonlyMap<string, number>, count: number): string[] {
  const bad: string[] = [];
  for (const key of new Set([...shares.keys(), ...tally.keys()])) {
    const share = shares.get(key) ?? 0;
    const seen = (tally.get(key) ?? 0) / count;
    if (Math.abs(seen - share) > 5 * Math.sqrt((share * (1 - share)) / count) + 1 / count) bad.push(`${key.slice(-60)}: tree ${share.toFixed(4)}, rollouts ${seen.toFixed(4)}`);
  }
  return bad;
}
