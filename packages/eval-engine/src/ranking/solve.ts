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

function pivotUntilOptimal(tableau: Tableau, frozen?: boolean[]): void {
  const { rows, cost, basis, width } = tableau;
  const cap = 50 * (width + 1);
  for (let step = 0; step < cap; step++) {
    let entering = -1;
    for (let j = 0; j < width; j++) {
      if (cost[j] < -PIVOT && !frozen?.[j]) { entering = j; break; }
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

function optimalTableau(values: number[][]): { tableau: Tableau; shift: number; cols: number } {
  const rows = values.length;
  const cols = values[0].length;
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
  return { tableau, shift, cols };
}

/** Exact zero-sum solve by a simplex with Bland's rule; p1's mix is the reduced costs of the slack columns. */
export function solveMatrixGame(values: number[][]): MatrixSolution {
  if (values.length === 0 || values[0].length === 0) return { value: 0, p1Mix: [], p2Mix: [] };
  const { tableau, shift, cols } = optimalTableau(values);
  const { width } = tableau;
  const y = new Array<number>(cols).fill(0);
  tableau.basis.forEach((column, i) => { if (column < cols) y[column] = tableau.rows[i][width]; });
  const p1Mix = cleanMix(Array.from({ length: values.length }, (_, i) => tableau.cost[cols + i]));
  return { value: 1 / tableau.cost[width] - shift, p1Mix, p2Mix: cleanMix(y) };
}

/** Per row, how far its value against `mix` rises against the column player's kindest optimal mix (0 when none). */
export function kindGains(values: number[][], mix: number[]): number[] {
  const gains = values.map(() => 0);
  if (values.length === 0 || values[0].length === 0) return gains;
  const { tableau, shift, cols } = optimalTableau(values);
  const { width, cost, basis } = tableau;
  const frozen = cost.slice(0, width).map(entry => !(entry <= SOLVE_TOLERANCE));
  const basic = new Set(basis);
  if (!frozen.some((flag, j) => !flag && !basic.has(j))) return gains;
  const weight = 1 / cost[width];
  const value = weight - shift;
  values.forEach((row, r) => {
    const own = row.reduce((sum, cell, j) => sum + cell * (mix[j] ?? 0), 0);
    if (own >= value - SOLVE_TOLERANCE) return;
    const trial: Tableau = { rows: tableau.rows.map(line => [...line]), cost: new Array<number>(width + 1).fill(0), basis: [...basis], width };
    trial.cost[cols + r] = 1;
    const at = basis.indexOf(cols + r);
    if (at >= 0) for (let j = 0; j <= width; j++) trial.cost[j] -= trial.rows[at][j];
    pivotUntilOptimal(trial, frozen);
    const slack = trial.basis.indexOf(cols + r);
    const kind = value - weight * (slack >= 0 ? trial.rows[slack][width] : 0);
    if (kind - own > SOLVE_TOLERANCE) gains[r] = kind - own;
  });
  return gains;
}

/** An option's value against the opponent's mix, set to the game value within 1e-9 of it (noise is ~1e-15). */
export function snapToValue(optionValue: number, gameValue: number): number {
  return Math.abs(optionValue - gameValue) <= SOLVE_TOLERANCE ? gameValue : optionValue;
}
