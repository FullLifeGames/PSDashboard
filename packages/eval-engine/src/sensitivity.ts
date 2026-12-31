/** Item-sensitivity probes as pure JSON surgery on serialized positions: no battle is built on the main thread. */

import { choiceItems, dexOf, formatRules, sideIndex, toId } from '@fulllifegames/replay-core';
import { replacementSpeciesOf } from './replacements.ts';

/** A guessed-item mon and the usage-plausible items to probe it with. */
export interface SensitivityTarget {
  species: string;
  /** Usage-plausible alternatives, rule-outs already applied. */
  items: string[];
}

interface SerializedMon {
  set?: { species?: string; item?: string; saltItem?: string };
  item?: string;
  itemState?: { id?: string };
  volatiles?: Record<string, unknown>;
  isActive?: boolean;
}

interface SerializedBattleShape {
  /** The format the position was serialized under: its generation and mod pick the Dex. */
  formatid?: string;
  sides?: { pokemon?: SerializedMon[] }[];
}

const monSpecies = (mon: SerializedMon): string => mon.set?.species ?? '';

/** Probe combos for one flagged side: opposing guessed-item mons involved, round-robin over alternatives, to `cap`. */
export function selectProbeCombos(
  serialized: string,
  opposing: 'p1' | 'p2',
  targets: SensitivityTarget[],
  opposingLabels: string[],
  cap = 2,
): { species: string; item: string }[] {
  if (targets.length === 0) return [];
  let parsed: SerializedBattleShape;
  try {
    parsed = JSON.parse(serialized) as SerializedBattleShape;
  } catch {
    return [];
  }
  const pokemon = parsed.sides?.[sideIndex(opposing)]?.pokemon ?? [];
  const broughtIn = opposingLabels.flatMap(replacementSpeciesOf).map(toId);
  const involved = (species: string): boolean => {
    const mon = pokemon.find(entry => toId(monSpecies(entry)) === toId(species));
    if (!mon) return false;
    return mon.isActive === true || broughtIn.includes(toId(species));
  };
  const involvedTargets = targets.filter(target => target.items.length > 0 && involved(target.species));
  const named = (target: SensitivityTarget): boolean => broughtIn.includes(toId(target.species));
  const candidates = (involvedTargets.length > 2
    ? [...involvedTargets.filter(named), ...involvedTargets.filter(target => !named(target))]
    : involvedTargets).slice(0, 2);
  const combos: { species: string; item: string }[] = [];
  for (let round = 0; combos.length < cap; round++) {
    const before = combos.length;
    for (const target of candidates) {
      if (combos.length >= cap) break;
      const item = target.items[round];
      if (item) combos.push({ species: target.species, item });
    }
    if (combos.length === before) break;
  }
  return combos;
}

/** The position with `species`' item swapped to `item` (null when absent); a removed Choice item drops its lock. */
export function patchSerializedItem(
  serialized: string,
  side: 'p1' | 'p2',
  species: string,
  item: string,
): string | null {
  let parsed: SerializedBattleShape;
  try {
    parsed = JSON.parse(serialized) as SerializedBattleShape;
  } catch {
    return null;
  }
  const pokemon = parsed.sides?.[sideIndex(side)]?.pokemon ?? [];
  const mon = pokemon.find(entry => toId(monSpecies(entry)) === toId(species));
  if (!mon) return null;
  const itemId = toId(item);
  if (mon.set) {
    mon.set.saltItem ??= mon.item ?? '';
    mon.set.item = item;
  }
  mon.item = itemId;
  if (mon.itemState && typeof mon.itemState === 'object') mon.itemState.id = itemId;
  if (!choiceItems(dexOf(formatRules(parsed.formatid ?? ''))).has(itemId) && mon.volatiles && 'choicelock' in mon.volatiles) {
    delete mon.volatiles['choicelock'];
  }
  return JSON.stringify(parsed);
}
