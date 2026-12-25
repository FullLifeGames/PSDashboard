import type { PokemonSet } from '@pkmn/sim';
import type { SmogonUsageStats } from '../smogon/stats-types.ts';
import { getSpeciesSetAssumption, type SmogonSetAssumptions } from '../smogon/sets-lookup.ts';
import { editedNatureOf, getItemUsageStats, getSpeciesUsageStats } from '../smogon/usage-lookup.ts';
import type { SpeedKnowledgeMap } from '../spreads/scarf.ts';
import type { SpreadCandidate } from '../spreads/ladder.ts';
import { dexOf, formatRules, simFormats, type RulesDex } from '../rules-dex.ts';
import { boostItemIds } from '../spreads/boost-items.ts';
import { findUserMatch, resolveItemWithout } from './set-resolvers.ts';
import type { KnowledgeSource, OpponentTeamInfo } from '../types.ts';
import { toId } from '../ids.ts';
import { itemSetValue } from '../team-info.ts';
import { usageItem } from './item-clause.ts';

type SideInfos = { p1: OpponentTeamInfo; p2: OpponentTeamInfo };
type SideTeams = { p1: PokemonSet[] | null; p2: PokemonSet[] | null };

const KNOWN_SOURCES = new Set<KnowledgeSource>(['revealed', 'manual', 'sheet']);

const hasEvs = (set: PokemonSet) => Object.values(set.evs ?? {}).some(value => (value ?? 0) > 0);

// The log's `|rule|` line says it first ("Limit 1 of each item", "Limit one of each item"), else the sim's rule table.
/** The format's Item Clause: how many Pokemon of a team may hold the same item, undefined when there is none. */
export function itemClauseLimit(log: string): number | undefined {
  const line = log.match(/^\|rule\|Item Clause: Limit (\w+) of each item/m)?.[1];
  if (line) return line === 'one' ? 1 : Number(line) || 1;
  const format = simFormats().get(log.match(/^\|tier\|(.*)$/m)?.[1] ?? '');
  if (!format.exists || format.id.endsWith('customgame')) return undefined;
  try {
    const rules = simFormats().getRuleTable(format);
    return rules.has('itemclause') ? Number(rules.valueRules.get('itemclause')) || 1 : undefined;
  } catch {
    return undefined;
  }
}

function listedItems(species: string, usageStats: SmogonUsageStats | null | undefined, setAssumptions: SmogonSetAssumptions | null | undefined): string[] {
  const published = getSpeciesSetAssumption(setAssumptions, species);
  return [...new Set([
    ...(getSpeciesUsageStats(species, usageStats)?.items ?? []).map(entry => entry.value),
    ...(published ? [published, ...(published.alternatives ?? [])] : []).flatMap(set => set.item?.options ?? set.item?.value ?? []),
  ])];
}

// Open Team Sheets omit EVs, so a sheet fixes the spread only when it carries them.
/** What the solver may assume per mon: a sheet or pasted set fixes the item, evidence and edits what they revealed. */
export function speedKnowledgeFor(
  infos: SideInfos, knownTeams: SideTeams, usageStats: SmogonUsageStats | null | undefined, itemLimit?: number,
  setAssumptions?: SmogonSetAssumptions | null, itemsFree?: boolean,
): SpeedKnowledgeMap {
  const knowledge: SpeedKnowledgeMap = new Map();
  for (const side of ['p1', 'p2'] as const) {
    for (const mon of infos[side].pokemon) {
      const sheet = findUserMatch(knownTeams[side], mon.species);
      const nature = editedNatureOf(mon) || undefined;
      knowledge.set(`${side}:${toId(mon.species)}`, {
        itemKnown: !!sheet || KNOWN_SOURCES.has(mon.item.source),
        scarfRuledOut: (mon.ruledOut?.items ?? []).includes('choicescarf'),
        spreadKnown: (!!sheet && hasEvs(sheet)) || KNOWN_SOURCES.has(mon.evs.source),
        spreads: (getItemUsageStats(mon.species, usageStats, usageItem(mon, usageStats, itemSetValue(mon.item.value), sheet), mon.ruledOut)?.spreads ?? [])
          .filter(spread => !nature || toId(spread.nature) === toId(nature))
          .map(spread => ({ nature: spread.nature, evs: spread.evs, probability: spread.probability })),
        ...(nature ? { nature } : {}),
        itemOffers: listedItems(mon.species, usageStats, setAssumptions)
          .filter(name => !!name && !(mon.ruledOut?.items ?? []).includes(toId(name))),
        ...(itemLimit === undefined ? {} : { itemLimit }),
        itemsFree,
      });
    }
  }
  return knowledge;
}

function resolveInferredItems(
  dex: RulesDex, inferred: Map<string, SpreadCandidate>, infos: SideInfos,
  usageStats: SmogonUsageStats | null | undefined, setAssumptions: SmogonSetAssumptions | null | undefined,
): Map<string, SpreadCandidate> {
  const resolved = new Map(inferred);
  for (const [key, candidate] of inferred) {
    if (candidate.item !== '') continue;
    const [side, speciesId] = key.split(':') as ['p1' | 'p2', string];
    const info = infos[side].pokemon.find(mon => toId(mon.species) === speciesId);
    if (!info) continue;
    resolved.set(key, { ...candidate, item: resolveItemWithout(dex, info, usageStats, setAssumptions, 'choicescarf') });
  }
  return resolved;
}

export function resolveSolvedItems(
  solved: Map<string, SpreadCandidate>, infos: SideInfos, formatHint: string,
  usageStats: SmogonUsageStats | null | undefined, setAssumptions: SmogonSetAssumptions | null | undefined,
): Map<string, SpreadCandidate> {
  const drops = new Map<string, SpreadCandidate>();
  for (const [key, candidate] of solved) {
    const [side, speciesId] = key.split(':') as ['p1' | 'p2', string];
    const info = infos[side].pokemon.find(mon => toId(mon.species) === speciesId);
    // A species with no item left in the build's lists keeps '': the Scarf resolver must not hand the boost item back.
    if (candidate.itemReason === 'no-boost' && info) {
      drops.set(key, { ...candidate, item: resolveItemWithout(dexOf(formatRules(formatHint)), info, usageStats, setAssumptions, droppedItems(dexOf(formatRules(formatHint)), candidate)) });
    }
  }
  const rest = resolveInferredItems(dexOf(formatRules(formatHint)), new Map([...solved].filter(([key]) => !drops.has(key))), infos, usageStats, setAssumptions);
  return new Map([...solved].map(([key, candidate]) => [key, drops.get(key) ?? rest.get(key) ?? candidate]));
}

// A mon the full solve forfeits: without the pre-solve's entry the build would reach past it to the usage guess.
export function carryPreSolve(solved: Map<string, SpreadCandidate>, preSolved: Map<string, SpreadCandidate> | undefined) {
  for (const [key, candidate] of preSolved ?? []) {
    const entry = solved.get(key);
    if (!entry) solved.set(key, candidate);
    else {
      const decided = candidate.item !== undefined && entry.item === undefined;
      const restored = candidate.ivs !== undefined && entry.ivs === undefined;
      if (decided || restored) {
        solved.set(key, {
          ...entry, ...(decided ? { item: candidate.item, itemReason: candidate.itemReason } : {}), ...(restored ? { ivs: candidate.ivs } : {}),
        });
      }
    }
  }
}

const PROOFS = new Set<SpreadCandidate['itemReason']>(['moved-first', 'moved-second-room', 'boost']);

const DROPS = new Set<SpreadCandidate['itemReason']>(['moved-second', 'moved-first-room', 'no-boost']);

export const droppedItems = (dex: RulesDex, solved: SpreadCandidate | undefined): string[] =>
  (solved?.itemReason === 'no-boost' ? ['choicescarf', ...boostItemIds(dex)] : solved?.item === '' || DROPS.has(solved?.itemReason) ? ['choicescarf'] : []);

export const provenItem = (solved: SpreadCandidate | undefined): string => (solved?.item && PROOFS.has(solved.itemReason) ? solved.item : '');

export function solvedWithout(solved: SpreadCandidate | undefined, lost: readonly string[]): SpreadCandidate | undefined {
  if (!solved?.item || !lost.includes(toId(solved.item))) return solved;
  return DROPS.has(solved.itemReason) ? { ...solved, item: '' } : { ...solved, item: undefined, itemReason: undefined };
}
