// Draws a holdout family of rated ladder games that no measurement has read.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MANIFEST = 'test/regression/fixtures/fit-holdout-manifest.json';
const FIT_MANIFEST = 'test/regression/fixtures/fit-corpus-manifest.json';
const CACHE_DIR = '.fit-corpus';
const LISTING_DIR = '.calibration/fresh-holdout';
const DELAY_MS = 300;
const PAGES = 20;
const MIN_RATING = 1500;
const MIN_TURNS = 6;
const HQ_RATING = 1700;

export const FRESH_FORMATS = [
  { format: 'gen9vgc2026regi', quota: 264 },
  { format: 'gen9vgc2026regf', quota: 195 },
  { format: 'gen9vgc2025regi', quota: 156 },
  { format: 'gen9vgc2025regh', quota: 108 },
  { format: 'gen9vgc2024regg', quota: 165 },
  { format: 'gen9vgc2024regh', quota: 171 },
  { format: 'gen9vgc2025regg', quota: 186 },
  { format: 'gen9vgc2025regj', quota: 165 },
];

export const FAMILIES = {
  doublesou2: [{ format: 'gen9doublesou', quota: 325, min: 1276, max: 1609 }],
  championsou2: [{ format: 'gen9championsou', quota: 135, min: 1371, max: 1518 }],
  championsvgcmc: [{ format: 'gen9championsvgc2026regmc', quota: 100, min: 1606, max: 1886 }],
  championsvgcmd: [{ format: 'gen9championsvgc2026regmd', quota: 200, min: 1500, max: 1886 }],
  vgc3: [['gen9vgc2026regi', 160], ['gen9vgc2026regf', 130], ['gen9vgc2025regi', 130], ['gen9vgc2025regh', 130], ['gen9vgc2024regg', 110], ['gen9vgc2024regh', 110],
    ['gen9vgc2025regg', 110], ['gen9vgc2025regj', 120]].map(([format, quota]) => ({ format, quota, min: 1500, max: 1900 })),
  championsvgc2: [['regma', 80], ['regmb', 60], ['regmc', 60], ['regmd', 30]].map(([rules, quota]) => ({ format: `gen9championsvgc2026${rules}`, quota, min: 1700, max: 2400 })),
};

const MAX_PER_ACCOUNT = 3;
const NOTE_BYTES = 1 << 20;

const playerId = name => String(name).toLowerCase().replace(/[^a-z0-9]/g, '');

export const pairKey = players => players.map(playerId).sort().join('|');

/** The manifest key of a set: the family and a hash of its player pair. */
export const setKey = (family, players) => `${family}|${createHash('sha256').update(pairKey(players)).digest('hex').slice(0, 12)}`;

/** Every replay id a text quotes, with and without its server or tournament prefix. */
export function idsIn(text) {
  const found = new Set();
  for (const match of text.matchAll(/\b((?:[a-z]+-)?)(gen\d[a-z0-9]*-\d{6,})/g)) {
    found.add(match[2]);
    if (match[1]) found.add(match[1] + match[2]);
  }
  return [...found];
}

/** The rows of one format that can enter: main server, public, rated inside the band, not known. */
export function eligibleRows(listing, known, { format, minRating = MIN_RATING, maxRating = Infinity, order = 'rating' }) {
  const pattern = new RegExp(`^${format}-\\d+$`);
  const byRating = (a, b) => b.rating - a.rating || (a.id < b.id ? -1 : 1);
  const byDate = (a, b) => (b.uploadtime ?? 0) - (a.uploadtime ?? 0) || (a.id < b.id ? -1 : 1);
  const byHash = (a, b) => { const [x, y] = [a, b].map(row => createHash('sha256').update(row.id).digest('hex')); return x < y ? -1 : x > y ? 1 : 0; };
  const sorted = listing
    .filter(row => typeof row.id === 'string' && pattern.test(row.id) && typeof row.rating === 'number' && row.rating >= minRating && row.rating <= maxRating && !row.private && !row.password && !known.has(row.id))
    .sort(order === 'spread' ? byHash : order === 'newest' ? byDate : byRating);
  const seen = new Set();
  return sorted.filter(row => !seen.has(row.id) && seen.add(row.id));
}

export function drawCandidates(listing, known, { formats = FRESH_FORMATS, minRating = MIN_RATING, order = 'rating' } = {}) {
  return formats.map(({ format, quota, min, max }) => ({
    format,
    quota,
    candidates: eligibleRows(listing, known, { format, minRating: min ?? minRating, maxRating: max ?? Infinity, order }).map(row => ({
      id: row.id, rating: row.rating, players: row.players ?? [], pair: row.players?.length === 2 ? pairKey(row.players) : `id:${row.id}`,
    })),
  }));
}

/** Keeps a game when its pair and both accounts are free and `check(game)` passes, until the quota. */
export async function takeChecked(lists, check, { maxPerAccount = Infinity } = {}) {
  const taken = new Set();
  const perAccount = new Map();
  const result = [];
  for (const { format, quota, candidates } of lists) {
    const games = [];
    let rejected = 0;
    let skippedPairs = 0;
    let skippedAccounts = 0;
    for (const game of candidates) {
      if (games.length >= quota) break;
      if (taken.has(game.pair)) {
        skippedPairs++;
        continue;
      }
      const accounts = game.players.map(playerId);
      if (accounts.some(account => (perAccount.get(account) ?? 0) >= maxPerAccount)) {
        skippedAccounts++;
        continue;
      }
      if (!(await check(game))) {
        rejected++;
        continue;
      }
      taken.add(game.pair);
      for (const account of new Set(accounts)) perAccount.set(account, (perAccount.get(account) ?? 0) + 1);
      games.push(game);
    }
    result.push({ format, quota, games, rejected, skippedPairs, skippedAccounts, short: quota - games.length });
  }
  return result;
}

export function checkReplay(data, { minTurns = MIN_TURNS, minRating = MIN_RATING } = {}) {
  const winner = data.log?.match(/^\|win\|(.+)$/m)?.[1]?.trim();
  const turns = (data.log?.match(/^\|turn\|/gm) ?? []).length;
  return Boolean(winner) && (data.players ?? []).includes(winner) && turns >= minTurns
    && typeof data.rating === 'number' && data.rating >= minRating;
}

/** The manifest with `family` appended after its old sets (byte for byte); a family drawn once is never drawn again. */
export function appendFamily(manifest, family, games, description) {
  if (manifest.sets.some(set => set.family === family)) throw new Error(`family ${family} is already drawn; a holdout is drawn once`);
  const held = new Set(manifest.sets.flatMap(set => set.ids));
  const added = games.map(game => {
    if (held.has(game.id)) throw new Error(`${game.id} is already in the manifest`);
    return { key: setKey(family, game.players), family, ids: [game.id] };
  });
  const keys = new Set(manifest.sets.map(set => set.key));
  for (const set of added) {
    if (keys.has(set.key)) throw new Error(`set ${set.key} is already in the manifest`);
    keys.add(set.key);
  }
  return { ...manifest, sets: [...manifest.sets, ...added], drawn: { ...manifest.drawn, [family]: description } };
}


export function bandFromRatings(ratings) {
  const rated = ratings.filter(rating => typeof rating === 'number' && rating > 0).sort((a, b) => a - b);
  if (rated.length === 0) return null;
  const at = share => rated[Math.round(share * (rated.length - 1))];
  return { min: at(0.05), max: at(0.95) };
}

export function parseFormats(text) {
  return text.split(',').map(entry => {
    const match = entry.trim().match(/^([a-z0-9]+):(\d+)(?::(\d+)-(\d+))?$/);
    if (!match || Number(match[2]) < 1) throw new Error(`"${entry}" is not format:quota or format:quota:min-max`);
    return { format: match[1], quota: Number(match[2]), ...(match[3] ? { min: Number(match[3]), max: Number(match[4]) } : {}) };
  });
}

export function describeDraw({ round, date, count, formats, maxPerAccount, order = 'spread' }) {
  const bands = formats.map(({ format, min, max }) => (min === undefined ? `${format} rated ${MIN_RATING} or more` : `${format} rated ${min} to ${max}`)).join(', ');
  const cap = Number.isFinite(maxPerAccount) ? `, at most ${maxPerAccount} games per account` : '';
  return `Round ${round}: ${count} rated games that no measurement read, drawn ${date} by scripts/fresh-holdout.mjs `
    + `(${{ newest: 'newest first', spread: 'spread by id', rating: 'highest rated first' }[order]}, ${bands}, one game per player pair${cap}).`;
}

const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms));
const USER_AGENT = 'replay-holdout-draw/1.0';
async function fetchJson(url) {
  const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!response.ok) throw new Error(`${response.status} ${url}: stopped at the first refusal`);
  return response.json();
}

export async function fetchListingByDate(formats, { pages = PAGES, delayMs = DELAY_MS, fetchJson: get = fetchJson, sleep: wait = sleep, before: start } = {}) {
  const rows = new Map();
  for (const { format } of formats) {
    let before = start;
    for (let page = 0; page < pages; page++) {
      const list = await get(`https://replay.pokemonshowdown.com/search.json?format=${format}${before ? `&before=${before}` : ''}`);
      await wait(delayMs);
      if (!Array.isArray(list) || list.length === 0) break;
      for (const row of list) if (!rows.has(row.id)) rows.set(row.id, row);
      before = list.at(-1).uploadtime;
      if (list.length < 51) break;
    }
  }
  return [...rows.values()];
}

export function replayCheck(outDir, formats) {
  return async game => {
    const path = join(outDir, `${game.id}.json`);
    try {
      const data = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : await fetchJson(`https://replay.pokemonshowdown.com/${game.id}.json`);
      const band = formats.find(entry => entry.format === game.format);
      if (!checkReplay(data, { minRating: band?.min ?? MIN_RATING }) || (band?.max !== undefined && data.rating > band.max)) return false;
      if (!existsSync(path)) writeFileSync(path, JSON.stringify(data));
      return true;
    } catch (error) {
      console.warn(`download ${game.id} failed: ${error.message}`);
      if (/stopped at the first refusal/.test(error.message)) throw error;
      return false;
    } finally {
      await sleep(DELAY_MS);
    }
  };
}

function argValues(name) {
  return process.argv.flatMap((arg, index) => (arg === `--${name}` ? [process.argv[index + 1]] : []));
}

function argValue(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

// 51 rows come back a page; the 51st only marks another page.
async function fetchListing(formats) {
  const rows = [];
  for (const { format } of formats) {
    for (let page = 1; page <= PAGES; page++) {
      const list = await fetchJson(`https://replay.pokemonshowdown.com/search.json?format=${format}&sort=rating&page=${page}`);
      if (!Array.isArray(list) || list.length === 0) break;
      rows.push(...list.slice(0, 50));
      if (list.length < 51) break;
      await sleep(DELAY_MS);
    }
    console.log(`${format}: ${rows.filter(row => row.format === format || String(row.id).startsWith(`${format}-`)).length} rows listed`);
  }
  return rows;
}

export function knownIds(root = ROOT, { tracked = true, caches = [CACHE_DIR], notes = ['docs'], lists = [] } = {}) {
  const known = new Set();
  if (tracked) {
    let grep = '';
    try {
      grep = execFileSync('git', ['grep', '-hoE', '(dawn-|china-|smogtours-)?gen[0-9][a-z0-9]*-[0-9]{6,}'], { cwd: root, maxBuffer: 1 << 28 }).toString();
    } catch (error) {
      if (error.status !== 1) throw error;
    }
    for (const id of idsIn(grep)) known.add(id);
  }
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink() || name === 'node_modules') continue;
      if (stat.isDirectory()) walk(path);
      else if (/\.(md|txt|json|jsonl|mjs|ts)$/.test(name) && stat.size < NOTE_BYTES) for (const id of idsIn(readFileSync(path, 'utf8'))) known.add(id);
    }
  };
  for (const dir of notes) if (existsSync(resolve(root, dir))) walk(resolve(root, dir));
  for (const dir of caches) {
    const cache = resolve(root, dir);
    if (existsSync(cache)) for (const file of readdirSync(cache)) if (file.endsWith('.json')) known.add(file.slice(0, -5));
  }
  for (const file of lists) for (const id of readFileSync(resolve(root, file), 'utf8').split('\n')) if (id.trim()) known.add(id.trim());
  for (const manifest of [MANIFEST, FIT_MANIFEST]) {
    const path = join(root, manifest);
    if (existsSync(path)) for (const id of idsIn(readFileSync(path, 'utf8'))) known.add(id);
  }
  return known;
}

function corpusRatings(format, dir) {
  const pattern = new RegExp(`^${format}-\\d+\\.json$`);
  return readdirSync(dir).filter(file => pattern.test(file)).map(file => JSON.parse(readFileSync(join(dir, file), 'utf8')).rating);
}

async function main() {
  const family = argValue('family');
  if (!family) throw new Error('--family <name> is required');
  const dryRun = process.argv.includes('--dry-run');
  const manifestPath = join(ROOT, MANIFEST);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  appendFamily(manifest, family, [], '');
  const formatsArg = argValue('formats');
  const formats = formatsArg ? parseFormats(formatsArg) : FAMILIES[family] ?? (family === 'vgc2' ? FRESH_FORMATS : null);
  if (!formats) throw new Error(`${family} is not in FAMILIES: give --formats format:quota[:min-max],...`);
  const corpus = resolve(ROOT, argValue('corpus', CACHE_DIR));
  const byDate = argValue('sort', family === 'vgc2' ? 'rating' : 'date') === 'date';
  if (process.argv.includes('--read-band')) {
    for (const { format } of formats) console.log(format, JSON.stringify(bandFromRatings(corpusRatings(format, corpus))));
    if (formats.length > 1) console.log('pooled', JSON.stringify(bandFromRatings(formats.flatMap(({ format }) => corpusRatings(format, corpus)))));
    return;
  }
  const round = argValue('round');
  const outDir = resolve(ROOT, argValue('out', CACHE_DIR));
  const date = new Date().toISOString().slice(0, 10);
  let listing;
  if (process.argv.includes('--fetch-listing')) {
    listing = byDate
      ? await fetchListingByDate(formats, { pages: Number(argValue('pages', PAGES)), before: argValue('before') })
      : await fetchListing(formats);
    mkdirSync(join(ROOT, LISTING_DIR), { recursive: true });
    const file = join(ROOT, LISTING_DIR, argValue('listing-file', `listing-${family}-${date}.json`));
    writeFileSync(file, JSON.stringify({ date, rows: listing }));
    console.log(`listing of ${listing.length} rows -> ${file}`);
    if (process.argv.includes('--list-only')) return;
  } else {
    const files = argValues('listing');
    if (files.length === 0) throw new Error('give --fetch-listing or --listing <file>');
    listing = files.flatMap(file => JSON.parse(readFileSync(resolve(file), 'utf8')).rows);
  }
  const known = knownIds(ROOT, { caches: [corpus, outDir], notes: ['docs', ...argValues('notes')], lists: argValues('known') });
  const order = argValue('order', byDate ? 'spread' : 'rating');
  const lists = drawCandidates(listing, known, { formats, order });
  console.log(`${known.size} known ids; candidates ${lists.map(entry => `${entry.format} ${entry.candidates.length}`).join(', ')}`);
  if (dryRun) return;
  if (!round) throw new Error('--round <number> is required to draw');
  const maxPerAccount = Number(argValue('max-per-account', family === 'vgc2' ? Infinity : MAX_PER_ACCOUNT));
  mkdirSync(outDir, { recursive: true });
  const check = replayCheck(outDir, formats);
  const drawn = await takeChecked(lists.map(list => ({ ...list, candidates: list.candidates.map(game => ({ ...game, format: list.format })) })), check, { maxPerAccount });
  const games = drawn.flatMap(entry => entry.games);
  const description = describeDraw({ round, date, count: games.length, formats, maxPerAccount, order });
  writeFileSync(manifestPath, JSON.stringify(appendFamily(manifest, family, games, description), null, 1) + '\n');
  for (const entry of drawn) {
    const ratings = entry.games.map(game => game.rating);
    const hq = entry.games.filter(game => game.rating >= HQ_RATING).length;
    console.log(`${entry.format}: ${entry.games.length} of ${entry.quota} games, ratings ${Math.min(...ratings)} to ${Math.max(...ratings)}, hq ${hq}, `
      + `${entry.rejected} failed their check, ${entry.skippedPairs} skipped for a pair, ${entry.skippedAccounts} for an account, ${entry.short} short`);
  }
  const hqAll = games.filter(game => game.rating >= HQ_RATING).length;
  console.log(`${games.length} games, hq share ${(100 * hqAll / Math.max(1, games.length)).toFixed(1)} % -> ${MANIFEST}`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) await main();
