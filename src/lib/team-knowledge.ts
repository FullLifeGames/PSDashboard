import { alternativeItems } from './smogon-stats';
import type { SensitivityTarget } from '@fulllifegames/eval-engine';
import { isInferredItemDetail, isRuledOutItemDetail, type OpponentTeamInfo } from '@fulllifegames/replay-core';

/** An item the move order inferred is not probed (its alternatives contradict the evidence); a dropped Scarf stays. */
export function buildSensitivityTargets(
  info: OpponentTeamInfo | null,
  stats: Parameters<typeof alternativeItems>[0],
): SensitivityTarget[] {
  if (!info) return [];
  return info.pokemon
    .filter(mon => mon.item.source === 'guessed' && mon.item.value && !isInferredItemDetail(mon.item.sourceDetail))
    .map(mon => ({
      species: mon.species,
      items: alternativeItems(stats, mon.species, mon.item.value, isRuledOutItemDetail(mon.item.sourceDetail)
        ? { items: [...(mon.ruledOut?.items ?? []), 'choicescarf'] }
        : mon.ruledOut),
    }))
    .filter(target => target.items.length > 0);
}
