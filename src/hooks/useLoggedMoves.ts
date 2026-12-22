import { useEffect, useState } from 'react';
import type { MissingMovesReader } from '../lib/logged-moves';

/** The reader of the loaded replay's used moves; null until its chunk has arrived. */
export function useLoggedMoves(log: string | undefined): MissingMovesReader | null {
  const [loaded, setLoaded] = useState<{ log: string; read: MissingMovesReader } | null>(null);
  useEffect(() => {
    if (!log) return;
    let active = true;
    void import('../lib/logged-moves').then(module => {
      if (active) setLoaded({ log, read: module.missingMovesReader(log) });
    });
    return () => {
      active = false;
    };
  }, [log]);
  return loaded && loaded.log === log ? loaded.read : null;
}
