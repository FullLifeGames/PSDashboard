import {
  chanceRolled, type GameReport, type LeadAnalysis, regretText, rollText, shownAttribution, type SideAnalysis, type TurnAnalysis, winDeltaText,
} from '@fulllifegames/eval-engine';
import type { TurnEvalSettings } from '../hooks/useEvaluation';
import { attributionBadge, leadTier, momentMovesShown } from './eval-badges';
import { leadGradeSize, neverActedText, noChoiceText, regretView } from './eval/turn-copy';
import { sideIndex } from '@fulllifegames/replay-core';

interface EvalGameReportProps {
  report: GameReport;
  playerNames: [string, string];
  onSelectTurn?: (turn: number) => void;
  /** Turn-0 verdicts; a doubles lead carries no mistake tier (`leadTier`). */
  leads?: LeadAnalysis | null;
  settingsFor?: (turn: number) => TurnEvalSettings | null;
  slotNamesAt?: (turn: number, side: 'p1' | 'p2') => readonly string[] | undefined;
}

type SettingsFor = EvalGameReportProps['settingsFor'];
type SelectTurn = EvalGameReportProps['onSelectTurn'];

function SettingsBadge({ turn, settingsFor }: { turn: number; settingsFor: SettingsFor }) {
  const settings = settingsFor?.(turn);
  if (!settings) return null;
  return (
    <span
      style={{ color: '#667', fontSize: 9 }}
      title={settings.mode === 'mcts'
        ? 'Evaluated with the MCTS engine'
        : `Evaluated at depth ${settings.depth} · ${settings.samples} sample${settings.samples > 1 ? 's' : ''}${settings.depth === 1 && settings.samples === 1 ? ' (fast scan)' : ''} · deepen from the turn view`}
    >
      {settings.mode === 'mcts' ? 'MCTS' : `d${settings.depth}`}
    </span>
  );
}

function AccuracyLine({ report, playerNames }: Pick<EvalGameReportProps, 'report' | 'playerNames'>) {
  if (!(report.accuracy && (report.accuracy.p1 !== null || report.accuracy.p2 !== null))) return null;
  return (
    <div
      className="ps-eval-analysis-row"
      style={{ fontSize: 10, color: '#aab' }}
      title="Win-probability loss per graded turn through the Lichess accuracy curve; forced turns excluded. Harmonic + volatility-weighted aggregate: one blunder drags hard."
    >
      accuracy: {playerNames[0]} {report.accuracy.p1 !== null ? `${Math.round(report.accuracy.p1)}%` : '—'}
      {' · '}{playerNames[1]} {report.accuracy.p2 !== null ? `${Math.round(report.accuracy.p2)}%` : '—'}
    </div>
  );
}

function LeadChips({ leads, playerNames, onSelectTurn }: { leads: LeadAnalysis; playerNames: [string, string]; onSelectTurn: SelectTurn }) {
  const leadMisplays = (['p1', 'p2'] as const).filter(side =>
    leadTier(leads[side]) === 'mistake' || leadTier(leads[side]) === 'blunder');
  if (leadMisplays.length === 0) return null;
  return (
    <div className="ps-eval-report-moments">
      {leadMisplays.map(side => {
        const lead = leads[side];
        const tone = lead.tier === 'blunder' ? '#ff7a7a' : '#f3a6a6';
        const strip = (label: string) => label.replace(/^Lead /, '');
        return (
          <button
            key={`lead-${side}`}
            type="button"
            className="ps-btn ps-eval-report-moment"
            onClick={() => onSelectTurn?.(0)}
            title="Jump to the team-preview analysis"
          >
            <span style={{ color: '#cde' }}>T0</span>
            <span style={{ color: tone }}>{playerNames[sideIndex(side)]}</span>
            <span style={{ color: '#aab' }}>led {lead.played ? strip(lead.played.label) : '?'}</span>
            <span style={{ color: '#778' }}>better: {lead.best ? strip(lead.best.label) : '?'}</span>
            <span style={{ color: tone }}>{leadGradeSize(lead)}</span>
          </button>
        );
      })}
    </div>
  );
}

function MisplayChip({ misplay, playerNames, onSelectTurn, settingsFor, slotNames }: {
  misplay: GameReport['misplays'][number]; playerNames: [string, string]; onSelectTurn: SelectTurn; settingsFor: SettingsFor; slotNames: readonly string[] | undefined;
}) {
  const tone = misplay.sacrifice ? '#9aa5b1'
    : misplay.riskUnpunished ? '#b6a46a'
      : misplay.tier === 'blunder' ? '#ff7a7a' : '#f3a6a6';
  return (
    <button
      type="button"
      className="ps-btn ps-eval-report-moment"
      onClick={() => onSelectTurn?.(misplay.turn)}
      title={misplay.sacrifice
        ? 'A deliberate feed: a sack (nearly dead, or simplifying a won position) rather than a misplay'
        : misplay.riskUnpunished
          ? "The engine's floor priced in a reply that never came. Jump to this turn's analysis"
          : "Jump to this turn's analysis"}
    >
      <span style={{ color: '#cde' }}>T{misplay.turn}</span>
      <SettingsBadge turn={misplay.turn} settingsFor={settingsFor} />
      <span style={{ color: tone }}>{playerNames[sideIndex(misplay.side)]}</span>
      <span className="ps-eval-report-moment-move" style={{ color: '#aab' }}>
        {misplay.neverActed ? neverActedText({ played: { ev: misplay.neverActed.ev }, faintedFraction: misplay.neverActed.faintedFraction }, slotNames?.[0]) : misplay.noChoice ? `${misplay.played} · ${noChoiceText(misplay.noChoice, slotNames)}` : misplay.played}
      </span>
      {misplay.sacrifice
        ? <span style={{ color: tone }}>sack</span>
        : misplay.riskUnpunished
          ? <span style={{ color: tone }}>risk (unpunished)</span>
          : (
            <span className="ps-eval-report-moment-move" style={{ color: '#778' }}>
              {misplay.tier === 'blunder' ? 'blunder · better: ' : 'better: '}{misplay.better}
            </span>
          )}
      <span style={{ color: tone }}>
        {misplay.span ? regretText(misplay.regret, misplay.span.from, misplay.span.to, misplay.span.faintedFraction) : winDeltaText(-misplay.regret)}
      </span>
    </button>
  );
}

function MisplayChips({ report, playerNames, onSelectTurn, settingsFor, slotNamesAt }: EvalGameReportProps) {
  if (report.misplays.length === 0) return null;
  const misplays = report.misplays.filter(misplay => !misplay.riskUnpunished || !report.keyMoments.some(moment =>
    moment.turn === misplay.turn && momentMovesShown(moment).some(shown => shown.kind === 'risk' && shown.side === misplay.side)));
  const clean = report.tracked ? (['p1', 'p2'] as const).filter(side => !report.misplays.some(misplay => misplay.side === side)) : [];
  if (misplays.length === 0 && clean.length === 0) return null;
  return (
    <div className="ps-eval-report-moments">
      {misplays.map(misplay => (
        <MisplayChip key={`${misplay.turn}-${misplay.side}`} misplay={misplay} playerNames={playerNames} onSelectTurn={onSelectTurn} settingsFor={settingsFor} slotNames={slotNamesAt?.(misplay.turn, misplay.side)} />
      ))}
      {clean.map(side => (
        <span key={side} style={{ color: '#778', fontSize: 10, alignSelf: 'center' }}>
          {playerNames[sideIndex(side)]}: no clear misplays
        </span>
      ))}
    </div>
  );
}

function ReadChips({ report, playerNames, onSelectTurn, settingsFor }: EvalGameReportProps) {
  const reads = report.reads.filter(read => !report.keyMoments.some(moment =>
    moment.turn === read.turn && momentMovesShown(moment).some(shown => shown.kind === 'read' && shown.side === read.side)));
  if (reads.length === 0) return null;
  return (
    <div className="ps-eval-report-moments">
      {reads.map(read => (
        <button
          key={`${read.turn}-${read.side}`}
          type="button"
          className="ps-btn ps-eval-report-moment"
          onClick={() => onSelectTurn?.(read.turn)}
          title="A risk whose read won value. Jump to this turn's analysis"
        >
          <span style={{ color: '#cde' }}>T{read.turn}</span>
          <SettingsBadge turn={read.turn} settingsFor={settingsFor} />
          <span style={{ color: '#8c8' }}>{playerNames[sideIndex(read.side)]}</span>
          <span style={{ color: '#aab' }}>{read.played}</span>
          <span style={{ color: '#8c8' }}>read paid off {winDeltaText(read.payoff)}</span>
        </button>
      ))}
    </div>
  );
}

function DeniedEndChip({ report, playerNames, onSelectTurn, settingsFor }: EvalGameReportProps) {
  const denied = report.deniedEnd;
  if (!denied) return null;
  const sure = denied.odds >= 1;
  return (
    <div className="ps-eval-report-moments">
      <button
        type="button"
        className="ps-btn ps-eval-report-moment"
        onClick={() => onSelectTurn?.(denied.turn)}
        title={`One click from ending the game: removing ${denied.removes} leaves no answer behind, and ${sure ? 'the knock-out never came' : 'it failed'}. Jump to this turn's analysis`}
      >
        <span style={{ color: '#cde' }}>T{denied.turn}</span>
        <SettingsBadge turn={denied.turn} settingsFor={settingsFor} />
        <span style={{ color: '#b6a46a' }}>{playerNames[sideIndex(denied.side)]}</span>
        {denied.move && <span style={{ color: '#aab' }}>{denied.move}</span>}
        <span style={{ color: '#b6a46a' }}>
          one {rollText(denied.odds)} from ending it, {denied.move ? 'missed' : sure ? 'never came' : 'failed'}
        </span>
      </button>
    </div>
  );
}

function misplayCost(side: SideAnalysis, name: string): string | null {
  const graded = (side.tier === 'mistake' || side.tier === 'blunder') && !side.riskUnpunished;
  return graded && side.regret !== null ? regretView(name, side, side.regret).text : null;
}

function momentDelta(moment: TurnAnalysis, swing: number, playerNames: [string, string]): string {
  const shown = shownAttribution(moment);
  if (shown === 'p1-decision' || shown === 'p2-decision') {
    const key = shown === 'p1-decision' ? 'p1' : 'p2';
    const cost = misplayCost(moment[key], playerNames[key === 'p1' ? 0 : 1]);
    if (cost) return cost;
  }
  if (shown === 'p2-read') return winDeltaText(-swing);
  if (shown === 'both-read') {
    return `${playerNames[0]} ${winDeltaText(moment.p1.riskPayoff ?? swing)} · ${playerNames[1]} ${winDeltaText(moment.p2.riskPayoff ?? -swing)}`;
  }
  if (shownAttribution(moment) !== 'chance' || moment.chanceDelta === null) return winDeltaText(swing);
  return `${winDeltaText(moment.chanceDelta)}${chanceRolled(moment) ? ' from the roll' : ''} (net ${winDeltaText(swing)})`;
}

function KeyMomentChips({ report, playerNames, onSelectTurn, settingsFor }: EvalGameReportProps) {
  if (report.keyMoments.length === 0) return null;
  return (
    <div className="ps-eval-report-moments">
      {report.keyMoments.map(moment => {
        const badge = attributionBadge(moment, playerNames);
        return (
          <button
            key={moment.turn}
            type="button"
            className="ps-btn ps-eval-report-moment"
            onClick={() => onSelectTurn?.(moment.turn)}
            title="Jump to this turn's analysis"
          >
            <span style={{ color: '#cde' }}>T{moment.turn}</span>
            <SettingsBadge turn={moment.turn} settingsFor={settingsFor} />
            <span style={{ color: badge.color }}>{badge.text}</span>
            {momentMovesShown(moment).map(shown => <span key={`${shown.kind}-${shown.side}`} style={{ color: '#aab' }}>{shown.label}</span>)}
            {moment.swing !== null && <span style={{ color: '#aab' }}>{momentDelta(moment, moment.swing, playerNames)}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function EvalGameReport(props: EvalGameReportProps) {
  const { report, playerNames, onSelectTurn, leads } = props;
  return (
    <div className="ps-eval-report">
      <div className="ps-eval-analysis-row">
        <span style={{ fontWeight: 'bold', fontSize: 11, color: '#cde' }}>Game report</span>
      </div>
      <div className="ps-eval-analysis-summary">{report.summary}</div>
      <AccuracyLine report={report} playerNames={playerNames} />
      {leads && <LeadChips leads={leads} playerNames={playerNames} onSelectTurn={onSelectTurn} />}
      <MisplayChips {...props} />
      <ReadChips {...props} />
      <DeniedEndChip {...props} />
      <KeyMomentChips {...props} />
    </div>
  );
}
