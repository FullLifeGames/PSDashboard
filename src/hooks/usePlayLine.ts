import { useCallback, useMemo, useState } from 'react';
import { replayRules, type ReplayData } from '@fulllifegames/replay-core';
import type { EvalLine } from '@fulllifegames/eval-engine';
import type { AppController } from './useAppController';
import { lineHistory } from '../lib/line-history';
import { snapshotAt } from '../lib/eval-acquire';
import type { BringListHost } from '../lib/bring-list-host';
import { lineAnchor, type LineConfirm, type LinePlace, type LinesHost } from '../lib/line-view';
import { useWinPaths } from './useWinPaths';
import { useBringRanking } from './useBringRanking';
import { bringListAllowed } from '../lib/bring-list-view';
import { picksFor } from '../lib/engine-leads';

const replaceMessage = (turn: number, span: { startTurn: number; length: number }) =>
  `Play this line from turn ${turn}: replace the existing variation from turn ${span.startTurn} ` +
  `(${span.length} ${span.length === 1 ? 'turn' : 'turns'})?`;

interface AskedReplace { line: EvalLine; turn: number; place: LinePlace; span: { startTurn: number; length: number } }

/** The click on ▶ Play: the line becomes a variation from the graded turn, with its dice, after the replace confirm. */
export function usePlayLine(app: AppController): { onPlay: (line: EvalLine, turn: number, place?: LinePlace) => void; confirm: LineConfirm | null } {
  const { restoreVariation } = app.board.deviation;
  const { timeline } = app.board;
  const { variationSpan, followNextTip, setVariationScores } = timeline;
  const { setPlayOutNotice } = app.transients;
  const { offer, release } = app.board.kept;
  const { markPlayed } = app.ctx.branch;
  const standing = useMemo(() => (offer ? { startTurn: offer.startTurn, length: offer.turns } : variationSpan), [offer, variationSpan]);
  const [asked, setAsked] = useState<AskedReplace | null>(null);
  const run = useCallback((line: EvalLine, turn: number) => {
    setAsked(null);
    setPlayOutNotice(null);
    setVariationScores([]);
    followNextTip();
    release();
    void restoreVariation({
      startTurn: turn, history: lineHistory(line, turn), prefill: { p1Choices: [], p2Choices: [] }, pinnedTeams: null,
    }).then(markPlayed);
  }, [restoreVariation, followNextTip, setVariationScores, setPlayOutNotice, release, markPlayed]);
  const onPlay = useCallback((line: EvalLine, turn: number, place: LinePlace = 'lines') => {
    if (standing) setAsked({ line, turn, place, span: { startTurn: standing.startTurn, length: standing.length } });
    else run(line, turn);
  }, [standing, run]);
  const current = asked && standing && asked.span.startTurn === standing.startTurn && asked.span.length === standing.length
    ? asked
    : null;
  const confirm = useMemo((): LineConfirm | null => current && {
    anchor: lineAnchor(current.line, current.turn, current.place),
    message: replaceMessage(current.turn, current.span),
    proceed: () => run(current.line, current.turn),
    cancel: () => setAsked(null),
  }, [current, run]);
  return { onPlay, confirm };
}

export function useLinesHost(app: AppController, replayData: ReplayData): LinesHost {
  const { onPlay, confirm } = usePlayLine(app);
  const winPaths = useWinPaths(app, replayData);
  const { snapshots } = app.ctx.replay;
  const { analysisTurn, liveEvalView, viewingVariation, variationSpan } = app.board.timeline;
  const bring = useBringRanking(app, replayData, bringListAllowed({
    turn: analysisTurn,
    hasLeadResult: !liveEvalView && app.analysis.leadAnalysisData !== null,
    viewingVariation: viewingVariation || variationSpan !== null,
    externalEngine: app.ctx.engines.selected.source !== 'builtin',
  }), app.ctx.evaluation.graph.lead?.result ?? null);
  const earlyLines = app.analysis.earlyLines ?? null;
  const lineComing = app.analysis.lineComing;
  const hardMode = !!app.ctx.evaluation.prefs.hardMode;
  const { leadOptions } = app.board.deviation;
  const { fillLeads } = app.transients;
  const takeBring = useCallback<NonNullable<BringListHost['onTake']>>((side, { lead, back }) => {
    const picks = picksFor(leadOptions[side], lead, back, [], lead.length + back.length, replayRules(replayData));
    if (picks) fillLeads({ [side]: picks });
  }, [leadOptions, fillLeads, replayData]);
  return useMemo(() => ({
    rules: replayRules(replayData),
    snapshot: analysisTurn !== null && analysisTurn >= 1 ? snapshotAt(snapshots, analysisTurn) : null,
    snapshotAt: (turn: number) => snapshotAt(snapshots, turn),
    onPlay,
    confirm,
    winPaths,
    bring: { ...bring, onTake: takeBring },
    earlyLines,
    lineComing,
    ...(hardMode ? { hardMode } : {}),
  }), [replayData, snapshots, analysisTurn, onPlay, confirm, winPaths, bring, takeBring, earlyLines, lineComing, hardMode]);
}
