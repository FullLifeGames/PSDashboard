import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { readFileSync, appendFileSync } from 'node:fs';
import { analyzeTurn, TIER_THRESHOLDS } from '../src/analysis';
import { battleFaintedFraction, searchPosition } from '../src/search';
import { deserializeBattleExact, createRootPosition } from '../src/forward-model';
import { autoTurnSettings } from '../src/search/budget';
import { createLocalTreeExecutor, searchTreesOrchestrated, type TreeExecutor } from '../src/tree-orchestrator';
import type { EvalResult, EvalSettings, EvalLine, EvalCellJob, EvalCellValue, LineRequest, LinesInput } from '../src/types';
import type { PlayedTurn } from '../src/played';
import {
  type ReplayData,
  buildTeamsFromReplay,
  formatEnforcesSleepClause,
  getBranchSimulatorFormat,
  inferReplayFormatId,
  logRules,
  parseReplayLogWithObservations,
  replayRuleset,
} from '@fulllifegames/replay-core';
import { reconstructBranchRuntime } from '../src/branch-engine';
import { buildChoiceLockContext } from '../src/choice-lock';
import { createMatchupCache, evaluatePosition } from '../src/eval-function';
import { parsePlayedActions, turnEvents, detectSacks } from '../src/played';
import { serializeLiveBattle } from '../src/serialize';
import { resolveTeraPreference } from '../src/tera';
import { Battle, State } from '@pkmn/sim';
import { playLikeliestTurn } from '../src/dice/likeliest';
import { forkBattle } from '../src/forward/position';
import { loadSimMods } from '../src/forward/sim-mods';
import { applyChoice } from '../src/forward/switches';
import { leafValue } from '../src/search/leaf';
import { searchOptions } from '../src/search/options';
import { branchOf } from './branch-dice-support';
import { set } from './move-oracle';
import { mctsSearch } from '../src/mcts';
import type { StaticRuleset } from '../src/eval-function';

await loadSimMods('gen9championsou');

// Reference: Monte-Carlo, 40 fresh seeds per verified cell, each child one ply deeper, classes under the plan weights.

interface Scene {
  id: string;
  turn: number;
  serialized: string;
  tera: EvalSettings['tera'];
  sleepClause: boolean;
  keepPlayed: EvalSettings['keepPlayed'];
  played: PlayedTurn;
  sacks: Parameters<typeof analyzeTurn>[0]['sacks'];
  ruleset?: EvalSettings['ruleset'];
  gameType?: 'singles' | 'doubles';
  faintedFraction?: number;
}

const scene = (name: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/positions/${name}.json`, import.meta.url), 'utf-8')) as Scene;

const board = (name: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/verify-scenes/${name}-r89.json`, import.meta.url), 'utf-8')) as Scene;

async function searchAsApp(position: Scene): Promise<EvalResult> {
  const resolved = autoTurnSettings(position.faintedFraction ?? 0, position.gameType === 'doubles');
  const settings: EvalSettings = {
    depth: resolved.depth, samples: resolved.samples, mode: resolved.mode, tera: position.tera, sleepClause: position.sleepClause,
    keepPlayed: position.keepPlayed ?? undefined, ruleset: position.ruleset,
  };
  if (resolved.mode === 'matrix') return searchPosition(position.serialized, settings);
  return searchTreesOrchestrated(createLocalTreeExecutor(position.serialized, position.ruleset), { ...settings, depth: 1, samples: 1 });
}

async function search(position: Scene): Promise<EvalResult> {
  const settings: EvalSettings = {
    depth: 1, samples: 1, mode: 'mcts', tera: position.tera, sleepClause: position.sleepClause, keepPlayed: position.keepPlayed ?? undefined,
  };
  return searchTreesOrchestrated(createLocalTreeExecutor(position.serialized), settings);
}

function flat(position: Scene, result: EvalResult) {
  return analyzeTurn({
    turn: position.turn, result, played: position.played, playedOutcome: null,
    scoreBefore: result.score, scoreAfter: null, sacks: position.sacks,
  });
}

describe('verify scenes: every class one ply deeper (boards and settings of the app)', () => {
  // References: Monte-Carlo, 24 draws per re-priced cell (gen6: 40), blocks 1001 and 5001 (doubles: 9001 too).
  // Flat verdicts: the deeper re-search of a flagged side (`verifyFlagged`) only acquits, so a flat tier may clear.

  test('the boards name the share of fainted bodies the engine reads, and Auto picks the search the rows name', () => {
    // test/regression/verify-scenes-boards.ts keeps its own count of fainted bodies (the barrel lacks the engine's).
    const modes = ['smogtours-gen6ou-648453-t13', 'smogtours-gen8ou-573756-t73', 'smogtours-gen9doublesou-912045-t1', 'smogtours-gen9doublesou-912045-t8'].map(name => {
      const position = board(name);
      expect(position.faintedFraction).toBe(battleFaintedFraction(deserializeBattleExact(position.serialized)));
      return autoTurnSettings(position.faintedFraction!, position.gameType === 'doubles').mode;
    });
    expect(modes).toEqual(['matrix', 'mcts', 'mcts', 'mcts']);
  });

  test.fails('648453 t13: AcrOne carries no tier (matrix 0.0550; MC 0.0732 and 0.0779 on two seed blocks)', { timeout: 300_000 }, async () => {
    const position = board('smogtours-gen6ou-648453-t13');
    const analysis = flat(position, await searchAsApp(position));
    expect(analysis.p1.played?.label).toBe('Hidden Power Ice');
    expect(analysis.p1.tier).toBeUndefined();
    expect(Math.abs(analysis.p1.regret! - 0.065)).toBeLessThan(0.03);
  });

  test('573756 t73: Body Press carries no tier (0.0100; MC 0.0078 and 0.0077 on two seed blocks)', { timeout: 300_000 }, async () => {
    const position = board('smogtours-gen8ou-573756-t73');
    const analysis = flat(position, await searchAsApp(position));
    expect(analysis.p1.played?.label).toBe('Body Press');
    expect(analysis.p1.tier).toBeUndefined();
    expect(Math.abs(analysis.p1.regret! - 0.009)).toBeLessThan(0.02);
  });

  test("912045 t8 (doubles): p1's Blood Moon line carries no tier (0.0050; MC 0.0136, 0.0267 and 0.0569 on three seed blocks)", { timeout: 300_000 }, async () => {
    const position = board('smogtours-gen9doublesou-912045-t8');
    const analysis = flat(position, await searchAsApp(position));
    expect(analysis.p1.played?.label).toBe('Blood Moon→Okidogi + Matcha Gotcha');
    expect(analysis.p1.tier).toBeUndefined();
    expect(Math.abs(analysis.p1.regret! - 0.032)).toBeLessThan(0.043);
  });
});

describe('verify scenes: the cells that decide a played choice behind the best', () => {
  test.fails("912045 t1 (doubles): p1's Breaking Swipe without its Tera is a mistake (0.26 one ply deeper, 0.41 in play-outs)", { timeout: 300_000 }, async () => {
    const position = board('smogtours-gen9doublesou-912045-t1');
    const analysis = flat(position, await searchAsApp(position));
    expect(analysis.p1.played?.label).toBe('Breaking Swipe + Make It Rain');
    expect(analysis.p1.tier).toBe('mistake');
  });
});

describe('verify scenes: doubles boundary cells and the played column', () => {
  test("2629703929 t13 (VGC): p2's winning Psychic Fangs carries no tier once Flare Blitz's kill odds are priced (0.2618 before)", { timeout: 300_000 }, async () => {
    const position = scene('gen9vgc2026regi-2629703929-t13');
    const analysis = flat(position, await search(position));
    expect(analysis.p2.played?.label).toContain('Psychic Fangs');
    expect(analysis.p2.regret!).toBeLessThan(0.1);
  });
});

const TURN = 27;
const replay = JSON.parse(readFileSync(new URL('./fixtures/gpl-replay.json', import.meta.url), 'utf-8')) as ReplayData;

async function boardAtT27(): Promise<{ battle: Battle; position: Awaited<ReturnType<typeof reconstructBranchRuntime>> }> {
  const { snapshots, observations, speedOrders } = parseReplayLogWithObservations(replay.log);
  const { p1Team, p2Team } = buildTeamsFromReplay(replay.log, { observations, speedOrders });
  const snapshotAt = (t: number) => snapshots[Math.min(t - 1, snapshots.length - 1)] ?? null;
  const position = await reconstructBranchRuntime({
    format: getBranchSimulatorFormat(replay), p1Team, p2Team, replayLog: replay.log, targetTurn: TURN, snapshot: snapshotAt(TURN),
    playerNames: [replay.players[0], replay.players[1]],
    choiceLocks: buildChoiceLockContext(replay.log, { p1Team, p2Team }, observations),
    capturePositions: { snapshotFor: snapshotAt, onPosition: () => {} },
  });
  return { battle: position.battleStream.battle!, position };
}

describe('GPL t27: setting up behind the sleeping Rhydon', () => {
  test('the static score reads the standing +1 Defense and +1 Special Defense above the board without them', { timeout: 120000 }, async () => {
    const { battle } = await boardAtT27();
    const ruleset = replayRuleset(replay);
    const clefable = battle.sides[0].active[0]!;
    expect(clefable.species.name).toBe('Clefable');
    const score = () => evaluatePosition(battle, createMatchupCache(ruleset));
    const base = score();
    clefable.boosts.def = 1;
    clefable.boosts.spd = 1;
    const one = score();
    clefable.boosts.def = 2;
    clefable.boosts.spd = 2;
    const two = score();
    if (process.env.GPL_SIZE_OUT) appendFileSync(process.env.GPL_SIZE_OUT, `GPL t27 static (p1 view): base ${base.toFixed(4)}, +1/+1 ${one.toFixed(4)}, +2/+2 ${two.toFixed(4)}\n`);
    expect(one).toBeGreaterThan(base);
  });

  test('the played Cosmic Power reads no inaccuracy and ranks in the top three rows, within 0.08 of the best', { timeout: 240000 }, async () => {
    const { battle } = await boardAtT27();
    const { snapshots } = parseReplayLogWithObservations(replay.log);
    const rules = logRules(replay.log);
    const settings = {
      tera: resolveTeraPreference('auto', inferReplayFormatId(replay), replay.log),
      sleepClause: formatEnforcesSleepClause(getBranchSimulatorFormat(replay)),
      ruleset: replayRuleset(replay),
    };
    let fainted = 0;
    let total = 0;
    for (const side of battle.sides) for (const mon of side.pokemon) { total++; if (mon.fainted || mon.hp <= 0) fainted++; }
    const resolved = autoTurnSettings(fainted / total, false);
    expect(resolved.mode).toBe('mcts');
    const result = await searchTreesOrchestrated(
      createLocalTreeExecutor(serializeLiveBattle(battle), settings.ruleset),
      { ...settings, depth: 1, samples: 1, mode: 'mcts' } as Parameters<typeof searchTreesOrchestrated>[1],
    );
    const events = turnEvents(replay.log, TURN);
    const turn = analyzeTurn({
      turn: TURN, result, played: parsePlayedActions(events, rules), playedOutcome: null, scoreBefore: result.score, scoreAfter: null,
      sacks: detectSacks(events, snapshots[TURN - 1] ?? null, rules), actives: { p1: null, p2: null, gen: rules.gen, mod: rules.mod },
    });
    const rows = result.perSide.p1.map(row => ({ label: row.label, ev: row.ev }));
    if (process.env.GPL_SIZE_OUT) appendFileSync(process.env.GPL_SIZE_OUT, `GPL t27 rows (p1): ${rows.map(row => `${row.label} ${row.ev.toFixed(3)}`).join(', ')}; regret ${turn.p1.regret}, tier ${turn.p1.tier}\n`);
    expect(turn.p1.played?.label).toBe('Cosmic Power');
    const played = rows.findIndex(row => row.label === 'Cosmic Power');
    expect(played).toBeGreaterThanOrEqual(0);
    expect(turn.p1.tier).not.toBe('inaccuracy');
    expect(turn.p1.tier).toBeUndefined();
    expect(turn.p1.regret ?? 0).toBeLessThan(TIER_THRESHOLDS.inaccuracy);
    const best = Math.max(...rows.map(row => row.ev));
    expect(played).toBeLessThan(3);
    expect(best - rows[played].ev).toBeLessThanOrEqual(0.08);
  });
});

const mon = (species: string, moves: string[]) => set(species, moves, { level: 50 });

type Team = ReturnType<typeof mon>[];
type StepLabels = { p1: string; p2: string };
interface Start { format: string; p1: Team; p2: Team; ruleset?: StaticRuleset; prepare?: (battle: Battle) => void }

async function boardOf({ format, p1, p2, prepare }: Start): Promise<string> {
  const battle = (await branchOf(format, p1, p2, '1,2,3,4')).battleStream.battle!;
  prepare?.(battle);
  return JSON.stringify(State.serializeBattle(battle));
}

const requestOf = (steps: StepLabels[], donors = [steps]): LineRequest =>
  ({ side: 'p1', label: steps[0].p1, for: ['engine'], donors: donors.map(donor => donor.map(step => ({ ...step, visits: 20 }))), visits: 20 });

async function lineOf(format: string, p1: Team, p2: Team, pick: (labels: string[]) => StepLabels | StepLabels[]): Promise<EvalLine> {
  const serialized = await boardOf({ format, p1, p2 });
  const root = createRootPosition(serialized, 'standard');
  const labels = (side: 'p1' | 'p2') => searchOptions(root, side, { tera: false }).map(option => option.label);
  const steps = [pick([...labels('p1'), '|', ...labels('p2')])].flat();
  const [line] = await createLocalTreeExecutor(serialized).lines!({ requests: [requestOf(steps)], tera: false });
  return line;
}

const split = (labels: string[]) => ({ own: labels.slice(0, labels.indexOf('|')), other: labels.slice(labels.indexOf('|') + 1) });

function replayedEnd(serialized: string, ruleset: StaticRuleset, line: EvalLine): number {
  let battle = forkBattle(createRootPosition(serialized, ruleset), '1,2,3,4');
  for (const step of line.steps) {
    battle = playLikeliestTurn(battle, copy => {
      applyChoice(copy, 'p1', step.p1.choice);
      applyChoice(copy, 'p2', step.p2.choice);
    }).battle;
  }
  return leafValue(battle, createMatchupCache(ruleset));
}

const QUIET = [mon('Snorlax', ['Splash', 'Body Slam']), mon('Mew', ['Splash', 'Psychic']), mon('Skarmory', ['Splash', 'Body Press'])];
const FOUR = [...QUIET, mon('Hippowdon', ['Splash', 'Earthquake'])];
const FOES = [mon('Eevee', ['Splash']), mon('Pichu', ['Splash']), mon('Snorlax', ['Splash', 'Body Slam']), mon('Mew', ['Splash', 'Psychic'])];
const lead = (species: string, move: string, team: Team): Team => [mon(species, [move, 'Splash']), ...team.slice(1)];
const SINGLES = [{ game: 'singles', format: 'gen9customgame', ruleset: 'standard' }, { game: 'Champions OU', format: 'gen9championscustomgame', ruleset: 'champions' }] as const;
const DOUBLES = [
  { game: 'Doubles OU', format: 'gen9doublescustomgame', ruleset: 'standard' }, { game: 'VGC', format: 'gen9doublescustomgame', ruleset: 'vgc' },
  { game: 'Champions VGC', format: 'gen9championsdoublescustomgame', ruleset: 'champions' },
] as const;

const frailLeads = (battle: Battle): void => {
  for (const body of battle.sides[1].active) body.hp = 1;
};
const frailBench = (battle: Battle): void => {
  frailLeads(battle);
  battle.sides[1].addSideCondition('stealthrock', battle.sides[0].active[0]);
  for (const body of battle.sides[1].pokemon.slice(1)) body.hp = 1;
};
const fallenMate = (battle: Battle): void => {
  const body = battle.sides[0].pokemon.at(-1)!;
  body.hp = 0;
  body.fainted = true;
};

interface Ending extends Start { game: string; ruleset: StaticRuleset; name: string; step: StepLabels; replaced: string[]; awaits?: 'p1' }

const ENDINGS: Ending[] = [
  ...SINGLES.flatMap((base): Ending[] => [
    { ...base, name: 'a knock-out', p1: lead('Garchomp', 'Dragon Claw', QUIET), p2: FOES, prepare: frailLeads, step: { p1: 'Dragon Claw', p2: 'Splash' }, replaced: ['p2'] },
    { ...base, name: 'U-turn', p1: lead('Scizor', 'U-turn', FOUR), p2: QUIET, step: { p1: 'U-turn', p2: 'Splash' }, replaced: ['p1'] },
    { ...base, name: 'both bodies fall at once', p1: lead('Golem', 'Explosion', QUIET), p2: FOES, prepare: frailLeads, step: { p1: 'Explosion', p2: 'Splash' }, replaced: ['both'] },
    { ...base, name: 'the body that comes in falls to a hazard', p1: lead('Garchomp', 'Dragon Claw', QUIET), p2: FOES.slice(0, 3), prepare: frailBench, step: { p1: 'Dragon Claw', p2: 'Splash' }, replaced: ['p2', 'p2'] },
  ]),
  ...DOUBLES.flatMap((base): Ending[] => [
    { ...base, name: 'U-turn from one slot', p1: lead('Scizor', 'U-turn', FOUR), p2: FOUR, step: { p1: 'U-turn→Snorlax + Splash', p2: 'Splash + Splash' }, replaced: ['p1'] },
    { ...base, name: 'both bodies of one side fall', p1: lead('Clefable', 'Dazzling Gleam', FOUR), p2: FOES, prepare: frailLeads, step: { p1: 'Dazzling Gleam + Splash', p2: 'Splash + Splash' }, replaced: ['p2'] },
    { ...base, name: 'bodies of both sides fall at once', p1: lead('Golem', 'Explosion', FOUR), p2: FOES, prepare: frailLeads, step: { p1: 'Explosion + Splash', p2: 'Splash + Splash' }, replaced: ['both'] },
  ]),
  { ...SINGLES[0], name: 'Revival Blessing asks for a fainted body', p1: lead('Rabsca', 'Revival Blessing', FOUR), p2: QUIET, prepare: fallenMate, step: { p1: 'Revival Blessing', p2: 'Splash' }, replaced: [], awaits: 'p1' },
  { ...DOUBLES[0], name: 'Revival Blessing asks for a fainted body', p1: lead('Rabsca', 'Revival Blessing', FOUR), p2: FOUR, prepare: fallenMate, step: { p1: 'Revival Blessing + Splash', p2: 'Splash + Splash' }, replaced: [], awaits: 'p1' },
];

describe('a line that stops on a replacement request ends with the body the engine sends in', () => {
  test.each(ENDINGS)('$game: $name', async ending => {
    const serialized = await boardOf(ending);
    const [line] = await createLocalTreeExecutor(serialized, ending.ruleset).lines!({ requests: [requestOf([ending.step])], tera: false });
    expect(line.steps.map(step => step.replacement)).toEqual([undefined, ...ending.replaced]);
    expect(line.awaits).toBe(ending.awaits);
    expect(line.end).toBeCloseTo(replayedEnd(serialized, ending.ruleset, line), 12);
    for (const step of line.steps.slice(1)) {
      for (const side of ['p1', 'p2'] as const) {
        const asked = step.replacement === side || step.replacement === 'both';
        if (asked) expect(step[side].slots.some(slot => slot?.kind === 'switch')).toBe(true);
        else expect(step[side].choice).toBe('wait');
      }
    }
  }, 60_000);

  test('doubles: a line that settles asks nobody', async () => {
    const serialized = await boardOf({ format: 'gen9doublescustomgame', p1: FOUR, p2: FOUR });
    const [line] = await createLocalTreeExecutor(serialized).lines!({ requests: [requestOf([{ p1: 'Splash + Splash', p2: 'Splash + Splash' }])], tera: false });
    expect(line.steps).toHaveLength(1);
    expect(line.awaits).toBeUndefined();
  });

  test.each([ENDINGS[1], ENDINGS[8]])('$game: a job sent as a copy gives the same lines, and lines that reach one board share its search', async ending => {
    const serialized = await boardOf(ending);
    const input = { requests: [requestOf([ending.step])], tera: false };
    const choose = vi.spyOn(Battle.prototype, 'choose');
    onTestFinished(() => choose.mockRestore());
    const playedBy = async (requests: LineRequest[]) => {
      choose.mockClear();
      const lines = await createLocalTreeExecutor(serialized, ending.ruleset).lines!({ ...input, requests });
      return { lines, choices: choose.mock.calls.length };
    };
    const one = await playedBy(input.requests);
    const two = await playedBy(structuredClone([...input.requests, ...input.requests]));
    expect(structuredClone(two.lines)).toEqual([...one.lines, ...one.lines]);
    expect(two.choices - one.choices).toBeLessThan(one.choices / 2);
  }, 60_000);
});

interface LineEnds { id: string; turn: number; serialized: string; ruleset: StaticRuleset; input: LinesInput }
const lineEnds = JSON.parse(readFileSync(new URL('./fixtures/line-ends.json', import.meta.url), 'utf-8')) as LineEnds[];

describe('the lines of a searched turn that stopped before a replacement', () => {
  test.each([
    { game: 'singles', id: 'smogtours-gen6ou-655336', turn: 15, lines: [['p2 → Slowbro', 0.728], ['p1 → Landorus-Therian', 0.003], ['p2 → Slowbro', -0.728]] },
    { game: 'singles', id: 'smogtours-gen6ou-655336', turn: 16, lines: [['p1 → Starmie', -0.16]] },
    { game: 'VGC', id: 'gen9vgc2026regi-2630685175', turn: 1, lines: [['p1 → Calyrex-Ice', 0.335]] },
    { game: 'VGC', id: 'gen9vgc2026regi-2630685175', turn: 5, lines: [['p1 → Calyrex-Ice, p1 → Rillaboom', 0.119], ['p1 → Calyrex-Ice', -0.796], ['p1 → Calyrex-Ice', -0.518]] },
  ])('$game $id t$turn: each names the body and ends with it on the field', async ({ id, turn, lines }) => {
    const position = lineEnds.find(entry => entry.id === id && entry.turn === turn)!;
    const played = await createLocalTreeExecutor(position.serialized, position.ruleset).lines!(position.input);
    expect(played.map(line => line.awaits)).toEqual(lines.map(() => undefined));
    expect(played.map(({ steps, end }) => [
      steps.flatMap(({ replacement, p1, p2 }) => (replacement ? [`${replacement} ${(replacement === 'p1' ? p1 : p2).label}`] : [])).join(', '), Number(end.toFixed(3)),
    ])).toEqual(lines);
  }, 120_000);
});

describe('a line step where the request leaves a side one choice', () => {
  test('singles: an Encored last body is marked on the step the lock holds, its free foe and the step before are not', async () => {
    const line = await lineOf('gen6customgame', [mon('Dragonite', ['Tackle', 'Splash'])], [mon('Snorlax', ['Encore', 'Tackle'])],
      () => [{ p1: 'Tackle', p2: 'Encore' }, { p1: 'Tackle', p2: 'Tackle' }]);
    expect(line.steps).toHaveLength(2);
    expect(line.steps.map(step => step.p1.onlyChoice)).toEqual([undefined, [0]]);
    expect(line.steps.map(step => step.p2.onlyChoice)).toEqual([undefined, undefined]);
  });

  test('doubles: the charging slot is marked and its free partner is not', async () => {
    const line = await lineOf('gen6doublescustomgame',
      [mon('Dragonite', ['Solar Beam', 'Splash']), mon('Rillaboom', ['Splash', 'Tackle'])], [mon('Snorlax', ['Splash', 'Tackle']), mon('Blissey', ['Splash', 'Tackle'])],
      labels => [{ p1: labels.find(label => label.startsWith('Solar Beam') && label.endsWith('+ Splash'))!, p2: 'Splash + Splash' }, { p1: 'Solar Beam + Splash', p2: 'Splash + Splash' }]);
    expect(line.steps.map(step => step.p1.onlyChoice)).toEqual([undefined, [0]]);
  });

  test.each([
    { type: 'singles', format: 'gen9customgame', p1: [mon('Rillaboom', ['U-turn', 'Grassy Glide']), mon('Mew', ['Psychic'])], p2: [mon('Snorlax', ['Body Slam', 'Rest']), mon('Eevee', ['Tackle'])], replaces: '→ Mew', foe: 'Body Slam', marked: [0] },
    { type: 'doubles', format: 'gen9doublescustomgame', p1: [mon('Incineroar', ['U-turn', 'Fake Out']), mon('Rillaboom', ['Grassy Glide']), mon('Amoonguss', ['Spore']), mon('Urshifu', ['Close Combat'])], p2: [mon('Urshifu', ['Close Combat']), mon('Amoonguss', ['Spore']), mon('Rillaboom', ['Grassy Glide']), mon('Incineroar', ['Fake Out'])], replaces: '→ Amoonguss', foe: 'Close Combat', marked: undefined },
  ])('$type: the side that waits while the other sends a body in carries none', async ({ format, p1, p2, replaces, foe, marked }) => {
    const line = await lineOf(format, p1, p2, labels => {
      const { own, other } = split(labels);
      return [{ p1: own.find(label => label.includes('U-turn'))!, p2: other.find(label => label.startsWith(foe))! }, { p1: replaces, p2: '(waiting)' }];
    });
    expect(line.steps[1].replacement).toBe('p1');
    expect(line.steps[1].p2.onlyChoice).toBeUndefined();
    expect(line.steps[1].p1.onlyChoice).toEqual(marked);
  });
});

describe('tree-score', () => {
  interface Position { serialized: string; tera: EvalSettings['tera']; sleepClause: boolean; ruleset: StaticRuleset }

  const fixture = (name: string): Position =>
    JSON.parse(readFileSync(new URL(`./fixtures/positions/${name}.json`, import.meta.url), 'utf-8')) as Position;

  const saved = process.env.EVAL_TREE_SCORE;
  afterEach(() => {
    if (saved === undefined) delete process.env.EVAL_TREE_SCORE;
    else process.env.EVAL_TREE_SCORE = saved;
  });

  async function search(position: Position, form?: string): Promise<EvalResult> {
    if (form === undefined) delete process.env.EVAL_TREE_SCORE;
    else process.env.EVAL_TREE_SCORE = form;
    return searchTreesOrchestrated(createLocalTreeExecutor(position.serialized, position.ruleset), {
      depth: 1, samples: 1, mode: 'mcts', tera: position.tera, sleepClause: position.sleepClause, ruleset: position.ruleset, prove: false,
    });
  }

  describe('the score form on tree turns', () => {
    test('visits keeps today’s score, game reads the clamped game value, mix their midpoint; the rankings stay', { timeout: 180_000 }, async () => {
      const position = fixture('smogtours-gen6ou-649664-t14-g1');
      const visits = await search(position);
      expect(await search(position, 'visits')).toEqual(visits);
      const game = await search(position, 'game');
      expect(visits.gameValue).toBeDefined();
      // The matrix mode's score (ranking/order.ts toResult): the game value clamped into [v1, v2].
      const v1 = Math.max(...visits.perSide.p1.map(row => row.worstCase));
      const v2 = -Math.max(...visits.perSide.p2.map(row => row.worstCase));
      const clamped = Math.min(Math.max(v1, v2), Math.max(Math.min(v1, v2), visits.gameValue!));
      expect(game.score).not.toBe(visits.score);
      expect(game.score).toBeCloseTo(clamped, 12);
      expect(game.perSide).toEqual(visits.perSide);
      const mix = await search(position, 'mix');
      expect(mix.score).toBeCloseTo((visits.score + game.score) / 2, 12);
      expect(mix.perSide).toEqual(visits.perSide);
    });

    test('the single-tree path reads the same switch', { timeout: 120_000 }, () => {
      const position = fixture('smogtours-gen6ou-649664-t14-g1');
      const settings: EvalSettings = {
        depth: 1, samples: 1, mode: 'mcts', tera: position.tera, sleepClause: position.sleepClause, ruleset: position.ruleset, prove: false,
      };
      delete process.env.EVAL_TREE_SCORE;
      const visits = mctsSearch(position.serialized, settings);
      process.env.EVAL_TREE_SCORE = 'game';
      const game = mctsSearch(position.serialized, settings);
      const v1 = Math.max(...visits.perSide.p1.map(row => row.worstCase));
      const v2 = -Math.max(...visits.perSide.p2.map(row => row.worstCase));
      const clamped = Math.min(Math.max(v1, v2), Math.max(Math.min(v1, v2), visits.gameValue!));
      expect(game.score).not.toBe(visits.score);
      expect(game.score).toBeCloseTo(clamped, 12);
      expect(game.perSide).toEqual(visits.perSide);
    });

    test('a typo in the switch throws', async () => {
      await expect(search(fixture('smogtours-gen6ou-649664-t14-g1'), 'games')).rejects.toThrow(/visits, game or mix/);
    });
  });
});

describe('verify-spread-scenes', () => {
  interface Scene {
    id: string;
    turn: number;
    serialized: string;
    tera: EvalSettings['tera'];
    sleepClause: boolean;
    keepPlayed: EvalSettings['keepPlayed'];
    played: PlayedTurn;
    sacks: Parameters<typeof analyzeTurn>[0]['sacks'];
  }

  const scene = (name: string) =>
    JSON.parse(readFileSync(new URL(`./fixtures/positions/${name}.json`, import.meta.url), 'utf-8')) as Scene;

  const settingsOf = (position: Scene): EvalSettings => ({
    depth: 1, samples: 1, mode: 'mcts', tera: position.tera, sleepClause: position.sleepClause, keepPlayed: position.keepPlayed ?? undefined,
  });

  async function search(position: Scene): Promise<EvalResult> {
    return searchTreesOrchestrated(createLocalTreeExecutor(position.serialized), settingsOf(position));
  }

  function flat(position: Scene, result: EvalResult) {
    return analyzeTurn({
      turn: position.turn, result, played: position.played, playedOutcome: null,
      scoreBefore: result.score, scoreAfter: null, sacks: position.sacks,
    });
  }

  const blendedValue = (value: EvalCellValue) =>
    value.blend!.classes.reduce((sum, cls) => sum + cls.weight * (cls.deepened ?? cls.leafSum / cls.count), 0);

  describe('verify scenes: hidden lengths', () => {
    test("2629703929 t8 (VGC): the Sleep Powder cell reads every sleep counter (MC 0.585 ± 0.079)", { timeout: 300_000 }, async () => {
      // Reference 0.5847 (24 draws, answers off); band 2.5 SE (0.079): 0.39 to 0.78.
      const position = scene('gen9vgc2026regi-2629703929-t8');
      const local = createLocalTreeExecutor(position.serialized);
      const rounds: EvalCellJob[][] = [];
      const executor: TreeExecutor = { ...local, evalCells: async (jobs, onDone) => { rounds.push(jobs); return local.evalCells(jobs, onDone); } };
      await searchTreesOrchestrated(executor, settingsOf(position));
      const verify = rounds.find(jobs => jobs.length > 0 && jobs.every(job => job.deepen !== undefined && !job.plain))!;
      const template = verify.find(job => job.p1Choice === 'move heatwave, move flareblitz 2' && job.p2Choice === 'move rockslide, move sleeppowder 1') ?? verify[0];
      const [old] = await local.evalCells([{ ...template, p1Choice: 'move heatwave, move flareblitz 1', p2Choice: 'move rockslide, move sleeppowder 1' }], () => {});
      expect(Math.abs(blendedValue(old) - 0.5847)).toBeLessThan(2.5 * 0.079);
    });

    test.fails("2629703929 t8 (VGC): the tiers the fresh reference grades, p1 a mistake and p2 at least an inaccuracy", { timeout: 300_000 }, async () => {
      const position = scene('gen9vgc2026regi-2629703929-t8');
      const analysis = flat(position, await search(position));
      expect(analysis.p1.tier).toBe('mistake');
      expect(analysis.p2.tier ?? null).not.toBeNull();
    });
  });
});
