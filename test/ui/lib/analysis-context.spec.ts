import { describe, expect, test } from 'vitest';
import { allTurnEvents, detectRolls, type EvalResult, summarizeTurn } from '@fulllifegames/eval-engine';
import type { TurnSnapshot } from '@fulllifegames/replay-core';
import {
  analyzeTurnAt,
  buildAnalysisContext,
  computeGameReportData,
  turnFaintedFraction,
  type AnalysisGraphData,
  type TurnAnalysisContext,
} from '../../../src/lib/analysis-context';
import { evalGraph, evalResult } from '../fixtures/eval-result';
import {
  applyTeamSheetToInfo, enrichTeamInfos, inferOpponentTeam, manualMove, parseReplayLog, type OpponentTeamInfo, type SmogonUsageStats, usageForGame,
} from '@fulllifegames/replay-core';
import { guessedMovesOf } from '../../../src/lib/team-knowledge';
import { replayData as replayOf, replayFixture, type ReplayKind } from '../fixtures/replay';

describe('analysis-context', () => {
  const { replayData, snapshots } = replayFixture('singles');

  const nearResult = (score: number): EvalResult => evalResult('singles', {
    score,
    unanswered: { p1: [], p2: [], nearDecided: { side: 'p1', species: 'Medicham-Mega', odds: 0.9, removes: 'Keldeo' } },
  });

  const graphWith = (faintedFractions: (number | null)[] | undefined): AnalysisGraphData => {
    const full = evalGraph('singles');
    const turns = snapshots.length;
    const scores = full.scores.slice(0, turns);
    return {
      scores, results: scores.map(score => nearResult(score)),
      played: scores.map(() => null), playedOutcome: scores.map(() => null),
      verified: scores.map(() => null), sensitivity: scores.map(() => null),
      ...(faintedFractions ? { faintedFractions } : {}),
    };
  };

  const contextWith = (turnSnapshots: TurnSnapshot[]): TurnAnalysisContext => ({
    snapshots: turnSnapshots,
    turnEventsIndex: allTurnEvents(replayData.log),
    activesForTurn: () => null,
    playedHistory: { p1: [], p2: [] },
  });

  const nearAt = (turn: number, graph: AnalysisGraphData, context: TurnAnalysisContext) =>
    analyzeTurnAt({ turn, graph, context, includeSacks: false })?.p1.nearDecided;

  describe('analyzeTurnAt passes the phase of the turn', () => {
    test('the sweep\'s recorded share decides: none fallen keeps the near sentence quiet, a quarter lets it speak', () => {
      const graph = graphWith(snapshots.map((_, index) => (index === 1 ? 0.25 : 0)));
      const context = contextWith(snapshots);
      expect(nearAt(1, graph, context)?.announce).toBe(false);
      expect(nearAt(2, graph, context)?.announce).toBe(true);
    });

    test('without a recorded share (a manual mode never records one) the pre-turn snapshot counts the fallen bodies', () => {
      const fallen = structuredClone(snapshots);
      for (const pokemon of fallen[1].p2.pokemon.slice(0, 3)) pokemon.fainted = true;
      const context = contextWith(fallen);
      for (const graph of [graphWith(undefined), graphWith(snapshots.map(() => null))]) {
        expect(nearAt(1, graph, context)?.announce).toBe(false);
        expect(nearAt(2, graph, context)?.announce).toBe(true);
      }
    });
  });

  // A VGC side brings four of the six bodies team preview lists; the protocol's |teamsize| line names how many.
  describe('the fallback share counts the bodies each side brought', () => {
    const vgc = replayOf('vgc');
    vgc.log = vgc.log.replace('|teampreview\n', '|teampreview|4\n|teamsize|p1|4\n|teamsize|p2|4\n');
    const vgcSnapshots = parseReplayLog(vgc.log);
    const vgcGraph: AnalysisGraphData = {
      scores: vgcSnapshots.map(() => 0.3),
      results: vgcSnapshots.map(() => evalResult('doubles', {
        score: 0.3,
        unanswered: { p1: [], p2: [], nearDecided: { side: 'p1', species: 'Raichu', odds: 0.9, removes: 'Bulbasaur' } },
      })),
      played: vgcSnapshots.map(() => null), playedOutcome: vgcSnapshots.map(() => null),
      verified: vgcSnapshots.map(() => null), sensitivity: vgcSnapshots.map(() => null),
    };

    test('VGC: two of the eight brought bodies fallen is a quarter, so the near sentence speaks', () => {
      const fallen = structuredClone(vgcSnapshots);
      for (const pokemon of fallen[1].p2.pokemon.slice(0, 2)) pokemon.fainted = true;
      expect(turnFaintedFraction(vgcGraph, fallen, 2)).toBe(0.25);
      expect(nearAt(2, vgcGraph, contextWith(fallen))?.announce).toBe(true);
    });

    test('singles: the protocol says six per side, the listed six, so the share is unchanged', () => {
      const fallen = structuredClone(snapshots);
      for (const pokemon of fallen[1].p2.pokemon.slice(0, 3)) pokemon.fainted = true;
      expect(turnFaintedFraction(graphWith(undefined), fallen, 2)).toBe(3 / 12);
    });
  });

  describe('the report walk speaks the forced-win sentence once', () => {
    test('a proof under 0.9 that speaks on the first turn stays quiet on the next', () => {
      const forcedWin = {
        side: 'p1' as const, turns: 5, mass: 0.8, caveat: 'barring-crit' as const, engineScore: -0.95, states: 40,
        open: { side: 'p1' as const, moveId: 'hydropump', label: 'Hydro Pump', odds: 0.8, kind: 'hit' as const },
      };
      const turns = snapshots.length;
      const graph: AnalysisGraphData = {
        scores: Array.from({ length: turns }, () => 0.7875),
        results: Array.from({ length: turns }, () => evalResult('singles', { score: 0.7875, forcedWin })),
        played: Array.from({ length: turns }, () => null), playedOutcome: Array.from({ length: turns }, () => null),
        verified: Array.from({ length: turns }, () => null), sensitivity: Array.from({ length: turns }, () => null),
      };
      const walk = computeGameReportData({ replayData, graph, context: contextWith(snapshots), winner: 'p1', tendencies: null });
      expect(walk?.analyses[0]?.p1.forcedWin?.announce).toBe(true);
      expect(walk?.analyses[1]?.p1.forcedWin?.announce).toBe(false);
    });
  });

  test('a disguised body is read as itself: the actives, the move history and the roll of its hit', () => {
    const log = [
      '|gametype|singles', '|player|p1|Alice|', '|player|p2|Bob|', '|gen|9', '|poke|p1|Zoroark-Hisui, M|', '|poke|p1|Kingambit, M|', '|poke|p2|Snorlax, M|', '|teampreview', '|start',
      '|switch|p1a: Kingambit|Kingambit, M|100/100', '|switch|p2a: Snorlax|Snorlax, M|100/100', '|turn|1',
      '|move|p1a: Kingambit|Hyper Voice|p2a: Snorlax', '|-crit|p2a: Snorlax', '|-damage|p2a: Snorlax|60/100', '|move|p2a: Snorlax|Tackle|p1a: Kingambit', '|-damage|p1a: Kingambit|60/100', '|replace|p1a: Trick|Zoroark-Hisui, M', '|upkeep', '|turn|2',
    ].join('\n');
    const played = [{ p1: { kind: 'move' as const, name: 'Hyper Voice' }, p2: { kind: 'move' as const, name: 'Tackle' } }];
    const turnEventsIndex = allTurnEvents(log);
    const context = buildAnalysisContext({ snapshots: parseReplayLog(log), turnEventsIndex, graphPlayed: played, replayGen: 9, mod: undefined, guessed: { p1: [], p2: [] } });
    expect(context.activesForTurn(1)).toMatchObject({ p1: 'Zoroark-Hisui', p2: 'Snorlax' });
    expect(context.playedHistory.p1[0]).toMatchObject({ attacker: 'Zoroark-Hisui', moveId: 'hypervoice', defender: 'Snorlax' });
    expect(context.playedHistory.p2[0]).toMatchObject({ attacker: 'Snorlax', defender: 'Zoroark-Hisui' });
    expect(detectRolls(turnEventsIndex[1], context.snapshots[0], 9).hits.map(hit => [hit.attacker, hit.target])).toEqual([['Zoroark-Hisui', 'Snorlax'], ['Snorlax', 'Zoroark-Hisui']]);
  });

  describe('analyzeTurnAt passes the rolls of the turn', () => {
    test('singles: a crit on turn 1 is a roll for p1, a turn without dice rolled for nobody', () => {
      const critLog = replayData.log.replace('|-damage|p2a: Kingambit|55/100', () => '|-crit|p2a: Kingambit\n|-damage|p2a: Kingambit|55/100');
      const context = { ...contextWith(snapshots), turnEventsIndex: allTurnEvents(critLog) };
      const graph = graphWith(undefined);
      expect(analyzeTurnAt({ turn: 1, graph, context, includeSacks: true })?.rolledFor).toEqual({ p1: true, p2: false });
      expect(analyzeTurnAt({ turn: 2, graph, context, includeSacks: true })?.rolledFor).toEqual({ p1: false, p2: false });
    });

    test('VGC: a crit on p2a favors p1, and the report walk carries the same rolls as the card', () => {
      const vgc = replayOf('vgc');
      vgc.log = vgc.log.replace('|switch|p2b: Ivysaur|Ivysaur, L50|100/100', () =>
        '|switch|p2b: Ivysaur|Ivysaur, L50|100/100\n|move|p1a: Raichu|Thunderbolt|p2a: Squirtle\n|-crit|p2a: Squirtle\n|-damage|p2a: Squirtle|20/100');
      const vgcSnapshots = parseReplayLog(vgc.log);
      const graph: AnalysisGraphData = {
        scores: vgcSnapshots.map(() => 0.1), results: vgcSnapshots.map(() => evalResult('doubles', { score: 0.1 })),
        played: vgcSnapshots.map(() => null), playedOutcome: vgcSnapshots.map(() => null),
        verified: vgcSnapshots.map(() => null), sensitivity: vgcSnapshots.map(() => null),
      };
      const context: TurnAnalysisContext = {
        snapshots: vgcSnapshots, turnEventsIndex: allTurnEvents(vgc.log), activesForTurn: () => null, playedHistory: { p1: [], p2: [] },
      };
      expect(analyzeTurnAt({ turn: 2, graph, context, includeSacks: true })?.rolledFor).toEqual({ p1: true, p2: false });
      const walk = computeGameReportData({ replayData: vgc, graph, context, winner: 'p1', tendencies: null });
      expect(walk?.analyses[1]?.rolledFor).toEqual({ p1: true, p2: false });
    });
  });
});

const walkOver = (kind: ReplayKind, scores: number[], decidedAt: Set<number>, forcedAt: Set<number> = new Set(), mass = 1) => {
  const { replayData, snapshots } = replayFixture(kind);
  const format = kind === 'singles' ? 'singles' : 'doubles';
  const results: EvalResult[] = scores.map((score, index) => evalResult(format, {
    score,
    unanswered: { p1: [], p2: [], ...(decidedAt.has(index + 1) ? { decided: { side: 'p1' as const, species: 'Calyrex-Ice' } } : {}) },
    ...(forcedAt.has(index + 1) ? { forcedWin: { side: 'p1' as const, turns: 1, mass, caveat: 'sampled-rolls' as const, engineScore: 1, states: 6 } } : {}),
  }));
  const graph: AnalysisGraphData = {
    scores, results,
    played: scores.map(() => null), playedOutcome: scores.map(() => null),
    verified: scores.map(() => null), sensitivity: scores.map(() => null),
  };
  const context: TurnAnalysisContext = {
    snapshots, turnEventsIndex: allTurnEvents(replayData.log), activesForTurn: () => null, playedHistory: { p1: [], p2: [] },
  };
  return computeGameReportData({ replayData, graph, context, winner: 'p1', tendencies: null })!.analyses;
};

describe('the walk speaks a side\'s decided sentence again after the board left the decided zone', () => {
  for (const kind of ['singles', 'vgc'] as const) {
    test(`${kind}: decided, the bar falls under 0.7, decided again: the second stage speaks`, () => {
      const walk = walkOver(kind, [0.8, 0.8, -0.2, 0.8, 0.8], new Set([1, 4]));
      expect(walk[0]?.p1.decided?.announce).toBe(true);
      expect(walk[3]?.p1.decided?.announce).toBe(true);
    });

    test(`${kind}: a bar that holds keeps the second stage quiet (2663093831 t12 and t13)`, () => {
      const walk = walkOver(kind, [0.8, 0.8, 0.75, 0.8, 0.8], new Set([1, 4]));
      expect(walk[0]?.p1.decided?.announce).toBe(true);
      expect(walk[3]?.p1.decided?.announce).toBe(false);
    });
  }

  test('doubles (2630685175 t7 to t11): a proof spoken before the fall no longer mutes the later decided stage, and a new proof speaks', () => {
    const walk = walkOver('vgc', [0.9, 1, -0.9, 0.85, 0.99, 1], new Set([1, 5]), new Set([2, 6]));
    expect(walk[1]?.p1.forcedWin?.announce).toBe(true);
    expect(walk[4]?.p1.decided?.announce).toBe(true);
    expect(walk[5]?.p1.forcedWin?.announce).toBe(true);
  });

  for (const kind of ['singles', 'vgc'] as const) {
    test(`${kind}: a proof spoken while the bar sits under 0.7 speaks once, not on every turn`, () => {
      const walk = walkOver(kind, [0.65, 0.65, 0.65, 0.65], new Set(), new Set([1, 2, 3, 4]), 0.75);
      expect(walk.map(analysis => analysis?.p1.forcedWin?.announce)).toEqual([true, false, false, false]);
    });
  }
});

const GEN6_ACTIVES = (gen: number) => ({ p1: null, p2: null, gen });

function rolledFor(kind: 'singles' | 'doubles', actives: TurnAnalysisContext['activesForTurn']) {
  const { snapshots } = replayFixture(kind);
  const full = evalGraph(kind);
  const scores = full.scores.slice(0, snapshots.length);
  const graph: AnalysisGraphData = {
    scores, results: scores.map(score => evalResult(kind, { score })),
    played: scores.map(() => null), playedOutcome: scores.map(() => null),
    verified: scores.map(() => null), sensitivity: scores.map(() => null),
  };
  const turnEventsIndex: string[][] = snapshots.map(() => []);
  turnEventsIndex[1] = ['|move|p1a: Raichu|Thunder Wave|p2a: Bulbasaur', '|-status|p2a: Bulbasaur|par'];
  const context: TurnAnalysisContext = {
    snapshots: snapshots as TurnSnapshot[], turnEventsIndex, activesForTurn: actives, playedHistory: { p1: [], p2: [] },
  };
  return analyzeTurnAt({ turn: 1, graph, context, includeSacks: false })?.rolledFor;
}

describe.each(['singles', 'doubles'] as const)('the context hands the generation to the dice detection, %s', kind => {
  test('Gen 6: a sure Thunder Wave is no roll; Gen 9: its 90% is; no generation keeps the old reading', () => {
    expect(rolledFor(kind, () => GEN6_ACTIVES(6))).toEqual({ p1: false, p2: false });
    expect(rolledFor(kind, () => GEN6_ACTIVES(9))).toEqual({ p1: true, p2: false });
    expect(rolledFor(kind, () => null)).toEqual({ p1: true, p2: false });
  });
});

const FORCED: Record<ReplayKind, NonNullable<EvalResult['forcedWin']>> = {
  singles: { side: 'p1', turns: 2, mass: 1, caveat: 'sampled-rolls', delay: 'protect', delayName: 'Protect', engineScore: 0.4, states: 4 },
  doubles: {
    side: 'p1', turns: 2, mass: 1, caveat: 'sampled-rolls', delay: 'protect', delayName: 'Protect', engineScore: 0.4, states: 4,
    choice: 'move heatwave, move aquajet 1', choiceNames: { first: 'Aqua Jet', partner: 'Heat Wave' },
  },
  vgc: {
    side: 'p1', turns: 2, mass: 1, caveat: 'sampled-rolls', delay: 'detect', delayName: 'Detect', engineScore: 0.4, states: 4,
    choice: 'move heatwave, move aquajet 1', choiceNames: { first: 'Aqua Jet', partner: 'Heat Wave' },
  },
};

describe.each(['singles', 'doubles', 'vgc'] as const)('%s: the delay clause on the card and in the Game review', kind => {
  const { replayData, snapshots } = replayFixture(kind);
  const forcedWin = FORCED[kind];
  const game: 'singles' | 'doubles' = kind === 'singles' ? 'singles' : 'doubles';
  const graph: AnalysisGraphData = {
    scores: snapshots.map(() => 0.95),
    results: snapshots.map(() => evalResult(game, { score: 0.95, forcedWin })),
    played: snapshots.map(() => null), playedOutcome: snapshots.map(() => null),
    verified: snapshots.map(() => null), sensitivity: snapshots.map(() => null),
  };
  const context: TurnAnalysisContext = { snapshots, turnEventsIndex: allTurnEvents(replayData.log), activesForTurn: () => null, playedHistory: { p1: [], p2: [] } };
  const stall = forcedWin.delayName!;
  const count = (text: string, part: string): number => text.split(part).length - 1;

  test('the card says it once, with the stall the engine named', () => {
    const analysis = analyzeTurnAt({ turn: 1, graph, context, includeSacks: false });
    expect(analysis?.p1.forcedWin?.delayName).toBe(stall);
    const card = summarizeTurn(analysis!, [replayData.players[0], replayData.players[1]]);
    expect(count(card, `a repeated ${stall} only delays it`)).toBe(1);
    expect(card).toContain(`wins within 2 turns against every reply on the sampled rolls; a repeated ${stall} only delays it.`);
    expect(count(card, 'The winning line is Aqua Jet, which strikes first, with Heat Wave beside it.')).toBe(forcedWin.choiceNames ? 1 : 0);
  });

  // The doubles fixture is two turns long, under the three a report needs.
  test.skipIf(kind === 'doubles')('the Game review says it once, in the past tense', () => {
    const walk = computeGameReportData({ replayData, graph, context, winner: 'p1', tendencies: null });
    const summary = walk!.report.summary;
    expect(count(summary, `a repeated ${stall} only delayed it`)).toBe(1);
    expect(summary).toContain(`every reply lost within 2 turns on the sampled rolls; a repeated ${stall} only delayed it.`);
    expect(count(summary, 'The winning line was Aqua Jet, which struck first, with Heat Wave beside it.')).toBe(forcedWin.choiceNames ? 1 : 0);
  });
});

const usageOf = (moves: Record<string, Record<string, number>>, format = 'gen9ou'): SmogonUsageStats => ({
  format, month: '2026-01', source: '',
  pokemon: Object.fromEntries(Object.entries(moves).map(([species, shares]) => [species.toLowerCase().replace(/[^a-z0-9]/g, ''), {
    species, rawCount: 1000, abilities: [], items: [], spreads: [],
    moves: Object.entries(shares).map(([value, probability]) => ({ value, probability, sourceDetail: 'usage' })),
  }])),
});

const teamsOf = (log: string, usage: SmogonUsageStats) =>
  enrichTeamInfos({ p1: inferOpponentTeam(log, 'p1'), p2: inferOpponentTeam(log, 'p2') }, usage, null, {});

function guessedAt(log: string, usage: SmogonUsageStats | null, teams: { p1: OpponentTeamInfo; p2: OpponentTeamInfo }, turn = 1) {
  const context = buildAnalysisContext({
    snapshots: parseReplayLog(log), turnEventsIndex: allTurnEvents(log), graphPlayed: [], replayGen: 9, mod: undefined,
    guessed: { p1: guessedMovesOf(teams.p1, usage), p2: guessedMovesOf(teams.p2, usage) },
  });
  return context.guessedMovesAt?.(turn);
}

const SINGLES_LOG = [
  '|gametype|singles', '|player|p1|Alice|', '|player|p2|Bob|', '|gen|9', '|poke|p1|Tornadus-Therian, M|', '|poke|p2|Snorlax, M|', '|teampreview', '|start',
  '|switch|p1a: Tornadus|Tornadus-Therian, M|100/100', '|switch|p2a: Snorlax|Snorlax, M|100/100', '|turn|1',
  '|move|p1a: Tornadus|U-turn|p2a: Snorlax', '|turn|2', '|move|p1a: Tornadus|Taunt|p2a: Snorlax', '|turn|3',
].join('\n');

const SINGLES_USAGE = usageOf({
  'Tornadus-Therian': { Hurricane: 0.95, 'Hidden Power Ice': 0.949, Taunt: 0.6, 'U-turn': 0.5, 'Heat Wave': 0.4 },
  Snorlax: { 'Body Slam': 0.8, Rest: 0.7, Curse: 0.6, Crunch: 0.5 },
});

describe('the moves the app guessed, by turn and slot', () => {
  test('singles: a move at 95 % of players counts as known, one just under it stays a guess, with the Hidden Power type', () => {
    const teams = teamsOf(SINGLES_LOG, SINGLES_USAGE);
    expect(guessedAt(SINGLES_LOG, SINGLES_USAGE, teams)).toEqual({
      p1: [{ slot: 0, species: 'Tornadus-Therian', moves: ['hiddenpowerice'] }], p2: [{ slot: 0, species: 'Snorlax', moves: ['bodyslam', 'rest', 'curse', 'crunch'] }],
    });
  });

  test('a move the log shows only on a later turn is known on the first', () => {
    const teams = teamsOf(SINGLES_LOG, SINGLES_USAGE);
    expect(teams.p1.pokemon[0].moves.map(move => [move.name, move.source])).toContainEqual(['Taunt', 'revealed']);
    expect(guessedAt(SINGLES_LOG, SINGLES_USAGE, teams)?.p1[0].moves).not.toContain('taunt');
  });

  test('a team sheet and an edit make their moves known; without usage data every guess stays', () => {
    const teams = teamsOf(SINGLES_LOG, SINGLES_USAGE);
    const sheet = applyTeamSheetToInfo(teams.p2, [{ species: 'Snorlax', name: 'Snorlax', moves: ['Body Slam', 'Rest', 'Curse', 'Crunch'] } as never]);
    const edited = { ...teams.p1, pokemon: teams.p1.pokemon.map(mon => ({ ...mon, moves: mon.moves.map(move => (move.name === 'Hidden Power Ice' ? manualMove(move.name) : move)) })) };
    expect(guessedAt(SINGLES_LOG, SINGLES_USAGE, { p1: edited, p2: sheet })).toEqual({ p1: [], p2: [] });
    expect(guessedAt(SINGLES_LOG, null, teams)?.p1[0].moves).toEqual(['hurricane', 'hiddenpowerice']);
  });

  test('doubles: the list follows the slot, not the order of the team, and a fainted slot keeps its partner in place', () => {
    const log = [
      '|gametype|doubles', '|player|p1|Alice|', '|player|p2|Bob|', '|gen|9', '|poke|p1|Incineroar, M|', '|poke|p1|Rillaboom, M|', '|poke|p2|Amoonguss, M|', '|poke|p2|Snorlax, M|', '|teampreview', '|start',
      '|switch|p1a: Rillaboom|Rillaboom, M|100/100', '|switch|p1b: Incineroar|Incineroar, M|100/100', '|switch|p2a: Amoonguss|Amoonguss, M|100/100', '|switch|p2b: Snorlax|Snorlax, M|100/100', '|turn|1',
      '|move|p1a: Rillaboom|Fake Out|p2a: Amoonguss', '|faint|p2a: Amoonguss', '|upkeep', '|turn|2',
    ].join('\n');
    const usage = usageOf({ Incineroar: { 'Knock Off': 0.9 }, Rillaboom: { 'Wood Hammer': 0.9 }, Amoonguss: { Spore: 0.9 }, Snorlax: { Curse: 0.9 } }, 'gen9doublesou');
    const teams = teamsOf(log, usage);
    expect(guessedAt(log, usage, teams, 1)).toEqual({
      p1: [{ slot: 0, species: 'Rillaboom', moves: ['woodhammer'] }, { slot: 1, species: 'Incineroar', moves: ['knockoff'] }],
      p2: [{ slot: 0, species: 'Amoonguss', moves: ['spore'] }, { slot: 1, species: 'Snorlax', moves: ['curse'] }],
    });
    expect(guessedAt(log, usage, teams, 2)?.p2).toEqual([{ slot: 1, species: 'Snorlax', moves: ['curse'] }]);
  });

  test('a Transform copy holds no guessed move, its opponent keeps its own', () => {
    const log = [
      '|gametype|singles', '|player|p1|Alice|', '|player|p2|Bob|', '|gen|9', '|poke|p1|Ditto|', '|poke|p2|Snorlax, M|', '|teampreview', '|start',
      '|switch|p1a: Ditto|Ditto|100/100', '|switch|p2a: Snorlax|Snorlax, M|100/100', '|-transform|p1a: Ditto|p2a: Snorlax|[from] ability: Imposter', '|turn|1',
    ].join('\n');
    const usage = usageOf({ Ditto: { Transform: 0.9 }, Snorlax: { Curse: 0.9 } });
    const teams = teamsOf(log, usage);
    expect(guessedMovesOf(teams.p1, usage)).toEqual([{ species: 'Ditto', moves: ['transform'] }]);
    expect(guessedAt(log, usage, teams)).toEqual({ p1: [], p2: [{ slot: 0, species: 'Snorlax', moves: ['curse'] }] });
  });

  test('a held stone reads the share of the forme it makes, no stone the species alone', () => {
    const usage = usageForGame([usageOf({ Latias: { Roost: 0.5 }, 'Latias-Mega': { Roost: 0.99 } }, 'gen6ou')], 'gen6ou')!;
    const latias = (item: string): OpponentTeamInfo => {
      const team = inferOpponentTeam(SINGLES_LOG, 'p1');
      const moves = [{ name: 'Roost', source: 'guessed' as const }];
      return { ...team, pokemon: [{ ...team.pokemon[0], species: 'Latias', item: { value: item, source: item ? 'revealed' : 'unknown' }, moves }] };
    };
    expect(guessedMovesOf(latias('Latiasite'), usage)).toEqual([]);
    expect(guessedMovesOf(latias('Leftovers'), usage)).toEqual([{ species: 'Latias', moves: ['roost'] }]);
  });
});
