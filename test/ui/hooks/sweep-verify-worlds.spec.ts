import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { analyzeTurn, createLocalExecutor, type EvalResult, type PlayedTurn } from '@fulllifegames/eval-engine';
import { formatRules } from '@fulllifegames/replay-core';
import { playedOutcomeSettings, type AppEvalSettings } from '../../../src/lib/eval/worker-client';
import { loadReplayMods } from '../../../src/lib/replay-mods';
import { clearWorldPositions, registerWorldPositions, worldPositionsOf } from '../../../src/lib/eval/world-positions';

// The position strings are real serialized shapes: `patchSerializedItem` reads them.
const played = vi.hoisted(() => ({ index: 1 as number | null }));
vi.mock('../../../src/hooks/evaluation/sweep-types', async importOriginal => {
  const original = await importOriginal<typeof import('../../../src/hooks/evaluation/sweep-types')>();
  const matchOrPhantom: typeof original.matchOrPhantom = (result, side, ...turn) =>
    (played.index === null ? original.matchOrPhantom(result, side, ...turn) : result.perSide[side][played.index]);
  return { ...original, matchOrPhantom };
});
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
const pairs: [string, string, string][] = [];
const env = (valueOf: (serialized: string, p1: string, p2: string) => number = () => 0.2) => ({
  params: { rules: { gen: 9 }, sensitivityTargetsFor: async () => [{ species: 'Heatran', items: ['Air Balloon'] }] },
  clientRef: {
    current: {
      evalPair: vi.fn(async (serialized: string, p1: string, p2: string) => { asked.push(serialized); pairs.push([serialized, p1, p2]); return valueOf(serialized, p1, p2); }),
    },
  },
}) as never;

beforeEach(() => { asked.length = 0; pairs.length = 0; played.index = 1; clearWorldPositions(); });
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

describe('the deep pass and the probes price the grading reference', () => {
  const settings = { depth: 1, samples: 1, tera: false, ruleset: 'vgc' } as const;
  const act = { kind: 'move', name: 'Protect', tera: false, targetLoc: null } as const;
  const fellMark = { before: [], speedMoved: false, activations: [] };
  const doublesTurn = { p1: null, p2: null, p1Slots: [null, act], p2Slots: [act, act], fell: { p1: [fellMark, null] } } as unknown as PlayedTurn;
  const doubles = (referenceEv: number): EvalResult => ({
    score: 0, interval: 0, depthCompleted: 1,
    perSide: {
      p1: [row('switch 3, move 1', 0.6), row('move 2, move 3', referenceEv), row('move 2, move 1', 0.1)],
      p2: [row('move 1, move 2', 0.1), row('move 1, move 3', 0.05), row('move 1, move 1', 0)],
    },
  });
  const singles: EvalResult = {
    score: 0, interval: 0, depthCompleted: 1,
    perSide: { p1: [row('move 1', 0.6), row('move 2', 0.1)], p2: [row('move 1', 0), row('move 2', -0.1)] },
  };

  test('doubles: a slot without a choice is verified against the reference row, not the top row', async () => {
    played.index = 2;
    const verification = await verifyFlagged(env(), async () => 'serialized', doubles(0.5), doublesTurn, settings);
    expect(verification?.p1).toBeDefined();
    expect(verification?.p2).toBeUndefined();
    expect(pairs.map(([, p1, p2]) => `${p1} | ${p2}`)).toEqual(['move 2, move 1 | move 1, move 1', 'move 2, move 3 | move 1, move 1']);
  });

  test('doubles: a top row that outscores the played row does not flag a side whose reference stands within the threshold', async () => {
    played.index = 2;
    expect(await verifyFlagged(env(), async () => 'serialized', doubles(0.2), doublesTurn, settings)).toBeNull();
    expect(pairs).toEqual([]);
  });

  test('singles: the top row is still the one verified', async () => {
    const verification = await verifyFlagged(env(), async () => 'serialized', singles, null, settings);
    expect(verification?.p1).toBeDefined();
    expect(pairs.map(([, p1, p2]) => `${p1} | ${p2}`)).toEqual(['move 2 | move 2', 'move 1 | move 2']);
  });

  test('doubles: the probe prices the reference row of the flagged side', async () => {
    played.index = 2;
    const position1 = position('Heatran');
    const out = await probeSensitivity(env(), async () => position1, doubles(0.5), doublesTurn, settings, null);
    expect(out?.p1?.length).toBe(1);
    expect(pairs.map(([, p1]) => p1)).toEqual(['move 2, move 1', 'move 2, move 3']);
  });

  test('doubles: the probe reads the opposing side\'s own reference row for the bench body it may switch in', async () => {
    played.index = 2;
    const result = doubles(0.5);
    result.perSide.p2 = [
      { ...row('move 1, move 2', 0.1), label: 'Surf + Earth Power' },
      { ...row('switch 3, move 3', 0.05), label: '→ Heatran' },
      { ...row('move 1, move 3', 0), label: 'Surf + Protect' },
    ];
    const bench = JSON.stringify({ formatid: 'gen9customgame', sides: [{ pokemon: [] }, { pokemon: [{ set: { species: 'Heatran', item: 'Leftovers' }, item: 'leftovers', isActive: false }] }] });
    const turn = { ...doublesTurn, p2Slots: [act, null], fell: { p1: [fellMark, null], p2: [null, fellMark] } } as unknown as PlayedTurn;
    const out = await probeSensitivity(env(), async () => bench, result, turn, settings, null);
    expect(out?.p1?.[0].species).toBe('Heatran');
  });

  test('singles: the probe prices the top row', async () => {
    const out = await probeSensitivity(env(), async () => position('Heatran'), singles, null, settings, null);
    expect(out?.p1?.length).toBe(1);
    expect(pairs.map(([, p1]) => p1)).toEqual(['move 2', 'move 1']);
  });
});

describe('every tied best row is priced, the highest value per world kept', () => {
  const settings = { depth: 1, samples: 1, tera: false, ruleset: 'vgc' } as const;
  const act = { kind: 'move', name: 'Protect', tera: false, targetLoc: null } as const;
  const fellMark = { before: [], speedMoved: false, activations: [] };
  const standInTurn = { p1: null, p2: null, p1Slots: [null, act], p2Slots: [act, act], fell: { p1: [fellMark, null] } } as unknown as PlayedTurn;
  const singles: EvalResult = {
    score: 0, interval: 0, depthCompleted: 1,
    perSide: {
      p1: [row('move 1', 0.6), row('move 2', 0.59), row('move 3', 0.1)],
      p2: [row('move 1', 0), row('move 2', -0.1), row('move 3', -0.2)],
    },
  };
  const doubles: EvalResult = {
    score: 0, interval: 0, depthCompleted: 1,
    perSide: {
      p1: [row('switch 3, move 1', 0.6), row('move 2, move 3', 0.5), row('move 2, move 4', 0.49), row('move 2, move 1', 0.1)],
      p2: [row('move 1, move 2', 0.1), row('move 1, move 3', 0.05), row('move 1, move 4', 0.02), row('move 1, move 1', 0)],
    },
  };
  const underBalloon = (values: Record<string, number>) => (serialized: string, p1: string) =>
    itemOf(serialized, 'Heatran') === 'Air Balloon' ? values[p1] : 0.2;

  test('singles: the probe keeps the tied row that holds under the probed item', async () => {
    played.index = 2;
    const out = await probeSensitivity(env(underBalloon({ 'move 1': -0.2, 'move 2': 0.5, 'move 3': 0.2 })), async () => position('Heatran'), singles, null, settings, null);
    expect(out?.p1?.map(probe => probe.bestEv)).toEqual([0.5]);
    expect(pairs.map(([, p1]) => p1).sort()).toEqual(['move 1', 'move 2', 'move 3']);
  });

  test('doubles: the probe keeps the tied row that holds when the stand-in slot is fixed', async () => {
    played.index = 3;
    const out = await probeSensitivity(env(underBalloon({ 'move 2, move 3': -0.2, 'move 2, move 4': 0.5, 'move 2, move 1': 0.2 })), async () => position('Heatran'), doubles, standInTurn, settings, null);
    expect(out?.p1?.map(probe => probe.bestEv)).toEqual([0.5]);
    expect(pairs.map(([, p1]) => p1)).not.toContain('switch 3, move 1');
  });

  test.each([
    ['holds the grade when the item sinks the tied rows', 0.2, 0.5],
    ['stays out when it led against this reply without the item too', 1, -0.2],
  ])('doubles: the row behind the tie %s', async (_title, before, bestEv) => {
    played.index = 4;
    const [best, tied, ...others] = doubles.perSide.p1.slice(1);
    const behind: EvalResult = { ...doubles, perSide: { p1: [doubles.perSide.p1[0], best, tied, row('move 2, move 5', 0.4), ...others], p2: [...doubles.perSide.p2, row('move 1, move 5', 0)] } };
    const values: Record<string, number> = { 'move 2, move 3': -0.2, 'move 2, move 4': -0.3, 'move 2, move 5': 0.5, 'move 2, move 1': 0 };
    const out = await probeSensitivity(env((serialized, p1) => (itemOf(serialized, 'Heatran') === 'Air Balloon' ? values[p1] : p1 === 'move 2, move 5' ? before : 0.2)),
      async () => position('Heatran'), behind, standInTurn, settings, null);
    expect(out?.p1?.map(probe => probe.bestEv)).toEqual([bestEv]);
  });

  test('singles: the verify round keeps the highest deep value of the tied rows', async () => {
    played.index = 2;
    const verification = await verifyFlagged(env((_, p1) => (p1 === 'move 1' ? -0.1 : p1 === 'move 2' ? 0.4 : 0)), async () => 'serialized', singles, null, settings);
    expect(verification?.p1?.bestDeep).toBe(0.4);
  });

  test('doubles: the verify round keeps the highest deep value of the tied rows', async () => {
    played.index = 3;
    const verification = await verifyFlagged(env((_, p1) => (p1 === 'move 2, move 3' ? -0.1 : p1 === 'move 2, move 4' ? 0.4 : 0)), async () => 'serialized', doubles, standInTurn, settings);
    expect(verification?.p1?.bestDeep).toBe(0.4);
  });

  test('singles: the best row of the second side is the lowest value', async () => {
    played.index = 2;
    const flipped: EvalResult = { ...singles, perSide: { p1: singles.perSide.p2, p2: singles.perSide.p1 } };
    const verification = await verifyFlagged(env((_, __, p2) => (p2 === 'move 1' ? 0.1 : p2 === 'move 2' ? -0.4 : 0)), async () => 'serialized', flipped, null, settings);
    expect(verification?.p2?.bestDeep).toBe(-0.4);
  });
});

interface Scene { serialized: string; settings: AppEvalSettings; played: PlayedTurn; result: EvalResult }
const sceneOf = (name: string) => JSON.parse(readFileSync(`packages/eval-engine/test/fixtures/positions/${name}.json`, 'utf-8')) as Scene;

async function enginePrice(serialized: string, p1Choice: string, p2Choice: string, settings: AppEvalSettings): Promise<number> {
  const executor = createLocalExecutor(serialized, settings.ruleset);
  const job = { i: 0, j: 0, p1Choice, p2Choice };
  const deeper = playedOutcomeSettings(settings);
  return deeper
    ? (await executor.subSearch!({ ...job, settings: deeper })).score
    : (await executor.evalCells([{ ...job, samples: 1 }]))[0].value;
}

async function sceneEnv(scene: Scene, species: string, item: string) {
  const { formatid } = JSON.parse(scene.serialized) as { formatid: string };
  await loadReplayMods({ log: '', formatid });
  const evalPair = vi.fn(enginePrice);
  return {
    evalPair,
    env: { params: { rules: formatRules(formatid), sensitivityTargetsFor: async () => [{ species, items: [item] }] }, clientRef: { current: { evalPair } } } as never,
  };
}

describe('an item takes a grade only by what it changes', () => {
  const singles = ['smogtours-gen6ou-655336-t9', 'p2', 'Dragonite'] as const;
  const doubles = ['gen9championsvgc2026regmc-2695803506-t3', 'p1', 'Kingambit'] as const;

  test.each([
    ['singles: the row behind the tie holds the grade once the item sinks the best row', ...singles, 'Weakness Policy', 'mistake'],
    ['singles: an item that lifts the played row removes the grade', ...singles, 'Eject Button', undefined],
    ['doubles: a resist berry nobody touches keeps the grade', ...doubles, 'Chople Berry', 'mistake'],
    ['doubles: an item that sinks every better row removes the grade', ...doubles, 'Lum Berry', undefined],
  ] as const)('%s', { timeout: 120_000 }, async (_title, name, side, species, item, tier) => {
    played.index = null;
    const scene = sceneOf(name);
    const { env: probed } = await sceneEnv(scene, species, item);
    const sensitivity = await probeSensitivity(probed, async () => scene.serialized, scene.result, scene.played, scene.settings, null);
    const probe = sensitivity?.[side]?.[0];
    expect(probe?.item).toBe(item);
    const graded = analyzeTurn({ turn: 1, result: scene.result, played: scene.played, playedOutcome: null, scoreBefore: 0, scoreAfter: null, sensitivity });
    expect(graded[side].tier).toBe(tier);
    expect(graded[side].sensitivity?.species).toBe(tier ? undefined : species);
  });
});

describe('the second look at a reply the log hides', () => {
  test('singles: of two tied replies the one kinder to the graded player sets the grade', { timeout: 120_000 }, async () => {
    played.index = null;
    const scene = sceneOf('smogtours-gen8ou-573756-t76');
    const { env: probed, evalPair } = await sceneEnv(scene, 'Landorus-Therian', 'Leftovers');
    const verified = await verifyFlagged(probed, async () => scene.serialized, scene.result, scene.played, scene.settings);
    expect(evalPair.mock.calls.map(([, p1, p2]) => `${p1} | ${p2}`).sort()).toEqual([
      'move dragondance | move earthquake', 'move dragondance | move uturn', 'move freezedry | move earthquake', 'move freezedry | move uturn',
    ]);
    const graded = analyzeTurn({ turn: 1, result: scene.result, played: scene.played, playedOutcome: null, scoreBefore: 0, scoreAfter: null, verified });
    expect(graded.p1.tier).toBe('inaccuracy');
  });

  test.each(['p1', 'p2'] as const)('doubles: a look at %s asks the replies that differ in the hidden slot alone', async side => {
    played.index = null;
    const foe = side === 'p1' ? 'p2' : 'p1';
    const click = (name: string) => ({ kind: 'move', name, tera: false, targetLoc: null });
    const turn = {
      p1: null, p2: null, [`${side}Slots`]: [click('Splash'), click('Protect')], [`${foe}Slots`]: [click('Protect'), null],
      fell: { [foe]: [null, { before: [], speedMoved: false, activations: [] }] },
    } as unknown as PlayedTurn;
    const own = [row('move surf, move protect', 0.5), row('move splash, move protect', 0.1)];
    const replies = [
      row('move protect, move surf', 0.1), row('move snarl, move recover', 0.1), row('move protect, move recover terastallize', 0.1),
      row('move protect, move recover', 0.09), row('move protect, move toxic', 0.02),
    ];
    const hidden = { score: 0, interval: 0, depthCompleted: 1, perSide: { [side]: own, [foe]: replies } } as unknown as EvalResult;
    const sign = side === 'p1' ? 1 : -1;
    const verified = await verifyFlagged(env((_, p1, p2) => {
      const [chosen, reply] = side === 'p1' ? [p1, p2] : [p2, p1];
      return chosen === 'move splash, move protect' ? 0 : sign * (reply === 'move protect, move surf' ? 0.5 : 0.1);
    }), async () => 'serialized', hidden, turn, { depth: 1, samples: 1, tera: false, ruleset: 'vgc' });
    expect(new Set(pairs.map(pair => pair[side === 'p1' ? 2 : 1]))).toEqual(new Set(['move protect, move surf', 'move protect, move recover']));
    expect(verified).toEqual({ [side]: { playedDeep: 0, bestDeep: sign * 0.1 } });
  });
});
