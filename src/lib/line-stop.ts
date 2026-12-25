/** The words for a line that stops at an open request: a replacement, or a Revival Blessing's pick. */

import type { EvalLine } from '@fulllifegames/eval-engine';

type Side = 'p1' | 'p2';

const SIDE_INDEX: Record<Side, 0 | 1> = { p1: 0, p2: 1 };

export const STOP_HELP = 'A line that stops before a replacement ends on the board before the switch-in.';

export const REVIVAL_HELP = 'A line that stops before a revival ends on the board before the Pokémon comes back.';

const awaited = ({ awaits }: Pick<EvalLine, 'awaits'>): Side[] => (awaits === 'both' ? ['p1', 'p2'] : awaits ? [awaits] : []);
const isRevival = ({ revives }: Pick<EvalLine, 'revives'>, side: Side): boolean => revives === 'both' || revives === side;

export function stopHelp(lines: readonly EvalLine[]): string[] {
  const stops = new Set<string>(lines.flatMap(line => awaited(line).map(side => (isRevival(line, side) ? REVIVAL_HELP : STOP_HELP))));
  return [STOP_HELP, REVIVAL_HELP].filter(help => stops.has(help));
}

export const endBoard = (line: EvalLine): string => {
  const revivals = awaited(line).filter(side => isRevival(line, side)).length;
  if (revivals === 0) return 'Its end is the board before the switch-in.';
  return `Its end is the board before ${revivals === awaited(line).length ? 'the revival' : 'either'}.`;
};

export function endNote(line: EvalLine, playerNames: [string, string]): string | null {
  if (!line.awaits) return null;
  const sides = awaited(line);
  const who = line.awaits === 'both' && !line.revives ? `${playerNames[0]} and ${playerNames[1]} send in their replacements`
    : sides.map(side => `${playerNames[SIDE_INDEX[side]]} ${isRevival(line, side) ? 'revives a Pokémon' : 'sends in a replacement'}`).join(' and ');
  return `The line stops before ${who}. ${endBoard(line)}`;
}

export function stopRow(line: EvalLine, playerNames: [string, string]): string | null {
  if (!line.awaits) return null;
  if (line.awaits === 'both' && !line.revives) return `stops before ${playerNames[0]}'s and ${playerNames[1]}'s replacements`;
  const stops = awaited(line).map(side => (isRevival(line, side) ? `${playerNames[SIDE_INDEX[side]]} revives a Pokémon` : `${playerNames[SIDE_INDEX[side]]}'s replacement`));
  return `stops before ${stops.join(' and ')}`;
}
