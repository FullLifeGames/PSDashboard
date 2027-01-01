import type { PokemonSet } from '@pkmn/sim';
import { toId } from '../ids.ts';

export interface FormeDex {
  species: { get(name: string): FormeRow };
  items: { get(name: string): { megaStone?: unknown } };
}

export interface FormeRow {
  exists: boolean;
  name: string;
  baseSpecies: string;
  battleOnly?: string | readonly string[];
  changesFrom?: string;
  isMega?: boolean;
  requiredItem?: string;
  requiredItems?: readonly string[];
  abilities: object;
  baseStats: { readonly spe: number };
}

// From the item's own table: the Mega-Z formes carry no `isMega`.
function stoneOrigins(dex: FormeDex, forme: FormeRow): string[] {
  const stones = [forme.requiredItem, ...(forme.requiredItems ?? [])].filter((name): name is string => !!name);
  return stones.flatMap(stone => {
    const table = dex.items.get(stone).megaStone;
    if (!table || typeof table !== 'object') return [];
    return Object.entries(table as Record<string, string>).filter(([, mega]) => mega === forme.name).map(([base]) => base);
  });
}

/** How an item changes its holder in battle: a click (Mega Evolution, Ultra Burst) or the entry (Primal Reversion). */
export type FormeChange = 'mega' | 'burst' | 'primal';

/** For the `requiredItem` of a forme with `battleOrigins`; null for one that acts before turn 1 (Rusted Sword). */
export const formeChange = (item: { megaStone?: unknown; isPrimalOrb?: boolean; zMove?: unknown }): FormeChange | null =>
  (item.megaStone ? 'mega' : item.isPrimalOrb ? 'primal' : item.zMove ? 'burst' : null);

/** What a forme made in battle was before: the species `battleOnly` names and the one its stone turns into it. */
export const battleOrigins = (dex: FormeDex, forme: FormeRow): string[] =>
  [...new Set([...([] as string[]).concat(forme.battleOnly ?? []), ...stoneOrigins(dex, forme)])];

/** The species a battle forme comes from, read from the Dex; empty for a species a team carries as it is. */
export function formeOrigin(dex: FormeDex, species: string): string[] {
  return [...originsOf(dex, species, new Set())];
}

const madeInBattle = (dex: FormeDex, forme: FormeRow) => !!forme.isMega || battleOrigins(dex, forme).length > 0;

function originsOf(dex: FormeDex, species: string, seen: Set<string>): Set<string> {
  const forme = dex.species.get(species);
  const carried = new Set<string>();
  if (!forme.exists || seen.has(forme.name)) return carried;
  const path = new Set(seen).add(forme.name);
  const names = [
    ...([] as string[]).concat(forme.battleOnly ?? []),
    ...(forme.changesFrom ? [forme.changesFrom] : []),
    ...stoneOrigins(dex, forme),
    ...(forme.isMega ? [forme.baseSpecies] : []),
  ];
  for (const name of names) {
    const origin = dex.species.get(name);
    if (!origin.exists || origin.name === forme.name) continue;
    // A forme with `changesFrom` only (Zygarde-10%) is carried by a team; one made in battle leads on.
    const further = madeInBattle(dex, origin) ? originsOf(dex, origin.name, path) : new Set<string>();
    if (further.size === 0) carried.add(origin.name);
    else for (const base of further) carried.add(base);
  }
  return carried;
}

const named = (sets: readonly PokemonSet[], species: string) =>
  sets.some(set => toId(set.species) === toId(species) || toId(set.name || '') === toId(species));

/** The species whose set a mon plays as: its own name when a set carries it, else the first origin a set carries. */
export function originIn(dex: FormeDex, sets: readonly PokemonSet[], species: string): string | undefined {
  if (named(sets, species)) return undefined;
  return formeOrigin(dex, species).find(origin => named(sets, origin));
}

/** The ability a forme fights with: the set's when the forme can have it, else the forme's own first (a Mega's). */
export function formeAbility(dex: FormeDex, forme: string | undefined, setAbility: string | undefined): string | undefined {
  if (!forme) return setAbility || undefined;
  const own = Object.values(dex.species.get(forme).abilities as Record<string, string | undefined>).filter((name): name is string => !!name);
  if (setAbility && own.some(name => toId(name) === toId(setAbility))) return setAbility;
  return own[0] ?? (setAbility || undefined);
}
