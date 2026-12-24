import type { BranchHistoryEntry } from './branch-history';
import type { TeamEdits } from './team-edits-store';

export const KEPT_VARIATION_VERSION = 1;
export const MAX_KEPT_VARIATIONS = 20;

export const keptVariationKey = (replayId: string): string => `ps-replay-interceptor:variation:${replayId}`;
export const KEPT_INDEX_KEY = 'ps-replay-interceptor:variations';

export type KeptEntry = Pick<BranchHistoryEntry,
  'turnNumber' | 'kind' | 'forcedSide' | 'leadChoices' | 'p1SlotChoices' | 'p2SlotChoices'>;

export interface KeptVariation {
  version: typeof KEPT_VARIATION_VERSION;
  startTurn: number;
  entries: KeptEntry[];
  turns: number;
  updatedAt: number;
  logLength: number;
  tipHp: string;
  sets?: TeamEdits;
  setsOver?: string;
}

export function keptEntry(entry: BranchHistoryEntry): KeptEntry {
  const { turnNumber, kind, forcedSide, leadChoices, p1SlotChoices, p2SlotChoices } = entry;
  return { turnNumber, kind, forcedSide, leadChoices, p1SlotChoices, p2SlotChoices };
}

export function historyOfKept(entries: readonly KeptEntry[]): BranchHistoryEntry[] {
  return entries.map(entry => ({
    ...entry, p1Choice: '', p2Choice: '',
    p1Active: null, p1ActiveSlots: [], p2Active: null, p2ActiveSlots: [], p1Pokemon: [], p2Pokemon: [],
  }));
}

export function tipHpOf(entry: BranchHistoryEntry | undefined): string {
  return entry ? JSON.stringify([entry.p1Pokemon.map(mon => mon.hp), entry.p2Pokemon.map(mon => mon.hp)]) : '';
}

export function loadKeptVariation(replayId: string): KeptVariation | null {
  try {
    const record = JSON.parse(localStorage.getItem(keptVariationKey(replayId)) ?? 'null') as KeptVariation | null;
    return record?.version === KEPT_VARIATION_VERSION && Array.isArray(record.entries) && record.entries.length > 0 ? record : null;
  } catch {
    return null;
  }
}

interface IndexRow { id: string; at: number }

function readIndex(): IndexRow[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEPT_INDEX_KEY) ?? '[]') as unknown;
    return Array.isArray(parsed) ? (parsed as IndexRow[]) : [];
  } catch {
    return [];
  }
}

export function keepVariation(replayId: string, record: KeptVariation): void {
  try {
    const rows = [{ id: replayId, at: record.updatedAt }, ...readIndex().filter(row => row.id !== replayId)]
      .sort((a, b) => b.at - a.at);
    for (const gone of rows.splice(MAX_KEPT_VARIATIONS)) localStorage.removeItem(keptVariationKey(gone.id));
    localStorage.setItem(keptVariationKey(replayId), JSON.stringify(record));
    localStorage.setItem(KEPT_INDEX_KEY, JSON.stringify(rows));
  } catch {
    return;
  }
}

export function dropKeptVariation(replayId: string): void {
  try {
    localStorage.removeItem(keptVariationKey(replayId));
    const rows = readIndex();
    if (rows.some(row => row.id === replayId)) {
      localStorage.setItem(KEPT_INDEX_KEY, JSON.stringify(rows.filter(row => row.id !== replayId)));
    }
  } catch {
    return;
  }
}
