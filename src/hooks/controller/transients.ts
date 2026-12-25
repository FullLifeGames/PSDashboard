import { useCallback, useRef, useState } from 'react';
import type { BranchSlotChoice, EvalResult } from '@fulllifegames/eval-engine';
import type { LeadSelection } from '../useDeviation';
import type { LeadFill, LeadPicks } from '../../lib/engine-leads';

export interface PlayOutState {
  active: boolean;
  executed: number;
  turns: number;
  startTurn: number;
  joinsGame?: boolean;
  stopping?: { text: string } | null;
}

export interface PendingConfirm {
  message: string;
  proceed: () => void;
}

/** User navigation while the engine plays stops the run; internal navigations (tip-follow, finish) keep it alive. */
export function useTransients(replayId: string | undefined) {
  const playOutRef = useRef<{ active: boolean } | null>(null);
  const stopPlayOutRef = useRef<(() => void) | null>(null);

  const [playOut, setPlayOut] = useState<PlayOutState | null>(null);
  const [playOutNotice, setPlayOutNotice] = useState<{ text: string; watchTurn: number } | null>(null);
  const playOutProcessedRef = useRef<EvalResult | null>(null);
  const leadPicksRef = useRef<LeadSelection | null>(null);
  const setLeadPicks = useCallback((picks: LeadSelection | null) => { leadPicksRef.current = picks; }, []);
  const [leadFill, setLeadFill] = useState<LeadFill | null>(null);
  const fillLeads = useCallback((picks: LeadPicks) => { setLeadFill(previous => ({ ...picks, seq: (previous?.seq ?? 0) + 1 })); }, []);
  /** Session option, never stored; it survives a replay change. */
  const [fastPlayOut, setFastPlayOut] = useState(false);

  /** Draft choices for positions without the live sim; cleared on every navigation. */
  const [draftChoices, setDraftChoices] = useState<{ p1: (BranchSlotChoice | null)[]; p2: (BranchSlotChoice | null)[] }>({ p1: [], p2: [] });
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  /** The move the What-if loader last put into a slot, and the turn it stood on. */
  const [whatIf, setWhatIf] = useState<{ turn: number; side: 'p1' | 'p2'; slot: number; moveId: string } | null>(null);

  const [transientsReplayId, setTransientsReplayId] = useState(replayId);
  if (transientsReplayId !== replayId) {
    setTransientsReplayId(replayId);
    setDraftChoices({ p1: [], p2: [] });
    setPendingConfirm(null);
    setPlayOut(null);
    setPlayOutNotice(null);
    setLeadFill(null);
    setWhatIf(null);
  }

  const interruptPlayOut = useCallback(() => {
    if (playOutRef.current?.active) {
      stopPlayOutRef.current?.();
    }
  }, []);
  const clearDraftChoices = useCallback(() => {
    setDraftChoices({ p1: [], p2: [] });
  }, []);

  return {
    playOutRef, stopPlayOutRef, playOut, setPlayOut, playOutNotice, setPlayOutNotice,
    playOutProcessedRef, leadPicksRef, setLeadPicks, leadFill, fillLeads, fastPlayOut, setFastPlayOut, draftChoices, setDraftChoices, pendingConfirm, setPendingConfirm, whatIf, setWhatIf,
    interruptPlayOut, clearDraftChoices,
  };
}

export type Transients = ReturnType<typeof useTransients>;
