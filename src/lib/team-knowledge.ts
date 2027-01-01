import { alternativeItems } from './smogon-stats';
import type { SensitivityTarget } from '@fulllifegames/eval-engine';
import {
  getItemUsageStats, getSpeciesSetAssumption, getSpeciesUsageStats, isInferredItemDetail, isRuledOutItemDetail, KNOCKOUT_BOOST_ITEM_DETAIL, toId,
  type OpponentTeamInfo,
} from '@fulllifegames/replay-core';
import { digest } from './eval-cache-store';
import type { SmogonSetAssumptions } from './smogon-sets';

/** An item the move order or a knockout decided is not probed (its alternatives contradict the log). */
export function buildSensitivityTargets(
  info: OpponentTeamInfo | null,
  stats: Parameters<typeof alternativeItems>[0],
): SensitivityTarget[] {
  if (!info) return [];
  return info.pokemon
    .filter(mon => mon.item.source === 'guessed' && mon.item.value &&
      !isInferredItemDetail(mon.item.sourceDetail) && mon.item.sourceDetail !== KNOCKOUT_BOOST_ITEM_DETAIL)
    .map(mon => ({
      species: mon.species,
      items: alternativeItems(stats, mon.species, mon.item.value, isRuledOutItemDetail(mon.item.sourceDetail)
        ? { items: [...(mon.ruledOut?.items ?? []), 'choicescarf'] }
        : mon.ruledOut),
    }))
    .filter(target => target.items.length > 0);
}

const KNOWN_BY_USAGE_SHARE = 0.95;

export interface GuessedMoves {
  species: string;
  moves: string[];
}

export function guessedMovesOf(
  info: OpponentTeamInfo | null,
  stats: Parameters<typeof alternativeItems>[0],
): GuessedMoves[] {
  return (info?.pokemon ?? []).flatMap(mon => {
    const usage = getItemUsageStats(mon.species, stats, mon.item.value, mon.ruledOut)?.moves ?? [];
    const common = new Set(usage.filter(entry => entry.probability >= KNOWN_BY_USAGE_SHARE).map(entry => toId(entry.value)));
    const moves = mon.moves.filter(move => move.source === 'guessed').map(move => toId(move.name)).filter(id => !common.has(id));
    return moves.length > 0 ? [{ species: mon.species, moves }] : [];
  });
}

const sortedKeys = (_key: string, value: unknown): unknown => (value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
  : value);

/** Digest of the Smogon entries the team build reads for these teams; empty when the data names none of them. */
export function guessedSetsDigest(
  infos: (OpponentTeamInfo | null)[],
  stats: Parameters<typeof alternativeItems>[0],
  assumptions: SmogonSetAssumptions | null,
): string {
  const species = [...new Set(infos.flatMap(info => info?.pokemon.map(mon => mon.species) ?? []))].sort();
  const read = species.flatMap(name => {
    const entry = [getSpeciesUsageStats(name, stats), getSpeciesSetAssumption(assumptions, name), assumptions?.randomSets?.[name]];
    return entry.some(part => part !== undefined) ? [[name, ...entry]] : [];
  });
  return read.length > 0 ? digest(JSON.stringify(read, sortedKeys)) : '';
}

/** The sets part of every saved key: a pinned team replaces the guesses, so its marker stands in for them. */
export function fingerprintWithSets(edits: string, setsDigest: string, pinMarker: string | null): string {
  if (pinMarker) return `${edits}|pin:${pinMarker}`;
  return setsDigest ? `${edits}|sets:${setsDigest}` : edits;
}
