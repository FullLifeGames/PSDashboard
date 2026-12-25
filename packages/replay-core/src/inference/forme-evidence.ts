import { toId } from '../ids.ts';
import { dexOf, type RulesDex } from '../rules-dex.ts';
import { battleOrigins, formeChange, type FormeChange } from '../spreads/battle-forme.ts';
import { itemSetValue } from '../team-info.ts';
import { ownMove } from './client-facts.ts';
import { findPokemon, ruleOut, type InferrerState } from './inferrer-state.ts';
import { arg, identOf, type LogLine } from './log-line.ts';

// Design: EVALUATION-DETAILS.md "A stone that stays unused".

interface FormeItem { id: string; change: FormeChange }
type ClickedChange = Exclude<FormeChange, 'primal'>;

const IDLE_TURNS = 2;
const CLICKS: Record<string, ClickedChange> = { '-mega': 'mega', '-burst': 'burst' };
const ENTRIES = new Set(['switch', 'drag']);
const SETTLED = new Set(['move', 'cant', 'turn', 'upkeep']);

const itemsByDex = new WeakMap<RulesDex, Map<string, FormeItem[]>>();

function formeItems(dex: RulesDex, species: string): FormeItem[] {
  let items = itemsByDex.get(dex);
  if (!items) {
    items = new Map();
    for (const forme of dex.species.all()) {
      const item = forme.requiredItem ? dex.items.get(forme.requiredItem) : undefined;
      const change = item && item.gen <= dex.gen && formeChange(item);
      if (!change) continue;
      // A stone's table names the forme that clicks: a Zygarde evolves only once it is Complete.
      const origins = Object.keys(item!.megaStone ?? {});
      for (const origin of change === 'mega' ? origins : battleOrigins(dex, forme)) items.set(toId(origin), [...(items.get(toId(origin)) ?? []), { id: item.id, change }]);
    }
    itemsByDex.set(dex, items);
  }
  return items.get(toId(species)) ?? [];
}

interface FormeWatch {
  turns: Map<string, Set<number>>;
  usedAt: Partial<Record<ClickedChange, number>>;
  arrived: Set<string>;
  stayed: Set<string>;
  primal: Set<string>;
}

function noteEntries(watch: FormeWatch, line: LogLine, name: string | undefined) {
  if (SETTLED.has(line.cmd)) {
    for (const arrival of watch.arrived) watch.stayed.add(arrival);
    watch.arrived.clear();
  }
  if (!name) return;
  if (ENTRIES.has(line.cmd)) watch.arrived.add(name);
  else if (line.cmd === 'faint') watch.arrived.delete(name);
  // The forme stays for the game: a later entry shows no second reversion.
  else if (line.cmd === '-primal') watch.primal.add(name);
}

function watchFormes(state: InferrerState): FormeWatch {
  const watch: FormeWatch = { turns: new Map(), usedAt: {}, arrived: new Set(), stayed: new Set(), primal: new Set() };
  let turn = 0;
  for (const line of state.lines) {
    if (line.cmd === 'turn') turn = Number(arg(line, 1));
    const ident = identOf(arg(line, 1));
    const name = ident?.side === state.opponentSide ? ident.name : undefined;
    noteEntries(watch, line, name);
    if (!name) continue;
    if (CLICKS[line.cmd]) watch.usedAt[CLICKS[line.cmd]] ??= turn;
    // Struggle and a locked turn offer no Mega Evolution (getMoveRequestData); `ownMove` reads neither.
    if (line.cmd === 'move' && ownMove(state, line)) watch.turns.set(name, (watch.turns.get(name) ?? new Set()).add(turn));
  }
  return watch;
}

/** Notes the items whose forme a body could have taken and did not: by a click on two turns, or on its entry. */
export function readUnusedFormes(state: InferrerState) {
  const watch = watchFormes(state);
  const dex = dexOf(state);
  for (const name of new Set([...watch.turns.keys(), ...watch.stayed])) {
    const info = findPokemon(state, name);
    if (!info || itemSetValue(info.item.value)) continue;
    const items = formeItems(dex, info.species);
    const turns = [...(watch.turns.get(name) ?? [])];
    const idle = items.filter(({ change }) => change !== 'primal' && turns.filter(turn => turn < (watch.usedAt[change] ?? Infinity)).length >= IDLE_TURNS);
    if (idle.length > 0) info.idleStones = idle.map(({ id }) => id);
    if (watch.stayed.has(name) && !watch.primal.has(name)) for (const { id, change } of items) if (change === 'primal') ruleOut(state, name, 'items', id);
  }
}
