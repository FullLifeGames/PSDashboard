import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  KEPT_INDEX_KEY, dropKeptVariation, historyOfKept, keepVariation, keptEntry, keptVariationKey, loadKeptVariation,
  type KeptVariation,
} from '../../../src/lib/kept-variation-store';
import { turnEntryCount } from '../../../src/lib/variation-turns';
import type { BranchHistoryEntry } from '../../../src/lib/branch-history';
import { ISSUE4_STATE, ISSUE4C_PLAYOUT, interludeHistory } from '../fixtures/variation-interludes';

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

const recordOf = (history: BranchHistoryEntry[], updatedAt = 1): KeptVariation => ({
  version: 1, startTurn: 1, entries: history.map(keptEntry), turns: turnEntryCount(history), updatedAt, logLength: 10, tipHp: '',
});

const singles = () => {
  const history = interludeHistory([['turn', 4, null, 'move 1', 'move 2'], ['forced', 4, 'p2', '—', 'switch 2']]);
  history[0].p1SlotChoices = [{ kind: 'move', moveId: 'thunderbolt', moveName: 'Thunderbolt', terastallize: true, dice: { crit: true } }];
  return history;
};

const vgcFromTurnZero = () => {
  const history = interludeHistory([['turn', 0, null, 'lead A + B', 'lead C + D'], ['turn', 1, null, 'move 1', 'move 2']]);
  history[0] = { ...history[0], leadChoices: { p1: ['A', 'B', 'E', 'F'], p2: ['C', 'D', 'G', 'H'], bring: true }, p1SlotChoices: undefined, p2SlotChoices: undefined };
  history[1].p2SlotChoices = [
    { kind: 'move', moveId: 'protect', moveName: 'Protect', mega: true },
    { kind: 'switch', species: 'Incineroar' },
  ] as BranchHistoryEntry['p2SlotChoices'];
  return history;
};

describe('the kept variation store', () => {
  test.each([
    ['singles with forced dice and Tera', singles],
    ['VGC from turn 0 with a brought four and Mega', vgcFromTurnZero],
    ['doubles with a replacement on both sides', () => ISSUE4_STATE.history],
    ['doubles with a forced replacement', () => ISSUE4C_PLAYOUT.history],
  ])('%s comes back equal', (_name, build) => {
    const history = build();
    keepVariation('r1', recordOf(history));
    const loaded = loadKeptVariation('r1')!;
    expect(loaded).toEqual(JSON.parse(JSON.stringify(recordOf(history))));
    expect(turnEntryCount(historyOfKept(loaded.entries))).toBe(turnEntryCount(history));
  });

  test('the stored text holds choices only: no position, no board, no password', () => {
    keepVariation('r1', recordOf(ISSUE4_STATE.history));
    expect(localStorage.getItem(keptVariationKey('r1'))).not.toMatch(/serializedPosition|p1Pokemon|p2Active|pos-|password/);
  });

  test('another version is ignored and stays; a broken text reads as nothing', () => {
    localStorage.setItem(keptVariationKey('r1'), '{"version":2,"entries":[{}]}');
    expect(loadKeptVariation('r1')).toBeNull();
    expect(localStorage.getItem(keptVariationKey('r1'))).not.toBeNull();
    localStorage.setItem(keptVariationKey('r2'), '{"version":1,');
    expect(loadKeptVariation('r2')).toBeNull();
  });

  test('the 21st replay drops the oldest record; a drop leaves the others', () => {
    for (let index = 1; index <= 21; index += 1) keepVariation(`r${index}`, recordOf(singles(), index));
    expect(loadKeptVariation('r1')).toBeNull();
    expect(loadKeptVariation('r2')).not.toBeNull();
    dropKeptVariation('r2');
    expect(loadKeptVariation('r2')).toBeNull();
    expect(loadKeptVariation('r21')).not.toBeNull();
    expect(JSON.parse(localStorage.getItem(KEPT_INDEX_KEY)!)).toHaveLength(19);
  });

  test('a full storage throws nothing', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
    expect(() => keepVariation('r1', recordOf(singles()))).not.toThrow();
    expect(() => dropKeptVariation('r1')).not.toThrow();
  });

  test('a doubles variation of 60 turns stays under 30 kB', () => {
    const history = interludeHistory(Array.from({ length: 60 }, (_, turn) => ['turn', turn + 1, null, 'a', 'b'] as ['turn', number, null, string, string]));
    const slot = { kind: 'move' as const, moveId: 'dazzlinggleam', moveName: 'Dazzling Gleam', targetLoc: 1 };
    for (const entry of history) { entry.p1SlotChoices = [slot, slot]; entry.p2SlotChoices = [slot, slot]; }
    keepVariation('r1', recordOf(history));
    expect(localStorage.getItem(keptVariationKey('r1'))!.length).toBeLessThan(30_000);
  });
});
