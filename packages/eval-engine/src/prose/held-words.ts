import type { HeldSlot } from '../turn-analysis/types.ts';

const WORDS: Record<string, string> = {
  flinch: 'flinched', slp: 'was asleep', frz: 'was frozen', par: 'was fully paralyzed', recharge: 'had to recharge',
  forced: 'was forced out', drag: 'was dragged out',
};

export function heldWords(entry: HeldSlot, name: string): string {
  if (entry.named && entry.reason.startsWith('move: ')) return `${entry.reason.slice('move: '.length)} stopped ${entry.named}`;
  return `${name} ${WORDS[entry.reason] ?? 'could not move'}`;
}

export const caughtWords = (move: string, name: string): string => `${move} caught ${name} on its way out`;
