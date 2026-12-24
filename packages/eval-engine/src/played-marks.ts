import { toId, type RulesDex } from '@fulllifegames/replay-core';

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

export interface FellTrack { moves: LoggedMove[]; speedMoved: boolean }

export function trackLine(track: FellTrack, line: string, parts: string[]): void {
  track.moves.push(...loggedMoves([line]));
  if (movesSpeed(parts)) track.speedMoved = true;
}

export const fellMark = (track: FellTrack, ref: string, activations: string[]): FellMark => ({
  before: track.moves.filter(action => action.slot !== ref.slice(0, 3)),
  speedMoved: track.speedMoved,
  activations: [...activations],
});

export const activationLines = (lines: string[]): string[] => lines.filter(line => line.startsWith('|-activate|'));

/** A slot that chose a move the log never shows: its own `|cant|` line, a forced switch or a drag came first. */
export interface HeldMark extends FellMark {
  after: LoggedMove[];
  reason: string;
  named?: string;
  tera: boolean;
  mega: boolean;
  ultra: boolean;
}

export interface GimmickPin { tera: boolean; mega: boolean; ultra: boolean }

export interface OrderTrack { moveRan: boolean; aheadOfSwitch: string[]; leaving: Record<string, string> }

export const orderTrack = (): OrderTrack => ({ moveRan: false, aheadOfSwitch: [], leaving: {} });

export const runsAheadOfSwitch = (dex: RulesDex, move: string): boolean =>
  Object.keys(dex.moves.get(move).condition ?? {}).some(key => key.endsWith('BeforeSwitchOut'));

export function noteLeaving(order: OrderTrack, dex: RulesDex, parts: string[]): { kind: 'switch'; name: string; caughtBy: string } | undefined {
  const slot = (parts[2] ?? '').slice(0, 3);
  // A switch a move forced (Emergency Exit) comes after that move; a chosen one comes before every move.
  const move = parts[1] === '-activate' && !order.moveRan && parts[3]?.startsWith('move: ') ? parts[3].slice(6) : '';
  if (move && runsAheadOfSwitch(dex, toId(move))) order.leaving[slot] = move;
  const caughtBy = parts[1] === 'faint' ? order.leaving[slot] : undefined;
  return caughtBy ? { kind: 'switch', name: '', caughtBy } : undefined;
}

export function trackOrder(order: OrderTrack, parts: string[], loggedMove: boolean): void {
  // resolveAction orders a chosen switch (103) before every move (200); Pursuit announces its early run by `-activate`.
  if (parts[1] === '-activate' && parts[3]?.startsWith('move: ')) order.aheadOfSwitch.push(`${parts[2]?.slice(0, 3)}|${parts[3].slice(6)}`);
  if (parts[1] === 'cant' || (loggedMove && !order.aheadOfSwitch.includes(`${(parts[4] ?? '').slice(0, 3)}|${parts[3]}`))) order.moveRan = true;
}

export interface Hold { mark: HeldMark; from: number; slot: string; keepsAfter: boolean }

export function holdOf(base: FellMark, from: number, ref: string, parts: string[], gimmick: GimmickPin): Hold {
  const reason = parts[1] === 'cant' ? (parts[3] ?? 'prevented') : parts[1] === 'drag' ? 'drag' : 'forced';
  const named = parts[1] === 'cant' && parts[4] && !parts[4].startsWith('[') ? parts[4] : undefined;
  return { mark: { ...base, after: [], reason, ...(named ? { named } : {}), ...gimmick }, from, slot: ref.slice(0, 3), keepsAfter: parts[1] === 'cant' };
}

export function closeHold(hold: Hold, moves: readonly LoggedMove[]): HeldMark {
  if (hold.keepsAfter) hold.mark.after = moves.slice(hold.from).filter(action => action.slot !== hold.slot);
  return hold.mark;
}
