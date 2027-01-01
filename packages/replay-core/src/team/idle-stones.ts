import { toId } from '../ids.ts';
import type { SmogonSetAssumptions } from '../smogon/sets-lookup.ts';
import type { SmogonUsageStats } from '../smogon/stats-types.ts';
import { getSpeciesUsageStats } from '../smogon/usage-lookup.ts';
import { enrichPokemonInfo, itemSetValue, unknownField } from '../team-info.ts';
import type { OpponentTeamInfo, RevealedPokemonInfo } from '../types.ts';
import { claimOf, knownItem, settleItems, withoutItems, withoutLost, type WeighedInfo } from './item-clause.ts';

// How often a sheet's holder clicked a move without the change its stone offered: EVALUATION-DETAILS.md.
const WAITS = 0.234;

type Usage = SmogonUsageStats | null | undefined;

function weighed(info: WeighedInfo, usageStats: Usage): WeighedInfo {
  const idle = info.idleStones;
  if (!idle || info.gaveUp || knownItem(info)) return info;
  const parts = getSpeciesUsageStats(info.species, usageStats)?.parts?.filter(({ item }) => !info.ruledOut?.items.includes(item)) ?? [];
  const stones = parts.filter(({ item }) => idle[item]);
  const held = stones.reduce((sum, { item, count }) => sum + count * WAITS ** idle[item], 0);
  const others = parts.reduce((sum, { item, count }) => sum + (idle[item] ? 0 : count), 0);
  const gaveUp = stones.map(({ item }) => item);
  return gaveUp.length > 0 && held < others ? { ...withoutItems(info, gaveUp), gaveUp } : info;
}

/** A team's guesses within its item limits; a stone its guess would name goes when idle turns make it unlikely. */
export function settleGuesses(
  teamInfo: OpponentTeamInfo, usageStats?: Usage, setAssumptions?: SmogonSetAssumptions | null, hpTypeResolver?: (species: string) => string | null,
) {
  const { pokemon } = teamInfo;
  const settle = (raw: WeighedInfo[]) => ({
    raw,
    settled: settleItems({ item: teamInfo.itemLimit, stone: usageStats?.stoneLimit }, raw.length,
      (index, lost) => enrichPokemonInfo(withoutLost(raw[index], lost, usageStats), usageStats, setAssumptions, hpTypeResolver),
      (shown, index, lost) => claimOf(withoutLost(raw[index], lost, usageStats), itemSetValue(shown.item.value), usageStats, { proven: raw[index].item.source === 'guessed' ? [raw[index].item.value] : [] })),
  });
  const without = pokemon.map(info => weighed(info, usageStats));
  const gone = new Set<number>();
  const bodies = (stay: (info: RevealedPokemonInfo) => RevealedPokemonInfo) => pokemon.map((info, index) => (gone.has(index) ? without[index] : without[index] === info ? info : stay(info)));
  while (without.some((info, index) => info !== pokemon[index] && !gone.has(index))) {
    // An enriched team names the guess that followed the stone: what the body would hold is asked without it.
    const { settled } = settle(bodies(info => ({ ...info, item: unknownField() })));
    const next = settled.findIndex(({ played }, index) => !gone.has(index) && without[index].gaveUp?.includes(toId(itemSetValue(played.item.value))));
    if (next < 0) break;
    gone.add(next);
  }
  return settle(bodies(info => info));
}

/** The team a build starts from: each body less the stones its idle turns took from its guess. */
export const withoutIdleStones = (team: OpponentTeamInfo, usageStats?: Usage, setAssumptions?: SmogonSetAssumptions | null): OpponentTeamInfo =>
  (team.pokemon.some(mon => mon.idleStones) ? { ...team, pokemon: settleGuesses(team, usageStats, setAssumptions).raw } : team);
