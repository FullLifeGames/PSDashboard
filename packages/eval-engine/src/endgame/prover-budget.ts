import type { StaticRuleset } from '../eval-function.ts';
import type { TeraAllowance } from '../types.ts';

export interface ProverBudget {
  states: number;
  /** Matrix cells drawn per position. */
  cells: number;
  depth: number;
}
/** The default budget of `proveForcedWin`. */
export const PROVER_BUDGET: ProverBudget = { states: 200, cells: 100, depth: 12 };
// Forced draws per class cell, retries included; a class beyond the cap stays open and its share leaves the mass.
export const PROVER_DRAW_BUDGET = 6;
export const PROVER_INNER_DRAW_BUDGET = 3;
export const INNER_CANDIDATES = 2;
export const FIRST_PASS_DEPTH = 2;
export interface Pass { depth: number; wide?: boolean }
// A wide pass runs only while nothing is proved, and its inner nodes read on past a candidate that proves nothing.
export const PASSES: Pass[] = [{ depth: 2 }, { depth: 3 }, { depth: 3, wide: true }, { depth: 5 }, { depth: 7 }];

/** What `proveForcedWin` needs besides the position: the side, the root order, the rules and the budget. */
export interface ProveRequest {
  side: 'p1' | 'p2';
  /** Root candidates best first (choice ids from the ranking); empty means odds order. */
  rootOrder: string[];
  tera?: TeraAllowance;
  sleepClause?: boolean;
  ruleset?: StaticRuleset;
  budget?: Partial<ProverBudget>;
  spent?: { states: number; cells: number };
}
