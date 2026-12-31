import './champions-mod';
import { describe, expect, test } from 'vitest';
import { inferOpponentTeam } from '../src/opponent-inferrer';
import { buildTeamsFromReplay } from '../src/team-builder';
import { enrichTeamInfo } from '../src/team-info';
import { rulesDex } from '../src/rules-dex';
import type { SmogonUsageStats } from '../src/smogon/stats-types';

const GAMES: [string, string, boolean][] = [
  ['singles', '[Gen 9] RU', false], ['Doubles OU', '[Gen 9] Doubles OU', true],
  ['Champions OU', '[Gen 9 Champions] OU', false], ['Champions VGC', '[Gen 9 Champions] VGC 2026 Reg M-B', true],
];
const listed = (entries: [string, number][]) => entries.map(([value, probability]) => ({ value, probability, sourceDetail: 'u' }));
const usage = (ability: string, item: string): SmogonUsageStats => ({
  format: 'test', month: 'm', source: 's',
  pokemon: { golurk: {
    species: 'Golurk', rawCount: 1, spreads: [], abilities: listed([[ability, 0.8], ['Iron Fist', 0.2]]),
    items: listed([[item, 0.6], ['Leftovers', 0.3]]), moves: listed([['Earthquake', 0.9], ['Poltergeist', 0.8]]),
  } },
});
const logOf = (tier: string, doubles: boolean, lines: string[]) => [
  `|gametype|${doubles ? 'doubles' : 'singles'}`, '|player|p1|A|', '|player|p2|B|', '|gen|9', `|tier|${tier}`, '|poke|p1|Blissey|', '|poke|p2|Golurk|', '|poke|p2|Chansey|', '|start',
  '|switch|p1a: Blissey|Blissey, F|100/100', '|switch|p2a: Golurk|Golurk|100/100', ...(doubles ? ['|switch|p1b: Chansey|Chansey, F|100/100', '|switch|p2b: Chansey|Chansey, F|100/100'] : []),
  '|turn|1', ...lines,
].join('\n');
const CLICKS = ['|move|p2a: Golurk|Earthquake|p1a: Blissey', '|turn|2', '|move|p2a: Golurk|Rock Polish|p2a: Golurk', '|turn|3'];
const HAZARD = ['|-sidestart|p2: B|move: Stealth Rock', '|switch|p2a: Chansey|Chansey, F|100/100', '|turn|2', '|switch|p2a: Golurk|Golurk|100/100', '|-damage|p2a: Golurk|94/100|[from] Stealth Rock', '|turn|3'];

const guesses = (log: string, usageStats: SmogonUsageStats) => {
  const panel = enrichTeamInfo(inferOpponentTeam(log, 'p2'), usageStats).pokemon.find(mon => mon.species === 'Golurk')!;
  const set = buildTeamsFromReplay(log, { usageStats }).p2Team.find(mon => mon.species === 'Golurk')!;
  return [[panel.ability.value, panel.item.value], [set.ability, set.item]];
};
const both = (ability: string, item: string) => [[ability, item], [ability, item]];

const REFUSED = (tier: string) => ([['Choice Band', CLICKS], ['Heavy-Duty Boots', HAZARD]] as [string, string[]][])
  .filter(([item]) => !rulesDex(9, tier.includes('Champions') ? 'champions' : undefined).items.get(item).isNonstandard);

describe.each(GAMES)('a possible Klutz whose log refuses an item, %s', (_name, tier, doubles) => {
  test.each(REFUSED(tier))('%s stands only beside a guessed Klutz', (item, lines) => {
    const log = logOf(tier, doubles, lines);
    expect(guesses(log, usage('No Guard', item))).toEqual(both('No Guard', 'Leftovers'));
    expect(guesses(log, usage('Klutz', item))).toEqual(both('Klutz', item));
  });

  test('an ability the log shows settles it', () => {
    const shown = (ability: string) => logOf(tier, doubles, [`|-ability|p2a: Golurk|${ability}`, ...CLICKS]);
    expect(guesses(shown('No Guard'), usage('Klutz', 'Choice Band'))).toEqual(both('No Guard', 'Leftovers'));
    expect(guesses(shown('Klutz'), usage('No Guard', 'Choice Band'))).toEqual(both('Klutz', 'Choice Band'));
  });
});
