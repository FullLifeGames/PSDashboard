import type { RulesDex } from '../rules-dex.ts';
import type { PokemonMoveInfo } from '../types.ts';

export const PLACEHOLDER_MOVE_DETAIL = 'placeholder, no move left to guess';

/** The one move of a set nothing names a move for: from the species' own pool, so null only where that is empty. */
export function placeholderMove(dex: RulesDex, species: string): string | null {
  const entry = dex.species.get(species);
  if (!entry.exists) return null;
  // getMovePool lists no move for a species Generation 9 left out unless National Dex is asked for.
  const current = dex.species.getMovePool(entry.id);
  const pool = current.size > 0 ? current : dex.species.getMovePool(entry.id, true);
  // moves.all() lists each typed Hidden Power under the one id of Hidden Power.
  const known = dex.moves.all().filter(move => pool.has(move.id) && dex.moves.get(move.id).name === move.name);
  const attacks = known.filter(move => move.category !== 'Status' && !move.ohko);
  return (attacks.find(move => entry.types.includes(move.type)) ?? attacks[0] ?? known[0])?.name ?? null;
}

/** `moves`, else the placeholder as a guess; without a file naming the game `dex` is Generation 9 and it adds none. */
export function withPlaceholder(dex: RulesDex, species: string, moves: PokemonMoveInfo[], ...files: unknown[]): PokemonMoveInfo[] {
  const name = moves.length === 0 && files.some(Boolean) ? placeholderMove(dex, species) : null;
  return name ? [{ name, source: 'guessed', sourceDetail: PLACEHOLDER_MOVE_DETAIL }] : moves;
}
