import type { CSSProperties } from 'react';
import { chipAside } from '../../lib/dock-chip';
import { useReplayRules } from '../../lib/replay-rules';
import { SpriteImg } from '../SpriteImg';
import { typeTileVars } from '../../lib/type-colors';
import { chipKey } from '../../hooks/useTrayState';
import type { DockSlotModel } from './dock-model';
import { TypeTag } from './TypeTag';

export function SlotChip({ slot, open, onToggle }: { slot: DockSlotModel; open: boolean; onToggle: () => void }) {
  const { pending, origin } = slot;
  const rules = useReplayRules();
  const text = pending ? slot.pickText : slot.placeholder;
  const aside = chipAside(pending, slot.moves, slot.switches, slot.gimmick.modifier === 'terastallize');
  return (
    <button
      type="button"
      className="ps-dock-chip"
      data-chip={chipKey(slot.side, slot.slot)}
      data-origin={origin ?? undefined}
      data-empty={pending ? undefined : 'true'}
      data-aside={aside ? 'true' : undefined}
      data-forced={slot.forceSwitch ? 'true' : undefined}
      style={aside?.kind === 'type' ? typeTileVars(aside.type) as CSSProperties : undefined}
      aria-expanded={open}
      disabled={slot.nobodyLeft}
      inert={slot.waits}
      onClick={onToggle}
    >
      <span className="ps-dock-label">{slot.label}</span>
      {/* The spaces keep the chip's accessible name readable: grid items lay out without them. */}
      {' '}
      <span className="ps-dock-mon">{slot.head} · {slot.hpPercent}%</span>
      {' '}
      <span className="ps-dock-pick" data-wait={!pending ? slot.wait ?? undefined : undefined}>
        <span className="ps-dock-text" title={text || undefined}>{text}</span>
        {origin && ' '}
        {origin && <span className="ps-dock-origin">{origin}</span>}
      </span>
      {aside && (
        <span className="ps-dock-aside" aria-hidden="true">
          {aside.kind === 'type' ? <TypeTag type={aside.type} /> : <SpriteImg className="ps-dock-sprite" species={aside.species} rules={rules} alt="" />}
        </span>
      )}
    </button>
  );
}
