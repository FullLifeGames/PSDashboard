import { readFileSync } from 'node:fs';
import { State } from '@pkmn/sim';
import { describe, expect, test } from 'vitest';
import { endgameChildren } from '../src/endgame/children';
import { ForcedWinProver, proveForcedWin, PROVER_BUDGET } from '../src/endgame/prover';
import { createRootPosition, positionBattle } from '../src/forward-model';
import { loadSimMods, loadSimModsFor } from '../src/forward/sim-mods';
import type { StaticRuleset } from '../src/eval-function';
import { forcedWinFor } from '../src/search/forced-win';
import type { ForcedWinInput, TeraAllowance } from '../src/types';
import { set } from './move-oracle';
import { battleOf } from './power-oracle';

// The lazy mass is a lower bound of the full mass: a child left aside counts mass 0.
interface BudgetScene {
  id: string;
  turn: number;
  serialized: string;
  input: ForcedWinInput;
  expected: { side: 'p1' | 'p2'; mass: number; turns: number };
}
const budgetScene = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/forced-win/budget-${name}.json`, import.meta.url), 'utf-8')) as BudgetScene;

interface RankedScene {
  id: string;
  turn: number;
  serialized: string;
  tera: TeraAllowance;
  sleepClause: boolean;
  ruleset?: StaticRuleset;
  side: 'p1' | 'p2';
  rootOrder: string[];
}
const rankedScene = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/forced-win/${name}.json`, import.meta.url), 'utf-8')) as RankedScene;

const modOf = (ruleset: StaticRuleset | undefined) => (ruleset === 'champions' ? 'gen9championsdoublescustomgame' : 'gen9doublescustomgame');

async function expectProof(name: string) {
  const board = budgetScene(name);
  await loadSimModsFor(board.serialized);
  const root = createRootPosition(board.serialized, board.input.ruleset);
  const outcome = forcedWinFor(root, board.input);
  expect(outcome, `${name} proves`).not.toBeNull();
  expect(outcome!.side).toBe(board.expected.side);
  expect(outcome!.proof.mass).toBeCloseTo(board.expected.mass, 9);
  expect(outcome!.proof.turns).toBe(board.expected.turns);
  expect(outcome!.proof.cells).toBeLessThanOrEqual(PROVER_BUDGET.cells);
}

describe('the budget scenes: the third root candidate finds its cells again', () => {
  test.each([
    ['Doubles OU 2695084835 turn 8 (the trace scene)', 'gen9doublesou-2695084835-t8'],
    ['VGC 2474083068 turn 10', 'gen9vgc2025regh-2474083068-t10'],
    ['VGC 2532857804 turn 7', 'gen9vgc2026regf-2532857804-t7'],
    ['singles 2663113106 turn 20', 'gen9ou-2663113106-t20'],
  ])('%s', async (_title, name) => expectProof(name));
});

describe('a first candidate that needs all the cells does not hide a sure win of a later one', () => {
  test.each([
    ['singles, Champions OU 2693645983 turn 22: Dragon Claw first, Flare Blitz wins', 'first-pass-gen9championsou-2693645983-t22', 'move flareblitz'],
    ['Doubles OU 2661746817 turn 8: the second pair of moves wins', 'scout-miss-gen9doublesou-2661746817-t8', 'move flareblitz 1, move bloodmoon 1'],
  ])('%s', { timeout: 240_000 }, async (_title, name, winner) => {
    const board = rankedScene(name);
    await loadSimModsFor(board.serialized);
    const { mass, turns, cells, rootChoice } = proveForcedWin(board.serialized, board);
    expect(mass).toBe(1);
    expect(turns).toBeLessThanOrEqual(2);
    expect(cells).toBeLessThanOrEqual(PROVER_BUDGET.cells);
    expect(rootChoice).toBe(winner);
  });
});

describe('a cell the cap of 48 plays prices on first-play estimates', () => {
  test('VGC 2400507766 turn 7 proves p2 within the production budget', async () => expectProof('gen9vgc2025regi-2400507766-t7'));
});

describe('the heaviest children prove first, so a small branch cannot take the cells of the large ones', () => {
  test.each([
    ['singles 2658661545 turn 20 keeps its proof within 100 cells', 'gen9ou-2658661545-t20'],
    ['Champions VGC 2688023429 turn 8 keeps its proof within 100 cells', 'gen9championsvgc2026regmbbo3-2688023429-t8'],
  ])('%s', async (_title, name) => expectProof(name));
});

describe('the caveat of a proof: sampled rolls where the tree gave a cell back, the middle roll where it priced every cell', () => {
  test.each([
    ['Champions VGC 2688023429 turn 8 says middle-roll', 'gen9championsvgc2026regmbbo3-2688023429-t8', 'middle-roll'],
    ['Doubles OU 2695084835 turn 8 is a two-turn proof that says sampled-rolls', 'gen9doublesou-2695084835-t8', 'sampled-rolls'],
  ])('%s', async (_title, name, caveat) => {
    const board = budgetScene(name);
    await loadSimModsFor(board.serialized);
    expect(forcedWinFor(createRootPosition(board.serialized, board.input.ruleset), board.input)!.proof.caveat).toBe(caveat);
  });
});

describe('the children of a cell priced by its dice tree (singles and doubles)', () => {
  test('singles: a second Spiky Shield holds one time in three; the tree prices three children and turns none', async () => {
    await loadSimMods('gen9championsou');
    const battle = battleOf('gen9customgame', [set('Chesnaught', ['spikyshield', 'woodhammer'], { level: 100 })], [set('Garchomp', ['dragonclaw'], { level: 100 })]);
    const chesnaught = battle.sides[0].active[0]!;
    const garchomp = battle.sides[1].active[0]!;
    chesnaught.hp = 1;
    garchomp.hp = Math.max(1, Math.floor(garchomp.maxhp / 8) - 1);
    chesnaught.addVolatile('stall');
    const root = createRootPosition(JSON.stringify(State.serializeBattle(battle)), 'standard');
    const cell = endgameChildren(root, 'move spikyshield', 'move dragonclaw', 6);
    expect(positionBattle(root).gameType).toBe('singles');
    expect(cell.children).toHaveLength(3);
    expect(cell.children.filter(child => child.turned)).toHaveLength(0);
  });

  test('doubles, the tie path: the tree prices ten children and turns none', async () => {
    await loadSimMods('gen9championsou');
    const slow = { evs: { hp: 252, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 } };
    const battle = battleOf(
      'gen9doublescustomgame', [set('Snorlax', ['tackle'], slow), set('Blissey', ['splash'])], [set('Snorlax', ['tackle'], slow), set('Chansey', ['splash'])],
    );
    battle.sides[0].active[0]!.addVolatile('confusion');
    const root = createRootPosition(JSON.stringify(State.serializeBattle(battle)), 'standard');
    const cell = endgameChildren(root, 'move tackle 1, move splash', 'move tackle 1, move splash', 6);
    expect(cell.children).toHaveLength(10);
    expect(cell.children.filter(child => child.turned)).toHaveLength(0);
  });

  test('a class cell has no turned child (the lazy pass leaves it alone)', async () => {
    await loadSimMods('gen9championsou');
    const battle = battleOf('gen9customgame', [set('Jolteon', ['thunder'], { level: 100 })], [set('Machamp', ['closecombat'], { level: 100 })]);
    for (const side of battle.sides) side.active[0]!.sethp(1);
    const root = createRootPosition(JSON.stringify(State.serializeBattle(battle)), 'standard');
    const cell = endgameChildren(root, 'move thunder', 'move closecombat', 6);
    expect(cell.plain).toBe(false);
    expect(cell.children.some(child => child.turned)).toBe(false);
  });
});

describe('the lazy pass is a lower bound of the full proof (candidate by candidate, on the doubles scenes of the forced-win specs)', () => {
  // A candidate counts only where both passes finish: a prover near its `CUT_MARGIN` limit may refuse the full pass.
  const LIMIT = 300;
  const CUT_MARGIN = 60;
  const scenes: Array<[string, () => RankedScene]> = [
    ...['gen9doublesou-2695084835-t8', 'gen9vgc2025regh-2474083068-t10', 'gen9vgc2026regf-2532857804-t7'].map(name => [`budget ${name}`, () => {
      const board = budgetScene(name);
      const side = board.expected.side;
      return { id: board.id, turn: board.turn, serialized: board.serialized, side, rootOrder: board.input.rootOrder[side], tera: board.input.tera ?? false, sleepClause: board.input.sleepClause ?? false, ruleset: board.input.ruleset };
    }] as [string, () => RankedScene]),
    ...['plain-dice-gen9championsvgc2026regmbbo3-2679549596-t7', 'plain-dice-gen9vgc2025regi-2408473310-t13',
      'scout-miss-gen9championsvgc2026regmbbo3-2682637901-t6', 'scout-miss-gen9championsvgc2026regmc-2694684816-t8', 'scout-miss-gen9doublesou-2661746817-t8', 'scout-miss-gen9vgc2024regg-2163312677-t8',
    ].map(name => [name, () => rankedScene(name)] as [string, () => RankedScene]),
  ];
  let compared = 0;
  let leftAside = 0;
  test.each(scenes)('%s', { timeout: 240_000 }, async (name, load) => {
    const board = load();
    await loadSimMods(modOf(board.ruleset));
    const root = createRootPosition(board.serialized, board.ruleset);
    const prover = new ForcedWinProver(board.side, { tera: board.tera, sleepClause: board.sleepClause, ruleset: board.ruleset }, { states: LIMIT, cells: LIMIT, depth: PROVER_BUDGET.depth }, { states: 0, cells: 0 });
    for (const choice of prover.rootCandidates(root, board.rootOrder)) {
      const lazy = prover.candidateMass(root, choice, true);
      const full = prover.candidateMass(root, choice, false);
      if (prover.cells > LIMIT - CUT_MARGIN || prover.states >= LIMIT) break;
      expect(lazy.mass, `${name} ${choice}`).toBeLessThanOrEqual(full.mass + 1e-12);
      compared += 1;
      if (lazy.mass < full.mass - 1e-9) leftAside += 1;
    }
  });

  test('the rows compared candidates where both passes finished, and the pass left no mass aside on these scenes', () => {
    expect(compared).toBeGreaterThan(5);
    expect(leftAside).toBe(0);
  });
});

describe('a move with its own damage is tried at the damage it deals', () => {
  const ATTACKS = ['pound', 'scratch', 'tackle'];
  test.each([
    ['singles', 'gen9customgame', 'standard', false],
    ['singles, Generation 1', 'gen1customgame', 'standard', false],
    ['doubles', 'gen9doublescustomgame', 'standard', true],
    ['Champions doubles', 'gen9championsdoublescustomgame', 'champions', true],
  ] as const)('%s: Seismic Toss, the fourth move of Chansey, ends the last pair in one turn', async (_title, format, ruleset, doubles) => {
    await loadSimMods('gen9championsou');
    const foe = set('Snorlax', ['recover'], { item: 'scopelens' });
    const battle = battleOf(
      format,
      [set('Chansey', [...ATTACKS, 'seismictoss']), ...(doubles ? [set('Blissey', ['splash'])] : [])],
      [foe, ...(doubles ? [set('Chansey', ['splash'])] : [])],
    );
    battle.sides[1].active[0]!.hp = 100;
    if (doubles) {
      const partner = battle.sides[1].pokemon[1];
      partner.hp = 0;
      partner.fainted = true;
      partner.faint();
      battle.sides[1].pokemonLeft--;
      battle.sides[1].faintedThisTurn = null;
    }
    const proof = proveForcedWin(JSON.stringify(State.serializeBattle(battle)), { side: 'p1', rootOrder: [], tera: false, ruleset });
    expect(proof.turns).toBe(1);
    expect(proof.mass).toBeGreaterThan(1 - 2 / 256);
    expect(proof.rootChoice).toMatch(/^move seismictoss/);
  });
});
