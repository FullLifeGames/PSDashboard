import type { ActiveMove, Battle, BattleActions, ID, Pokemon } from '@pkmn/sim';
import { callHandler, only } from '../sim-ask/index.ts';
import { groundedIn, type DamageContext } from './damage-context.ts';
import { holds } from './grounding.ts';

type DexMove = ReturnType<Battle['dex']['moves']['get']>;
type Target = DexMove['target'];

const SPREAD: ReadonlySet<Target> = new Set(['allAdjacentFoes', 'allAdjacent']);
const UNDER_16_BITS = 40_000;

interface Answers { targets: Map<string, Target>; factors: Map<string, number>; roll?: number }
const byDex = new WeakMap<object, Answers>();

function answersOf({ battle }: DamageContext): Answers {
  let answers = byDex.get(battle.dex);
  if (!answers) byDex.set(battle.dex, answers = { targets: new Map(), factors: new Map() });
  return answers;
}

const EARLY_ROLL = 236 / 255;

function rolledMean(battle: Battle): number {
  const roll = (battle.dex.data.Scripts as Partial<Battle>).randomizer ?? (Object.getPrototypeOf(battle) as Battle).randomizer;
  let sum = 0;
  for (let die = 0; die < 16; die++) sum += roll.call(only({ trunc: battle.trunc, random: () => die }) as Battle, UNDER_16_BITS);
  return sum / 16 / UNDER_16_BITS;
}

/** The mean damage roll as a share of the top one; Gens 1 and 2 roll random(217, 256) / 255 inside getDamage. */
export function averageRoll(context: DamageContext, move: DexMove): number {
  const { battle } = context;
  if (battle.gen < 3) return (move as { noDamageVariance?: boolean }).noDamageVariance ? 1 : EARLY_ROLL;
  return answersOf(context).roll ??= rolledMean(battle);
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

function burnFactor(context: DamageContext, attacker: Pokemon, move: DexMove, category: string): number {
  const ability = context.body(attacker).abilityMuted ? '' : attacker.ability;
  const step = (status: string) => () => stepped(context.battle, hitOf(move, { category }), status, ability);
  return factorOf(context, `brn|${move.id}|${category}|${ability}`, step(''), step('brn'));
}

export function targetAtUse(context: DamageContext, user: Pokemon, move: DexMove): Target {
  const handler = (move as { onModifyMove?: unknown }).onModifyMove;
  if (typeof handler !== 'function') return move.target;
  const { targets } = answersOf(context);
  const grounded = groundedIn(context.body(user)).plain;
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

/** The second strike an ability adds to a move that strikes once (Parental Bond), as a share of the first; 0: none. */
export function secondStrike(context: DamageContext, attacker: Pokemon, defender: Pokemon, move: DexMove): number {
  const { onPrepareHit } = context.battle.dex.abilities.getByID(attacker.ability) as { onPrepareHit?: unknown };
  if (typeof onPrepareHit !== 'function' || move.multihit || context.body(attacker).abilityMuted) return 0;
  const { factors } = answersOf(context);
  const spreadHit = hitsSeveral(context, attacker, defender, move);
  const key = `${attacker.ability}|${move.id}|${spreadHit}`;
  let share = factors.get(key);
  if (share === undefined) factors.set(key, share = addedStrike(context.battle, move, onPrepareHit as (this: never) => void, spreadHit));
  return share;
}

function addedStrike(battle: Battle, move: DexMove, prepare: (this: never) => void, spreadHit: boolean): number {
  const hit = Object.assign(Object.create(move) as ActiveMove, { spreadHit });
  callHandler(prepare, only({}), [only({}), only({}), hit]);
  const { multihit, multihitType } = hit;
  if (!(Number(multihit) > 1)) return 0;
  const strike = (at: number) => stepped(battle, hitOf(move, { multihit, multihitType, hit: at }));
  return Math.round(strike(2) / strike(1) * 4096) / 4096;
}

export function damageStep(context: DamageContext, attacker: Pokemon, defender: Pokemon, move: DexMove, category: string): number {
  const shared = sharedAmong(context, attacker, defender, move) * (1 + secondStrike(context, attacker, defender, move));
  return attacker.status === 'brn' ? shared * burnFactor(context, attacker, move, category) : shared;
}

export function stepKey(context: DamageContext, attacker: Pokemon, defender: Pokemon, slots: readonly { id: string }[]): string {
  return (attacker.status === 'brn' ? '~brn' : '') + spreadKey(context, attacker, defender, slots);
}

function aimsOf(context: DamageContext, attacker: Pokemon, slots: readonly { id: string }[]): string {
  let aims = '';
  for (const { id } of slots) {
    const target = targetAtUse(context, attacker, context.battle.dex.moves.getByID(id as ID));
    if (isSpread(target)) aims += `${id}:${target},`;
  }
  return aims && context.hooks.shortOf(aims);
}

function spreadKey(context: DamageContext, attacker: Pokemon, defender: Pokemon, slots: readonly { id: string }[]): string {
  if (context.battle.gameType === 'singles') return '';
  const aims = context.body(attacker).aims ??= aimsOf(context, attacker, slots);
  if (!aims) return '';
  const foes = foesHit(context, defender);
  return `~${aims}/${foes > 1}/${foes + alliesHit(context, attacker) > 1}`;
}
