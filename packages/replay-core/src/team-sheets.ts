import type { PokemonSet } from '@pkmn/sim';
import type {
  OpponentTeamInfo, PokemonEvs, PokemonFieldInfo, PokemonMoveInfo, RevealedPokemonInfo,
} from './types.ts';
import { toId } from './ids.ts';

// Type-only import of the simulator: this module stays in the main bundle.

const SHEET_DETAIL = 'from the team sheet posted in the replay chat';

const locked = (source: string): boolean => source === 'revealed' || source === 'manual';

function sheetMatchFor(info: RevealedPokemonInfo, sheet: PokemonSet[]): PokemonSet | undefined {
  const infoId = toId(info.species);
  return sheet.find(candidate => {
    const candidateId = toId(candidate.species);
    return candidateId === infoId ||
      toId(candidate.name || '') === infoId ||
      candidateId === toId(info.species.split('-')[0]) ||
      infoId === toId(candidate.species.split('-')[0]);
  });
}

const hasNonZeroEvs = (evs: PokemonSet['evs'] | undefined): boolean =>
  !!evs && Object.values(evs).some(value => (value ?? 0) > 0);

const unknownNature: PokemonFieldInfo = { value: '', source: 'unknown' };

const ALL_31: PokemonEvs = { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 };

/** Fills the fields the protocol never proved from the posted team sheet, which is authoritative over usage guesses. */
export function applyTeamSheetToInfo(info: OpponentTeamInfo, sheet: PokemonSet[] | null): OpponentTeamInfo {
  if (!sheet || sheet.length === 0) return info;
  return {
    ...info,
    pokemon: info.pokemon.map(pokemon => {
      const match = sheetMatchFor(pokemon, sheet);
      if (!match) return pokemon;

      // The "(has item)" team-preview marker is revealed-source but names no item: a sheet's concrete name beats it.
      const field = (current: PokemonFieldInfo, value: string | undefined): PokemonFieldInfo =>
        (locked(current.source) && current.value !== '(has item)') || !value
          ? current
          : { value, source: 'sheet', sourceDetail: SHEET_DETAIL };

      const knownMoves = pokemon.moves.filter(move => locked(move.source));
      const knownIds = new Set(knownMoves.map(move => toId(move.name)));
      const sheetMoves: PokemonMoveInfo[] = match.moves
        .filter(name => !knownIds.has(toId(name)))
        .map(name => ({ name, source: 'sheet', sourceDetail: SHEET_DETAIL }));

      const evs = !locked(pokemon.evs.source) && hasNonZeroEvs(match.evs)
        ? { value: { ...match.evs } as PokemonEvs, source: 'sheet' as const, sourceDetail: SHEET_DETAIL }
        : pokemon.evs;

      // An all-31 sheet replaces a guessed IV table so the panel shows exactly the IVs the built set plays.
      const sheetIvs = { ...ALL_31, ...match.ivs } as PokemonEvs;
      const ivs = !locked(pokemon.ivs?.source ?? 'unknown') && (Object.values(sheetIvs).some(value => value !== 31) || pokemon.ivs)
        ? { value: sheetIvs, source: 'sheet' as const, sourceDetail: SHEET_DETAIL }
        : pokemon.ivs;

      return {
        ...pokemon,
        item: field(pokemon.item, match.item),
        ability: field(pokemon.ability, match.ability),
        teraType: field(pokemon.teraType, match.teraType),
        ...(pokemon.nature || match.nature ? { nature: field(pokemon.nature ?? unknownNature, match.nature) } : {}),
        evs,
        ...(ivs ? { ivs } : {}),
        moves: [...knownMoves, ...sheetMoves],
      };
    }),
  };
}
