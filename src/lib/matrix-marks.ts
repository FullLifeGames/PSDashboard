import { standsIn, type EvalMatrix, type EvalResult, type RankedChoice, type SideAnalysis, type TurnAnalysis } from '@fulllifegames/eval-engine';
import { worstReply } from './worst-reply';

export type MatrixCellAt = readonly [row: number, column: number];

/** What the matrix dialog marks; P1's worst cell is the lowest of the played row, P2's the highest of its column. */
export interface MatrixMarks {
  playedRow: number | null;
  playedColumn: number | null;
  bestRow: number | null;
  bestColumn: number | null;
  worstP1: MatrixCellAt | null;
  worstP2: MatrixCellAt | null;
  fits: { p1: boolean; p2: boolean };
}

function indexOnAxis(choices: readonly string[] | undefined, labels: readonly string[], entry: Pick<RankedChoice, 'choice' | 'label'> | null | undefined): number | null {
  if (!entry) return null;
  const at = choices ? choices.indexOf(entry.choice) : labels.indexOf(entry.label);
  return at < 0 ? null : at;
}

function worstCell(result: EvalResult, matrix: EvalMatrix, side: 'p1' | 'p2', played: RankedChoice | null | undefined): MatrixCellAt | null {
  if (!played) return null;
  const found = worstReply(result, side, played);
  if (!found || found.basis !== 'cell') return null;
  const own = indexOnAxis(side === 'p1' ? matrix.p1Choices : matrix.p2Choices, side === 'p1' ? matrix.p1Labels : matrix.p2Labels, played);
  const reply = indexOnAxis(side === 'p1' ? matrix.p2Choices : matrix.p1Choices, side === 'p1' ? matrix.p2Labels : matrix.p1Labels, found.reply);
  if (own === null || reply === null) return null;
  return side === 'p1' ? [own, reply] : [reply, own];
}

type Side = 'p1' | 'p2';

function playedMark(analysis: TurnAnalysis, side: Side): RankedChoice | null {
  const own = analysis[side];
  if (analysis.playedTracking === false) return null;
  if (own.noChoiceSlots?.length) return own.played ? own.best : null;
  return standsIn(own) ? null : own.played;
}

const fitsOnly = (own: SideAnalysis): boolean => (own.noChoiceSlots?.length ?? 0) > 0 || ((own.heldSlots?.length ?? 0) > 0 && own.playedSlots !== undefined);

const engineMark = (result: EvalResult, analysis: TurnAnalysis, side: Side): RankedChoice | null | undefined =>
  standsIn(analysis[side]) ? result.perSide[side][0] : analysis[side].best;

/** The marks of one turn; a side with a slot without a choice outlines its reference row, its list head is `engine`. */
export function matrixMarks(result: EvalResult, matrix: EvalMatrix, analysis: TurnAnalysis): MatrixMarks {
  const tracked = analysis.playedTracking !== false;
  const p1Played = tracked && !standsIn(analysis.p1) ? analysis.p1.played : null;
  const p2Played = tracked && !standsIn(analysis.p2) ? analysis.p2.played : null;
  return {
    playedRow: indexOnAxis(matrix.p1Choices, matrix.p1Labels, playedMark(analysis, 'p1')),
    playedColumn: indexOnAxis(matrix.p2Choices, matrix.p2Labels, playedMark(analysis, 'p2')),
    bestRow: indexOnAxis(matrix.p1Choices, matrix.p1Labels, engineMark(result, analysis, 'p1')),
    bestColumn: indexOnAxis(matrix.p2Choices, matrix.p2Labels, engineMark(result, analysis, 'p2')),
    worstP1: worstCell(result, matrix, 'p1', p1Played),
    worstP2: worstCell(result, matrix, 'p2', p2Played),
    fits: { p1: fitsOnly(analysis.p1), p2: fitsOnly(analysis.p2) },
  };
}
