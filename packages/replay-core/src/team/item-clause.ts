import { toId } from '../ids.ts';
import type { SmogonUsageStats } from '../smogon/stats-types.ts';
import { getSpeciesUsageStats } from '../smogon/usage-lookup.ts';
import { itemSetValue, unknownField } from '../team-info.ts';
import type { RevealedPokemonInfo } from '../types.ts';

/** Who keeps an item: known (0) before proven (1) before guessed (2), then the larger usage share, then team order. */
export interface ItemClaim { item: string; rank: 0 | 1 | 2; share: number }

// The share among the items still open to the body; a species without usage has its published set alone and goes first.
function itemShare(usageStats: SmogonUsageStats | null | undefined, info: RevealedPokemonInfo, item: string): number {
  const items = getSpeciesUsageStats(info.species, usageStats)?.items;
  if (!items?.length) return 1;
  const open = items.filter(entry => !info.ruledOut?.items.includes(toId(entry.value)));
  const share = open.find(entry => toId(entry.value) === toId(item))?.probability ?? 0;
  return share && share / open.reduce((sum, entry) => sum + entry.probability, 0);
}

export function claimOf(
  info: RevealedPokemonInfo, item: string, usageStats: SmogonUsageStats | null | undefined, { known = false, proven }: { known?: boolean; proven: readonly string[] },
): ItemClaim {
  const shown = !!itemSetValue(info.item.value) && (info.item.source === 'revealed' || info.item.source === 'manual');
  const rank = known || shown ? 0 : proven.some(name => toId(name) === toId(item)) ? 1 : 2;
  return { item, rank, share: itemShare(usageStats, info, item) };
}

export function withoutItems(info: RevealedPokemonInfo, lost: readonly string[]): RevealedPokemonInfo {
  if (lost.length === 0) return info;
  const ruledOut = { abilities: info.ruledOut?.abilities ?? [], items: [...(info.ruledOut?.items ?? []), ...lost] };
  return { ...info, ruledOut, item: lost.includes(toId(itemSetValue(info.item.value))) ? unknownField() : info.item };
}

/** Plays each body until no item stands on more bodies than `limit`; `lost` names the ids a body left to teammates. */
export function settleItems<T>(
  limit: number | undefined, count: number, play: (index: number, lost: readonly string[]) => T, claimOf: (played: T, index: number, lost: readonly string[]) => ItemClaim,
): { played: T; lost: readonly string[] }[] {
  const bodies = Array.from({ length: count }, (_, index) => ({ played: play(index, []), lost: [] as string[] }));
  if (limit === undefined) return bodies;
  for (;;) {
    const claims = bodies.map((body, index) => ({ body, index, ...claimOf(body.played, index, body.lost) }));
    const beaten = claims.find(claim => {
      const id = toId(claim.item);
      if (!id || claim.rank === 0 || claim.body.lost.includes(id)) return false;
      const ahead = claims.filter(other => other.index !== claim.index && toId(other.item) === id
        && (other.rank - claim.rank || claim.share - other.share || other.index - claim.index) < 0);
      return ahead.length >= limit;
    });
    if (!beaten) return bodies;
    beaten.body.lost.push(toId(beaten.item));
    beaten.body.played = play(beaten.index, beaten.body.lost);
  }
}
