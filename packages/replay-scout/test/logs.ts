import { readGame, type ScoutGame, type ScoutPokemon, type Side } from '../src/index';

/** The lines before the first switch-in: Alice (p1, rated 1500) against Bob (p2) in a rated Game. */
export const head = (tier = '[Gen 9] OU', gen = 9, gameType = 'singles'): string[] => [
  '|player|p1|Alice|1|1500', '|player|p2|Bob|2|', `|gametype|${gameType}`, `|gen|${gen}`, `|tier|${tier}`, '|rated|',
  '|start',
];

export const read = (lines: string[]): ScoutGame => readGame(lines.join('\n'));

export function pokemonOf(game: ScoutGame, side: Side, species: string): ScoutPokemon {
  const found = game.sides.find(entry => entry.side === side)?.team.find(pokemon => pokemon.species === species);
  if (!found) throw new Error(`${side} has no ${species}`);
  return found;
}

/** A singles Game of Garchomp (Alice) against Gholdengo (Bob) with the lines of its first turn. */
export const duel = (...turn: string[]): ScoutGame => read([
  ...head(), '|switch|p1a: Chomp|Garchomp, F|100/100', '|switch|p2a: Gholdengo|Gholdengo|100/100', '|turn|1', ...turn,
]);
