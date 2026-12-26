import './champions-mod';
import { describe, expect, test } from 'vitest';
import { Dex, type Battle, type PokemonSet } from '@pkmn/sim';
import { battleOrigins, buildTeamsFromReplay, customGameOf, inferOpponentTeam, rulesDex, toId, type RulesDex, type SmogonUsageStats } from '../src/index';
import { battleIn, mon, type SimView } from './sim-views';

const REALMS: [string, RulesDex][] = [
  ['Generation 6', rulesDex(6)], ['Generation 7', rulesDex(7)], ['Champions', rulesDex(9, 'champions')], ['Champions Regulation M-B', rulesDex(9, 'championsregmb')],
];
const VIEWS = REALMS.flatMap(([name, dex]) => [false, true].map((doubles): SimView => ({ name: `${name} ${doubles ? 'doubles' : 'singles'}`, dex: dex as unknown as typeof Dex, doubles, format: customGameOf(dex, doubles) })))
  .filter(view => Dex.formats.get(view.format).exists);

const FOE = mon('Blissey', ['Splash']);
const PARTNER = mon('Chansey', ['Splash'], { name: 'Partner' });
const shownLog = (battle: Battle) => battle.log.filter((line, index) => !line.startsWith('|split|') && !battle.log[index - 1]?.startsWith('|split|')).join('\n');
const read = (battle: Battle) => inferOpponentTeam(shownLog(battle), 'p2').pokemon.find(entry => entry.nickname === 'Subject')!;

describe.each(VIEWS)('$name', view => {
  const dex = view.dex as unknown as RulesDex;
  const orbs = dex.species.all().filter(forme => forme.requiredItem && dex.items.get(forme.requiredItem).isPrimalOrb)
    .flatMap(forme => battleOrigins(dex, forme).map(origin => ({ origin, item: dex.items.get(forme.requiredItem!) })));
  const start = (own: PokemonSet[]) => battleIn(view, view.doubles ? [FOE, PARTNER] : [FOE], own);
  const team = (lead: PokemonSet, ...bench: PokemonSet[]) => [lead, ...(view.doubles ? [PARTNER] : []), ...bench];
  const subject = (origin: string, item: string) => mon(origin, ['Splash'], { name: 'Subject', item });
  const swap = (battle: Battle) => {
    expect(battle.choose('p2', view.doubles ? 'switch 3, move 1' : 'switch 2'), battle.p2.choice.error).toBe(true);
    battle.choose('p1', view.doubles ? 'move 1, move 1' : 'move 1');
  };

  test('an entry without the Primal Reversion rules the orb out at once', () => {
    expect(orbs.length).toBeGreaterThan(1);
    for (const { origin, item } of orbs) expect(read(start(team(subject(origin, '')))).ruledOut?.items, origin).toContain(item.id);
  });

  test('a Primal Reversion reveals the orb, whatever the usage prefers, and a later entry leaves it so', () => {
    for (const { origin, item } of orbs) {
      const battle = start(team(subject(origin, item.name), mon('Snorlax', ['Splash'])));
      swap(battle);
      swap(battle);
      const log = shownLog(battle);
      expect(log).toMatch(/\|-primal\|p2a: Subject\|[^]*\|switch\|p2a: Snorlax\|[^]*\|switch\|p2a: Subject\|/);
      expect(read(battle).item).toEqual(expect.objectContaining({ value: item.name, source: 'revealed' }));
      expect(read(battle).ruledOut?.items ?? []).not.toContain(item.id);
      const usageStats: SmogonUsageStats = { format: view.format, month: 'latest', source: 's', pokemon: { [toId(origin)]: {
        species: origin, rawCount: 1, abilities: [], moves: [], spreads: [], items: [{ value: 'Leftovers', probability: 1, sourceDetail: 'u' }],
      } } };
      const built = (options?: { usageStats: SmogonUsageStats }) => buildTeamsFromReplay(log, options).p2Team.find(set => toId(set.species) === toId(origin))?.item;
      expect([built(), built({ usageStats })]).toEqual([item.name, item.name]);
    }
  });

  test('an entry that ends on hazards says nothing about the orb', () => {
    for (const { origin, item } of orbs) {
      const battle = start(team(FOE, subject(origin, item.name)));
      battle.p2.addSideCondition('stealthrock', battle.p1.active[0]);
      battle.p2.pokemon[view.doubles ? 2 : 1].hp = 1;
      swap(battle);
      expect(shownLog(battle)).toContain('|faint|p2a: Subject');
      expect(read(battle).ruledOut?.items ?? []).not.toContain(item.id);
    }
  });
});
