import { Battle } from '@pkmn/sim';
import { dexOf, type RulesDex } from '../rules-dex.ts';
import { toId } from '../ids.ts';
import { guessedField, itemSetValue } from '../team-info.ts';
import { itemClauseLimit } from '../team/inferred-items.ts';
import type { RevealedPokemonInfo } from '../types.ts';
import type { InferrerState } from './inferrer-state.ts';

export interface ItemTell {
  id: string;
  name: string;
  detail: string;
}

/** Whether a move makes contact with `heldItem`: its `onModifyMove`, then `checkMoveMakesContact`; doubt is no. */
export function contactLands(dex: RulesDex, moveName: string, heldItem: string): boolean {
  const holder = { hasItem: (item: string | string[]) => [item].flat().map(toId).includes(heldItem), addVolatile: () => false };
  try {
    const move = dex.getActiveMove(moveName);
    const item = dex.items.get(heldItem) as { onModifyMove?: (this: never, ...args: never[]) => void };
    item.onModifyMove?.call({} as never, move as never, holder as never, null as never);
    return Battle.prototype.checkMoveMakesContact.call({} as never, move, holder as never, holder as never);
  } catch {
    return false;
  }
}

const breakers = new WeakMap<RulesDex, Map<string, string[]>>();

export function contactBreakers(dex: RulesDex, moveName: string): string[] {
  const byMove = breakers.get(dex) ?? new Map<string, string[]>();
  breakers.set(dex, byMove);
  let found = byMove.get(moveName);
  if (!found) {
    found = !contactLands(dex, moveName, '') ? [] : dex.items.all()
      .filter(item => item.exists && item.gen <= dex.gen && !item.isNonstandard && !contactLands(dex, moveName, item.id)).map(item => item.id);
    byMove.set(moveName, found);
  }
  return found;
}

export function noteItemTell(state: InferrerState, info: RevealedPokemonInfo, tell: ItemTell) {
  (state.itemTells ??= new Map()).set(info, tell);
}

export function noteContactTell(state: InferrerState, info: RevealedPokemonInfo, moveName: string, detail = 'A shown Rocky Helmet did not damage it on contact') {
  const dex = dexOf(state);
  const [id, ...others] = contactBreakers(dex, moveName);
  if (id && others.length === 0) noteItemTell(state, info, { id, name: dex.items.get(id).name, detail });
}

export type GuardEffect = { kind: 'damage' | 'boost' } | { kind: 'status'; status: string };

export interface Guard {
  id: string;
  name: string;
  charges: boolean;
  effect: GuardEffect;
}

type Handler = (this: unknown, ...args: unknown[]) => unknown;

function probeGuard(dex: RulesDex, move: ReturnType<RulesDex['moves']['get']>): Guard | null {
  const condition = (move.condition ?? {}) as Record<string, unknown>;
  for (const [name, charges] of [['onTryHit', false], ['onHit', true]] as const) {
    const handler = condition[name];
    if (typeof handler !== 'function') continue;
    const seen: GuardEffect[] = [];
    const source = { baseMaxhp: 100, volatiles: {}, getVolatile: () => undefined, trySetStatus: (status: string) => seen.push({ kind: 'status', status }) };
    const battle = {
      dex, NOT_FAIL: null, add: () => undefined, checkMoveBypassesProtect: () => false, checkMoveMakesContact: () => true,
      damage: () => seen.push({ kind: 'damage' }), boost: () => seen.push({ kind: 'boost' }),
    };
    try {
      (handler as Handler).call(battle, {}, source, dex.getActiveMove(move.id));
    } catch {
      continue;
    }
    if (seen[0]) return { id: move.id, name: move.name, charges, effect: seen[0] };
  }
  return null;
}

const guards = new WeakMap<RulesDex, Map<string, Guard | null>>();

export function guardOf(dex: RulesDex, moveName: string): Guard | null {
  const byMove = guards.get(dex) ?? new Map<string, Guard | null>();
  guards.set(dex, byMove);
  const id = toId(moveName);
  let found = byMove.get(id);
  if (found === undefined) {
    const move = dex.moves.get(id);
    found = move.exists && move.gen <= dex.gen ? probeGuard(dex, move) : null;
    byMove.set(id, found);
  }
  return found;
}

const HANDLERS: Record<GuardEffect['kind'], RegExp> = { damage: /^$/, boost: /^on(Ally)?(TryBoost|ChangeBoost)$/, status: /^on(Ally)?SetStatus$/ };

export function mayHideGuard(entry: object, guard: Guard): boolean {
  return Object.keys(entry).some(key => HANDLERS[guard.effect.kind].test(key));
}

export function typesHideGuard(dex: RulesDex, guard: Guard, types: readonly string[]): boolean {
  const { effect } = guard;
  return effect.kind === 'status' && types.some(type => (dex.types.get(type).damageTaken as Record<string, number>)[effect.status] === 3);
}

export function applyItemTells(state: InferrerState, log: string) {
  if (!state.itemTells) return;
  const limit = itemClauseLimit(log);
  const held = new Map<string, number>();
  const take = (id: string) => held.set(id, (held.get(id) ?? 0) + 1);
  for (const info of state.pokemonMap.values()) if (itemSetValue(info.item.value)) take(toId(itemSetValue(info.item.value)));
  for (const [info, tell] of state.itemTells) {
    if (itemSetValue(info.item.value) || info.ruledOut?.items.includes(tell.id) || (limit !== undefined && (held.get(tell.id) ?? 0) >= limit)) continue;
    info.item = guessedField(tell.name, undefined, tell.detail);
    take(tell.id);
  }
}
