import type { DieKind, EvalLine } from '@fulllifegames/eval-engine';

interface DrawWords { words: string; plural: boolean }

const DRAW_WORDS: Record<DieKind | 'unnamed draw', DrawWords> = {
  'accuracy': { words: 'whether a move hits', plural: false },
  'crit': { words: 'critical hits', plural: true },
  'damage-roll': { words: 'the damage roll', plural: false },
  'secondary': { words: 'secondary effects', plural: true },
  'self-effect': { words: 'what a move does to its user', plural: false },
  'hit-count': { words: 'the number of hits of a multi-hit move', plural: false },
  'status-check': { words: 'whether a status stops a Pokémon from moving', plural: false },
  'stalling': { words: 'whether a stalling move works again', plural: false },
  'power': { words: 'a chance that changes a move\'s power', plural: false },
  'speed-tie': { words: 'speed ties', plural: true },
  'ability-proc': { words: 'abilities that trigger by chance', plural: true },
  'item-proc': { words: 'items that trigger by chance', plural: true },
  'move-first': { words: 'who moves first within a priority bracket', plural: false },
  'end-of-turn': { words: 'chances at the end of the turn', plural: true },
  'random-target': { words: 'random targets', plural: true },
  'drag': { words: 'which Pokémon a move drags in', plural: false },
  'unnamed draw': { words: 'draws that no die names', plural: true },
};

const DURATION_WORDS: Record<string, DrawWords> = {
  'slp turns': { words: 'sleep turns', plural: true },
  'confusion turns': { words: 'confusion turns', plural: true },
  'partiallytrapped turns': { words: 'trap turns', plural: true },
  'partialtrappinglock turns': { words: 'trap turns', plural: true },
  'lockedmove turns': { words: 'lock turns', plural: true },
};

function targetWords(targets: EvalLine['unforcedTargets']): DrawWords | null {
  const moves = [...new Set(targets?.map(target => target.move))];
  if (moves.length === 0) return null;
  if (moves.length === 1) return { words: `the target of ${moves[0]}`, plural: false };
  return { words: `the targets of ${moves.slice(0, -1).join(', ')} and ${moves[moves.length - 1]}`, plural: true };
}

export function unforcedParts(line: EvalLine): { words: string; several: boolean } | null {
  if (!line.unforced || line.unforced.length === 0) return null;
  const named = targetWords(line.unforcedTargets);
  const parts = line.unforced.map(kind => (kind === 'random-target' ? named : null)
    ?? (DRAW_WORDS as Record<string, DrawWords>)[kind] ?? DURATION_WORDS[kind] ?? { words: kind.replace(/-/g, ' '), plural: false });
  return { words: parts.map(part => part.words).join(', '), several: parts.length > 1 || parts[0].plural };
}

export function unforcedNote(line: EvalLine): string | null {
  const parts = unforcedParts(line);
  return parts && `The click cannot force ${parts.words}. The seed decides ${parts.several ? 'them' : 'it'}.`;
}
