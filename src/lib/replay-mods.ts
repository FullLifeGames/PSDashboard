import { inferReplayFormatId, isChampionsFormat } from '@fulllifegames/replay-core';

type ReplaySource = Parameters<typeof inferReplayFormatId>[0];

// One load registers every Champions mod, so any Champions format names it.
const CHAMPIONS_LOAD_FORMAT = 'gen9championsou';

/** Every host awaits this before it parses, infers or builds: a Champions game needs its mods loaded first. */
export async function loadReplayMods(source: ReplaySource): Promise<void> {
  if (!isChampionsFormat(inferReplayFormatId(source))) return;
  const { loadSimMods } = await import('./lazy/branch-engine');
  await loadSimMods(CHAMPIONS_LOAD_FORMAT);
}
