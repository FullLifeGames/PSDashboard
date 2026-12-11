import type { Battle, Pokemon } from '@pkmn/sim';
import { onCopy } from './action-order.ts';
import { copyOf, FixedDice } from './copy.ts';
import { guarded } from './guard.ts';

export interface PassedBoard { battle: Battle; body: Pokemon }

export function afterPivot(battle: Battle, user: Pokemon, pivotId: string, bench: Pokemon): PassedBoard | null {
  return guarded(battle, [], () => {
    const copy = copyOf(battle);
    copy.prng = new FixedDice({ chance: true });
    const [pivot, incoming] = [onCopy(copy, user), onCopy(copy, bench)];
    try {
      copy.actions.useMove(pivotId, pivot);
      if (pivot.switchFlag !== pivotId) return null;
      // The queue names the move as the switch's source effect and `Side.chooseSwitch` clears the flag first.
      pivot.switchFlag = false;
      if (!copy.actions.switchIn(incoming, pivot.position, copy.dex.moves.get(pivotId) as never)) return null;
    } catch {
      return null;
    }
    return { battle: copy, body: incoming };
  });
}

const stateOf = (body: Pokemon, held: string): string => JSON.stringify([
  body.hp, body.status, body.boosts, Object.keys(body.volatiles).filter(id => id !== held).sort(),
]);

export function hitStaysOnVolatile(battle: Battle, attacker: Pokemon, defender: Pokemon, moveId: string, held: string): boolean {
  if (!defender.volatiles[held] || battle.dex.moves.get(moveId).category === 'Status') return false;
  return guarded(battle, [], () => {
    const copy = copyOf(battle);
    copy.prng = new FixedDice({ chance: true, quantile: 0.99 });
    const [user, target] = [onCopy(copy, attacker), onCopy(copy, defender)];
    const before = stateOf(target, held);
    try {
      copy.actions.useMove(moveId, user, { target });
    } catch {
      return false;
    }
    return stateOf(target, held) === before;
  });
}
