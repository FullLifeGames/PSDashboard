import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { mctsTreeSearch } from '../src/mcts';
import { mergeMctsTrees, rowCompletedCells, starvedSupportCells } from '../src/mcts-merge';
import { boundaryCheckCells, playedIndices, VERIFY_CELL_CAP } from '../src/verify-select';
import { cellKey } from '../src/rank';
import { createLocalTreeExecutor, searchTreesOrchestrated, type TreeExecutor } from '../src/tree-orchestrator';
import type { EvalCellJob, EvalCellValue, EvalSettings, MctsTreeStats } from '../src/types';
import type { PlayedAction } from '../src/played';


const position = (name: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/positions/${name}.json`, import.meta.url), 'utf-8')) as {
    serialized: string; tera?: EvalSettings['tera']; sleepClause?: boolean; keepPlayed?: EvalSettings['keepPlayed'];
  };

describe('the played row and column join the verify set', () => {
  const emptyResult = { score: 0, interval: 0, depthCompleted: 2, perSide: { p1: [], p2: [] } };
  const cell = (i: number, j: number, visits: number, mean: number) =>
    ({ key: cellKey(i, j), visits, total: mean * (visits + 1) - mean, value: mean, ended: false });
  const rows = [[0.5, 0.4], [0.1, 0.1], [0, 0], [-0.3, -0.3], [-0.6, -0.6]];
  const mk = (p1: string[], p2: string[]): MctsTreeStats => ({
    p1Options: p1.map(choice => ({ choice, label: choice })), p2Options: p2.map(choice => ({ choice, label: choice })),
    p1N: [40, 10, 10, 10, 10], p1W: [18, 1, 0, -3, -6], p2N: [40, 40], p2W: [0, 0],
    visits: 80, depth: 2, rootValue: 0, result: emptyResult, boundaryCells: [],
    cells: rows.flatMap((values, i) => values.map((mean, j) => cell(i, j, i === 4 && j === 0 ? 1 : 20, mean))),
  });

  for (const [shape, p1, p2] of [
    ['singles choices', ['move a', 'move b', 'move c', 'move d', 'move e'], ['move x', 'move y']],
    ['doubles combined choices', ['move a 1, move f 2', 'move b 1, move f 2', 'move c 1, move f 2', 'move d 1, move f 2', 'move e 1, move f 2'],
      ['move x 1, move z 2', 'move y 1, move z 2']],
  ] as const) {
    test(`the played row meets the support columns (${shape})`, () => {
      const trees = [mk([...p1], [...p2]), mk([...p1], [...p2]), mk([...p1], [...p2])];
      const merged = mergeMctsTrees(trees);
      const pairs = (jobs: EvalCellJob[]) => jobs.map(job => cellKey(job.i, job.j));
      expect(pairs(starvedSupportCells(trees, merged))).not.toContain(cellKey(4, 0));
      const focus = { played: { p1: 4 } };
      const jobs = rowCompletedCells(trees, merged, starvedSupportCells(trees, merged, focus), focus);
      expect(pairs(jobs)).toContain(cellKey(4, 0));
      expect(pairs(jobs)).not.toContain(cellKey(4, 1));
      expect(jobs.length).toBeLessThanOrEqual(VERIFY_CELL_CAP);
    });
  }
});

describe('played options from keepPlayed', () => {
  const move = (name: string, extra: Partial<PlayedAction> = {}): PlayedAction => ({ kind: 'move', name, ...extra } as PlayedAction);
  const ranked = (choices: [string, string, number][]) => choices.map(([choice, label, ev]) => ({ choice, label, ev, worstCase: ev, expected: ev, punishedBy: null }));

  test('singles: the played action, a move or a switch', () => {
    const result = {
      score: 0, interval: 0, depthCompleted: 1,
      perSide: {
        p1: ranked([['move scald', 'Scald', 0.2], ['move toxic', 'Toxic', 0.1]]),
        p2: ranked([['move earthquake', 'Earthquake', 0.3], ['switch 3', '→ Corviknight', -0.1]]),
      },
    };
    const trees = [{ p1Options: [{ choice: 'move scald', label: 'Scald' }, { choice: 'move toxic', label: 'Toxic' }], p2Options: [{ choice: 'move earthquake', label: 'Earthquake' }, { choice: 'switch 3', label: '→ Corviknight' }] }];
    expect(playedIndices(trees as never, result as never, { p1: move('Toxic'), p2: { kind: 'switch', name: 'Corv', species: 'Corviknight' } as PlayedAction }))
      .toEqual({ p1: 1, p2: 1 });
  });

  test('doubles: slots match the combined option; a hidden slot takes the charitable consistent one', () => {
    const p1 = [['move flareblitz 1, move roar 2', 'Flare Blitz→Solgaleo + Roar→Raging Bolt', 0.1], ['move flareblitz 1, move protect', 'Flare Blitz→Solgaleo + Protect', 0.3], ['move protect, move protect', 'Protect + Protect', 0]] as [string, string, number][];
    const result = { score: 0, interval: 0, depthCompleted: 1, perSide: { p1: ranked(p1), p2: [] } };
    const trees = [{ p1Options: p1.map(([choice, label]) => ({ choice, label })), p2Options: [] }];
    const flare = move('Flare Blitz', { targetLoc: 1 });
    expect(playedIndices(trees as never, result as never, { p1Slots: [flare, move('Roar', { targetLoc: 2 })] })).toEqual({ p1: 0 });
    expect(playedIndices(trees as never, result as never, { p1Slots: [flare, null] })).toEqual({ p1: 1 });
    expect(playedIndices(trees as never, result as never, undefined)).toEqual({});
  });
});

describe('doubles boundary cells come from the pair plan', () => {
  const settingsOf = (fixture: ReturnType<typeof position>): EvalSettings => ({
    depth: 1, samples: 1, mode: 'mcts', tera: fixture.tera ?? true, sleepClause: fixture.sleepClause, keepPlayed: fixture.keepPlayed ?? undefined,
  });

  test('a doubles tree ships no boundary list; a singles tree keeps its analytic one', { timeout: 120_000 }, () => {
    const doubles = position('gen9vgc2026regi-2629703929-t13');
    expect(mctsTreeSearch(doubles.serialized, settingsOf(doubles), 0).boundaryCells).toBeUndefined();
    const singles = position('smogtours-gen8ou-573756-t73');
    expect(mctsTreeSearch(singles.serialized, settingsOf(singles), 0).boundaryCells).toEqual(expect.any(Array));
  });

  test('the verify step asks the pair plan about doubles candidates the visits do not flag; singles has one round', { timeout: 300_000 }, async () => {
    const rounds = async (name: string) => {
      const fixture = position(name);
      const local = createLocalTreeExecutor(fixture.serialized);
      const calls: { jobs: EvalCellJob[]; blends: Set<number> }[] = [];
      const trees: MctsTreeStats[] = [];
      const executor: TreeExecutor = {
        ...local,
        tree: async (s, offset, onProgress) => { const tree = await local.tree(s, offset, onProgress); trees[offset] = tree; return tree; },
        evalCells: async (jobs, onDone) => {
          const values = await local.evalCells(jobs, onDone);
          calls.push({ jobs, blends: new Set(values.filter(value => value.blend).map(value => cellKey(value.i, value.j))) });
          return values;
        },
      };
      await searchTreesOrchestrated(executor, settingsOf(fixture));
      return { calls, trees };
    };
    const doubles = await rounds('gen9vgc2026regi-2629703929-t13');
    expect(doubles.calls.length).toBe(2);
    const [check, verify] = doubles.calls;
    for (const job of check.jobs) expect(job.deepen).toBeUndefined();
    for (const job of verify.jobs) expect(job.deepen).toBeDefined();
    expect(verify.jobs.length).toBeLessThanOrEqual(VERIFY_CELL_CAP);
    const merged = mergeMctsTrees(doubles.trees);
    const played = playedIndices(doubles.trees, merged, position('gen9vgc2026regi-2629703929-t13').keepPlayed);
    const checks = boundaryCheckCells(doubles.trees, merged, { played });
    const keyOf = (job: EvalCellJob) => cellKey(job.i, job.j);
    expect(check.jobs.map(keyOf)).toEqual(checks.map(keyOf));
    const starved = new Set(starvedSupportCells(doubles.trees, merged, { played, boundary: check.blends }).map(keyOf));
    for (const job of checks) {
      if (!check.blends.has(keyOf(job))) expect(starved.has(keyOf(job)), `${job.p1Choice} × ${job.p2Choice}`).toBe(false);
    }
    expect([...check.blends].some(key => starved.has(key))).toBe(true);
    const verified = new Set(verify.jobs.map(keyOf));
    for (const key of starved) expect(verified.has(key)).toBe(true);
    const singles = await rounds('smogtours-gen8ou-573756-t73');
    expect(singles.calls.length).toBe(1);
  });
});

describe('later verify rounds price the cells that decide a played choice behind the best', () => {
  const emptyResult = { score: 0, interval: 0, depthCompleted: 2, perSide: { p1: [], p2: [] } };
  const steps = [0.4, 0.3, 0.2, 0.1, 0, -0.1, -0.2];
  const WELL_VISITED = 50;
  const cell = (i: number, j: number, mean: number, visits: number) =>
    ({ key: cellKey(i, j), visits, total: mean * visits, value: mean, ended: false });
  const treeOf = (rows: number[], p1: (i: number) => string, p2: string[], rich: number[]): MctsTreeStats => ({
    p1Options: rows.map((_, i) => ({ choice: p1(i), label: p1(i) })), p2Options: p2.map(choice => ({ choice, label: choice })),
    p1N: rows.map(() => 10), p1W: rows.map(value => value * 10), p2N: p2.map(() => 10), p2W: p2.map(() => 0),
    visits: 60, depth: 2, rootValue: 0, result: emptyResult, boundaryCells: [],
    cells: rows.flatMap((mean, i) => p2.map((_, j) => cell(i, j, mean, rich.includes(i) ? WELL_VISITED : 1))),
  });
  const shapes = {
    singles: { p1: (i: number) => `move ${'abcdefg'[i]}`, p2: (j: number) => `move ${'vwxyz'[j]}` },
    doubles: { p1: (i: number) => `move ${'abcdefg'[i]} 1, move h 2`, p2: (j: number) => `move ${'vwxyz'[j]} 1, move k 2` },
  };
  const move = (name: string, targetLoc?: number): PlayedAction => ({ kind: 'move', name, targetLoc }) as PlayedAction;
  const keepPlayedOf = (shape: keyof typeof shapes, row: number): EvalSettings['keepPlayed'] =>
    shape === 'singles' ? { p1: move('abcdefg'[row]) } : { p1Slots: [move('abcdefg'[row], 1), move('h', 2)] };

  interface Hooks { answers?: number; lowered?: number[]; played?: number; rich?: number[]; throwAt?: number; stopAfter?: number }
  const run = async (shape: keyof typeof shapes, rows: number[], hooks: Hooks = {}) => {
    const { p1, p2 } = shapes[shape];
    const answers = Array.from({ length: hooks.answers ?? 2 }, (_, j) => p2(j));
    const trees = [0, 1, 2].map(() => treeOf(rows, p1, answers, hooks.rich ?? []));
    const calls: EvalCellJob[][] = [];
    const executor: TreeExecutor = {
      ...createLocalTreeExecutor('unused'),
      rootPools: undefined, rootList: undefined,
      tree: async (_s, offset) => trees[offset % trees.length],
      evalCells: async jobs => {
        calls.push(jobs);
        if (calls.length === hooks.throwAt) throw new Error('replay failed');
        return jobs.map((job): EvalCellValue => ({ i: job.i, j: job.j, value: hooks.lowered?.includes(job.i) ? -0.9 : rows[job.i], ended: false }));
      },
    };
    const callbacks = hooks.stopAfter === undefined ? undefined : { shouldStop: () => calls.length >= hooks.stopAfter! };
    const keepPlayed = hooks.played === undefined ? undefined : keepPlayedOf(shape, hooks.played);
    const result = await searchTreesOrchestrated(executor, { depth: 1, samples: 1, mode: 'mcts', tera: false, prove: false, keepPlayed }, callbacks);
    return { calls, verified: (row: number) => result.matrix!.cells![row].map(entry => entry.verified) };
  };
  const keys = (jobs: EvalCellJob[]) => jobs.map(job => cellKey(job.i, job.j));
  const rowsOf = (jobs: EvalCellJob[]) => new Set(jobs.map(job => job.i));

  for (const shape of ['singles', 'doubles'] as const) {
    test(`a played row behind the best gets its well-visited cells priced (${shape})`, async () => {
      const { calls, verified } = await run(shape, steps.slice(0, 5), { played: 2, rich: [2] });
      expect(calls.length).toBe(2);
      expect(rowsOf(calls[0])).not.toContain(2);
      expect(keys(calls[1])).toEqual([cellKey(2, 0), cellKey(2, 1)]);
      expect(verified(2)).toEqual([true, true]);
    });

    test(`a board without a suspect cell still prices the played row and the best row (${shape})`, async () => {
      const { calls, verified } = await run(shape, steps.slice(0, 5), { played: 2, rich: [0, 1, 2, 3, 4] });
      expect(calls.length).toBe(1);
      expect(keys(calls[0]).toSorted((a, b) => a - b)).toEqual([cellKey(0, 0), cellKey(0, 1), cellKey(2, 0), cellKey(2, 1)]);
      expect(verified(1)).toEqual([false, false]);
    });

    test(`a played choice that ends level with the best starts no second round (${shape})`, async () => {
      const { calls } = await run(shape, steps.slice(0, 5), { lowered: [0, 1, 2], played: 3 });
      expect(calls.length).toBe(1);
      expect(rowsOf(calls[0])).not.toContain(4);
    });

    test(`no played choice starts one round (${shape})`, async () => {
      const { calls } = await run(shape, steps.slice(0, 5), { lowered: [0, 1, 2] });
      expect(calls.length).toBe(1);
    });

    test(`all rounds together price at most the cap, no cell twice (${shape})`, async () => {
      const { calls } = await run(shape, steps, { played: 6, rich: [6] });
      const all = keys(calls.flat());
      expect(calls.length).toBeGreaterThan(1);
      expect(all.length).toBeLessThanOrEqual(VERIFY_CELL_CAP);
      expect(new Set(all).size).toBe(all.length);
    });

    test(`a full first round leaves the played row its own cells (${shape})`, async () => {
      const { calls, verified } = await run(shape, steps.slice(0, 5), { answers: 5, played: 4, rich: [4] });
      expect(calls[0].length).toBe(VERIFY_CELL_CAP);
      expect(rowsOf(calls[0])).not.toContain(4);
      expect(calls[1].length).toBeLessThanOrEqual(6);
      expect(verified(4)).toEqual([true, true, true, true, true]);
      expect(calls.slice(1).flat().length).toBeLessThanOrEqual(6);
    });

    test(`a played choice 0.07 behind gets its cells priced, one 0.04 behind does not (${shape})`, async () => {
      const behind = await run(shape, [0.4, 0.33, 0.2, 0.1], { played: 1, rich: [0, 1, 2, 3] });
      expect(behind.verified(1)).toEqual([true, true]);
      const close = await run(shape, [0.4, 0.36, 0.2, 0.1], { played: 1, rich: [0, 1, 2, 3] });
      expect(close.calls).toEqual([]);
    });

    test(`a later round that throws or stops keeps the first round's result (${shape})`, async () => {
      const thrown = await run(shape, steps.slice(0, 5), { played: 2, rich: [2], throwAt: 2 });
      expect(thrown.calls.length).toBe(2);
      expect([thrown.verified(0), thrown.verified(2)]).toEqual([[true, true], [false, false]]);
      const stopped = await run(shape, steps.slice(0, 5), { played: 2, rich: [2], stopAfter: 1 });
      expect(stopped.calls.length).toBe(1);
    });
  }
});
