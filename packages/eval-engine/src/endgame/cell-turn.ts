import type { PRNGSeed } from '@pkmn/sim';
import type { SimPosition } from '../forward-model.ts';
import { forkBattle } from '../forward/position.ts';
import { applyChoice, resolveForcedSwitches } from '../forward/switches.ts';
import type { FlipTurn } from '../dice/flip.ts';
import type { ForcedDie } from '../dice/types.ts';

export function cellTurn(root: SimPosition, p1Choice: string, p2Choice: string, seed: PRNGSeed, ties?: readonly ForcedDie[]): FlipTurn {
  return {
    fork: () => forkBattle(root, seed),
    play: battle => {
      applyChoice(battle, 'p1', p1Choice);
      applyChoice(battle, 'p2', p2Choice);
      resolveForcedSwitches(battle, seed, { p1: p1Choice.split(' > ')[1], p2: p2Choice.split(' > ')[1] });
    },
    ties,
  };
}
