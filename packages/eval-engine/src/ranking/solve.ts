// Float noise on cells in [-1, 1] stays near 1e-15 after the shift, so these two tolerances sit far above it.
const PIVOT = 1e-12;
const SOLVE_TOLERANCE = 1e-9;

export interface MatrixSolution {
  value: number;
  p1Mix: number[];
  p2Mix: number[];
}

interface Tableau {
  rows: number[][];
  cost: number[];
  basis: number[];
  width: number;
}

function pivotOn(tableau: Tableau, leaving: number, entering: number): void {
  const { rows, cost, width } = tableau;
  const pivotRow = rows[leaving];
  const pivot = pivotRow[entering];
  for (let j = 0; j <= width; j++) pivotRow[j] /= pivot;
  for (let i = 0; i < rows.length; i++) {
    const factor = rows[i][entering];
    if (i === leaving || factor === 0) continue;
    for (let j = 0; j <= width; j++) rows[i][j] -= factor * pivotRow[j];
  }
  const factor = cost[entering];
  if (factor !== 0) for (let j = 0; j <= width; j++) cost[j] -= factor * pivotRow[j];
  tableau.basis[leaving] = entering;
}

function pivotUntilOptimal(tableau: Tableau): void {
  const { rows, cost, basis, width } = tableau;
  const cap = 50 * (width + 1);
  for (let step = 0; step < cap; step++) {
    let entering = -1;
    for (let j = 0; j < width; j++) {
      if (cost[j] < -PIVOT) { entering = j; break; }
    }
    if (entering < 0) return;
    let leaving = -1;
    let best = Infinity;
    for (let i = 0; i < rows.length; i++) {
      const entry = rows[i][entering];
      if (entry <= PIVOT) continue;
      const ratio = rows[i][width] / entry;
      const tie = leaving >= 0 ? PIVOT * Math.max(1, Math.abs(best)) : 0;
      if (leaving < 0 || ratio < best - tie || (Math.abs(ratio - best) <= tie && basis[i] < basis[leaving])) {
        best = ratio;
        leaving = i;
      }
    }
    if (leaving < 0) throw new Error('solveMatrixGame: no pivot row, the cells are not finite');
    pivotOn(tableau, leaving, entering);
  }
  throw new Error('solveMatrixGame: the simplex passed its pivot cap');
}

function cleanMix(mix: number[]): number[] {
  const kept = mix.map(entry => (entry <= PIVOT ? 0 : entry));
  const total = kept.reduce((sum, entry) => sum + entry, 0);
  return kept.map(entry => entry / total);
}

/** Exact solve of the zero-sum matrix game by a simplex with Bland's rule. */
export function solveMatrixGame(values: number[][]): MatrixSolution {
  const rows = values.length;
  const cols = rows > 0 ? values[0].length : 0;
  if (rows === 0 || cols === 0) return { value: 0, p1Mix: [], p2Mix: [] };

  let lowest = Infinity;
  for (const row of values) for (const cell of row) if (cell < lowest) lowest = cell;
  const shift = 1 - lowest;
  const width = cols + rows;
  const tableau: Tableau = {
    rows: values.map((row, i) => {
      const line = new Array<number>(width + 1).fill(0);
      for (let j = 0; j < cols; j++) line[j] = row[j] + shift;
      line[cols + i] = 1;
      line[width] = 1;
      return line;
    }),
    cost: [...new Array<number>(cols).fill(-1), ...new Array<number>(rows + 1).fill(0)],
    basis: Array.from({ length: rows }, (_, i) => cols + i),
    width,
  };
  pivotUntilOptimal(tableau);

  const total = tableau.cost[width];
  const y = new Array<number>(cols).fill(0);
  tableau.basis.forEach((column, i) => { if (column < cols) y[column] = tableau.rows[i][width]; });
  // The reduced costs of the slack columns are p1's mix: the dual of p2's LP, read off the same tableau.
  const p1Mix = cleanMix(Array.from({ length: rows }, (_, i) => tableau.cost[cols + i]));
  return { value: 1 / total - shift, p1Mix, p2Mix: cleanMix(y) };
}

/** An option's value against the opponent's mix, set to the game value when it sits within the solve's tolerance. */
export function snapToValue(optionValue: number, gameValue: number): number {
  return Math.abs(optionValue - gameValue) <= SOLVE_TOLERANCE ? gameValue : optionValue;
}
