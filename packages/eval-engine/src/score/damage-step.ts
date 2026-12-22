import type { ActiveMove, Battle, BattleActions, Pokemon } from '@pkmn/sim';
import { callHandler, categoryAtUse, only, picksItsCategory } from '../sim-ask/index.ts';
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

function stepped({ actions, gen, gameType, trunc, modify, clampIntRange }: Battle, hit: object, status = '', ability = ''): number {
  const battle = only({ gen, gameType, trunc, modify, clampIntRange, runEvent: relayed, priorityEvent: relayed, randomizer: (damage: number) => damage, debug: () => undefined });
  const user = only({ status, hasAbility: (ids: string | string[]) => holds(ids, ability) });
  const foe = only({ getMoveHitData: () => ({}), runEffectiveness: () => 0 });
  return actions.modifyDamage.call({ battle } as unknown as BattleActions, UNDER_16_BITS, user as Pokemon, foe as Pokemon, hit as ActiveMove, true);
}

function factorOf(context: DamageContext, key: string, whole: () => number, taken: () => number): number {
  const { factors } = answersOf(context);
  let factor = factors.get(key);
  if (factor === undefined) factors.set(key, factor = Math.round(taken() / whole() * 4096) / 4096);
  return factor;
}

const hitOf = (move: DexMove, fields: object): object => Object.assign(Object.create(move) as object, { type: '???', ...fields });

function spreadFactor(context: DamageContext, move: DexMove, target: Target): number {
  const { battle } = context;
  const step = (spreadHit: boolean) => () => stepped(battle, hitOf(move, { target, spreadHit }));
  return factorOf(context, `${battle.gameType}|${move.id}|${target}`, step(false), step(true));
}

const pickedCategory = ({ battle }: DamageContext, attacker: Pokemon, defender: Pokemon, id: string): string | null =>
  (picksItsCategory(battle.dex, id) ? categoryAtUse(battle, attacker, defender, id) : null);

function burnFactor(context: DamageContext, attacker: Pokemon, defender: Pokemon, move: DexMove, known: string): number {
  const category = pickedCategory(context, attacker, defender, move.id) ?? known;
  const ability = context.body(attacker).abilityMuted ? '' : attacker.ability;
  const step = (status: string) => () => stepped(context.battle, hitOf(move, { category }), status, ability);
  return factorOf(context, `brn|${move.id}|${category}|${ability}`, step(''), step('brn'));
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

export function hitsSeveral(context: DamageContext, attacker: Pokemon, defender: Pokemon, move: DexMove): boolean {
  if (context.battle.gameType === 'singles') return false;
  const target = targetAtUse(context, attacker, move);
  return isSpread(target) && foesHit(context, defender) + (target === 'allAdjacent' ? alliesHit(context, attacker) : 0) > 1;
}

const sharedAmong = (context: DamageContext, attacker: Pokemon, defender: Pokemon, move: DexMove): number =>
  (hitsSeveral(context, attacker, defender, move) ? spreadFactor(context, move, targetAtUse(context, attacker, move)) : 1);

/** What the damage step takes off one hit outside its handlers: several targets standing, a burned attacker. */
export function damageStep(context: DamageContext, attacker: Pokemon, defender: Pokemon, move: DexMove, category: string): number {
  const shared = sharedAmong(context, attacker, defender, move);
  return attacker.status === 'brn' ? shared * burnFactor(context, attacker, defender, move, category) : shared;
}

function burnKey(context: DamageContext, attacker: Pokemon, defender: Pokemon, slots: readonly { id: string }[]): string {
  const picked = slots.map(slot => pickedCategory(context, attacker, defender, slot.id)).join();
  return `~brn/${context.body(attacker).abilityMuted}/${picked}`;
}

export function stepKey(context: DamageContext, attacker: Pokemon, defender: Pokemon, slots: readonly { id: string }[]): string {
  const burned = attacker.status === 'brn' ? burnKey(context, attacker, defender, slots) : '';
  return burned + spreadKey(context, attacker, defender, slots);
}

function spreadKey(context: DamageContext, attacker: Pokemon, defender: Pokemon, slots: readonly { id: string }[]): string {
  if (context.battle.gameType === 'singles') return '';
  const { moves } = context.battle.dex;
  const aims = context.body(attacker).aims ??= slots.map(slot => ({ id: slot.id, target: targetAtUse(context, attacker, moves.get(slot.id)) }))
    .filter(({ target }) => isSpread(target)).map(({ id, target }) => `${id}:${target}`).join();
  if (!aims) return '';
  const foes = foesHit(context, defender);
  return `~${aims}/${foes > 1}/${foes + alliesHit(context, attacker) > 1}`;
}
