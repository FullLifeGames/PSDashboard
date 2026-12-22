import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { Battle, Teams, type PokemonSet } from '@pkmn/sim';
import { parseReplayLogWithObservations, type ReplayData } from '@fulllifegames/replay-core';
import { bankTeamsFor } from './bank-build';
import { FIXTURES } from './forced-reconstruction-support';
import { checkBuiltSets, loggedBodies, ownerOf, type Gap } from './logged-moves';
import { CORPUS_FULL } from './corpus-sample';
import { diskCachedSmogonFetcher } from './smogon-fetch-cache';
import games from './fixtures/logged-move-corpus-ids.json';

// Local: the games of `fixtures/logged-move-corpus-ids.json` skip without `.fit-corpus`; the twelve fixtures run in CI.

const pinnedFetcher = (async (input: string | URL | Request) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const path = url.replace(/^https:\/\/(data\.pkmn\.cc|pkmn\.github\.io\/smogon\/data)/, '').replace(/\/{2,}/g, '/');
  const key = join('test', 'e2e-feedback', 'fixtures', 'smogon', path.replace(/[^a-z0-9.]+/gi, '_'));
  if (!existsSync(`${key}.json`)) return { ok: false, status: 404, json: async () => { throw new Error('404'); } } as unknown as Response;
  return { ok: true, status: 200, json: async () => JSON.parse(readFileSync(`${key}.json`, 'utf-8')) } as unknown as Response;
}) as typeof fetch;
const noData = (async () => ({ ok: false, status: 404, json: async () => { throw new Error('404'); } }) as unknown as Response) as typeof fetch;

type Path = 'bare' | 'bank' | 'nodata';
const PATHS: Path[] = ['bare', 'bank', 'nodata'];
const FAMILY = (formatid: string) => /championsvgc/.test(formatid) ? 'Champions VGC' : /champions/.test(formatid) ? 'Champions OU'
  : /vgc/.test(formatid) ? 'VGC SV' : /doubles/.test(formatid) ? 'Doubles OU' : 'singles';
const TYPE = (formatid: string) => /vgc/.test(formatid) ? 'vgc' : /doubles/.test(formatid) ? 'doubles' : 'singles';

type Replay = ReplayData & { formatid?: string };
interface Found { game: string; family: string; type: string; path: Path; gap: Gap & { owner: ReturnType<typeof ownerOf> } }
const found: Found[] = [];
const totals = { games: 0, bodies: 0, moves: 0, held: 0 };

async function teamsOf(replay: Replay, id: string, path: Path, fetcher: typeof fetch): Promise<{ p1Team: PokemonSet[]; p2Team: PokemonSet[] }> {
  const parsed = parseReplayLogWithObservations(replay.log);
  const formatId = replay.formatid ?? id;
  const built = await bankTeamsFor({ log: replay.log, formatId, parsed, fetcher: path === 'bare' ? undefined : path === 'nodata' ? noData : fetcher });
  if (!built.teams) throw new Error(`${id} (${path}): no teams (${built.reason})`);
  return built.teams;
}

async function sweepGame(id: string, file: string, fetcher: typeof fetch) {
  const replay = JSON.parse(readFileSync(file, 'utf-8')) as Replay;
  const formatid = replay.formatid ?? id;
  const unowned: string[] = [];
  for (const path of PATHS) {
    const check = checkBuiltSets(replay.log, await teamsOf(replay, id, path, fetcher));
    if (path === 'bank') Object.assign(totals, { games: totals.games + 1, bodies: totals.bodies + check.bodies, moves: totals.moves + check.moves, held: totals.held + check.held });
    for (const body of check.unmatched) unowned.push(`${path}: no set for ${body}`);
    for (const gap of check.gaps) {
      const owner = ownerOf(gap);
      found.push({ game: id, family: FAMILY(formatid), type: TYPE(formatid), path, gap: { ...gap, owner } });
      if (!owner) unowned.push(`${path}: ${gap.side} ${gap.species} lacks ${gap.move} (${gap.via.join(', ')})`);
    }
  }
  expect(unowned, `${id}: logged moves the built sets lack, with no issue that owns them`).toEqual([]);
}

const corpusFile = (id: string) => join('.fit-corpus', `${id}.json`);
const hasCorpus = existsSync('.fit-corpus');
const fixtureFile = (id: string) => join('test', 'e2e-feedback', 'fixtures', `${id}.json`);
const corpusIds = [...games.core, ...(CORPUS_FULL ? games.full : [])];
const byFamily = (ids: string[], file: (id: string) => string) => {
  const groups = new Map<string, string[]>();
  for (const id of ids) {
    const formatid = (JSON.parse(readFileSync(file(id), 'utf-8')) as Replay).formatid ?? id;
    const key = `${FAMILY(formatid)} (${TYPE(formatid)})`;
    groups.set(key, [...(groups.get(key) ?? []), id]);
  }
  return groups;
};
const corpusPlayed = hasCorpus ? corpusIds.filter(id => existsSync(corpusFile(id))) : [];

describe('the oracle reads the log', () => {
  const log = [
    '|gen|9', '|switch|p1a: Ditto|Ditto|100/100', '|switch|p2a: Dragonite|Dragonite, M|100/100', '|switch|p2b: Primarina|Primarina, F|100/100',
    '|move|p2a: Dragonite|Extreme Speed|p1a: Ditto', '|-transform|p1a: Ditto|p2a: Dragonite', '|move|p1a: Ditto|Outrage|p2a: Dragonite',
    '|move|p1a: Ditto|Outrage|p2a: Dragonite|[from]lockedmove', '|move|p2a: Dragonite|Struggle|p1a: Ditto',
    '|move|p2b: Primarina|Water Pledge|p1a: Ditto|[from] move: Grass Pledge', '|move|p2b: Primarina|Moonblast|p1a: Ditto|[from]Magic Coat',
    '|move|p2b: Primarina|Surf|p1a: Ditto|[from] move: Sleep Talk', '|move|p2b: Primarina|Dazzling Gleam|p1a: Ditto|[from]ability: Dancer',
    '|cant|p2b: Primarina|Disable|Hyper Voice',
  ].join('\n');
  const bodies = loggedBodies(log);
  const movesOf = (key: string) => [...(bodies.get(key)?.moves.keys() ?? [])];

  test('a transformed body books to the body it copied, and Struggle, lockedmove, Magic Coat and an ability books nothing', () => {
    expect(movesOf('p2|Dragonite')).toEqual(['Extreme Speed', 'Outrage']);
    expect(bodies.get('p2|Dragonite')?.moves.get('Outrage')).toEqual(new Set(['transform']));
    expect(movesOf('p1|Ditto')).toEqual([]);
  });
  test('a Pledge combination books the shown move, Sleep Talk the shown move, a cant line the move it names', () => {
    expect(movesOf('p2|Primarina')).toEqual(['Water Pledge', 'Surf', 'Hyper Voice']);
    expect(bodies.get('p2|Primarina')?.moves.get('Water Pledge')).toEqual(new Set(['from-move']));
  });
  test('a blocker\'s cant line books nothing (the move is the foe\'s), and bodies that share a nickname stay apart', () => {
    const more = loggedBodies([
      '|gen|9', '|switch|p1a: Farigiraf|Farigiraf, M|100/100', '|switch|p2a: ???|Snorlax, M|100/100', '|move|p2a: ???|Fake Out|p1a: Farigiraf',
      '|cant|p1a: Farigiraf|ability: Armor Tail|Fake Out|[of] p2a: ???', '|switch|p2a: ???|Gengar, M|100/100', '|move|p2a: ???|Shadow Ball|p1a: Farigiraf',
      '|switch|p2a: ???|Snorlax, M|100/100', '|move|p2a: ???|Body Slam|p1a: Farigiraf',
    ].join('\n'));
    expect([...more.get('p1|Farigiraf')!.moves.keys()]).toEqual([]);
    expect([...more.get('p2|???|snorlax')!.moves.keys()]).toEqual(['Fake Out', 'Body Slam']);
    expect([...more.get('p2|???|gengar')!.moves.keys()]).toEqual(['Shadow Ball']);
  });
  test('a disguised body books to the name its replace line shows, from its switch line on and across a swap; the real body keeps its own', () => {
    const worn = loggedBodies([
      '|gen|9', '|switch|p1a: Absol|Absol, M|100/100', '|switch|p1b: Rotom|Rotom-Wash|100/100', '|move|p1a: Absol|Hyper Voice|p2a: B', '|swap|p1a: Absol|1|[from] move: Ally Switch',
      '|move|p1b: Absol|Substitute|p1b: Absol', '|replace|p1b: Zoroark|Zoroark-Hisui, M', '|move|p1b: Zoroark|Bitter Malice|p2a: B',
      '|switch|p1b: Absol|Absol, M|100/100', '|move|p1b: Absol|Sucker Punch|p2a: B', '|move|p1a: Rotom|Hydro Pump|p2a: B',
    ].join('\n'));
    expect(Object.fromEntries([...worn].map(([key, body]) => [key, [...body.species, ...body.moves.keys()]]))).toEqual({
      'p1|Zoroark': ['Zoroark-Hisui', 'Hyper Voice', 'Substitute', 'Bitter Malice'],
      'p1|Rotom': ['Rotom-Wash', 'Hydro Pump'],
      'p1|Absol': ['Absol', 'Sucker Punch'],
    });
  });
  test('a built set that lacks a logged move is a gap; Hidden Power answers by its slot', () => {
    const set = (species: string, moves: string[]) => ({ name: species, species, moves }) as PokemonSet;
    const team = { p1Team: [set('Ditto', ['Transform'])], p2Team: [set('Dragonite', ['Extreme Speed', 'Hidden Power Fire']), set('Primarina', ['Water Pledge', 'Surf'])] };
    const check = checkBuiltSets(log, team);
    expect(check.gaps.map(gap => `${gap.species}:${gap.move}`).sort()).toEqual(['Dragonite:Outrage', 'Primarina:Hyper Voice']);
    expect(ownerOf(check.gaps.find(gap => gap.species === 'Dragonite')!)).toBe('#139');
    expect(checkBuiltSets('|gen|7\n|switch|p1a: A|Zoroark|100/100\n|move|p1a: A|Hidden Power|p2a: B', { p1Team: [set('Zoroark', ['Hidden Power Ice'])], p2Team: [] }).gaps).toEqual([]);
  });
});

describe('the crowned formes swap Iron Head for their own move when the battle starts (the simulator, not our code)', () => {
  const slotsAfterStart = (species: string, item: string): string[] => {
    const team = [{ name: species, species, item, ability: 'Intrepid Sword', moves: ['Iron Head', 'Protect'], evs: {}, ivs: {}, nature: 'Adamant', gender: '' }];
    const battle = new Battle({ formatid: 'gen9customgame' as never, seed: [1, 2, 3, 4], p1: { name: 'A', team: Teams.pack(team as PokemonSet[]) }, p2: { name: 'B', team: Teams.pack(team as PokemonSet[]) } });
    if (battle.sides[0].requestState === 'teampreview') { battle.choose('p1', 'default'); battle.choose('p2', 'default'); }
    return battle.sides[0].pokemon[0].moveSlots.map(slot => slot.move);
  };
  test.each([['Zacian', 'Rusted Sword', 'Behemoth Blade'], ['Zamazenta', 'Rusted Shield', 'Behemoth Bash']])('%s with %s plays %s in the slot of Iron Head', (species, item, move) => {
    expect(slotsAfterStart(species, item)).toEqual([move, 'Protect']);
  });
  test('a logged Behemoth move books as the body\'s own, and a set that kept Iron Head is a gap of nobody\'s owner', () => {
    const log = '|gen|9\n|switch|p1a: Zacian|Zacian-Crowned|100/100\n|move|p1a: Zacian|Behemoth Blade|p2a: B';
    const set = (moves: string[]) => ({ p1Team: [{ name: 'Zacian', species: 'Zacian-Crowned', moves } as PokemonSet], p2Team: [] });
    expect(checkBuiltSets(log, set(['Behemoth Blade'])).gaps).toEqual([]);
    expect(checkBuiltSets(log, set(['Iron Head'])).gaps.map(ownerOf)).toEqual([null]);
  });
});

describe('the feedback fixtures hold every logged move on every build path', () => {
  for (const [group, ids] of byFamily(FIXTURES.map(fixture => fixture.id), fixtureFile)) {
    describe(group, () => {
      for (const id of ids) test(id, () => sweepGame(id, fixtureFile(id), pinnedFetcher), 600_000);
    });
  }
});

describe.skipIf(!hasCorpus)('the corpus games hold every logged move on every build path', () => {
  const rows = hasCorpus ? byFamily(corpusPlayed, corpusFile) : new Map<string, string[]>();
  for (const [group, ids] of rows) {
    describe(group, () => {
      for (const id of ids) test(id, () => sweepGame(id, corpusFile(id), diskCachedSmogonFetcher()), 600_000);
    });
  }
});

const gapsOf = (owner: string) => found.filter(row => row.gap.owner === owner).map(row => `${row.type} ${row.family} ${row.game} (${row.path}): ${row.gap.side} ${row.gap.species} lacks ${row.gap.move}`);

describe.skipIf(!hasCorpus)('no gap is left of a kind the inference once booked wrong', () => {
  test('no gap is left of a Pledge combination that books the partner\'s Pledge', () => expect(gapsOf('#140')).toEqual([]));
  test('no gap is left of a transformed body\'s move that books to the body it copied', () => expect(gapsOf('#139')).toEqual([]));
  test('bodies that share a nickname ("???" for four species of one side) book to the body in the slot', () => expect(gapsOf('shared-nickname')).toEqual([]));
  test('a disguised body\'s moves book on the holder of the disguise', () => expect(gapsOf('#141')).toEqual([]));
  test('the sweep counted its games and moves', () => {
    expect(totals.games).toBe(FIXTURES.length + corpusPlayed.length);
    expect(totals.held).toBeLessThanOrEqual(totals.moves);
  });
});
