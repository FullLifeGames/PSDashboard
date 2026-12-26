import { useCallback } from 'react';
import { replayRules, type ReplayData } from '@fulllifegames/replay-core';
import type { AppController } from '../hooks/useAppController';
import type { FrameSide } from '../hooks/useReplayFrame';
import { engineLeadsControl } from '../lib/engine-leads';
import { useTeamPreview } from '../lib/replay-rules';
import { ConfirmBanner } from './ConfirmBanner';
import { LeadPanel } from './LeadPanel';

interface Props {
  app: AppController;
  replayData: ReplayData;
  nearSide: FrameSide;
}

function LeadRegion({ app, replayData, nearSide }: Props) {
  const { variationSpan } = app.board.timeline;
  const { executing, history } = app.ctx.branch;
  const { branchPreparing, leadOptions, startLeadVariation } = app.board.deviation;
  const { replayGameType, bringCount } = app.ctx.meta;
  const teamPreview = useTeamPreview();
  const { setLeadPicks, leadFill, fillLeads } = app.transients;
  const { bringOnlyLists } = app.ctx.meta;
  const engineLeads = engineLeadsControl({
    log: replayData.log, result: app.ctx.evaluation.graph.lead?.result ?? null, leads: app.analysis.leadAnalysisData,
    options: leadOptions, bringOnlyLists, maxPicks: bringCount ?? (replayGameType === 'doubles' ? 2 : 1), rules: replayRules(replayData), onFill: fillLeads,
  });
  const withBring = useCallback((leads: { p1: string[]; p2: string[] }) => (bringCount !== null ? { ...leads, bring: true } : leads), [bringCount]);
  const publishPicks = useCallback((picks: { p1: string[]; p2: string[] } | null) => setLeadPicks(picks && withBring(picks)), [setLeadPicks, withBring]);
  return (
    <LeadPanel
      key={`${replayData.id}:${leadOptions.p1.length}`}
      playerNames={[replayData.players[0], replayData.players[1]]}
      p1Options={leadOptions.p1}
      p2Options={leadOptions.p2}
      leadsPerSide={replayGameType === 'doubles' ? 2 : 1}
      bringCount={bringCount}
      pickedLeads={variationSpan?.startTurn === 0 ? history[0]?.leadChoices ?? null : null}
      executing={executing || branchPreparing}
      onStart={leads => startLeadVariation(withBring(leads))}
      onPicksChange={publishPicks}
      nearSide={nearSide}
      teamPreview={teamPreview}
      fill={leadFill}
      engineLeads={engineLeads}
    />
  );
}

export function LeadSlot({ app, replayData, nearSide }: Props) {
  const { pendingConfirm, setPendingConfirm, playOut } = app.transients;
  if (!app.board.timeline.viewT0 || playOut?.active) return null;
  return (
    <>
      {pendingConfirm && (
        <ConfirmBanner
          message={pendingConfirm.message}
          onProceed={pendingConfirm.proceed}
          onCancel={() => { setPendingConfirm(null); app.engine.walk.clearPendingPick(); }}
        />
      )}
      <LeadRegion app={app} replayData={replayData} nearSide={nearSide} />
    </>
  );
}
