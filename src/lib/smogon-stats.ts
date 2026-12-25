import { type SmogonUsageStats, toId, usageForGame } from '@fulllifegames/replay-core';
import { dataPkmnStatsUrl, parseSmogonChaosStats } from './smogon/stats-parse';
import { nationalDexDoublesFormat, nationalDexFiles, ouFallbackFormat, vgcYearFormat } from './smogon/format-fallback';
import { fetcherMemo } from './smogon/fetcher-memo';
import { withSmogonFallback, type SmogonFetch } from './smogon/hosts';
import { loadReplayMods } from './replay-mods';

export type { SmogonUsageStats } from '@fulllifegames/replay-core';
export { parseSmogonChaosStats, parseSpread } from './smogon/stats-parse';
export { alternativeItems, fillUsageMoves, getSpeciesUsageSet } from '@fulllifegames/replay-core';

const usageCacheOf = fetcherMemo<Promise<SmogonUsageStats[]>>();
const gameStats = new WeakMap<SmogonUsageStats[], Map<string, SmogonUsageStats | null>>();

async function statsOfGame(files: SmogonUsageStats[], formatId: string): Promise<SmogonUsageStats | null> {
  await loadReplayMods({ formatid: formatId });
  const byFormat = gameStats.get(files) ?? new Map<string, SmogonUsageStats | null>();
  gameStats.set(files, byFormat);
  if (!byFormat.has(formatId)) byFormat.set(formatId, usageForGame(files, formatId));
  return byFormat.get(formatId) ?? null;
}

const isAbort = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

export function getSmogonStatsFormat(formatId: string | undefined): string {
  const id = toId(formatId || 'gen9ou').replace(/^smogtours/, '');
  const nationalDex = nationalDexDoublesFormat(id);
  if (nationalDex) return nationalDex;
  // VGC: the year-level file aggregates all regulations and holds species the doubles ladder never sees (Annihilape).
  return vgcYearFormat(id) ?? ouFallbackFormat(id);
}

/** Only the data.pkmn.cc mirror sends CORS headers, so no www.smogon.com months are tried (they fail in a browser). */
export function buildSmogonStatsUrls(
  formatId: string | undefined,
): { month: string; format: string; url: string }[] {
  const format = getSmogonStatsFormat(formatId);
  const candidates = [format, ...nationalDexFiles(format)];
  const gen = format.match(/^gen\d+/)?.[0];
  if (gen) {
    // A file does not list every species: VGC fills from the doubles ladder, all from the gen's OU, banned from Ubers.
    if (format.includes('vgc')) candidates.push(`${gen}doublesou`);
    candidates.push(`${gen}ou`, `${gen}ubers`);
  }
  return [...new Set(candidates)].map(candidate => ({
    month: 'latest',
    format: candidate,
    url: dataPkmnStatsUrl(candidate),
  }));
}

// `answered` is false when a source failed for any reason but a 404: the stats are what the reachable sources said.
async function fetchCandidates(
  formatId: string | undefined,
  fetcher: SmogonFetch,
  signal: AbortSignal | undefined,
): Promise<{ files: SmogonUsageStats[]; answered: boolean }> {
  const files: SmogonUsageStats[] = [];
  let answered = true;
  for (const candidate of buildSmogonStatsUrls(formatId)) {
    try {
      const response = await fetcher(candidate.url, { signal });
      if (!response.ok) {
        if (response.status !== 404) answered = false;
        continue;
      }
      const payload = await response.json();
      files.push(parseSmogonChaosStats(payload, {
        format: candidate.format,
        month: candidate.month,
      }));
    } catch (error) {
      if (isAbort(error)) throw error;
      answered = false;
    }
  }
  return { files, answered };
}

interface UsageOptions { now?: Date; signal?: AbortSignal; fetcher?: typeof fetch }

export async function fetchSmogonUsageStats(
  formatId: string | undefined,
  options?: UsageOptions,
): Promise<SmogonUsageStats | null> {
  return statsOfGame(await usageFiles(formatId, options), formatId || 'gen9ou');
}

function usageFiles(formatId: string | undefined, options: UsageOptions | undefined): Promise<SmogonUsageStats[]> {
  const format = getSmogonStatsFormat(formatId);
  const usageCache = usageCacheOf(options?.fetcher);
  const cacheKey = `${format}:${options?.now?.toISOString() ?? 'latest'}`;
  const cached = usageCache.get(cacheKey);
  if (cached) {
    // A joined load that another caller aborts is not this caller's answer; the memo dropped it, so ask again.
    return cached.catch(error => {
      if (isAbort(error) && !options?.signal?.aborted) return usageFiles(formatId, options);
      throw error;
    });
  }

  const fetcher = withSmogonFallback((options?.fetcher ?? fetch) as SmogonFetch);
  const outcome = fetchCandidates(formatId, fetcher, options?.signal);
  const request = outcome.then(result => result.files);
  usageCache.set(cacheKey, request);
  // Only an answer is memoized: an abort or a failure leaves it empty, a 404 from every source stays.
  const forget = () => {
    if (usageCache.get(cacheKey) === request) usageCache.delete(cacheKey);
  };
  outcome.then(result => {
    if (!result.answered) forget();
  }, forget);
  return request;
}
