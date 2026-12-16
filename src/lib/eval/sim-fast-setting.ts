import {
  configureSimFast, parseSimFastSwitch, perfCount, SIM_FAST_DEFAULT, type SimFastLever, type SimFastReport,
} from '@fulllifegames/eval-engine';

/** The speed layer's override: '0' off, '1' all, or rules, clone, dispatch; missing: default; unknown: off. */
// Workers have no localStorage: the main thread stamps the override on every worker message.
export const SIM_FAST_STORAGE_KEY = 'ps-replay-interceptor:sim-fast';

let warned = false;

function warnUnknownOnce(): void {
  if (warned) return;
  warned = true;
  console.warn(
    `The speed layer is off: localStorage key "${SIM_FAST_STORAGE_KEY}" holds an unknown value. `
    + 'Use 0, 1 or a list of rules, clone, dispatch, or remove the key for the default.',
  );
}

export function readSimFastLevers(): readonly SimFastLever[] {
  let raw: string | null;
  try {
    raw = typeof localStorage !== 'undefined' ? localStorage.getItem(SIM_FAST_STORAGE_KEY) : null;
  } catch {
    return SIM_FAST_DEFAULT;
  }
  try {
    return parseSimFastSwitch(raw) ?? SIM_FAST_DEFAULT;
  } catch {
    warnUnknownOnce();
    return [];
  }
}

/** The levers for this page; configures the main thread's engine on the way. */
export function simFastLevers(): readonly SimFastLever[] {
  const levers = readSimFastLevers();
  configureSimFast(levers);
  return levers;
}

export function adoptSimFastStamp(message: { simFast?: readonly SimFastLever[] }): void {
  if (message.simFast) configureSimFast(message.simFast);
}

export function recordSimFastReport(report: SimFastReport): void {
  perfCount(`simFast:status:${report.status}`);
  for (const [name, value] of Object.entries(report.counters)) {
    if (value > 0) perfCount(`simFast:${name}`, value);
  }
}
