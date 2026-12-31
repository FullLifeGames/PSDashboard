import { idsOf } from '../dex-facts/facts.ts';
import { choiceItems } from '../dex-facts/index.ts';
import { isStruggle, toId } from '../ids.ts';
import { dexOf, type RulesDex } from '../rules-dex.ts';
import { blockedMoves } from '../sim-ask/blocked-moves.ts';
import { canHaveDancer, ruleOut, type InferrerState } from './inferrer-state.ts';
import { arg, hasKw, identOf, keyOf, type LogLine } from './log-line.ts';
import { readPowerMove } from './power-moves.ts';

const scanBars = (dex: RulesDex) => dex.items.all().filter(item => item.exists && item.gen <= dex.gen && !item.isChoice && 'onDisableMove' in item).map(item => item.id);
const scanBerries = (dex: RulesDex) => dex.items.all().filter(item => item.exists && item.gen <= dex.gen && item.isBerry).map(item => item.id);

interface Click { ident: string; move: string; ran: boolean; powered: boolean }

// `[from]` marks a move the player did not click, and so does a |cant| line inside the body's own move (Sleep Talk).
function clickOf(state: InferrerState, line: LogLine): Click | null {
  const ran = line.cmd === 'move';
  if (!ran && line.cmd !== 'cant') return null;
  const ident = arg(line, 1);
  const move = arg(line, ran ? 2 : 3);
  if (!move || isStruggle(move) || identOf(ident)?.side !== state.opponentSide) return null;
  if (ran ? hasKw(line, 'from') : state.pendingMove?.attacker === ident || canHaveDancer(state, ident)) return null;
  return { ident, move, ran, powered: ran && !!readPowerMove(dexOf(state), line) };
}

// The request bars Max Guard with its base move, and Stuff Cheeks from every body without a Berry.
function refusedBy(dex: RulesDex, item: string, move: string): boolean {
  const { id, isMax, category } = dex.moves.get(move);
  const [berry] = idsOf(dex, 'berries', scanBerries);
  const [free, refused] = [berry, item].map(held => blockedMoves(dex, { item: held, acted: true, ateBerry: true }));
  if (!free || !refused) return false;
  return isMax && category === 'Status' ? refused.size > free.size : refused.has(id) && !free.has(id);
}

/** Reads the clicks a held item would have refused: a stopped move was clicked too, but locks its user into nothing. */
export function noteClick(state: InferrerState, line: LogLine) {
  const click = clickOf(state, line);
  if (!click) return;
  const dex = dexOf(state);
  const key = keyOf(click.ident);
  const nickname = key.slice(4);
  const id = toId(click.move);
  const lock = state.locks.get(key);
  // A Dynamaxed body picks any Max Move whatever it holds.
  if (!click.powered && lock && lock !== id && !canHaveDancer(state, click.ident)) {
    for (const item of choiceItems(dex)) ruleOut(state, nickname, 'items', item);
  }
  if (click.ran && !click.powered && !lock) state.locks.set(key, id);
  for (const item of idsOf(dex, 'clickBars', scanBars)) if (refusedBy(dex, item, click.move)) ruleOut(state, nickname, 'items', item);
}
