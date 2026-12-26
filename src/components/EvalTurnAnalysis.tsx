import { useTeamPreview } from '../lib/replay-rules';
import { useState, type ReactNode } from 'react';
import {
  type TurnAnalysis, type LeadAnalysis, type EvalResult, type LeadSideAnalysis, type RankedChoice, type ReadRecommendation,
  chanceRolled, formatRead, lostGround, summarizeTurn, swingStandsIn, winDeltaText, winPctText,
} from '@fulllifegames/eval-engine';
import { attributionBadge, isPairLead, leadTier } from './eval-badges';
import { EngineRow } from './eval/analysis-bits';
import { CardToggle } from './eval/CardToggle';
import { LinesSection } from './eval/LinesSection';
import { MatrixDialogButton } from './eval/MatrixDialog';
import { WinPathsEntry } from './eval/WinPathsEntry';
import { activeNamesAt, READS_FOLD_LABEL, type LinesHost } from '../lib/line-view';
import { SideRow } from './eval/SideRow';
import { evTitle, leadGradeSize, usualLines } from './eval/turn-copy';
import { sideIndex } from '@fulllifegames/replay-core';

export { MiniBar } from './eval/analysis-bits';

interface EvalTurnAnalysisProps {
  analysis: TurnAnalysis;
  playerNames: [string, string];
  reads?: { p1?: ReadRecommendation | null; p2?: ReadRecommendation | null } | null;
  onExplore?: (side: 'p1' | 'p2', choice: RankedChoice, reply?: RankedChoice | null, from?: EvalResult | null) => void;
  result?: EvalResult | null;
  linesHost?: LinesHost;
  doubles?: boolean;
  /** The game's open tip: nobody played it, so only the engine's lines show. */
  open?: boolean;
  onPickPair?: (p1: { choice: string; label: string }, p2: { choice: string; label: string }) => void;
  opponentReads?: boolean;
}

function ReadRows({ reads, playerNames, faintedFraction }: Pick<EvalTurnAnalysisProps, 'reads' | 'playerNames'> & { faintedFraction?: number }) {
  return (
    <>
      {(['p1', 'p2'] as const).map(side => {
        const read = reads?.[side];
        if (!read) return null;
        return (
          <div
            key={`read-${side}`}
            className="ps-eval-analysis-row"
            style={{ color: '#7da7d9' }}
            title={'Exploitative line: the best response to the opponent\'s observed play, ' +
              'refutable by their perfect reply, priced by its spread. Advisory only; the grades above stay equilibrium-based.'}
          >
            <span style={{ fontWeight: 'bold' }}>{playerNames[sideIndex(side)]}</span>
            <span>{formatRead(read, faintedFraction)}</span>
          </div>
        );
      })}
    </>
  );
}

function SplitRow({ analysis, name }: { analysis: TurnAnalysis; name: string }) {
  if (analysis.decisionDelta === null || analysis.chanceDelta === null || swingStandsIn(analysis)) return null;
  const unrolled = chanceRolled(analysis) === false;
  return (
    <div
      className="ps-eval-analysis-row"
      style={{ color: '#778' }}
      title={unrolled
        ? `${name}'s estimate change split in two: what the chosen pair was expected to move, and the rest of the move, which no roll explains. No roll on this turn went that way.`
        : `${name}'s estimate change split in two: what the chosen pair was expected to move, and what the actual rolls added on top.`}
    >
      {winDeltaText(analysis.decisionDelta)} expected from the choices · {winDeltaText(analysis.chanceDelta)} {unrolled ? 'not explained by a roll' : 'from how it rolled'}
    </div>
  );
}

function TurnSummary({ text }: { text: string }) {
  return <CardToggle label="Explanation" bodyClassName="ps-eval-analysis-summary">{text}</CardToggle>;
}

function OpenTurnAnalysis({ analysis, playerNames, reads, onExplore, result, onPickPair, opponentReads }: Omit<EvalTurnAnalysisProps, 'open'>) {
  const exploreFor = (side: 'p1' | 'p2') =>
    onExplore && ((choice: RankedChoice) => onExplore(side, choice, side === 'p1' ? analysis.p2.best : analysis.p1.best, result));
  return (
    <div className="ps-eval-analysis">
      <div className="ps-eval-analysis-row">
        <span style={{ fontWeight: 'bold', fontSize: 11, color: '#cde' }}>Turn {analysis.turn}</span>
        <span style={{ color: '#aab' }}>open position: nothing played yet</span>
        <MatrixDialogButton result={result} analysis={analysis} playerNames={playerNames} onPickPair={onPickPair} />
      </div>
      <EngineRow name={playerNames[0]} playerNames={playerNames} side={analysis.p1} onExplore={exploreFor('p1')} opponentReads={opponentReads} rowLines={{ result, side: 'p1' }} />
      <EngineRow name={playerNames[1]} playerNames={playerNames} side={analysis.p2} onExplore={exploreFor('p2')} opponentReads={opponentReads} rowLines={{ result, side: 'p2' }} />
      <ReadRows reads={reads} playerNames={playerNames} faintedFraction={analysis.faintedFraction} />
    </div>
  );
}

type Fold = readonly [open: boolean, set: (next: boolean) => void];

function useTurnFold(turn: number): Fold {
  const [state, setState] = useState({ turn, open: false });
  if (state.turn !== turn) setState({ turn, open: false });
  return [state.turn === turn && state.open, next => setState({ turn, open: next })];
}

interface LinesFoldsProps { analysis: TurnAnalysis; result: EvalResult; playerNames: [string, string]; doubles: boolean; host: LinesHost; lines: Fold; reads: Fold }

function LinesFolds({ analysis, result, playerNames, doubles, host, lines, reads }: LinesFoldsProps) {
  const section = { turn: analysis.turn, result, playerNames, doubles, host, analysis };
  return (
    <>
      <div className="ps-eval-lines">
        <CardToggle label="Lines" lazy open={lines[0]} onToggle={lines[1]}>
          <LinesSection {...section} />
        </CardToggle>
      </div>
      {host.hardMode && usualLines(result, analysis).length > 0 && (
        <div className="ps-eval-lines">
          <CardToggle label={READS_FOLD_LABEL} lazy open={reads[0]} onToggle={reads[1]}>
            <LinesSection {...section} mode="read" />
          </CardToggle>
        </div>
      )}
    </>
  );
}

export function EvalTurnAnalysis({ analysis, playerNames, reads, onExplore, result, linesHost, doubles, open = false, onPickPair, opponentReads }: EvalTurnAnalysisProps) {
  const lines = useTurnFold(analysis.turn);
  const readLines = useTurnFold(analysis.turn);
  if (open) return <OpenTurnAnalysis analysis={analysis} playerNames={playerNames} reads={reads} onExplore={onExplore} result={result} onPickPair={onPickPair} opponentReads={opponentReads} />;
  const badge = attributionBadge(analysis, playerNames);
  const slotNames = activeNamesAt(linesHost?.snapshot);
  const exploreFor = (side: 'p1' | 'p2') =>
    onExplore && ((choice: RankedChoice) =>
      onExplore(side, choice, side === 'p1' ? analysis.p2.best : analysis.p1.best, result));
  return (
    <div className="ps-eval-analysis">
      <div className="ps-eval-analysis-row">
        <span style={{ fontWeight: 'bold', fontSize: 11, color: '#cde' }}>Turn {analysis.turn}</span>
        {analysis.swing !== null && (
          <span style={{ color: '#aab' }} title={`How much the graph estimate moved for ${playerNames[0]} across this turn, in win-probability points.`}>swing {winDeltaText(analysis.swing)}</span>
        )}
        <span style={{ color: badge.color }}>{badge.text}</span>
        <MatrixDialogButton key={analysis.turn} result={result} analysis={analysis} playerNames={playerNames} onPickPair={onPickPair} />
      </div>
      <TurnSummary key={analysis.turn} text={summarizeTurn(analysis, playerNames, slotNames)} />
      <SplitRow analysis={analysis} name={playerNames[0]} />
      {analysis.playedTracking === false ? (
        <>
          <EngineRow name={playerNames[0]} playerNames={playerNames} side={analysis.p1} onExplore={exploreFor('p1')} opponentReads={opponentReads} rowLines={{ result, side: 'p1' }} />
          <EngineRow name={playerNames[1]} playerNames={playerNames} side={analysis.p2} onExplore={exploreFor('p2')} opponentReads={opponentReads} rowLines={{ result, side: 'p2' }} />
        </>
      ) : (
        <>
          <SideRow name={playerNames[0]} playerNames={playerNames} side={analysis.p1} names={slotNames?.p1} foeNames={slotNames?.p2} host={linesHost} onExplore={exploreFor('p1')} lostGround={lostGround(analysis, 'p1')} opponentReads={opponentReads} rowLines={{ result, side: 'p1' }} />
          <SideRow name={playerNames[1]} playerNames={playerNames} side={analysis.p2} names={slotNames?.p2} foeNames={slotNames?.p1} host={linesHost} onExplore={exploreFor('p2')} lostGround={lostGround(analysis, 'p2')} opponentReads={opponentReads} rowLines={{ result, side: 'p2' }} />
        </>
      )}
      <ReadRows reads={reads} playerNames={playerNames} faintedFraction={analysis.faintedFraction} />
      {linesHost && result && <LinesFolds analysis={analysis} result={result} playerNames={playerNames} doubles={!!doubles} host={linesHost} lines={lines} reads={readLines} />}
      {linesHost && <WinPathsEntry turn={analysis.turn} host={linesHost} playerNames={playerNames} doubles={!!doubles} />}
    </div>
  );
}

const stripLead = (label: string) => label.replace(/^Lead /, '');

function LeadGrade({ side }: { side: LeadSideAnalysis }) {
  const tier = leadTier(side);
  const bad = tier === 'mistake' || tier === 'blunder';
  return (
    <>
      {bad && side.best && (
        <span style={{ color: tier === 'blunder' ? '#ff7a7a' : '#f3a6a6' }}>
          {tier} · {leadGradeSize(side)} · better: {stripLead(side.best.label)} ({winPctText(side.best.ev)})
        </span>
      )}
      {tier === 'inaccuracy' && side.best && (
        <span style={{ color: '#b6a46a' }}>
          · inaccuracy ({leadGradeSize(side)}): {stripLead(side.best.label)} was a touch better
        </span>
      )}
    </>
  );
}

function LeadVerdict({ name, side, nobodyLed }: { name: string; side: LeadSideAnalysis; nobodyLed: boolean }) {
  const agrees = !!side.played && !!side.best && side.played.choice === side.best.choice;
  const pair = isPairLead(side);
  return (
    <>
      {agrees && !pair && (
        <span style={{ color: '#8c8' }}>✓ the engine's leads</span>
      )}
      <LeadGrade side={side} />
      {!leadTier(side) && (side.played || nobodyLed) && side.best && (!agrees || pair) && (
        <span style={{ color: '#778' }} title={evTitle(name)}>
          engine: {stripLead(side.best.label)} ({winPctText(side.best.ev)})
        </span>
      )}
    </>
  );
}

function LeadRow({ name, side, nobodyLed }: { name: string; side: LeadSideAnalysis; nobodyLed: boolean }) {
  return (
    <div className="ps-eval-analysis-side">
      <div className="ps-eval-analysis-row">
        <span style={{ color: '#cde', fontWeight: 'bold' }}>{name}</span>
        {!nobodyLed && (
          <span style={{ color: '#aab' }} title={side.played ? evTitle(name) : undefined}>
            led {side.played
              ? `${stripLead(side.played.label)} (${winPctText(side.played.ev)})`
              : 'leads not matched'}
          </span>
        )}
        <LeadVerdict name={name} side={side} nobodyLed={nobodyLed} />
      </div>
    </div>
  );
}

interface LeadCardProps {
  leads: LeadAnalysis;
  playerNames: [string, string];
  /** The leads the log shows per side; an empty list on both sides says that nobody led yet. */
  led?: { p1: string[] | null; p2: string[] | null };
  children?: ReactNode;
}

export function EvalLeadAnalysis({ leads, playerNames, led, children }: LeadCardProps) {
  const teamPreview = useTeamPreview();
  const nobodyLed = led?.p1?.length === 0 && led.p2?.length === 0;
  return (
    <div className="ps-eval-analysis">
      <div className="ps-eval-analysis-row">
        <span style={{ fontWeight: 'bold', fontSize: 11, color: '#cde' }}>{teamPreview ? 'Team preview' : 'Leads'}</span>
        <span style={{ color: '#778' }}>the lead decision before turn 1</span>
      </div>
      <LeadRow name={playerNames[0]} side={leads.p1} nobodyLed={nobodyLed} />
      <LeadRow name={playerNames[1]} side={leads.p2} nobodyLed={nobodyLed} />
      {children}
    </div>
  );
}
