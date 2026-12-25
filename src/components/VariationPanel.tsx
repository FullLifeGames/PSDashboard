import { BranchHistoryPanel, type BranchHistorySlots } from './BranchHistoryPanel';
import { PlayOutControl, WatchButton, type PlayOutBarProps } from './PlayOutBar';
import { mainLineTarget } from './timeline-target';
import { variationTip, type VariationSpan } from '../lib/timeline';
import { turnEntryCount } from '../lib/variation-turns';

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
  const turns = turnEntryCount(history);
  return (
    <div className="ps-variation-row">
      <strong className="ps-variation-title">
        Variation from turn {branchStartTurn}{turns > 0 && ` · ${turns} ${turns === 1 ? 'turn' : 'turns'}`}
      </strong>
      {span && <LineChip {...props} span={span} />}
      <button type="button" className="ps-btn ps-btn-red ps-variation-discard" onClick={onDiscard} title="Drops every played variation move.">
        Discard variation
      </button>
    </div>
  );
}

function Controls({ playOut, slots }: VariationPanelProps) {
  const notice = playOut && !playOut.playOut?.active ? playOut.playOutNotice : null;
  return (
    <>
      <div className="ps-variation-row">
        {playOut && <WatchButton {...playOut} />}
        {playOut && <PlayOutControl {...playOut} />}
        <span className="ps-variation-actions">{slots.actions}</span>
      </div>
      {notice && <div role="status" className="ps-variation-notice">{notice.text}</div>}
    </>
  );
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
