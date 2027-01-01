import { dexOf, type RulesDex } from '@fulllifegames/replay-core';
import type { EvalMatrix, RankedChoice } from '../types.ts';
import type { AnalyzeTurnParams, GuessedSlot, NoChoiceSlot, Side, SideAnalysis } from './types.ts';
import { solveMatrixGame } from '../ranking/solve.ts';
import { referenceRow } from './played-match.ts';
import { rulesOfActives } from './rules.ts';

interface SideTable {
  choices: string[];
  values: number[][];
  ownMix: number[];
  foeMix: number[];
}

function sideTable(matrix: EvalMatrix, key: Side): SideTable | null {
  const choices = key === 'p1' ? matrix.p1Choices : matrix.p2Choices;
  if (!choices) return null;
  const { values, mixes } = matrix;
  return key === 'p1'
    ? { choices, values, ownMix: mixes.p1, foeMix: mixes.p2 }
    : { choices, values: choices.map((_, j) => values.map(row => -row[j])), ownMix: mixes.p2, foeMix: mixes.p1 };
}

interface Guess {
  slot: number;
  clickId: string;
  species: string;
  move: string;
}

const guessesOf = (slots: GuessedSlot[], dex: RulesDex): Guess[] => slots.flatMap(({ slot, species, moves }) =>
  moves.map(id => {
    // The Dex files every typed Hidden Power under the generic id, the one a choice carries.
    const move = dex.moves.get(id);
    return { slot, species, move: move.name, clickId: move.id };
  }));

function guessesIn(choice: string, guesses: Guess[]): Guess[] {
  const parts = choice.split(',').map(part => part.trim().split(' '));
  return guesses.filter(({ slot, clickId }) => parts[slot]?.[0] === 'move' && parts[slot][1] === clickId);
}

const evAgainst = (row: number[], mix: number[]): number => row.reduce((sum, value, j) => sum + value * mix[j], 0);

const foeMixes = new WeakMap<EvalMatrix, Map<string, number[]>>();

function foeMixWithout(matrix: EvalMatrix, key: Side, table: SideTable, kept: number[]): number[] {
  const solved = foeMixes.get(matrix) ?? new Map<string, number[]>();
  foeMixes.set(matrix, solved);
  const id = `${key}:${kept.join()}`;
  const mix = solved.get(id) ?? solveMatrixGame(kept.map(row => table.values[row])).p2Mix;
  solved.set(id, mix);
  return mix;
}

type GuessedMoves = NonNullable<SideAnalysis['guess']>['moves'];

function namedGuesses(guesses: Guess[], removed: number[], table: SideTable, best: RankedChoice): GuessedMoves {
  const weightOf = (guess: Guess) => removed.reduce((sum, row) =>
    sum + (guessesIn(table.choices[row], [guess]).length > 0 ? table.ownMix[row] : 0), 0);
  const inBest = new Set(guessesIn(best.choice, guesses));
  return guesses
    .filter(guess => removed.some(row => guessesIn(table.choices[row], [guess]).length > 0))
    .map(guess => ({ guess, first: inBest.has(guess) ? 1 : 0, weight: weightOf(guess) }))
    .sort((a, b) => b.first - a.first || b.weight - a.weight)
    .map(({ guess: { species, move } }) => ({ species, move }));
}

interface GradedRows {
  options: RankedChoice[];
  played: RankedChoice | null;
  best: RankedChoice | null;
  noChoice: NoChoiceSlot[];
}

interface Recheck {
  regret: number;
  moves: GuessedMoves;
  better: RankedChoice;
  rows: ReadonlySet<string>;
}

/** The side's regret once every row with a guessed move leaves the turn's table; null where no row leaves. */
export function regretWithoutGuesses(
  params: AnalyzeTurnParams, key: Side, { options, played, best, noChoice }: GradedRows,
): Recheck | null {
  const slots = params.guessedMoves?.[key] ?? [];
  const rules = rulesOfActives(params.actives);
  const matrix = params.result.matrix;
  const table = matrix && sideTable(matrix, key);
  if (slots.length === 0 || !rules || !table || !played || !best) return null;
  const guesses = guessesOf(slots, dexOf(rules));
  const playedRow = table.choices.indexOf(played.choice);
  const rows = table.choices.map((_, row) => row);
  const removed = rows.filter(row => row !== playedRow && guessesIn(table.choices[row], guesses).length > 0);
  if (playedRow < 0 || removed.length === 0) return null;
  const kept = rows.filter(row => !removed.includes(row));
  const foeMix = foeMixWithout(matrix, key, table, kept);
  const left = options.flatMap(option => {
    const row = table.choices.indexOf(option.choice);
    if (!kept.includes(row)) return [];
    const trend = option.ev - evAgainst(table.values[row], table.foeMix);
    return [{ ...option, ev: evAgainst(table.values[row], foeMix) + trend }];
  }).sort((a, b) => b.ev - a.ev);
  const playedEv = left.find(option => option.choice === played.choice)?.ev;
  const reference = referenceRow(left, played, noChoice);
  if (playedEv === undefined || !reference) return null;
  return {
    regret: Math.max(0, reference.ev - playedEv), moves: namedGuesses(guesses, removed, table, best),
    better: reference, rows: new Set(removed.map(row => table.choices[row])),
  };
}
