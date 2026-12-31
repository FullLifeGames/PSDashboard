import { KLUTZ } from '../team/klutz-items.ts';
import { findPokemon, ruleOut, type InferrerState } from './inferrer-state.ts';
import { itemSuppressed, possibleAbilities } from './item-evidence.ts';
import { identOf, keyOf } from './log-line.ts';

const mayBeKlutz = (state: InferrerState, ident: string): boolean => possibleAbilities(state, ident)?.has(KLUTZ) !== false;

// The client's own `getPokemon` moves a body into the slot its ident names, so this lookup only reads.
function clientAbility(state: InferrerState, ident: string): string | undefined {
  const { side } = identOf(ident) ?? {};
  const owner = side && state.hitWalk?.battle[side as 'p1' | 'p2'];
  return owner ? owner.team.find(mon => mon.originalIdent === keyOf(ident))?.ability : undefined;
}

/** Whether the log shows the held item switched off: Magic Room, Embargo, or Klutz as the ability of the moment. */
export const itemOff = (state: InferrerState, ident: string): boolean =>
  itemSuppressed(state, keyOf(ident)) || clientAbility(state, ident) === KLUTZ;

/** Whether the held item may do nothing right now: switched off, or in the hands of a possible Klutz. */
export const itemMayBeOff = (state: InferrerState, ident: string): boolean => itemOff(state, ident) || mayBeKlutz(state, ident);

/** Rules items out that a working item disproves; a possible Klutz waits for the end of the log. */
export function ruleOutUnlessKlutz(state: InferrerState, ident: string, items: Iterable<string>) {
  const key = keyOf(ident);
  const waiting = mayBeKlutz(state, ident) ? state.klutzDoubts.get(ident) ?? new Set<string>() : null;
  if (waiting) state.klutzDoubts.set(ident, waiting);
  for (const item of items) {
    if (waiting) waiting.add(item);
    else ruleOut(state, key.slice(4), 'items', item);
  }
}

/** After the last line: a body that may still have Klutz keeps the mark on its waiting items. */
export function settleKlutzDoubts(state: InferrerState) {
  for (const [ident, items] of state.klutzDoubts) {
    const ability = possibleAbilities(state, ident);
    if (ability?.size === 1 && ability.has(KLUTZ)) continue;
    const name = keyOf(ident).slice(4);
    const settled = findPokemon(state, name)?.ruledOut?.items ?? [];
    const waiting = [...items].filter(id => !settled.includes(id));
    for (const item of waiting) ruleOut(state, name, 'items', item);
    const ruledOut = findPokemon(state, name)?.ruledOut;
    if (ruledOut && waiting.length && mayBeKlutz(state, ident)) ruledOut.unlessKlutz = [...(ruledOut.unlessKlutz ?? []), ...waiting];
  }
}
