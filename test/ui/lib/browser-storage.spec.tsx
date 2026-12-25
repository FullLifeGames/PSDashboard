import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { realReplayWorkerClient } from '../fixtures/worker';
import { readStored, removeStored, writeStored } from '../../../src/lib/browser-storage';

const worker = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('../fixtures/worker').realReplayWorkerClient> }));
vi.mock('../../../src/hooks/useReplayWorker', () => ({ useReplayWorker: () => worker.current!.client }));

const { default: App } = await import('../../../src/App');

const refused = () => { throw new DOMException('denied', 'SecurityError'); };

const throwingStores = [
  ['every call throws', () => {
    for (const call of ['getItem', 'setItem', 'removeItem'] as const) vi.spyOn(Storage.prototype, call).mockImplementation(refused);
  }],
  ['the store itself throws on access', () => { vi.spyOn(window, 'localStorage', 'get').mockImplementation(refused); }],
] as const;

beforeEach(() => {
  localStorage.clear();
  worker.current = realReplayWorkerClient();
  window.history.replaceState(null, '', '/');
});

afterEach(() => { vi.restoreAllMocks(); });

describe('a browser that refuses storage', () => {
  test.each(throwingStores)('%s: the app opens on its start page', async (_name, refuse) => {
    refuse();
    render(<App />);
    expect(screen.getByText('Load Replay')).toBeInTheDocument();
    await act(async () => {});
  });

  test.each(throwingStores)('%s: a read finds nothing, a write says it did not happen, a removal is silent', (_name, refuse) => {
    refuse();
    expect(readStored('key')).toBeNull();
    expect(writeStored('key', 'value')).toBe(false);
    expect(() => removeStored('key')).not.toThrow();
  });

  test('a working store keeps what was written', () => {
    expect(writeStored('key', 'value')).toBe(true);
    expect(readStored('key')).toBe('value');
    removeStored('key');
    expect(readStored('key')).toBeNull();
  });
});
