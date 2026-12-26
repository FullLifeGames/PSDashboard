import type { Battle, Pokemon } from '@pkmn/sim';
import { onCopy, queuePlaces } from './action-order.ts';
import { copyOf, FixedDice } from './copy.ts';
import { guarded } from './guard.ts';
import { callHandler } from './handler.ts';
import { bodyInView, isolated } from './isolated.ts';

type Dex = Battle['dex'];
type TryHandler = (this: never, ...args: never[]) => unknown;
interface BodyTry { handler: TryHandler | null; firstTurn: boolean; sleepUsable: boolean }

const READS_ACTIONS = /\bactiveMoveActions\b/;
const tries = new WeakMap<Dex, Map<string, BodyTry>>();

function bodyTry(dex: Dex, moveId: string): BodyTry {
  let byId = tries.get(dex);
  if (!byId) tries.set(dex, byId = new Map());
  let found = byId.get(moveId);
  if (!found) {
    const move = dex.moves.get(moveId) as { onTry?: unknown; sleepUsable?: boolean };
    const handler = typeof move.onTry === 'function' ? move.onTry as TryHandler : null;
    const firstTurn = handler !== null && READS_ACTIONS.test(String(handler));
    const sleepUsable = move.sleepUsable === true;
    byId.set(moveId, found = { handler: firstTurn || sleepUsable ? handler : null, firstTurn, sleepUsable });
  }
  return found;
}

/** Whether the move's own Try handler reads the body's action count: a move for the first turn out only. */
export function firstTurnOnly(dex: Dex, moveId: string): boolean {
  return bodyTry(dex, moveId).firstTurn;
}

const sleepers = new WeakMap<Dex, Map<string, boolean>>();

function putsToSleep(dex: Dex, moveId: string): boolean {
  let byId = sleepers.get(dex);
  if (!byId) sleepers.set(dex, byId = new Map());
  let found = byId.get(moveId);
  if (found === undefined) {
    const move = dex.moves.get(moveId) as { status?: string; secondary?: { status?: string } | null; secondaries?: { status?: string }[] | null };
    found = move.status === 'slp' || [move.secondary, ...(move.secondaries ?? [])].some(effect => effect?.status === 'slp');
    byId.set(moveId, found);
  }
  return found;
}

export function queuesAhead(battle: Battle, foe: Pokemon, foeMove: string, body: Pokemon, moveId: string): boolean {
  const [aheadAt, behindAt] = [queuePlaces(battle, foe, foeMove), queuePlaces(battle, body, moveId)];
  return [false, true].some(chance => {
    const [ahead, behind] = [aheadAt(chance), behindAt(chance)];
    return ahead.priority > behind.priority || (ahead.priority === behind.priority && ahead.speed >= behind.speed);
  });
}

function withSleepClause(copy: Battle): void {
  if (!copy.field.pseudoWeather.sleepclausemod) copy.field.addPseudoWeather('sleepclausemod');
}

function sleepsAfterMove(battle: Battle, foe: Pokemon, foeMove: string, body: Pokemon, sleepClause: boolean): boolean {
  const copy = copyOf(battle);
  if (sleepClause) withSleepClause(copy);
  copy.prng = new FixedDice({ chance: true });
  const [user, target] = [onCopy(copy, foe), onCopy(copy, body)];
  try {
    copy.actions.useMove(foeMove, user, { target });
  } catch {
    return false;
  }
  return target.status === 'slp';
}

function sleepsBeforeActing(battle: Battle, body: Pokemon, moveId: string, sleepClause: boolean): boolean {
  return guarded(battle, [], () =>
    body.foes().some(foe => foe.moveSlots.some(slot =>
      !slot.disabled && slot.pp > 0 && putsToSleep(battle.dex, slot.id) && queuesAhead(battle, foe, slot.id, body, moveId) &&
      sleepsAfterMove(battle, foe, slot.id, body, sleepClause))));
}

/** Whether the move's own Try handler refuses `source` now (`entering`: just switched in); sleep may spare it. */
export function refusedByBody(battle: Battle, source: Pokemon, target: Pokemon, moveId: string, sleepClause = false, entering = false): boolean {
  const { handler, sleepUsable } = bodyTry(battle.dex, moveId);
  if (!handler) return false;
  const view = isolated(battle);
  const refused = guarded(battle, [], () => {
    const body = bodyInView(view, source);
    // `runMove` raises the count before the Try event, and no action is queued yet when a choice is made.
    body.activeMoveActions = entering ? 1 : body.activeMoveActions + 1;
    view.queue = { willAct: () => true } as never;
    const answer = callHandler(handler, view, [body, bodyInView(view, target), battle.dex.getActiveMove(moveId)]);
    return answer.ok && (answer.value === false || answer.value === null);
  });
  return refused && !(sleepUsable && sleepsBeforeActing(battle, source, moveId, sleepClause));
}
