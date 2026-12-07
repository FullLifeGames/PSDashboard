import { useMemo } from 'react';
import type { EvalResult, TurnAnalysis } from '@fulllifegames/eval-engine';
import { differsSentences, lineAnchor, type LinesHost } from '../../lib/line-view';
import { CardToggle } from './CardToggle';
import { LineConfirm } from './LineConfirm';
import { WinPathsPanel } from './WinPathsPanel';
import { endgameRow, gameReview, reviewBlocks, reviewCountText, reviewMarks, type EndgameRowView, type ReviewGrade, type ReviewLineView, type ReviewRowView, type ReviewSideView } from './game-review';

interface GameReviewPanelProps {
  analyses: readonly (TurnAnalysis | null)[];
  results: readonly (EvalResult | null | undefined)[];
  playerNames: [string, string];
  doubles: boolean;
  host: LinesHost;
  onSelectTurn?: (turn: number) => void;
  currentTurn?: number | null;
  open?: boolean;
  onToggle?: (next: boolean) => void;
}

const GRADE_COLORS: Record<ReviewGrade, string> = { inaccuracy: '#b6a46a', mistake: '#f3a6a6', blunder: '#ff7a7a' };

function ReviewLine({ line, turn, onPlay, confirm }: { line: ReviewLineView; turn: number; onPlay: LinesHost['onPlay']; confirm?: LinesHost['confirm'] }) {
  return (
    <>
      <div className="ps-eval-review-line">
        <span className="role">{line.role} line:</span>
        <span className="text" title={line.block.tag?.title}>{line.text}</span>
        <span className="text" style={{ color: '#778' }}>{line.end}</span>
        {onPlay && (
          <button type="button" className="ps-btn ps-eval-inline-btn" title={line.block.tooltip} onClick={() => onPlay(line.block.line, turn, 'review')}>
            ▶ Play
          </button>
        )}
      </div>
      {line.block.endNote && <div className="ps-eval-review-line"><span className="text" style={{ color: '#778' }}>{line.block.endNote}</span></div>}
      {line.block.worstNote && <div className="ps-eval-review-line"><span className="text" style={{ color: '#778' }}>{line.block.worstNote}</span></div>}
      {confirm && confirm.anchor === lineAnchor(line.block.line, turn, 'review') && <LineConfirm confirm={confirm} />}
    </>
  );
}

function ReviewRow({ row, onPlay, confirm, onSelectTurn, current }: { row: ReviewRowView; onPlay: LinesHost['onPlay']; confirm?: LinesHost['confirm']; onSelectTurn?: (turn: number) => void; current: boolean }) {
  return (
    <div className="ps-eval-review-row" aria-current={current || undefined}>
      <div className="ps-eval-review-head">
        <button type="button" className="ps-btn ps-eval-inline-btn" title={current ? "This turn's analysis is open above" : "Open this turn's analysis"} onClick={() => onSelectTurn?.(row.turn)}>
          T{row.turn}
        </button>
        <span style={{ color: GRADE_COLORS[row.grade] }} title={row.lossTitle}>{row.grade} · {row.loss}</span>
        <span style={{ color: '#aab' }}>{row.playedText}</span>
        <span style={{ color: '#778' }}>{row.engineWord} {row.engine}</span>
      </div>
      {row.lines.length === 0
        ? <div className="ps-eval-review-line"><span className="text" style={{ color: '#667' }}>no line</span></div>
        : row.lines.map(line => <ReviewLine key={line.key} line={line} turn={row.turn} onPlay={onPlay} confirm={confirm} />)}
    </div>
  );
}

function ReviewSide({ view, onPlay, confirm, onSelectTurn, currentTurn }: { view: ReviewSideView; onPlay: LinesHost['onPlay']; confirm?: LinesHost['confirm']; onSelectTurn?: (turn: number) => void; currentTurn?: number | null }) {
  return (
    <div className="ps-eval-review-side" role="group" aria-label={view.player}>
      <div className="name">{view.player}</div>
      {view.rows.length === 0
        ? <span className="ps-eval-line" style={{ marginTop: 0 }}>{view.player}: no inaccuracy, mistake or blunder.</span>
        : view.rows.map(row => <ReviewRow key={row.key} row={row} onPlay={onPlay} confirm={confirm} onSelectTurn={onSelectTurn} current={row.turn === currentTurn} />)}
    </div>
  );
}

function EndgameEntry({ row, host, playerNames, doubles }: { row: EndgameRowView; host: LinesHost; playerNames: [string, string]; doubles: boolean }) {
  const { winPaths } = host;
  if (!winPaths) return null;
  const open = winPaths.run?.from === 'review';
  return (
    <div className="ps-eval-review-side" role="group" aria-label="Endgame">
      <div className="ps-eval-review-row">
        <div className="ps-eval-review-head">
          <button
            type="button" className="ps-btn ps-eval-inline-btn" aria-expanded={open} disabled={!!winPaths.unavailable && !open}
            title={winPaths.unavailable ?? 'Search the endgame for a way the player could have won'}
            onClick={() => (open ? winPaths.hide() : winPaths.show(row.turn, 'review'))}
          >
            {row.text}
          </button>
        </div>
        <WinPathsPanel host={host} playerNames={playerNames} doubles={doubles} />
      </div>
    </div>
  );
}

function EarlyLinesProgress({ progress }: { progress: NonNullable<LinesHost['earlyLines']> }) {
  return (
    <span className="ps-eval-line" role="status" style={{ marginTop: 0 }}>
      {`Finding lines for graded turns: ${progress.done} of ${progress.total}`}
      {' '}
      <button type="button" className="ps-btn ps-eval-inline-btn" title="Stop searching for lines; the next analysis finishes the turns that are left" onClick={progress.stop}>Stop</button>
    </span>
  );
}

const REVIEW_TITLE = "The turns where a player lost ground, with the engine's line and the played line. Stays open or closed while this game is loaded.";

export function GameReviewPanel({ analyses, results, playerNames, doubles, host, onSelectTurn, currentTurn, open, onToggle }: GameReviewPanelProps) {
  const sides = useMemo(
    () => gameReview({ analyses, results, playerNames, doubles, host }),
    [analyses, results, playerNames, doubles, host],
  );
  const count = useMemo(() => reviewMarks(analyses).length, [analyses]);
  const endgame = useMemo(() => endgameRow(host.winPaths?.endgame, playerNames), [host.winPaths?.endgame, playerNames]);
  const label = (
    <>
      <span className="ps-eval-lines-title">Game review · what the engine would have played</span>
      <span className="ps-eval-review-count"> · {reviewCountText(count)}</span>
    </>
  );
  return (
    <div className="ps-eval-review">
      <CardToggle label={label} lazy open={open} onToggle={onToggle} title={REVIEW_TITLE} bodyClassName="ps-eval-review-body">
        {sides.map(view => <ReviewSide key={view.side} view={view} onPlay={host.onPlay} confirm={host.confirm} onSelectTurn={onSelectTurn} currentTurn={currentTurn} />)}
        {differsSentences(reviewBlocks(sides)).map(sentence => <span key={sentence} className="ps-eval-line">{sentence}</span>)}
        {endgame && <EndgameEntry row={endgame} host={host} playerNames={playerNames} doubles={doubles} />}
      </CardToggle>
      {host.earlyLines && <EarlyLinesProgress progress={host.earlyLines} />}
    </div>
  );
}
