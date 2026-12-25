import { dexOf, formatRules, toId, undisguisedLog, type GameRules, type RulesDex, type SideId, type TurnSnapshot } from '@fulllifegames/replay-core';
import { normalizeLines } from './line-endings.ts';
import { ownLines } from './branch/relayed-move.ts';
import { isPivotMove } from './pivot-moves.ts';
import { detectSacks as detectSacksOfLf, type SackInfo } from './turn-analysis/sacks.ts';
import {
  activationLines, closeHold, fellMark, holdOf, loggedMoves, noteLeaving, orderTrack, trackLine, trackOrder,
  type FellMark, type FellTrack, type GimmickPin, type Hold, type HeldMark, type OrderTrack,
} from './played-marks.ts';

export type { SackInfo } from './turn-analysis/sacks.ts';
export type { FellMark, HeldMark, LoggedMove } from './played-marks.ts';

/** The sack each side made this turn; it also passes the line-ending door, since a '\r' hid every faint pattern. */
export function detectSacks(events: string[], snapshotBefore: TurnSnapshot | null, rules: GameRules): { p1?: SackInfo; p2?: SackInfo } {
  return detectSacksOfLf(normalizeLines(events), snapshotBefore, rules);
}

/** One side's chosen action of a turn: a move or a switch with gimmick flags, doubles target and pivot follow-up. */
export interface PlayedAction {
  kind: 'move' | 'switch';
  /** Move name, or the incoming Pokémon's nickname for switches. */
  name: string;
  /** A switch the body was knocked out on the way out of: the move that did it; `name` is then empty. */
  caughtBy?: string;
  /** Switches: the species (matching fallback when the nickname differs). */
  species?: string;
  tera?: boolean;
  mega?: boolean;
  ultra?: boolean;
  /** Doubles sim target location: 1/2 foe slots, negative own side, null when the line names no slot target. */
  targetLoc?: number | null;
  pivotTarget?: string;
}

/** What the order rules exclude for a body that did not act: move ids it cannot have picked, and a switch. */
export interface SlotBound {
  moves: string[];
  switchOut: boolean;
  gimmick?: GimmickPin;
}

/** The bound per side and slot from the parse's `fell`, `ended` and `held` marks; null when the slot has none. */
export interface PlayedBounds { p1?: (SlotBound | null)[]; p2?: (SlotBound | null)[] }

/** What each side chose in one turn: one action per side, or per slot in doubles. */
export interface PlayedTurn {
  p1: PlayedAction | null;
  p2: PlayedAction | null;
  /** Doubles: per-slot actions, index 0 = slot a; absent in singles. */
  p1Slots?: (PlayedAction | null)[];
  p2Slots?: (PlayedAction | null)[];
  /** Why a choice never surfaced: the `|cant|` reason ('slp', 'move: Taunt'), 'faint', 'forced' or 'drag'. */
  prevented?: { p1?: string; p2?: string };
  /** Per side and slot, the mark of a body that fell before acting (null: the slot did not); absent when none fell. */
  fell?: { p1?: (FellMark | null)[]; p2?: (FellMark | null)[] };
  /** Doubles: per side and slot, the mark of a slot with no action before `|win|` or `|tie|` (null: it had one). */
  ended?: { p1?: (FellMark | null)[]; p2?: (FellMark | null)[] };
  held?: { p1?: (HeldMark | null)[]; p2?: (HeldMark | null)[] };
}

const sideOf = (pokemonRef: string): SideId | null => {
  if (pokemonRef.startsWith('p1')) return 'p1';
  if (pokemonRef.startsWith('p2')) return 'p2';
  return null;
};

const slotOf = (pokemonRef: string): { side: SideId; slot: number } | null => {
  const match = pokemonRef.match(/^(p[12])([a-c])/);
  if (!match) return null;
  return { side: match[1] as SideId, slot: match[2].charCodeAt(0) - 97 };
};

const nickname = (pokemonRef: string): string => pokemonRef.replace(/^p[12][a-c]: /, '');

// `[of]` names the user whose move the holder's ability blocked (Armor Tail, Queenly Majesty, Dazzling, Damp).
const namesBlocker = (parts: string[]): boolean => parts.slice(4).some(field => field.startsWith('[of]'));

const holds = (tag: string, parts: string[], moveRan: boolean): boolean =>
  (tag === 'cant' && !namesBlocker(parts)) || tag === 'drag' || (tag === 'switch' && moveRan);

const startHold = (track: FellTrack, ref: string, activations: string[], parts: string[], gimmick: GimmickPin): Hold =>
  holdOf(fellMark(track, ref, activations), track.moves.length, ref, parts, gimmick);

interface PlayedScan {
  dex: RulesDex;
  actions: { p1: PlayedAction | null; p2: PlayedAction | null };
  settled: Record<SideId, boolean>;
  /** The side's body fainted: a switch after that is a replacement, never the follow-up of a move. */
  fainted: Record<SideId, boolean>;
  tera: Record<SideId, boolean>;
  mega: Record<SideId, boolean>;
  ultra: Record<SideId, boolean>;
  prevented: { p1?: string; p2?: string };
  order: OrderTrack;
  holds: { p1?: Hold; p2?: Hold };
}

function noteGimmick(scan: PlayedScan, tag: string, side: SideId): void {
  if (tag === '-terastallize') scan.tera[side] = true;
  else if (tag === '-mega') scan.mega[side] = true;
  else scan.ultra[side] = true;
}

// A cancelled choice: what follows for the side (replacements) is not its chosen action.
function notePrevented(scan: PlayedScan, tag: string, side: SideId, reason: string | undefined): void {
  if (!scan.settled[side] && scan.actions[side] === null && scan.prevented[side] === undefined) {
    scan.prevented[side] = tag === 'faint' ? 'faint' : (reason ?? 'prevented');
  }
  if (tag === 'faint') scan.fainted[side] = true;
  scan.settled[side] = true;
}

function noteMove(scan: PlayedScan, side: SideId, name: string): void {
  if (scan.settled[side]) return;
  scan.actions[side] = {
    kind: 'move', name, tera: scan.tera[side],
    ...(scan.mega[side] ? { mega: true } : {}), ...(scan.ultra[side] ? { ultra: true } : {}),
  };
  scan.settled[side] = true;
}

function noteSwitch(scan: PlayedScan, side: SideId, ref: string, species: string): void {
  if (scan.settled[side]) {
    // A switch after the side's own pivot move records the player's second pick; a body that fainted after its move
    // is a replacement instead, and a Teleport that failed before Gen 8 records no target.
    const action = scan.actions[side];
    if (action && action.kind === 'move' && !scan.fainted[side] && isPivotMove(scan.dex, toId(action.name)) &&
      action.pivotTarget === undefined) {
      action.pivotTarget = species;
    }
    return;
  }
  scan.actions[side] = { kind: 'switch', name: nickname(ref), species };
  scan.settled[side] = true;
}

function noteFaint(scan: PlayedScan, side: SideId, caught: PlayedAction | undefined, fell: NonNullable<PlayedTurn['fell']>, mark: () => FellMark): void {
  if (!caught) {
    fell[side] = [mark()];
    return;
  }
  scan.actions[side] = caught;
  scan.settled[side] = scan.fainted[side] = true;
}

const namedClick = (name: string, pin: GimmickPin): PlayedAction =>
  ({ kind: 'move', name, tera: pin.tera, ...(pin.mega ? { mega: true } : {}), ...(pin.ultra ? { ultra: true } : {}) });

const unsettled = (scan: PlayedScan, side: SideId): boolean =>
  !scan.settled[side] && scan.actions[side] === null && scan.prevented[side] === undefined;

function notePlayedLine(scan: PlayedScan, tag: string, side: SideId, parts: string[], hold: () => Hold): void {
  if (tag === '-terastallize' || tag === '-mega' || tag === '-burst') {
    noteGimmick(scan, tag, side);
  } else if (holds(tag, parts, scan.order.moveRan) && unsettled(scan, side)) {
    const { mark } = (scan.holds[side] = hold());
    notePrevented(scan, tag, side, mark.reason);
    if (mark.named) scan.actions[side] = namedClick(mark.named, mark);
  } else if (tag === 'faint' || (tag === 'cant' && !namesBlocker(parts))) {
    notePrevented(scan, tag, side, parts[3]);
  } else if (tag === 'move') {
    noteMove(scan, side, parts[3] ?? '');
  } else if (tag === 'switch') {
    noteSwitch(scan, side, parts[2] ?? '', (parts[3] ?? '').split(',')[0].trim());
  }
}

const gimmickOf = (scan: PlayedScan, side: SideId): GimmickPin => ({ tera: scan.tera[side], mega: scan.mega[side], ultra: scan.ultra[side] });

const heldOf = (scan: PlayedScan, track: FellTrack): NonNullable<PlayedTurn['held']> => Object.fromEntries((['p1', 'p2'] as const).flatMap(side => {
  const hold = scan.holds[side];
  return hold ? [[side, [closeHold(hold, track.moves)]]] : [];
}));

/** Per side, the first |move| or |switch| line, except pivot follow-ups, replacements, |drag| and |replace|. */
export function parsePlayedActions(lines: string[], rules: GameRules): PlayedTurn {
  const scan: PlayedScan = {
    dex: dexOf(rules),
    actions: { p1: null, p2: null },
    settled: { p1: false, p2: false },
    fainted: { p1: false, p2: false },
    tera: { p1: false, p2: false },
    mega: { p1: false, p2: false },
    ultra: { p1: false, p2: false },
    prevented: {},
    order: orderTrack(),
    holds: {},
  };

  const turn = normalizeLines(lines);
  const activations = activationLines(turn);
  const track: FellTrack = { moves: [], speedMoved: false };
  const fell: NonNullable<PlayedTurn['fell']> = {};
  for (const line of ownLines(turn, scan.dex)) {
    const parts = line.split('|');
    const tag = parts[1];
    if (!tag) continue;
    const side = sideOf(parts[2] ?? '');
    const caught = noteLeaving(scan.order, scan.dex, parts);
    if (side && tag === 'faint' && unsettled(scan, side)) {
      noteFaint(scan, side, caught, fell, () => fellMark(track, parts[2] ?? '', activations));
    }
    trackLine(track, line, parts);
    if (side) notePlayedLine(scan, tag, side, parts, () => startHold(track, parts[2] ?? '', activations, parts, gimmickOf(scan, side)));
    trackOrder(scan.order, parts, loggedMoves([line]).length > 0);
  }

  const held = heldOf(scan, track);
  return {
    ...scan.actions, ...(scan.prevented.p1 || scan.prevented.p2 ? { prevented: scan.prevented } : {}),
    ...(fell.p1 || fell.p2 ? { fell } : {}),
    ...(held.p1 || held.p2 ? { held } : {}),
  };
}

/** The leads each side sent out, each as itself behind a disguise: species in slot order. */
export function parseLeadSpecies(rawLog: string): { p1: string[]; p2: string[] } {
  const leads = { p1: [] as string[], p2: [] as string[] };
  let started = false;
  for (const line of undisguisedLog(rawLog).split('\n')) {
    const parts = line.split('|');
    const tag = parts[1];
    if (tag === 'start') {
      started = true;
      continue;
    }
    if (!started) continue;
    if (tag === 'turn') break;
    if (tag === 'switch') {
      const side = sideOf(parts[2] ?? '');
      if (side) leads[side].push((parts[3] ?? '').split(',')[0].trim());
    }
  }
  return leads;
}

const dexOrNewest = (rules: GameRules | undefined): RulesDex => dexOf(rules ?? formatRules(''));

interface DoublesScan {
  slots: Record<SideId, (PlayedAction | null)[]>;
  settled: Record<SideId, boolean[]>;
  tera: Record<SideId, boolean[]>;
  mega: Record<SideId, boolean[]>;
  ultra: Record<SideId, boolean[]>;
  order: OrderTrack;
  holds: Record<SideId, (Hold | null)[]>;
}

type SlotRef = { side: SideId; slot: number };

function noteDoublesMove(scan: DoublesScan, ref: SlotRef, parts: string[]): void {
  if (scan.settled[ref.side][ref.slot]) return;
  const target = slotOf(parts[4] ?? '');
  const targetLoc = target === null || target.slot > 1
    ? null
    : target.side === ref.side ? -(target.slot + 1) : target.slot + 1;
  scan.slots[ref.side][ref.slot] = {
    kind: 'move', name: parts[3] ?? '', tera: scan.tera[ref.side][ref.slot],
    ...(scan.mega[ref.side][ref.slot] ? { mega: true } : {}),
    ...(scan.ultra[ref.side][ref.slot] ? { ultra: true } : {}),
    targetLoc,
  };
  scan.settled[ref.side][ref.slot] = true;
}

function noteDoublesFaint(scan: DoublesScan, ref: SlotRef, caught: PlayedAction | undefined, fell: Record<SideId, (FellMark | null)[]>, mark: () => FellMark): void {
  if (!caught) {
    fell[ref.side][ref.slot] = mark();
    return;
  }
  scan.slots[ref.side][ref.slot] = caught;
  scan.settled[ref.side][ref.slot] = true;
}

function noteDoublesSwitch(scan: DoublesScan, ref: SlotRef, parts: string[]): void {
  if (scan.settled[ref.side][ref.slot]) return;
  const species = (parts[3] ?? '').split(',')[0].trim();
  scan.slots[ref.side][ref.slot] = { kind: 'switch', name: nickname(parts[2] ?? ''), species };
  scan.settled[ref.side][ref.slot] = true;
}

function noteDoublesLine(scan: DoublesScan, tag: string, ref: SlotRef, parts: string[], hold: () => Hold): void {
  if (tag === '-terastallize') {
    scan.tera[ref.side][ref.slot] = true;
  } else if (tag === '-mega') {
    scan.mega[ref.side][ref.slot] = true;
  } else if (tag === '-burst') {
    scan.ultra[ref.side][ref.slot] = true;
  } else if (holds(tag, parts, scan.order.moveRan)) {
    if (!scan.settled[ref.side][ref.slot]) scan.holds[ref.side][ref.slot] = hold();
    scan.settled[ref.side][ref.slot] = true;
  } else if (tag === 'faint') {
    scan.settled[ref.side][ref.slot] = true;
  } else if (tag === 'move') {
    noteDoublesMove(scan, ref, parts);
  } else if (tag === 'switch') {
    noteDoublesSwitch(scan, ref, parts);
  }
}

/** Doubles variant of parsePlayedActions: the same settle rules per slot (a/b), plus move target locations. */
export function parsePlayedActionsDoubles(lines: string[], rules?: GameRules): PlayedTurn {
  const scan: DoublesScan = {
    slots: { p1: [null, null], p2: [null, null] },
    settled: { p1: [false, false], p2: [false, false] },
    tera: { p1: [false, false], p2: [false, false] },
    mega: { p1: [false, false], p2: [false, false] },
    ultra: { p1: [false, false], p2: [false, false] },
    order: orderTrack(),
    holds: { p1: [null, null], p2: [null, null] },
  };

  const turn = normalizeLines(lines);
  const activations = activationLines(turn);
  const track: FellTrack = { moves: [], speedMoved: false };
  const fell: Record<SideId, (FellMark | null)[]> = { p1: [null, null], p2: [null, null] };
  const dex = dexOrNewest(rules);
  for (const line of ownLines(turn, dex)) {
    const parts = line.split('|');
    const tag = parts[1];
    if (!tag) continue;
    const ref = slotOf(parts[2] ?? '');
    const caught = noteLeaving(scan.order, dex, parts);
    if (ref && ref.slot <= 1 && tag === 'faint' && !scan.settled[ref.side][ref.slot]) {
      noteDoublesFaint(scan, ref, caught, fell, () => fellMark(track, parts[2] ?? '', activations));
    }
    trackLine(track, line, parts);
    if (ref && ref.slot <= 1) {
      const { side, slot } = ref;
      const gimmick = { tera: scan.tera[side][slot], mega: scan.mega[side][slot], ultra: scan.ultra[side][slot] };
      noteDoublesLine(scan, tag, ref, parts, () => startHold(track, parts[2] ?? '', activations, parts, gimmick));
    }
    trackOrder(scan.order, parts, loggedMoves([line]).length > 0);
  }

  const marked = (['p1', 'p2'] as const).filter(side => fell[side].some(mark => mark !== null));
  const over = turn.some(line => line.startsWith('|win|') || line === '|tie' || line.startsWith('|tie|'));
  const cutOff: FellMark = { before: [...track.moves], speedMoved: track.speedMoved, activations: [...activations] };
  const unsettled = over ? (['p1', 'p2'] as const).filter(side => scan.settled[side].some(done => !done)) : [];
  const heldSides = (['p1', 'p2'] as const).filter(side => scan.holds[side].some(hold => hold !== null));
  const held = Object.fromEntries(heldSides.map(side => [side, scan.holds[side].map(hold => (hold ? closeHold(hold, track.moves) : null))]));
  return {
    p1: null, p2: null, p1Slots: scan.slots.p1, p2Slots: scan.slots.p2,
    ...(marked.length > 0 ? { fell: Object.fromEntries(marked.map(side => [side, fell[side]])) as NonNullable<PlayedTurn['fell']> } : {}),
    ...(unsettled.length > 0
      ? { ended: Object.fromEntries(unsettled.map(side => [side, scan.settled[side].map(done => (done ? null : cutOff))])) as NonNullable<PlayedTurn['ended']> }
      : {}),
    ...(heldSides.length > 0 ? { held: held as NonNullable<PlayedTurn['held']> } : {}),
  };
}

export { allTurnEvents, turnEvents } from './turn-events.ts';
