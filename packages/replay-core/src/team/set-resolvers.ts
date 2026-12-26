import type { PokemonSet } from '@pkmn/sim';
import type { RulesDex } from '../rules-dex.ts';
import type { SmogonUsageStats, SpeciesUsageSet, UsageProbability } from '../smogon/stats-types.ts';
import { getSpeciesSetAssumption, type SmogonSetAssumptions } from '../smogon/sets-lookup.ts';
import {
  editedNatureOf, getItemUsageStats, getSpeciesUsageSet, spreadOfNature, usageSpreadOfNature,
} from '../smogon/usage-lookup.ts';
import { applyCoherenceVetoes, itemFromChosenSet, publishedIvs, selectCuratedSet, type MoveCandidate } from '../set-coherence.ts';
import { itemSetValue } from '../team-info.ts';
import type { SpreadCandidate } from '../spread-inference.ts';
import type { KnowledgeSource, PokemonEvs, RevealedPokemonInfo } from '../types.ts';
import { toId } from '../ids.ts';
import { evBudget, evsOfSet, type EvBudget } from '../spreads/ev-budget.ts';
import { firstAllowedAbility } from './dex-legal.ts';
import { slotMoveKey } from './move-slots.ts';
import { lockItemFor, strugglingPool } from './struggle-fills.ts';
import { settleOpenMoves, unfilledOpenMoves } from './open-moves.ts';

type SmogonSet = ReturnType<typeof getSpeciesSetAssumption>;
type CuratedSet = ReturnType<typeof selectCuratedSet>;
type SolvedSpread = SpreadCandidate & { ivs?: Partial<PokemonEvs> };

const ALL_31: PokemonSet['ivs'] = { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 };

export const USAGE_MOVE_POOL = 10;

/** The usage moves past USAGE_MOVE_POOL: the last refill of a pool the vetoes left short. */
export function usageMoveTail(usageStats: SmogonUsageStats | null | undefined, info: RevealedPokemonInfo, item: string): UsageProbability[] {
  return getItemUsageStats(info.species, usageStats, item, info.ruledOut)?.moves.slice(USAGE_MOVE_POOL) ?? [];
}

/** User-edited or in-game-revealed spread fields: they outrank every guess and every sheet. */
export interface EditedFields {
  editedEvs: PokemonEvs | null;
  editedNature: PokemonSet['nature'] | null;
  /** The nature shown beside EVs the user set: the panel keeps it, so the build plays it, not the solver's. */
  shownNature: PokemonSet['nature'] | null;
  editedIvs: PokemonSet['ivs'] | null;
}

function shownNatureOf(info: RevealedPokemonInfo, editedEvs: PokemonEvs | null): PokemonSet['nature'] | null {
  return editedEvs && info.nature?.value ? (info.nature.value as PokemonSet['nature']) : null;
}

export function editedFields(info: RevealedPokemonInfo): EditedFields {
  const editedEvs = info.evs?.source === 'manual' || info.evs?.source === 'revealed'
    ? sanitizeEvs(info.evs.value)
    : null;
  const editedNature = editedNatureOf(info);
  const editedIvs = info.ivs?.source === 'manual' || info.ivs?.source === 'revealed'
    ? info.ivs.value
    : null;
  return { editedEvs, editedNature, shownNature: shownNatureOf(info, editedEvs), editedIvs };
}

// Enriched infos carry usage GUESSES in value: a 58% Leftovers guess must never beat a sheet's Choice Scarf.
function known(field: { value: string; source: KnowledgeSource }): string {
  return field.source === 'revealed' || field.source === 'manual' ? field.value : '';
}

export function findUserMatch(userTeam: PokemonSet[] | null, species: string): PokemonSet | undefined {
  return userTeam?.find(candidate => {
    const candidateId = toId(candidate.species);
    const infoId = toId(species);
    return candidateId === infoId ||
      toId(candidate.name || '') === infoId ||
      candidateId === toId(species.split('-')[0]) ||
      infoId === toId(candidate.species.split('-')[0]);
  });
}

function allowed(value: string | undefined, ruledOut?: string[]): string {
  return value && !(ruledOut ?? []).includes(toId(value)) ? value : '';
}

type FallbackSpread = { nature: string; evs: PokemonSet['evs'] } | null;

function fallbackSpreadFor(usageSet: SpeciesUsageSet | null, smogonSet: SmogonSet, nature?: string): FallbackSpread {
  return usageSpreadOfNature(usageSet, nature) || spreadOfNature(smogonSet?.spread, nature) || null;
}

// A set without EVs starts where the server starts it (Gens 1 and 2: 252 in every stat).
const unnamedEvs = (userMatch: PokemonSet, budget: EvBudget): PokemonSet['evs'] =>
  userMatch.evs || (budget.start > 0 ? evsOfSet(undefined, budget) : userMatch.evs);

// A sheet that shows no EVs leaves them unknown, not zero: a solved spread comes before the usage fallback.
function sheetSpread(
  userMatch: PokemonSet, edited: EditedFields, fallbackSpread: FallbackSpread, pinnedNature: string, inferred: SpreadCandidate | undefined, budget: EvBudget,
): { nature: PokemonSet['nature']; evs: PokemonSet['evs']; ivs: PokemonSet['ivs'] } {
  const solvedEvs = inferred && inferred.origin !== 'prior' && spreadOfNature(inferred, pinnedNature) ? inferred.evs : undefined;
  const matchEvs = hasNonZeroEvs(userMatch.evs) ? userMatch.evs : solvedEvs || fallbackSpread?.evs || unnamedEvs(userMatch, budget);
  return {
    nature: (edited.editedNature || userMatch.nature || fallbackSpread?.nature || 'Hardy') as PokemonSet['nature'],
    evs: edited.editedEvs || matchEvs,
    ivs: edited.editedIvs || userMatch.ivs,
  };
}

/** A sheet defines the moveset unless a manual edit beats it; Open Team Sheets omit EVs and nature: usage fills in. */
export function buildSheetSet(
  info: RevealedPokemonInfo,
  userMatch: PokemonSet,
  edited: EditedFields,
  usageSet: SpeciesUsageSet | null,
  smogonSet: SmogonSet,
  inferred?: SpreadCandidate,
  budget: EvBudget = evBudget(''),
): PokemonSet {
  const hasManualMoves = info.moves.some(move => move.source === 'manual');
  const infoMoveNames = info.moves.map(move => move.name);
  const moves = hasManualMoves
    ? mergeMoveLists(userMatch.moves, infoMoveNames)
    : mergeMoveLists(infoMoveNames, userMatch.moves);
  const pinned = edited.editedNature || userMatch.nature;
  const spread = sheetSpread(userMatch, edited, fallbackSpreadFor(usageSet, smogonSet, pinned), pinned, inferred, budget);
  return {
    ...userMatch,
    moves: moves.length > 0 ? moves : userMatch.moves,
    ability: known(info.ability) || userMatch.ability,
    item: cleanItem(known(info.item), userMatch.item),
    teraType: known(info.teraType) || userMatch.teraType,
    nature: spread.nature,
    evs: spread.evs,
    ivs: spread.ivs,
    level: info.level || userMatch.level || 100,
    gender: (info.gender || userMatch.gender || '') as '' | 'M' | 'F',
  };
}

export function selectCuratedFor(
  dex: RulesDex, info: RevealedPokemonInfo, smogonSet: SmogonSet, usageSet: SpeciesUsageSet | null, usageStats: SmogonUsageStats | null | undefined,
): CuratedSet | null {
  const seen = info.moves.filter(move => move.source === 'revealed' || move.source === 'manual');
  return smogonSet ? selectCuratedSet([smogonSet, ...(smogonSet.alternatives ?? [])], {
    dex,
    revealedMoves: seen.map(move => toId(move.name)),
    openMoves: unfilledOpenMoves(dex, info.openMoves, seen.map(move => move.name)),
    // A consumed or knocked-off item is still the set's item.
    revealedItem: toId(itemSetValue(known(info.item))),
    revealedAbility: toId(known(info.ability)),
    ruledOutItems: info.ruledOut?.items ?? [],
    ruledOutAbilities: info.ruledOut?.abilities ?? [],
    usageProbability: moveId =>
      usageSet?.moves.find(move => toId(move.value) === moveId)?.probability ?? 0,
    guessedItem: info.item.source === 'guessed' ? itemSetValue(info.item.value) : '',
    usageItem: item => getSpeciesUsageSet(usageStats, info.species, info.ruledOut, USAGE_MOVE_POOL, item)?.item?.value ?? '',
  }) : null;
}

export function resolveItem(
  info: RevealedPokemonInfo, curated: CuratedSet | null, usageSet: SpeciesUsageSet | null, smogonSet: SmogonSet, inferredItem = '',
  tellItem = '',
): string {
  const evidence = itemSetValue(known(info.item)) || itemSetValue(inferredItem) || allowed(tellItem, info.ruledOut?.items);
  return evidence || guessedItem(info, curated, usageSet, smogonSet);
}

function guessedItem(info: RevealedPokemonInfo, curated: CuratedSet | null, usageSet: SpeciesUsageSet | null, smogonSet: SmogonSet): string {
  const curatedItem = curated ? allowed(curated.item?.value, info.ruledOut?.items) : '';
  return curatedItem || cleanItem(info.item.value, usageSet?.item?.value || allowed(smogonSet?.item?.value, info.ruledOut?.items));
}

/** The item the build picks if the excluded items were ruled out: a dropped Scarf's or boost item's stand-in. */
export function resolveItemWithout(
  dex: RulesDex, info: RevealedPokemonInfo, usageStats: SmogonUsageStats | null | undefined, setAssumptions: SmogonSetAssumptions | null | undefined,
  excludedItemIds: string | readonly string[],
): string {
  const ruledOut = { abilities: info.ruledOut?.abilities ?? [], items: [...(info.ruledOut?.items ?? []), ...[excludedItemIds].flat()] };
  const stripped: RevealedPokemonInfo = {
    ...info, ruledOut,
    item: known(info.item) ? info.item : { value: '', source: 'unknown' },
  };
  const usageSet = getSpeciesUsageSet(usageStats, info.species, ruledOut, USAGE_MOVE_POOL);
  const smogonSet = getSpeciesSetAssumption(setAssumptions, info.species);
  return resolveItem(stripped, selectCuratedFor(dex, stripped, smogonSet, usageSet, usageStats), usageSet, smogonSet) || lockItemFor(dex, stripped);
}

/** The moves in offer order: known (immune to vetoes), curated set, guesses, usage, tail; vetoes drop fills. */
export function assembleMoves(
  dex: RulesDex, info: RevealedPokemonInfo, curated: CuratedSet | null, usageSet: SpeciesUsageSet | null, smogonSet: SmogonSet, item: string,
  usageTail: UsageProbability[] = [],
): string[] {
  const pool: MoveCandidate[] = [];
  const pooled = new Set<string>();
  const offer = (name: string, candidate: Omit<MoveCandidate, 'name'>) => {
    if (pooled.has(slotMoveKey(dex, name))) return;
    pooled.add(slotMoveKey(dex, name));
    pool.push({ name, ...candidate });
  };
  const known = info.moves.filter(move => move.source === 'revealed' || move.source === 'manual');
  for (const move of known) offer(move.name, { guessed: false });
  const tailKeys = new Set(usageTail.map(fill => slotMoveKey(dex, fill.value)));
  for (const fill of curated?.moves ?? []) offer(fill.value, { guessed: true, fromSet: true });
  for (const move of info.moves) offer(move.name, { guessed: true, tail: tailKeys.has(slotMoveKey(dex, move.name)) || undefined });
  const fills = [...(usageSet?.moves ?? []), ...(curated ? [] : (smogonSet?.moves ?? []))];
  for (const fill of fills) offer(fill.value, { guessed: true });
  for (const fill of usageTail) offer(fill.value, { guessed: true, tail: true });
  const assemble = (candidates: MoveCandidate[]) =>
    applyCoherenceVetoes(candidates, { dex, itemId: toId(item), itemFromSet: itemFromChosenSet(dex, curated, item) }).slice(0, 4);
  return settleOpenMoves(dex, strugglingPool(dex, info, item, pool), info.openMoves, assemble).map(candidate => candidate.name);
}

export function resolveAbility(
  dex: RulesDex, info: RevealedPokemonInfo, curated: CuratedSet | null, usageSet: SpeciesUsageSet | null, smogonSet: SmogonSet,
  banned?: ReadonlySet<string>,
): string {
  const curatedAbility = curated ? allowed(curated.ability?.value, info.ruledOut?.abilities) : '';
  return known(info.ability) || curatedAbility || info.ability.value ||
    usageSet?.ability?.value || allowed(smogonSet?.ability?.value, info.ruledOut?.abilities) ||
    firstAllowedAbility(dex, info.species, id => !!info.ruledOut?.abilities?.includes(id) || !!banned?.has(id));
}

type UsageSpreadLike = { nature: string; evs: PokemonSet['evs'] } | undefined;

function spreadNature(
  edited: EditedFields, inferred: SpreadCandidate | undefined, curated: CuratedSet | null,
  spread: UsageSpreadLike, setSpread: UsageSpreadLike,
): PokemonSet['nature'] {
  return (edited.editedNature || edited.shownNature || inferred?.nature || curated?.spread?.nature || spread?.nature || setSpread?.nature || 'Hardy') as PokemonSet['nature'];
}

function spreadEvs(
  dex: RulesDex, species: string, edited: EditedFields, inferred: SpreadCandidate | undefined, curated: CuratedSet | null,
  spread: UsageSpreadLike, setSpread: UsageSpreadLike, revealedMoves: string[], budget: EvBudget,
): PokemonSet['evs'] {
  const pinned = edited.editedNature;
  return edited.editedEvs || spreadOfNature(inferred, pinned)?.evs || spreadOfNature(curated?.spread, pinned)?.evs ||
    spread?.evs || spreadOfNature(setSpread, pinned)?.evs || defaultEvsFor(dex, species, revealedMoves, budget);
}

// Per stat: edited IVs win whole, then an IV the speed solver decided, then the chosen Smogon set's, then 31.
function spreadIvs(
  edited: EditedFields, inferred: SolvedSpread | undefined, curated: CuratedSet | null,
  usageSet: SpeciesUsageSet | null, smogonSet: SmogonSet,
): PokemonSet['ivs'] {
  if (edited.editedIvs) return edited.editedIvs;
  const published = publishedIvs(curated, !!usageSet?.spread, smogonSet);
  return { ...ALL_31, ...published, ...inferred?.ivs };
}

export function resolveSpread(
  dex: RulesDex, species: string, edited: EditedFields, inferred: SolvedSpread | undefined, curated: CuratedSet | null,
  usageSet: SpeciesUsageSet | null, smogonSet: SmogonSet, revealedMoves: string[] = [], budget: EvBudget = evBudget(''),
): { nature: PokemonSet['nature']; evs: PokemonSet['evs']; ivs: PokemonSet['ivs'] } {
  const spread = usageSpreadOfNature(usageSet, edited.editedNature);
  const setSpread = smogonSet?.spread;
  return {
    nature: spreadNature(edited, inferred, curated, spread, setSpread),
    evs: spreadEvs(dex, species, edited, inferred, curated, spread, setSpread, revealedMoves, budget),
    ivs: spreadIvs(edited, inferred, curated, usageSet, smogonSet),
  };
}

function hasNonZeroEvs(evs: PokemonSet['evs'] | undefined): boolean {
  return !!evs && Object.values(evs).some(value => (value ?? 0) > 0);
}

function revealedOffense(dex: RulesDex, revealedMoves: string[]): 'atk' | 'spa' | null {
  const categories = new Set(
    revealedMoves.map(name => dex.moves.get(name))
      .filter(move => move.exists && move.category !== 'Status')
      .map(move => move.category),
  );
  if (categories.size !== 1) return null;
  return categories.has('Special') ? 'spa' : 'atk';
}

// Species-shaped last resort: max the HIGHER base offense, plus Speed on fast species else HP; revealed attacks lead.
// Where the server gives a set without EVs a start (Gens 1 and 2: 252 in every stat), that start is the default.
function defaultEvsFor(dex: RulesDex, species: string, revealedMoves: string[], budget: EvBudget): PokemonSet['evs'] {
  if (budget.start > 0) return evsOfSet(undefined, budget);
  const data = dex.species.get(species);
  const stats = data.exists ? data.baseStats : null;
  const offense: 'atk' | 'spa' = revealedOffense(dex, revealedMoves) ?? (stats && stats.spa > stats.atk ? 'spa' : 'atk');
  const secondary: 'spe' | 'hp' = stats && stats.spe >= 80 ? 'spe' : 'hp';
  const evs = { hp: 0, atk: 0, def: 0, spa: 0, spd: 4, spe: 0 };
  evs[offense] = 252;
  evs[secondary] = 252;
  return evs;
}

function sanitizeEv(value: number | undefined): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(252, Math.max(0, Math.round(value ?? 0)));
}

function sanitizeEvs(evs: PokemonEvs): PokemonEvs {
  return {
    hp: sanitizeEv(evs.hp),
    atk: sanitizeEv(evs.atk),
    def: sanitizeEv(evs.def),
    spa: sanitizeEv(evs.spa),
    spd: sanitizeEv(evs.spd),
    spe: sanitizeEv(evs.spe),
  };
}

function cleanItem(replayItem: string, fallback: string): string {
  return itemSetValue(replayItem) || fallback;
}

function mergeMoveLists(fill: string[], primary: string[]): string[] {
  const result = [...primary];
  for (const move of fill) {
    if (!result.some(existing => toId(existing) === toId(move))) {
      if (result.length < 4) {
        result.push(move);
      }
    }
  }
  return result.slice(0, 4);
}
