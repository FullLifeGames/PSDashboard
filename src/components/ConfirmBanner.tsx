import { useEffect, useRef } from 'react';
import { firstClick } from '../lib/first-click';

interface ConfirmBannerProps {
  message: string;
  onProceed: () => void;
  onCancel: () => void;
  proceedLabel?: string;
  cancelLabel?: string;
}

const KEEP_WORDS = { whiteSpace: 'nowrap', flexShrink: 0 } as const;

/** Inline confirm before an action that discards work; the second click of a double click answers nothing. */
export function ConfirmBanner({ message, onProceed, onCancel, proceedLabel = 'Replace', cancelLabel = 'Cancel' }: ConfirmBannerProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const banner = ref.current!;
    const show = () => banner.scrollIntoView?.({ block: 'nearest' });
    show();
    if (typeof ResizeObserver === 'undefined') return;
    // On a phone the battle frame grows once it has loaded, and that would push the question out of view.
    const observer = new ResizeObserver(show);
    observer.observe(banner.parentElement!);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      className="ps-panel"
      role="alertdialog"
      style={{
        marginTop: 6, padding: '7px 10px', display: 'flex', flexWrap: 'wrap', gap: 6, rowGap: 6, alignItems: 'center',
        fontSize: 11, borderColor: 'rgba(204,68,85,0.5)',
      }}
    >
      <span style={{ flex: '1 1 12em' }}>{message}</span>
      <span style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
        <button type="button" className="ps-btn ps-btn-red" style={KEEP_WORDS} onClick={firstClick(onProceed)}>
          {proceedLabel}
        </button>
        <button
          type="button"
          className="ps-btn"
          style={KEEP_WORDS}
          onClick={firstClick(onCancel)}
        >
          {cancelLabel}
        </button>
      </span>
    </div>
  );
}
