import { vi } from 'vitest';

const REACT_READS_ON_EVERY_STATE_SET = 'event';

export async function settleAfterUnmount(settle: () => void): Promise<{ stateSets: number; unhandled: unknown[] }> {
  let stateSets = 0;
  const unhandled: unknown[] = [];
  const collect = (reason: unknown) => { unhandled.push(reason); };
  const real = window;
  const later = real.setTimeout.bind(real);
  process.on('unhandledRejection', collect);
  vi.stubGlobal('window', new Proxy(real, {
    get: (target, key) => {
      if (key === REACT_READS_ON_EVERY_STATE_SET) {
        stateSets += 1;
        return undefined;
      }
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }));
  try {
    settle();
    await new Promise(resolve => later(resolve, 100));
  } finally {
    vi.unstubAllGlobals();
    process.off('unhandledRejection', collect);
  }
  return { stateSets, unhandled };
}

export const QUIET = { stateSets: 0, unhandled: [] };

export function deferred<T>(): { promise: Promise<T>; settle: (outcome: 'resolves' | 'rejects', value: T) => void } {
  let resolve!: (value: T) => void;
  let reject!: (failure: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, settle: (outcome, value) => (outcome === 'resolves' ? resolve(value) : reject(new Error('late'))) };
}
