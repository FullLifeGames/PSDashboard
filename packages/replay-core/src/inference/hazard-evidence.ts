import { Protocol } from '@pkmn/protocol';
import { hasHandler } from '../dex-facts/facts.ts';
import { dexOf, type RulesDex } from '../rules-dex.ts';
import type { InferrerState } from './inferrer-state.ts';
import { arg, fromEffect, hasKw, keyOf, type LogLine } from './log-line.ts';

const ENTRY_ENDS = new Set(['move', 'cant', 'done', 'upkeep', 'turn']);

/** Whether the name is an entry hazard's: a side condition that meets a switch-in (G-Max Steelsurge is one). */
export function isEntryHazard(dex: RulesDex, name: string): boolean {
  const condition = dex.conditions.get(name);
  return hasHandler(condition, ['onSideStart']) && hasHandler(condition, ['onSwitchIn', 'onEntryHazard']);
}

function hazardStands(state: InferrerState): boolean {
  const side = state.hitWalk?.battle[state.opponentSide];
  return Object.keys(side?.sideConditions ?? {}).some(id => isEntryHazard(dexOf(state), id));
}

/** Follows the bodies that just entered: the hazards act before any other action. */
export function watchEntrants(state: InferrerState, line: LogLine) {
  if (ENTRY_ENDS.has(line.cmd)) state.entrants.clear();
  else if (line.cmd === 'switch' || line.cmd === 'drag') state.entrants.add(keyOf(arg(line, 1)));
}

/** Whether the line shows a hazard act on its body, which Heavy-Duty Boots would have stopped. */
export function hazardActs(state: InferrerState, line: LogLine): boolean {
  const dex = dexOf(state);
  if (line.cmd === '-damage') return !fromEffect(line).type && isEntryHazard(dex, fromEffect(line).name);
  if (line.cmd === '-activate') return isEntryHazard(dex, Protocol.parseEffect(arg(line, 2)).name);
  // The status of Toxic Spikes names no source.
  return line.cmd === '-status' && !hasKw(line, 'from') && state.entrants.has(keyOf(arg(line, 1))) && hazardStands(state);
}
