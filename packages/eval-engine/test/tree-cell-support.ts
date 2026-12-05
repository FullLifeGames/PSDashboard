import { PRNG, type PRNGSeed } from '@pkmn/sim';
import { expect } from 'vitest';
import type { MatchupCache } from '../src/eval-function';
import { playForcedTurn } from '../src/dice/play';
import type { DieName, DieTook, ForcedDie } from '../src/dice/types';
import { cellTurn } from '../src/endgame/cell-turn';
import { forkBattle } from '../src/forward/position';
import type { SimPosition } from '../src/forward-model';
import { leafValue } from '../src/search/leaf';
import { cellSeeds } from '../src/search/root-quantile';

export function forcedLeaf(root: SimPosition, p1Choice: string, p2Choice: string, cache: MatchupCache, forced: ForcedDie[], took: DieTook = 'applied'): number {
  const seed = cellSeeds(root, p1Choice, p2Choice)[0];
  const live = forkBattle(root, seed);
  const report = playForcedTurn({ live, forced, play: cellTurn(root, p1Choice, p2Choice, seed).play });
  expect(report.forced.map(die => die.took)).toEqual(forced.map(() => took));
  return leafValue(live, cache);
}

export const happens = (name: DieName, answer: boolean): ForcedDie => ({ name, result: { happens: answer } });

export const dieOf = (slot: string, moveId: string, kind: DieName['kind'], extra: Partial<DieName> = {}): DieName => ({ slot, moveId, kind, ...extra });

const CRIT_STAGE_0 = 24;

class CritScript extends PRNG {
  private readonly crits: boolean[];

  constructor(seed: PRNGSeed, crits: boolean[]) {
    super(seed);
    this.crits = [...crits];
  }

  override randomChance(numerator: number, denominator: number): boolean {
    const natural = super.randomChance(numerator, denominator);
    return denominator === CRIT_STAGE_0 ? (this.crits.shift() ?? natural) : natural;
  }
}

export function critLeaf(root: SimPosition, p1Choice: string, p2Choice: string, cache: MatchupCache, crits: boolean[]): number {
  const seed = cellSeeds(root, p1Choice, p2Choice)[0];
  const battle = forkBattle(root, seed);
  battle.prng = new CritScript(seed, crits);
  cellTurn(root, p1Choice, p2Choice, seed).play(battle);
  return leafValue(battle, cache);
}
