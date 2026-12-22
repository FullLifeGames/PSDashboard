import type { DamageObservation, HiddenPowerEvidence, SpeedOrderObservation, TurnSnapshot } from './types.ts';
import { createParserState, flushSpeedOrder, type ParserState } from './protocol/parser-state.ts';
import {
  appendFinalSnapshot, feedLine, handleActionBoundary, handleCrit, handleDamage, handleGametype, handleGen, handleMove,
  handleResisted, handleSuperEffective, isActionBoundary,
} from './protocol/handlers.ts';
import { noteItemEnd } from './protocol/item-reading.ts';
import { noteAbilityState } from './protocol/hit-facts.ts';
import { noteSurvivalMarker } from './protocol/survival-marker.ts';
import { noteActivation, settleRacedFormes, settleScarfMovers } from './protocol/speed-evidence.ts';
import { normalizeLineEndings } from './line-endings.ts';
import { undisguisedLog } from './inference/standing-body.ts';

/** The turn snapshots of a replay log. */
export function parseReplayLog(log: string): TurnSnapshot[] {
  return scanBoth(log).snapshots;
}

// A line reaches at most one evidence handler, in this fixed order.
function dispatch(state: ParserState, line: string) {
  if (line.startsWith('|gametype|')) {
    handleGametype(state, line);
  } else if (line.startsWith('|gen|')) {
    handleGen(state, line);
  } else if (line.startsWith('|move|')) {
    handleMove(state, line);
  } else if (line.startsWith('|-supereffective|')) {
    handleSuperEffective(state, line);
  } else if (line.startsWith('|-resisted|')) {
    handleResisted(state, line);
  } else if (line.startsWith('|-crit|')) {
    handleCrit(state, line);
  } else if (/^\|-(?:start\|[^|]*\|(?:protosynthesis|quarkdrive|ability: Slow Start)|end\|[^|]*\|Slow Start|(?:end)?ability\|)/.test(line)) {
    noteAbilityState(state, line);
  } else if (/^\|-(?:activate|enditem|item)\|/.test(line)) {
    noteActivation(state, line);
    if (line.startsWith('|-enditem|')) noteItemEnd(state, line);
    noteSurvivalMarker(state, line);
    if (isActionBoundary(line)) handleActionBoundary(state, line);
  } else if (isActionBoundary(line)) {
    handleActionBoundary(state, line);
  } else if (line.startsWith('|-damage|') && !line.includes('[from]') && state.lastMove) {
    handleDamage(state, line);
  }
}

function scan(log: string): ParserState {
  const state = createParserState(log.match(/^\|tier\|([^|\n]+)/m)?.[1]);
  for (const line of log.split('\n')) {
    state.currentTurnLines.push(line);
    dispatch(state, line);
    feedLine(state, line);
  }
  flushSpeedOrder(state);
  settleScarfMovers(state);
  settleRacedFormes(state);
  appendFinalSnapshot(state);
  return state;
}

const sidesOf = ({ p1, p2 }: TurnSnapshot) => ({ p1, p2 });

function withStanding(shown: TurnSnapshot, own: TurnSnapshot): TurnSnapshot {
  const standing = sidesOf(own);
  const same = JSON.stringify(standing) === JSON.stringify(sidesOf(shown));
  return { ...shown, ...(same ? {} : { standing }), log: own.log };
}

function scanBoth(rawLog: string): { snapshots: TurnSnapshot[]; own: ParserState } {
  const log = normalizeLineEndings(rawLog);
  const shown = scan(log);
  const ownLog = undisguisedLog(log);
  if (ownLog === log) return { snapshots: shown.snapshots, own: shown };
  const own = scan(ownLog);
  return { snapshots: shown.snapshots.map((snapshot, at) => withStanding(snapshot, own.snapshots[at])), own };
}

/** The snapshots as the log shows the field, and the evidence under the bodies behind its disguises. */
export function parseReplayLogWithObservations(log: string): {
  snapshots: TurnSnapshot[];
  observations: DamageObservation[];
  speedOrders: SpeedOrderObservation[];
  hpEvidence: HiddenPowerEvidence[];
} {
  const { snapshots, own: { observations, speedOrders, hpEvidence } } = scanBoth(log);
  return { snapshots, observations, speedOrders, hpEvidence };
}
