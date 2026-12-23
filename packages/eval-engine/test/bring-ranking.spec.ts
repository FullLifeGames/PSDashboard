import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';
import { Battle, Dex, Teams, type ID, type PokemonSet } from '@pkmn/sim';
import {
  buildTeamsFromReplay, formatEnforcesSleepClause, getBranchSimulatorFormat, getReplayBringCount, inferReplayFormatId,
  parseReplayLogWithObservations, replayBringList, replayRuleset, type ReplayData,
} from '@fulllifegames/replay-core';
import {
  BRING_WORLD_CAP, analyzeLeads, blendValues, bringRanking, bringRequestOf, bringSets, bringWorlds, loadSimMods, parseLeadSpecies,
  readBringSets, resolveTeraPreference, runOnRequestJob, searchPosition, serializePreviewPosition,
  type BringMeter, type BringRanking, type BringRankingRequest, type BringReading, type BringShare, type BringWorld, type EvalResult, type OnRequestMeter,
  type OnRequestStep, type StaticRuleset,
} from '../src/index';
import { solveMatrixGame } from '../src/rank';
import { createLocalExecutor } from '../src/search/position';
import { legalTeams, playableFormatIds } from './new-game-teams';

interface Game { log: string; worlds: BringWorld[]; ruleset: StaticRuleset; of: Record<'p1' | 'p2', BringRankingRequest> }

async function gameOf(path: string): Promise<Game> {
  const replay = JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf-8')) as ReplayData;
  await loadSimMods(inferReplayFormatId(replay));
  const format = getBranchSimulatorFormat(replay);
  const { snapshots, observations, speedOrders } = parseReplayLogWithObservations(replay.log);
  const { p1Team, p2Team } = buildTeamsFromReplay(replay.log, { observations, speedOrders });
  const worlds = bringWorlds(replayBringList(replay, snapshots), BRING_WORLD_CAP)!;
  const request = (side: 'p1' | 'p2') => bringRequestOf({
    side, count: getReplayBringCount(replay)!, format, teams: { p1: p1Team, p2: p2Team },
    tera: resolveTeraPreference('auto', inferReplayFormatId(replay), replay.log), sleepClause: formatEnforcesSleepClause(format),
  }, worlds)!;
  return { log: replay.log, worlds, ruleset: replayRuleset(replay), of: { p1: request('p1'), p2: request('p2') } };
}

const games = {} as Record<'vgc' | 'champions' | 'short' | 'singles', Game>;
beforeAll(async () => {
  games.vgc = await gameOf('./fixtures/gen9vgc2026regi-2630452654.json');
  games.champions = await gameOf('../../../test/e2e-feedback/fixtures/gen9championsvgc2026regmc-2695803506.json');
  games.short = await gameOf('./fixtures/gen9championsvgc2026regma-2625939941.json');
  games.singles = await gameOf('./fixtures/smogtours-gen9bssregi-986844.json');
});

const SIDES = ['p1', 'p2'] as const;
const wholeTeam = (request: BringRankingRequest) => bringSets(request.teams[request.side].length, request.count).map((_, set) => set);
const firstPass = (game: Game, side: 'p1' | 'p2', sets: number[]) => readBringSets(game.of[side], game.ruleset, { pass: 'first', sets });
const settingsOf = (game: Game) => ({
  depth: 1 as const, samples: 1 as const, mode: 'matrix' as const, tera: game.of.p1.tera, sleepClause: game.of.p1.sleepClause, ruleset: game.ruleset,
});
const previewOf = ({ of: { p1 }, worlds: [world] }: Game) => serializePreviewPosition(p1.format, p1.teams.p1, p1.teams.p2, world)!;

function leadSearchBeforeLookAheads(game: Game): EvalResult {
  const done = new Error('first partial');
  let first: EvalResult | undefined;
  try {
    searchPosition(previewOf(game), settingsOf(game), { onPartial: result => { first = result; throw done; } });
  } catch (error) {
    if (error !== done) throw error;
  }
  return first!;
}

describe('the sets of a bring list', () => {
  test.each([['a doubles four of six', 6, 4, 15], ['a singles three of six', 6, 3, 20], ['a team of four that brings three', 4, 3, 4]])(
    '%s: every set stands once', (_title, size, count, expected) => {
      const sets = bringSets(size, count);
      expect(sets).toHaveLength(expected);
      expect(new Set(sets.map(set => set.join())).size).toBe(expected);
      for (const set of sets) {
        expect(new Set(set).size).toBe(count);
        expect(set.every(index => index >= 0 && index < size)).toBe(true);
      }
    });

  test('every format with a bring count, singles and doubles: the simulator takes every set, and knows no other', async () => {
    await loadSimMods('gen9championsou');
    const wrong: string[] = [];
    const types = new Set<string>();
    for (const id of playableFormatIds()) {
      const format = Dex.formats.get(id);
      const count = Dex.formats.getRuleTable(format).pickedTeamSize;
      if (!count) continue;
      const teams = legalTeams(id);
      if ('problems' in teams) { wrong.push(`${id}: no legal team`); continue; }
      types.add(format.gameType);
      const battle = new Battle({ formatid: id as ID, p1: { name: 'p1', team: Teams.pack(teams.p1) }, p2: { name: 'p2', team: Teams.pack(teams.p2) } });
      const side = battle.sides[0];
      const choose = (indices: number[]): string | null => {
        side.clearChoice();
        if (!side.choose(`team ${indices.map(index => index + 1).join('')}`)) return null;
        return side.choice.actions.map(action => side.pokemon.indexOf(action.pokemon!)).sort((a, b) => a - b).join();
      };
      const listed = bringSets(teams.p1.length, count).map(set => set.join());
      for (const set of bringSets(teams.p1.length, count)) if (choose(set) !== set.join()) wrong.push(`${id}: ${set.join()} is refused`);
      const taken = new Set(teams.p1.flatMap((_, size) => bringSets(teams.p1.length, size + 1)).map(choose).filter(set => set !== null));
      if ([...taken].sort().join(' ') !== [...listed].sort().join(' ')) wrong.push(`${id}: the simulator takes ${taken.size} sets of ${listed.length}`);
    }
    expect(wrong).toEqual([]);
    expect([...types].sort()).toEqual(['doubles', 'singles']);
  }, 300_000);
});

describe('the first reading', () => {
  test.each(['vgc', 'champions', 'singles'] as const)('%s: the brought set reads the game value of the lead search, for both sides', async name => {
    const game = games[name];
    const today = leadSearchBeforeLookAheads(game).gameValue!;
    for (const side of SIDES) {
      const [brought] = await firstPass(game, side, game.of[side].always);
      expect(Math.abs(brought.value - (side === 'p1' ? today : -today)), side).toBeLessThan(1e-9);
    }
  }, 120_000);

  test.each(['vgc', 'champions', 'singles'] as const)('%s: every set reads the same from a shuffled party', async name => {
    const game = games[name];
    const request = game.of.p1;
    const shuffled = { ...request, teams: { ...request.teams, p1: [4, 1, 5, 0, 3, 2].map(index => request.teams.p1[index]) } };
    const sets = [0, 3, 7, 14];
    const sorted = (readings: BringReading[]) => new Map(readings.map(reading => [[...reading.bodies].sort().join(), reading.value]));
    const given = sorted(await readBringSets(request, game.ruleset, { pass: 'first', sets }));
    const other = sorted(await readBringSets(shuffled, game.ruleset, { pass: 'first', sets: wholeTeam(request) }));
    expect(given.size).toBe(4);
    for (const [bodies, value] of given) expect(other.get(bodies), bodies).toBe(value);
  }, 120_000);
});

describe('turn 1 played', () => {
  test('singles: the whole list stands on one share or four, in any order, under any party order, inside the cell ceiling', async () => {
    const { of: { p1: request }, ruleset } = games.singles;
    const meters = new Map<string, number>();
    const meter = ({ pass, done, total }: BringMeter) => { expect(done).toBeLessThanOrEqual(total); meters.set(pass, done); };
    const whole = await bringRanking(request, share => readBringSets(request, ruleset, share, undefined, meter));
    expect(whole.sets).toHaveLength(20);
    const ranked = whole.sets.filter(row => row.value !== undefined);
    expect(whole.sets.slice(0, ranked.length)).toEqual(ranked);
    expect(ranked.map(row => row.value)).toEqual(ranked.map(row => row.value!).sort((a, b) => b - a));
    expect(ranked.map(row => row.set)).toContain(request.always[0]);
    for (const row of ranked) {
      expect(row.lead).toHaveLength(1);
      expect(row.bodies).toEqual(expect.arrayContaining([...row.lead!, ...row.close!.flat()]));
    }
    expect(meters.get('first')).toBe(20 * 9);
    expect(meters.get('played')).toBe(ranked.length * 9);
    expect(meters.get('first')! + meters.get('played')!).toBeLessThanOrEqual(180 + 10 * 9);

    const inFour = (share: BringShare) => Promise.all([3, 1, 0, 2].map(part =>
      readBringSets(request, ruleset, { ...share, sets: [...share.sets].reverse().filter((_, index) => index % 4 === part) }))).then(parts => parts.flat());
    expect(await bringRanking(request, inFour)).toEqual(whole);

    const order = [4, 1, 5, 0, 3, 2];
    const team = order.map(index => request.teams.p1[index]);
    const broughtSet = bringSets(6, 3)[request.always[0]].map(index => order.indexOf(index)).sort((a, b) => a - b).join();
    const shuffled = { ...request, teams: { ...request.teams, p1: team }, always: [bringSets(6, 3).findIndex(set => set.join() === broughtSet)] };
    const named = (rows: typeof whole.sets) => rows.map(row => ({ ...row, set: 0, bodies: [...row.bodies].sort() }));
    expect(named((await bringRanking(shuffled, share => readBringSets(shuffled, ruleset, share))).sets)).toEqual(named(whole.sets));
  }, 300_000);

  test.each(['vgc', 'champions'] as const)('%s: the brought four name a lead pair and the pairs within one point, 36 cells', async name => {
    const { of: { p1: request }, ruleset } = games[name];
    const meters: BringMeter[] = [];
    const [reading] = await readBringSets(request, ruleset, { pass: 'played', sets: request.always }, undefined, meter => meters.push(meter));
    expect(reading.bodies).toHaveLength(4);
    expect(reading.lead).toHaveLength(2);
    expect(reading.bodies).toEqual(expect.arrayContaining([...reading.lead!, ...reading.close!.flat()]));
    expect(Math.abs(reading.value)).toBeLessThanOrEqual(1);
    expect(meters.map(meter => meter.done)).toEqual(Array.from({ length: 37 }, (_, done) => done));
    expect(meters.every(meter => meter.total === 36)).toBe(true);
  }, 300_000);

  test.each([['singles', 2], ['vgc', 3]] as const)('%s: bodies without a gender draw the same one under every party order', async (name, count) => {
    const { of: { p1: given }, ruleset } = games[name];
    const body = (species: string, gender: string): PokemonSet => ({
      ...given.teams.p1[0], name: species, species, item: '', ability: 'Rivalry', moves: ['Tackle'], gender,
    });
    const own = ['Haxorus', 'Luxray', 'Pyroar'].slice(0, count).map(species => body(species, ''));
    const foe = ['Snorlax', 'Blissey'].slice(0, count - 1).map(species => body(species, 'F'));
    const read = async (p1: PokemonSet[]) => {
      const request = { ...given, count, teams: { p1, p2: foe }, foe: [{ list: foe.map(entry => entry.species), guessed: 0, weight: 1 }], always: [0], tera: false };
      return (await readBringSets(request, ruleset, { pass: 'played', sets: [0] }))[0];
    };
    const [one, other] = [await read(own), await read([...own].reverse())];
    expect(other.value).toBe(one.value);
    expect([...other.lead!].sort()).toEqual([...one.lead!].sort());
  }, 120_000);
});

describe('turn 1 played with every action', () => {
  const body = (base: PokemonSet, name: string, item: string, moves: string[], teraType?: string): PokemonSet =>
    ({ ...base, name, species: name, item, ability: '', moves, gender: '', ...(teraType ? { teraType } : {}) });

  async function cellsOf(request: BringRankingRequest, ruleset: StaticRuleset, every: boolean): Promise<number> {
    const executor = createLocalExecutor(serializePreviewPosition(request.format, request.teams.p1, request.teams.p2)!, ruleset);
    const { p1, p2 } = await executor.choices(request.tera, undefined, request.sleepClause);
    const deepen = { depth: 1 as const, samples: 1 as const, mode: 'matrix' as const, prove: false, tera: request.tera, sleepClause: request.sleepClause, ruleset };
    const jobs = p1.flatMap((first, i) => p2.map((second, j) => ({
      i, j, p1Choice: first.choice, p2Choice: second.choice, samples: 1, plain: true, deepen, ...(every ? { everyAction: true } : {}),
    })));
    const values = p1.map(() => p2.map(() => 0));
    for (const cell of await executor.evalCells(jobs)) values[cell.i][cell.j] = cell.value;
    return solveMatrixGame(values).value;
  }

  test.each([
    ['Champions VGC, a Mega Evolution', 'champions', 'Charizardite Y', undefined],
    ['VGC, Terastallization', 'vgc', 'Charcoal', 'Fire'],
  ] as const)('%s: the list clicks it and reads higher than the same set that cannot, and not the short list of the verify round', async (_title, name, item, teraType) => {
    const { of: { p1: given }, ruleset } = games[name];
    const base = given.teams.p1[0];
    const ownWith = (held: string) => [body(base, 'Charizard', held, ['Heat Wave', 'Air Slash', 'Protect'], teraType), body(base, 'Incineroar', '', ['Flare Blitz', 'Protect'], 'Dark')];
    const own = ownWith(item);
    const foe = [body(base, 'Kingambit', '', ['Iron Head', 'Kowtow Cleave'], 'Dark'), body(base, 'Sinistcha', '', ['Matcha Gotcha', 'Shadow Ball'], 'Grass')];
    const request: BringRankingRequest = {
      ...given, count: 2, teams: { p1: own, p2: foe }, foe: [{ list: foe.map(entry => entry.name), guessed: 0, weight: 1 }], always: [0],
      ...(teraType ? { tera: true } : {}),
    };
    const [reading] = await readBringSets(request, ruleset, { pass: 'played', sets: [0] });
    const [short, every] = [await cellsOf(request, ruleset, false), await cellsOf(request, ruleset, true)];
    const without = await cellsOf({ ...request, tera: false, teams: { p1: ownWith(teraType ? item : ''), p2: foe } }, ruleset, true);
    expect(reading.value).toBe(every);
    expect(reading.value).not.toBe(short);
    expect(every).toBeGreaterThan(without);
  }, 300_000);
});

describe('the cut and the order', () => {
  const standIn = (request: BringRankingRequest, firstOf: (set: number) => number, playedOf: (set: number) => number, asked: BringShare[]) =>
    bringRanking(request, async share => {
      asked.push(share);
      return share.sets.map((set): BringReading => ({
        set, pass: share.pass, bodies: [`body ${String(set).padStart(2, '0')}`], value: (share.pass === 'first' ? firstOf : playedOf)(set),
        ...(share.pass === 'played' ? { lead: ['a'], close: [] } : {}),
      }));
    });

  test.each([['vgc', 15, 36], ['champions', 15, 36], ['singles', 20, 9]] as const)(
    '%s: a brought set that reads last still has a ranked row, below the sets that beat it', async (name, all, cells) => {
      const request = { ...games[name].of.p1, always: [all - 1] };
      const asked: BringShare[] = [];
      const ranking = await standIn(request, set => -set / 100, set => set / 100 - (set === all - 1 ? 1 : 0), asked);
      expect(asked.map(share => share.sets.length)).toEqual([all, 8]);
      expect(ranking.sets.map(row => row.set)).toEqual([6, 5, 4, 3, 2, 1, 0, all - 1, ...Array.from({ length: all - 8 }, (_, index) => index + 7)]);
      expect(ranking.sets.filter(row => row.value !== undefined)).toHaveLength(8);
      const ceiling = (all + 10) * cells;
      expect(asked.reduce((sum, share) => sum + share.sets.length, 0) * cells).toBeLessThanOrEqual(ceiling);
    });

  test('turn 1 streams: after the first pass the sets to play stand in its order, and each played set fills its row', async () => {
    const request = { ...games.vgc.of.p1, always: [14] };
    const read = async (share: BringShare, onReading: (reading: BringReading) => void = () => undefined) => share.sets.map(set => {
      const reading: BringReading = share.pass === 'first'
        ? { set, pass: 'first', bodies: [`body ${set}`], value: -set / 100 }
        : { set, pass: 'played', bodies: [`body ${set}`], value: set / 100, lead: ['a'], close: [] };
      onReading(reading);
      return reading;
    });
    const partials: BringRanking[] = [];
    const ranking = await bringRanking(request, read, partial => partials.push(partial));
    const order = [0, 1, 2, 3, 4, 5, 6, 14];
    expect(partials).toHaveLength(1 + order.length);
    expect(partials[0]).toMatchObject({ playing: 8, sets: [...order, 7, 8, 9, 10, 11, 12, 13].map(set => ({ set, first: -set / 100 })) });
    expect(partials[0].sets.every(row => row.value === undefined)).toBe(true);
    for (const [index, partial] of partials.slice(1).entries()) {
      expect(partial.sets.map(row => row.set)).toEqual(partials[0].sets.map(row => row.set));
      expect(partial.sets.map(row => row.value)).toEqual(partials[0].sets.map(row => (order.indexOf(row.set) <= index && order.includes(row.set) ? row.set / 100 : undefined)));
    }
    expect(ranking).toEqual(await bringRanking(request, share => read(share)));
    expect(ranking.playing).toBeUndefined();
    expect(ranking.sets.map(row => row.set)).toEqual([14, 6, 5, 4, 3, 2, 1, 0, 7, 8, 9, 10, 11, 12, 13]);
  });

  test('equal readings fall to the names, and more possible sets than the cut holds are not played', async () => {
    const asked: BringShare[] = [];
    const ranking = await standIn({ ...games.short.of.p1, always: [14, 13, 12, 11] }, () => 0, () => 0, asked);
    expect(asked[1].sets).toEqual([0, 1, 2, 3, 4, 5, 6, 14, 13, 12]);
    expect(ranking.sets.map(row => row.set)).toEqual([0, 1, 2, 3, 4, 5, 6, 12, 13, 14, 7, 8, 9, 10, 11]);
  });
});

describe('a side the log shows short', () => {
  test('Champions VGC, three of four fielded: its own sets are the three that hold them, one opposing list', () => {
    const { of: { p1 }, worlds } = games.short;
    expect(worlds.map(world => world.guessed)).toEqual([{ p1: 1, p2: 0 }, { p1: 1, p2: 0 }, { p1: 1, p2: 0 }]);
    const fielded = worlds[0].p1.slice(0, 3);
    expect(p1.always).toHaveLength(3);
    for (const set of p1.always) {
      expect(bringSets(6, 4)[set].map(index => p1.teams.p1[index].species)).toEqual(expect.arrayContaining(fielded));
    }
    expect(p1.foe).toHaveLength(1);
    expect(p1.foe[0].weight).toBeCloseTo(1, 12);
  });

  test('Champions VGC, the other side: a set reads the weighted mean of the three opposing lists', async () => {
    const { of: { p2 }, ruleset } = games.short;
    expect(p2.always).toHaveLength(1);
    expect(p2.foe).toHaveLength(3);
    const weighted = { ...p2, foe: p2.foe.map((foe, index) => ({ ...foe, weight: [0.5, 0.3, 0.2][index] })) };
    const read = async (request: BringRankingRequest) => (await readBringSets(request, ruleset, { pass: 'first', sets: p2.always }))[0].value;
    const alone = await Promise.all(weighted.foe.map(foe => read({ ...weighted, foe: [foe] })));
    expect(new Set(alone).size).toBeGreaterThan(1);
    expect(await read(weighted)).toBe(blendValues(alone, [0.5, 0.3, 0.2]));
  }, 120_000);

  test('no request where every body comes, or where a list names no set of its team', () => {
    for (const name of ['vgc', 'champions', 'singles'] as const) {
      const { of: { p1 }, worlds } = games[name];
      expect(bringRequestOf(p1, worlds)).not.toBeNull();
      expect(bringRequestOf({ ...p1, teams: { ...p1.teams, p1: p1.teams.p1.slice(0, p1.count) } }, worlds)).toBeNull();
      expect(bringRequestOf(p1, [{ ...worlds[0], p2: ['Missingno.', ...worlds[0].p2.slice(1)] }])).toBeNull();
    }
  });

  test('two bodies of one base species: the set holds the one the list names', () => {
    const { of: { p1 }, worlds } = games.vgc;
    const forme = (name: string, species: string): PokemonSet => ({ ...p1.teams.p1[0], name, species });
    const p1Team = [forme('Rotom-Wash', 'Rotom-Wash'), forme('Rotom-Heat', 'Rotom-Heat'), ...p1.teams.p1.slice(2)];
    const list = ['Rotom-Heat', ...p1.teams.p1.slice(2, 5).map(body => body.name)];
    const request = bringRequestOf({ ...p1, teams: { ...p1.teams, p1: p1Team } }, [{ ...worlds[0], p1: list }])!;
    expect(bringSets(6, 4)[request.always[0]]).toEqual([1, 2, 3, 4]);
  });
});

describe('the on-request job', () => {
  test('singles and VGC: the job reads a share, streams each set and its cells, and leaves the lead search as it was', async () => {
    for (const name of ['singles', 'vgc'] as const) {
      const game = games[name];
      const request = game.of.p2;
      const share: BringShare = { pass: 'first', sets: [0, request.always[0]] };
      const leadsOf = (result: EvalResult) => JSON.stringify([result, analyzeLeads(result, parseLeadSpecies(game.log))]);
      const before = leadsOf(leadSearchBeforeLookAheads(game));
      const steps: OnRequestStep[] = [];
      const meters: OnRequestMeter[] = [];
      const result = await runOnRequestJob('', game.ruleset, { kind: 'bringRanking', request, share }, step => steps.push(step), meter => meters.push(meter));
      expect(result).toEqual({ kind: 'bringRanking', readings: await readBringSets(request, game.ruleset, share) });
      expect(steps.map(step => step.kind === 'bringRanking' && step.step)).toEqual(result.kind === 'bringRanking' && result.readings);
      const cells = name === 'singles' ? 9 : 36;
      expect(meters.at(-1)).toEqual({ kind: 'bringRanking', meter: { pass: 'first', done: 2 * cells, total: 2 * cells } });
      expect(leadsOf(leadSearchBeforeLookAheads(game))).toBe(before);
    }
  }, 120_000);
});
