import type { ActiveMove, Battle, BattleActions, Pokemon } from '@pkmn/sim';
import { callHandler, only } from '../sim-ask/index.ts';
import { holds, isGrounded, type DamageContext } from './damage-context.ts';

type DexMove = ReturnType<Battle['dex']['moves']['get']>;
type Target = DexMove['target'];

const SPREAD: ReadonlySet<Target> = new Set(['allAdjacentFoes', 'allAdjacent']);
const UNDER_16_BITS = 40_000;

interface Answers { targets: Map<string, Target>; factors: Map<string, number> }
const byDex = new WeakMap<object, Answers>();

function answersOf({ battle }: DamageContext): Answers {
  let answers = byDex.get(battle.dex);
  if (!answers) byDex.set(battle.dex, answers = { targets: new Map(), factors: new Map() });
  return answers;
}

const relayed = (_event: string, _target: unknown, _source: unknown, _move: unknown, relay: unknown): unknown => relay;

function stepped({ actions, gen, gameType, trunc, modify, clampIntRange }: Battle, hit: object): number {
  const battle = only({ gen, gameType, trunc, modify, clampIntRange, runEvent: relayed, priorityEvent: relayed, randomizer: (damage: number) => damage, debug: () => undefined });
  const user = only({ status: '', hasAbility: () => false });
  const foe = only({ getMoveHitData: () => ({}), runEffectiveness: () => 0 });
  return actions.modifyDamage.call({ battle } as unknown as BattleActions, UNDER_16_BITS, user as Pokemon, foe as Pokemon, hit as ActiveMove, true);
}

function spreadFactor(context: DamageContext, move: DexMove, target: Target): number {
  const { factors } = answersOf(context);
  const key = `${context.battle.gameType}|${move.id}|${target}`;
  let factor = factors.get(key);
  if (factor === undefined) {
    const [whole, shared] = [false, true].map(spreadHit => stepped(context.battle, Object.assign(Object.create(move) as object, { type: '???', target, spreadHit })));
    factors.set(key, factor = Math.round(shared / whole * 4096) / 4096);
  }
  return factor;
}

/** The target a move aims at as this body uses it now: its own handler can turn it into a spread move. */
export function targetAtUse(context: DamageContext, user: Pokemon, move: DexMove): Target {
  const handler = (move as { onModifyMove?: unknown }).onModifyMove;
  if (typeof handler !== 'function') return move.target;
  const { targets } = answersOf(context);
  const grounded = isGrounded(context.body(user));
  const key = `${move.id}|${user.species.id}|${context.terrain}|${grounded}`;
  let target = targets.get(key);
  if (target === undefined) {
    const active = context.battle.dex.getActiveMove(move.id);
    const field = only({ isTerrain: (ids: string | string[]) => holds(ids, context.terrain) });
    callHandler(handler as (this: never) => void, only({ field }), [active, only({ species: user.species, isGrounded: () => grounded }), only({})]);
    targets.set(key, target = active.target);
  }
  return target;
}

export const isSpread = (target: Target): boolean => SPREAD.has(target);

const foesHit = (context: DamageContext, defender: Pokemon): number => 1 + context.beside(context.body(defender)).length;
const alliesHit = (context: DamageContext, attacker: Pokemon): number => context.beside(context.body(attacker)).length;

/** What the damage step takes off one hit outside its handlers: the share of a move with several targets standing. */
export function damageStep(context: DamageContext, attacker: Pokemon, defender: Pokemon, move: DexMove): number {
  if (context.battle.gameType === 'singles') return 1;
  const target = targetAtUse(context, attacker, move);
  if (!isSpread(target)) return 1;
  const hit = foesHit(context, defender) + (target === 'allAdjacent' ? alliesHit(context, attacker) : 0);
  return hit > 1 ? spreadFactor(context, move, target) : 1;
}

export function stepKey(context: DamageContext, attacker: Pokemon, defender: Pokemon, slots: readonly { id: string }[]): string {
  if (context.battle.gameType === 'singles') return '';
  const { moves } = context.battle.dex;
  const aims = context.body(attacker).aims ??= slots.map(slot => ({ id: slot.id, target: targetAtUse(context, attacker, moves.get(slot.id)) }))
    .filter(({ target }) => isSpread(target)).map(({ id, target }) => `${id}:${target}`).join();
  if (!aims) return '';
  const foes = foesHit(context, defender);
  return `~${aims}/${foes > 1}/${foes + alliesHit(context, attacker) > 1}`;
}
