import { describe, expect, test } from 'vitest';
import { Dex, type PokemonSet } from '@pkmn/sim';
import './champions-mod';
import { inferOpponentTeam } from '../src/opponent-inferrer';
import { buildTeamsFromReplay, solveReplaySpreads } from '../src/team-builder';
import { applyInferredSpreads, enrichTeamInfo, itemSetValue } from '../src/team-info';
import { ITEM_CLAUSE_DETAIL, STONE_LIMIT_DETAIL } from '../src/team/provenance-details';
import { toId } from '../src/ids';
import type { PokemonSetAssumption, SmogonSetAssumptions } from '../src/smogon/sets-lookup';
import type { SmogonUsageStats } from '../src/smogon/stats-types';
import { usageForGame } from '../src/smogon/forme-usage';
import { parseReplayLogWithObservations } from '../src/protocol-parser';

type Shares = [string, number][];
const listed = (entries: Shares) => entries.map(([value, probability]) => ({ value, probability, sourceDetail: 'u' }));
const usageOf = (items: Record<string, Shares>, moves: Shares = [['Tackle', 0.9]]): SmogonUsageStats => ({
  format: 'test', month: 'm', source: 's',
  pokemon: Object.fromEntries(Object.entries(items).map(([species, shares]) =>
    [toId(species), { species, rawCount: 1, abilities: [], spreads: [], items: listed(shares), moves: listed(moves) }])),
});

const CLAUSE = '|rule|Item Clause: Limit 1 of each item';
interface Game { tier: string; doubles: boolean; rules?: string[]; team?: string[]; lines?: string[] }
const TEAM = ['Garchomp', 'Weavile', 'Gholdengo'];
const logOf = ({ tier, doubles, rules = [], team = TEAM, lines = [] }: Game): string => [
  `|gametype|${doubles ? 'doubles' : 'singles'}`, '|player|p1|A|', '|player|p2|B|', '|gen|9', `|tier|${tier}`, ...rules,
  '|poke|p1|Blissey|', ...team.map(species => `|poke|p2|${species}|`), '|start', '|switch|p1a: Blissey|Blissey|100/100',
  `|switch|p2a: ${team[0]}|${team[0]}|100/100`, ...(doubles && team[1] ? [`|switch|p2b: ${team[1]}|${team[1]}|100/100`] : []), '|turn|1', ...lines,
].join('\n');

const VGC: Game = { tier: '[Gen 9] VGC 2025 Reg I', doubles: true, rules: [CLAUSE] };
const GAMES: [string, Game][] = [
  ['VGC', VGC], ['Champions VGC', { tier: '[Gen 9 Champions] VGC 2026 Reg M-A', doubles: true, rules: [CLAUSE] }],
  ['singles (Champions OU)', { tier: '[Gen 9 Champions] OU', doubles: false, rules: [CLAUSE] }],
];
const SASHES = usageOf({
  Garchomp: [['Focus Sash', 0.4], ['Life Orb', 0.2]], Weavile: [['Focus Sash', 0.6], ['Life Orb', 0.1]], Gholdengo: [['Focus Sash', 0.3], ['Life Orb', 0.25], ['Leftovers', 0.1]],
});
const itemsOf = (team: PokemonSet[]) => Object.fromEntries(team.map(set => [set.species, set.item]));
const built = (log: string, usageStats: SmogonUsageStats, setAssumptions?: SmogonSetAssumptions) => itemsOf(buildTeamsFromReplay(log, { usageStats, setAssumptions }).p2Team);
const shown = (log: string, usageStats: SmogonUsageStats, setAssumptions?: SmogonSetAssumptions) =>
  Object.fromEntries(enrichTeamInfo(inferOpponentTeam(log, 'p2'), usageStats, setAssumptions).pokemon.map(mon => [mon.species, itemSetValue(mon.item.value)]));

describe('a guessed item stands on as many bodies as the Item Clause allows', () => {
  test.each(GAMES)('%s: of three guessed Focus Sashes the likeliest body keeps one, the others take their next guess, in the build and in the panel', (_, game) => {
    const expected = { Garchomp: 'Focus Sash', Weavile: 'Focus Sash', Gholdengo: 'Focus Sash' };
    const settled = { Weavile: 'Focus Sash', Garchomp: 'Life Orb', Gholdengo: 'Leftovers' };
    const log = logOf(game);
    expect(built(log, SASHES)).toEqual(settled);
    expect(shown(log, SASHES)).toEqual(settled);
    expect(built(logOf({ ...game, tier: '[Gen 9] Custom Game', rules: [] }), SASHES)).toEqual(expected);
  });

  test('a format without the clause keeps its guesses (Doubles OU, OU)', () => {
    for (const game of [{ tier: '[Gen 9] Doubles OU', doubles: true }, { tier: '[Gen 9] OU', doubles: false }]) {
      expect(Object.values(built(logOf(game), SASHES))).toEqual(['Focus Sash', 'Focus Sash', 'Focus Sash']);
      expect(Object.values(shown(logOf(game), SASHES))).toEqual(['Focus Sash', 'Focus Sash', 'Focus Sash']);
    }
  });

  test.each(GAMES)('%s: a revealed Focus Sash goes before every guess', (_, game) => {
    const log = logOf({ ...game, lines: ['|move|p1a: Blissey|Seismic Toss|p2a: Garchomp', '|-enditem|p2a: Garchomp|Focus Sash', '|-damage|p2a: Garchomp|1/100'] });
    const settled = { Garchomp: 'Focus Sash', Weavile: 'Life Orb', Gholdengo: 'Leftovers' };
    expect(built(log, SASHES)).toEqual(settled);
    expect(shown(log, SASHES)).toEqual(settled);
  });

  test('a clause of two leaves two', () => {
    expect(built(logOf({ ...VGC, rules: ['|rule|Item Clause: Limit 2 of each item'] }), SASHES)).toEqual({ Garchomp: 'Focus Sash', Weavile: 'Focus Sash', Gholdengo: 'Life Orb' });
  });

  test('without usage shares the first body of the team keeps the published item, and a species without usage goes before one with it', () => {
    const published = (species: string): PokemonSetAssumption => ({ species, sourceDetail: 's', item: { value: 'Focus Sash', options: ['Focus Sash', species === 'Weavile' ? 'Life Orb' : 'Leftovers'], sourceDetail: 's' }, moves: [] });
    const sets: SmogonSetAssumptions = { format: 'test', source: 's', pokemon: Object.fromEntries(['Garchomp', 'Weavile'].map(species => [toId(species), published(species)])) };
    const log = logOf({ ...VGC, team: ['Garchomp', 'Weavile'] });
    expect(built(log, usageOf({}), sets)).toEqual({ Garchomp: 'Focus Sash', Weavile: 'Life Orb' });
    expect(built(log, usageOf({ Garchomp: [['Focus Sash', 0.9], ['Lum Berry', 0.1]] }), { ...sets, pokemon: { weavile: published('Weavile') } })).toEqual({ Garchomp: 'Lum Berry', Weavile: 'Focus Sash' });
  });

  test('the evidence of the log stays: what a teammate holds is no rule-out, and the panel names the clause as the reason', () => {
    const raw = inferOpponentTeam(logOf(VGC), 'p2');
    const { pokemon } = enrichTeamInfo(raw, SASHES);
    expect(pokemon.map(mon => mon.ruledOut)).toEqual(raw.pokemon.map(mon => mon.ruledOut));
    expect(pokemon.map(mon => mon.item.sourceDetail)).toEqual([ITEM_CLAUSE_DETAIL, 'u', ITEM_CLAUSE_DETAIL]);
  });

  test('the moves follow the item a body ends with: a lost Choice Scarf frees the status move', () => {
    const usage = usageOf({ Garchomp: [['Choice Scarf', 0.6]], Weavile: [['Choice Scarf', 0.5], ['Life Orb', 0.1]] }, [['Earthquake', 0.9], ['Swords Dance', 0.8], ['Ice Shard', 0.7]]);
    const team = buildTeamsFromReplay(logOf({ ...VGC, team: ['Garchomp', 'Weavile'] }), { usageStats: usage }).p2Team;
    expect(team.map(set => [set.item, set.moves.includes('Swords Dance')])).toEqual([['Choice Scarf', false], ['Life Orb', true]]);
  });

  test.each([['VGC', true], ['singles', false]])('%s: the Scarf a move order proves goes before a likelier guess, and the panel shows what the build plays', (_, doubles) => {
    const log = logOf({ ...VGC, doubles, team: ['Hydreigon', 'Garchomp'], lines: [
      '|move|p2a: Hydreigon|Dark Pulse|p1a: Dragapult', '|-supereffective|p1a: Dragapult', '|-damage|p1a: Dragapult|20/100', '|move|p1a: Dragapult|Dragon Darts|p2a: Hydreigon', '|-damage|p2a: Hydreigon|40/100', '|turn|2',
    ] }).replaceAll('Blissey', 'Dragapult');
    const usageStats = usageOf({ Garchomp: [['Choice Scarf', 0.9], ['Life Orb', 0.1]], Hydreigon: [['Leftovers', 0.9]] });
    const { observations, speedOrders } = parseReplayLogWithObservations(log);
    const p2Info = enrichTeamInfo(inferOpponentTeam(log, 'p2'), usageStats);
    const options = { usageStats, p1Info: enrichTeamInfo(inferOpponentTeam(log, 'p1'), usageStats), p2Info };
    const inferredSpreads = solveReplaySpreads(log, observations, { ...options, speedOrders });
    const settled = { Hydreigon: 'Choice Scarf', Garchomp: 'Life Orb' };
    expect(itemsOf(buildTeamsFromReplay(log, { ...options, inferredSpreads }).p2Team)).toEqual(settled);
    const panel = applyInferredSpreads(p2Info, 'p2', inferredSpreads).pokemon;
    expect(Object.fromEntries(panel.map(mon => [mon.species, mon.item.value]))).toEqual(settled);
    expect(panel.find(mon => mon.species === 'Garchomp')!.item.sourceDetail).toBe(ITEM_CLAUSE_DETAIL);
  });

  test('the stand-in for a boost item the damage dropped is a guess: it yields to a larger share, and the boost item stays out', () => {
    const usageStats = usageOf({ Dragapult: [['Life Orb', 0.6], ['Assault Vest', 0.2], ['Choice Specs', 0.1], ['Leftovers', 0.05]], Torkoal: [['Assault Vest', 0.7], ['Charcoal', 0.1]] });
    const spread = { evs: { hp: 0, atk: 0, def: 0, spa: 252, spd: 4, spe: 252 }, nature: 'Timid' };
    const inferredSpreads = new Map([['p2:dragapult', { ...spread, item: 'Assault Vest', itemReason: 'no-boost' as const }]]);
    for (const doubles of [true, false]) {
      const log = logOf({ ...VGC, doubles, team: ['Dragapult', 'Torkoal'] });
      expect(itemsOf(buildTeamsFromReplay(log, { usageStats, inferredSpreads }).p2Team)).toEqual({ Dragapult: 'Leftovers', Torkoal: 'Assault Vest' });
    }
  });

  test('the share counts among the items the log left open: a body with one item left keeps it', () => {
    const usageStats = usageOf({ Garchomp: [['Air Balloon', 0.7], ['Focus Sash', 0.2], ['Life Orb', 0.1]], Weavile: [['Focus Sash', 0.5], ['Life Orb', 0.5]] });
    for (const doubles of [true, false]) {
      const log = logOf({ ...VGC, doubles, team: ['Garchomp', 'Weavile'] });
      expect(inferOpponentTeam(log, 'p2').pokemon[0].ruledOut?.items).toContain('airballoon');
      expect(built(log, usageStats)).toEqual({ Garchomp: 'Focus Sash', Weavile: 'Life Orb' });
      expect(shown(log, usageStats)).toEqual({ Garchomp: 'Focus Sash', Weavile: 'Life Orb' });
    }
  });

  test('the validator of the simulator passes the built teams, Mega Stones and Z-Crystals included', () => {
    const usage = usageOf({ Garchomp: [['Garchompite', 0.8], ['Normalium Z', 0.7]], Weavile: [['Normalium Z', 0.6], ['Life Orb', 0.1]], Lucario: [['Garchompite', 0.9], ['Life Orb', 0.3], ['Lum Berry', 0.1]] });
    const log = logOf({ tier: '[Gen 7] VGC 2019 Ultra Series', doubles: true, rules: [CLAUSE], team: ['Garchomp', 'Weavile', 'Lucario'] }).replace('|gen|9', '|gen|7');
    const team = buildTeamsFromReplay(log, { usageStats: usage }).p2Team;
    const rule = Dex.formats.get('itemclause') as unknown as { onValidateTeam: (this: object, sets: PokemonSet[]) => string[] | undefined };
    const problems = (sets: PokemonSet[]) => rule.onValidateTeam.call({ dex: Dex.forGen(7), toID: toId, ruleTable: { valueRules: new Map([['itemclause', '1']]) } }, sets);
    expect(problems(team)).toBeUndefined();
    expect(problems(team.map(set => ({ ...set, item: 'Garchompite' })))).toHaveLength(2);
    expect(itemsOf(team)).toEqual({ Garchomp: 'Normalium Z', Weavile: 'Life Orb', Lucario: 'Garchompite' });
  });
});

describe('a team guesses one Mega Stone where the teams of the usage file carry one', () => {
  const fileWith = (second: number): SmogonUsageStats => {
    const entry = (species: string, rawCount: number, items: Shares, moves: Shares, mates: Shares = []) =>
      [toId(species), { species, rawCount, abilities: [], spreads: [], items: listed(items), moves: listed(moves), teammates: listed(mates) }] as const;
    return { format: 'gen6ou', month: 'm', source: 's', pokemon: Object.fromEntries([
      entry('Charizard-Mega-Y', 900, [['Charizardite Y', 1]], [['Fire Blast', 0.9]], [['Scizor-Mega', second]]),
      entry('Charizard', 100, [['Choice Specs', 1]], [['Air Slash', 0.9]]),
      entry('Scizor-Mega', 700, [['Scizorite', 1]], [['Bullet Punch', 0.9]], [['Charizard-Mega-Y', second]]),
      entry('Scizor', 300, [['Choice Band', 1]], [['U-turn', 0.9]]),
      entry('Gyarados-Mega', 600, [['Gyaradosite', 1]], [['Waterfall', 0.9]], [['Scizor-Mega', second]]),
      entry('Gyarados', 400, [['Leftovers', 1]], [['Rest', 0.9]]),
    ]) };
  };
  const team = ['Gyarados', 'Charizard', 'Scizor'];
  test('singles, Gen 6 OU: the others take their next guess with its moves, in the panel and in the build', () => {
    const usage = usageForGame([fileWith(0.01)], 'gen6ou')!;
    const log = logOf({ tier: '[Gen 6] OU', doubles: false, team });
    const expected = { Charizard: 'Charizardite Y', Scizor: 'Choice Band', Gyarados: 'Leftovers' };
    expect(shown(log, usage)).toEqual(expected);
    expect(built(log, usage)).toEqual(expected);
    const panel = enrichTeamInfo(inferOpponentTeam(log, 'p2'), usage).pokemon.find(mon => mon.species === 'Gyarados')!;
    expect(panel.item.sourceDetail).toBe(STONE_LIMIT_DETAIL);
    expect(panel.moves.map(move => move.name)).toEqual(['Rest']);
  });

  test('doubles, Champions VGC: teams of two stones and more set no limit', () => {
    const formatId = 'gen9championsvgc2026regmc';
    const usage = { ...usageForGame([fileWith(0.75)], formatId)!, format: formatId };
    const log = logOf({ tier: '[Gen 9 Champions] VGC 2026 Reg M-C', doubles: true, rules: [CLAUSE], team });
    expect(shown(log, usage)).toEqual({ Gyarados: 'Gyaradosite', Charizard: 'Charizardite Y', Scizor: 'Scizorite' });
    expect(built(log, usage)).toEqual(shown(log, usage));
  });

  test('a stone the log showed goes first, whatever the shares say', () => {
    const usage = usageForGame([fileWith(0.01)], 'gen6ou')!;
    const log = logOf({ tier: '[Gen 6] OU', doubles: false, team, lines: ['|-mega|p2a: Gyarados|Gyarados|Gyaradosite', '|turn|2'] });
    expect(shown(log, usage)).toEqual({ Gyarados: 'Gyaradosite', Charizard: 'Choice Specs', Scizor: 'Choice Band' });
    expect(built(log, usage)).toEqual({ Gyarados: 'Gyaradosite', Charizard: 'Choice Specs', Scizor: 'Choice Band' });
  });
});

describe('a body that gives up its Mega Stone takes what its teammates leave', () => {
  const row = (rawCount: number, species: string, items: Shares) => ({ species, rawCount, abilities: [], spreads: [], items: listed(items), moves: listed([['Tackle', 0.9]]) });
  const usageFor = (format: string, own: Shares, mate: Shares) => usageForGame([{
    format, month: 'm', source: 's',
    pokemon: { garchomp: row(600, 'Garchomp', own), garchompmegaz: row(400, 'Garchomp-Mega-Z', [['Garchompite Z', 1]]), weavile: row(1000, 'Weavile', mate) },
  }], format)!;
  const IDLE = { team: ['Garchomp', 'Weavile'], lines: ['|move|p2a: Garchomp|Dragon Claw|p1a: Blissey', '|upkeep', '|turn|2'] };
  const both = (game: Game, usage: SmogonUsageStats) => {
    const log = logOf(game);
    expect(shown(log, usage)).toEqual(built(log, usage));
    return built(log, usage);
  };

  test.each([['Champions VGC', 'gen9championsvgc2026regmc', { tier: '[Gen 9 Champions] VGC 2026 Reg M-C', doubles: true, rules: [CLAUSE] }], ['singles (Champions OU)', 'gen9championsou', { tier: '[Gen 9 Champions] OU', doubles: false, rules: [CLAUSE] }]])(
    '%s: the teammate keeps its guess, and the stone comes back when nothing else is open', (_, format, game) => {
      const mate: Shares = [['Life Orb', 0.3], ['Focus Sash', 0.1]];
      const open = usageFor(format, [['Life Orb', 0.9], ['Choice Scarf', 0.1]], mate);
      expect(both({ ...game, ...IDLE, lines: [] }, open)).toEqual({ Garchomp: 'Garchompite Z', Weavile: 'Life Orb' });
      expect(both({ ...game, ...IDLE }, open)).toEqual({ Garchomp: 'Choice Scarf', Weavile: 'Life Orb' });
      expect(both({ ...game, ...IDLE }, usageFor(format, [['Life Orb', 1]], mate))).toEqual({ Garchomp: 'Garchompite Z', Weavile: 'Life Orb' });
      expect(both({ ...game, ...IDLE }, usageFor(format, [['Life Orb', 1]], [['Leftovers', 1]]))).toEqual({ Garchomp: 'Life Orb', Weavile: 'Leftovers' });
    });

  test.each(GAMES.slice(1))('%s: a body whose guess was no stone keeps it against its teammate', (_, game) => {
    const format = game.doubles ? 'gen9championsvgc2026regmc' : 'gen9championsou';
    const sashes = usageFor(format, [['Focus Sash', 1]], [['Focus Sash', 0.5], ['Life Orb', 0.4]]);
    for (const lines of [[], IDLE.lines]) expect(both({ ...game, ...IDLE, tier: game.tier.replace('M-A', 'M-C'), lines }, sashes)).toEqual({ Garchomp: 'Focus Sash', Weavile: 'Life Orb' });
  });

  test('an enriched team reads the same again', () => {
    const usage = usageFor('gen9championsou', [['Life Orb', 1]], [['Leftovers', 1]]);
    const once = enrichTeamInfo(inferOpponentTeam(logOf({ tier: '[Gen 9 Champions] OU', doubles: false, rules: [CLAUSE], ...IDLE }), 'p2'), usage);
    expect(enrichTeamInfo(once, usage)).toEqual(once);
  });

  test('the panel keeps the stone among the items the log leaves open', () => {
    const game = { tier: '[Gen 9 Champions] OU', doubles: false, rules: [CLAUSE], ...IDLE };
    const logged = inferOpponentTeam(logOf(game), 'p2');
    const [garchomp] = enrichTeamInfo(logged, usageFor('gen9championsou', [['Life Orb', 1]], [['Leftovers', 1]])).pokemon;
    expect([garchomp.item.value, garchomp.ruledOut]).toEqual(['Life Orb', logged.pokemon[0].ruledOut]);
  });
});
