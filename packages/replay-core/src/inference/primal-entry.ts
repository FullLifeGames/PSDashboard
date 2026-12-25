import { toId } from '../ids.ts';
import { dexOf, type RulesDex } from '../rules-dex.ts';
import { itemSetValue, revealedField } from '../team-info.ts';
import { findPokemon, ruleOut, type InferrerState } from './inferrer-state.ts';
import { arg, identOf, type LogLine } from './log-line.ts';

const SETTLED = new Set(['move', 'cant', 'turn', 'upkeep']);
const orbs = new WeakMap<RulesDex, { id: string; users: string[] }[]>();

function orbsOf(dex: RulesDex, species: string): string[] {
  const known = orbs.get(dex) ?? dex.items.all().filter(item => item.isPrimalOrb && item.gen <= dex.gen).map(({ id, itemUser }) => ({ id, users: (itemUser ?? []).map(toId) }));
  orbs.set(dex, known);
  return known.filter(({ users }) => users.includes(toId(species))).map(({ id }) => id);
}

function settleEntries(state: InferrerState, arrived: Set<string>) {
  for (const name of arrived) {
    const info = findPokemon(state, name);
    if (!info || itemSetValue(info.item.value)) continue;
    for (const id of orbsOf(dexOf(state), info.species)) ruleOut(state, name, 'items', id);
  }
  arrived.clear();
}

function bookOrb(state: InferrerState, line: LogLine, name: string) {
  const info = findPokemon(state, name);
  if (info && !itemSetValue(info.item.value) && !state.swappedIdents.has(arg(line, 1))) info.item = revealedField(arg(line, 2));
}

/** Books the orb a Primal Reversion names, and rules it out for a body that entered and stayed without one. */
export function watchPrimalEntries(state: InferrerState, line: LogLine) {
  const arrived = (state.arrived ??= new Set());
  if (SETTLED.has(line.cmd)) settleEntries(state, arrived);
  const ident = identOf(arg(line, 1));
  if (ident?.side !== state.opponentSide) return;
  if (line.cmd === 'switch' || line.cmd === 'drag') arrived.add(ident.name);
  else if (line.cmd === 'faint' || line.cmd === '-primal') arrived.delete(ident.name);
  if (line.cmd === '-primal') bookOrb(state, line, ident.name);
}
