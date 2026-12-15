import { rule } from './data.ts';
import { arg, isEffect, keyword, mainIdent, sameIdent, type LogLine } from './log-line.ts';
import { addUnique, resolve, type ReaderState } from './state.ts';

const SWAP_MOVES = rule('itemSwapMoves');
const REVEALING_MOVES = rule('itemRevealingMoves');
const TAKING_EFFECTS = rule('itemTakingEffects');
const ATTACKER_HURTING = rule('attackerHurtingItems');
const PASSED_ON = rule('itemsPassedOnContact');
const THROWING = rule('itemThrowingMoves');

const moveName = (effect: string | null): string => (effect?.startsWith('move:') ? effect.slice(5).trim() : '');

/** The items the Pokémon brought; an item it received by Trick, Thief or the like is no item of its set. */
export function readItemLine(state: ReaderState, line: LogLine): void {
  switch (line.cmd) {
    case 'move':
      if (SWAP_MOVES.has(arg(line, 2) ?? '')) startSwap(state, arg(line, 1), arg(line, 3));
      state.thrown = THROWING.has(arg(line, 2) ?? '') ? { user: arg(line, 1), target: arg(line, 3) } : null;
      return;
    case 'turn':
      state.eaten = null;
      state.thrown = null;
      return;
    case '-item':
      return readItemGain(state, line);
    case '-enditem':
      readEaten(state, line);
      return revealItem(state, mainIdent(line), arg(line, 2));
    case '-mega':
    case '-burst':
      // "|-mega|p1a: Nick|Venusaur|Venusaurite", "|-burst|p1a: Nick|Necrozma-Ultra|Ultranecrozium Z"
      return revealItem(state, mainIdent(line), arg(line, 3));
    case '-activate':
      return readActivate(state, line);
    default:
      if (isEffect(line)) readItemEffect(state, line);
  }
}

function readActivate(state: ReaderState, line: LogLine): void {
  const effect = arg(line, 2)?.trim() ?? '';
  if (SWAP_MOVES.has(moveName(effect))) startSwap(state, mainIdent(line), keyword(line, 'of'));
  else if (REVEALING_MOVES.has(moveName(effect))) revealItem(state, mainIdent(line), arg(line, 3));
  else if (effect.startsWith('item:')) revealItem(state, mainIdent(line), effect.slice(5));
}

// "[from] item: Leftovers"; damage from an item names its holder as [of], or the target where an attacker got hurt.
function readItemEffect(state: ReaderState, line: LogLine): void {
  const from = keyword(line, 'from');
  if (!from?.startsWith('item:')) return;
  const item = from.slice(5).trim();
  let holder = mainIdent(line);
  if (line.cmd === '-damage' && keyword(line, 'of') !== null) holder = keyword(line, 'of');
  else if (line.cmd === '-damage' && ATTACKER_HURTING.has(item)) holder = null;
  // Sticky Barb moves to an attacker without an item and writes no line: one that showed another item caught it.
  if (PASSED_ON.has(item) && resolve(state, holder)?.items.some(other => other !== item)) return;
  if (state.eaten?.item === item && state.eaten.member === resolve(state, holder)) return;
  // A flung berry writes no line of its own: its effect on the target is the first sign of it.
  if (state.thrown && resolve(state, holder) === resolve(state, state.thrown.target)) {
    holder = state.thrown.user;
    state.thrown = null;
  }
  revealItem(state, holder, item);
}

// "|-enditem|p2a: Foe|Sitrus Berry|[from] stealeat|[move] Bug Bite|[of] p1a: Eater", or "[from] move: Fling":
// the eater or the Fling target shows the berry's effect next, though the berry was not its own.
function readEaten(state: ReaderState, line: LogLine): void {
  const from = keyword(line, 'from');
  const eater = from === 'stealeat' ? keyword(line, 'of') : THROWING.has(moveName(from)) ? state.thrown?.target ?? null : null;
  if (THROWING.has(moveName(from))) state.thrown = null;
  const member = resolve(state, eater);
  const item = arg(line, 2)?.trim();
  if (member && item) state.eaten = { member, item };
}

function readItemGain(state: ReaderState, line: LogLine): void {
  const item = arg(line, 2);
  const from = keyword(line, 'from');
  const main = mainIdent(line);
  if (SWAP_MOVES.has(moveName(from))) {
    const giver = sameIdent(main, state.swap.user) ? state.swap.target : state.swap.user;
    const original = resolve(state, giver);
    if (original && !state.swap.foreignBefore.has(original)) addUnique(original.items, item);
    markForeign(state, main);
  } else if (from !== null && TAKING_EFFECTS.has(from)) {
    revealItem(state, keyword(line, 'of'), item);
    markForeign(state, main);
  } else {
    revealItem(state, main, item);
  }
}

function startSwap(state: ReaderState, user: string | null, target: string | null): void {
  state.swap = { user, target, foreignBefore: new Set(state.foreignItems) };
}

function markForeign(state: ReaderState, ident: string | null): void {
  const member = resolve(state, ident);
  if (member) state.foreignItems.add(member);
}

function revealItem(state: ReaderState, ident: string | null, item: string | null): void {
  const text = item?.trim();
  if (!text) return;
  const member = resolve(state, ident);
  if (member && !state.foreignItems.has(member)) addUnique(member.items, text);
}
