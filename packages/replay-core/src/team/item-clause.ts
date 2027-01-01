import { toId } from '../ids.ts';
import type { SmogonUsageStats } from '../smogon/stats-types.ts';
import { getItemUsageStats, getSpeciesUsageStats } from '../smogon/usage-lookup.ts';
import { dexOf, formatRules } from '../rules-dex.ts';
import { itemSetValue, unknownField } from '../team-info.ts';
import type { RevealedPokemonInfo } from '../types.ts';
import { withItemsBarred } from './klutz-items.ts';

/** Who keeps an item: known (0), proven (1), guessed (2), guessed for a stone (3), then usage share, team order. */
export interface ItemClaim { item: string; rank: 0 | 1 | 2 | 3; share: number; stone: boolean }
/** How many bodies of a team may hold one item (the Item Clause) and any Mega Stone (`stoneLimit`). */
export interface ItemLimits { item?: number; stone?: number }
type Loss = 'item-clause' | 'stone-limit';
type WeighedInfo = RevealedPokemonInfo & { gaveUp?: string[] };

// How often a sheet's holder clicked a move without the change its stone offered: EVALUATION-DETAILS.md.
const WAITS = 0.234;

/** The item the log, the user or a sheet names, consumed or not; '' while it is open or a guess. */
export function knownItem({ item }: Pick<RevealedPokemonInfo, 'item'>, sheet?: { item: string }): string {
  const shown = item.source === 'revealed' || item.source === 'manual' ? itemSetValue(item.value) : '';
  return shown || sheet?.item || '';
}

/** The item whose usage a body reads: a known one, else its guess; '' for a guessed stone, which either entry fits. */
export function usageItem(info: RevealedPokemonInfo, usageStats: SmogonUsageStats | null | undefined, guess: string, sheet?: { item: string }): string {
  const stone = getSpeciesUsageStats(info.species, usageStats)?.parts?.some(part => part.item && part.item === toId(guess));
  return knownItem(info, sheet) || (stone ? '' : guess);
}

function weighed(info: WeighedInfo, usageStats: SmogonUsageStats | null | undefined): WeighedInfo {
  const idle = info.idleStones;
  if (!idle || info.gaveUp || knownItem(info)) return info;
  const parts = getSpeciesUsageStats(info.species, usageStats)?.parts?.filter(({ item }) => !info.ruledOut?.items.includes(item)) ?? [];
  const stones = parts.filter(({ item }) => idle[item]);
  const held = stones.reduce((sum, { item, count }) => sum + count * WAITS ** idle[item], 0);
  const others = parts.reduce((sum, { item, count }) => sum + (idle[item] ? 0 : count), 0);
  const gaveUp = stones.map(({ item }) => item);
  return gaveUp.length > 0 && held < others ? { ...withoutItems(info, gaveUp), gaveUp } : info;
}

/** The bodies, each without the stones that a holder who waited this often holds less likely than not. */
export const withoutIdleStones = (pokemon: readonly RevealedPokemonInfo[], usageStats: SmogonUsageStats | null | undefined): WeighedInfo[] =>
  pokemon.map(info => weighed(info, usageStats));

// The share among the items still open to the body; a species without usage has its published set alone and goes first.
function itemShare(usageStats: SmogonUsageStats | null | undefined, info: RevealedPokemonInfo, item: string): number {
  const items = getSpeciesUsageStats(info.species, usageStats)?.items;
  if (!items?.length) return 1;
  const open = items.filter(entry => !info.ruledOut?.items.includes(toId(entry.value)));
  const share = open.find(entry => toId(entry.value) === toId(item))?.probability ?? 0;
  return share && share / open.reduce((sum, entry) => sum + entry.probability, 0);
}

export function claimOf(
  info: WeighedInfo, item: string, usageStats: SmogonUsageStats | null | undefined, { known = false, proven }: { known?: boolean; proven: readonly string[] },
): ItemClaim {
  const rank = known || knownItem(info) ? 0 : proven.some(name => toId(name) === toId(item)) ? 1 : info.gaveUp ? 3 : 2;
  const stone = !!item && !!usageStats?.stoneLimit && !!dexOf(formatRules(usageStats.format)).items.get(item).megaStone;
  return { item, rank, share: itemShare(usageStats, info, item), stone };
}

export function withoutItems(info: RevealedPokemonInfo, lost: readonly string[]): RevealedPokemonInfo {
  if (lost.length === 0) return info;
  return { ...info, ruledOut: withItemsBarred(info, lost), item: lost.includes(toId(itemSetValue(info.item.value))) ? unknownField() : info.item };
}

/** Without the items teammates keep; a stone given up comes back once the usage lists no other open item. */
export function withoutLost(info: WeighedInfo, lost: readonly string[], usageStats: SmogonUsageStats | null | undefined): WeighedInfo {
  const without = withoutItems(info, lost);
  if (!info.gaveUp) return without;
  const items = getItemUsageStats(info.species, usageStats, '', without.ruledOut)?.items ?? [];
  if (items.some(({ value }) => !without.ruledOut?.items.includes(toId(value)))) return without;
  const back = info.gaveUp.filter(id => !lost.includes(id));
  return { ...without, ruledOut: { ...without.ruledOut!, items: without.ruledOut!.items.filter(id => !back.includes(id)) } };
}

function lossOf(claim: ItemClaim & { index: number }, claims: (ItemClaim & { index: number })[], limits: ItemLimits): Loss | null {
  if (!claim.item || claim.rank === 0) return null;
  const ahead = claims.filter(other => other.index !== claim.index
    && (other.rank - claim.rank || claim.share - other.share || other.index - claim.index) < 0);
  if (limits.item !== undefined && ahead.filter(other => toId(other.item) === toId(claim.item)).length >= limits.item) return 'item-clause';
  return limits.stone !== undefined && claim.stone && ahead.filter(other => other.stone).length >= limits.stone ? 'stone-limit' : null;
}

/** Plays each body until every item stands within the limits; `lost` names the ids a body left to teammates. */
export function settleItems<T>(
  limits: ItemLimits, count: number, play: (index: number, lost: readonly string[]) => T, claimOf: (played: T, index: number, lost: readonly string[]) => ItemClaim,
): { played: T; lost: readonly string[]; loss?: Loss }[] {
  const bodies = Array.from({ length: count }, (_, index) => ({ played: play(index, []), lost: [] as string[], loss: undefined as Loss | undefined }));
  if (limits.item === undefined && limits.stone === undefined) return bodies;
  for (;;) {
    const claims = bodies.map((body, index) => ({ index, ...claimOf(body.played, index, body.lost) }));
    const beaten = claims.find(claim => !bodies[claim.index].lost.includes(toId(claim.item)) && lossOf(claim, claims, limits));
    if (!beaten) return bodies;
    const body = bodies[beaten.index];
    body.loss = lossOf(beaten, claims, limits) ?? undefined;
    body.lost.push(toId(beaten.item));
    body.played = play(beaten.index, body.lost);
  }
}
