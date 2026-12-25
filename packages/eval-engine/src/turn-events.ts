import { undisguisedLog } from '@fulllifegames/replay-core';
import { normalizeLineEndings } from './line-endings.ts';

/** The lines strictly between `|turn|N` and `|turn|N+1`, unlike a TurnSnapshot's `log` chunk (grouped by snapshot). */
export function turnEvents(rawLog: string, turn: number): string[] {
  const lines = normalizeLineEndings(rawLog).split('\n');
  const start = lines.indexOf(`|turn|${turn}`);
  if (start < 0) return [];
  const events: string[] = [];
  for (let index = start + 1; index < lines.length; index++) {
    if (lines[index].startsWith('|turn|')) break;
    events.push(lines[index]);
  }
  return events;
}

/** `result[turn]` holds that turn's events, split in one pass. */
export function allTurnEvents(rawLog: string): string[][] {
  const byTurn: string[][] = [];
  let current: string[] | null = null;
  for (const line of undisguisedLog(rawLog).split('\n')) {
    const match = line.match(/^\|turn\|(\d+)/);
    if (match) {
      current = [];
      byTurn[parseInt(match[1], 10)] = current;
      continue;
    }
    current?.push(line);
  }
  return byTurn;
}
