import { useCallback, useEffect, useState } from 'react';
import {
  KEPT_VARIATION_VERSION, dropKeptVariation, keepVariation, keptEntry, loadKeptVariation, tipHpOf, type KeptVariation,
} from '../lib/kept-variation-store';
import { sessionSets, type TeamEdits } from '../lib/team-edits-store';
import { turnEntryCount } from '../lib/variation-turns';
import type { NewGameRecord } from '../lib/new-game/record';
import type { BranchHistoryEntry } from './useBranch';
import { gameTipTurn } from './useNewGame';

export interface KeptInputs {
  replayId: string | null;
  logLength: number;
  history: BranchHistoryEntry[];
  startTurn: number | null;
  branching: boolean;
  played: { count: number; at: number };
  edited: TeamEdits;
  game: NewGameRecord | null;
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
  if (history.length === 0 || startTurn === null || (game && startTurn === gameTipTurn(game))) return null;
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
  const { replayId, write, own } = next;
  useEffect(() => {
    if (replayId && write) keepVariation(replayId, write);
  }, [replayId, write]);
  const drop = useCallback(() => {
    if (replayId) dropKeptVariation(replayId);
    setState(current => ({ ...current, record: null, own: false, write: null }));
  }, [replayId]);
  const forget = useCallback(() => { if (own) drop(); }, [own, drop]);
  return { drop, forget };
}
