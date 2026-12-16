import { afterEach, expect, test, vi } from 'vitest';
import { perfReport, perfReset, SIM_FAST_DEFAULT, simFastStatus } from '@fulllifegames/eval-engine';
import { simFastOn } from '../../packages/eval-engine/src/forward/sim-fast/state';
import {
  adoptSimFastStamp, readSimFastLevers, recordSimFastReport, SIM_FAST_STORAGE_KEY,
} from '../../src/lib/eval/sim-fast-setting';

function stubStorage(values: Record<string, string>): void {
  vi.stubGlobal('localStorage', { getItem: (key: string) => values[key] ?? null, setItem: () => undefined });
}

afterEach(() => vi.unstubAllGlobals());

test('the override: 0, 1 or a lever list; a missing key means the default', () => {
  stubStorage({});
  expect(readSimFastLevers()).toEqual(SIM_FAST_DEFAULT);
  stubStorage({ [SIM_FAST_STORAGE_KEY]: '0' });
  expect(readSimFastLevers()).toEqual([]);
  stubStorage({ [SIM_FAST_STORAGE_KEY]: '1' });
  expect(readSimFastLevers()).toEqual(['rules', 'clone', 'dispatch']);
  stubStorage({ [SIM_FAST_STORAGE_KEY]: 'clone' });
  expect(readSimFastLevers()).toEqual(['clone']);
  stubStorage({ [SIM_FAST_STORAGE_KEY]: 'dispatch, rules' });
  expect(readSimFastLevers()).toEqual(['rules', 'dispatch']);
});

test.each(['off', 'turbo', 'clone,turbo'])('an unknown value %s turns the layer off and warns once per page load', async value => {
  vi.resetModules();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const fresh = await import('../../src/lib/eval/sim-fast-setting');
  stubStorage({ [fresh.SIM_FAST_STORAGE_KEY]: value });
  expect(fresh.readSimFastLevers()).toEqual([]);
  expect(fresh.simFastLevers()).toEqual([]);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledWith(
    'The speed layer is off: localStorage key "ps-replay-interceptor:sim-fast" holds an unknown value. Use 0, 1 or a list of rules, clone, dispatch, or remove the key for the default.',
  );
  warn.mockRestore();
});

test('a known value or a missing key never warns', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  for (const stored of [{}, { [SIM_FAST_STORAGE_KEY]: '0' }, { [SIM_FAST_STORAGE_KEY]: '1' }, { [SIM_FAST_STORAGE_KEY]: 'rules,clone' }]) {
    stubStorage(stored);
    readSimFastLevers();
  }
  expect(warn).not.toHaveBeenCalled();
  warn.mockRestore();
});

test('a worker report lands in the perf trace', () => {
  stubStorage({ 'ps-replay-interceptor:perf': '1' });
  perfReset();
  recordSimFastReport({ status: 'active', counters: { ruleTables: 2, clones: 5, dispatchCalls: 10, dispatchAnswered: 9, fallbacks: 0 } });
  perfReport('sim-fast spec');
  const perf = (globalThis as { __EVAL_PERF__?: { counters: Record<string, number> } }).__EVAL_PERF__!;
  expect(perf.counters['simFast:status:active']).toBe(1);
  expect(perf.counters['simFast:clones']).toBe(5);
  expect(perf.counters['simFast:fallbacks']).toBeUndefined();
});

test('a message without the stamp leaves the configuration alone', () => {
  // From the kill switch: a handler that falls back to the default (all levers) would turn the worker on.
  adoptSimFastStamp({ simFast: [] });
  adoptSimFastStamp({});
  expect(simFastStatus()).toBe('off');
  // From one lever: a fallback to the default would add rules and dispatch, one to [] would turn clone off.
  adoptSimFastStamp({ simFast: ['clone'] });
  adoptSimFastStamp({});
  expect(simFastStatus()).toBe('active');
  expect({ rules: simFastOn('rules'), clone: simFastOn('clone'), dispatch: simFastOn('dispatch') }).toEqual({ rules: false, clone: true, dispatch: false });
});
