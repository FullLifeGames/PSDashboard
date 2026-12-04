import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { EvalResult } from '@fulllifegames/eval-engine';
import { clearWorldPositions, registerWorldPositions, worldPositionsOf } from '../../../src/lib/eval/world-positions';

// The position strings are real serialized shapes: `patchSerializedItem` reads them.
vi.mock('../../../src/hooks/evaluation/sweep-types', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../src/hooks/evaluation/sweep-types')>()),
  matchOrPhantom: (result: EvalResult, side: 'p1' | 'p2') => result.perSide[side].find(entry => entry.choice.includes('played')) ?? result.perSide[side][1],
}));
const { probeSensitivity, verifyFlagged } = await import('../../../src/hooks/evaluation/sweep-verify');

const mon = (species: string, item: string) => ({ set: { species, item }, item: item.toLowerCase(), isActive: true });
const position = (...species: string[]) => JSON.stringify({ formatid: 'gen9customgame', sides: [{ pokemon: [] }, { pokemon: species.map(name => mon(name, 'Leftovers')) }] });
const itemOf = (serialized: string, species: string) =>
  (JSON.parse(serialized) as { sides: { pokemon: { set: { species: string; item: string } }[] }[] }).sides[1].pokemon.find(entry => entry.set.species === species)?.set.item;

const row = (choice: string, ev: number) => ({ choice, label: choice, worstCase: ev, expected: ev, ev, punishedBy: null });
const result: EvalResult = {
  score: 0, interval: 0, depthCompleted: 1,
  perSide: { p1: [row('move 1', 0.5), row('move 2', 0.1)], p2: [row('move 1', 0.0), row('move 2', -0.1)] },
};

const asked: string[] = [];
const env = () => ({
  params: { rules: { gen: 9 }, sensitivityTargetsFor: () => [{ species: 'Heatran', items: ['Air Balloon'] }] },
  clientRef: { current: { evalPair: vi.fn(async (serialized: string) => { asked.push(serialized); return 0.2; }) } },
}) as never;

beforeEach(() => { asked.length = 0; clearWorldPositions(); });
afterEach(() => clearWorldPositions());

describe('the item-sensitivity probe over the worlds', () => {
  test.each([['singles', 'Heatran'], ['doubles', 'Heatran']])('%s: the edited item is registered in every world that holds the body', async () => {
    const heaviest = position('Heatran', 'Kingambit');
    const lighter = position('Heatran', 'Ceruledge');
    const absent = position('Corviknight', 'Ceruledge');
    registerWorldPositions([{ position: heaviest, weight: 0.6 }, { position: lighter, weight: 0.3 }, { position: absent, weight: 0.1 }]);
    const out = await probeSensitivity(env(), async () => heaviest, result, null, { depth: 1, samples: 1, tera: false, ruleset: 'vgc' }, null);
    expect(out?.p1?.[0].species).toBe('Heatran');
    const patchedFirst = asked[0];
    expect(itemOf(patchedFirst, 'Heatran')).toBe('Air Balloon');
    const worlds = worldPositionsOf(patchedFirst)!;
    expect(worlds.map(entry => entry.weight)).toEqual([0.6, 0.3]);
    expect(itemOf(worlds[1].position, 'Heatran')).toBe('Air Balloon');
    expect(worldPositionsOf(heaviest)).not.toBeNull();
  });

  test('a position without worlds probes as before and registers nothing', async () => {
    const alone = position('Heatran', 'Kingambit');
    await probeSensitivity(env(), async () => alone, result, null, { depth: 1, samples: 1, tera: false, ruleset: 'vgc' }, null);
    expect(asked.length).toBeGreaterThan(0);
    expect(worldPositionsOf(asked[0])).toBeNull();
  });
});

describe('a played choice within the graded gap of the best starts no deep check', () => {
  const kind: EvalResult = {
    ...result,
    perSide: { ...result.perSide, p1: [row('move 1', 0.5), { ...row('move 2', 0.28), kindGain: 0.2 }] },
  };
  const settings = { depth: 1, samples: 1, tera: false, ruleset: 'vgc' } as never;

  test.each(['singles', 'doubles'])('%s: a choice 0.22 below the best at the solver mix and 0.02 below it at the kindest mix asks no worker', async () => {
    const alone = position('Heatran', 'Kingambit');
    expect(await verifyFlagged(env(), async () => alone, kind, null, settings)).toBeNull();
    expect(await probeSensitivity(env(), async () => alone, kind, null, settings, null)).toBeNull();
    expect(asked).toEqual([]);
  });
});

describe('the second look and the item probe measure against the optimal mix of the tied best choices', () => {
  const settings = { depth: 1, samples: 1, tera: false, ruleset: 'vgc' } as never;
  const shapes = {
    singles: { a: 'move a', b: 'move b', played: 'move played', opposing: 'move x', opposingPlayed: 'move y played' },
    doubles: {
      a: 'move a 1, move f 2', b: 'move b 1, move f 2', played: 'move played 1, move f 2',
      opposing: 'move x 1, move z 2', opposingPlayed: 'move y played 1, move z 2',
    },
  };
  type Shape = typeof shapes.singles;
  const pairs: string[] = [];
  const tiedEnv = (value: (p1: string, p2: string) => number) => ({
    params: { rules: { gen: 9 }, sensitivityTargetsFor: () => [{ species: 'Heatran', items: ['Air Balloon'] }] },
    clientRef: { current: { evalPair: vi.fn(async (_serialized: string, p1: string, p2: string) => { pairs.push(`${p1}|${p2}`); return value(p1, p2); }) } },
  }) as never;
  const tiedResult = (shape: Shape, order: 'ab' | 'ba', weights: [number, number], side: 'p1' | 'p2' = 'p1'): EvalResult => {
    const tied = (order === 'ab' ? [shape.a, shape.b] : [shape.b, shape.a]).map(choice => row(choice, 0.5));
    const rows = [...tied, row(shape.played, 0.1)];
    const quiet = [row(shape.opposing, 0), row(shape.opposingPlayed, 0)];
    const own = [shape.a, shape.b, shape.played];
    const other = [shape.opposing, shape.opposingPlayed];
    const mixes = { p1: [...weights, 0], p2: [0.5, 0.5] };
    const matrix = side === 'p1'
      ? { p1Labels: own, p2Labels: other, p1Choices: own, p2Choices: other, values: [], mixes }
      : { p1Labels: other, p2Labels: own, p1Choices: other, p2Choices: own, values: [], mixes: { p1: mixes.p2, p2: mixes.p1 } };
    return {
      score: 0, interval: 0, depthCompleted: 1, matrix,
      perSide: side === 'p1' ? { p1: rows, p2: quiet } : { p1: quiet, p2: rows },
    };
  };
  const deep = (shape: Shape, side: 'p1' | 'p2') => (p1: string, p2: string) => {
    const own = side === 'p1' ? p1 : p2;
    return own === shape.a ? 0.2 : own === shape.b ? 0.6 : 0.1;
  };
  const alone = position('Heatran', 'Kingambit');

  beforeEach(() => { pairs.length = 0; });

  describe.each(Object.entries(shapes))('%s', (_name, shape) => {
    test('the second look weights the tied best choices by the optimal mix and ignores their order', async () => {
      const first = await verifyFlagged(tiedEnv(deep(shape, 'p1')), async () => alone, tiedResult(shape, 'ab', [0.35, 0.65]), null, settings);
      const swapped = await verifyFlagged(tiedEnv(deep(shape, 'p1')), async () => alone, tiedResult(shape, 'ba', [0.35, 0.65]), null, settings);
      expect(first?.p1?.bestDeep).toBeCloseTo(0.35 * 0.2 + 0.65 * 0.6, 12);
      expect(swapped?.p1?.bestDeep).toBeCloseTo(first!.p1!.bestDeep, 12);
    });

    test('the same for the second side', async () => {
      const out = await verifyFlagged(tiedEnv(deep(shape, 'p2')), async () => alone, tiedResult(shape, 'ba', [0.35, 0.65], 'p2'), null, settings);
      expect(out?.p2?.bestDeep).toBeCloseTo(0.35 * 0.2 + 0.65 * 0.6, 12);
    });

    test('the item probe weights bestEv by the same mix', async () => {
      const out = await probeSensitivity(tiedEnv(deep(shape, 'p1')), async () => alone, tiedResult(shape, 'ba', [0.35, 0.65]), null, settings, null);
      expect(out?.p1?.[0].bestEv).toBeCloseTo(0.35 * 0.2 + 0.65 * 0.6, 12);
    });

    test('one best choice asks no extra pair; a tied choice without weight stays unasked', async () => {
      const single = tiedResult(shape, 'ab', [1, 0]);
      await verifyFlagged(tiedEnv(deep(shape, 'p1')), async () => alone, single, null, settings);
      expect(pairs.filter(pair => pair.endsWith(shape.opposingPlayed))).toHaveLength(2);
      expect(pairs).not.toContain(`${shape.b}|${shape.opposingPlayed}`);
    });

    test('tied choices without any weight leave the first row standing', async () => {
      const out = await verifyFlagged(tiedEnv(deep(shape, 'p1')), async () => alone, tiedResult(shape, 'ba', [0, 0]), null, settings);
      expect(out?.p1?.bestDeep).toBeCloseTo(0.6, 12);
    });
  });
});
