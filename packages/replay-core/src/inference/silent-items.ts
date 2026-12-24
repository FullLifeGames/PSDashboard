import { dexOf } from '../rules-dex.ts';
import { changesHit, moveTypeMayShift, readable, type LandedHit } from './blocked-effects.ts';
import type { InferrerState } from './inferrer-state.ts';
import { partyMayHideIllusion, possibleAbilities, ruleOutUnknown, unknownItemHolder } from './item-evidence.ts';
import { foeStopsBerry, ignoresItem } from './item-triggers.ts';
import { arg, hasKw, keyOf, type LogLine } from './log-line.ts';
import { hitAnswerers, mayAnswerHit, typesUnder } from './spent-items.ts';

// A move that sets its own type leaves the type open: then the item must answer every one.
function candidatesOf(state: InferrerState, hit: LandedHit): { id: string; eaten: boolean }[] {
  const dex = dexOf(state);
  const open = hit.blow.typeMod === null;
  const types = open ? dex.types.all().map(type => type.name as string) : typesUnder(dex, hit.move, possibleAbilities(state, hit.attacker) ?? []);
  return [...hitAnswerers(dex).keys()].flatMap(id => {
    const answers = types.map(type => mayAnswerHit(dex, id, type, hit.blow));
    const speaks = open ? answers.every(answer => answer.answers) : answers.some(answer => answer.answers);
    return speaks ? [{ id, eaten: answers.some(answer => answer.eaten) }] : [];
  });
}

function hitOf(state: InferrerState, line: LogLine): LandedHit | null {
  const target = arg(line, 1);
  const items = state.triggerWatch?.items;
  if (!items?.move || keyOf(items.move.attacker) === keyOf(target)) return null;
  const move = dexOf(state).moves.get(items.move.move);
  if (!move.exists || move.category === 'Status') return null;
  const typeMod = moveTypeMayShift(state, items.move.move) ? null : items.effectiveness.get(keyOf(target)) ?? 0;
  return { target, ...items.move, blow: { full: state.hitWalk!.fullBeforeHit, lethal: arg(line, 2).startsWith('0 '), typeMod } };
}

export function watchSilentItems(state: InferrerState, line: LogLine) {
  const key = keyOf(arg(line, 1));
  if (line.cmd !== '-damage' || hasKw(line, 'from') || !key.startsWith(state.opponentSide) || !readable(state)) return;
  if (partyMayHideIllusion(state) || !state.triggerWatch || ignoresItem(state, state.triggerWatch, { holder: key, ident: arg(line, 1) })) return;
  const info = unknownItemHolder(state, key);
  const hit = info && hitOf(state, line);
  if (!hit) return;
  const open = candidatesOf(state, hit).filter(({ id }) => !info.ruledOut?.items.includes(id));
  for (const { id, eaten } of open) {
    if (eaten && foeStopsBerry(state, state.triggerWatch.items, key)) continue;
    if (changesHit(state, hit, dexOf(state).items.get(id).name)) ruleOutUnknown(state, key, id);
  }
}
