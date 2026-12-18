// The marks of a slot whose chosen action the log never shows: a fall or the game's end.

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
