import { type EvalResult, type RankedChoice, chanceGapPoints, formatLine, winPercent } from '@fulllifegames/eval-engine';
import type { EvalStatus, TurnEvalSettings } from '../../hooks/useEvaluation';
import { EvalMatrixView } from '../EvalMatrixView';
import { MiniBar } from '../EvalTurnAnalysis';
import { exploreTitle, readsReply } from './turn-copy';
import { rowLineTail } from '../../lib/row-line';
import { QuickLookLeads } from './QuickLookLeads';
import { floorReplyUnlisted } from '../../lib/unlisted-floor';

const BAR_TITLE = "The bar shows the search's value for this position; the lines below show the checked table of choices, and the two can sit a few points apart.";

// Displayed values are win probabilities ("52%") and point deltas ("−8%").

type PickChoice = (side: 'p1' | 'p2', choice: RankedChoice, reply?: RankedChoice | null, from?: EvalResult | null) => void;

function ChoiceDetail({ choice, index, best, faintedFraction, tail, playerNames }: {
  playerNames: readonly [string, string];
  choice: RankedChoice; index: number; best: RankedChoice | undefined; faintedFraction?: number | null;
  /** The later steps of the row's line (`rowLineTail`): the Lines section's line, not the principal variation. */
  tail?: { p1: string; p2: string }[];
}) {
  const evPct = winPercent(choice.ev, faintedFraction);
  const behind = best ? chanceGapPoints(best.ev, choice.ev, faintedFraction) : 0;
  return (
    <>
      <span className="ps-eval-choice-main">
        <span style={{ color: '#778' }}>{index + 1}.</span>
        <span style={{ color: '#cde', flex: '1 1 8em', minWidth: 0 }}>{choice.label}</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap', color: '#aab' }}>
          <MiniBar value={choice.ev} />
          {evPct}%
          {index > 0 && behind > 0 && <span style={{ color: '#778' }}>(−{behind}%)</span>}
        </span>
      </span>
      {tail && tail.length > 0 && (
        <span className="ps-eval-line">
          then {formatLine(tail, playerNames)}
        </span>
      )}
    </>
  );
}

function choiceTooltip(
  choice: RankedChoice, clickable: boolean, unlisted: boolean, faintedFraction?: number | null, opponentReads = false, reply?: string,
): string {
  return `Win probability ${winPercent(choice.ev, faintedFraction)}% vs balanced play; higher is better for this side` +
    ` · guaranteed at least ${winPercent(choice.worstCase, faintedFraction)}%` +
    (choice.punishedBy ? ` (worst reply: ${choice.punishedBy}${unlisted ? ', which the matrix dialog does not list' : ''})` : '') +
    '. Choices are ranked by their value against balanced play.' +
    (clickable ? ' ' + exploreTitle(opponentReads, reply) : '');
}

function ChoiceList({
  side, choices, reply, result, onPickChoice, faintedFraction, opponentReads, playerNames,
}: {
  playerNames: readonly [string, string];
  side: 'p1' | 'p2';
  choices: RankedChoice[];
  reply: RankedChoice | null;
  result: EvalResult;
  onPickChoice?: PickChoice;
  doubles?: boolean;
  faintedFraction?: number | null;
  opponentReads?: boolean;
}) {
  const best = choices[0];
  return (
    <div className="ps-eval-column">
      {choices.filter(choice => !choice.quickLook).slice(0, 3).map((choice, index) => {
        const read = readsReply(opponentReads, { result, side }, choice)?.reply.label;
        const unlisted = floorReplyUnlisted(result, side, choice);
        const tooltip = choiceTooltip(choice, !!onPickChoice, unlisted, faintedFraction, opponentReads, read);
        const detail = <ChoiceDetail playerNames={playerNames} choice={choice} index={index} best={best} faintedFraction={faintedFraction} tail={rowLineTail(result, side, choice)} />;
        return onPickChoice ? (
          <button
            key={choice.choice}
            type="button"
            className="ps-btn ps-eval-choice"
            title={tooltip}
            onClick={() => onPickChoice(side, choice, reply, result)}
          >
            {detail}
          </button>
        ) : (
          <div key={choice.choice} className="ps-eval-choice" title={tooltip}>
            {detail}
          </div>
        );
      })}
      <QuickLookLeads choices={choices} />
    </div>
  );
}

function SettingsLine({ result, resultSettings }: {
  result: EvalResult;
  resultSettings?: TurnEvalSettings | null;
}) {
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 10, color: '#778', marginTop: 2 }}>
      <span title="What produced the numbers shown for this turn.">
        {resultSettings
          ? (resultSettings.mode === 'mcts'
            ? 'MCTS'
            : `depth ${resultSettings.depth} · ${resultSettings.samples} sample${resultSettings.samples > 1 ? 's' : ''}`)
          : result.leadsPlayed ? 'turn 1 played' : `depth ${result.depthCompleted}`}
      </span>
      {result.interval > 0.25 && (
        <span style={{ color: '#b6a46a' }} title="No safe line exists: the outcome hinges on out-predicting the opponent.">
          toss-up: prediction battle
        </span>
      )}
    </div>
  );
}

export function EvalResultBlock({ result, status, playerNames, positionLabel, resultSettings, onPickChoice, onPickPair, doubles, faintedFraction, opponentReads }: {
  result: EvalResult;
  status: EvalStatus;
  playerNames: [string, string];
  positionLabel?: string | null;
  resultSettings?: TurnEvalSettings | null;
  onPickChoice?: PickChoice;
  onPickPair?: (p1: { choice: string; label: string }, p2: { choice: string; label: string }) => void;
  doubles?: boolean;
  /** The fainted share of the shown turn; absent: the opening map. */
  faintedFraction?: number | null;
  opponentReads?: boolean;
}) {
  const p1Pct = winPercent(result.score, faintedFraction);
  return (
    <div className={status === 'stale' ? 'ps-eval-stale' : undefined}>
      {positionLabel && (
        <div style={{ fontSize: 10, color: '#8fa3bd', marginBottom: 2 }}>{positionLabel}</div>
      )}
      <div className="ps-eval-labels" title={BAR_TITLE}>
        <span className="ps-eval-bar-p1">{playerNames[0]} {p1Pct}%</span>
        <span className="ps-eval-bar-p2">{playerNames[1]} {100 - p1Pct}%</span>
      </div>
      <div className="ps-eval-bar" role="img" title={BAR_TITLE} aria-label={`Advantage estimate: ${playerNames[0]} ${p1Pct}%, ${playerNames[1]} ${100 - p1Pct}%`}>
        <div className="ps-eval-bar-fill" style={{ width: `${p1Pct}%` }} />
        <div className="ps-eval-bar-tick" />
      </div>
      <SettingsLine result={result} resultSettings={resultSettings} />
      <div className="ps-eval-columns">
        {/* Stale results describe the previous position: a click would map old choices onto the new state. */}
        <ChoiceList playerNames={playerNames} side="p1" choices={result.perSide.p1} reply={result.perSide.p2[0] ?? null} result={result} onPickChoice={status === 'stale' ? undefined : onPickChoice} doubles={doubles} faintedFraction={faintedFraction} opponentReads={opponentReads} />
        <ChoiceList playerNames={playerNames} side="p2" choices={result.perSide.p2} reply={result.perSide.p1[0] ?? null} result={result} onPickChoice={status === 'stale' ? undefined : onPickChoice} doubles={doubles} faintedFraction={faintedFraction} opponentReads={opponentReads} />
      </div>
      {result.matrix && (
        <EvalMatrixView
          matrix={result.matrix}
          playerNames={playerNames}
          onPickPair={status === 'stale' ? undefined : onPickPair}
          faintedFraction={faintedFraction}
        />
      )}
    </div>
  );
}
