import type { GameRules } from '@fulllifegames/replay-core';
import type { EvalResult, EvalSettings, RankedChoice } from '../types.ts';
import type { PlayedTurn } from '../played.ts';
import { hiddenClickRows, holdsStandIn, matchPlayedChoice, noChoiceSlots, phantomStayIn, referenceForSide } from '../turn-analysis/played-match.ts';
import { cellKey, type ValueMatrix } from './matrix.ts';

export const TIE_EPSILON = 0.02;
export const TREND_MARGIN = 0.02;
export const MIN_TREND_WEIGHT = 0.05;

export const GIMMICK_TOKENS = new Set(['terastallize', 'mega', 'ultra']);

export const coreOf = (choice: string) => choice.split(',').map(part =>
  part.trim().split(' ').filter(token => !GIMMICK_TOKENS.has(token)).join(' ')).join(', ');

export interface PlayedChoices { p1?: string; p2?: string }

/** The ranked rows the singles hint names; a side KO'd before acting gets its stand-in row. */
export function playedChoicesOf(
  result: EvalResult, keepPlayed: EvalSettings['keepPlayed'], rules?: GameRules,
): PlayedChoices {
  const played: PlayedChoices = {};
  const turn = keepPlayed && { p1: keepPlayed.p1 ?? null, p2: keepPlayed.p2 ?? null, ...keepPlayed };
  for (const side of ['p1', 'p2'] as const) {
    const match = matchPlayedChoice(result, side, keepPlayed?.[side] ?? null) ??
      phantomStayIn(result, side, turn, rules, result.playedBounds?.[side]?.[0]);
    if (match) played[side] = match.choice;
  }
  return played;
}

function gradedRows(
  result: EvalResult, side: 'p1' | 'p2', played: PlayedTurn | null, playedChoice: RankedChoice | null,
): { reference: RankedChoice; eligible: RankedChoice[]; best: number } | null {
  const reference = referenceForSide(result, side, played, playedChoice);
  if (!reference) return null;
  const options = result.perSide[side];
  const noChoice = noChoiceSlots(played, side, options[0]?.choice.split(',').length ?? 0);
  const eligible = playedChoice && noChoice.length > 0
    ? options.filter(option => holdsStandIn(option.choice, playedChoice.choice, noChoice))
    : options;
  return { reference, eligible, best: Math.max(reference.ev, ...eligible.map(option => option.ev)) };
}

/** The rows within `TIE_EPSILON` of the best row a side is graded against, the reference row first. */
export function tiedReferenceRows(
  result: EvalResult, side: 'p1' | 'p2', played: PlayedTurn | null, playedChoice: RankedChoice | null,
): RankedChoice[] {
  const rows = gradedRows(result, side, played, playedChoice);
  if (!rows) return [];
  const { reference, eligible, best } = rows;
  return [reference, ...eligible.filter(option => option !== reference && best - option.ev <= TIE_EPSILON)];
}

/** The best row behind the tie of `tiedReferenceRows` that still beats the played row, or null. */
export function rowBehindTie(
  result: EvalResult, side: 'p1' | 'p2', played: PlayedTurn | null, playedChoice: RankedChoice,
): RankedChoice | null {
  const rows = gradedRows(result, side, played, playedChoice);
  return rows?.eligible.find(option => rows.best - option.ev > TIE_EPSILON && option.ev > playedChoice.ev) ?? null;
}

const gimmicksOf = (choice: string): string => choice.split(/[ ,]+/).filter(token => GIMMICK_TOKENS.has(token)).join();

/** The replies a foe with a hidden click may have made, within `TIE_EPSILON` of its best one; `standIn` comes first. */
export function tiedReplyRows(
  result: EvalResult, side: 'p1' | 'p2', played: PlayedTurn | null, standIn: RankedChoice, rules: GameRules,
): RankedChoice[] {
  // The simulator logs a Tera, a Mega Evolution or an Ultra Burst before the first move, so no reply adds one.
  const open = hiddenClickRows(result, side, played, standIn, rules)
    .filter(row => row.choice !== standIn.choice && gimmicksOf(row.choice) === gimmicksOf(standIn.choice));
  const best = Math.max(standIn.ev, ...open.map(row => row.ev));
  return [standIn, ...open.filter(row => best - row.ev <= TIE_EPSILON)];
}

export interface TieGroup {
  side: 'p1' | 'p2';
  rows: TieRow[];
  outside: TieRow | null;
}

export interface TieRow {
  side: 'p1' | 'p2';
  entry: RankedChoice;
  listIndex: number;
  cells: [number, number][];
}

function tiedPrefix(list: RankedChoice[], limit: number): { entry: RankedChoice; listIndex: number }[] {
  const cores = new Set<string>();
  const tied: { entry: RankedChoice; listIndex: number }[] = [];
  for (const [listIndex, entry] of list.slice(0, limit).entries()) {
    if (list[0].ev - entry.ev > TIE_EPSILON) break;
    const core = coreOf(entry.choice);
    if (cores.has(core)) continue;
    cores.add(core);
    tied.push({ entry, listIndex });
  }
  return tied;
}

function modalIndex(oppMix: number[]): number {
  let modal = 0;
  oppMix.forEach((weight, index) => { if (weight > oppMix[modal]) modal = index; });
  return modal;
}

function decisiveCells(matrix: ValueMatrix, side: 'p1' | 'p2', own: number, modal: number): [number, number][] {
  const against = side === 'p1' ? matrix.values[own] : matrix.values.map(row => row[own]);
  let punish = 0;
  for (let index = 1; index < against.length; index++) {
    if (side === 'p1' ? against[index] < against[punish] : against[index] > against[punish]) punish = index;
  }
  return [...new Set([punish, modal])].map(opp =>
    (side === 'p1' ? [own, opp] : [opp, own]) as [number, number]);
}

function playedRow(
  matrix: ValueMatrix, side: 'p1' | 'p2', list: RankedChoice[], group: TieRow[], choice: string | undefined, modal: number,
): TieRow | null {
  if (choice === undefined || group.some(row => row.entry.choice === choice)) return null;
  const listIndex = list.findIndex(entry => entry.choice === choice);
  const options = side === 'p1' ? matrix.p1Options : matrix.p2Options;
  const own = options.findIndex(option => option.choice === choice);
  if (listIndex < 0 || own < 0) return null;
  return { side, entry: list[listIndex], listIndex, cells: decisiveCells(matrix, side, own, modal) };
}

/** A gimmick variant tied with its own core is a resource-spend question, so only the first row per core enters. */
export function tieGroups(
  matrix: ValueMatrix, result: EvalResult, played: PlayedChoices = {}, limit = Infinity,
): TieGroup[] {
  const mixes = result.matrix?.mixes;
  if (!mixes) return [];
  const byChoice = {
    p1: new Map(matrix.p1Options.map((option, index) => [option.choice, index])),
    p2: new Map(matrix.p2Options.map((option, index) => [option.choice, index])),
  };
  const groups: TieGroup[] = [];
  for (const side of ['p1', 'p2'] as const) {
    const list = result.perSide[side];
    if (list.length < 2) continue;
    const tied = tiedPrefix(list, limit);
    if (tied.length < 2) continue;
    const modal = modalIndex(side === 'p1' ? mixes.p2 : mixes.p1);
    const group: TieRow[] = [];
    for (const { entry, listIndex } of tied) {
      const own = byChoice[side].get(entry.choice);
      if (own === undefined) break;
      group.push({ side, entry, listIndex, cells: decisiveCells(matrix, side, own, modal) });
    }
    if (group.length !== tied.length) continue;
    const outside = playedRow(matrix, side, list, group, played[side], modal);
    groups.push({ side, rows: group, outside });
  }
  return groups;
}

export function selectTieProbeCells(
  matrix: ValueMatrix,
  result: EvalResult,
  trends: Map<number, number>,
  played?: PlayedChoices,
  limit?: number,
): [number, number][] {
  const cells: [number, number][] = [];
  const seen = new Set<number>();
  for (const group of tieGroups(matrix, result, played, limit)) {
    for (const row of group.outside ? [...group.rows, group.outside] : group.rows) {
      for (const [i, j] of row.cells) {
        const key = cellKey(i, j);
        if (seen.has(key) || matrix.ended[i][j] || trends.has(key)) continue;
        seen.add(key);
        cells.push([i, j]);
      }
    }
  }
  return cells;
}
