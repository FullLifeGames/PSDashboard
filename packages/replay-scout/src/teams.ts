import type { ScoutGame, ScoutPokemon, ScoutSide } from './types.ts';

/** Games with the same key brought the same Team: format, species, and the leads where the Game had no Team Preview. */
export function teamKey(game: ScoutGame, side: ScoutSide): string {
  const species = side.team.map(pokemon => pokemon.species).sort();
  const leads = game.teamPreview ? [] : side.team.filter(pokemon => pokemon.lead).map(pokemon => pokemon.species).sort();
  return [game.formatId, species.join(','), leads.join(',')].join('|');
}

const formeOf = (pokemon: ScoutPokemon): string => pokemon.forme ?? pokemon.species;
const union = (first: string[], second: string[]): string[] => [...first, ...second.filter(value => !first.includes(value))];

// The unmatched Pokémon of the same forme, else of the same species; one that shares a nickname comes first.
function matchOf(merged: ScoutPokemon[], pokemon: ScoutPokemon, matched: Set<ScoutPokemon>): ScoutPokemon | undefined {
  const open = merged.filter(candidate => !matched.has(candidate));
  const among = (candidates: ScoutPokemon[]) =>
    candidates.find(candidate => candidate.names.some(name => pokemon.names.includes(name))) ?? candidates[0];
  return among(open.filter(candidate => formeOf(candidate) === formeOf(pokemon)))
    ?? among(open.filter(candidate => candidate.species === pokemon.species));
}

function mergeInto(target: ScoutPokemon, pokemon: ScoutPokemon): void {
  if (!target.forme && pokemon.forme) target.forme = pokemon.forme;
  target.names = union(target.names, pokemon.names);
  target.abilities = union(target.abilities, pokemon.abilities);
  target.items = union(target.items, pokemon.items);
  target.teraTypes = union(target.teraTypes, pokemon.teraTypes);
  target.moves = union(target.moves, pokemon.moves);
  target.lead ||= pokemon.lead;
  target.brought ||= pokemon.brought;
}

/** One team out of several Games' views of it: every move, item, ability and Tera type any of them showed. */
export function mergeTeams(teams: readonly (readonly ScoutPokemon[])[]): ScoutPokemon[] {
  const merged: ScoutPokemon[] = [];
  for (const team of teams) {
    const matched = new Set<ScoutPokemon>();
    for (const pokemon of team) {
      const target = matchOf(merged, pokemon, matched);
      if (target) {
        mergeInto(target, pokemon);
        matched.add(target);
      } else {
        const copy: ScoutPokemon = {
          ...pokemon, names: [...pokemon.names], abilities: [...pokemon.abilities], items: [...pokemon.items],
          teraTypes: [...pokemon.teraTypes], moves: [...pokemon.moves],
        };
        merged.push(copy);
        matched.add(copy);
      }
    }
  }
  return merged;
}
