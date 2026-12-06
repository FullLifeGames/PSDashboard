export type Side = 'p1' | 'p2';

/** How a Game ended: the last Pokémon fainted, a player forfeited or ran out of time, a tie, or no end in the log. */
export type GameEnd = 'faint' | 'forfeit' | 'timer' | 'tie' | 'unfinished';

/** One Pokémon of a side as one Game showed it. */
export interface ScoutPokemon {
  /** The species the team brought: the team preview's name, or the forme a preview hid behind "-*". */
  species: string;
  /** The forme it took in battle where that differs from `species` (a Mega, a Gigantamax, Aegislash-Blade). */
  forme?: string;
  /** The nicknames the log used for it. */
  names: string[];
  /** Every ability the log showed for it, in order; more than one only where the log was ambiguous. */
  abilities: string[];
  /** Every item it showed as its own, in order; an item it took from another Pokémon is left out. */
  items: string[];
  teraTypes: string[];
  moves: string[];
  /** It was on the field when the first turn began. */
  lead: boolean;
  /** It was sent into battle at least once. */
  brought: boolean;
}

/** The Terastallization of one side: which Pokémon, into which type, and on which turn. */
export interface Tera {
  pokemon: string;
  type: string;
  turn: number;
}

/** A Pokémon fainted on a turn, in the order the log showed it. */
export interface Faint {
  side: Side;
  pokemon: string;
  turn: number;
}

/** One player of a Game with the team they brought. */
export interface ScoutSide {
  side: Side;
  player: string;
  /** The ladder rating the log gave the player at the start, where it gave one. */
  rating?: number;
  team: ScoutPokemon[];
  tera?: Tera;
}

/** One battle, recorded as one replay, read from its log. */
export interface ScoutGame {
  /** The format's name as the log's `|tier|` line gives it. */
  format: string;
  formatId: string;
  gen: number;
  gameType: string;
  rated: boolean;
  /** The players saw both teams before the first turn: then the lead is a choice, not part of the team. */
  teamPreview: boolean;
  turns: number;
  winner: Side | null;
  end: GameEnd;
  sides: [ScoutSide, ScoutSide];
  faints: Faint[];
}
