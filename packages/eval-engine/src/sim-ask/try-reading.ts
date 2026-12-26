import type { Battle, ID, Pokemon } from '@pkmn/sim';
import { abilitySuppressed } from '../calc/body.ts';
import { onCopy, queuePlace } from './action-order.ts';
import { copyOf, FixedDice, playOnCopy } from './copy.ts';
import { guarded } from './guard.ts';
import { callHandler } from './handler.ts';
import { bodyInView, isolated } from './isolated.ts';
import { queuesAhead } from './own-state.ts';

type Dex = Battle['dex'];
type Handler = (this: never, ...args: never[]) => unknown;
type Met = [Battle, Pokemon, Pokemon];

/** A stand-in that throws on every field it was not given: a handler that answers has read nothing else. */
export function only(fields: object): object {
  return new Proxy(fields, {
    get(target, key) {
      if (!Object.prototype.hasOwnProperty.call(target, key)) throw new Error(`the handler reads ${String(key)}`);
      return Reflect.get(target, key) as unknown;
    },
  });
}

const overDex = (dex: Dex, id: string, own: PropertyDescriptorMap = {}): object => Object.create(dex.moves.getByID(id as ID), own) as object;

// A benched body is asked as it stands after its entry: ability and item awake, no move made yet.
const entered = (body: Pokemon): Pokemon => (body.isActive ? body : Object.assign(body, { isActive: true, activeTurns: 0, activeMoveActions: 0 }));

export const shiftsPriority = (entry: object): boolean => (entry as { onModifyPriority?: unknown }).onModifyPriority !== undefined;
export const abilityShifts = (dex: Dex, body: Pokemon): boolean => shiftsPriority(dex.abilities.getByID(body.ability));

interface Place { priority: number; fixed: boolean }

function asEntered<T>(body: Pokemon, ask: () => T): T {
  if (body.isActive) return ask();
  body.isActive = true;
  try {
    return ask();
  } finally {
    body.isActive = false;
  }
}

function placeReads(battle: Battle, body: Pokemon, read: () => void): [self: object, user: object] {
  const told = <T>(answer: T): T => { read(); return answer; };
  return [
    only({ field: only({ isTerrain: (ids: string | string[]) => told(battle.field.isTerrain(ids)) }) }),
    only({ get hp() { return told(body.hp); }, get maxhp() { return told(body.maxhp); }, isGrounded: () => told(asEntered(body, () => body.isGrounded())) }),
  ];
}

// Only the body's own ability or item and the move itself carry a ModifyPriority handler in the Dex.
function placeOf(battle: Battle, body: Pokemon, moveId: string): Place | null {
  const { dex } = battle;
  const place: Place = { priority: dex.moves.getByID(moveId as ID).priority, fixed: true };
  const entries = [dex.moves.getByID(moveId as ID), ...(abilityShifts(dex, body) && !abilitySuppressed(body) ? [dex.abilities.getByID(body.ability)] : []), dex.items.getByID(body.item)];
  for (const entry of entries) {
    const handler = (entry as { onModifyPriority?: Handler }).onModifyPriority;
    if (typeof handler !== 'function') continue;
    const [self, user] = placeReads(battle, body, () => { place.fixed = false; });
    let answer = guarded(battle, [], () => callHandler(handler, self, [place.priority, user, only({}), overDex(dex, moveId)]));
    if (!answer.ok) {
      place.fixed = false;
      const view = isolated(battle);
      const mon = entered(bodyInView(view, body));
      answer = callHandler(handler, view, [place.priority, mon, mon, dex.getActiveMove(moveId)]);
      if (!answer.ok) return null;
    }
    if (typeof answer.value === 'number') place.priority = answer.value;
  }
  return place;
}

export const priorityAtUse = (battle: Battle, body: Pokemon, moveId: string): number =>
  placeOf(battle, body, moveId)?.priority ?? battle.dex.moves.getByID(moveId as ID).priority;

const passed = (value: unknown): boolean => value !== false && value !== null;

function triedBehindAny(battle: Battle, user: Pokemon, moveId: string, handler: Handler): boolean | null {
  const queue = only({ willAct: () => true, willMove: () => null });
  const body = only({ activeMoveActions: (user.isActive ? user.activeMoveActions : 0) + 1 });
  const answer = callHandler(handler, only({ queue }), [body, only({}), overDex(battle.dex, moveId)]);
  return answer.ok ? passed(answer.value) : null;
}

function triedAfterFoe([battle, user, foe]: Met, moveId: string, reply: string): boolean {
  return playOnCopy(battle, new FixedDice({ chance: true }), copy => {
    const [body, target] = [onCopy(copy, user), onCopy(copy, foe)];
    // The user's own action still waits behind the foe's, which Protect's Try event reads.
    copy.queue = { willAct: () => true, willMove: () => null } as never;
    try {
      copy.actions.useMove(reply, target, { target: body });
    } catch {
      return true;
    }
    body.activeMoveActions += 1;
    const move = copy.dex.getActiveMove(moveId);
    return passed(copy.singleEvent('Try', move, null, body, target, move));
  });
}

type StopEvent = 'onFoeTryMove' | 'onTryHit';

export function stopsPriority(
  dex: Dex, entry: object, event: StopEvent, moveId: string, priority: number, target: { grounded: boolean; semiInvulnerable: boolean },
): boolean {
  const handler = (entry as Record<StopEvent, unknown>)[event];
  if (typeof handler !== 'function') return false;
  const [holder, user] = [1, 2].map(() => only({ [Symbol.toPrimitive]: () => '' }));
  const foe = only({ isAlly: (other: object) => other === holder, isGrounded: () => target.grounded, isSemiInvulnerable: () => target.semiInvulnerable });
  const self = only({ dex, effectState: only({ target: holder }), attrLastMove: () => undefined });
  const stopped = (at: number): boolean => {
    const move = overDex(dex, moveId, { priority: { value: at } });
    const answer = callHandler(handler as Handler, self, event === 'onTryHit' ? [foe, user, move] : [user, foe, move]);
    return answer.ok && !passed(answer.value);
  };
  return stopped(priority) && !stopped(0);
}

const queued = (move: object, pokemon: unknown) => ({ willAct: () => true, willMove: () => ({ choice: 'move', move, pokemon }) });

function bareBeforeFoe(dex: Dex, user: Pokemon, foe: Pokemon, moveId: string, reply: object, handler: Handler): boolean | null {
  const target = only({ volatiles: Object.fromEntries(Object.keys(foe.volatiles).map(name => [name, only({})])) });
  const body = only({ activeMoveActions: (user.isActive ? user.activeMoveActions : 0) + 1 });
  const answer = callHandler(handler, only({ queue: only(queued(reply, target)) }), [body, target, overDex(dex, moveId)]);
  return answer.ok ? passed(answer.value) : null;
}

function triedBeforeFoe(battle: Battle, user: Pokemon, foe: Pokemon, moveId: string, reply: object, handler: Handler): boolean {
  const view = isolated(battle);
  return guarded(battle, [], () => {
    const [body, target] = [entered(bodyInView(view, user)), entered(bodyInView(view, foe))];
    body.activeMoveActions += 1;
    view.queue = queued(reply, target) as never;
    const answer = callHandler(handler, view, [body, target, battle.dex.getActiveMove(moveId)]);
    return !answer.ok || passed(answer.value);
  });
}

function bothOnField(battle: Battle, user: Pokemon, foe: Pokemon): Met {
  if (user.isActive && foe.isActive) return [battle, user, foe];
  const copy = copyOf(battle);
  copy.prng = new FixedDice({ chance: true });
  const enter = (live: Pokemon): Pokemon => {
    const [body, team] = [onCopy(copy, live), copy.sides[live.side.n]];
    if (live.isActive) return body;
    const front = team.active[0];
    if (front) front.isActive = false;
    [team.pokemon[0], team.pokemon[body.position]] = [body, team.pokemon[0]];
    team.pokemon.forEach((mon, position) => { mon.position = position; });
    team.active[0] = body;
    return entered(body);
  };
  return [copy, enter(user), enter(foe)];
}

/** `holds`: some move passes its Try event against every reply; `spent`: none passes against any; else `waits`. */
export type TryReading = 'holds' | 'waits' | 'spent';

interface Reply { reply: string; place: Place | null }
interface Ask { battle: Battle; user: Pokemon; foe: Pokemon; met: () => Met; ordered: boolean }

function askAhead(ask: Ask, moveId: string, handler: Handler, { reply, place }: Reply): boolean {
  const { battle, user, foe } = ask;
  const { dex } = battle;
  // From Generation 6 the queue writes the action's priority into the move, which Upper Hand's Try event reads.
  const queuedPriority = (): number => (place ?? queuePlace(ask.met()[0], ask.met()[2], reply, false)).priority;
  const priority = battle.gen > 5 ? queuedPriority() : dex.moves.getByID(reply as ID).priority;
  const move = overDex(dex, reply, { priority: { value: priority } });
  const bare = bareBeforeFoe(dex, user, foe, moveId, move, handler);
  if (bare !== null) return bare;
  ask.ordered = true;
  return triedBeforeFoe(battle, user, foe, moveId, move, handler);
}

function askOpen(ask: Ask, moveId: string, handler: Handler, own: Place | null, foe: Reply, behindAny: boolean | null): boolean {
  const first = askAhead(ask, moveId, handler, foe);
  const { reply, place } = foe;
  if (first === behindAny && place?.fixed) return first;
  ask.ordered = true;
  const gap = own && place ? own.priority - place.priority : 0;
  const foeFirst = gap === 0 ? queuesAhead(ask.met()[0], ask.met()[2], reply, ask.met()[1], moveId) : gap < 0;
  return foeFirst ? behindAny ?? triedAfterFoe(ask.met(), moveId, reply) : first;
}

function moveReading(ask: Ask, moveId: string, handler: Handler, foes: readonly Reply[]): TryReading {
  const own = placeOf(ask.battle, ask.user, moveId);
  const behindAny = triedBehindAny(ask.battle, ask.user, moveId, handler);
  const answers = new Set<boolean>();
  const open: Reply[] = [];
  for (const foe of foes) {
    const gap = own?.fixed && foe.place?.fixed ? own.priority - foe.place.priority : 0;
    if (gap > 0) answers.add(askAhead(ask, moveId, handler, foe));
    else if (gap < 0 && behindAny !== null) answers.add(behindAny);
    else open.push(foe);
  }
  for (const foe of open) if (answers.size < 2) answers.add(askOpen(ask, moveId, handler, own, foe, behindAny));
  if (answers.size === 2) return 'waits';
  return answers.has(true) ? 'holds' : 'spent';
}

/** Asks the user's moves against each reply; `ordered`: the answer rests on more than the memo's short key. */
export function tryReading(
  battle: Battle, user: Pokemon, foe: Pokemon, moveIds: readonly string[], replies: readonly string[],
): { reading: TryReading; ordered: boolean } {
  let placed: Met | undefined;
  const ask: Ask = { battle, user, foe, met: () => (placed ??= bothOnField(battle, user, foe)), ordered: false };
  const foes = replies.map(reply => ({ reply, place: placeOf(battle, foe, reply) }));
  let best: TryReading = 'spent';
  for (const id of moveIds) {
    const handler = (battle.dex.moves.getByID(id as ID) as { onTry?: unknown }).onTry as Handler | undefined;
    const reading = handler ? moveReading(ask, id, handler, foes) : 'holds';
    if (reading === 'holds') return { reading, ordered: ask.ordered };
    if (reading === 'waits') best = reading;
  }
  return { reading: best, ordered: ask.ordered };
}
