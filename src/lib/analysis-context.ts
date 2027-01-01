import { toID } from '@pkmn/dex';
import {
  speciesBaseId, teamSizes, type GameRules, type PokemonSnapshot, type ReplayData, type RulesMod, type TurnSnapshot,
} from '@fulllifegames/replay-core';
import {
  analyzeTurn, decidedSeenKey, diceEventTurns, forcedWinSeenKey, forcedWinSpeaks, PAYOFF_WINDOW, unansweredSeenKey, type TurnAnalysis, detectSacks,
  type PlayedTurn, type StreakHistoryEntry, buildGameReport, type GameReport, computeRead, type EvalResult, noteSpokenClaim, releaseBrokenClaims,
  detectRolls, rollToCopy, type BiggestRoll, type RollFlip, type GuessedSlot,
} from '@fulllifegames/eval-engine';
import type { GuessedMoves } from './team-knowledge';

export interface AnalysisGraphData {
  results: (EvalResult | null)[];
  scores: (number | null)[];
  played: (PlayedTurn | null)[];
  playedOutcome: (number | null)[];
  verified: Parameters<typeof analyzeTurn>[0]['verified'][];
  sensitivity: Parameters<typeof analyzeTurn>[0]['sensitivity'][];
  faintedFractions?: (number | null)[];
  /** Score of the next root with the biggest roll's die turned over; the report's sentence reads it. */
  rollFlip?: RollFlip | null;
}

// From the protocol's `|teamsize|` line (VGC: 4 of the 6 team preview lists); null for a side the log does not size.
function broughtCounts(snapshots: TurnSnapshot[]): { p1: number | null; p2: number | null } {
  return teamSizes(snapshots[0]?.log ?? []);
}

/** The turn's phase for the near sentence: the sweep's measure, else the fallen share of the bodies brought. */
export function turnFaintedFraction(graph: AnalysisGraphData, snapshots: TurnSnapshot[], turn: number): number | null {
  const recorded = graph.faintedFractions?.[turn - 1];
  if (recorded !== undefined && recorded !== null) return recorded;
  const snapshot = snapshots[turn - 1]?.standing ?? snapshots[turn - 1];
  if (!snapshot) return null;
  const brought = broughtCounts(snapshots);
  const total = (brought.p1 ?? snapshot.p1.pokemon.length) + (brought.p2 ?? snapshot.p2.pokemon.length);
  const fallen = [...snapshot.p1.pokemon, ...snapshot.p2.pokemon].filter(pokemon => pokemon.fainted).length;
  return total > 0 ? fallen / total : null;
}

/** The share of every swept turn as the turn card takes it (only the auto engine records its phase in the graph). */
export function graphFaintedFractions(graph: AnalysisGraphData, snapshots: TurnSnapshot[]): (number | null)[] {
  return graph.scores.map((_, index) => turnFaintedFraction(graph, snapshots, index + 1));
}

export interface TurnAnalysisContext {
  guessedMovesAt?: (turn: number) => Parameters<typeof analyzeTurn>[0]['guessedMoves'];
  snapshots: TurnSnapshot[];
  turnEventsIndex: string[][];
  activesForTurn: (turn: number) => Parameters<typeof analyzeTurn>[0]['actives'];
  playedHistory: { p1: (StreakHistoryEntry | null)[]; p2: (StreakHistoryEntry | null)[] };
}

type TurnReads = NonNullable<Parameters<typeof analyzeTurn>[0]['reads']>;
export type ReplayTendencies = NonNullable<Parameters<typeof analyzeTurn>[0]['tendencies']>;

function protocolInputs(turn: number, context: TurnAnalysisContext, includeSacks: boolean) {
  const events = context.turnEventsIndex[turn];
  const before = context.snapshots[turn - 1] ?? null;
  const actives = context.activesForTurn(turn);
  const rules = actives ? { gen: actives.gen, mod: actives.mod } : undefined;
  return {
    ...(includeSacks && rules ? { sacks: detectSacks(events ?? [], before, rules) } : {}),
    ...(events ? { rolls: detectRolls(events, before, actives?.gen, actives?.mod) } : {}),
  };
}

// undefined keeps the dice markers as the protocol shows them.
function replayRulesOf(context: TurnAnalysisContext): { gen?: number; mod?: RulesMod } {
  for (let turn = 1; turn < context.snapshots.length; turn++) {
    const actives = context.activesForTurn(turn);
    if (actives) return { gen: actives.gen, mod: actives.mod };
  }
  return {};
}

export function analyzeTurnAt(args: {
  turn: number;
  graph: AnalysisGraphData;
  context: TurnAnalysisContext;
  includeSacks: boolean;
  reads?: TurnReads | null;
  tendencies?: ReplayTendencies | null;
  unansweredSeen?: Set<string>;
  decidedSeen?: Set<string>;
}): TurnAnalysis | null {
  const { turn, graph, context } = args;
  const result = graph.results[turn - 1];
  const scoreBefore = graph.scores[turn - 1];
  if (!result || scoreBefore === null) return null;
  return analyzeTurn({
    turn,
    result,
    played: graph.played[turn - 1] ?? null,
    playedOutcome: graph.playedOutcome[turn - 1] ?? null,
    futureOutcomes: graph.playedOutcome
      .slice(turn, turn + PAYOFF_WINDOW)
      .map(value => value ?? null),
    verified: graph.verified[turn - 1] ?? null,
    sensitivity: graph.sensitivity[turn - 1] ?? null,
    scoreBefore,
    scoreAfter: graph.scores[turn] ?? null,
    playedTracking: true,
    ...protocolInputs(turn, context, args.includeSacks),
    ...(args.reads ? { reads: args.reads } : {}),
    ...(args.tendencies ? { tendencies: args.tendencies } : {}),
    actives: context.activesForTurn(turn),
    guessedMoves: context.guessedMovesAt?.(turn) ?? null,
    playedHistory: context.playedHistory,
    faintedFraction: turnFaintedFraction(graph, context.snapshots, turn),
    faintedFractionAfter: turnFaintedFraction(graph, context.snapshots, turn + 1),
    ...(args.unansweredSeen ? { unansweredSeen: args.unansweredSeen } : {}),
    ...(args.decidedSeen ? { decidedSeen: args.decidedSeen } : {}),
  });
}

// Gaps push null (breaks streaks; the detector fails closed).
function historyEntryFor(
  side: 'p1' | 'p2',
  playedTurn: PlayedTurn | null,
  snapshot: TurnSnapshot | null,
  firstMover: string | null,
): StreakHistoryEntry | null {
  const action = playedTurn?.[side] ?? null;
  const own = snapshot?.[side].pokemon.find(pokemon => pokemon.isActive && !pokemon.fainted) ?? null;
  const opp = snapshot?.[side === 'p1' ? 'p2' : 'p1'].pokemon.find(pokemon => pokemon.isActive && !pokemon.fainted) ?? null;
  if (!action || action.kind !== 'move' || !own || !opp) return null;
  return {
    attacker: own.speciesForme,
    moveId: toID(action.name) || null,
    defender: opp.speciesForme,
    movedFirst: firstMover === side,
    attackerAbility: toID(own.ability),
    defenderAbility: toID(opp.ability),
    defenderItem: toID(opp.item),
    defenderBoosts: { def: opp.boosts['def'] ?? 0, spd: opp.boosts['spd'] ?? 0 },
  };
}

export function buildPlayedHistory(
  played: (PlayedTurn | null)[],
  snapshots: TurnSnapshot[],
  turnEventsIndex: string[][],
): { p1: (StreakHistoryEntry | null)[]; p2: (StreakHistoryEntry | null)[] } {
  const sides = { p1: [] as (StreakHistoryEntry | null)[], p2: [] as (StreakHistoryEntry | null)[] };
  const turns = played.length;
  for (let t = 1; t <= turns; t++) {
    const playedTurn = played[t - 1];
    const snapshot = snapshots[t - 1] ?? null;
    const events = turnEventsIndex[t] ?? [];
    const firstMover = events.find(line => line.startsWith('|move|'))?.split('|')[2]?.slice(0, 2) ?? null;
    for (const side of ['p1', 'p2'] as const) {
      sides[side].push(historyEntryFor(side, playedTurn, snapshot, firstMover));
    }
  }
  return sides;
}

/** Exploitative Read lens: best response to the opponent model over the solved matrix; advisory only. */
export function computeTurnReads(
  turn: number,
  graph: AnalysisGraphData,
  tendencies: ReplayTendencies | null,
): { p1: ReturnType<typeof computeRead>; p2: ReturnType<typeof computeRead> } | null {
  if (turn < 1 || !tendencies) return null;
  const result = graph.results[turn - 1];
  if (!result?.matrix) return null;
  return {
    p1: computeRead(result.matrix, 'p1', tendencies.p2),
    p2: computeRead(result.matrix, 'p2', tendencies.p1),
  };
}

export function replayWinnerOf(replayData: ReplayData): 'p1' | 'p2' | null {
  const name = replayData.log.match(/\|win\|(.+)/)?.[1]?.trim();
  if (!name) return null;
  if (name === replayData.players[0]) return 'p1';
  if (name === replayData.players[1]) return 'p2';
  return null;
}

function guessedBySlot(team: PokemonSnapshot[], guessed: GuessedMoves[], rules: GameRules): GuessedSlot[] {
  return team.flatMap(({ isActive, fainted, slot, baseSpeciesForme, speciesForme: species }) => {
    if (!isActive || fainted || slot === undefined || baseSpeciesForme) return [];
    const entry = guessed.find(mon => mon.species === species) ??
      guessed.find(mon => speciesBaseId(mon.species, rules) === speciesBaseId(species, rules));
    return entry ? [{ slot, species, moves: entry.moves }] : [];
  }).sort((a, b) => a.slot - b.slot);
}

export function buildAnalysisContext(args: {
  snapshots: TurnSnapshot[];
  turnEventsIndex: string[][];
  graphPlayed: AnalysisGraphData['played'];
  replayGen: number;
  mod: RulesMod | undefined;
  guessed: Record<'p1' | 'p2', GuessedMoves[]>;
}): TurnAnalysisContext {
  const { turnEventsIndex, graphPlayed, replayGen, mod, guessed } = args;
  const snapshots = args.snapshots.map(snapshot => ({ ...snapshot, ...snapshot.standing }));
  return {
    snapshots,
    turnEventsIndex,
    // Anything but exactly one live active per side passes null and keeps the null-move guard off (fail closed).
    activesForTurn: (turn: number) => {
      const snapshot = snapshots[turn - 1] ?? null;
      if (!snapshot) return null;
      const activeOf = (side: typeof snapshot.p1) => {
        const active = side.pokemon.filter(pokemon => pokemon.isActive && !pokemon.fainted);
        return active.length === 1 ? active[0] : null;
      };
      const [p1, p2] = [activeOf(snapshot.p1), activeOf(snapshot.p2)];
      return {
        p1: p1?.speciesForme ?? null, p2: p2?.speciesForme ?? null, gen: replayGen, mod,
        p1Tera: p1?.terastallized || null, p2Tera: p2?.terastallized || null,
      };
    },
    playedHistory: buildPlayedHistory(graphPlayed, snapshots, turnEventsIndex),
    guessedMovesAt: (turn: number) => {
      const snapshot = snapshots[turn - 1];
      if (!snapshot) return null;
      const rules = { gen: replayGen, mod };
      return { p1: guessedBySlot(snapshot.p1.pokemon, guessed.p1, rules), p2: guessedBySlot(snapshot.p2.pokemon, guessed.p2, rules) };
    },
  };
}

interface ReportWalkArgs {
  replayData: ReplayData;
  graph: AnalysisGraphData;
  context: TurnAnalysisContext;
  tendencies: ReplayTendencies | null;
}

function analysesOf(args: ReportWalkArgs): (TurnAnalysis | null)[] {
  // Each entry sentence is spoken once in the report walk; the per-turn card keeps its own.
  const unansweredSeen = new Set<string>();
  const decidedSeen = new Set<string>();
  return args.graph.results.map((_, index) => {
    const bar = args.graph.scores[index];
    if (bar !== null && bar !== undefined) releaseBrokenClaims(decidedSeen, bar);
    const analysis = analyzeTurnAt({
      turn: index + 1, graph: args.graph, context: args.context,
      includeSacks: true, unansweredSeen, decidedSeen,
      reads: computeTurnReads(index + 1, args.graph, args.tendencies), tendencies: args.tendencies,
    });
    if (!analysis) return null;
    for (const key of ['p1', 'p2'] as const) {
      const signal = analysis[key].unanswered;
      if (signal) unansweredSeen.add(unansweredSeenKey(key, signal));
      const decided = analysis[key].decided;
      if (decided?.announce) noteSpokenClaim(decidedSeen, decidedSeenKey(key, { species: decided.species }), key, analysis.scoreBefore);
      const near = analysis[key].nearDecided;
      if (near?.announce) {
        decidedSeen.add(decidedSeenKey(key, { species: near.species, removes: near.removes }));
      }
      const forced = analysis[key].forcedWin;
      if (forcedWinSpeaks(forced, key === 'p1' ? analysis.scoreBefore : -analysis.scoreBefore)) {
        noteSpokenClaim(decidedSeen, forcedWinSeenKey(key), key, analysis.scoreBefore);
      }
    }
    return analysis;
  });
}

function diceTurnsOf(context: TurnAnalysisContext): ReadonlySet<number> {
  const replayRules = replayRulesOf(context);
  return diceEventTurns(context.turnEventsIndex, replayRules.gen, replayRules.mod);
}

/** The roll the report names, for the sweep's last stage to play the other way; null without a winner or 3 turns. */
export function namedRollOf(args: ReportWalkArgs): BiggestRoll | null {
  const winner = replayWinnerOf(args.replayData);
  if (!winner) return null;
  const known = analysesOf(args).filter((entry): entry is TurnAnalysis => entry !== null);
  return known.length < 3 ? null : rollToCopy(known, winner, diceTurnsOf(args.context));
}

export function computeGameReportData(args: ReportWalkArgs & { winner: 'p1' | 'p2' | null }): { report: GameReport; analyses: (TurnAnalysis | null)[] } | null {
  const analyses = analysesOf(args);
  if (analyses.filter(Boolean).length < 3) return null;
  const report = buildGameReport(
    analyses, [args.replayData.players[0], args.replayData.players[1]], args.winner, true,
    diceTurnsOf(args.context),
    args.graph.rollFlip ?? null,
  );
  return { report, analyses };
}
