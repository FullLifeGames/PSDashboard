import type { TurnSnapshot, SideId } from '@fulllifegames/replay-core';
import type { BranchSlotChoice, DiceReport, SimPokemonInfo } from '@fulllifegames/eval-engine';
import type { DieLine } from './branch-dice-lines';
import type { DiceMarks } from './branch-dice-marks';
import { interludesAfter, isInterlude } from './variation-turns';

export interface BranchHistoryEntry {
  turnNumber: number;
  /** 'forced': a single-side forced-switch interlude, recorded as its own entry. */
  kind?: 'turn' | 'forced';
  forcedSide?: SideId;
  /** Turn-0 lead entry: the chosen leads (slot order; with `bring`, the whole brought selection). */
  leadChoices?: { p1: string[]; p2: string[]; bring?: boolean };
  /** Identity-based choices that replay this entry after a team edit. */
  p1SlotChoices?: (BranchSlotChoice | null)[];
  p2SlotChoices?: (BranchSlotChoice | null)[];
  /** What the simulator did with this turn's forced dice; the replacement that finishes a paused turn joins both. */
  diceReport?: DiceReport;
  /** The display lines of that report, placed in the shown log by index; the battle's own log never holds them. */
  dieLines?: DieLine[];
  /** The labels of the report's dice by side, named when the turn played (the entry has no battle later). */
  diceMarks?: DiceMarks;
  /** The resolved commands sent to the sim (display and share only). */
  p1Choice: string;
  p2Choice: string;
  /** Serialized position after this entry executed; null when the capture failed (navigation uses the sim log). */
  serializedPosition?: string | null;
  p1Active: SimPokemonInfo | null;
  p1ActiveSlots: (SimPokemonInfo | null)[];
  p2Active: SimPokemonInfo | null;
  p2ActiveSlots: (SimPokemonInfo | null)[];
  p1Pokemon: SimPokemonInfo[];
  p2Pokemon: SimPokemonInfo[];
}

/** "Shinyhead (Toxtricity)": nickname and species together; a body without a nickname shows its species alone. */
export function displayName(name: string, species: string): string {
  if (!name || name === species) return species || name;
  return `${name} (${species})`;
}

export interface SideSummary {
  p1: string;
  p2: string;
}

export function activeSummary(snapshot: TurnSnapshot | null): SideSummary {
  if (!snapshot) return { p1: 'No replay state', p2: 'No replay state' };
  const { p1, p2 } = snapshot.standing ?? snapshot;
  const p1Active = p1.pokemon.filter(pokemon => pokemon.isActive);
  const p2Active = p2.pokemon.filter(pokemon => pokemon.isActive);

  return {
    p1: p1Active.length > 0 ? p1Active.map(pokemon => `${displayName(pokemon.name, pokemon.speciesForme)} ${pokemon.hpPercent}%`).join(' / ') : 'Empty',
    p2: p2Active.length > 0 ? p2Active.map(pokemon => `${displayName(pokemon.name, pokemon.speciesForme)} ${pokemon.hpPercent}%`).join(' / ') : 'Empty',
  };
}

export function branchSummary(entry: BranchHistoryEntry): SideSummary {
  const p1Active = entry.p1ActiveSlots.length > 0 ? entry.p1ActiveSlots : [entry.p1Active];
  const p2Active = entry.p2ActiveSlots.length > 0 ? entry.p2ActiveSlots : [entry.p2Active];

  return {
    p1: p1Active.filter(Boolean).map(active => `${displayName(active!.name, active!.species)} ${active!.hpPercent}%`).join(' / ') || 'Empty',
    p2: p2Active.filter(Boolean).map(active => `${displayName(active!.name, active!.species)} ${active!.hpPercent}%`).join(' / ') || 'Empty',
  };
}

export interface HistoryRowAlignment {
  entry: BranchHistoryEntry;
  originalTurn: number | null;
  variationTurn: number | null;
  /** The entry that holds the board at `variationTurn`: the row's own entry or the last forced replacement after it. */
  settled: BranchHistoryEntry;
}

/** Interludes are own entries, no turn; `variationTurn` is the position after the row's move and its replacements. */
export function alignHistoryRows(history: BranchHistoryEntry[], branchStartTurn: number): HistoryRowAlignment[] {
  let turnIndex = 0;
  return history.map((entry, index) => {
    const interlude = isInterlude(history, index);
    if (!interlude) turnIndex += 1;
    const settled = interlude ? entry : history[index + interludesAfter(history, index)];
    return {
      entry,
      originalTurn: interlude ? null : branchStartTurn + turnIndex,
      variationTurn: interlude ? null : branchStartTurn + turnIndex,
      settled,
    };
  });
}
