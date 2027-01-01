import { type GameRules, type TurnSnapshot, broughtSpeciesFor, speciesBaseId } from '@fulllifegames/replay-core';

export interface LeadOption {
  name: string;
  species: string;
  wasLead: boolean;
  /** This Pokémon was brought (active at some point) in the real game. */
  wasBrought: boolean;
}

export function buildLeadOptions(snapshots: TurnSnapshot[], rules: GameRules): { p1: LeadOption[]; p2: LeadOption[] } {
  const snapshot = snapshots[0]?.standing ?? snapshots[0] ?? null;
  if (!snapshot) return { p1: [], p2: [] };
  // Base-species matching: the preview lists "Zamazenta-*" while the active reveals "Zamazenta-Crowned".
  const base = (species: string) => speciesBaseId(species, rules);
  // Without Team Preview (Gens 1 to 4) the first position holds the leads alone.
  const optionsOf = (sideKey: 'p1' | 'p2', broughtBases: Set<string>): LeadOption[] => {
    const first = snapshot[sideKey].pokemon;
    const known = new Set(first.map(pokemon => base(pokemon.speciesForme)));
    const end = snapshots[snapshots.length - 1];
    const later = (end.standing ?? end)[sideKey].pokemon.filter(pokemon => !known.has(base(pokemon.speciesForme)));
    return [...first, ...later.map(pokemon => ({ ...pokemon, isActive: false }))].map(pokemon => ({
      name: pokemon.name,
      species: pokemon.speciesForme,
      wasLead: pokemon.isActive,
      wasBrought: broughtBases.has(base(pokemon.speciesForme)),
    }));
  };
  const basesOf = (sideKey: 'p1' | 'p2') =>
    new Set(broughtSpeciesFor(snapshots, sideKey, rules).map(name => speciesBaseId(name, rules)));
  return {
    p1: optionsOf('p1', basesOf('p1')),
    p2: optionsOf('p2', basesOf('p2')),
  };
}

/** The real leads, then the rest of the bring; unknown slots fill in option order (an engine run needs all). */
export function defaultLeadSelectionFor(
  leadOptions: { p1: LeadOption[]; p2: LeadOption[] },
  bringCount: number | null,
  gameType: string | null,
): { p1: string[]; p2: string[]; bring?: boolean } {
  const max = bringCount ?? (gameType === 'doubles' ? 2 : 1);
  const pick = (options: LeadOption[]) => [
    ...options.filter(option => option.wasLead),
    ...options.filter(option => !option.wasLead && option.wasBrought),
    ...options.filter(option => !option.wasLead && !option.wasBrought),
  ].slice(0, max).map(option => option.species);
  const leads = { p1: pick(leadOptions.p1), p2: pick(leadOptions.p2) };
  return bringCount !== null ? { ...leads, bring: true } : leads;
}
