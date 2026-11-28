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

/** The turn snapshots of a replay log. */
export function parseReplayLog(log: string): TurnSnapshot[] {
  return parseReplayLogWithObservations(log).snapshots;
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

/** One pass over the log: the handlers read the client before each line applies, then the line feeds it. */
export function parseReplayLogWithObservations(rawLog: string): {
  snapshots: TurnSnapshot[];
  observations: DamageObservation[];
  speedOrders: SpeedOrderObservation[];
  hpEvidence: HiddenPowerEvidence[];
} {
  const log = normalizeLineEndings(rawLog);
  const state = createParserState(log.match(/^\|tier\|([^|\n]+)/m)?.[1]);
  const lines = log.split('\n');

  for (const line of lines) {
    state.currentTurnLines.push(line);
    dispatch(state, line);
    feedLine(state, line);
  }
  flushSpeedOrder(state);
  settleScarfMovers(state);
  settleRacedFormes(state);
  appendFinalSnapshot(state);

  const { snapshots, observations, speedOrders, hpEvidence } = state;
  return { snapshots, observations, speedOrders, hpEvidence };
}
