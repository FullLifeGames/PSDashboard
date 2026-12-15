import { formatRules, isChampionsMod, isDerivedCustomGame, simFormats } from '@fulllifegames/replay-core';

// Every simulator format that takes a user's own team (singles or doubles, no generated team); no format named here.

export interface FormatOption {
  id: string;
  name: string;
  generation: number;
  gameType: 'singles' | 'doubles';
  /** A Custom Game: the simulator checks nothing there (the project's ability rule joins in `checkGameTeams`). */
  custom: boolean;
  champions: boolean;
}

export interface FormatGroup {
  label: string;
  options: FormatOption[];
}

function optionOf(format: ReturnType<ReturnType<typeof simFormats>['all']>[number]): FormatOption {
  const rules = formatRules(format.id);
  return {
    id: format.id,
    name: format.name,
    generation: rules.gen,
    gameType: format.gameType === 'doubles' ? 'doubles' : 'singles',
    custom: !!format.debug,
    champions: isChampionsMod(rules.mod),
  };
}

/** The playable formats of the registry as it stands now (the Champions formats only once the mod is loaded). */
export function playableFormats(): FormatOption[] {
  return simFormats().all()
    .filter(format => format.effectType === 'Format' && !format.team && !isDerivedCustomGame(format.id) && (format.gameType === 'singles' || format.gameType === 'doubles'))
    .map(optionOf);
}

const byRank = (a: FormatOption, b: FormatOption): number =>
  Number(b.custom) - Number(a.custom) || Number(a.gameType === 'doubles') - Number(b.gameType === 'doubles') || a.name.localeCompare(b.name);

export function formatGroups(featured: readonly string[] = []): FormatGroup[] {
  const all = playableFormats();
  const top = featured.map(id => all.find(option => option.id === id)).filter((option): option is FormatOption => option !== undefined);
  const rest = all.filter(option => !top.includes(option));
  const groups: FormatGroup[] = top.length > 0 ? [{ label: 'Featured', options: top }] : [];
  const keys = [...new Set(rest.map(option => (option.champions ? 'Champions' : `Gen ${option.generation}`)))];
  const rank = (key: string): number => (key === 'Champions' ? 100 : Number(key.slice(4)));
  for (const key of keys.sort((a, b) => rank(b) - rank(a))) {
    const options = rest.filter(option => (option.champions ? 'Champions' : `Gen ${option.generation}`) === key).sort(byRank);
    groups.push({ label: key, options });
  }
  return groups;
}

export async function loadFormatGroups(featured: readonly string[] = []): Promise<FormatGroup[]> {
  const { loadSimMods } = await import('../lazy/branch-engine');
  await loadSimMods('gen9championsou');
  return formatGroups(featured);
}
