import type { Battle, ID, Pokemon } from '@pkmn/sim';
import { abilitySuppressed } from '../calc/body.ts';
import { abilityShifts, firstTurnOnly, priorityAtUse, stopsPriority, tryReading, type TryReading } from '../sim-ask/index.ts';
import { movesFirst } from '../speed.ts';
import { DamageContext, groundedIn } from './damage-context.ts';
import { Question } from './damage-modifiers.ts';
import { firstBlow, firstHit } from './first-hit.ts';
import { landingChance } from './move-accuracy.ts';
import { openingBlow, type LastBlow } from './races.ts';
import { axisFraction, lockedMoveId, usableSlots, type AxisThreat, type ThreatGetter } from './threat.ts';

interface Flag { priority: boolean }

export interface PriorityEdge { a: Flag; b: Flag; guess: 'a' | 'b' | null }

const [ON, OFF]: Flag[] = [{ priority: true }, { priority: false }];
const EVEN: PriorityEdge = { a: OFF, b: OFF, guess: null };
const A_FIRST: PriorityEdge = { a: ON, b: OFF, guess: null };
const B_FIRST: PriorityEdge = { a: OFF, b: ON, guess: null };

type Dex = Battle['dex'];
type Entry = Record<string, unknown>;

export const hasTry = (dex: Dex, id: string): boolean => typeof (dex.moves.getByID(id as ID) as unknown as Entry).onTry === 'function';

const joined = (record: object): string => {
  let names = '';
  for (const name in record) names += `${name},`;
  return names;
};

const READS_PLACE = /^on.*(Priority|Custap)$/;

const placedByHandler = (dex: Dex, body: Pokemon): boolean =>
  [dex.abilities.getByID(body.ability), dex.items.getByID(body.item)].some(entry => Object.keys(entry).some(key => READS_PLACE.test(key)));

// What the queue reads for a tied or shifted priority; only a handler (Gale Wings, Custap Berry) asks the HP.
function orderKey(battle: Battle, user: Pokemon, foe: Pokemon, hp: boolean): string {
  const { field, sides } = battle;
  let key = `|${joined(user.volatiles)}|${field.weather}/${field.terrain}/${joined(field.pseudoWeather)}`;
  for (const body of [user, foe]) key += `|${body.isActive ? body.position : '-'}:${body.storedStats.spe}:${body.boosts.spe}:${body.status}:${hp ? `${body.hp}/${body.maxhp}` : ''}`;
  for (const side of sides) {
    key += `|${joined(side.sideConditions)}`;
    for (const body of side.active) if (body && !body.fainted) key += `/${body.position}${body.ability}`;
  }
  return key;
}

interface Asked {
  name: string; replies: string[]; firstTurn: boolean; userShifts: boolean; foeShifts: boolean; hp: boolean;
  readings: Map<string, TryReading | null>;
}
// Only a plain answer may outlive its battle: its stand-ins throw on every field the key does not name.
let plain = new WeakMap<Dex, Map<string, Asked>>();
const placed = new WeakMap<Battle, Map<string, TryReading>>();
const MAX_KEPT = 20_000;
let kept = 0;

function within<K extends object, V>(memo: WeakMap<K, Map<string, V>>, holder: K): Map<string, V> {
  let held = memo.get(holder);
  if (!held) memo.set(holder, held = new Map());
  return held;
}

const bodyKey = ({ species, types, terastallized, item, ability }: Pokemon): string => `${species.id}:${types.join('/')}:${terastallized ?? ''}:${item}:${ability}`;

function askedOf(dex: Dex, user: Pokemon, foe: Pokemon, moves: readonly string[], replies: string): Asked {
  const byPair = within(plain, dex);
  const key = `${bodyKey(user)}|${bodyKey(foe)}|${moves.join()}|${replies}`;
  let held = byPair.get(key);
  if (!held) {
    held = {
      name: key, replies: replies.split(',').slice(0, -1), firstTurn: moves.some(id => firstTurnOnly(dex, id)),
      userShifts: abilityShifts(dex, user), foeShifts: abilityShifts(dex, foe), hp: [user, foe].some(body => placedByHandler(dex, body)),
      readings: new Map(),
    };
    byPair.set(key, held);
  }
  return held;
}

function repliesOf(foe: Pokemon): string {
  const locked = lockedMoveId(foe);
  let replies = '';
  for (const slot of usableSlots(foe)) if (!locked || slot.id === locked) replies += `${slot.id},`;
  return replies;
}

function shortKey(held: Asked, user: Pokemon, foe: Pokemon): string {
  let key = `${held.firstTurn && user.isActive ? user.activeMoveActions : 0}|${joined(foe.volatiles)}`;
  if (held.userShifts && !abilitySuppressed(user)) key += '|user';
  if (held.foeShifts && !abilitySuppressed(foe)) key += '|foe';
  return key;
}

function readingOf(battle: Battle, user: Pokemon, foe: Pokemon, moves: readonly string[]): TryReading {
  if (moves.some(id => !hasTry(battle.dex, id))) return 'holds';
  const replies = repliesOf(foe);
  if (!replies) return 'holds';
  const held = askedOf(battle.dex, user, foe, moves, replies);
  const key = shortKey(held, user, foe);
  const known = held.readings.get(key);
  if (known) return known;
  const place = () => `${user.side.n}${user.position}${foe.side.n}${foe.position}|${held.name}|${key}${orderKey(battle, user, foe, held.hp)}`;
  const knownPlaced = known === null && placed.get(battle)?.get(place());
  if (knownPlaced) return knownPlaced;
  const { reading, ordered } = tryReading(battle, user, foe, moves, held.replies);
  if (ordered) within(placed, battle).set(place(), reading);
  if (known === undefined && ++kept > MAX_KEPT) [plain, kept] = [new WeakMap(), 0];
  held.readings.set(key, ordered ? null : reading);
  return reading;
}

function stopped(context: DamageContext, user: Pokemon, foe: Pokemon, moveId: string, priority: number): boolean {
  const { battle } = context;
  const { dex, gen } = battle;
  const move = dex.moves.getByID(moveId as ID);
  const seen = gen > 5 ? priority : move.priority;
  const target = context.body(foe);
  const facts = { grounded: groundedIn(target).plain, semiInvulnerable: foe.isActive && !!foe.isSemiInvulnerable() };
  if (context.terrain && stopsPriority(dex, battle.field.getTerrain(), 'onTryHit', moveId, seen, facts)) return true;
  return [target, ...context.beside(target)].some(holder => {
    const ability = dex.abilities.getByID(holder.mon.ability);
    if (holder.abilityMuted || !stopsPriority(dex, ability, 'onFoeTryMove', moveId, seen, facts)) return false;
    return !new Question(context, context.pair(user, foe)).about(move, move, 0).silences(ability, holder);
  });
}

export interface Duel { threat: ThreatGetter; a: Pokemon; b: Pokemon; viewA?: Pokemon; viewB?: Pokemon; stages?: DuelStages; expected?: boolean }
interface DuelStages { byA: [hitting: Pokemon, defending: Pokemon]; byB: [hitting: Pokemon, defending: Pokemon] }
interface Strike { user: Pokemon; foe: Pokemon; views: [hitting: Pokemon, defending: Pokemon]; blow: LastBlow; expected: boolean }

const ROUNDING = 1e-9;

function finishes(context: DamageContext, { user, foe, views, blow, expected }: Strike, hit: AxisThreat): boolean {
  if (!blow.opening && firstTurnOnly(context.battle.dex, hit.id)) return false;
  const frac = axisFraction(hit, ...views) * blow.pace * (expected ? landingChance(context, user, foe, user.battle.dex.moves.getByID(hit.id as ID)) : 1);
  const first = blow.unmet ? firstHit(context, user, foe, hit.id, Math.min(blow.hp, foe.hp / foe.maxhp)) : undefined;
  return firstBlow(frac, blow.hp, first) >= blow.hp - ROUNDING;
}

interface PriorityMove { id: string; priority: number }

function finishersOf(threat: ThreatGetter, strike: Strike): PriorityMove[] {
  const { user, foe } = strike;
  const hits = threat(user, foe).priorityHits;
  if (!hits || strike.blow.hp === Infinity) return [];
  const context = threat.reading ?? new DamageContext(user.battle);
  return hits.filter(hit => finishes(context, strike, hit)).map(({ id }) => ({ id, priority: priorityOf(context, user, id) }))
    .filter(({ id, priority }) => priority > 0 && !stopped(context, user, foe, id, priority));
}

function priorityOf(context: DamageContext, user: Pokemon, id: string): number {
  const priorities = context.body(user).priorities ??= new Map<string, number>();
  let priority = priorities.get(id);
  if (priority === undefined) priorities.set(id, priority = priorityAtUse(user.battle, user, id));
  return priority;
}

interface Reach { sure: number; waiting: number }

const NONE = -Infinity;
const top = ({ sure, waiting }: Reach): number => Math.max(sure, waiting);

function reachOf(user: Pokemon, foe: Pokemon, moves: readonly PriorityMove[], alone: boolean): Reach {
  const reach: Reach = { sure: NONE, waiting: NONE };
  const steps = alone ? [Math.max(...moves.map(move => move.priority))] : [...new Set(moves.map(move => move.priority))];
  for (const step of moves.length ? steps : []) {
    const reading = readingOf(user.battle, user, foe, moves.filter(({ priority }) => alone || priority === step).map(({ id }) => id));
    if (reading === 'holds') reach.sure = Math.max(reach.sure, step);
    if (reading === 'waits') reach.waiting = Math.max(reach.waiting, step);
  }
  return reach;
}

/** The side whose finishing move has the higher priority; a guess where a waiting move and Speed disagree. */
export function priorityEdge(duel: Duel, { byA, byB }: { byA: LastBlow; byB: LastBlow }): PriorityEdge {
  const { threat, a, b, viewA = a, viewB = b, expected = false } = duel;
  const stages = duel.stages ?? { byA: [viewA, viewB], byB: [viewB, viewA] };
  const movesA = finishersOf(threat, { user: a, foe: b, views: stages.byA, blow: byA, expected });
  const movesB = finishersOf(threat, { user: b, foe: a, views: stages.byB, blow: byB, expected });
  if (!movesA.length && !movesB.length) return EVEN;
  const alone = !movesA.length || !movesB.length;
  const [reachA, reachB] = [reachOf(a, b, movesA, alone), reachOf(b, a, movesB, alone)];
  if (reachA.sure > top(reachB)) return A_FIRST;
  if (reachB.sure > top(reachA)) return B_FIRST;
  if (top(reachA) === top(reachB)) return EVEN;
  const guess = top(reachA) > top(reachB) ? 'a' : 'b';
  const [user, foe] = guess === 'a' ? [a, b] : [b, a];
  // A foe that finishes too denies a waiting move by a click it does not answer: only its own Speed settles that.
  const contested = Math.min(top(reachA), top(reachB)) > NONE;
  const settled = contested ? movesFirst(foe, user, OFF, OFF, a.battle) : movesFirst(user, foe, OFF, OFF, a.battle);
  return settled ? EVEN : { ...EVEN, guess };
}

export const openingEdge = (duel: Duel, hpA: number, hpB: number): PriorityEdge =>
  priorityEdge(duel, { byA: openingBlow({}, { hp: hpB }), byB: openingBlow({}, { hp: hpA }) });
