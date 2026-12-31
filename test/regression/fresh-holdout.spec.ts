import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  FAMILIES, FRESH_FORMATS, appendFamily, bandFromRatings, checkReplay, describeDraw, drawCandidates, eligibleRows, fetchListingByDate,
  idsIn, knownIds, pairKey, parseFormats, takeChecked,
} from '../../scripts/fresh-holdout.mjs';


type Row = { id: string; format: string; rating: number | null; players: string[] };
const row = (format: string, n: number, rating: number | null, p1: string, p2: string): Row => ({
  id: `${format}-${n}`, format, rating, players: [p1, p2],
});
const A = 'gen9vgc2026regi';
const B = 'gen9vgc2026regf';
const NO_KNOWN = new Set<string>();
const options = { minRating: 1500 };
const ids = (games: { id: string }[]) => games.map(game => game.id);

describe('the rows that can enter', () => {
  test('another server, a tournament, an unrated game and a game under the floor never enter', () => {
    const listing = [
      row(A, 1, 1800, 'a', 'b'),
      { ...row(A, 2, 1800, 'c', 'd'), id: `dawn-${A}-2` },
      { ...row(A, 3, 1800, 'e', 'f'), id: `smogtours-${A}-3` },
      { ...row(A, 4, 1800, 'g', 'h'), id: `china-${A}-4` },
      row(A, 5, null, 'i', 'j'),
      row(A, 6, 0, 'k', 'l'),
      row(A, 7, 1499, 'm', 'n'),
      row(A, 8, 1500, 'o', 'p'),
      row(B, 9, 1800, 'q', 'r'),
    ];
    expect(ids(eligibleRows(listing, NO_KNOWN, { ...options, format: A }))).toEqual([`${A}-1`, `${A}-8`]);
  });

  test('a private replay never enters', () => {
    const listing = [{ ...row(A, 1, 1800, 'a', 'b'), private: 1 }, { ...row(A, 2, 1800, 'c', 'd'), password: 'x' }, { ...row(A, 3, 1800, 'e', 'f'), private: 0 }];
    expect(ids(eligibleRows(listing, NO_KNOWN, { ...options, format: A }))).toEqual([`${A}-3`]);
  });

  test('an id that a known set holds never enters, and a repeated row counts once', () => {
    const listing = [row(B, 10, 1700, 'a', 'b'), row(B, 11, 1650, 'c', 'd'), row(B, 11, 1650, 'c', 'd')];
    expect(ids(eligibleRows(listing, new Set([`${B}-10`]), { ...options, format: B }))).toEqual([`${B}-11`]);
  });

  test('ids of every format are read from text the way the known set needs them', () => {
    const text = 'see gen9vgc2026regi-2630685175, smogtours-gen9vgc2025regh-123456 and gen9ou-1234567 plus dawn-gen9vgc2024regg-9999999, gen9championsou-2693233309, gen4ou-12.';
    expect(idsIn(text).sort()).toEqual([
      'dawn-gen9vgc2024regg-9999999', 'gen9championsou-2693233309', 'gen9ou-1234567', 'gen9vgc2024regg-9999999', 'gen9vgc2025regh-123456',
      'gen9vgc2026regi-2630685175', 'smogtours-gen9vgc2025regh-123456',
    ]);
  });

  test('a band keeps the games between its two ends, and the newest order follows the upload time', () => {
    const listing = [
      { ...row(A, 1, 1400, 'a', 'b'), uploadtime: 50 }, { ...row(A, 2, 1500, 'c', 'd'), uploadtime: 40 },
      { ...row(A, 3, 1650, 'e', 'f'), uploadtime: 10 }, { ...row(A, 4, 1700, 'g', 'h'), uploadtime: 30 },
      { ...row(A, 5, 1701, 'i', 'j'), uploadtime: 60 },
    ];
    expect(ids(eligibleRows(listing, NO_KNOWN, { format: A, minRating: 1500, maxRating: 1700 }))).toEqual([`${A}-4`, `${A}-3`, `${A}-2`]);
    expect(ids(eligibleRows(listing, NO_KNOWN, { format: A, minRating: 1500, maxRating: 1700, order: 'newest' }))).toEqual([`${A}-2`, `${A}-4`, `${A}-3`]);
  });

  test('the spread order follows the hash of the id, whatever the listing order and the ratings', () => {
    const listing = [1, 2, 3, 4, 5].map(n => ({ ...row(A, n, 1500 + n, 'a' + n, 'b' + n), uploadtime: n }));
    const rank = (id: string) => createHash('sha256').update(id).digest('hex');
    const expected = ids(listing).sort((a, b) => (rank(a) < rank(b) ? -1 : 1));
    expect(ids(eligibleRows(listing, NO_KNOWN, { format: A, order: 'spread' }))).toEqual(expected);
    expect(ids(eligibleRows([...listing].reverse(), NO_KNOWN, { format: A, order: 'spread' }))).toEqual(expected);
  });

  test('the band of a family is read from the rated games of its corpus: fifth to ninety-fifth percentile', () => {
    const ratings = [null, 0, ...Array.from({ length: 101 }, (_, i) => 1400 + i)];
    expect(bandFromRatings(ratings)).toEqual({ min: 1405, max: 1495 });
    expect(bandFromRatings([0, null])).toBeNull();
  });
});

describe('the known ids', () => {
  test('the fit corpus, the corpus manifest, every holdout set (in service or spent) and the notes all count, whatever the format', () => {
    const root = mkdtempSync(join(tmpdir(), 'known-ids-'));
    try {
      mkdirSync(join(root, '.fit-corpus'));
      mkdirSync(join(root, 'docs'));
      mkdirSync(join(root, 'test/regression/fixtures'), { recursive: true });
      writeFileSync(join(root, '.fit-corpus', 'gen9doublesou-1000001.json'), '{}');
      writeFileSync(join(root, 'test/regression/fixtures/fit-corpus-manifest.json'), JSON.stringify({ replays: [{ id: 'gen9championsou-1000002' }] }));
      writeFileSync(join(root, 'test/regression/fixtures/fit-holdout-manifest.json'), JSON.stringify({ sets: [{ key: 'k', family: 'old', ids: ['gen9ou-1000003'] }] }));
      writeFileSync(join(root, 'docs', 'note.md'), 'a bank row gen9championsvgc2026regmd-1000004 and dawn-gen9ou-1000005');
      writeFileSync(join(root, 'saved-list.txt'), 'gen9ou-1000007\n\ngen9ou-1000008\n');
      writeFileSync(join(root, 'docs', 'dump.json'), `${' '.repeat(2 << 20)} gen9ou-1000006`);
      expect([...knownIds(root, { tracked: false, lists: [join(root, 'saved-list.txt')] })].sort()).toEqual([
        'dawn-gen9ou-1000005', 'gen9championsou-1000002', 'gen9championsvgc2026regmd-1000004', 'gen9doublesou-1000001', 'gen9ou-1000003', 'gen9ou-1000005', 'gen9ou-1000007', 'gen9ou-1000008',
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('the draw', () => {
  const quotas = [{ format: A, quota: 2 }, { format: B, quota: 2 }];
  const take = (listing: Row[], known = NO_KNOWN, check: (game: { id: string }) => boolean = () => true) =>
    takeChecked(drawCandidates(listing, known, { ...options, formats: quotas }), check);

  test('one game per player pair: the higher rating enters, in one format and across two', async () => {
    const listing = [
      row(A, 1, 1700, 'x', 'y'), row(A, 2, 1800, 'y', 'x'), row(A, 3, 1600, 'p', 'q'),
      row(B, 4, 1900, 'x', 'y'), row(B, 5, 1550, 'r', 's'),
    ];
    const drawn = await take(listing);
    expect(Object.fromEntries(drawn.map(entry => [entry.format, ids(entry.games)]))).toEqual({
      [A]: [`${A}-2`, `${A}-3`],
      [B]: [`${B}-5`],
    });
    expect(pairKey(['Y', 'x'])).toBe(pairKey(['x', 'y!']));
  });

  test('the quota of a format holds, and a failed check takes the next game in rating order', async () => {
    const listing = [
      row(A, 1, 1900, 'a1', 'a2'), row(A, 2, 1800, 'b1', 'b2'), row(A, 3, 1700, 'c1', 'c2'), row(A, 4, 1600, 'd1', 'd2'),
      row(B, 5, 1800, 'e1', 'e2'),
    ];
    expect(ids((await take(listing))[0].games)).toEqual([`${A}-1`, `${A}-2`]);
    const checked = await take(listing, NO_KNOWN, (game: { id: string }) => game.id !== `${A}-2`);
    expect(ids(checked[0].games)).toEqual([`${A}-1`, `${A}-3`]);
    expect(checked[0]).toMatchObject({ rejected: 1, short: 0 });
    expect(checked[1]).toMatchObject({ short: 1 });
  });

  test('a pair whose game failed its check stays free for its next game', async () => {
    const listing = [row(A, 1, 1900, 'p', 'q'), row(A, 2, 1800, 'p', 'q')];
    const drawn = await takeChecked(
      drawCandidates(listing, NO_KNOWN, { ...options, formats: [{ format: A, quota: 1 }] }),
      (game: { id: string }) => game.id !== `${A}-1`,
    );
    expect(ids(drawn[0].games)).toEqual([`${A}-2`]);
  });

  test('an account takes part in at most the cap of games over the whole draw', async () => {
    const listing = [
      row(A, 1, 1900, 'bot', 'a'), row(A, 2, 1800, 'bot', 'b'), row(A, 3, 1700, 'bot', 'c'), row(A, 4, 1600, 'd', 'e'), row(B, 5, 1550, 'f', 'bot'),
    ];
    const drawn = await takeChecked(
      drawCandidates(listing, NO_KNOWN, { ...options, formats: [{ format: A, quota: 9 }, { format: B, quota: 9 }] }),
      () => true,
      { maxPerAccount: 2 },
    );
    expect(drawn.map(entry => ids(entry.games))).toEqual([[`${A}-1`, `${A}-2`, `${A}-4`], []]);
    expect(drawn[0]).toMatchObject({ skippedAccounts: 1 });
  });

  test('the order of the listing never changes the draw', async () => {
    const listing: Row[] = [];
    for (let n = 1; n <= 24; n++) listing.push(row(n % 2 ? A : B, n, 1500 + ((n * 37) % 11) * 20, `p${n % 7}`, `q${n % 5}`));
    listing.push(row(A, 3, 1500 + ((3 * 37) % 11) * 20, 'p3', 'q3'));
    const base = JSON.stringify(await take(listing));
    let state = 12345;
    const shuffled = (): Row[] => {
      const copy = [...listing];
      for (let i = copy.length - 1; i > 0; i--) {
        state = (Math.imul(state, 1103515245) + 12345) >>> 0;
        const j = state % (i + 1);
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy;
    };
    for (let run = 0; run < 5; run++) expect(JSON.stringify(await take(shuffled()))).toBe(base);
  });

  test('a replay passes with a winner among its players, six turns and a rating at the floor', () => {
    const log = (turns: number, win = '|win|Ann') => `|player|p1|Ann\n${Array.from({ length: turns }, (_, i) => `|turn|${i + 1}`).join('\n')}\n${win}`;
    const good = { players: ['Ann', 'Bob'], rating: 1650, log: log(6) };
    expect(checkReplay(good, { minTurns: 6, minRating: 1500 })).toBe(true);
    expect(checkReplay({ ...good, log: log(5) }, { minTurns: 6, minRating: 1500 })).toBe(false);
    expect(checkReplay({ ...good, log: log(6, '|win|Zed') }, { minTurns: 6, minRating: 1500 })).toBe(false);
    expect(checkReplay({ ...good, log: log(6, '') }, { minTurns: 6, minRating: 1500 })).toBe(false);
    expect(checkReplay({ ...good, rating: 1499 }, { minTurns: 6, minRating: 1500 })).toBe(false);
    expect(checkReplay({ ...good, rating: null }, { minTurns: 6, minRating: 1500 })).toBe(false);
  });
});

describe('the format table', () => {
  test('seven formats of the old holdout at three times its size, and regj apart', () => {
    expect(Object.fromEntries(FRESH_FORMATS.map((entry: { format: string; quota: number }) => [entry.format, entry.quota]))).toEqual({
      gen9vgc2026regi: 264, gen9vgc2026regf: 195, gen9vgc2025regi: 156, gen9vgc2025regh: 108,
      gen9vgc2024regg: 165, gen9vgc2024regh: 171, gen9vgc2025regg: 186, gen9vgc2025regj: 165,
    });
    expect(FRESH_FORMATS.slice(0, 7).reduce((sum: number, entry: { quota: number }) => sum + entry.quota, 0)).toBe(1245);
  });
});

describe('the families of a fresh draw', () => {
  test('every family names its formats with a quota and a rating band, and Reg M-C and Reg M-D are two families', () => {
    expect(Object.keys(FAMILIES).sort()).toEqual(['championsou2', 'championsvgc2', 'championsvgcmc', 'championsvgcmd', 'doublesou2', 'vgc3']);
    const formats = Object.fromEntries(Object.entries(FAMILIES).map(([name, list]) => [name, (list as { format: string }[]).map(entry => entry.format)]));
    expect(formats).toEqual({
      doublesou2: ['gen9doublesou'], championsou2: ['gen9championsou'],
      championsvgcmc: ['gen9championsvgc2026regmc'], championsvgcmd: ['gen9championsvgc2026regmd'],
      championsvgc2: ['gen9championsvgc2026regma', 'gen9championsvgc2026regmb', 'gen9championsvgc2026regmc', 'gen9championsvgc2026regmd'],
      vgc3: ['gen9vgc2026regi', 'gen9vgc2026regf', 'gen9vgc2025regi', 'gen9vgc2025regh', 'gen9vgc2024regg', 'gen9vgc2024regh', 'gen9vgc2025regg', 'gen9vgc2025regj'],
    });
    const table = Object.fromEntries(Object.entries(FAMILIES).map(([name, list]) => [name, (list as { quota: number; min: number; max: number }[]).map(entry => [entry.quota, entry.min, entry.max])]));
    expect(table).toEqual({
      doublesou2: [[325, 1276, 1609]], championsou2: [[135, 1371, 1518]], championsvgcmc: [[100, 1606, 1886]], championsvgcmd: [[200, 1500, 1886]],
      vgc3: [160, 130, 130, 130, 110, 110, 110, 120].map(quota => [quota, 1500, 1900]),
      championsvgc2: [80, 60, 60, 30].map(quota => [quota, 1700, 2400]),
    });
  });

  test('a family of any other game type is named on the command line, with no change to the code', () => {
    expect(parseFormats('gen9ou:300:1500-1700,gen9uu:100')).toEqual([
      { format: 'gen9ou', quota: 300, min: 1500, max: 1700 }, { format: 'gen9uu', quota: 100 },
    ]);
    expect(() => parseFormats('gen9ou')).toThrow(/format:quota/);
    expect(() => parseFormats('gen9ou:0')).toThrow(/format:quota/);
  });

  test('the description names the round, the date, the band and the cap', () => {
    const text = describeDraw({ round: 94, date: '2026-12-22', count: 3, formats: [{ format: A, quota: 3, min: 1500, max: 1700 }], maxPerAccount: 3, order: 'spread' });
    expect(text).toBe(`Round 94: 3 rated games that no measurement read, drawn 2026-12-22 by scripts/fresh-holdout.mjs (spread by id, ${A} rated 1500 to 1700, one game per player pair, at most 3 games per account).`);
  });
});

describe('the listing by date', () => {
  const page = (from: number, count: number) => Array.from({ length: count }, (_, i) => ({ id: `${A}-${from - i}`, uploadtime: from - i, rating: 1600, players: ['a', 'b'] }));

  test('it pages back with the upload time of the last row, waits between requests and stops at the page limit', async () => {
    const urls: string[] = [];
    const waits: number[] = [];
    const answers = [page(1000, 51), page(949, 51), page(898, 51)];
    const rows = await fetchListingByDate([{ format: A }], {
      pages: 2, delayMs: 300,
      fetchJson: async (url: string) => { urls.push(url); return answers[urls.length - 1]; },
      sleep: async (ms: number) => { waits.push(ms); },
    });
    expect(urls).toEqual([
      `https://replay.pokemonshowdown.com/search.json?format=${A}`,
      `https://replay.pokemonshowdown.com/search.json?format=${A}&before=950`,
    ]);
    expect(waits).toEqual([300, 300]);
    expect(rows).toHaveLength(102);
  });

  test('a short page ends the walk, and the first refusal stops everything', async () => {
    const calls: string[] = [];
    const rows = await fetchListingByDate([{ format: A }, { format: B }], {
      pages: 5, delayMs: 0, sleep: async () => {},
      fetchJson: async (url: string) => { calls.push(url); return page(calls.length * 100, 4); },
    });
    expect(calls).toHaveLength(2);
    expect(rows).toHaveLength(8);
    await expect(fetchListingByDate([{ format: A }], {
      pages: 5, delayMs: 0, sleep: async () => {},
      fetchJson: async () => { throw new Error('429 refused'); },
    })).rejects.toThrow(/429 refused/);
  });
});

describe('the manifest', () => {
  const old = {
    note: 'Round 65: one third.',
    sets: [
      { key: 'vgc|a|b', family: 'vgc', ids: ['gen9vgc2024regg-1'] },
      { key: 'doublesou|c|d', family: 'doublesou', ids: ['gen9doublesou-2', 'gen9doublesou-3'] },
    ],
  };
  const hashOf = (pair: string) => createHash('sha256').update(pair).digest('hex').slice(0, 12);
  const games = [
    { id: `${A}-10`, players: ['Eve', 'Zoe!'] },
    { id: `${B}-11`, players: ['Max', 'Ann'] },
  ];

  test('appendFamily leaves the old sets byte for byte and adds one set per game', () => {
    const next = appendFamily(old, 'vgc2', games, 'Round 86: test draw.');
    expect(JSON.stringify(next.sets.slice(0, 2))).toBe(JSON.stringify(old.sets));
    expect(next.note).toBe(old.note);
    expect(next.sets.slice(2)).toEqual([
      { key: `vgc2|${hashOf('eve|zoe')}`, family: 'vgc2', ids: [`${A}-10`] },
      { key: `vgc2|${hashOf('ann|max')}`, family: 'vgc2', ids: [`${B}-11`] },
    ]);
    expect(JSON.stringify(next.sets)).not.toMatch(/eve|zoe|ann|max/);
    expect(next.drawn).toEqual({ vgc2: 'Round 86: test draw.' });
    expect(old.sets).toHaveLength(2);
  });

  test('a family of the corpus split is refused as well, and the round of the draw stays in the note', () => {
    expect(() => appendFamily(old, 'doublesou', games, 'x')).toThrow(/doublesou is already drawn/);
  });

  test('a second draw of the same family throws, and so does a game the manifest holds', () => {
    const next = appendFamily(old, 'vgc2', games, 'x');
    expect(() => appendFamily(next, 'vgc2', games, 'x')).toThrow(/vgc2 is already drawn/);
    expect(() => appendFamily(old, 'vgc3', [{ id: 'gen9vgc2024regg-1', players: ['a', 'b'] }], 'x')).toThrow(/already in the manifest/);
  });
});

describe('the keys of the committed manifest', () => {
  test('no key holds a readable name', () => {
    const { sets } = JSON.parse(readFileSync(resolve('test/regression/fixtures/fit-holdout-manifest.json'), 'utf8')) as { sets: { key: string; family: string }[] };
    expect(sets.filter(set => !new RegExp(`^${set.family}\\|[0-9a-f]{12}$`).test(set.key)).length).toBe(0);
    expect(new Set(sets.map(set => set.key)).size).toBe(sets.length);
  });
});

describe('build-fit-holdout.mjs keeps what it does not draw', () => {
  test('a rebuild drops nothing of vgc2 and rewrites the four families of the corpus', () => {
    const root = mkdtempSync(join(tmpdir(), 'fresh-holdout-'));
    try {
      mkdirSync(join(root, 'test/regression/fixtures'), { recursive: true });
      mkdirSync(join(root, '.fit-corpus'));
      const replays = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(n => ({ id: `gen9doublesou-${n}`, format: 'gen9doublesou', source: 'ladder' }));
      writeFileSync(join(root, 'test/regression/fixtures/fit-corpus-manifest.json'), JSON.stringify({ replays }));
      for (const [index, replay] of replays.entries()) {
        writeFileSync(join(root, '.fit-corpus', `${replay.id}.json`), JSON.stringify({ players: [`Alpha${index}`, `Beta${index}`] }));
      }
      const fresh = { key: 'vgc2|eve|zoe', family: 'vgc2', ids: [`${A}-10`] };
      writeFileSync(join(root, 'test/regression/fixtures/fit-holdout-manifest.json'), JSON.stringify({
        note: 'old note',
        sets: [{ key: 'vgc|stale|set', family: 'vgc', ids: ['gen9vgc2024regg-1'] }, fresh],
        drawn: { vgc2: 'Round 86: test draw.' },
      }));
      execFileSync(process.execPath, [resolve('scripts/build-fit-holdout.mjs')], { cwd: root, stdio: 'pipe' });
      const rebuilt = JSON.parse(readFileSync(join(root, 'test/regression/fixtures/fit-holdout-manifest.json'), 'utf8'));
      expect(rebuilt.sets.filter((set: { family: string }) => set.family === 'vgc2')).toEqual([fresh]);
      expect(rebuilt.drawn).toEqual({ vgc2: 'Round 86: test draw.' });
      expect(rebuilt.sets.some((set: { key: string }) => set.key === 'vgc|stale|set')).toBe(false);
      expect(rebuilt.sets.some((set: { family: string }) => set.family === 'doublesou')).toBe(true);
      const own = rebuilt.sets.filter((set: { family: string }) => set.family === 'doublesou') as { key: string; ids: string[] }[];
      for (const set of own) {
        const index = Number(set.ids[0].split('-')[1]) - 1;
        const redrawn = appendFamily({ sets: [], drawn: {} }, 'doublesou', [{ id: `${A}-12`, players: [`Beta${index}`, `Alpha${index}`] }], 'x');
        expect(set.key).toBe(redrawn.sets[0].key);
      }
      expect(() => appendFamily(rebuilt, 'doublesou', [{ id: `${A}-12`, players: ['Beta0', 'Alpha0'] }], 'x')).toThrow(/doublesou is already drawn/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
