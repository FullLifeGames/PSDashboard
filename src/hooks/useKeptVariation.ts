import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  KEPT_VARIATION_VERSION, dropKeptVariation, historyOfKept, keepVariation, keptEntry, loadKeptVariation, tipHpOf, type KeptVariation,
} from '../lib/kept-variation-store';
import { sessionSets, storedSetsMark, type TeamEdits } from '../lib/team-edits-store';
import { playedTurnCount, spanPlayedTurns, turnEntryCount } from '../lib/variation-turns';
import type { NewGameRecord } from '../lib/new-game/record';
import type { BranchHistoryEntry } from './useBranch';
import type { SavedVariation } from './useRestoreVariation';
import { gameTipTurn } from './useNewGame';

export interface KeptGuard {
  offer: { startTurn: number; turns: number } | null;
  release(): void;
  forget(): void;
}

export interface KeptInputs {
  replayId: string | null;
  logLength: number;
  history: BranchHistoryEntry[];
  startTurn: number | null;
  branching: boolean;
  played: { count: number; at: number };
  edited: TeamEdits;
  game: NewGameRecord | null;
  maxTurn: number;
}

interface KeptState {
  replayId: string | null;
  record: KeptVariation | null;
  own: boolean;
  seen: number;
  branching: boolean;
  write: KeptVariation | null;
}

const loaded = (replayId: string | null, seen: number, branching: boolean): KeptState =>
  ({ replayId, record: replayId ? loadKeptVariation(replayId) : null, own: false, seen, branching, write: null });

function recordOf(inputs: KeptInputs & { replayId: string }): KeptVariation | null {
  const { replayId, history, startTurn, game, edited, logLength, played } = inputs;
  if (playedTurnCount(history) === 0 || startTurn === null || (game && startTurn === gameTipTurn(game))) return null;
  return {
    version: KEPT_VARIATION_VERSION, startTurn, entries: history.map(keptEntry), turns: turnEntryCount(history),
    updatedAt: played.at, logLength, tipHp: tipHpOf(history[history.length - 1]), ...sessionSets(replayId, edited),
  };
}

function advance(state: KeptState, inputs: KeptInputs): KeptState {
  const { replayId, played, branching } = inputs;
  if (state.replayId !== replayId) return loaded(replayId, played.count, branching);
  if (state.seen !== played.count) {
    const next = replayId && (state.own || !state.record) ? recordOf({ ...inputs, replayId }) : null;
    return { ...state, seen: played.count, ...(next ? { record: next, own: true, write: next } : {}) };
  }
  if (state.branching !== branching) return { ...state, branching, own: branching && state.own };
  return state;
}

export function useKeptVariation(inputs: KeptInputs) {
  const [state, setState] = useState(() => loaded(inputs.replayId, inputs.played.count, inputs.branching));
  const next = advance(state, inputs);
  if (next !== state) setState(next);
  const { replayId, write, own, record } = next;
  const offer = record && !own && record.startTurn <= inputs.maxTurn ? record : null;
  useEffect(() => {
    if (replayId && write) keepVariation(replayId, write);
  }, [replayId, write]);
  const drop = useCallback(() => {
    if (replayId) dropKeptVariation(replayId);
    setState(current => ({ ...current, record: null, own: false, write: null }));
  }, [replayId]);
  const forgetSets = useCallback(() => {
    setState(current => {
      if (!current.record?.sets) return current;
      const record = { ...current.record };
      delete record.sets;
      delete record.setsOver;
      return { ...current, record, write: record };
    });
  }, []);
  const forget = useCallback(() => { if (own) drop(); }, [own, drop]);
  const release = useCallback(() => {
    setState(current => (current.replayId === replayId ? { ...current, own: true } : current));
  }, [replayId]);
  return useMemo(() => ({ offer, drop, forget, forgetSets, release }), [offer, drop, forget, forgetSets, release]);
}

export type KeptVariations = ReturnType<typeof useKeptVariation>;

interface RestoreInputs {
  kept: KeptVariations;
  replayId: string | null;
  history: BranchHistoryEntry[];
  getHistory: () => BranchHistoryEntry[];
  restoreVariation: (saved: SavedVariation, reportEnded: (notice: string) => void) => Promise<unknown>;
  reportEnded: (notice: string) => void;
  edited: TeamEdits;
  setEdited: { p1: (info: TeamEdits['p1']) => void; p2: (info: TeamEdits['p2']) => void };
  clearView: () => void;
}

function restoreNote(record: KeptVariation, rebuilt: BranchHistoryEntry[]): string | null {
  const turns = playedTurnCount(rebuilt);
  const kept = spanPlayedTurns({ startTurn: record.startTurn, length: record.turns });
  if (turns < kept) return `${turns} of ${kept} turns still play with today's sets.`;
  return tipHpOf(rebuilt[rebuilt.length - 1]) === record.tipHp ? null : 'The sets changed since, so HP can differ.';
}

export function useKeptRestore(inputs: RestoreInputs) {
  const { kept, replayId, history, getHistory, restoreVariation, reportEnded, edited, setEdited, clearView } = inputs;
  const [note, setNote] = useState<{ text: string; history: BranchHistoryEntry[] } | null>(null);
  const waiting = useRef<KeptVariation | null>(null);
  const run = useCallback(async (record: KeptVariation) => {
    const before = getHistory();
    clearView();
    await restoreVariation({
      startTurn: record.startTurn, history: historyOfKept(record.entries), prefill: { p1Choices: [], p2Choices: [] }, pinnedTeams: null,
    }, reportEnded);
    const rebuilt = getHistory();
    if (rebuilt === before || rebuilt.length === 0) return;
    kept.release();
    const text = restoreNote(record, rebuilt);
    setNote(text ? { text, history: rebuilt } : null);
  }, [getHistory, clearView, restoreVariation, reportEnded, kept]);

  useEffect(() => {
    const record = waiting.current;
    if (!record?.sets) return;
    if ((['p1', 'p2'] as const).some(side => record.sets![side] && edited[side] !== record.sets![side])) return;
    waiting.current = null;
    void run(record);
  }, [edited, run]);

  const restore = useCallback(() => {
    const record = kept.offer;
    if (!record || !replayId) return;
    if (!record.sets || record.setsOver !== storedSetsMark(replayId)) {
      void run(record);
      return;
    }
    waiting.current = record;
    if (record.sets.p1) setEdited.p1(record.sets.p1);
    if (record.sets.p2) setEdited.p2(record.sets.p2);
  }, [kept.offer, replayId, run, setEdited]);

  return { restore, note: note && note.history === history ? note.text : null };
}
