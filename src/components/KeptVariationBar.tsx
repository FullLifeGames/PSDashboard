import { dateText } from '../lib/date-text';
import { spanTurnsText } from '../lib/variation-turns';
import type { KeptVariation } from '../lib/kept-variation-store';

interface KeptVariationBarProps {
  record: KeptVariation;
  disabled: boolean;
  onRestore: () => void;
  onDiscard: () => void;
}

export function KeptVariationBar({ record, disabled, onRestore, onDiscard }: KeptVariationBarProps) {
  return (
    <div
      className="ps-panel"
      role="status"
      aria-label="Kept variation"
      style={{ marginTop: 6, padding: '7px 10px', display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', fontSize: 11 }}
    >
      <span style={{ flex: '1 1 16em' }}>
        Your variation from turn {record.startTurn} ({spanTurnsText({ startTurn: record.startTurn, length: record.turns })}), played on {dateText(record.updatedAt)}, is still here.
      </span>
      <span style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
        <button type="button" className="ps-btn" disabled={disabled} onClick={onRestore}>Restore variation</button>
        <button type="button" className="ps-btn ps-btn-red" onClick={onDiscard}>Discard variation</button>
      </span>
    </div>
  );
}
