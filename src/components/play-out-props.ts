import type { AppController } from '../hooks/useAppController';
import { playOutJoinsGame } from '../hooks/useNewGame';
import type { PlayOutBarProps } from './PlayOutBar';

export function playOutProps(app: AppController): PlayOutBarProps | null {
  if (!app.engine.evalView.evalAvailable) return null;
  const { playOut, playOutNotice, fastPlayOut, setFastPlayOut, leadPicks } = app.transients;
  const { viewTurn, viewT0, variationSpan, viewingVariation, atEndPosition, atVariationEnd } = app.board.timeline;
  const { usageStats, setAssumptions } = app.ctx.smogon;
  const { startPlayOut, stopPlayOut, watchFrom } = app.engine.playOutControls;
  return {
    playOut,
    playOutNotice,
    hasVariation: variationSpan !== null,
    ended: viewingVariation ? atVariationEnd : atEndPosition,
    viewTurn,
    atTurnZero: viewT0,
    leadsPicked: leadPicks !== null,
    joinsGame: playOutJoinsGame(app.ctx.newGame.record, app.board.timeline),
    startDisabled: app.board.deviation.branchPreparing || usageStats.loading || setAssumptions.loading,
    fastPlayOut,
    onStartPlayOut: startPlayOut,
    onStopPlayOut: stopPlayOut,
    onWatchFrom: watchFrom,
    onFastPlayOutChange: setFastPlayOut,
  };
}
