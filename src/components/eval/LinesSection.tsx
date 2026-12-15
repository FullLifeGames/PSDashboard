import { Fragment } from 'react';
import type { EvalLine, EvalResult, TurnAnalysis } from '@fulllifegames/eval-engine';
import { CardToggle } from './CardToggle';
import { LineConfirm } from './LineConfirm';
import { cardLines, neverActedOf, noChoiceOf, rowValueTexts } from './turn-copy';
import { linesForMode, worstLookup } from '../../lib/worst-reply';
import { activeNamesAt, lineAnchor, lineBlocks, lineHelp, ranksOf, READS_FOLD_SENTENCE, type LineBlockView, type LineTag, type LinesHost, type LineSideView } from '../../lib/line-view';

interface LinesSectionProps {
  turn: number;
  result: EvalResult | null | undefined;
  playerNames: [string, string];
  doubles: boolean;
  host: LinesHost;
  analysis?: Pick<TurnAnalysis, 'p1' | 'p2'> | null;
  mode?: 'usual' | 'read';
}

interface Marks { own: boolean; tag: LineTag | null }

function SideText({ view, marks }: { view: LineSideView; marks?: Marks }) {
  const [first, ...rest] = view.text.split(' + ');
  const own = marks?.own ? 'own' : undefined;
  return (
    <span className="ps-eval-line-side">
      <span className="ps-eval-line-lead"><span className="side">{view.player}</span> <span className={own}>{first}</span></span>
      {rest.map((part, index) => <span key={`${index}-${part}`} className={own ? `ps-eval-line-part ${own}` : 'ps-eval-line-part'}> + {part}</span>)}
      {marks?.tag && <span className={marks.tag.hurts ? 'ps-eval-line-tag read' : 'ps-eval-line-tag'} title={marks.tag.title}>{marks.tag.text}</span>}
      {view.chips.map((chip, index) => <span key={`${index}-${chip}`} className="ps-lines-chip">{chip}</span>)}
    </span>
  );
}

export function LineRows({ block, short = false }: { block: LineBlockView; short?: boolean }) {
  const marksOf = (row: LineBlockView['rows'][number], view: LineSideView): Marks | undefined => {
    if (!short || !row.first) return undefined;
    const own = view.side === block.line.side;
    return { own, tag: own ? null : block.tag };
  };
  return (
    <>
      {block.rows.map(row => (
        <div key={row.key} className="ps-eval-line-turn">
          <span className="t">{row.turn}</span>
          <span>
            {row.sides.map((view, index) => (
              <Fragment key={view.side}>{index > 0 && ' · '}<SideText view={view} marks={marksOf(row, view)} /></Fragment>
            ))}
          </span>
        </div>
      ))}
      {short && block.seed && <div className="ps-eval-line-turn stop"><span className="t" /><span title={block.note ?? undefined}>{block.seed}</span></div>}
      {short && block.stop && <div className="ps-eval-line-turn stop"><span className="t" /><span title={block.stopTitle}>{block.stop}</span></div>}
    </>
  );
}

function LineBlock({ block, turn, onPlay, confirm }: { block: LineBlockView; turn: number; onPlay?: LinesHost['onPlay']; confirm?: LinesHost['confirm'] }) {
  return (
    <div className="ps-eval-line-block">
      <div className="ps-eval-line-head">
        {onPlay && (
          <button type="button" className="ps-btn ps-eval-inline-btn" title={block.tooltip} onClick={() => onPlay(block.line, turn, 'lines')}>
            ▶ Play
          </button>
        )}
        <span className="role">{block.roleShort}</span>
        <span className="nums" title={block.numbersTitle}>{block.numbers}</span>
      </div>
      {confirm && confirm.anchor === lineAnchor(block.line, turn) && <LineConfirm confirm={confirm} />}
      <LineRows block={block} short />
    </div>
  );
}

function ReadRow({ block }: { block: LineBlockView }) {
  return (
    <div className="ps-eval-line-block">
      <div className="ps-eval-line-head"><span className="role">{block.roleShort}</span></div>
      <span className="ps-eval-line-same" title={block.readTitle ?? undefined}>{block.readRow}</span>
    </div>
  );
}

// A matrix turn ran no tree, so it cannot have kept lines.
function noLineSentence(result: EvalResult, coming: ReturnType<NonNullable<LinesHost['lineComing']>> = null): string {
  if (result.engine) return `No line: ${result.engine.name} sends none.`;
  if (coming === 'stage') return `No line yet: the app searches this turn after the game report (the review shows the progress).`;
  if (coming === 'sweep') return 'No line yet: the game analysis is still running. If the report grades this turn, its lines follow the report.';
  if (result.matrix && !result.matrix.cells) return 'No line on this turn: the matrix pass keeps none. Analyze the position with MCTS to get lines.';
  return 'No line on this turn: the search kept none for these choices.';
}

function Groups({ blocks, playerNames, children }: { blocks: LineBlockView[]; playerNames: [string, string]; children: (block: LineBlockView) => React.ReactNode }) {
  return (
    <>
      {(['p1', 'p2'] as const).map((side, index) => {
        const own = blocks.filter(block => block.line.side === side);
        if (own.length === 0) return null;
        return <Fragment key={side}><div className="ps-eval-line-group">{playerNames[index]}</div>{own.map(children)}</Fragment>;
      })}
    </>
  );
}

export function LinesSection({ turn, result, playerNames, doubles, host, analysis, mode = 'usual' }: LinesSectionProps) {
  if (!result) return null;
  const read = mode === 'read';
  const lines: EvalLine[] = linesForMode(cardLines(result.lines ?? [], analysis), read);
  if (lines.length === 0) {
    if (read) return null;
    return (
      <div className="ps-eval-lines-body">
        <span className="ps-eval-line" style={{ marginTop: 0 }}>
          {noLineSentence(result, host.lineComing?.(turn))}
        </span>
      </div>
    );
  }
  const worst = read ? { worst: worstLookup(result, { p1: analysis?.p1.faintedFraction, p2: analysis?.p2.faintedFraction }) } : {};
  const actives = activeNamesAt(host.snapshot);
  const blocks = lineBlocks(lines, { turn, playerNames, doubles, rules: host.rules, actives, rowValues: rowValueTexts(analysis), neverActed: neverActedOf(analysis), noChoice: noChoiceOf(analysis, actives), ranks: ranksOf(result), ...worst });
  return (
    <div className="ps-eval-lines-body">
      {read && <span className="ps-eval-line" style={{ marginTop: 0 }}>{READS_FOLD_SENTENCE}</span>}
      <Groups blocks={blocks} playerNames={playerNames}>
        {block => (block.readRow ? <ReadRow key={block.key} block={block} /> : <LineBlock key={block.key} block={block} turn={turn} onPlay={host.onPlay} confirm={host.confirm} />)}
      </Groups>
      {!read && (
        <CardToggle label="How to read a line" lazy>
          <div className="ps-eval-help">{lineHelp(blocks).map(sentence => <span key={sentence}>{sentence}</span>)}</div>
        </CardToggle>
      )}
    </div>
  );
}
