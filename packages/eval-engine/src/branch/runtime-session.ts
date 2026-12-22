import { BattleStreams, Teams } from '@pkmn/sim';
import type { PokemonSet } from '@pkmn/sim';
import { logRules, type TurnSnapshot } from '@fulllifegames/replay-core';
import type { ChoiceLockContext } from '../choice-lock.ts';
import type { TurnAlignmentRecord } from '../hax-alignment.ts';
import type { BranchChoiceErrorLog, PokemonIdent, SimBattle } from './types.ts';
import { reorderForLeads, trimTeamsToBring } from './team-order.ts';
import { partyOfDisguises } from './party-order.ts';
import { extractLeads } from './protocol-choices.ts';
import { hasForceSwitch } from './corrections.ts';
import { recordVolatilesAtExit } from './exit-volatiles.ts';
import { safeStreamWrite, sleep } from './execute.ts';
import { loadSimMods, simModsReady } from '../forward/sim-mods.ts';
import { DEFAULT_GAME_SEED } from './game-seed.ts';

/** One open replacement request of a knockout, with the slots to fill and the species the replay sent into them. */
export interface ReplacementPoint {
  /** The knockout turn; the replacement stands on the board of the next one. */
  turn: number;
  /** The block's open requests counted from 0 (a replacement that falls to an entry hazard opens a second one). */
  ordinal: number;
  forced: { p1: number[]; p2: number[] };
  /** The species the replay sent into `forced`, in the same order. */
  played: { p1: string[]; p2: string[] };
}

/** The input of `reconstructBranchRuntime`: the teams, the replay log and the turn to rebuild to. */
export interface ReconstructParams {
  format: string;
  p1Team: PokemonSet[];
  p2Team: PokemonSet[];
  replayLog: string;
  targetTurn: number;
  snapshot?: TurnSnapshot | null;
  playerNames?: [string, string];
  onLogLines?: (lines: string[]) => void;
  onProgress?: (turn: number, targetTurn: number) => void;
  abort?: AbortSignal;
  deadlineMs?: number;
  /** Single-pass capture (eval sweeps): every turn boundary before targetTurn is snapshot-corrected and handed out. */
  capturePositions?: {
    snapshotFor(turn: number): TurnSnapshot | null;
    onPosition(turn: number, battle: SimBattle): void;
    /**
     * Fired for every open forced request after a knockout, before the replay answers it, with the live battle (read).
     * A request the protocol does not match is a gap, never a point.
     */
    onReplacement?(point: ReplacementPoint, battle: SimBattle): void;
  };
  /**
   * Raw boundary hand-out (single-pass harness): fired at the START of every block with the UNCORRECTED live battle.
   * The caller clones it and runs applyTargetCorrections itself: the replay stays byte-identical to a per-target run.
   */
  onRawBoundary?: (blockTurn: number, battle: SimBattle) => void;
  choiceLocks?: ChoiceLockContext;
  /**
   * Turn-0 branching: THESE leads per side (species or names, slot order kept); null or empty keeps the replay's.
   * Only with targetTurn 1 and no snapshot corrections: a corrected boundary puts the original leads back.
   */
  leadOverride?: { p1: string[] | null; p2: string[] | null };
  /**
   * Bring-limited formats: field ONLY these species per side; a list that fails to match leaves both teams whole.
   * `guessed[side]`: trailing names of that side's list that are guesses; they take the last party slots.
   */
  bringOnly?: { p1: string[]; p2: string[]; guessed?: { p1: number; p2: number } } | null;
  /** The dice seed of a new game's simulator; absent means `DEFAULT_GAME_SEED`, the seed of every replay rebuild. */
  seed?: string;
}

export interface ReconstructionSession {
  params: ReconstructParams;
  battleStream: BattleStreams.BattleStream;
  streams: ReturnType<typeof BattleStreams.getPlayerStreams>;
  collectedLog: string[];
  choiceErrors: BranchChoiceErrorLog;
  haxAlignment: TurnAlignmentRecord[];
  overallDeadline: number;
  timedOut: boolean;
  recordStreamError(error: unknown): void;
  writeSim(payload: string): void;
}

export function orderTeams(params: ReconstructParams): { orderedP1: PokemonSet[]; orderedP2: PokemonSet[] } {
  const { p1Leads, p2Leads } = extractLeads(params.replayLog);
  const rules = logRules(params.replayLog);
  const pickedLeads = (side: 'p1' | 'p2'): PokemonIdent[] => (params.leadOverride?.[side] ?? []).map(name => ({ name, species: name }));
  const teamsUnder = (leads: { p1: PokemonIdent[]; p2: PokemonIdent[] }) =>
    trimTeamsToBring(reorderForLeads(params.p1Team, leads.p1, rules), reorderForLeads(params.p2Team, leads.p2, rules), params.bringOnly, rules);
  const played = { p1: p1Leads, p2: p2Leads };
  const picked = { p1: pickedLeads('p1'), p2: pickedLeads('p2') };
  const teams = teamsUnder({ p1: picked.p1.length > 0 ? picked.p1 : p1Leads, p2: picked.p2.length > 0 ? picked.p2 : p2Leads });
  const loggedTeams = teamsUnder(played);
  const partyOf = (side: 'p1' | 'p2') => {
    const proven = partyOfDisguises(loggedTeams[side], params.replayLog, side, played[side].length, rules);
    return proven ? reorderForLeads(proven, picked[side], rules) : teams[side];
  };
  return { orderedP1: partyOf('p1'), orderedP2: partyOf('p2') };
}

export type SessionStreams = Pick<
  ReconstructionSession, 'battleStream' | 'streams' | 'collectedLog' | 'choiceErrors' | 'recordStreamError' | 'writeSim'
>;

export function openSession(params: ReconstructParams, overallDeadline: number): ReconstructionSession {
  const haxAlignment: TurnAlignmentRecord[] = [];
  return { params, ...openStreams(params.onLogLines), haxAlignment, overallDeadline, timedOut: false };
}

// onEvent takes a Format and no more (a custom format such as gen9draft is none).
const EXIT_RECORD_TARGET = { id: 'exitrecord', name: 'Exit record', effectType: 'Format' } as unknown as SimBattle['format'];

// The Faint and SwitchOut events run before the exit clears volatiles; the subscription lives for one write and the
// events go back as they were: a function in `events` would not serialize.
function recordExitsDuring(battle: SimBattle | undefined, write: () => void) {
  const before = battle?.events;
  let watching = false;
  try {
    for (const event of ['Faint', 'SwitchOut']) {
      battle?.onEvent(event, EXIT_RECORD_TARGET, (target: SimBattle['sides'][number]['pokemon'][number]) => recordVolatilesAtExit(target));
    }
    watching = !!battle;
  } catch {
    // A sim that refuses the subscription plays the write unrecorded.
  }
  try {
    write();
  } finally {
    if (battle && watching) battle.events = before ?? null;
  }
}

export function openStreams(onLogLines?: (lines: string[]) => void): SessionStreams {
  const battleStream = new BattleStreams.BattleStream();
  const streams = BattleStreams.getPlayerStreams(battleStream);
  const collectedLog: string[] = [];
  const choiceErrors: BranchChoiceErrorLog = { count: 0, last: null };

  const recordStreamError = (error: unknown) => {
    choiceErrors.count += 1;
    choiceErrors.last = error instanceof Error ? error.message : String(error);
  };

  void (async () => {
    try {
      for await (const chunk of streams.omniscient) {
        const lines = chunk.split('\n').filter(line => line.trim());
        collectedLog.push(...lines);
        onLogLines?.(lines);
      }
    } catch (error) {
      recordStreamError(error);
    }
  })();

  for (const sideStream of [streams.p1, streams.p2]) {
    void (async () => {
      try {
        for await (const chunk of sideStream) {
          for (const line of chunk.split('\n')) {
            if (!line.startsWith('|error|')) continue;
            choiceErrors.count += 1;
            choiceErrors.last = line
              .slice('|error|'.length)
              .replace(/^\[(?:Invalid|Unavailable) choice\]\s*/, '');
          }
        }
      } catch (error) {
        recordStreamError(error);
      }
    })();
  }

  // A sim crash inside a write surfaces as a choice error: the turn-sync guard skips or stops, the process stays up.
  const writeSim = (payload: string) =>
    recordExitsDuring(battleStream.battle ?? undefined, () => safeStreamWrite(streams.omniscient, payload, recordStreamError));

  return { battleStream, streams, collectedLog, choiceErrors, recordStreamError, writeSim };
}

export async function waitForBattle(
  session: ReconstructionSession,
  predicate: (battle: SimBattle) => boolean,
  timeoutMs = 1500,
) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const battle = session.battleStream.battle;
    if (battle && predicate(battle)) return;
    await sleep(10);
  }
}

export async function waitForLog(
  session: ReconstructionSession,
  predicate: (log: string[]) => boolean,
  timeoutMs = 1000,
) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (predicate(session.collectedLog)) return;
    await sleep(10);
  }
}

export async function waitForLogIdle(session: ReconstructionSession, idleMs = 50, timeoutMs = 500) {
  const { collectedLog } = session;
  const startedAt = Date.now();
  let lastLength = collectedLog.length;
  let stableSince = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    await sleep(10);
    if (collectedLog.length !== lastLength) {
      lastLength = collectedLog.length;
      stableSince = Date.now();
    } else if (Date.now() - stableSince >= idleMs) {
      return;
    }
  }
}

export function stopRequested(session: ReconstructionSession): boolean {
  return session.params.abort?.aborted === true || Date.now() > session.overallDeadline;
}

/** Answers the sides of a rejected replay choice (a team edit can remove the move the protocol used) with `default`. */
// A half-chosen turn keeps the other side's choice pending, so the next write would commit one turn late.
export async function commitRejectedChoicesWithDefaults(session: ReconstructionSession, turnBeforeChoice: number) {
  const { battleStream, choiceErrors } = session;
  const battle = battleStream.battle;
  if (!battle || battle.ended || battle.turn > turnBeforeChoice) return;
  const pendingSides = battle.sides.filter(side => side.requestState && !side.isChoiceDone());
  if (pendingSides.length === 0) return;
  const retryErrors = choiceErrors.count;
  session.writeSim(pendingSides.map(side => `>${side.id} default`).join('\n'));
  await waitForBattle(session, currentBattle =>
    currentBattle.ended ||
    currentBattle.turn > turnBeforeChoice ||
    hasForceSwitch(currentBattle, 0) ||
    hasForceSwitch(currentBattle, 1) ||
    choiceErrors.count > retryErrors,
  );
}

/** Turn-sync guard: feeds defaults until the sim stands at `wantedTurn`; false means the battle is wedged. */
export async function advanceSimToTurn(session: ReconstructionSession, wantedTurn: number): Promise<boolean> {
  const { battleStream, choiceErrors } = session;
  for (let attempts = 0; attempts < 12; attempts++) {
    const battle = battleStream.battle;
    if (!battle || battle.ended) return false;
    if (battle.turn >= wantedTurn) return true;
    if (stopRequested(session)) return false;

    const turnBefore = battle.turn;
    const pendingSides = battle.sides.filter(side => side.requestState && !side.isChoiceDone());
    if (pendingSides.length === 0) {
      await waitForBattle(session, current =>
        current.ended ||
        current.turn > turnBefore ||
        current.sides.some(side => side.requestState && !side.isChoiceDone()),
      250);
      const current = battleStream.battle;
      if (!current) return false;
      if (current.turn === turnBefore && !current.sides.some(side => side.requestState && !side.isChoiceDone())) {
        return false;
      }
      continue;
    }

    const errorsBefore = choiceErrors.count;
    session.writeSim(pendingSides.map(side => `>${side.id} default`).join('\n'));
    await waitForBattle(session, current =>
      current.ended ||
      current.turn > turnBefore ||
      choiceErrors.count > errorsBefore,
    );
    if (battleStream.battle?.turn === turnBefore && choiceErrors.count > errorsBefore) return false;
  }
  return (battleStream.battle?.turn ?? 0) >= wantedTurn;
}

const seedOf = (params: ReconstructParams): string => params.seed ?? DEFAULT_GAME_SEED;

/** Starts the battle on the FIXED seed; team preview gets defaults, a Champions format loads its mod first. */
export async function startBattle(session: ReconstructionSession, orderedP1: PokemonSet[], orderedP2: PokemonSet[]) {
  const { params, battleStream } = session;
  if (!simModsReady(params.format)) await loadSimMods(params.format);
  const p1Packed = Teams.pack(orderedP1);
  const p2Packed = Teams.pack(orderedP2);
  const p1Name = JSON.stringify(params.playerNames?.[0]?.trim() || 'Player 1');
  const p2Name = JSON.stringify(params.playerNames?.[1]?.trim() || 'Player 2');
  const seed = seedOf(params);
  session.writeSim(
    `>start {"formatid":"${params.format}","seed":"${seed}"}\n>player p1 {"name":${p1Name},"team":${JSON.stringify(p1Packed)}}\n>player p2 {"name":${p2Name},"team":${JSON.stringify(p2Packed)}}`
  );
  await waitForBattle(session, battle => !!battle.sides[0] && !!battle.sides[1], 1000);

  const setupBattle = battleStream.battle;
  const teamPreviewCommands: string[] = [];
  if (setupBattle?.sides[0]?.requestState === 'teampreview') {
    teamPreviewCommands.push('>p1 default');
  }
  if (setupBattle?.sides[1]?.requestState === 'teampreview') {
    teamPreviewCommands.push('>p2 default');
  }

  if (teamPreviewCommands.length > 0) {
    session.writeSim(teamPreviewCommands.join('\n'));
  }
  await waitForBattle(
    session,
    battle =>
      battle.ended ||
      battle.turn > 0 ||
      battle.sides[0]?.requestState === 'move' ||
      battle.sides[1]?.requestState === 'move',
    1000,
  );
}
