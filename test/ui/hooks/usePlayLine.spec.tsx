import { describe, expect, test, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useLinesHost, usePlayLine } from '../../../src/hooks/usePlayLine';
import type { AppController } from '../../../src/hooks/useAppController';
import { lineHistory } from '../../../src/lib/line-history';
import { lineAnchor } from '../../../src/lib/line-view';
import { doublesLine, singlesLine } from '../fixtures/lines';

function appWith(variationSpan: { startTurn: number; length: number } | null, offer: { startTurn: number; turns: number } | null = null) {
  const kept = { offer, release: vi.fn(), forget: vi.fn() };
  const markPlayed = vi.fn();
  const restoreVariation = vi.fn().mockResolvedValue(undefined);
  const followNextTip = vi.fn();
  const setVariationScores = vi.fn();
  const setPendingConfirm = vi.fn();
  const setPlayOutNotice = vi.fn();
  const setPrefs = vi.fn();
  const app = {
    board: { kept, deviation: { restoreVariation }, timeline: { variationSpan, followNextTip, setVariationScores } },
    transients: { setPendingConfirm, setPlayOutNotice },
    ctx: { branch: { markPlayed }, evaluation: { prefs: { depth: 1, samples: 1, tera: 'auto' }, setPrefs } },
  } as unknown as AppController;
  return { app, restoreVariation, followNextTip, setVariationScores, setPendingConfirm, setPlayOutNotice, setPrefs, kept, markPlayed };
}

describe('usePlayLine', () => {
  test('with no variation the click restores the line at once, from the graded turn, and follows the tip', () => {
    const stub = appWith(null);
    const { result } = renderHook(() => usePlayLine(stub.app));
    result.current.onPlay(singlesLine, 20);
    expect(stub.setPendingConfirm).not.toHaveBeenCalled();
    expect(stub.restoreVariation).toHaveBeenCalledTimes(1);
    expect(stub.restoreVariation).toHaveBeenCalledWith({
      startTurn: 20, history: lineHistory(singlesLine, 20), prefill: { p1Choices: [], p2Choices: [] }, pinnedTeams: null,
    });
    expect(stub.followNextTip).toHaveBeenCalled();
    expect(stub.setVariationScores).toHaveBeenCalledWith([]);
    expect(stub.setPlayOutNotice).toHaveBeenCalledWith(null);
    expect(stub.setPrefs).not.toHaveBeenCalled();
  });

  test('while a kept variation is offered, the click asks first; the yes releases it and the played line is kept', async () => {
    const stub = appWith(null, { startTurn: 11, turns: 13 });
    const { result } = renderHook(() => usePlayLine(stub.app));
    act(() => result.current.onPlay(singlesLine, 20));
    expect(stub.restoreVariation).not.toHaveBeenCalled();
    expect(result.current.confirm!.message).toBe('Play this line from turn 20: replace the existing variation from turn 11 (13 turns)?');
    await act(async () => result.current.confirm!.proceed());
    expect(stub.kept.release).toHaveBeenCalledTimes(1);
    expect(stub.restoreVariation).toHaveBeenCalledTimes(1);
    expect(stub.markPlayed).toHaveBeenCalledTimes(1);
  });

  test('a doubles line restores with its replacement entry', () => {
    const stub = appWith(null);
    const { result } = renderHook(() => usePlayLine(stub.app));
    result.current.onPlay(doublesLine, 4);
    const [{ history }] = stub.restoreVariation.mock.calls[0];
    expect(history.map((entry: { kind: string }) => entry.kind)).toEqual(['turn', 'forced', 'turn']);
  });

  test('an existing variation is replaced only after the confirm, which the click\'s own line holds and the dock does not', () => {
    const stub = appWith({ startTurn: 12, length: 3 });
    const { result } = renderHook(() => usePlayLine(stub.app));
    expect(result.current.confirm).toBeNull();
    act(() => result.current.onPlay(singlesLine, 20));
    expect(stub.restoreVariation).not.toHaveBeenCalled();
    expect(stub.setPendingConfirm).not.toHaveBeenCalled();
    const confirm = result.current.confirm!;
    expect(confirm.anchor).toBe(lineAnchor(singlesLine, 20));
    expect(confirm.message).toBe('Play this line from turn 20: replace the existing variation from turn 12 (3 turns)?');
    act(() => confirm.proceed());
    expect(stub.restoreVariation).toHaveBeenCalledTimes(1);
    expect(result.current.confirm).toBeNull();
  });

  test.each([['singles', singlesLine, 20], ['doubles', doublesLine, 4]] as const)('%s: the question names the place of the click, the card\'s Lines by default', (_kind, line, turn) => {
    const stub = appWith({ startTurn: 12, length: 3 });
    const { result } = renderHook(() => usePlayLine(stub.app));
    act(() => result.current.onPlay(line, turn, 'review'));
    expect(result.current.confirm!.anchor).toBe(lineAnchor(line, turn, 'review'));
    expect(result.current.confirm!.anchor).not.toBe(lineAnchor(line, turn));
    act(() => result.current.onPlay(line, turn));
    expect(result.current.confirm!.anchor).toBe(lineAnchor(line, turn, 'lines'));
  });

  test('Cancel closes the question and leaves the variation; a second click moves the question to its line', () => {
    const stub = appWith({ startTurn: 12, length: 3 });
    const { result } = renderHook(() => usePlayLine(stub.app));
    act(() => result.current.onPlay(singlesLine, 20));
    act(() => result.current.onPlay(doublesLine, 4));
    expect(result.current.confirm?.anchor).toBe(lineAnchor(doublesLine, 4));
    act(() => result.current.confirm!.cancel());
    expect(result.current.confirm).toBeNull();
    expect(stub.restoreVariation).not.toHaveBeenCalled();
  });

  test('a question about a variation that has since changed is stale and shows no more', () => {
    const stub = appWith({ startTurn: 12, length: 3 });
    const { result, rerender } = renderHook(({ app }) => usePlayLine(app), { initialProps: { app: stub.app } });
    act(() => result.current.onPlay(singlesLine, 20));
    expect(result.current.confirm).not.toBeNull();
    const longer = appWith({ startTurn: 12, length: 4 });
    rerender({ app: longer.app });
    expect(result.current.confirm).toBeNull();
  });
});

describe('useLinesHost', () => {
  test('the host reads the start snapshot of any turn, so the Game review words the dice of a turn that is not the selected one', () => {
    const stub = appWith(null);
    const snapshots = [{ turn: 1 }, { turn: 2 }, { turn: 3 }];
    const app = {
      ...stub.app,
      ctx: { ...stub.app.ctx, evaluation: { ...stub.app.ctx.evaluation, graph: { results: [] } }, replay: { snapshots }, knowledge: { setsFingerprint: '' }, engines: { selected: { source: 'builtin' } }, meta: { bringCount: null } },
      board: { ...stub.app.board, timeline: { ...stub.app.board.timeline, analysisTurn: 2, analyzableTurns: 3 } },
      // the host mounts the win-path hook, which reads the analyses, the position source and the effective rules
      analysis: { gameAnalyses: null },
      engine: { smogonPending: false, acquire: { makeReplayAcquire: vi.fn() }, evalView: { effectiveTera: false, effectiveSleepClause: true, effectiveRuleset: undefined } },
    } as unknown as AppController;
    const replay = { log: '|gen|9\n|gametype|singles', players: ['a', 'b'] } as unknown as Parameters<typeof useLinesHost>[1];
    const { result } = renderHook(() => useLinesHost(app, replay));
    expect(result.current.snapshot).toBe(snapshots[1]);
    expect(result.current.snapshotAt?.(3)).toBe(snapshots[2]);
    expect(result.current.snapshotAt?.(9)).toBe(snapshots[2]);
    expect(result.current.onPlay).toBeTypeOf('function');
    expect(result.current.confirm).toBeNull();
  });
});
