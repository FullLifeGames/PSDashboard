// A browser may refuse the store: every call can throw, and so can the `localStorage` property itself.

/** Null when nothing is stored or the browser refuses the read. */
export function readStored(key: string): string | null {
  try {
    return globalThis.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** False when the store is full or refused; nothing was written then. */
export function writeStored(key: string, value: string): boolean {
  try {
    globalThis.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeStored(key: string): void {
  try {
    globalThis.localStorage.removeItem(key);
  } catch {
    return;
  }
}
