import type { Battle, Pokemon } from '@pkmn/sim';
import { callHandler } from './handler.ts';
import { bodyInView, isolated } from './isolated.ts';

type TypeAndMoveHandler = (this: never, move: unknown, pokemon: unknown, target: unknown) => void;

const picking = new WeakMap<object, Map<string, TypeAndMoveHandler[]>>();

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

const refuseDice = (): never => {
  throw new Error('a category the dice pick');
};

const withoutDice = (handler: TypeAndMoveHandler): TypeAndMoveHandler => function (this: never, ...args) {
  return handler.apply(Object.create(this, { randomChance: { value: refuseDice }, random: { value: refuseDice } }) as never, args);
};

export function picksItsCategory(dex: Battle['dex'], moveId: string): boolean {
  return handlersOf(dex, moveId).length > 0;
}

export function categoryAtUse(battle: Battle, user: Pokemon, foe: Pokemon, moveId: string): string {
  const { dex } = battle;
  const handlers = handlersOf(dex, moveId);
  const move = dex.getActiveMove(moveId);
  if (handlers.length === 0) return move.category;
  const view = isolated(battle);
  const [body, target] = [bodyInView(view, user), bodyInView(view, foe)];
  for (const handler of handlers) callHandler(withoutDice(handler), view, [move, body, target]);
  return move.category;
}
