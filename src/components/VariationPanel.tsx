import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { BranchHistoryPanel, type BranchHistorySlots } from './BranchHistoryPanel';
import { PlayOutControl, PlayOutStatus, WatchButton, type PlayOutBarProps } from './PlayOutBar';
import { mainLineTarget } from './timeline-target';
import { variationTip, type VariationSpan } from '../lib/timeline';
import { playedTurnCount, turnsText } from '../lib/variation-turns';

type HistoryProps = Omit<Parameters<typeof BranchHistoryPanel>[0], 'children' | 'slots'>;

interface VariationPanelProps extends HistoryProps {
  span: VariationSpan | null;
  viewTurn: number;
  maxTurn: number;
  viewingVariation: boolean;
  playOut: PlayOutBarProps | null;
  slots: BranchHistorySlots;
  onDiscard: () => void;
}

function LineChip({ span, viewTurn, maxTurn, viewingVariation, onNavigate }: VariationPanelProps & { span: VariationSpan }) {
  return (
    <span className="ps-line-chip" role="group" aria-label="Line selector">
      <button
        type="button"
        className={!viewingVariation ? 'on-main' : ''}
        onClick={() => onNavigate?.(mainLineTarget(viewTurn, maxTurn))}
      >Main line</button>
      <button
        type="button"
        className={viewingVariation ? 'on-vari' : ''}
        onClick={() => onNavigate?.({ turn: Math.min(Math.max(viewTurn, span.startTurn + 1), variationTip(span)), line: 'variation' })}
      >Variation</button>
    </span>
  );
}

function Head(props: VariationPanelProps) {
  const { branchStartTurn, history, span, onDiscard } = props;
  const turns = playedTurnCount(history);
  return (
    <div className="ps-variation-row">
      <strong className="ps-variation-title">
        Variation from turn {branchStartTurn}{turns > 0 && ` · ${turnsText(turns)}`}
      </strong>
      {span && <LineChip {...props} span={span} />}
      <button type="button" className="ps-btn ps-btn-red ps-variation-discard" onClick={onDiscard} title="Drops every played variation move.">
        Discard variation
      </button>
    </div>
  );
}

function Controls({ playOut, slots }: VariationPanelProps) {
  return (
    <>
      {playOut && <PlayOutStatus {...playOut} />}
      <div className="ps-variation-row" data-dock-clear>
        {playOut && <WatchButton {...playOut} />}
        {playOut && <PlayOutControl {...playOut} />}
        <span className="ps-variation-actions">{slots.actions}</span>
      </div>
    </>
  );
}

/** Holds the panel's height, until another turn, once a play-out that played nothing takes the panel away. */
export function VariationPlace({ running, position, children }: { running: boolean; position: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef<{ height: number; running: boolean; heldAt?: string } | null>(null);
  const open = !!children;
  useLayoutEffect(() => {
    const place = ref.current!;
    const seen = last.current;
    if (open) last.current = { height: place.offsetHeight, running };
    else if (seen?.running && !running && (seen.heldAt ??= position) !== position) last.current = null;
    const held = !open && !running && last.current?.running ? last.current.height : 0;
    place.style.minHeight = held ? `${held}px` : '';
  });
  return <div ref={ref} style={{ flex: '0 0 auto' }}>{children}</div>;
}

export function VariationPanel(props: VariationPanelProps) {
  const { branchStartTurn, history, snapshots, currentPosition, onNavigate, ended, slots } = props;
  return (
    <BranchHistoryPanel {...{ branchStartTurn, history, snapshots, currentPosition, onNavigate, ended, slots }}>
      <Head {...props} />
      <Controls {...props} />
    </BranchHistoryPanel>
  );
}
