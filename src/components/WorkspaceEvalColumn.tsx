import { useMemo } from 'react';
import type { EvalResult } from '@fulllifegames/eval-engine';
import type { EvalStatus, StoppedRun } from '../hooks/useEvaluation';
import { stoppedEmptyHere } from '../lib/stopped-line';
import { EvalPanel } from './EvalPanel';
import { PlayOutBar } from './PlayOutBar';
import { resultPositionLabel } from './eval/turn-copy';
import { BattleStatsPanel } from './BattleStatsPanel';
import type { AppController } from '../hooks/useAppController';
import { gameTipTurn } from '../hooks/useNewGame';
import { idleTip, variationPanelOpen } from './game-tip';
import { variationBoardShares } from '../lib/variation-shares';
import type { ReplayData } from '@fulllifegames/replay-core';
import { useLinesHost } from '../hooks/usePlayLine';
import { playOutProps } from './play-out-props';

interface WorkspaceColumnProps {
  app: AppController;
  replayData: ReplayData;
}

function analysisPropsFor(liveEvalView: boolean, analysisTurn: number | null, analysis: AppController['analysis']) {
  return {
    analysis: !liveEvalView ? analysis.turnAnalysis : null,
    faintedShares: analysis.faintedShares,
    reads: !liveEvalView ? analysis.turnReads : null,
    leadAnalysis: !liveEvalView && analysisTurn === 0 ? analysis.leadAnalysisData : null,
    reportLeads: analysis.leadAnalysisData,
    report: !liveEvalView ? analysis.gameReport : null,
    reviewAnalyses: !liveEvalView ? analysis.gameAnalyses : null,
  };
}

// A result still streaming in for a position the pointer left maps its choices onto the wrong position.
const linesClickable = (liveEvalView: boolean, evalResultMatchesView: boolean) => !liveEvalView || evalResultMatchesView;

const endedFor = (atVariationEnd: boolean, simState: AppController['ctx']['branch']['simState']) =>
  (atVariationEnd ? { winner: simState?.winner ?? null } : null);

// The turn on screen while its slot still holds the move the What-if loader put there.
function whatIfTurn(app: AppController): number | null {
  const pick = app.transients.whatIf;
  if (!pick || pick.turn !== app.board.timeline.viewTurn) return null;
  const held = app.ctx.branch.simState?.[`${pick.side}Choices`][pick.slot];
  return held?.kind === 'move' && held.moveId === pick.moveId ? pick.turn : null;
}

function idleReads(app: AppController, viewingVariation: boolean, resultTag: string | null) {
  const idle = idleTip(app);
  return { idle, viewingVariation: viewingVariation && !idle, resultTag: idle ? resultTag?.replace(/^variation:/, 'main:') ?? null : resultTag };
}

function useVariationShares(history: AppController['ctx']['branch']['history'], variationSpan: { startTurn: number } | null) {
  return useMemo(() => (variationSpan ? variationBoardShares(history, variationSpan.startTurn) : []), [history, variationSpan]);
}

function stoppedDepth(stopped: StoppedRun | null, shown: { live: boolean; status: EvalStatus; matches: boolean }, result: EvalResult | null): number | null {
  return stopped && shown.live && shown.status === 'stale' && shown.matches ? result?.depthCompleted ?? 1 : null;
}

function EvalSection({ app, replayData }: WorkspaceColumnProps) {
  const { evaluation } = app.ctx;
  const { replayGameType } = app.ctx.meta;
  const { liveEvalStatus, evalResultMatchesView } = app.board;
  const {
    viewTurn, viewingVariation, liveEvalView, liveSimTurn, analyzableTurns, analysisTurn,
    handleGraphSelectLine, variationSpan, variationScores, atVariationEnd,
  } = app.board.timeline;
  const {
    handleEvaluate, handleAnalyzeGame, analyzedResult, analyzedSettings,
    analyzeTarget, handleAnalyzeTurn,
  } = app.engine.evalView;
  const { handleExploreChoice, handlePickPair } = app.engine.walk;
  const { playOut, fastPlayOut } = app.transients;
  // The rows at turn 0 rank the leads: a click on one finds no live position.
  const clickable = linesClickable(liveEvalView, evalResultMatchesView) && analysisTurn !== 0;
  const reads = idleReads(app, viewingVariation, evaluation.resultTag);
  const variationShares = useVariationShares(app.ctx.branch.history, variationSpan);
  const linesHost = useLinesHost(app, replayData);
  return (
    <EvalPanel
      linesHost={linesHost}
      gameId={replayData.id}
      playerNames={[replayData.players[0], replayData.players[1]]}
      status={liveEvalView ? liveEvalStatus : 'idle'}
      result={analyzedResult}
      resultSettings={analyzedSettings}
      onAnalyzeTurn={!liveEvalView ? handleAnalyzeTurn : undefined}
      analyzeTarget={!liveEvalView ? analyzeTarget : null}
      smogonPending={app.engine.smogonPending}
      progress={evaluation.progress}
      reconstructProgress={evaluation.reconstructProgress}
      error={evaluation.error}
      prefs={evaluation.prefs}
      engines={app.ctx.engines}
      onPrefsChange={evaluation.setPrefs}
      onEvaluate={liveEvalView ? handleEvaluate : undefined}
      onCancel={evaluation.stop}
      stoppedEmpty={stoppedEmptyHere(evaluation.stopped, { live: liveEvalView, status: liveEvalStatus, key: app.board.timeline.evalViewKey })}
      stoppedAt={stoppedDepth(evaluation.stopped, { live: liveEvalView, status: liveEvalStatus, matches: evalResultMatchesView }, analyzedResult)}
      onPickChoice={clickable ? handleExploreChoice : undefined}
      onPickPair={clickable ? handlePickPair : undefined}
      graph={evaluation.graph}
      onAnalyzeGame={handleAnalyzeGame}
      ended={endedFor(atVariationEnd, app.ctx.branch.simState)}
      positionLabel={liveEvalView ? resultPositionLabel(reads.resultTag, { viewTurn, viewingVariation: reads.viewingVariation, whatIfTurn: whatIfTurn(app) }, evaluation.resultReplacement) : null}
      playOutProgress={playOut?.active ? { startTurn: playOut.startTurn, turns: playOut.turns, atTurn: liveSimTurn, fast: fastPlayOut, stopping: !!playOut.stopping, game: app.ctx.newGame.record !== null } : null}
      graphMaxTurn={analyzableTurns}
      analysisTurn={analysisTurn}
      onSelectTurn={handleGraphSelectLine}
      currentTurn={viewTurn}
      currentLine={reads.viewingVariation ? 'variation' : 'main'}
      variation={variationSpan && !reads.idle ? { startTurn: variationSpan.startTurn, scores: variationScores, shares: variationShares } : null}
      {...analysisPropsFor(liveEvalView, analysisTurn, app.analysis)}
      doubles={replayGameType === 'doubles'}
      openTurn={app.ctx.newGame.record ? gameTipTurn(app.ctx.newGame.record) : null}
    />
  );
}

export function WorkspaceEvalColumn({ app, replayData }: WorkspaceColumnProps) {
  const { evalAvailable } = app.engine.evalView;
  const { statsP1Info, statsP2Info } = app.ctx.knowledge;
  const playOut = variationPanelOpen(app) ? null : playOutProps(app);
  return (
    <div className="ps-main-right">
      {evalAvailable && <EvalSection app={app} replayData={replayData} />}
      {playOut && <PlayOutBar {...playOut} />}
      <BattleStatsPanel
        replayData={replayData}
        p1Info={statsP1Info}
        p2Info={statsP2Info}
      />
    </div>
  );
}
