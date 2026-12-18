import type { SimBattle, SimPokemon } from './types.ts';
import { isChampionsMod, sideIndex, toId, type GameRules } from '@fulllifegames/replay-core';
import { queuePlace, activated } from '../sim-ask/index.ts';
import type { FellMark, HeldMark, LoggedMove, PlayedBounds, PlayedTurn, SlotBound } from '../played.ts';


/** One action the log shows: its move's priority and its body's action speed (null: the body is off the field). */
export interface LoggedAction { priority: number; speed: number | null }

/** Whether the first action is certainly ahead of the second: a higher bracket, or the same one and a higher speed. */
export const precedes = (first: LoggedAction, second: LoggedAction, bySpeed = true): boolean =>
  first.priority > second.priority ||
  (bySpeed && first.priority === second.priority && first.speed !== null && second.speed !== null && first.speed > second.speed);

export const certainlyFirst = (priority: number, speed: number, other: LoggedAction, bySpeed = true): boolean =>
  precedes({ priority, speed }, other, bySpeed);

export const certainlyBehind = (priority: number, speed: number, other: LoggedAction, bySpeed = true): boolean =>
  precedes(other, { priority, speed }, bySpeed);

/** Each logged move's queue priority and speed (`queuePlace`) at the turn's start; off the field: Dex priority. */
export function loggedActions(battle: SimBattle, moves: readonly LoggedMove[], turn: readonly string[]): LoggedAction[] {
  return moves.map(({ slot, move }) => {
    const body = battle.sides[sideIndex(slot.slice(0, 2) as 'p1' | 'p2')]?.active[slot.charCodeAt(2) - 'a'.charCodeAt(0)];
    if (!body) return { priority: battle.dex.moves.get(move).priority, speed: null };
    const order = queuePlace(battle, body, toId(move), activated(battle, body, turn));
    return { priority: order.priority, speed: order.speed };
  });
}

/** The moves a body cannot have chosen when the log shows it fell before it acted or the game ended before it did. */
// Abstains when the log contradicts the queue (After You, Quash, a speed change); the speed proof needs !`speedMoved`.
export function ruledOutMoves(battle: SimBattle, body: SimPokemon, mark: FellMark): SlotBound {
  const none: SlotBound = { moves: [], switchOut: false };
  const actions = loggedActions(battle, mark.before, mark.activations);
  if (actions.length === 0) return none;
  const bySpeed = !mark.speedMoved;
  const contradicted = actions.some((later, index) => actions.slice(0, index).some(earlier => precedes(later, earlier, bySpeed)));
  if (contradicted) return none;
  const chance = activated(battle, body, mark.activations);
  const out = new Set<string>();
  for (const { id } of body.moveSlots) {
    const { priority, speed } = queuePlace(battle, body, id, chance);
    if (actions.some(action => certainlyFirst(priority, speed, action, bySpeed))) out.add(id);
  }
  return { moves: [...out], switchOut: mark.before.some(({ move }) => !runsAheadOfSwitch(battle, move)) };
}

/** The moves a held body cannot have chosen: ahead of a move logged before its hold, or behind one logged after it. */
// Any hold proves a move was chosen, so the switch is out even with no logged action; a named move is the click.
export function heldBound(battle: SimBattle, body: SimPokemon, mark: HeldMark): SlotBound {
  const gimmick = { tera: mark.tera, mega: mark.mega, ultra: mark.ultra };
  const ids: string[] = body.moveSlots.map(({ id }) => id);
  const named = mark.named ? toId(mark.named) : null;
  if (named && ids.includes(named)) return { moves: ids.filter(id => id !== named), switchOut: true, gimmick };
  const before = loggedActions(battle, mark.before, mark.activations);
  const after = loggedActions(battle, mark.after, mark.activations);
  const bySpeed = !mark.speedMoved;
  const logged = [...before, ...after];
  if (logged.some((later, index) => logged.slice(0, index).some(earlier => precedes(later, earlier, bySpeed)))) {
    return { moves: [], switchOut: true, gimmick };
  }
  const chance = activated(battle, body, mark.activations);
  const moves = ids.filter(id => {
    const { priority, speed } = queuePlace(battle, body, id, chance);
    return before.some(action => certainlyFirst(priority, speed, action, bySpeed)) ||
      after.some(action => certainlyBehind(priority, speed, action, bySpeed));
  });
  return { moves, switchOut: true, gimmick };
}

const runsAheadOfSwitch = (battle: SimBattle, move: string): boolean =>
  Object.keys(battle.dex.moves.get(move).condition ?? {}).some(key => key.endsWith('BeforeSwitchOut'));

export const rulesOfBattle = (battle: SimBattle): GameRules => ({
  gen: battle.gen, mod: isChampionsMod(battle.dex.currentMod) ? battle.dex.currentMod : undefined,
});

type Marks = (FellMark | null)[] | undefined;

interface SideMarks { fell: Marks; ended: Marks; held: (HeldMark | null)[] | undefined }
const MARKS = ['fell', 'ended', 'held'] as const;

function slotBound(battle: SimBattle, side: 'p1' | 'p2', slot: number, marks: SideMarks): SlotBound | null {
  const body = battle.sides[sideIndex(side)]?.active[slot];
  if (!body || body.fainted) return null;
  const hold = marks.held?.[slot];
  if (hold) return heldBound(battle, body, hold);
  const mark = marks.fell?.[slot] ?? marks.ended?.[slot];
  if (!mark) return null;
  const bound = ruledOutMoves(battle, body, mark);
  return !marks.fell?.[slot] && bound.moves.length === 0 && !bound.switchOut ? null : bound;
}

export function playedBoundsOf(battle: SimBattle, played: Pick<PlayedTurn, 'fell' | 'ended' | 'held'> | null | undefined): PlayedBounds | undefined {
  if (!played || MARKS.every(key => !played[key])) return undefined;
  const bounds: PlayedBounds = {};
  for (const side of ['p1', 'p2'] as const) {
    const marks: SideMarks = { fell: played.fell?.[side], ended: played.ended?.[side], held: played.held?.[side] };
    const length = Math.max(...MARKS.map(key => marks[key]?.length ?? 0));
    const slots = Array.from({ length }, (_, slot) => slotBound(battle, side, slot, marks));
    if (slots.some(bound => bound !== null)) bounds[side] = slots;
  }
  return bounds.p1 || bounds.p2 ? bounds : undefined;
}
