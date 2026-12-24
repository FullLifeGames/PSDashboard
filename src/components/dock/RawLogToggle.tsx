import { useState } from 'react';
import { HIDDEN_FROM_FRAME } from '../../lib/branch-log';

const HIDDEN = [...HIDDEN_FROM_FRAME, '|t:|'];

export function RawLogToggle({ log }: { log: string[] }) {
  const [showLog, setShowLog] = useState(false);
  return (
    <div style={{ marginTop: 8 }}>
      <button
        type="button"
        onClick={() => setShowLog(!showLog)}
        className="ps-log-toggle"
      >
        {showLog ? 'Hide' : 'Show'} Raw Protocol Log
      </button>
      {showLog && (
        <div className="ps-log" style={{ marginTop: 6 }}>
          {log
            .filter(line => line && !HIDDEN.some(prefix => line.startsWith(prefix)))
            .join('\n')}
        </div>
      )}
    </div>
  );
}
