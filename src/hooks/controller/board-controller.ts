import { replayLinkId } from '@fulllifegames/replay-core';
import { useCallback, useEffect, useMemo } from 'react';
import { useTimeline } from '../useTimeline';
import { useRequestedTurn } from '../useRequestedTurn';
import { useTurnInAddress } from '../useOpenAddress';
import type { Timeline } from '../useTimeline';
import { useDeviation } from '../useDeviation';
import { useBranchRefresh } from '../useBranchRefresh';
import { useRestoreVariation } from '../useRestoreVariation';
import { useKeptRestore, useKeptVariation, type KeptVariations } from '../useKeptVariation';
import { playedTurnCount } from '../../lib/variation-turns';
import type { ReplayContext } from './replay-context';
import type { Transients } from './transients';

function useDeviationLayer(ctx: ReplayContext, transients: Transients, timeline: Timeline, kept: KeptVariations, dropEmptyVariation: () => void) {
  const { replayData, snapshots, observations } = ctx.replay;
  const { startBranch, getBattle, executeTurn, setChoice, history, branching, variationStartTurn, stopBranch } = ctx.branch;
  const { branchWindowOpenRef, teamSources } = ctx;
  const { bringOnlyLists, bringCount, replayGameType } = ctx.meta;
  const { draftChoices, setDraftChoices, setPendingConfirm, setPlayOutNotice } = transients;
  const clearPlayOutNotice = useCallback(() => setPlayOutNotice(null), [setPlayOutNotice]);
  const {
    viewTurnRef, viewLine, endSnapshotTurn, variationSpan, setVariationScores,
    setViewTurn, setViewLine, liveTip, viewTurn, restorePointer, followNextTip,
  } = timeline;

  const deviationTimeline = useMemo(() => ({
    viewTurnRef, viewTurn, viewLine, endSnapshotTurn, variationSpan, setVariationScores,
    setViewTurn, setViewLine, liveTip, restorePointer, followNextTip,
  }), [viewTurnRef, viewTurn, viewLine, endSnapshotTurn, variationSpan, setVariationScores, setViewTurn, setViewLine, liveTip,
    restorePointer, followNextTip]);
  const deviationBranch = useMemo(() => ({
    startBranch, getBattle, executeTurn, setChoice, history, stopBranch,
  }), [startBranch, getBattle, executeTurn, setChoice, history, stopBranch]);
  const { acquireRuntime } = ctx.positions;
  const deviation = useDeviation({
    replayData, snapshots, observations, sources: teamSources, bringOnlyLists, bringCount,
    replayGameType, timeline: deviationTimeline, branch: deviationBranch, acquireRuntime,
    branchWindowOpenRef, setPendingConfirm, draftChoices, setDraftChoices,
    onDeviate: clearPlayOutNotice, gameSeed: ctx.newGame.record?.seed, gameRecord: ctx.newGame.record, kept,
  });
  const { forget } = kept;
  const { reportVariationEnded } = deviation;
  // An edit can be taken back, so the kept record stays; the reset deleted the sets that the record needs.
  const reportEnded = useCallback((notice: string, reset: boolean) => {
    if (reset) forget();
    reportVariationEnded(notice);
  }, [forget, reportVariationEnded]);
  useBranchRefresh({
    replayData, snapshots, observations, sources: teamSources, bringOnlyLists,
    branching, variationStartTurn, startBranch, acquireRuntime, viewTurn, session: deviation.session, branchWindowOpenRef,
    request: ctx.refreshQueue.pendingBranchRefresh, clearRequest: ctx.refreshQueue.clearRefreshRequest,
    reportEnded, dropEmptyVariation, gameSeed: ctx.newGame.record?.seed,
  });
  const restoreVariation = useRestoreVariation({
    replayData, snapshots, observations, sources: teamSources, bringOnlyLists, session: deviation.session,
    branch: deviationBranch, acquireRuntime, branchWindowOpenRef, setBranchDivergence: deviation.setBranchDivergence,
    setViewTurn, setViewLine, gameSeed: ctx.newGame.record?.seed,
  });
  return { ...deviation, restoreVariation };
}

function useKeptRestoreOf(
  ctx: ReplayContext, transients: Transients, timeline: Timeline, kept: KeptVariations,
  deviation: Pick<ReturnType<typeof useDeviationLayer>, 'restoreVariation' | 'reportVariationEnded'>,
) {
  const { history, getHistory } = ctx.branch;
  const { editedP1Info, editedP2Info, setEditedP1Info, setEditedP2Info } = ctx.knowledge;
  const { setPlayOutNotice } = transients;
  const { setVariationScores, followNextTip } = timeline;
  const edited = useMemo(() => ({ p1: editedP1Info, p2: editedP2Info }), [editedP1Info, editedP2Info]);
  const setEdited = useMemo(() => ({ p1: setEditedP1Info, p2: setEditedP2Info }), [setEditedP1Info, setEditedP2Info]);
  const clearView = useCallback(() => {
    setPlayOutNotice(null);
    setVariationScores([]);
    followNextTip();
  }, [setPlayOutNotice, setVariationScores, followNextTip]);
  return useKeptRestore({
    kept, replayId: ctx.replay.replayData?.id ?? null, history, getHistory, restoreVariation: deviation.restoreVariation,
    reportEnded: deviation.reportVariationEnded, edited, setEdited, clearView,
  });
}

function useRequestedTurnOf(ctx: ReplayContext, maxTurn: number, landOnTurn: (turn: number) => void) {
  const { requestedReplay, requestedTurn, replayData } = ctx.replay;
  useRequestedTurn({ requestedReplay, requestedTurn, replayId: replayData ? replayLinkId(replayData) : null, maxTurn, landOnTurn });
}

function useTurnInAddressOf(ctx: ReplayContext, viewTurn: number, viewT0: boolean) {
  const { embed, replayData, byLink } = ctx.replay;
  const { branching, variationStartTurn } = ctx.branch;
  const shown = viewT0 ? 0 : branching ? variationStartTurn ?? viewTurn : viewTurn;
  useTurnInAddress({ embed, replayId: replayData ? replayLinkId(replayData) : null, byLink, turn: replayData ? shown : null });
}

function useKeptOf(ctx: ReplayContext, maxTurn: number) {
  const { replayData } = ctx.replay;
  const { history, variationStartTurn, branching, played } = ctx.branch;
  const { editedP1Info, editedP2Info } = ctx.knowledge;
  return useKeptVariation({
    replayId: replayData?.id ?? null, logLength: replayData?.log.length ?? 0, history, startTurn: variationStartTurn,
    branching, played, edited: { p1: editedP1Info, p2: editedP2Info }, game: ctx.newGame.record, maxTurn,
  });
}

// Leaves the kept record: a variation that the start replaced is offered again.
function useDropEmptyVariation(ctx: ReplayContext, timeline: Timeline) {
  const { getHistory, stopBranch } = ctx.branch;
  const { branchWindowOpenRef } = ctx;
  const { setVariationScores, setViewLine } = timeline;
  return useCallback(() => {
    if (playedTurnCount(getHistory()) > 0) return;
    branchWindowOpenRef.current = false;
    stopBranch();
    setVariationScores([]);
    setViewLine('main');
  }, [getHistory, branchWindowOpenRef, stopBranch, setVariationScores, setViewLine]);
}

// A branch without a turn stood on the edits alone and goes with them.
function useResetTeams(ctx: ReplayContext, kept: KeptVariations, discardVariation: () => void) {
  const { branching, history } = ctx.branch;
  const { resetTeams } = ctx.knowledge;
  const { forgetSets } = kept;
  return useCallback(() => {
    forgetSets();
    const empty = branching && history.length === 0;
    if (empty) discardVariation();
    resetTeams({ rebuild: !empty });
  }, [branching, history, resetTeams, forgetSets, discardVariation]);
}

export function useTimelineController(ctx: ReplayContext, transients: Transients) {
  const { replayData, snapshots } = ctx.replay;
  const { branching, variationStartTurn, history, stopBranch } = ctx.branch;
  const { evaluation, branchWindowOpenRef } = ctx;
  const { interruptPlayOut, clearDraftChoices, setPendingConfirm, setPlayOut, setPlayOutNotice, setDraftChoices, playOutRef } = transients;

  const timeline = useTimeline({
    replayId: replayData?.id, snapshots, branching, variationStartTurn, history,
    interruptPlayOut, onNavigate: clearDraftChoices, variationEnded: branching && (ctx.branch.simState?.ended ?? false),
    playingOut: !!transients.playOut?.active,
  });
  const evalResultMatchesView = evaluation.resultTag === null || evaluation.resultTag === timeline.evalViewKey;
  const liveEvalStatus: typeof evaluation.status =
    evaluation.status === 'done' && !evalResultMatchesView ? 'stale' : evaluation.status;

  // Against the live tip, not the pointer: a run plays on at the tip while the pointer may stand elsewhere.
  const tipEvalStatus: typeof evaluation.status =
    evaluation.status === 'done' && evaluation.resultTag !== null && evaluation.resultTag !== (timeline.tip?.key ?? null) ? 'stale' : evaluation.status;

  const kept = useKeptOf(ctx, timeline.maxTurn);
  const dropEmptyVariation = useDropEmptyVariation(ctx, timeline);
  const deviation = useDeviationLayer(ctx, transients, timeline, kept, dropEmptyVariation);
  const keptRestore = useKeptRestoreOf(ctx, transients, timeline, kept, deviation);
  const { setBranchDivergence } = deviation;
  const { restorePointer } = timeline;
  const { landRef } = ctx;
  useEffect(() => {
    landRef.current = turn => {
      if (!playOutRef.current) restorePointer({ turn, line: 'main' }, null);
    };
  }, [landRef, restorePointer, playOutRef]);
  const { maxTurn, setViewTurn, setViewLine, setVariationScores, resetPointer } = timeline;

  const { forget } = kept;
  const discardVariation = useCallback(() => {
    forget();
    branchWindowOpenRef.current = false;
    stopBranch();
    setBranchDivergence(null);
    setPendingConfirm(null);
    setPlayOut(null);
    setPlayOutNotice(null);
    setDraftChoices({ p1: [], p2: [] });
    setVariationScores([]);
    setViewLine('main');
    setViewTurn(current => Math.min(current, maxTurn));
  }, [stopBranch, maxTurn, setViewTurn, setViewLine, setVariationScores, setBranchDivergence,
    branchWindowOpenRef, setPendingConfirm, setPlayOut, setPlayOutNotice, setDraftChoices, forget]);

  const resetTeams = useResetTeams(ctx, kept, discardVariation);

  const { takeLanding } = ctx.newGame;
  const landOnTurn = timeline.landOnTurn;
  useEffect(() => {
    resetPointer();
    setBranchDivergence(null);
    branchWindowOpenRef.current = false;
    stopBranch();
    const tip = takeLanding(replayData?.id);
    // A selection, not a restore: a reloaded frame reports turn 1 until it loads; the landing guard drops that report.
    if (tip !== null) landOnTurn(tip);
  }, [replayData?.id, stopBranch, resetPointer, setBranchDivergence, branchWindowOpenRef, takeLanding, landOnTurn]);
  useRequestedTurnOf(ctx, maxTurn, landOnTurn);
  useTurnInAddressOf(ctx, timeline.viewTurn, timeline.viewT0);

  return { timeline, deviation, evalResultMatchesView, liveEvalStatus, tipEvalStatus, discardVariation, dropEmptyVariation, resetTeams, kept, keptRestore };
}

export type BoardController = ReturnType<typeof useTimelineController>;
