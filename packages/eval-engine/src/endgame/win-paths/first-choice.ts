import { positionBattle, type ChoiceOption, type SimPosition } from '../../forward-model.ts';
import type { TeraAllowance } from '../../types.ts';
import type { StaticRuleset } from '../../score/weights.ts';
import { endgameKey } from '../key.ts';
import { sortByRank } from '../../ranking/order.ts';
import { snapToValue } from '../../ranking/solve.ts';
import { oneTurnMatrix } from '../solver.ts';
import type { WinMeter } from './budget.ts';

/** An option with its value against the other side's mix, from the side's own view (-1 to 1). */
export interface RankedOption { option: ChoiceOption; value: number }
export interface FirstChoices { p1: ChoiceOption; p2: ChoiceOption; ranked: { p1: RankedOption[]; p2: RankedOption[] } }

export interface FirstChoiceOptions { tera?: TeraAllowance; sleepClause?: boolean; ruleset?: StaticRuleset }

/** The endgame key plus the requests the sides are in: a replacement is no boundary. */
export function positionKey(position: SimPosition): string {
  const battle = positionBattle(position);
  return `${battle.sides.slice(0, 2).map(side => side.requestState).join('/')}|${endgameKey(battle)}`;
}

export class FirstChoice {
  private readonly memo = new Map<string, FirstChoices | null>();
  private readonly meter: WinMeter;
  private readonly options: FirstChoiceOptions;

  constructor(meter: WinMeter, options: FirstChoiceOptions) {
    this.meter = meter;
    this.options = options;
  }

  at(position: SimPosition): FirstChoices | null {
    const key = positionKey(position);
    if (this.memo.has(key)) return this.memo.get(key) ?? null;
    const matrix = oneTurnMatrix(position, this.options);
    this.meter.cells += matrix?.cells ?? 0;
    let result: FirstChoices | null = null;
    if (matrix) {
      const rows = matrix.values;
      const cols = matrix.p2.map((_, col) => rows.map(row => row[col]));
      const own = sortByRank(matrix.p1.map((option, row) => ({
        option, ev: snapToValue(matrix.p2Mix.reduce((sum, weight, col) => sum + weight * rows[row][col], 0), matrix.value),
        worstCase: Math.min(...rows[row]), expected: rows[row].reduce((sum, cell) => sum + cell, 0) / rows[row].length,
      })), rows, 'p1', matrix.p1Mix).map(({ option, ev }) => ({ option, value: ev }));
      const foe = sortByRank(matrix.p2.map((option, col) => ({
        option, ev: -snapToValue(matrix.p1Mix.reduce((sum, weight, row) => sum + weight * rows[row][col], 0), matrix.value),
        worstCase: -Math.max(...cols[col]), expected: -(cols[col].reduce((sum, cell) => sum + cell, 0) / cols[col].length),
      })), rows, 'p2', matrix.p2Mix).map(({ option, ev }) => ({ option, value: ev }));
      result = { p1: own[0].option, p2: foe[0].option, ranked: { p1: own, p2: foe } };
    }
    this.memo.set(key, result);
    return result;
  }
}
