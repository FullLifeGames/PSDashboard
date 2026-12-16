import type { Battle, Pokemon } from '@pkmn/sim';
import { callHandler } from './handler.ts';
import { bodyInView, isolated } from './isolated.ts';

type TypeAndMoveHandler = (this: never, move: unknown, pokemon: unknown, target: unknown) => void;

const picking = new WeakMap<object, Map<string, TypeAndMoveHandler[]>>();

// A handler counts as picking when its source assigns `category`: no move named here, a new Dex entry joins by itself.
function handlersOf(dex: Battle['dex'], moveId: string): TypeAndMoveHandler[] {
  let byMove = picking.get(dex);
  if (!byMove) picking.set(dex, byMove = new Map());
  let handlers = byMove.get(moveId);
  if (!handlers) {
    const move = dex.moves.get(moveId) as unknown as Record<string, unknown>;
    handlers = ['onModifyType', 'onModifyMove']
      .map(key => move[key])
      .filter((handler): handler is TypeAndMoveHandler => typeof handler === 'function' && /\bcategory\s*=/.test(String(handler)));
    byMove.set(moveId, handlers);
  }
  return handlers;
}

/** Whether the simulator lets the user's stats, Tera state or foe decide the move's category at use. */
export function picksItsCategory(dex: Battle['dex'], moveId: string): boolean {
  return handlersOf(dex, moveId).length > 0;
}

/** The category the move takes at use for this user against this foe, from the Dex handlers on a read-only view of the battle. */
export function categoryAtUse(battle: Battle, user: Pokemon, foe: Pokemon, moveId: string): string {
  const { dex } = battle;
  const handlers = handlersOf(dex, moveId);
  const move = dex.getActiveMove(moveId);
  if (handlers.length === 0) return move.category;
  const view = isolated(battle);
  const [body, target] = [bodyInView(view, user), bodyInView(view, foe)];
  for (const handler of handlers) callHandler(handler, view, [move, body, target]);
  return move.category;
}
