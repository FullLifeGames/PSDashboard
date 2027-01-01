import { idsOf } from '../dex-facts/facts.ts';
import { choiceItems } from '../dex-facts/index.ts';
import { isStruggle, toId } from '../ids.ts';
import { dexOf, type RulesDex } from '../rules-dex.ts';
import { blockedMoves } from '../sim-ask/blocked-moves.ts';
import { canHaveDancer, type InferrerState } from './inferrer-state.ts';
import { itemOff, ruleOutUnlessKlutz } from './item-off.ts';
import { arg, hasKw, identOf, keyOf, type LogLine } from './log-line.ts';
import { readPowerMove } from './power-moves.ts';

const scanBars = (dex: RulesDex) => dex.items.all().filter(item => item.exists && item.gen <= dex.gen && !item.isChoice && 'onDisableMove' in item).map(item => item.id);
const scanBerries = (dex: RulesDex) => dex.items.all().filter(item => item.exists && item.gen <= dex.gen && item.isBerry).map(item => item.id);

interface Click { ident: string; move: string; ran: boolean; powered: boolean }

// `[from]` marks a move the player did not click, and so does a |cant| line inside the body's own move (Sleep Talk).
export function clickOf(state: InferrerState, line: LogLine): Click | null {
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

function judgeClick(state: InferrerState, { ident, move, powered }: Click, held: string | undefined) {
  const dex = dexOf(state);
  // A Dynamaxed body picks any Max Move whatever it holds.
  if (!powered && held && held !== toId(move) && !canHaveDancer(state, ident)) ruleOutUnlessKlutz(state, ident, choiceItems(dex));
  ruleOutUnlessKlutz(state, ident, [...idsOf(dex, 'clickBars', scanBars)].filter(item => refusedBy(dex, item, move)));
}

// The simulator bars moves at the turn's request, so the item must work there.
function noteRequest(state: InferrerState) {
  const bodies = [...state.itemWatch?.slots ?? []].filter(([position, key]) => itemOff(state, `${position}: ${key.slice(4)}`));
  state.offAtRequest = new Set(bodies.map(([, key]) => key));
}

/** Reads the clicks a held item would have refused: a stopped move was clicked too, but locks its user into nothing. */
export function noteClick(state: InferrerState, line: LogLine) {
  if (line.cmd === 'turn') noteRequest(state);
  const click = clickOf(state, line);
  if (!click) return;
  const key = keyOf(click.ident);
  const id = toId(click.move);
  const lock = state.locks.get(key) ?? { free: new Set<string>() };
  const offAtRequest = state.offAtRequest.has(key);
  // Encore and Instruct can repeat a move that ran while no item worked: it is no click.
  if (!offAtRequest && !lock.free.has(id)) judgeClick(state, click, lock.move);
  if (!click.ran || click.powered) return;
  const off = itemOff(state, click.ident);
  if (off || offAtRequest) lock.free.add(id);
  if (!off) lock.move ??= id;
  state.locks.set(key, lock);
}
