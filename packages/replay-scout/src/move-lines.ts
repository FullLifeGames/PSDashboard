import { DEX, rule } from './data.ts';
import { arg, keyword, mainIdent, type LogLine } from './log-line.ts';
import { addUnique, bookAbility, resolve, type Member, type ReaderState } from './state.ts';

const OUTSIDE_SETS = rule('movesOutsideSets');
const FOREIGN_CALLERS = rule('callersOfForeignMoves');
const REFLECTING = rule('moveReflectingAbilities');
const REVEALING = rule('moveRevealingAbilities');

/** The moves of the set: used moves, and moves `cant` or a move-revealing ability names. */
export function readMoveLine(state: ReaderState, line: LogLine): void {
  switch (line.cmd) {
    case 'move':
      return readMove(state, line);
    case 'cant': {
      // "|cant|p1a: Nick|move: Taunt|Calm Mind"; a blocking ability names the attacker as [of].
      const prevented = arg(line, 3);
      if (prevented?.trim() && !prevented.startsWith('[')) revealMoveOf(state, keyword(line, 'of') ?? mainIdent(line), prevented);
      return;
    }
    case '-activate':
      if (REVEALING.has(abilityName(arg(line, 2)))) revealMoveOf(state, keyword(line, 'of'), arg(line, 3));
  }
}

const abilityName = (effect: string | null): string => (effect?.startsWith('ability:') ? effect.slice(8).trim() : '');

function readMove(state: ReaderState, line: LogLine): void {
  const move = arg(line, 2);
  const member = move === null ? null : resolve(state, arg(line, 1));
  if (!member || move === null) return;
  const from = keyword(line, 'from');
  if (from !== null) {
    // A move an ability used (Magic Bounce, Dancer) is no move of the set, and neither is one another move called.
    if (from.startsWith('ability:')) return bookAbility(state, member, abilityName(from));
    const reflecting = [...REFLECTING].find(ability => from.includes(ability));
    if (reflecting) return bookAbility(state, member, reflecting);
    if (FOREIGN_CALLERS.has(from.startsWith('move:') ? from.slice(5).trim() : from)) return;
  }
  if (isMaxMove(move)) return;
  revealMove(state, member, move);
}

/** Max moves hide the move they come from. */
export const isMaxMove = (move: string): boolean => move.startsWith('Max ') || move.startsWith('G-Max ');

function revealMoveOf(state: ReaderState, ident: string | null, move: string | null): void {
  const member = resolve(state, ident);
  if (member && move?.trim()) revealMove(state, member, move.trim());
}

// A transformed Pokémon uses the moves of the one it copied; a Z-move shows its crystal, not a move of the set.
function revealMove(state: ReaderState, member: Member, used: string): void {
  const owner = state.transformed.get(member) ?? member;
  let move = used;
  if (move.startsWith('Z-') && move.length > 2) {
    move = move.slice(2);
    addUnique(member.items, DEX.zStatusCrystals[move]);
  }
  const crystal = DEX.zMoveCrystals[move];
  if (crystal) addUnique(member.items, crystal);
  else if (!OUTSIDE_SETS.has(move)) addUnique(owner.moves, move);
}
