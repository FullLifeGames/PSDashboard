import { PSReplayFrame } from './PSReplayFrame';
import { isGameId } from '../lib/new-game/record';
import { gameShareLink, idleTip, unsavedVariation, variationOpen, variationPanelOpen } from './game-tip';
import { DockRegion } from './dock/DockRegion';
import { LeadPanel } from './LeadPanel';
import { VariationPanel } from './VariationPanel';
import { playOutProps } from './play-out-props';
import { useBranchSaveShare } from './useBranchSaveShare';
import { AppTopBar } from './AppTopBar';
import { TimelineBar } from './TimelineBar';
import { ConfirmBanner } from './ConfirmBanner';
import { KeptVariationBar } from './KeptVariationBar';
import { useLayoutHeight } from '../hooks/useLayoutHeight';
import { useDiscardAsk } from '../hooks/useDiscardAsk';
import { replaceVariationMessage } from '../hooks/useAskReplace';
import { turnEntryCount } from '../lib/variation-turns';
import { WorkspaceEvalColumn } from './WorkspaceEvalColumn';
import type { AppController } from '../hooks/useAppController';
import { useCallback, useMemo, useState } from 'react';
import type { FrameSide } from '../hooks/useReplayFrame';
import { inferReplayFormatId, logRules, replayLinkId, type ReplayData } from '@fulllifegames/replay-core';
import { useFormatOffersTera } from '../hooks/useFormatOffersTera';
import { ReplayRulesContext } from '../lib/replay-rules';
import { GuessedBodiesContext, guessedBodies } from '../lib/stand-in-mark';
import { REPLAY_FRAME_HEIGHT } from '../lib/replay-html';
import { parseReplayUrl } from '../lib/replay-fetcher';

interface WorkspaceProps {
  app: AppController;
  replayData: ReplayData;
  onNewGame?: () => void;
}

function WorkspaceTopBar({ app, replayData, onNewGame }: WorkspaceProps) {
  const { branchPreparing, branchProgress, cancelPreparation, branchDivergence } = app.board.deviation;
  const { setEditorSide, setSetsPanelOpen, handleTeamLoad, teamPasteStatus, teamPasteError } = app.ctx.knowledge;
  const { loading, error, embed, loadReplay, loadReplayFile, loadedReplayUrl, closeReplay } = app.ctx.replay;
  const { prefs, setPrefs } = app.ctx.evaluation;
  const teraProbe = useFormatOffersTera(inferReplayFormatId(replayData), true);
  const teraPending = teraProbe.pending && isGameId(replayData.id) && prefs.tera === 'auto';
  return (
    <AppTopBar
      replayData={replayData}
      usageStats={app.ctx.smogon.usageStats}
      setAssumptions={app.ctx.smogon.setAssumptions}
      branchPreparing={branchPreparing}
      branchProgress={branchProgress}
      showBranch={app.analysis.showBranch && !idleTip(app)}
      viewed={{ turn: app.board.timeline.viewT0 ? 0 : app.board.timeline.viewTurn, variation: app.board.timeline.viewingVariation && !app.board.timeline.viewT0 }}
      animateBranchTurns={app.ctx.animateBranchTurns}
      branchDivergence={branchDivergence}
      onCancelPreparation={cancelPreparation}
      onAnimateChange={app.ctx.setAnimateBranchTurns}
      opponentReads={!!prefs.hardMode}
      onOpponentReadsChange={value => setPrefs({ ...prefs, hardMode: value })}
      onEditSide={setEditorSide}
      onOpenSets={() => setSetsPanelOpen(true)}
      search={{
        prefs, onPrefsChange: setPrefs, external: app.ctx.engines.selected.source !== 'builtin', showTera: teraProbe.offers, teraPending, engines: app.ctx.engines,
        running: app.board.liveEvalStatus === 'searching' || app.board.liveEvalStatus === 'reconstructing',
      }}
      embed={embed}
      loader={embed ? undefined : {
        onLoad: url => {
          if (parseReplayUrl(url) === replayLinkId(replayData).toLowerCase() && variationOpen(app)) closeReplay();
          void loadReplay(url);
        },
        onLoadFile: loadReplayFile,
        onTeamLoad: handleTeamLoad,
        loading,
        error,
        loadedUrl: loadedReplayUrl,
        teamStatus: teamPasteStatus,
        teamError: teamPasteError,
        onNewGame,
        onShareGame: app.ctx.newGame.record ? () => gameShareLink(app) : undefined,
        onOpenGame: app.ctx.newGame.openRecord,
        currentGameId: app.ctx.newGame.record?.id ?? null,
        unsavedVariation: () => unsavedVariation(app),
        variationOpen: () => variationOpen(app),
      }}
      newGame={isGameId(replayData.id)}
      onReportIssue={app.support.reportIssue}
    />
  );
}

// A new document of the same replay (a link with ?p2) starts a new report.
function frameIdentity(app: AppController, replayData: ReplayData): string {
  const base = `${replayData.id}:${replayData.viewpoint ?? 'p1'}`;
  return app.analysis.showBranch && app.board.timeline.viewingVariation ? `${base}:branch:${app.analysis.branchReloadKey}` : `${base}:replay`;
}

// A report belongs to the frame that sent it; until its first report the replay's viewpoint stands.
function useNearSide(identity: string, viewpoint: FrameSide | undefined) {
  const [report, setReport] = useState<{ frame: string; side: FrameSide | null }>({ frame: identity, side: null });
  if (report.frame !== identity) setReport({ frame: identity, side: null });
  const onSideChange = useCallback((side: FrameSide) => setReport({ frame: identity, side }), [identity]);
  return { nearSide: (report.frame === identity ? report.side : null) ?? viewpoint ?? 'p1', onSideChange };
}

function BattleFrame({ app, replayData, onSideChange }: WorkspaceProps & { onSideChange: (side: FrameSide) => void }) {
  const { showBranch, simLog, latestBranchHistoryEntry, branchReloadKey } = app.analysis;
  const { viewingVariation, viewTurn, viewT0, navSeek, handleReplayTurn, followedPlay, tipTurn } = app.board.timeline;
  const { playOut } = app.transients;
  const appendMode = playOut?.active ? 'hold' : app.ctx.animateBranchTurns ? 'play' : 'follow-end';
  const openAtTurn = appendMode === 'play' && followedPlay && tipTurn !== null && viewTurn === tipTurn ? tipTurn - 1 : null;
  return (
    <div className="ps-iframe-wrap">
      {showBranch && viewingVariation ? (
        <PSReplayFrame
          key="branch"
          log={simLog}
          format={replayData.format}
          p1={replayData.players[0]}
          p2={replayData.players[1]}
          title="Branch Simulation"
          height={REPLAY_FRAME_HEIGHT}
          seekTurn={viewTurn}
          autoPlay={false}
          viewpoint={replayData.viewpoint}
          liveUpdates
          liveAppendMode={appendMode}
          liveAppendTurn={latestBranchHistoryEntry?.turnNumber ?? null}
          openAtTurn={openAtTurn}
          reloadKey={branchReloadKey}
          seekRequest={navSeek}
          onTurnChange={handleReplayTurn}
          onSideChange={onSideChange}
          choosers={false}
        />
      ) : (
        <PSReplayFrame
          key="replay"
          log={replayData.log}
          format={replayData.format}
          p1={replayData.players[0]}
          p2={replayData.players[1]}
          height={REPLAY_FRAME_HEIGHT}
          seekTurn={viewT0 ? 0 : viewTurn}
          autoPlay={false}
          viewpoint={replayData.viewpoint}
          reloadKey={mainFrameKey(replayData)}
          onTurnChange={handleReplayTurn}
          onSideChange={onSideChange}
          choosers={false}
        />
      )}
    </div>
  );
}

const mainFrameKey = (replayData: { id: string; log: string }) =>
  isGameId(replayData.id) ? `${replayData.id}:original:${replayData.log.length}` : `${replayData.id}:original`;

function LeadRegion({ app, replayData, nearSide }: WorkspaceProps & { nearSide: FrameSide }) {
  const { variationSpan } = app.board.timeline;
  const { executing, history } = app.ctx.branch;
  const { branchPreparing, leadOptions, startLeadVariation } = app.board.deviation;
  const { replayGameType, bringCount } = app.ctx.meta;
  const { setLeadPicks } = app.transients;
  const withBring = (leads: { p1: string[]; p2: string[] }) => (bringCount !== null ? { ...leads, bring: true } : leads);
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
      onPicksChange={picks => setLeadPicks(picks && withBring(picks))}
      nearSide={nearSide}
      teamPreview={app.ctx.newGame.record?.teamPreview}
    />
  );
}

function LeadSlot({ app, replayData, nearSide }: WorkspaceProps & { nearSide: FrameSide }) {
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

function BranchSidePanels({ app, replayData, onDiscard }: WorkspaceProps & { onDiscard: () => void }) {
  const { viewTurn, viewT0, viewingVariation, variationSpan, maxTurn, navigateTo } = app.board.timeline;
  const { history } = app.ctx.branch;
  const { snapshots } = app.ctx.replay;
  const branchStartTurn = variationSpan?.startTurn ?? viewTurn;
  const record = app.ctx.newGame.record;
  const game = record ? { record, view: { turn: viewTurn, line: viewingVariation ? 'variation' as const : 'main' as const, ...(viewT0 ? { t0: true } : {}) } } : null;
  const slots = useBranchSaveShare({ replayData, branchTurn: branchStartTurn, history, finalLog: app.analysis.simLog, game });
  return (
    <VariationPanel
      key={branchStartTurn}
      span={variationSpan}
      viewTurn={viewTurn}
      maxTurn={maxTurn}
      viewingVariation={viewingVariation}
      playOut={playOutProps(app)}
      onDiscard={onDiscard}
      branchStartTurn={branchStartTurn}
      history={history}
      snapshots={snapshots}
      currentPosition={{ turn: viewTurn, line: viewingVariation ? 'variation' : 'main' }}
      onNavigate={navigateTo}
      ended={app.ctx.branch.simState?.ended ?? false}
      slots={slots}
    />
  );
}

function WorkspaceAlert({ text }: { text: string }) {
  return (
    <div className="ps-panel" role="alert" style={{ marginTop: 6, padding: '6px 10px', fontSize: 11, color: '#e6b36a' }}>
      {text}
    </div>
  );
}

function KeptVariationSlot({ app }: { app: AppController }) {
  const { offer, drop } = app.board.kept;
  const { restore, note } = app.board.keptRestore;
  const discard = useDiscardAsk(offer?.turns ?? 0, drop);
  const { usageStats, setAssumptions } = app.ctx.smogon;
  const open = idleTip(app) ? null : app.board.timeline.variationSpan;
  const [asked, setAsked] = useState(false);
  if (asked && !(offer && open)) setAsked(false);
  return (
    <>
      {offer && (
        <KeptVariationBar
          record={offer}
          disabled={app.board.deviation.branchPreparing || usageStats.loading || setAssumptions.loading}
          onRestore={open ? () => setAsked(true) : restore}
          onDiscard={discard.request}
        />
      )}
      {discard.question && <ConfirmBanner message={discard.question.message} proceedLabel="Discard variation" onProceed={discard.question.proceed} onCancel={discard.question.cancel} />}
      {asked && open && (
        <ConfirmBanner
          message={replaceVariationMessage('Restore variation', open)}
          onProceed={() => { setAsked(false); restore(); }}
          onCancel={() => setAsked(false)}
        />
      )}
      {note && <WorkspaceAlert text={note} />}
    </>
  );
}

function WorkspaceLeft({ app, replayData, onNewGame }: WorkspaceProps) {
  const { branchDivergence, variationNotice } = app.board.deviation;
  const { variationSpan } = app.board.timeline;
  const { nearSide, onSideChange } = useNearSide(frameIdentity(app, replayData), replayData.viewpoint);
  const discard = useDiscardAsk(turnEntryCount(app.ctx.branch.history), app.board.discardVariation);
  return (
    <div className="ps-main-left">
      <WorkspaceTopBar app={app} replayData={replayData} onNewGame={onNewGame} />
      <BattleFrame app={app} replayData={replayData} onSideChange={onSideChange} />
      <TimelineBar
        viewT0={app.board.timeline.viewT0}
        viewTurn={app.board.timeline.viewTurn}
        viewLine={app.board.timeline.viewLine}
        variationSpan={variationSpan}
        maxTurn={app.board.timeline.maxTurn}
        endSnapshotTurn={app.board.timeline.endSnapshotTurn}
        atEndPosition={app.board.timeline.atEndPosition}
        viewingVariation={app.board.timeline.viewingVariation}
        variationEnded={app.ctx.branch.simState?.ended ?? false}
        idle={idleTip(app)}
        onNavigate={app.board.timeline.navigateTo}
        onGraphSelectLine={app.board.timeline.handleGraphSelectLine}
      />
      {discard.question && <ConfirmBanner message={discard.question.message} proceedLabel="Discard variation" onProceed={discard.question.proceed} onCancel={discard.question.cancel} />}
      <KeptVariationSlot app={app} />
      {branchDivergence && !app.analysis.showBranch && <WorkspaceAlert text={`⚠ ${branchDivergence}`} />}
      {variationNotice && <WorkspaceAlert text={variationNotice} />}
      {variationPanelOpen(app) && <BranchSidePanels app={app} replayData={replayData} onDiscard={discard.request} />}
      <LeadSlot app={app} replayData={replayData} nearSide={nearSide} />
      <DockRegion app={app} replayId={replayData.id} nearSide={nearSide} />
    </div>
  );
}

export function ReplayWorkspace({ app, replayData, onNewGame }: WorkspaceProps) {
  const rules = useMemo(() => logRules(replayData.log), [replayData]);
  const { statsP1Info, statsP2Info } = app.ctx.knowledge;
  const { bringWorlds } = app.ctx.meta;
  const isGuessed = useMemo(() => guessedBodies(statsP1Info, statsP2Info, rules, bringWorlds), [statsP1Info, statsP2Info, rules, bringWorlds]);
  const layoutRef = useLayoutHeight();
  return (
    <ReplayRulesContext.Provider value={rules}>
      <GuessedBodiesContext.Provider value={isGuessed}>
        <div className="ps-main-layout" ref={layoutRef}>
          <WorkspaceLeft app={app} replayData={replayData} onNewGame={onNewGame} />
          <WorkspaceEvalColumn app={app} replayData={replayData} />
        </div>
      </GuessedBodiesContext.Provider>
    </ReplayRulesContext.Provider>
  );
}
