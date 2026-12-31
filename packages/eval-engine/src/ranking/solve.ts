const EQUILIBRIUM_ITERATIONS = 4000;

export interface MatrixSolution {
  value: number;
  p1Mix: number[];
  p2Mix: number[];
}

function mixFromRegret(regret: number[], mix: Float64Array): void {
  let total = 0;
  for (const r of regret) total += Math.max(0, r);
  for (let i = 0; i < mix.length; i++) mix[i] = total <= 0 ? 1 / mix.length : Math.max(0, regret[i]) / total;
}

function fillEvs(values: number[][], mix1: Float64Array, mix2: Float64Array, rowEv: Float64Array, colEv: Float64Array): number {
  colEv.fill(0);
  let v = 0;
  for (let i = 0; i < mix1.length; i++) {
    const row = values[i];
    const own = mix1[i];
    let ev = 0;
    for (let j = 0; j < mix2.length; j++) {
      ev += row[j] * mix2[j];
      colEv[j] += row[j] * own;
    }
    rowEv[i] = ev;
    v += ev * own;
  }
  return v;
}

/** Regret matching (Hart & Mas-Colell): only the average strategies converge to Nash, so only they return. */
export function solveMatrixGame(values: number[][]): MatrixSolution {
  const rows = values.length;
  const cols = rows > 0 ? values[0].length : 0;
  if (rows === 0 || cols === 0) return { value: 0, p1Mix: [], p2Mix: [] };

  const regret1 = new Array<number>(rows).fill(0);
  const regret2 = new Array<number>(cols).fill(0);
  const sum1 = new Array<number>(rows).fill(0);
  const sum2 = new Array<number>(cols).fill(0);

  const mix1 = new Float64Array(rows);
  const mix2 = new Float64Array(cols);
  const rowEv = new Float64Array(rows);
  const colEv = new Float64Array(cols);

  for (let t = 0; t < EQUILIBRIUM_ITERATIONS; t++) {
    mixFromRegret(regret1, mix1);
    mixFromRegret(regret2, mix2);
    for (let i = 0; i < rows; i++) sum1[i] += mix1[i];
    for (let j = 0; j < cols; j++) sum2[j] += mix2[j];

    const v = fillEvs(values, mix1, mix2, rowEv, colEv);
    for (let i = 0; i < rows; i++) regret1[i] += rowEv[i] - v;
    for (let j = 0; j < cols; j++) regret2[j] += v - colEv[j];
  }

  const normalize = (sums: number[]): number[] => {
    const total = sums.reduce((sum, entry) => sum + entry, 0);
    return sums.map(entry => entry / total);
  };
  const p1Mix = normalize(sum1);
  const p2Mix = normalize(sum2);
  let value = 0;
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) value += values[i][j] * p1Mix[i] * p2Mix[j];
  }
  return { value, p1Mix, p2Mix };
}
