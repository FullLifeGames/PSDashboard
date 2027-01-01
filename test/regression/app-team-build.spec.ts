import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { Battle, TeamValidator, Teams, type PokemonSet } from '@pkmn/sim';
import {
  battleOrigins,
  dexOf,
  enrichTeamInfos,
  formatRules,
  getItemUsageStats,
  getSpeciesUsageStats,
  inferOpponentTeam,
  judgeItemsByDamage,
  parseReplayLogWithObservations,
  resolveHiddenPowerType,
  logRules,
  simFormats,
  solveReplaySpreads,
  withStandIns,
  buildTeamsFromReplay,
  type OpponentTeamInfo,
  type SmogonUsageStats,
  type ReplayData,
  type SpreadCandidate,
} from '@fulllifegames/replay-core';
import { appTeamSeed, buildAppTeams } from '../../src/lib/app-team-build';
import { buildReplayTeams, type TeamBuildSources } from '../../src/lib/eval-acquire';
import { replaySolveOptions } from '../../src/lib/team-build-options';
import { parseSmogonChaosStats, fetchSmogonUsageStats } from '../../src/lib/smogon-stats';
import { join } from 'node:path';
import { handleReplayJob } from '../../src/lib/replay-jobs/handlers';
import type { SolveSpreadsJob } from '../../src/lib/replay-jobs/types';
import { fetchSmogonSetAssumptions } from '../../src/lib/smogon-sets';
import { bankTeamsFor } from './bank-build';
import { diskCachedSmogonFetcher } from './smogon-fetch-cache';
import formeFiles from './fixtures/smogon-formes.json';
import { loadReplayMods } from '../../src/lib/replay-mods';

const fixture = (name: string) => JSON.parse(readFileSync(`test/regression/fixtures/${name}.json`, 'utf-8')) as { log: string };
const SCENE = fixture('smogtours-gen4ou-544639').log;
const GEN4 = parseSmogonChaosStats(fixture('stats-gen4ou-trimmed'), { format: 'gen4ou', month: 'latest' }) as SmogonUsageStats;

const speciesOf = (info: OpponentTeamInfo) => info.pokemon.map(mon => mon.species);
const standIns = (info: OpponentTeamInfo) => info.pokemon.filter(mon => mon.standIn);

function simulatorLog(formatid: string, teams: string[]): string {
  const set = (species: string) => ({
    name: species, species, item: '', ability: '', moves: ['tackle'], nature: '', gender: '',
    evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, level: 100,
  }) as PokemonSet;
  const team = Teams.pack(teams.map(set));
  const battle = new Battle({ formatid: formatid as never, seed: [1, 2, 3, 4], p1: { name: 'a', team }, p2: { name: 'b', team } });
  battle.makeChoices('default', 'default');
  battle.makeChoices('default', 'default');
  return battle.log.join('\n');
}
const SIX = ['Azelf', 'Gyarados', 'Metagross', 'Heatran', 'Latias', 'Tyranitar'];

describe('the scene: P1 shows 3 of 6 in a Gen 4 OU game', () => {
  const seed = appTeamSeed(SCENE);

  test('the raw inference builds three bodies for P1, the stand-in step six', () => {
    expect(speciesOf(seed.rawInfos.p1)).toEqual(['Azelf', 'Gyarados', 'Metagross']);
    const filled = withStandIns(seed.rawInfos, SCENE, GEN4);
    expect(speciesOf(filled.p1).slice(0, 3)).toEqual(['Azelf', 'Gyarados', 'Metagross']);
    expect(filled.p1.pokemon).toHaveLength(6);
    const guessed = standIns(filled.p1);
    expect(guessed).toHaveLength(3);
    const base = guessed.map(mon => mon.species.split('-')[0]);
    expect(new Set([...base, 'Azelf', 'Gyarados', 'Metagross']).size).toBe(6);
    for (const mon of guessed) expect(GEN4.pokemon[mon.species.toLowerCase().replace(/[^a-z0-9]/g, '')]).toBeDefined();
    expect(filled.p2).toEqual(seed.rawInfos.p2);
    expect(standIns(filled.p2)).toHaveLength(0);
  });

  test('buildAppTeams gives P1 six sets, the three shown first', () => {
    const app = buildAppTeams(SCENE, seed, { usageStats: GEN4, setAssumptions: null });
    expect(app.p1Team).toHaveLength(6);
    expect(app.p2Team).toHaveLength(6);
    expect(app.p1Team.slice(0, 3).map(set => set.species).sort()).toEqual(['Azelf', 'Gyarados', 'Metagross']);
    expect(standIns(app.p1Info)).toHaveLength(3);
  });

  test('without usage stats a short side stays short', () => {
    const app = buildAppTeams(SCENE, seed, { usageStats: null, setAssumptions: null });
    expect(app.p1Team).toHaveLength(3);
    expect(withStandIns(seed.rawInfos, SCENE, null)).toEqual(seed.rawInfos);
  });

  test('the builder fills a side it infers itself, from the same step', () => {
    expect(buildTeamsFromReplay(SCENE, { usageStats: GEN4 }).p1Team).toHaveLength(6);
    expect(buildTeamsFromReplay(SCENE).p1Team).toHaveLength(3);
  });

  test('the live chain (panel infos, then buildReplayTeams) builds the sets buildAppTeams builds', async () => {
    const parsed = parseReplayLogWithObservations(SCENE);
    const hp = (side: 'p1' | 'p2') => (species: string) => resolveHiddenPowerType(
      seed.hpEvidence.filter(entry => entry.attackerSide === side), GEN4, species, logRules(SCENE));
    const filled = withStandIns(seed.rawInfos, SCENE, GEN4);
    const { p1: effectiveP1Info, p2: effectiveP2Info } = enrichTeamInfos(filled, GEN4, null, { p1: hp('p1'), p2: hp('p2') }, judgeItemsByDamage);
    const solved = solveReplaySpreads(SCENE, parsed.observations,
      replaySolveOptions({ p1Info: effectiveP1Info, p2Info: effectiveP2Info, usageStats: GEN4, setAssumptions: null, speedOrders: parsed.speedOrders }));
    const sources = {
      teamText: '', effectiveP1Info, effectiveP2Info, usageStats: { stats: GEN4 }, setAssumptions: { assumptions: null },
      hpEvidence: seed.hpEvidence, getInferredSpreads: async () => solved,
    } as unknown as TeamBuildSources;
    const replay = { id: 'x', format: '', formatid: 'gen4ou', players: ['a', 'b'], log: SCENE, uploadtime: 0, views: 0 };
    const live = await buildReplayTeams(replay as never, sources);
    const app = buildAppTeams(SCENE, seed, { usageStats: GEN4, setAssumptions: null });
    expect(live.p1Team).toEqual(app.p1Team);
    expect(live.p2Team).toEqual(app.p2Team);
  });
});

describe('a pasted team fills the open slots before any stand-in', () => {
  const PASTE = [
    ['Azelf', 'Nasty Plot'], ['Gyarados', 'Dragon Dance'], ['Metagross', 'Meteor Mash'],
    ['Heatran', 'Fire Blast'], ['Scizor', 'Bullet Punch'], ['Dragonite', 'Outrage'],
  ].map(([species, move]) => [`${species} @ Leftovers`, 'Ability: Pressure', `- ${move}`].join('\n')).join('\n\n');
  const bodies = [{ species: 'Heatran' }, { species: 'Scizor' }, { species: 'Dragonite' }, { species: 'Azelf' }];

  test('the three unshown bodies of a six-body paste take the three open slots, and no guess follows', () => {
    const raw = { p1: inferOpponentTeam(SCENE, 'p1'), p2: inferOpponentTeam(SCENE, 'p2') };
    const filled = withStandIns(raw, SCENE, GEN4, { p1: bodies });
    expect(speciesOf(filled.p1)).toEqual(['Azelf', 'Gyarados', 'Metagross', 'Heatran', 'Scizor', 'Dragonite']);
    expect(standIns(filled.p1)).toHaveLength(0);
  });

  test('a paste that lists fewer than the open slots leaves the rest to the stand-ins', () => {
    const raw = { p1: inferOpponentTeam(SCENE, 'p1'), p2: inferOpponentTeam(SCENE, 'p2') };
    const filled = withStandIns(raw, SCENE, GEN4, { p1: [{ species: 'Heatran' }] });
    expect(speciesOf(filled.p1).slice(0, 4)).toEqual(['Azelf', 'Gyarados', 'Metagross', 'Heatran']);
    expect(filled.p1.pokemon).toHaveLength(6);
    expect(standIns(filled.p1)).toHaveLength(2);
  });

  test('the builder builds the pasted bodies with the pasted sets, without any stand-in', () => {
    const { p1Team } = buildTeamsFromReplay(SCENE, { usageStats: GEN4, userTeamText: PASTE });
    expect(p1Team.map(set => set.species)).toEqual(['Azelf', 'Gyarados', 'Metagross', 'Heatran', 'Scizor', 'Dragonite']);
    expect(p1Team[4].moves).toContain('Bullet Punch');
    expect(p1Team[5].moves).toContain('Outrage');
  });
});

describe('doubles: Gen 4 Doubles OU has no team preview either', () => {
  const log = simulatorLog('gen4doublesou', SIX);

  test('the log sizes both sides at six and shows two bodies each', () => {
    expect(log).toContain('|teamsize|p1|6');
    expect(inferOpponentTeam(log, 'p1').pokemon).toHaveLength(2);
  });

  test('every side gets six bodies, the shown two first', () => {
    const raw = { p1: inferOpponentTeam(log, 'p1'), p2: inferOpponentTeam(log, 'p2') };
    const filled = withStandIns(raw, log, GEN4);
    for (const side of ['p1', 'p2'] as const) {
      expect(filled[side].pokemon).toHaveLength(6);
      expect(speciesOf(filled[side]).slice(0, 2)).toEqual(speciesOf(raw[side]));
      expect(standIns(filled[side])).toHaveLength(4);
      expect(new Set(speciesOf(filled[side]).map(name => name.split('-')[0])).size).toBe(6);
    }
  });
});

describe('where the step does nothing', () => {
  const vgc = (teamsize: string) => [
    '|gametype|doubles', '|player|p1|a|', '|player|p2|b|', teamsize, '|gen|9', '|tier|[Gen 9] VGC 2025 Reg I', '|clearpoke',
    ...['p1', 'p2'].flatMap(side => ['Incineroar', 'Rillaboom', 'Flutter Mane', 'Urshifu-Rapid-Strike', 'Amoonguss', 'Tornadus'].map(name => `|poke|${side}|${name}, L50|`)),
    '|teampreview|4', '|start',
    '|switch|p1a: Incineroar|Incineroar, L50|100/100', '|switch|p1b: Rillaboom|Rillaboom, L50|100/100',
    '|switch|p2a: Incineroar|Incineroar, L50|100/100', '|switch|p2b: Rillaboom|Rillaboom, L50|100/100', '|turn|1',
  ].join('\n');

  test('VGC brings 4 of 6 and lists six: the preview side is not short', () => {
    const log = vgc('|teamsize|p1|4\n|teamsize|p2|4');
    const raw = { p1: inferOpponentTeam(log, 'p1'), p2: inferOpponentTeam(log, 'p2') };
    expect(raw.p1.pokemon).toHaveLength(6);
    expect(withStandIns(raw, log, GEN4)).toEqual(raw);
  });

  test('a preview log with a size above the preview list is left alone too', () => {
    const log = vgc('|teamsize|p1|8\n|teamsize|p2|8');
    const raw = { p1: inferOpponentTeam(log, 'p1'), p2: inferOpponentTeam(log, 'p2') };
    expect(withStandIns(raw, log, GEN4)).toEqual(raw);
  });

  test('a log without |teamsize| sizes nothing', () => {
    const log = SCENE.replace(/\|teamsize\|p\d\|\d\n/g, '');
    const raw = { p1: inferOpponentTeam(log, 'p1'), p2: inferOpponentTeam(log, 'p2') };
    expect(withStandIns(raw, log, GEN4)).toEqual(raw);
  });

  test('a generated team (Random Battle) has no stand-ins: the format has no stats file', () => {
    const log = SCENE.replace('|tier|[Gen 4] OU', '|tier|[Gen 4] Random Battle');
    const raw = { p1: inferOpponentTeam(log, 'p1'), p2: inferOpponentTeam(log, 'p2') };
    expect(withStandIns(raw, log, GEN4)).toEqual(raw);
    const gen9 = SCENE.replace('|tier|[Gen 4] OU', '|tier|[Gen 9] Random Battle').replace('|gen|4', '|gen|9');
    const raw9 = { p1: inferOpponentTeam(gen9, 'p1'), p2: inferOpponentTeam(gen9, 'p2') };
    expect(withStandIns(raw9, gen9, GEN4)).toEqual(raw9);
  });

  test('a side that showed its whole team is returned as it came', () => {
    const raw = { p1: inferOpponentTeam(SCENE, 'p1'), p2: inferOpponentTeam(SCENE, 'p2') };
    const filled = withStandIns(raw, SCENE, GEN4);
    expect(filled.p2).toBe(raw.p2);
  });
});

describe('app-build-parity', () => {
  const SINGLES = 'smogtours-gen6ou-648453';
  const DOUBLES = 'smogtours-gen9doublesou-912045';

  const unpinned: string[] = [];
  const pinnedFetcher = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const path = url.replace(/^https:\/\/(data\.pkmn\.cc|pkmn\.github\.io\/smogon\/data)/, '').replace(/\/{2,}/g, '/');
    const key = join('test', 'e2e-feedback', 'fixtures', 'smogon', path.replace(/[^a-z0-9.]+/gi, '_'));
    if (!existsSync(`${key}.json`) && !existsSync(`${key}.404`)) unpinned.push(path);
    if (!existsSync(`${key}.json`)) {
      return { ok: false, status: 404, json: async () => { throw new Error('404'); } } as unknown as Response;
    }
    return { ok: true, status: 200, json: async () => JSON.parse(readFileSync(`${key}.json`, 'utf-8')) } as unknown as Response;
  }) as typeof fetch;

  type Fixture = ReplayData & { formatid: string };
  type Teams = { p1Team: PokemonSet[]; p2Team: PokemonSet[] };

  const fixture = (id: string) =>
    JSON.parse(readFileSync(join('test', 'e2e-feedback', 'fixtures', `${id}.json`), 'utf-8')) as Fixture;

  async function knowledgeFor(replay: Fixture) {
    const parsed = parseReplayLogWithObservations(replay.log);
    const seed = appTeamSeed(replay.log, parsed);
    const usageStats = await fetchSmogonUsageStats(replay.formatid, { fetcher: pinnedFetcher });
    const setAssumptions = await fetchSmogonSetAssumptions({
      formatId: replay.formatid, species: seed.species, fetcher: pinnedFetcher,
    });
    return { parsed, seed, usageStats, setAssumptions };
  }

  const evs = (set: PokemonSet) => `${set.evs.hp}/${set.evs.atk}/${set.evs.def}/${set.evs.spa}/${set.evs.spd}/${set.evs.spe}`;
  const line = (set: PokemonSet) =>
    `${set.species}|${set.item}|${set.ability}|${set.nature}|${evs(set)}|${[...set.moves].sort().join(',')}`;
  const rows = (teams: Teams) => [
    ...teams.p1Team.map(set => `p1:${line(set)}`), ...teams.p2Team.map(set => `p2:${line(set)}`),
  ];
  const nameOf = (row: string) => row.split('|')[0];

  function moved(left: string[], right: string[]): string[] {
    const a = new Map(left.map(row => [nameOf(row), row]));
    const b = new Map(right.map(row => [nameOf(row), row]));
    return [...new Set([...a.keys(), ...b.keys()])].filter(name => a.get(name) !== b.get(name)).sort();
  }

  const serialized = (spreads: Map<string, SpreadCandidate>) =>
    [...spreads.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, candidate]) => `${key} ${JSON.stringify(candidate)}`);

  const itemOf = (teams: Teams, side: 'p1' | 'p2', species: string) =>
    (side === 'p1' ? teams.p1Team : teams.p2Team).find(set => set.species === species)?.item;

  async function withRawBuild<T>(run: () => Promise<T>): Promise<T> {
    const before = process.env.EVAL_CALIBRATION_RAWBUILD;
    process.env.EVAL_CALIBRATION_RAWBUILD = '1';
    try {
      return await run();
    } finally {
      if (before === undefined) delete process.env.EVAL_CALIBRATION_RAWBUILD;
      else process.env.EVAL_CALIBRATION_RAWBUILD = before;
    }
  }

  const bankTeams = async (replay: Fixture, parsed: ReturnType<typeof parseReplayLogWithObservations>) => {
    const built = await bankTeamsFor({ log: replay.log, formatId: replay.formatid, parsed, fetcher: pinnedFetcher });
    expect(built.reason).toBeNull();
    return built.teams!;
  };

  describe('the bank builds the teams the app ships', () => {
    test('the bank helper and buildAppTeams agree on every set of 648453', async () => {
      const replay = fixture(SINGLES);
      const { parsed, seed, usageStats, setAssumptions } = await knowledgeFor(replay);
      const app = buildAppTeams(replay.log, seed, { usageStats, setAssumptions });
      expect(moved(rows(await bankTeams(replay, parsed)), rows(app))).toEqual([]);
      expect(unpinned).toEqual([]);
    }, 120_000);

    test('the retired build differs in the three known rows of 648453', async () => {
      const replay = fixture(SINGLES);
      const { parsed, seed, usageStats, setAssumptions } = await knowledgeFor(replay);
      const app = buildAppTeams(replay.log, seed, { usageStats, setAssumptions });
      const old = await withRawBuild(() => bankTeams(replay, parsed));
      expect(moved(rows(old), rows(app)))
        .toEqual(['p1:Tornadus-Therian', 'p2:Keldeo', 'p2:Landorus-Therian']);
      expect(itemOf(old, 'p2', 'Landorus-Therian')).toBe('Rocky Helmet');
      expect(itemOf(app, 'p2', 'Landorus-Therian')).toBe('Choice Scarf');
      expect(itemOf(app, 'p1', 'Volcanion')).not.toBe('Choice Scarf');
      expect(unpinned).toEqual([]);
    }, 120_000);

    test.each([SINGLES, DOUBLES])('buildAppTeams matches the app entry points on %s', async id => {
      const replay = fixture(id);
      const { seed, usageStats, setAssumptions } = await knowledgeFor(replay);
      // The enrich memo of useTeamKnowledge, settled: the lazy hidden-power resolver and the Smogon data are in.
      const hp = (side: 'p1' | 'p2') => (species: string) => resolveHiddenPowerType(
        seed.hpEvidence.filter(entry => entry.attackerSide === side), usageStats, species, logRules(replay.log));
      const { p1: effectiveP1Info, p2: effectiveP2Info } = enrichTeamInfos(seed.rawInfos, usageStats, setAssumptions,
        { p1: hp('p1'), p2: hp('p2') }, judgeItemsByDamage);
      const solved = await solveInWorker({
        log: replay.log, observations: seed.observations, speedOrders: seed.speedOrders,
        p1Info: effectiveP1Info, p2Info: effectiveP2Info, usageStats, setAssumptions,
      });
      const sources: TeamBuildSources = {
        teamText: '', effectiveP1Info, effectiveP2Info,
        usageStats: { stats: usageStats }, setAssumptions: { assumptions: setAssumptions },
        hpEvidence: seed.hpEvidence, getInferredSpreads: async () => solved,
      };

      const app = buildAppTeams(replay.log, seed, { usageStats, setAssumptions });
      expect(serialized(solved)).toEqual(serialized(app.inferredSpreads));
      expect(rows(await buildReplayTeams(replay, sources))).toEqual(rows(app));
    }, 120_000);

    test('the doubles fixture builds the same sets on all three paths', async () => {
      const replay = fixture(DOUBLES);
      const { parsed, seed, usageStats, setAssumptions } = await knowledgeFor(replay);
      const app = buildAppTeams(replay.log, seed, { usageStats, setAssumptions });
      expect(moved(rows(await bankTeams(replay, parsed)), rows(app))).toEqual([]);
      expect(moved(rows(await withRawBuild(() => bankTeams(replay, parsed))), rows(app))).toEqual([]);
      expect(unpinned).toEqual([]);
    }, 120_000);
  });

  async function solveInWorker(job: SolveSpreadsJob): Promise<Map<string, SpreadCandidate>> {
    let entries: [string, SpreadCandidate][] | null = null;
    let failure: string | null = null;
    await handleReplayJob({ type: 'solveSpreads', id: 1, job }, message => {
      if (message.type === 'solveSpreadsResult') entries = message.entries;
      if (message.type === 'replayError') failure = message.message;
    });
    if (failure) throw new Error(failure);
    return new Map(entries ?? []);
  }
});

describe('a species the usage files list under the forme its item makes', () => {
  const fetcher = (async (input: RequestInfo | URL) => {
    const file = (formeFiles as Record<string, unknown>)[String(input).replace('https://data.pkmn.cc/', '')];
    return new Response(JSON.stringify(file ?? {}), { status: file ? 200 : 404 });
  }) as typeof fetch;

  async function guessed(formatid: string, tier: string, gen: number, team: string[], played: string[] = []) {
    const doubles = tier.includes('VGC');
    const log = [
      `|gametype|${doubles ? 'doubles' : 'singles'}`, '|player|p1|A|', '|player|p2|B|', `|gen|${gen}`, `|tier|${tier}`, '|clearpoke',
      '|poke|p1|Blissey|', ...team.map(species => `|poke|p2|${species}|`), '|teampreview', '|start', '|switch|p1a: Blissey|Blissey|100/100',
      `|switch|p2a: ${team[0]}|${team[0]}|100/100`, ...(doubles ? [`|switch|p2b: ${team[1]}|${team[1]}|100/100`] : []), '|turn|1', ...played,
    ].join('\n');
    const usageStats = await fetchSmogonUsageStats(formatid, { fetcher });
    await loadReplayMods({ log, formatid });
    const app = buildAppTeams(log, appTeamSeed(log), { usageStats, setAssumptions: null });
    return Object.fromEntries(app.p2Team.map((set, index) => {
      const shown = app.p2Info.pokemon[index];
      expect([shown.item.value, shown.moves.map(move => move.name)]).toEqual([set.item, set.moves]);
      return [set.species, { item: set.item, ability: set.ability, moves: set.moves }];
    }));
  }

  test('doubles, Champions VGC: Salamence and Mawile hold their stone and enter with an ability of their own', async () => {
    const teamOf = (species: string) => guessed('gen9championsvgc2026regmc', '[Gen 9 Champions] VGC 2026 Reg M-C', 9, [species, 'Incineroar']);
    const built = { ...await teamOf('Mawile'), ...await teamOf('Salamence') };
    expect(built.Salamence).toEqual({ item: 'Salamencite', ability: 'Intimidate', moves: ['Protect', 'Hyper Voice', 'Tailwind', 'Draco Meteor'] });
    expect(built.Mawile).toEqual({ item: 'Mawilite', ability: 'Hyper Cutter', moves: ['Play Rough', 'Protect', 'Sucker Punch', 'Iron Head'] });
    expect(built.Incineroar.item).toBe('Sitrus Berry');
  });

  test.each([['a', 'Life Orb'], ['b', 'Life Orb'], ['c', 'Garchompite Z']])('doubles, Champions VGC Regulation M-%s: Garchomp holds %s', async (letter, item) => {
    const built = await guessed(`gen9championsvgc2026regm${letter}`, `[Gen 9 Champions] VGC 2026 Reg M-${letter.toUpperCase()}`, 9, ['Garchomp', 'Incineroar']);
    expect(built.Garchomp.item).toBe(item);
  });

  test('singles, Gen 6 Ubers: Groudon holds its orb, Kangaskhan its stone, Xerneas reads the file as it stands', async () => {
    const built = await guessed('gen6ubers', '[Gen 6] Ubers', 6, ['Xerneas', 'Groudon', 'Kangaskhan']);
    expect(built.Groudon).toEqual({ item: 'Red Orb', ability: 'Drought', moves: ['Precipice Blades', 'Stealth Rock', 'Stone Edge', 'Swords Dance'] });
    expect(built.Kangaskhan.item).toBe('Kangaskhanite');
    expect(built.Xerneas.item).toBe('Power Herb');
  });

  const moves = (species: string, move: string, turns: number[]) => turns.flatMap(turn => [`|move|p2a: ${species}|${move}|p1a: Blissey`, '|upkeep', `|turn|${turn + 1}`]);

  // 1 turn for 44 % and 73 % holders, 2 for 91 %, 3 for 98 %: share x 0.234 to the turns against the rest.
  test.each([
    ['singles, Gen 6 OU', 'gen6ou', '[Gen 6] OU', 6, ['Scizor', 'Garchomp'], 'Bullet Punch', 1, 'Scizorite', 'Choice Band'],
    ['singles, Champions OU', 'gen9championsou', '[Gen 9 Champions] OU', 9, ['Metagross'], 'Bullet Punch', 2, 'Metagrossite', 'Metal Coat'],
    ['doubles, Champions VGC', 'gen9championsvgc2026regmc', '[Gen 9 Champions] VGC 2026 Reg M-C', 9, ['Garchomp', 'Incineroar'], 'Dragon Claw', 1, 'Garchompite Z', 'Life Orb'],
    ['doubles, Champions VGC', 'gen9championsvgc2026regmc', '[Gen 9 Champions] VGC 2026 Reg M-C', 9, ['Salamence', 'Incineroar'], 'Hyper Voice', 3, 'Salamencite', 'Life Orb'],
  ])('%s: %s, %s, Gen %i, %j clicks %s on turn %i without a Mega Evolution and %s yields to %s', async (_, id, tier, gen, team, move, turn, stone, next) => {
    const itemAfter = async (...played: string[]) => (await guessed(id, tier, gen, team, played))[team[0]].item;
    const before = moves(team[0], move, [1, 2, 3].slice(0, turn - 1));
    expect(await itemAfter(...before)).toBe(stone);
    expect(await itemAfter(...before, `|move|p2a: ${team[0]}|${move}|p1a: Blissey|[from]lockedmove`)).toBe(stone);
    expect(await itemAfter(...before, ...moves(team[0], move, [turn]))).toBe(next);
    expect(await itemAfter(...moves(team[0], move, [1, 2, 3, 4]), `|-mega|p2a: ${team[0]}|${team[0]}|${stone}`)).toBe(stone);
  });

  test('singles, Gen 6 Ubers: a Groudon that entered without its Primal Reversion holds no orb', async () => {
    const built = await guessed('gen6ubers', '[Gen 6] Ubers', 6, ['Groudon', 'Xerneas']);
    expect(built.Groudon.item).toBe('Leftovers');
  });

  test('singles, Gen 6 OU: the Ubers file brings no stone the tier bans', async () => {
    const built = await guessed('gen6ou', '[Gen 6] OU', 6, ['Garchomp', 'Kangaskhan']);
    expect(built.Garchomp.item).toBe('Rocky Helmet');
    expect(built.Kangaskhan.item).toBe('');
  });

  test('doubles, Champions VGC: a body that showed another item reads its own entry, not the stone\'s', async () => {
    const stats = await fetchSmogonUsageStats('gen9championsvgc2026regmc', { fetcher });
    const top = (item: string) => getItemUsageStats('Garchomp', stats, item)?.moves.slice(0, 2).map(move => move.value);
    expect(top('Choice Scarf')).toEqual(['Dragon Claw', 'Rock Slide']);
    expect(top('Garchompite Z')).toEqual(['Protect', 'Power Gem']);
  });

  test.skipIf(!existsSync('.fit-corpus') || !existsSync('.smogon-cache'))('every usage file of the corpus: each forme an item makes counts for its species, and no stone the game bars', async () => {
    const saved = diskCachedSmogonFetcher();
    const formats = [...new Set(readdirSync('.fit-corpus').map(name => name.replace(/-\d.*$/, '')))].filter(id => /^(smogtours-)?gen\d/.test(id));
    const lost: string[] = [], barred: string[] = [];
    let counted = 0;
    for (const formatId of formats) {
      await loadReplayMods({ formatid: formatId });
      const dex = dexOf(formatRules(formatId));
      const id = formatId.replace(/^smogtours-/, '');
      const known = simFormats().get(/regma(bo3)?$/.test(id) ? 'gen9championsvgc2026regmb' : id);
      const validator = known.exists ? new TeamValidator(known) : null;
      const allows = (species: string, item: string) => {
        const base = validator?.dex.species.get(species);
        const megas = (validator?.dex.items.get(item).megaStone ?? {}) as Record<string, string>;
        const set = { name: species, species, item } as PokemonSet;
        return !validator || !base || (!validator.checkItem(set, validator.dex.items.get(item), {})
          && !validator.checkSpecies(set, base, validator.dex.species.get(megas[species] ?? species), {}));
      };
      const stats = await fetchSmogonUsageStats(formatId, { fetcher: saved });
      const raw = await saved(`https://data.pkmn.cc/stats/${stats?.format}.json`).then(answer => answer.json()) as { pokemon: Record<string, unknown> };
      for (const forme of Object.keys(raw.pokemon).map(name => dex.species.get(name))) {
        const stone = dex.items.get(forme.requiredItem);
        if (!stone.megaStone && !stone.isPrimalOrb) continue;
        const origins = battleOrigins(dex, forme).filter(origin => allows(origin, stone.name));
        if (origins.length === 0) continue;
        counted++;
        if (!origins.some(origin => getSpeciesUsageStats(origin, stats)?.items.some(row => row.value === stone.name))) lost.push(`${formatId}: ${forme.name}`);
      }
      for (const entry of Object.values(stats?.pokemon ?? {})) for (const item of entry.items) {
        const megas = dex.items.get(item.value).megaStone as Record<string, string> | undefined;
        if (megas?.[entry.species] && !allows(entry.species, item.value)) barred.push(`${formatId}: ${entry.species} @ ${item.value}`);
      }
    }
    expect(counted).toBeGreaterThan(300);
    expect(lost).toEqual([]);
    expect(barred).toEqual([]);
  }, 300_000);
});
