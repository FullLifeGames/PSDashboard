import { useCallback, useEffect, useRef, useState } from 'react';
import { Teams } from '@pkmn/sim';
import type { PokemonSet } from '@pkmn/sim';
import { getReplayGeneration, manualEvs, manualField, parsePastedTeam, teamInfoOfSets, type OpponentTeamInfo, type ReplayData } from '@fulllifegames/replay-core';
import { appendTurn, gameReplayData, withoutPosition, withPendingTurn, type NewGameRecord } from '../lib/new-game/record';
import { isInterlude, turnEntryCount } from '../lib/variation-turns';
import { bodyLines, newLines } from '../lib/new-game/game-log';
import { saveGame } from '../lib/new-game/store';
import { gamePositions, rebuildGame } from './branch/game-rebuild';
import { forceSwitches } from './branch/shared';
import type { BranchHistoryEntry, BattleStream } from './branch/shared';

/** The record is the truth; a turn played at the game's tip joins the main line and the live branch rebases there. */

export function useGameState(replayId?: string | null) {
  const [held, setState] = useState<NewGameRecord | null>(null);
  const recordRef = useRef<NewGameRecord | null>(null);
  const setRecord = useCallback((next: NewGameRecord | null) => {
    recordRef.current = next;
    setState(next);
  }, []);
  // The record is the game of the replay data that carries its id; hook specs pass none and take it as set.
  const record = held && (replayId === undefined || held.id === replayId) ? held : null;
  return { record, recordRef, setRecord };
}

export type GameState = ReturnType<typeof useGameState>;

const NO_EVS = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
const MAX_IVS = { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 };

export function infoOfTeam(team: PokemonSet[], gen = 9): OpponentTeamInfo {
  const { pokemon } = teamInfoOfSets(parsePastedTeam(Teams.export(team)));
  return { pokemon: pokemon.map((body, index) => ({
    ...body,
    item: body.item.value ? body.item : manualField(''),
    evs: manualEvs({ ...NO_EVS, ...team[index].evs }),
    ivs: manualEvs({ ...MAX_IVS, ...team[index].ivs }),
    ...(gen >= 3 ? { nature: manualField(team[index].nature || 'Serious') } : {}),
  })) };
}

export function infosOfGame(record: NewGameRecord): { p1: OpponentTeamInfo; p2: OpponentTeamInfo } {
  const gen = getReplayGeneration(gameReplayData(record));
  return { p1: infoOfTeam(record.teams.p1, gen), p2: infoOfTeam(record.teams.p2, gen) };
}

/** The pointer turn the main line's next turn is played from. */
export const gameTipTurn = (record: NewGameRecord): number => (record.entries.length === 0 ? 0 : record.turns + 1);

export const playOutJoinsGame = (
  record: NewGameRecord | null, view: { variationSpan: unknown; viewT0: boolean; viewTurn: number },
): boolean => record !== null && view.variationSpan === null && (view.viewT0 ? 0 : view.viewTurn) === gameTipTurn(record);

function replacementPending(stream: BattleStream | null): boolean {
  const battle = stream?.battle;
  if (!battle) return false;
  return (['p1', 'p2'] as const).some(side => forceSwitches(battle, side).some(Boolean));
}

// Only the run for the game's own id takes the landing: the board's reset also runs once for replay data without an id.
function useLanding() {
  const landing = useRef<{ id: string; turn: number } | null>(null);
  const askLanding = useCallback((next: { id: string; turn: number } | null) => { landing.current = next; }, []);
  const takeLanding = useCallback((replayId: string | undefined): number | null => {
    const held = landing.current;
    if (!held || held.id !== replayId) return null;
    landing.current = null;
    return held.turn;
  }, []);
  return { askLanding, takeLanding };
}

export interface NewGameInputs {
  state: GameState;
  replay: { openGame(data: ReplayData, infos: { p1: OpponentTeamInfo; p2: OpponentTeamInfo }): Promise<unknown>; extendGame(data: ReplayData): Promise<void> };
  branch: {
    getHistory(): BranchHistoryEntry[];
    getLog(): { log: string[]; since: number };
    getStartTurn(): number | null;
    getStream(): BattleStream | null;
    rebaseAtTip(startTurn: number, startPosition: string | null): void;
  };
  storePosition(turn: number, serialized: string): void;
  landRef?: React.RefObject<((turn: number) => void) | null>;
  save?: (record: NewGameRecord) => boolean;
}

// A saved game that opens again saves nothing: its row keeps its place.
function useStartGame(openRecord: (next: NewGameRecord) => Promise<void>, save: (record: NewGameRecord) => boolean, setSaveFailed: (failed: boolean) => void) {
  return useCallback(async (next: NewGameRecord) => {
    setSaveFailed(!save(next));
    await openRecord(next);
  }, [save, openRecord, setSaveFailed]);
}

interface PromoteInputs extends Pick<NewGameInputs, 'replay' | 'branch' | 'landRef'> {
  recordRef: React.RefObject<NewGameRecord | null>;
  setRecord: (next: NewGameRecord | null) => void;
  storePosition: NewGameInputs['storePosition'];
  save: (record: NewGameRecord) => boolean;
  setSaveFailed: (failed: boolean) => void;
}

function usePromote({ recordRef, setRecord, replay, branch, storePosition, landRef, save, setSaveFailed }: PromoteInputs) {
  /** A finished turn that started at the tip joins the main line (no replacement pending); others stay variations. */
  return useCallback(async (): Promise<boolean> => {
    const current = recordRef.current;
    const history = branch.getHistory();
    if (!current || history.length === 0) return false;
    const start = branch.getStartTurn();
    if (start === null || start !== gameTipTurn(current)) {
      if (current.pending) {
        const cleared = withPendingTurn(current, []);
        recordRef.current = cleared;
        setRecord(cleared);
        setSaveFailed(!save(cleared));
      }
      return false;
    }
    if (replacementPending(branch.getStream())) {
      const waiting = withPendingTurn(current, history);
      recordRef.current = waiting;
      setRecord(waiting);
      setSaveFailed(!save(waiting));
      return false;
    }
    const { log, since } = branch.getLog();
    const lines = current.entries.length === 0 ? bodyLines(log) : newLines(log, since);
    const next = appendTurn(current, { entries: history, lines });
    const tip = next.turns + 1;
    const positions = gamePositions(history);
    for (const [turn, serialized] of positions) storePosition(start + turn, serialized);
    recordRef.current = next;
    setRecord(next);
    await replay.extendGame(gameReplayData(next));
    branch.rebaseAtTip(tip, history[history.length - 1].serializedPosition ?? null);
    landRef?.current?.(tip);
    setSaveFailed(!save(next));
    return true;
  }, [recordRef, setRecord, replay, branch, storePosition, landRef, save, setSaveFailed]);
}

export function useNewGame(inputs: NewGameInputs) {
  const { state, replay, branch, storePosition, landRef, save = saveGame } = inputs;
  const { record, recordRef, setRecord } = state;
  const [saveFailed, setSaveFailed] = useState(false);
  const { askLanding, takeLanding } = useLanding();

  /** A game asks the pointer for its tip (`takeLanding`) after the new id reset it; the same game again leaves it. */
  const openRecord = useCallback(async (next: NewGameRecord) => {
    askLanding(recordRef.current?.id !== next.id ? { id: next.id, turn: next.entries.length > 0 ? next.turns + 1 : 0 } : null);
    setRecord(next);
    await replay.openGame(gameReplayData(next), infosOfGame(next));
  }, [replay, recordRef, setRecord, askLanding]);

  const startGame = useStartGame(openRecord, save, setSaveFailed);

  const promote = usePromote({ recordRef, setRecord, replay, branch, storePosition, landRef, save, setSaveFailed });

  const planTeams = useCallback(async (teams: { p1: PokemonSet[]; p2: PokemonSet[] }): Promise<{ kept: number; error: string | null; next: NewGameRecord } | null> => {
    const current = recordRef.current;
    if (!current) return null;
    const branchEngine = await import('../lib/lazy/branch-engine');
    await branchEngine.loadSimMods(current.format);
    const start = await branchEngine.startGameLog({ format: current.format, p1Team: teams.p1, p2Team: teams.p2, playerNames: current.players, seed: current.seed });
    let entries = current.entries;
    let rebuilt = await rebuildGame(branchEngine, { ...current, teams: start.teams, header: start.header, entries });
    const failure = rebuilt?.failure ?? null;
    if (rebuilt && failure) {
      let kept = rebuilt.entries.length;
      while (kept > 1 && isInterlude(current.entries, kept)) kept -= 1;
      entries = current.entries.slice(0, kept);
      rebuilt = await rebuildGame(branchEngine, { ...current, teams: start.teams, header: start.header, entries });
    }
    const played = rebuilt?.entries ?? [];
    const next: NewGameRecord = {
      ...current, teams: start.teams, header: start.header, teamPreview: start.teamPreview, bringCount: start.bringCount,
      entries: played.map(withoutPosition), pending: undefined, body: rebuilt ? bodyLines(rebuilt.runtime.log) : [],
      turns: Math.max(0, turnEntryCount(played) - 1), updatedAt: new Date().toISOString(),
    };
    return { kept: next.turns, error: failure?.error ?? null, next };
  }, [recordRef]);

  /** The caller stops the live branch: its runtime stands on the old teams. */
  const editTeams = useCallback(async (teams: { p1: PokemonSet[]; p2: PokemonSet[] }): Promise<{ kept: number; error: string | null } | null> => {
    const plan = await planTeams(teams);
    if (!plan) return null;
    await openRecord(plan.next);
    setSaveFailed(!save(plan.next));
    return { kept: plan.kept, error: plan.error };
  }, [planTeams, openRecord, save]);

  return { record, openRecord, startGame, promote, planTeams, editTeams, saveFailed, takeLanding };
}

/** `afterTurnRef` runs after every entry and lead start; `landRef` takes the pointer turn after a promotion. */
export function useNewGameAt(args: {
  state: GameState;
  replay: NewGameInputs['replay'];
  branch: NewGameInputs['branch'];
  positions: { storeExactPosition(turn: number, serialized: string): void };
  afterTurnRef: React.RefObject<(() => Promise<void>) | null>;
}) {
  const { state, replay, branch, positions, afterTurnRef } = args;
  const landRef = useRef<((turn: number) => void) | null>(null);
  const newGame = useNewGame({
    state, replay, landRef, storePosition: positions.storeExactPosition,
    branch: {
      getHistory: branch.getHistory, getLog: branch.getLog, getStartTurn: branch.getStartTurn, getStream: branch.getStream,
      rebaseAtTip: branch.rebaseAtTip,
    },
  });
  const { promote } = newGame;
  useEffect(() => {
    afterTurnRef.current = async () => { await promote(); };
  }, [afterTurnRef, promote]);
  return { newGame, landRef };
}
