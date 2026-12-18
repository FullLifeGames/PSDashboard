// The marks of a slot whose chosen action the log never shows: a fall, the game's end or a hold.

/** A move line of the turn: the acting slot ('p1a') and the move's name. */
export interface LoggedMove { slot: string; move: string }

/** A slot that did not act, with the moves the log shows ahead of that point (`branch/action-bound.ts`); plain data. */
export interface FellMark {
  before: LoggedMove[];
  speedMoved: boolean;
  activations: string[];
}

/** `|move|` lines count unless a `[from]` tag says another effect ran them (Dancer, Magic Bounce, Sleep Talk). */
export function loggedMoves(lines: readonly string[]): LoggedMove[] {
  const out: LoggedMove[] = [];
  for (const line of lines) {
    const parts = line.split('|');
    const mover = /^p[12][a-d](?=:)/.exec(parts[2] ?? '');
    if (parts[1] !== 'move' || !mover) continue;
    if (parts.slice(5).some(tag => tag.startsWith('[from]') && !tag.startsWith('[from]lockedmove'))) continue;
    out.push({ slot: mover[0], move: parts[3] ?? '' });
  }
  return out;
}

const SPEED_MOVING = new Set([
  '-sidestart', '-sideend', '-fieldstart', '-fieldend', '-weather', '-curestatus', '-item', '-enditem', '-ability', '-endability',
  '-formechange', '-detailschange', '-transform', '-mega', '-burst', '-swapboost', '-copyboost', '-clearboost', '-clearallboost',
  '-clearnegativeboost', '-clearpositiveboost', '-invertboost',
]);

const movesSpeed = (parts: string[]): boolean =>
  SPEED_MOVING.has(parts[1] ?? '') ||
  ((parts[1] === '-boost' || parts[1] === '-unboost' || parts[1] === '-setboost') && parts[3] === 'spe') ||
  (parts[1] === '-status' && parts[3] === 'par');

/** The moves logged so far in the turn, and whether a line moved a speed. */
export interface FellTrack { moves: LoggedMove[]; speedMoved: boolean }

/** Adds a line's logged moves and any speed change to the track. */
export function trackLine(track: FellTrack, line: string, parts: string[]): void {
  track.moves.push(...loggedMoves([line]));
  if (movesSpeed(parts)) track.speedMoved = true;
}

/** The mark of a slot at its line: the other slots' moves logged so far, the speed flag and the turn's activations. */
export const fellMark = (track: FellTrack, ref: string, activations: string[]): FellMark => ({
  before: track.moves.filter(action => action.slot !== ref.slice(0, 3)),
  speedMoved: track.speedMoved,
  activations: [...activations],
});

/** The turn's `|-activate|` lines. */
export const activationLines = (lines: string[]): string[] => lines.filter(line => line.startsWith('|-activate|'));

/** A slot that chose a move the log never shows: its own `|cant|` line, a forced switch or a drag came first. */
export interface HeldMark extends FellMark {
  /** The moves logged after the `|cant|` line, the slot's own aside; empty for a forced switch or a drag. */
  after: LoggedMove[];
  /** The `|cant|` reason ('flinch', 'slp', 'move: Taunt'), 'forced' for a forced switch, 'drag' for a drag. */
  reason: string;
  /** The move the `|cant|` line names as the one clicked (Taunt, Disable, Imprison, Heal Block, nopp). */
  named?: string;
  tera: boolean;
  mega: boolean;
  ultra: boolean;
}

/** The gimmicks a fill carries: exactly the ones the slot showed. */
export interface GimmickPin { tera: boolean; mega: boolean; ultra: boolean }

/** Whether a move or cant line already ran this turn, and the moves an `|-activate|` announced ahead of a switch. */
export interface OrderTrack { moveRan: boolean; aheadOfSwitch: string[] }

/** A fresh order track for a turn. */
export const orderTrack = (): OrderTrack => ({ moveRan: false, aheadOfSwitch: [] });

/** `counted`: the line is a `|move|` line of the turn's own order (`loggedMoves` keeps it). */
export function trackOrder(order: OrderTrack, parts: string[], counted: boolean): void {
  // resolveAction orders a chosen switch (103) before every move (200): a later switch of an unacted slot was forced.
  // Pursuit runs from its target's BeforeSwitchOut, announced by `|-activate|<switcher>|move: Pursuit`: no move ahead.
  if (parts[1] === '-activate' && parts[3]?.startsWith('move: ')) order.aheadOfSwitch.push(`${parts[2]?.slice(0, 3)}|${parts[3].slice(6)}`);
  if (parts[1] === 'cant' || (counted && !order.aheadOfSwitch.includes(`${(parts[4] ?? '').slice(0, 3)}|${parts[3]}`))) order.moveRan = true;
}

/** A held slot while the parse runs: its mark, and where in the turn's logged moves its hold stands. */
export interface Hold { mark: HeldMark; from: number; slot: string; keepsAfter: boolean }

/** `base`: the slot's fall mark at the hold line; `from`: the count of moves logged before it. */
export function holdOf(base: FellMark, from: number, ref: string, parts: string[], gimmick: GimmickPin): Hold {
  const reason = parts[1] === 'cant' ? (parts[3] ?? 'prevented') : parts[1] === 'drag' ? 'drag' : 'forced';
  const named = parts[1] === 'cant' && parts[4] && !parts[4].startsWith('[') ? parts[4] : undefined;
  return { mark: { ...base, after: [], reason, ...(named ? { named } : {}), ...gimmick }, from, slot: ref.slice(0, 3), keepsAfter: parts[1] === 'cant' };
}

/** The finished mark, given every move the turn logged. */
export function closeHold(hold: Hold, moves: readonly LoggedMove[]): HeldMark {
  if (hold.keepsAfter) hold.mark.after = moves.slice(hold.from).filter(action => action.slot !== hold.slot);
  return hold.mark;
}
