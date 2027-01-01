import { toId } from '../ids.ts';
import { dexOf, type RulesDex } from '../rules-dex.ts';
import { battleOrigins, formeChange, type FormeChange } from '../spreads/battle-forme.ts';
import { clickOf } from './click-evidence.ts';
import { findPokemon, type InferrerState } from './inferrer-state.ts';
import { arg, identOf, type LogLine } from './log-line.ts';

type ClickedChange = Exclude<FormeChange, 'primal'>;
type FormeItems = Map<string, ClickedChange>;

export interface FormeWatch { turn: number; used: Set<ClickedChange>; counted: Map<string, number> }

const CLICKS: Record<string, ClickedChange> = { '-mega': 'mega', '-burst': 'burst' };
const itemsByDex = new WeakMap<RulesDex, Map<string, FormeItems>>();

function scanItems(dex: RulesDex): Map<string, FormeItems> {
  const items = new Map<string, FormeItems>();
  for (const forme of dex.species.all()) {
    const item = forme.requiredItem ? dex.items.get(forme.requiredItem) : undefined;
    const change = item && item.gen <= dex.gen && formeChange(item);
    if (!change || change === 'primal') continue;
    // A stone's table names the forme that clicks: a Zygarde evolves only once it is Complete.
    const origins = change === 'mega' ? Object.keys(item!.megaStone ?? {}) : battleOrigins(dex, forme);
    for (const origin of origins) items.set(toId(origin), (items.get(toId(origin)) ?? new Map()).set(item!.id, change));
  }
  return items;
}

function formeItems(dex: RulesDex, species: string): FormeItems {
  const items = itemsByDex.get(dex) ?? scanItems(dex);
  itemsByDex.set(dex, items);
  return items.get(toId(species)) ?? new Map();
}

/** Counts, per item whose forme a click takes, the turns a body clicked a move while its team still had that change. */
export function watchIdleStones(state: InferrerState, line: LogLine) {
  const watch = (state.formeWatch ??= { turn: 0, used: new Set(), counted: new Map() });
  if (line.cmd === 'turn') watch.turn = Number(arg(line, 1));
  const ident = identOf(arg(line, 1));
  if (ident?.side !== state.opponentSide) return;
  if (CLICKS[line.cmd]) watch.used.add(CLICKS[line.cmd]);
  if (!clickOf(state, line) || watch.counted.get(ident.name) === watch.turn) return;
  watch.counted.set(ident.name, watch.turn);
  const info = findPokemon(state, ident.name);
  const idle = info ? [...formeItems(dexOf(state), info.species)].filter(([, change]) => !watch.used.has(change)) : [];
  if (idle.length === 0) return;
  const turns = (info!.idleStones ??= {});
  for (const [id] of idle) turns[id] = (turns[id] ?? 0) + 1;
}
