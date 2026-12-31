import { beforeEach, describe, expect, test, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useSupport } from '../../../src/hooks/useSupport';
import { QUIET, deferred, settleAfterUnmount } from '../fixtures/after-unmount';

const built = vi.hoisted(() => ({ teams: null as Promise<unknown> | null, fails: false }));
vi.mock('../../../src/lib/eval-acquire', () => ({ buildReplayTeams: () => built.teams }));
vi.mock('../../../src/lib/support-state', () => ({
  buildSupportState: (inputs: { builtSets: unknown }) => {
    if (built.fails && inputs.builtSets) throw new Error('late');
    return { builtSets: inputs.builtSets };
  },
  supportFileName: () => 'state.json',
  issueUrl: () => 'https://example.invalid/issue',
  supportStateProblem: () => null,
}));

type App = Parameters<typeof useSupport>[0];
const app = {
  ctx: { replay: { replayData: { id: 'replay' } }, branch: {}, evaluation: {}, knowledge: {}, shared: {}, newGame: {}, teamSources: {} },
  board: { timeline: { viewTurnRef: { current: 1 } }, deviation: {} },
  transients: {},
} as unknown as App;

const clicked = vi.fn();
beforeEach(() => {
  clicked.mockClear();
  URL.createObjectURL = () => 'blob:state';
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(clicked);
});

describe('a state file asked for before the page goes', () => {
  test.each(['resolves', 'rejects'] as const)('a capture that %s late sets no state; a finished one still downloads', async outcome => {
    const teams = deferred<unknown>();
    built.teams = teams.promise;
    built.fails = outcome === 'rejects';
    const { result, unmount } = renderHook(() => useSupport(app), { reactStrictMode: true });
    act(() => result.current.reportIssue());
    const download = result.current.downloadState();
    unmount();
    expect(await settleAfterUnmount(() => {
      teams.settle('resolves', { p1: [], p2: [] });
      void download;
    })).toEqual(QUIET);
    expect(clicked).toHaveBeenCalledTimes(outcome === 'resolves' ? 1 : 0);
  });
});
