import { describe, expect, test, vi } from 'vitest';
import { ForcedWinProver, PROVER_BUDGET, proveForcedWin } from '../src/endgame/prover';
import { createRootPosition } from '../src/forward-model';
import { searchOptions } from '../src/search/options';
import { forcedWinInput } from '../src/search/forced-win-apply';
import { strongerStep, WITNESS_SHARE } from '../src/endgame/win-paths/stronger';
import { WinMeter } from '../src/endgame/win-paths/budget';
import type { WinPathsRequest } from '../src/endgame/win-paths/types';
import { mon, playLine, REQUEST, serializedBoard, won, type Board, playLineOn } from './win-paths-support';
import { readFileSync } from 'node:fs';
import type { ReplayData } from '@fulllifegames/replay-core';
import { loadSimMods } from '../src/forward/sim-mods';
import { serializeLiveBattle } from '../src/serialize';
import { searchPosition } from '../src/search/position';
import { forcedWinFor } from '../src/search/forced-win';
import type { ForcedWinInput } from '../src/types';
import { reconstruct } from './arrival-turn';


const FOURTH: Board = {
  format: 'gen9customgame',
  p1: [mon('Pikachu', ['Splash', 'Growl', 'Harden', 'Seismic Toss'])],
  p2: [mon('Snorlax', ['Tackle'])],
  prepare: battle => { battle.sides[0].pokemon[0].hp = 1; battle.sides[1].pokemon[0].hp = 30; },
};
const RANKING = ['move splash', 'move growl', 'move harden', 'move seismictoss'];

// The second Snorlax takes the sure strike away (only a last standing body gets it), so the ranking decides again.
const FOURTH_WITH_BENCH: Board = {
  format: 'gen9customgame',
  p1: [mon('Pikachu', ['Splash', 'Growl', 'Harden', 'Seismic Toss'])],
  p2: [mon('Snorlax', ['Tackle']), mon('Snorlax', ['Tackle'])],
  prepare: battle => { battle.sides[0].pokemon[0].hp = 1; battle.sides[1].pokemon[0].hp = 30; battle.sides[1].pokemon[1].hp = 30; },
};

const COIN: Board = {
  format: 'gen9customgame',
  p1: [mon('Snorlax', ['High Jump Kick'])],
  p2: [mon('Pikachu', ['Hydro Pump'])],
  prepare: battle => { battle.sides[0].pokemon[0].hp = 1; battle.sides[1].pokemon[0].hp = 1; },
};

function cellsOfFirst(serialized: string, side: 'p1' | 'p2', first: string, depth: number): number {
  const root = createRootPosition(serialized);
  const own = searchOptions(root, side, { tera: false }).find(option => option.choice === first)!;
  const prover = new ForcedWinProver(side, { tera: false }, { states: 1000, cells: 1000, depth }, { states: 0, cells: 0 }, { floor: 0, plan: true });
  prover.candidateProof(root, own);
  return prover.cells;
}

const proof = (serialized: string, rootOrder: string[]) => proveForcedWin(serialized, { side: 'p1', rootOrder, tera: false });

describe('a stronger play, singles', () => {
  test('a winner the ranking lists fourth is found: the production prover tries three', async () => {
    const { serialized } = await serializedBoard(FOURTH_WITH_BENCH);
    expect(proof(serialized, RANKING).mass, 'today: the first three candidates never win').toBe(0);
    const step = strongerStep(serialized, REQUEST('p1', { rootOrder: RANKING, played: 'move splash' }));
    expect(step.status).toBe('found');
    expect(step.chance).toBe(1);
    expect(step.played).toBe(0);
    expect(step.line?.choice).toBe('move seismictoss');
  }, 120_000);

  test('the played choice that is already the best leaves nothing stronger', async () => {
    const { serialized } = await serializedBoard(FOURTH);
    const step = strongerStep(serialized, REQUEST('p1', { rootOrder: RANKING, played: 'move seismictoss' }));
    expect(step.status).toBe('none');
    expect(step.played).toBe(1);
    expect(step.chance).toBe(1);
  }, 120_000);

  test('a stand-in for a choice the log does not show is named with its line when it is the best', async () => {
    const { serialized } = await serializedBoard(FOURTH);
    const step = strongerStep(serialized, REQUEST('p1', { rootOrder: RANKING, played: 'move seismictoss', playedStandsIn: true }));
    expect(step).toMatchObject({ status: 'found', chance: 1, played: 1 });
    expect(step.line!.choice).toBe('move seismictoss');
  }, 120_000);

  test('proof mode keeps the line when the played choice is the winner', async () => {
    const { serialized } = await serializedBoard(FOURTH);
    const step = strongerStep(serialized, REQUEST('p1', { rootOrder: RANKING, played: 'move seismictoss', proof: {} }));
    expect(step.status).toBe('found');
    expect(step.played).toBe(1);
    expect(step.chance).toBe(1);
    expect(step.line!.choice).toBe('move seismictoss');
    for (const seed of ['1,2,3,4', '905,17,333,4096']) expect(won(await playLine(FOURTH, step.line!, seed), 'p1')).toBe(true);
  }, 120_000);

  test('a best choice under one half reads its mass: today the prover reads 0 below the floor', async () => {
    const { serialized } = await serializedBoard(COIN);
    expect(proof(serialized, ['move highjumpkick']).mass, 'today: a mass below one half reads 0').toBe(0);
    const step = strongerStep(serialized, REQUEST('p1', { rootOrder: ['move highjumpkick'] }));
    expect(step.status).toBe('found');
    expect(step.chance).toBeGreaterThanOrEqual(0.2 * 0.9 - 1e-9);
    expect(step.chance).toBeLessThan(0.2);
    expect(step.played).toBeUndefined();
  }, 120_000);

  test('the line follows the proof and plays to the win under two seeds', async () => {
    for (const board of [FOURTH, FOURTH_WITH_BENCH, COIN]) {
      const { serialized } = await serializedBoard(board);
      const step = strongerStep(serialized, REQUEST('p1', { rootOrder: board === COIN ? ['move highjumpkick'] : RANKING }));
      expect(step.status).toBe('found');
      expect(step.line, 'the proof comes with a line').toBeDefined();
      for (const seed of ['1,2,3,4', '905,17,333,4096']) expect(won(await playLine(board, step.line!, seed), 'p1')).toBe(true);
    }
  }, 120_000);

  test('a played choice whose proof the budget cut reports no mass', async () => {
    const { serialized } = await serializedBoard(FOURTH_WITH_BENCH);
    const order = ['move seismictoss', 'move splash', 'move growl', 'move harden'];
    const whole = strongerStep(serialized, REQUEST('p1', { rootOrder: order, played: 'move splash' }));
    expect(whole.played, 'with the whole budget the second proof ends and reads 0').toBe(0);
    const cells = cellsOfFirst(serialized, 'p1', 'move seismictoss', 3);
    const cut = strongerStep(serialized, REQUEST('p1', { rootOrder: order, played: 'move splash', budget: { cells } }));
    expect(cut.chance, 'the first proof ended inside the budget').toBe(1);
    expect(cut.played, 'the cap cut the played choice: no mass, not 0').toBeUndefined();
  }, 120_000);

  test('a budget the proof cannot finish in stops it', async () => {
    const { serialized } = await serializedBoard(FOURTH);
    const step = strongerStep(serialized, REQUEST('p1', { rootOrder: RANKING, budget: { cells: 1 } }));
    expect(step.status).toBe('stopped');
    expect(step.spent.cells).toBeGreaterThanOrEqual(0);
  }, 120_000);

  test('the witness line is there under a turn cap of 1', async () => {
    const { serialized } = await serializedBoard(FOURTH);
    const step = strongerStep(serialized, REQUEST('p1', { rootOrder: RANKING, budget: { turns: 1 } }));
    expect(step.status).toBe('found');
    expect(step.line!.choice).toBe('move seismictoss');
  }, 120_000);
});

describe('a stronger play, doubles', () => {
  // No Protect on this board: in doubles the prover reads a repeated Protect as unpriced and proves too little.
  const DOUBLES: Board = {
    format: 'gen9doublescustomgame',
    p1: [mon('Pikachu', ['Splash', 'Earthquake']), mon('Pidgeot', ['Splash'])],
    p2: [mon('Pikachu', ['Splash', 'Growl']), mon('Pikachu', ['Splash', 'Growl'])],
    prepare: battle => { battle.sides[1].pokemon[0].hp = 1; battle.sides[1].pokemon[1].hp = 1; },
  };

  test('the witness line is there under a turn cap of 1', async () => {
    const { serialized } = await serializedBoard(DOUBLES);
    const step = strongerStep(serialized, REQUEST('p1', { budget: { turns: 1 } }));
    expect(step.status).toBe('found');
    expect(step.line).toBeDefined();
  }, 120_000);

  test('against every legal reply: the played pair already wins, so no stronger play is found, and a stand-in pair is named', async () => {
    const { serialized } = await serializedBoard(DOUBLES);
    const order = ['move splash, move splash', 'move earthquake, move splash'];
    expect(proof(serialized, order).mass, 'the production prover sees the same win').toBe(1);
    const step = strongerStep(serialized, REQUEST('p1', { rootOrder: order, played: order[0] }));
    expect(step.status).toBe('none');
    expect(step.chance).toBe(1);
    expect(step.played).toBe(1);
    expect(step.line).toBeUndefined();
    expect(step.spent.cells).toBeGreaterThanOrEqual(4);
    const unseen = strongerStep(serialized, REQUEST('p1', { rootOrder: order, played: order[0], playedStandsIn: true }));
    expect(unseen, 'a stand-in pair is named with its line').toMatchObject({ status: 'found', chance: 1, played: 1, line: { choice: order[0] } });
  }, 240_000);

  test('a played pair whose proof the budget cut reports no mass', async () => {
    const { serialized } = await serializedBoard(DOUBLES);
    const order = ['move earthquake, move splash', 'move splash, move splash'];
    const whole = strongerStep(serialized, REQUEST('p1', { rootOrder: order, played: order[1] }));
    expect(whole.played, 'with the whole budget the second proof ends and reads 1').toBe(1);
    const cells = cellsOfFirst(serialized, 'p1', order[0], 3);
    const cut = strongerStep(serialized, REQUEST('p1', { rootOrder: order, played: order[1], budget: { cells } }));
    expect(cut.chance, 'the first proof ended inside the budget').toBe(1);
    expect(cut.played, 'the cap cut the played pair: no mass, not 0').toBeUndefined();
  }, 240_000);

  test('Champions VGC 2607398508 t6: the proof wins through Aqua Jet, a strike the search never listed, and the line opens with it', async () => {
    await loadSimMods('gen9championsdoublescustomgame');
    const board = JSON.parse(readFileSync(new URL('./fixtures/forced-win/unlisted-strike-gen9championsvgc2026regmabo3-2607398508-t6.json', import.meta.url), 'utf-8')) as
      { serialized: string; side: 'p1' | 'p2'; rootOrder: string[]; ruleset: 'champions' };
    const own = { side: board.side, tera: false, ruleset: board.ruleset, rootOrder: board.rootOrder };
    const sure = proveForcedWin(board.serialized, own);
    expect(sure.choice).toBe('move kowtowcleave 2, move aquajet 2');
    const plain = strongerStep(board.serialized, REQUEST(board.side, { ...own, turns: sure.turns }));
    expect(plain.line?.choice, 'without the proof the line opens with a listed choice').not.toBe(sure.choice);
    const step = strongerStep(board.serialized, REQUEST(board.side, { ...own, turns: sure.turns, proof: { choice: sure.choice } }));
    expect(step.status).toBe('found');
    expect(step.chance!).toBeGreaterThanOrEqual(sure.mass - 1e-9);
    expect(step.line!.choice).toBe(sure.choice);
    expect(step.line!.cut).toBeUndefined();
    expect(step.line!.end, 'the line ends in the proof side\'s favor').toBeGreaterThan(0.9);
    expect(step.spent.cells).toBeLessThan(600);
  }, 300_000);

  test('Champions VGC 2658157857 turn 7: proof mode with the card\'s root choice first finds the card\'s win, where the label order\'s first candidate spends the cap', async () => {
    await loadSimMods('gen9championsdoublescustomgame');
    const board = JSON.parse(readFileSync(new URL('./fixtures/forced-win/panel-cap-gen9championsvgc2026regmb-2658157857-t7.json', import.meta.url), 'utf-8')) as
      { serialized: string; input: ForcedWinInput; expected: { side: 'p1' | 'p2'; mass: number; turns: number } };
    const card = forcedWinFor(createRootPosition(board.serialized, board.input.ruleset), board.input)!;
    expect(card.side).toBe(board.expected.side);
    expect(card.proof.mass).toBeCloseTo(board.expected.mass, 9);
    expect(card.proof.turns).toBe(board.expected.turns);
    const rootOrder = board.input.rootOrder[card.side];
    expect(card.proof.rootChoice, 'the card names the choice it proved').toBeDefined();
    const step = strongerStep(board.serialized, REQUEST(card.side, { rootOrder, turns: card.proof.turns, tera: board.input.tera, sleepClause: board.input.sleepClause, ruleset: board.input.ruleset, proof: { choice: card.proof.rootChoice } }));
    expect(step.status).toBe('found');
    expect(step.chance!).toBeGreaterThanOrEqual(card.proof.mass - 1e-9);
    expect(step.line!.choice).toBe(card.proof.rootChoice);
  }, 600_000);
});

function withShares(serialized: string, request: WinPathsRequest) {
  const shares: number[] = [];
  let proofEnd = 0;
  const candidateProof = ForcedWinProver.prototype.candidateProof;
  const spy = vi.spyOn(ForcedWinProver.prototype, 'candidateProof').mockImplementation(function (this: ForcedWinProver, ...args: Parameters<ForcedWinProver['candidateProof']>) {
    const out = candidateProof.apply(this, args);
    proofEnd = shares.length;
    return out;
  });
  try {
    const step = strongerStep(serialized, request, new WinMeter(request.budget, share => shares.push(share)));
    return { step, shares, proofEnd };
  } finally {
    spy.mockRestore();
  }
}

function expectProofThenWitness({ step, shares, proofEnd }: ReturnType<typeof withShares>, plain: ReturnType<typeof strongerStep>) {
  expect(shares.length, 'the step reports its work').toBeGreaterThan(0);
  shares.forEach((share, index) => {
    expect(share).toBeLessThanOrEqual(1);
    if (index > 0) expect(share, 'the readings rise').toBeGreaterThan(shares[index - 1]);
  });
  for (const share of shares.slice(0, proofEnd)) expect(share, 'the proof leaves room for the witness').toBeLessThanOrEqual(1 - WITNESS_SHARE + 1e-9);
  expect(step).toEqual(plain);
}

describe('the stronger step reads its work', () => {
  test('singles: the proof fills up to the witness share and the witness fills the rest, the step unchanged', async () => {
    const { serialized } = await serializedBoard(FOURTH_WITH_BENCH);
    const request = REQUEST('p1', { rootOrder: RANKING });
    const read = withShares(serialized, request);
    expect(read.step.status).toBe('found');
    expect(read.proofEnd, 'the proof reports before the witness').toBeGreaterThan(0);
    expect(read.shares.length, 'the witness reports after the proof').toBeGreaterThan(read.proofEnd);
    expectProofThenWitness(read, strongerStep(serialized, request));
  }, 120_000);

  test('singles: a proof the cap cuts, which still finds its choice, never reads below an earlier reading', async () => {
    const { serialized } = await serializedBoard(FOURTH_WITH_BENCH);
    const order = ['move seismictoss', 'move splash', 'move growl', 'move harden'];
    const request = REQUEST('p1', { rootOrder: order, played: 'move splash', budget: { cells: cellsOfFirst(serialized, 'p1', 'move seismictoss', 3) } });
    const read = withShares(serialized, request);
    expect(read.step.chance, 'the first proof ended inside the budget').toBe(1);
    expectProofThenWitness(read, strongerStep(serialized, request));
  }, 120_000);

  test('doubles: the same split, the step unchanged', async () => {
    const board: Board = {
      format: 'gen9doublescustomgame',
      p1: [mon('Pikachu', ['Splash', 'Earthquake']), mon('Pidgeot', ['Splash'])],
      p2: [mon('Pikachu', ['Splash', 'Growl']), mon('Pikachu', ['Splash', 'Growl'])],
      prepare: battle => { battle.sides[1].pokemon[0].hp = 1; battle.sides[1].pokemon[1].hp = 1; },
    };
    const { serialized } = await serializedBoard(board);
    const request = REQUEST('p1', { rootOrder: ['move earthquake, move splash'] });
    const read = withShares(serialized, request);
    expect(read.step.status).toBe('found');
    expectProofThenWitness(read, strongerStep(serialized, request));
  }, 240_000);

  test('Champions VGC 2607398508 t6: the sure strike gives its cells back and no reading falls', async () => {
    await loadSimMods('gen9championsdoublescustomgame');
    const board = JSON.parse(readFileSync(new URL('./fixtures/forced-win/unlisted-strike-gen9championsvgc2026regmabo3-2607398508-t6.json', import.meta.url), 'utf-8')) as
      { serialized: string; side: 'p1' | 'p2'; rootOrder: string[]; ruleset: 'champions' };
    const own = { side: board.side, tera: false, ruleset: board.ruleset, rootOrder: board.rootOrder };
    const request = REQUEST(board.side, { ...own, turns: proveForcedWin(board.serialized, own).turns, proof: { choice: proveForcedWin(board.serialized, own).choice } });
    const read = withShares(board.serialized, request);
    expect(read.step.status).toBe('found');
    expectProofThenWitness(read, strongerStep(board.serialized, request));
  }, 600_000);
});

await loadSimMods('gen9championsou');

describe('a tie between the played choice and the proof\'s choice', () => {
  const SINGLES: Board = {
    format: 'gen9customgame',
    p1: [mon('Pikachu', ['Seismic Toss', 'Night Shade', 'Dragon Rage'])],
    p2: [mon('Snorlax', ['Tackle'])],
    prepare: battle => { battle.sides[1].pokemon[0].hp = 50; },
  };
  const DOUBLES: Board = {
    format: 'gen9doublescustomgame',
    p1: [mon('Pikachu', ['Splash', 'Earthquake', 'Dragon Rage']), mon('Pidgeot', ['Splash', 'Seismic Toss'])],
    p2: [mon('Pikachu', ['Splash', 'Growl']), mon('Pikachu', ['Splash', 'Growl'])],
    prepare: battle => { battle.sides[1].pokemon[0].hp = 1; battle.sides[1].pokemon[1].hp = 1; },
  };
  const scenes = [
    { game: 'singles', board: SINGLES, quick: 'move seismictoss', same: 'move nightshade', slow: 'move dragonrage' },
    { game: 'doubles', board: DOUBLES, quick: 'move earthquake, move splash', same: 'move earthquake, move seismictoss 1', slow: 'move dragonrage 1, move splash' },
  ];
  const run = async (board: Board, order: string[], played: string, choice: string) => {
    const { serialized } = await serializedBoard(board);
    return strongerStep(serialized, REQUEST('p1', { rootOrder: order, played, proof: { choice } }));
  };

  test.each(scenes)('$game: a played choice that wins in fewer turns opens the line', async ({ board, quick, same, slow }) => {
    const step = await run(board, [slow, same, quick], quick, slow);
    expect(step.status).toBe('found');
    expect(step.line!.choice).toBe(quick);
    expect(step.chance).toBe(1);
    expect(step.played).toBe(1);
    expect(step.turns).toBe(1);
  }, 240_000);

  test.each(scenes)('$game: a played choice that wins in as many turns opens the line', async ({ board, quick, same, slow }) => {
    const step = await run(board, [same, slow, quick], quick, same);
    expect(step.status).toBe('found');
    expect(step.line!.choice).toBe(quick);
    expect(step.played).toBe(1);
    expect(step.turns).toBe(1);
  }, 240_000);

  test.each(scenes)('$game: a proof choice that wins in fewer turns keeps the line', async ({ board, quick, same, slow }) => {
    const step = await run(board, [quick, same, slow], slow, quick);
    expect(step.status).toBe('found');
    expect(step.line!.choice).toBe(quick);
    expect(step.chance).toBe(1);
    expect(step.played).toBe(1);
    expect(step.turns).toBe(1);
  }, 240_000);

  test.each(scenes)('$game: a line that opens with the slower choice names its turns', async ({ board, quick, same, slow }) => {
    const step = await run(board, [slow, same, quick], slow, slow);
    expect(step.line!.choice).toBe(slow);
    expect(step.turns).toBe(2);
  }, 240_000);
});

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../../test/e2e-feedback/fixtures/${name}.json`, import.meta.url), 'utf-8')) as ReplayData;

describe('a stronger play on the corpus', () => {
  test('649664 t23: devin has a choice that wins in more than half of the dice whatever BKC answers, and its line plays to the win', async () => {
    const name = 'smogtours-gen6ou-649664';
    const rebuild = () => reconstruct(name, 23, fixture(name));
    const { runtime } = await rebuild();
    const serialized = serializeLiveBattle(runtime.battleStream.battle!);
    const ranking = searchPosition(serialized, { depth: 1, samples: 1, mode: 'matrix', ruleset: 'standard', tera: true });
    const rootOrder = ranking.perSide.p2.map(row => row.choice);
    const today = proveForcedWin(serialized, { side: 'p2', rootOrder, tera: true, ruleset: 'standard' });
    const step = strongerStep(serialized, REQUEST('p2', { rootOrder, tera: true, ruleset: 'standard' }));
    console.info(`649664 t23 for devin: ${step.line?.label}: wins within ${step.line?.steps.length} steps in ${Math.round((step.chance ?? 0) * 1000) / 10} % of the dice whatever BKC answers (played: none in the log); the production prover reads ${today.mass}`);
    expect(step.status).toBe('found');
    expect(step.played).toBeUndefined();
    expect(step.chance!).toBeGreaterThan(0.5);
    expect(step.chance!).toBeGreaterThanOrEqual(today.mass);
    expect(step.line!.label).toBe('High Jump Kick');
    expect(step.spent.cells).toBeLessThan(600);
    expect(won(await playLineOn((await rebuild()).runtime, step.line!), 'p2')).toBe(true);
  }, 300_000);

  test('649664 t23: the card\'s prover keeps devin\'s one-turn win within its 100 cells', async () => {
    const name = 'smogtours-gen6ou-649664';
    const { runtime } = await reconstruct(name, 23, fixture(name));
    const serialized = serializeLiveBattle(runtime.battleStream.battle!);
    const ranking = searchPosition(serialized, { depth: 1, samples: 1, mode: 'matrix', ruleset: 'standard', tera: true });
    const proof = proveForcedWin(serialized, { side: 'p2', rootOrder: ranking.perSide.p2.map(row => row.choice), tera: true, ruleset: 'standard' });
    expect(proof.mass).toBeCloseTo(0.5175, 4);
    expect(proof.turns).toBe(1);
    expect(proof.cells).toBeLessThanOrEqual(PROVER_BUDGET.cells);
  }, 300_000);

  test('562428 t22: BKC\'s Shadow Ball wins in every roll within three turns through the replacement after Dragapult\'s faint, and the foe\'s step answers none', async () => {
    const name = 'smogtours-gen8ou-562428';
    const rebuild = () => reconstruct(name, 22, fixture(name));
    const serialized = serializeLiveBattle((await rebuild()).runtime.battleStream.battle!);
    const ranking = searchPosition(serialized, { depth: 1, samples: 1, mode: 'matrix', ruleset: 'standard', tera: true });
    const ask = (side: 'p1' | 'p2') => strongerStep(serialized, REQUEST(side, { turns: 3, tera: true, ruleset: 'standard', rootOrder: ranking.perSide[side].map(row => row.choice) }));
    const step = ask('p1');
    expect(step.status).toBe('found');
    expect(step.chance).toBe(1);
    expect(step.line!.label).toBe('Shadow Ball');
    expect(step.line!.steps).toHaveLength(3);
    expect(step.spent.cells).toBeLessThan(600);
    expect(won(await playLineOn((await rebuild()).runtime, step.line!), 'p1')).toBe(true);
    expect(ask('p2').status).toBe('none');
  }, 300_000);

    test.each([
    { id: '562428 t22 (singles)', name: 'smogtours-gen8ou-562428', turn: 22, ruleset: 'standard', side: 'p1', turns: 3, mass: 1 },
    { id: '2663093831 t15 (Doubles OU)', name: 'gen9doublesou-2663093831', turn: 15, ruleset: 'standard', side: 'p2', turns: 1, mass: 1 },
    { id: '2630685175 t10 (VGC)', name: 'gen9vgc2026regi-2630685175', turn: 10, ruleset: 'vgc', side: 'p1', turns: 2, mass: 0.667 },
  ] as const)('$id: proof mode finds the proof\'s line with at least its mass and the line plays to the win', async scene => {
    const rebuild = () => reconstruct(scene.name, scene.turn, fixture(scene.name));
    const serialized = serializeLiveBattle((await rebuild()).runtime.battleStream.battle!);
    const settings = { depth: 1 as const, samples: 1, mode: 'matrix' as const, ruleset: scene.ruleset, tera: true };
    const rootOrder = forcedWinInput(searchPosition(serialized, settings), settings).rootOrder[scene.side];
    const step = strongerStep(serialized, REQUEST(scene.side, { turns: scene.turns, tera: true, ruleset: scene.ruleset, rootOrder, proof: {} }));
    console.info(`${scene.id}: proof mode ${step.status} ${step.chance} ${step.line?.label} in ${step.line?.steps.length} steps, ${step.spent.cells} cells`);
    expect(step.status).toBe('found');
    expect(step.chance!).toBeGreaterThanOrEqual(scene.mass - 1e-3);
    expect(step.spent.cells).toBeLessThan(600);
    expect(won(await playLineOn((await rebuild()).runtime, step.line!), scene.side)).toBe(true);
  }, 300_000);

  test('2630685175 t10 (VGC): the played High Horsepower + Fake Out proves 2 in 3, the second Protect holding one time in three', async () => {
    const name = 'gen9vgc2026regi-2630685175';
    const { runtime } = await reconstruct(name, 10, fixture(name));
    const serialized = serializeLiveBattle(runtime.battleStream.battle!);
    const settings = { depth: 1 as const, samples: 1, mode: 'matrix' as const, ruleset: 'vgc', tera: true };
    const rootOrder = forcedWinInput(searchPosition(serialized, settings), settings).rootOrder.p1;
    const step = strongerStep(serialized, REQUEST('p1', { turns: 2, tera: true, ruleset: 'vgc', rootOrder, proof: {}, played: 'move highhorsepower 2, move fakeout 2' }));
    expect(step.played).toBeCloseTo(2 / 3, 9);
  }, 300_000);

  test('Champions VGC 2695803506 t10: juacox300 (doubles 1 v 1) has Sucker Punch at 1 in 10 against every legal reply of Delphox-Mega, inside the budget', async () => {
    const name = 'gen9championsvgc2026regmc-2695803506';
    const { runtime } = await reconstruct(`champions/${name}`, 10, fixture(name));
    const serialized = serializeLiveBattle(runtime.battleStream.battle!);
    const ranking = searchPosition(serialized, { depth: 1, samples: 1, mode: 'matrix', ruleset: 'champions', tera: true });
    const rootOrder = ranking.perSide.p2.map(row => row.choice);
    const step = strongerStep(serialized, REQUEST('p2', { rootOrder, tera: true, ruleset: 'champions' }));
    expect(step.status).toBe('found');
    expect(step.chance).toBeCloseTo(0.1, 9);
    expect(step.line!.label).toBe('Sucker Punch');
    expect(step.spent.cells).toBeLessThan(600);
  }, 300_000);
});

describe('the caveat of the proof a stronger step reports', () => {
  const HITS = (format: string, foes: number): Board => ({
    format,
    p1: [mon('Snorlax', ['Tackle'], { level: 100 })],
    p2: [mon('Snorlax', ['Splash'], { level: 100 })],
    prepare: battle => { battle.sides[1].pokemon[0].hp = foes; },
  });
  const DOUBLES_HITS: Board = {
    format: 'gen9doublescustomgame',
    p1: [mon('Pikachu', ['Splash', 'Earthquake']), mon('Pidgeot', ['Splash'])],
    p2: [mon('Pikachu', ['Splash', 'Growl']), mon('Pikachu', ['Splash', 'Growl'])],
  };

  test.each([
    { game: 'singles', board: HITS('gen9customgame', 150), order: ['move tackle'], caveat: 'middle-roll' },
    { game: 'singles, one turn', board: HITS('gen9customgame', 1), order: ['move tackle'], caveat: 'none' },
    { game: 'doubles', board: DOUBLES_HITS, order: ['move earthquake, move splash'], caveat: 'middle-roll' },
  ])('$game: the step carries the caveat of its proof', async ({ board, order, caveat }) => {
    const { serialized } = await serializedBoard(board);
    const step = strongerStep(serialized, REQUEST('p1', { rootOrder: order }));
    expect(step.status).toBe('found');
    expect(step.caveat).toBe(caveat);
  }, 120_000);
});
