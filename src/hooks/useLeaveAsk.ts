import { useCallback, useState } from 'react';

/** `ask(what, run, closes)` runs at once, or holds the action (true) when a variation is unsaved or `closes` is set. */
export function useLeaveAsk(unsaved: (() => boolean) | undefined, active = true) {
  const [held, setHeld] = useState<{ message: string; run: () => void } | null>(null);
  if (!active && held) setHeld(null);
  const ask = useCallback((what: string, run: () => void, closes = false): boolean => {
    const unsavedNow = !!unsaved?.();
    if (!unsavedNow && !closes) {
      run();
      return false;
    }
    setHeld({ message: unsavedNow ? `The open variation is not saved. ${what} closes it.` : `${what} closes the open variation.`, run });
    return true;
  }, [unsaved]);
  const question = held && {
    message: held.message,
    proceed: () => { setHeld(null); held.run(); },
    cancel: () => setHeld(null),
  };
  return { ask, question };
}
