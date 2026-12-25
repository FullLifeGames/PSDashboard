import { TeamValidator, type PokemonSet } from '@pkmn/sim';
import { toId } from '../ids.ts';
import { dexOf, formatRules, simFormats, type RulesDex } from '../rules-dex.ts';
import { battleOrigins } from '../spreads/battle-forme.ts';
import type { PokemonUsageStats, SmogonUsageStats, UsageProbability } from './stats-types.ts';

type Species = ReturnType<RulesDex['species']['get']>;
type Part = NonNullable<PokemonUsageStats['parts']>[number];

// A regulation the simulator has dropped reads the next one it still has: each one only adds species and items.
function formatOf(id: string): ReturnType<ReturnType<typeof simFormats>['get']> | null {
  const own = simFormats().get(id);
  if (own.exists) return own;
  const [, stem, letter] = /^(.*reg[a-z]*)([a-z])$/.exec(id.replace(/bo3$/, '')) ?? [];
  for (let code = letter?.charCodeAt(0) ?? Infinity; code <= 'z'.charCodeAt(0); code++) {
    const format = simFormats().get(stem + String.fromCharCode(code));
    if (format.exists) return format;
  }
  return null;
}

const itemOf = (dex: RulesDex, forme: Species) => dex.items.get(forme.requiredItem ?? forme.requiredItems?.[0] ?? '');

function itemJudge(dex: RulesDex, formatId: string): (origin: string, forme: Species) => boolean {
  const format = formatOf(toId(formatId).replace(/^smogtours/, ''));
  if (!format) return (_, forme) => forme.isNonstandard !== 'Future' && itemOf(dex, forme).isNonstandard !== 'Future';
  const validator = new TeamValidator(format);
  return (origin, forme) => {
    const item = itemOf(validator.dex, forme);
    const set = { name: origin, species: origin, item: item.name, ability: '', moves: [] } as unknown as PokemonSet;
    return !validator.checkItem(set, item, {}) && !validator.checkSpecies(set, validator.dex.species.get(origin), validator.dex.species.get(forme.name), {});
  };
}

function mergedRows<T extends UsageProbability>(parts: Part[], rowsOf: (entry: PokemonUsageStats) => T[]): T[] {
  const total = parts.reduce((sum, part) => sum + part.count, 0);
  const rows = new Map<string, T>();
  for (const { entry, count } of parts) for (const row of rowsOf(entry)) {
    const share = row.probability * (total > 0 ? count / total : 1 / parts.length);
    const seen = rows.get(row.value);
    rows.set(row.value, { ...(seen ?? row), probability: (seen?.probability ?? 0) + share });
  }
  return byShare([...rows.values()]);
}

const byShare = <T extends UsageProbability>(rows: T[]): T[] =>
  rows.sort((a, b) => b.probability - a.probability || a.value.localeCompare(b.value));

function mergedEntry(species: string, parts: Part[], abilities: UsageProbability[]): PokemonUsageStats {
  const teammates = mergedRows(parts, entry => entry.teammates ?? []);
  return {
    species,
    rawCount: parts.reduce((sum, part) => sum + part.count, 0),
    // A forme's entry lists the forme's own ability, never the one the Pokemon enters with.
    abilities,
    items: mergedRows(parts, entry => entry.items),
    moves: mergedRows(parts, entry => entry.moves),
    spreads: mergedRows(parts, entry => entry.spreads),
    ...(teammates.length > 0 ? { teammates } : {}),
    parts,
  };
}

interface FormeUsage {
  entry: PokemonUsageStats;
  item: string;
  origins: { name: string; part: number }[];
  barred: string[];
  onField: boolean;
}

function formesOf(file: SmogonUsageStats, formatId: string, dex: RulesDex): Map<string, FormeUsage> {
  let legal: ReturnType<typeof itemJudge> | undefined;
  const formes = new Map<string, FormeUsage>();
  for (const [id, entry] of Object.entries(file.pokemon)) {
    const forme = dex.species.get(entry.species);
    const item = forme.exists ? itemOf(dex, forme) : undefined;
    const origins = item?.exists ? battleOrigins(dex, forme) : [];
    if (!item || origins.length === 0) continue;
    legal ??= itemJudge(dex, formatId);
    const allowed = origins.filter(name => legal!(name, forme));
    const counts = allowed.map(name => ({ name, own: file.pokemon[toId(name)]?.rawCount ?? 0 }));
    const total = counts.reduce((sum, origin) => sum + origin.own, 0);
    const parts = counts.map(({ name, own }, index) => ({ name, part: total > 0 ? own / total : Number(index === 0) }));
    formes.set(id, {
      entry, item: item.id, origins: parts.filter(({ part }) => part > 0),
      barred: origins.filter(name => !allowed.includes(name)), onField: !!item.megaStone || item.isPrimalOrb || !!item.zMove,
    });
  }
  return formes;
}

function withOriginMates(entry: PokemonUsageStats, onField: Map<string, FormeUsage>): PokemonUsageStats {
  if (!entry.teammates?.some(mate => onField.has(mate.value))) return entry;
  const mates = new Map(entry.teammates.filter(mate => !onField.has(mate.value)).map(mate => [mate.value, mate]));
  for (const mate of entry.teammates) for (const { name, part } of onField.get(mate.value)?.origins ?? []) {
    mates.set(name, { ...mate, value: name, probability: (mates.get(name)?.probability ?? 0) + mate.probability * part });
  }
  return { ...entry, teammates: byShare([...mates.values()]) };
}

function teamsHoldOneStone(formes: Map<string, FormeUsage>, dex: RulesDex): boolean {
  const megas = [...formes.values()].filter(({ entry, item }) => !!entry.teammates && !!dex.items.get(item).megaStone);
  const names = new Set(megas.map(({ entry }) => entry.species));
  const others = (mates: UsageProbability[] = []) => mates.reduce((sum, mate) => sum + (names.has(mate.value) ? mate.probability : 0), 0);
  const teams = megas.reduce((sum, { entry }) => sum + entry.rawCount, 0);
  return teams > 0 && megas.reduce((sum, { entry }) => sum + entry.rawCount * others(entry.teammates), 0) / teams < 0.5;
}

type SpeciesParts = Map<string, { name: string; formes: Part[]; onField: boolean }>;

function partsOf(file: SmogonUsageStats, formes: Map<string, FormeUsage>, matesOf: (entry: PokemonUsageStats) => PokemonUsageStats): SpeciesParts {
  const parts: SpeciesParts = new Map();
  const add = (name: string, onField: boolean, part: Part) => {
    const id = toId(name), species = parts.get(id) ?? { name, formes: [], onField };
    species.formes.push(part);
    parts.set(id, species);
  };
  for (const { entry, item, origins, onField } of formes.values()) for (const { name, part } of origins) {
    add(name, onField, { item, count: entry.rawCount * part, entry: matesOf(entry) });
  }
  const listed = new Set([...Object.keys(file.pokemon), ...parts.keys()]);
  for (const { entry, barred, onField } of formes.values()) for (const name of barred) {
    if (onField && !listed.has(toId(name))) add(name, onField, { item: '', count: entry.rawCount, entry: { ...matesOf(entry), items: [] } });
  }
  return parts;
}

function foldedFile(file: SmogonUsageStats, formatId: string): SmogonUsageStats {
  const dex = dexOf(formatRules(formatId));
  const formes = formesOf(file, formatId, dex);
  if (formes.size === 0) return file;
  const onFieldByName = new Map([...formes.values()].filter(forme => forme.onField).map(forme => [forme.entry.species, forme]));
  const matesOf = (entry: PokemonUsageStats) => withOriginMates(entry, onFieldByName);
  const pokemon: SmogonUsageStats['pokemon'] = {};
  const shown: SmogonUsageStats['pokemon'] = {};
  for (const [id, entry] of Object.entries(file.pokemon)) {
    const forme = formes.get(id);
    if (!forme?.onField) pokemon[id] = matesOf(entry);
    else if (forme.origins.length > 0) shown[id] = matesOf(entry);
  }
  for (const [id, { name, formes: made, onField }] of partsOf(file, formes, matesOf)) {
    const own = pokemon[id];
    const merged = mergedEntry(name, own ? [{ item: '', count: own.rawCount, entry: own }, ...made] : made, own?.abilities ?? []);
    // A forme taken before the first turn stands under its own name in the log: only the preview's marker is open.
    if (onField) pokemon[id] = merged;
    else shown[`${id}-*`] = merged;
  }
  return { ...file, pokemon, formes: shown, ...(teamsHoldOneStone(formes, dex) ? { stoneLimit: 1 } : {}) };
}

const narrowed = new WeakMap<PokemonUsageStats, Map<string, PokemonUsageStats>>();

/** The entry read for a body whose item is known (its id) or not (''), less the formes whose item is ruled out. */
export function usageWithItem(entry: PokemonUsageStats, item: string, ruledOut: readonly string[] = []): PokemonUsageStats {
  if (!entry.parts) return entry;
  const wanted = entry.parts.some(part => part.item === item) ? item : '';
  const parts = entry.parts.filter(part => (item ? part.item === wanted : !part.item || !ruledOut.includes(part.item)));
  if (parts.length === 0 || parts.length === entry.parts.length) return entry;
  const byItems = narrowed.get(entry) ?? new Map<string, PokemonUsageStats>();
  narrowed.set(entry, byItems);
  const key = parts.map(part => part.item).join();
  if (!byItems.has(key)) byItems.set(key, mergedEntry(entry.species, parts, entry.abilities));
  return byItems.get(key)!;
}

// The next file's own entry joins with no share: a body that holds no stone reads it.
function withOwnPart(entry: PokemonUsageStats, next: PokemonUsageStats): PokemonUsageStats {
  const own = next.parts ? next.parts.find(part => !part.item)?.entry : next;
  if (!own || !entry.parts || entry.parts.some(part => !part.item)) return entry;
  return { ...entry, abilities: own.abilities, parts: [{ item: '', count: 0, entry: own }, ...entry.parts] };
}

function filled(first: SmogonUsageStats, next: SmogonUsageStats): SmogonUsageStats {
  const pokemon = { ...first.pokemon };
  for (const [id, entry] of Object.entries(next.pokemon)) pokemon[id] = pokemon[id] ? withOwnPart(pokemon[id], entry) : entry;
  return { ...first, pokemon, ...(first.formes || next.formes ? { formes: { ...next.formes, ...first.formes } } : {}) };
}

/** A game's usage from its files, the best first: a species counts together with the formes its item makes of it. */
export function usageForGame(files: readonly SmogonUsageStats[], formatId: string): SmogonUsageStats | null {
  const [first, ...rest] = files.map(file => foldedFile(file, formatId));
  return first ? rest.reduce(filled, first) : null;
}
