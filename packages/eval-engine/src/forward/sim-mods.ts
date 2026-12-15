import { isChampionsFormat, registerChampionsDex, type RulesModData } from '@fulllifegames/replay-core';

// The Champions mod's statModify reads Stat Points from the sets' `evs` (a stat is base + SP + 20, HP base + SP + 75).
// It plays Reg M-D; Reg M-B inherits it as its own mod; M-C and M-A play the Custom Game. One load registers both.

type ChampionsMod = typeof import('@pkmn/mods/champions');
type RegulationMod = typeof import('@pkmn/mods/championsregmb');

/** replay-core's isChampionsFormat, the one rule (it memoizes: deserialization asks per fork). */
export const isChampionsSimFormat = isChampionsFormat;

let registered = false;
let loading: Promise<void> | null = null;

function registerChampionsMods(base: ChampionsMod, regulationB: RegulationMod): void {
  if (registered) return;
  registerChampionsDex(base as unknown as RulesModData, base.Formats);
  registerChampionsDex(regulationB as unknown as RulesModData, regulationB.Formats, 'championsregmb');
  registered = true;
}

/** Loads the Champions mods before a Champions format's first battle in this realm; a failed load retries. */
export function loadSimMods(format: string): Promise<void> {
  if (registered || !isChampionsSimFormat(format)) return Promise.resolve();
  loading ??= Promise.all([import('@pkmn/mods/champions'), import('@pkmn/mods/championsregmb')])
    .then(([base, regulationB]) => registerChampionsMods(base, regulationB), (error: unknown) => {
      loading = null;
      throw error;
    });
  return loading;
}

const FORMAT_ID = /"formatid":"([^"]*)"/;

/** `loadSimMods` for a serialized position, for a realm that only revives positions (worker, adopt, move picker). */
export function loadSimModsFor(serialized: string): Promise<void> {
  return registered ? Promise.resolve() : loadSimMods(FORMAT_ID.exec(serialized)?.[1] ?? '');
}

export const simModsReady = (format: string): boolean => registered || !isChampionsSimFormat(format);

/** Fails loudly where a Champions battle would run on the base mod's rules (Stat Points read as EVs). */
export function assertSimMods(format: string): void {
  if (!simModsReady(format)) {
    throw new Error(`${format} needs the Champions mod: await loadSimMods(format) before the battle is built or revived`);
  }
}
