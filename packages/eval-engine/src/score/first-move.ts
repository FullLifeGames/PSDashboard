import type { Battle, ID, Pokemon } from '@pkmn/sim';
import { abilitySuppressed } from '../calc/body.ts';
import { abilityShifts, firstTurnOnly, tryReading, type TryReading } from '../sim-ask/index.ts';
import { movesFirst } from '../speed.ts';
import { lockedMoveId, usableSlots, type PairThreat } from './threat.ts';

interface Flag { priority: boolean }

export interface PriorityEdge { a: Flag; b: Flag; guess: boolean }

const [ON, OFF]: Flag[] = [{ priority: true }, { priority: false }];
const EVEN: PriorityEdge = { a: OFF, b: OFF, guess: false };
const GUESS: PriorityEdge = { a: OFF, b: OFF, guess: true };
const A_FIRST: PriorityEdge = { a: ON, b: OFF, guess: false };
const B_FIRST: PriorityEdge = { a: OFF, b: ON, guess: false };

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

function readingOf(battle: Battle, user: Pokemon, foe: Pokemon, threat: PairThreat): TryReading {
  const moves = threat.priorityMoves;
  if (!moves || moves.some(id => !hasTry(battle.dex, id))) return 'holds';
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

/** Both flags through the Try event, a guess only where Speed is against it; `a`, `b`: live bodies, no stage view. */
export function priorityEdge(battle: Battle, a: Pokemon, b: Pokemon, threatA: PairThreat, threatB: PairThreat): PriorityEdge {
  if (!threatA.priority && !threatB.priority) return EVEN;
  const readA = threatA.priority ? readingOf(battle, a, b, threatA) : 'spent';
  const readB = threatB.priority ? readingOf(battle, b, a, threatB) : 'spent';
  if ((readA === 'spent') === (readB === 'spent')) return EVEN;
  if (readA === 'holds') return A_FIRST;
  if (readB === 'holds') return B_FIRST;
  const [user, foe] = readA === 'waits' ? [a, b] : [b, a];
  return movesFirst(user, foe, OFF, OFF, battle) ? EVEN : GUESS;
}

export function edgeOnce(battle: Battle, a: Pokemon, b: Pokemon, threatA: PairThreat, threatB: PairThreat): () => PriorityEdge {
  let edge: PriorityEdge | undefined;
  return () => (edge ??= priorityEdge(battle, a, b, threatA, threatB));
}
