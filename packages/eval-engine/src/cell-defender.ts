import type { Battle, Pokemon, Side } from '@pkmn/sim';
import { hazardConditions } from '@fulllifegames/replay-core';
import { isPivotMove } from './pivot-moves.ts';
import { afterPivot, queuePlace } from './sim-ask/index.ts';

/** The body a hit lands on; `incoming` while it waits on the bench for the turn's switch. */
export interface EventDefender {
  body: Pokemon;
  incoming: boolean;
  board?: Battle;
}

export const standingBody = (side: Side): Pokemon | null => side.active.find(body => body && !body.fainted) ?? null;

export const standingSlot = (side: Side): string => standingBody(side)?.getSlot() ?? `${side.id}a`;

export function moveIdOf(choice: string): string | null {
  const head = choice.split(' > ')[0].trim();
  const tokens = head.split(/\s+/);
  return tokens[0] === 'move' && tokens[1] ? tokens[1] : null;
}

function incomingBody(battle: Battle, oppIndex: 0 | 1, bench: string): EventDefender | null {
  const oppSide = battle.sides[oppIndex];
  if (Object.keys(oppSide.sideConditions ?? {}).some(id => hazardConditions(battle.dex).has(id))) return null;
  const body = oppSide.pokemon[Number(bench) - 1];
  return !body || body.fainted ? null : { body, incoming: true };
}

function acts(battle: Battle, first: [Pokemon, string], second: [Pokemon, string], chance: boolean): boolean | null {
  const [one, other] = [queuePlace(battle, first[0], first[1], chance), queuePlace(battle, second[0], second[1], chance)];
  if (one.priority !== other.priority) return one.priority > other.priority;
  return one.speed === other.speed ? null : one.speed > other.speed;
}

function pivotDefender(battle: Battle, oppIndex: 0 | 1, attack: [Pokemon, string], oppChoice: string): EventDefender | null {
  const [head, follow] = oppChoice.split(' > ');
  const pivotId = moveIdOf(head);
  const bench = /^switch\s+(\d+)$/.exec(follow.trim())?.[1];
  const user = standingBody(battle.sides[oppIndex]);
  if (!pivotId || !bench || !user || !isPivotMove(battle.dex, pivotId)) return null;
  const order = [false, true].map(chance => acts(battle, attack, [user, pivotId], chance));
  if (order[0] === null || order[0] !== order[1]) return null;
  if (order[0]) return { body: user, incoming: false };
  const found = incomingBody(battle, oppIndex, bench);
  if (!found || typeof battle.dex.moves.get(pivotId).selfSwitch !== 'string') return found;
  const passed = afterPivot(battle, user, pivotId, found.body);
  return passed ? { body: passed.body, incoming: true, board: passed.battle } : { body: user, incoming: false };
}

export function eventDefender(battle: Battle, oppIndex: 0 | 1, oppChoice: string, attack: [Pokemon, string]): EventDefender | null {
  const switchMatch = /^switch\s+(\d+)/.exec(oppChoice.trim());
  if (switchMatch) return incomingBody(battle, oppIndex, switchMatch[1]);
  if (oppChoice.includes(' > ')) return pivotDefender(battle, oppIndex, attack, oppChoice);
  const body = standingBody(battle.sides[oppIndex]);
  return body && { body, incoming: false };
}
