import type { Battle } from '@pkmn/sim';
import { sideIndex } from '@fulllifegames/replay-core';
import { standingBody } from '../cell-defender.ts';
import { positionBattle } from '../forward-model.ts';
import type { ForcedWinCaveat } from '../types.ts';
import type { EndgameChild } from './children.ts';
import { delayMass, type DelayRead } from './delay-rule.ts';
import { critable, dominates, other, sumWithin, type Cell, type CellProof, type Proven, type Side } from './prover-order.ts';

const CAVEAT_RANK: Record<ForcedWinCaveat, number> = { none: 0, 'barring-crit': 1, 'middle-roll': 2, 'sampled-rolls': 3 };
export const worse = (a: ForcedWinCaveat, b: ForcedWinCaveat): ForcedWinCaveat => (CAVEAT_RANK[b] > CAVEAT_RANK[a] ? b : a);

const sampled = (root: Battle, cell: Cell): boolean => cell.plain && (root.gameType !== 'singles' || cell.spread);

function cellCaveat(root: Battle, cell: Cell, view: Cell, proofs: Proven[]): ForcedWinCaveat {
  if (cell.tree) return 'none';
  return sampled(root, cell) ? 'sampled-rolls' : survivedHit(root, view, proofs) ? 'barring-crit' : 'none';
}

// A defender hit by a critable move and still standing in a PROVEN child: the class plan never priced the crit.
function survivedHit(root: Battle, cell: Cell, proofs: Proven[]): boolean {
  for (const side of ['p1', 'p2'] as const) {
    const choice = side === 'p1' ? cell.p1Choice : cell.p2Choice;
    if (!critable(root, choice)) continue;
    const defender = standingBody(root.sides[sideIndex(other(side))]);
    if (!defender) continue;
    for (const [index, child] of cell.children.entries()) {
      if (proofs[index].mass === 0) continue;
      const after = positionBattle(child.position).sides[sideIndex(other(side))].pokemon.find(mon => mon.name === defender.name);
      if (after && !after.fainted && after.hp < defender.hp) return true;
    }
  }
  return false;
}

export function cellProof(root: Battle, cell: Cell, view: Cell, proofs: Proven[], read: DelayRead | null, side: Side): CellProof {
  let mass = 0;
  let reach = 0;
  let turns = 0;
  let delayShare = 0;
  let delay: string | undefined;
  let caveat = cellCaveat(root, cell, view, proofs);
  const credited: Array<[number, number[]]> = [];
  const credit = (share: number, proof: Proven, child: EndgameChild) => {
    mass += share * proof.mass;
    reach += share * proof.reach;
    credited.push([share, proof.within]);
    if (proof.mass > 0) {
      if (child.rolled && !child.ended) caveat = worse(caveat, 'middle-roll');
      turns = Math.max(turns, proof.turns);
      caveat = worse(caveat, proof.caveat);
      delay ??= proof.delay;
    }
  };
  proofs.forEach((proof, index) => (read?.delays[index] ? (delayShare += view.children[index].share) : credit(view.children[index].share, proof, view.children[index])));
  for (const gap of view.missing) {
    const index = view.children.findIndex(child => child.key !== undefined && dominates(child.key, gap.key, view.events, side));
    if (index >= 0) credit(gap.share, proofs[index], view.children[index]);
  }
  const within = sumWithin(credited, delayShare, turns + 1);
  if (read) {
    mass = delayMass(mass, delayShare);
    reach = delayMass(reach, delayShare);
    if (mass > 0) delay = read.move;
    // The delay children read as the cell itself (the parent with a weaker stall): the bar's open share is 1 - mass.
    read.delays.forEach((isDelay, index) => { if (isDelay) proofs[index] = { mass, reach, turns, caveat, within }; });
  }
  reach = Math.min(1, Math.max(mass, reach));
  return { cell: view, proofs, proven: { mass, reach, turns: turns + 1, caveat, within, ...(delay ? { delay } : {}) } };
}
