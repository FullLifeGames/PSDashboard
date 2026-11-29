import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getReplayBringCount, type ReplayData } from '@fulllifegames/replay-core';

const FIT = join(process.cwd(), '.fit-corpus');

/** True when `CORPUS_SWEEP=full` asks for the whole local corpus. */
export const CORPUS_FULL = process.env.CORPUS_SWEEP === 'full';

/** The fit corpus' bring-limited games in name order, each with its bring count. */
export function* bringLimitedGames(): Generator<{ id: string; source: ReplayData; count: number }> {
  for (const name of readdirSync(FIT).sort()) {
    if (!/(vgc|battlestadium).*\.json$/.test(name) || name.startsWith('samples-cache')) continue;
    const json = JSON.parse(readFileSync(join(FIT, name), 'utf8')) as ReplayData;
    if (typeof json?.log !== 'string') continue;
    const id = String(json.id ?? name.replace(/\.json$/, ''));
    const source = { ...json, id, formatid: json.formatid ?? id.replace(/-\d.*$/, '') };
    const count = getReplayBringCount(source);
    if (count !== null) yield { id, source, count };
  }
}

/** Called per game in name order: true for all in full mode, else for Transform games and every 8th of the rest. */
export function corpusSample(full = CORPUS_FULL): (log: string) => boolean {
  let rest = 0;
  return log => full || log.includes('|-transform|') || rest++ % 8 === 0;
}
