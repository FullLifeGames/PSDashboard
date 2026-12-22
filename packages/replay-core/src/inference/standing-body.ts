import { normalizeLineEndings } from '../line-endings.ts';
import { dexOf, logRules, type RulesDex } from '../rules-dex.ts';
import { toId } from '../ids.ts';

interface Body { nickname: string; details: string }

interface Entry {
  side: string;
  shown: Body;
  /** The body behind the disguise the entry wore, named by its `|replace|` line or proven by its HP. */
  holder?: Body;
  came: string;
  left: string;
  replacedAt: number;
}

type Slots = Map<string, Entry>;
type Visit = (slots: Slots, parts: string[], index: number) => void;

interface LogEntries {
  entries: Map<number, Entry>;
  reveals: Set<number>;
}

const ENTRIES = new Set(['switch', 'drag']);
const FREE_TEXT = new Set(['c', 'c:', 'chat', 'j', 'l', 'n', 'raw', 'html', 'uhtml', 'uhtmlchange', 'error', 'inactive', 'inactiveoff', 'message', '-message', '-hint']);
const SLOT_IDENT = /^((?:\[[a-z]+\] ?)?)(p[1-4][a-d]): (.*)$/;
const TERA = /, tera:\w+/;
const HP_LINES = new Set(['-damage', '-heal', '-sethp']);
const FULL = '100/100';

const bodyOf = (entry: Entry): Body => entry.holder ?? entry.shown;
const speciesOf = (body: Body): string => body.details.split(',')[0].trim();
const partsOf = (line: string): string[] => line.split('|');

function swapPlaces(slots: Slots, slot: string, to: string) {
  const position = 'abcd'[Number(to)];
  const target = position ? `${slot.slice(0, 2)}${position}` : SLOT_IDENT.exec(to)?.[2];
  const moved = slots.get(slot);
  if (!moved || !target) return;
  const other = slots.get(target);
  slots.set(target, moved);
  if (other) slots.set(slot, other);
  else slots.delete(slot);
}

function walk(lines: readonly string[][], entryAt: (body: Body, side: string, index: number, before: Entry | undefined) => Entry, visit: Visit) {
  const slots: Slots = new Map();
  lines.forEach((parts, index) => {
    const [, , slot, nickname] = SLOT_IDENT.exec(parts[2] ?? '') ?? [];
    if (slot && ENTRIES.has(parts[1])) slots.set(slot, entryAt({ nickname, details: parts[3] ?? '' }, slot.slice(0, 2), index, slots.get(slot)));
    visit(slots, parts, index);
    if (slot && parts[1] === 'swap') swapPlaces(slots, slot, parts[3] ?? '');
  });
}

function hpShare(text: string): number {
  const [, hp, max] = /^(\d+)\/(\d+)/.exec(text) ?? [];
  return max ? Number(hp) / Number(max) : 0;
}

const keyOf = (side: string, body: Body): string => `${side}|${body.nickname}`;

function onlyHolders(entries: Iterable<Entry>): Map<string, Body> {
  const holders = new Map<string, Body>();
  const several = new Set<string>();
  for (const { side, holder } of entries) {
    if (!holder) continue;
    if (holders.has(side) && holders.get(side)!.nickname !== holder.nickname) several.add(side);
    holders.set(side, holder);
  }
  for (const side of several) holders.delete(side);
  return holders;
}

// The bench takes no damage: a body that returns with less HP than it left with is not the shown one.
function proveByHealth(entries: ReadonlyMap<number, Entry>) {
  const holders = onlyHolders(entries.values());
  const last = new Map<string, Entry>();
  const leftWith = (entry: Entry | undefined) => hpShare(entry?.left ?? FULL);
  for (const [index, entry] of entries) {
    const holder = entry.holder ? undefined : holders.get(entry.side);
    if (holder && entry.shown.nickname !== holder.nickname) {
      const worn = last.get(keyOf(entry.side, holder));
      const benched = !worn || worn.replacedAt <= index;
      const came = hpShare(entry.came);
      if (benched && came > 0 && came < leftWith(last.get(keyOf(entry.side, entry.shown))) && came === leftWith(worn)) entry.holder = holder;
    }
    last.set(keyOf(entry.side, bodyOf(entry)), entry);
  }
}

function readEntries(lines: readonly string[][]): LogEntries {
  const entries = new Map<number, Entry>();
  const reveals = new Set<number>();
  walk(lines, (shown, side, index, before) => {
    const came = lines[index][4] ?? '';
    const entry: Entry = { side, shown, came, left: came, replacedAt: Infinity };
    if (before) before.replacedAt = index;
    entries.set(index, entry);
    return entry;
  }, (slots, parts, index) => {
    const [, , slot, nickname] = SLOT_IDENT.exec(parts[2] ?? '') ?? [];
    const entry = slot ? slots.get(slot) : undefined;
    if (!entry) return;
    if (HP_LINES.has(parts[1])) entry.left = parts[3] ?? '';
    else if (parts[1] === 'faint') entry.left = '0 fnt';
    if (parts[1] !== 'replace' || entry.holder) return;
    entry.holder = { nickname, details: parts[3] ?? '' };
    reveals.add(index);
  });
  if (reveals.size > 0) proveByHealth(entries);
  return { entries, reveals };
}

function distinctNames(dex: RulesDex, entries: Iterable<Entry>): Map<Entry, string> {
  const sharers = new Map<string, string[]>();
  const names = new Map<Entry, string>();
  for (const entry of entries) {
    const body = bodyOf(entry);
    const base = toId(dex.species.get(speciesOf(body)).baseSpecies || speciesOf(body));
    const key = keyOf(entry.side, body);
    const bodies = sharers.get(key) ?? [];
    if (!bodies.includes(base)) bodies.push(base);
    sharers.set(key, bodies);
    names.set(entry, bodies[0] === base ? body.nickname : `${body.nickname} (${base})`);
  }
  return names;
}

// The holder's Tera shows from the entry after the click on, disguise or not.
const entryDetails = (entry: Entry): string =>
  (entry.holder ? `${entry.holder.details.replace(TERA, '')}${TERA.exec(entry.shown.details)?.[0] ?? ''}` : entry.shown.details);

function renamed(slots: Slots, names: ReadonlyMap<Entry, string>, part: string): string {
  const [, prefix, slot, nickname] = SLOT_IDENT.exec(part) ?? [];
  const entry = slot ? slots.get(slot) : undefined;
  if (!entry || (nickname !== entry.shown.nickname && nickname !== bodyOf(entry).nickname)) return part;
  return `${prefix}${slot}: ${names.get(entry)}`;
}

function rewritten(rawLog: string, namesOf: (log: string, entries: Iterable<Entry>) => Map<Entry, string>): string {
  const log = normalizeLineEndings(rawLog);
  const lines = log.split('\n').map(partsOf);
  const { entries, reveals } = readEntries(lines);
  const names = namesOf(log, entries.values());
  if (reveals.size === 0 && [...names].every(([entry, name]) => name === entry.shown.nickname)) return log;

  const own: string[] = [];
  walk(lines, (_body, _side, index) => entries.get(index)!, (slots, parts, index) => {
    if (reveals.has(index)) return;
    const entry = entries.get(index);
    const line = FREE_TEXT.has(parts[1]) ? parts : parts.map(part => renamed(slots, names, part));
    if (entry) line[3] = entryDetails(entry);
    own.push(line.join('|'));
  });
  return own.join('\n');
}

/** The log with every line of a disguise that broke under its holder's name and details; asks no Dex. */
export const undisguisedLog = (log: string): string =>
  rewritten(log, (_, entries) => new Map([...entries].map(entry => [entry, bodyOf(entry).nickname])));

/** `undisguisedLog` with a name of its own for each later body that shares a nickname. */
export const standingLog = (log: string): string =>
  rewritten(log, (text, entries) => distinctNames(dexOf(logRules(text)), entries));

/** One turn's bodies: the species that entered in it, and the slots whose body stood in a disguise at its end. */
export interface FieldedTurn {
  entered: { slot: string; species: string }[];
  disguised: Set<string>;
}

/** The bodies each turn of a log brought in, by the body behind a disguise that broke, in that turn or a later one. */
export function fieldedTurns(turns: readonly (readonly string[])[]): FieldedTurn[] {
  const lines = turns.flat().map(partsOf);
  const { entries } = readEntries(lines);
  const fielded = turns.map((): FieldedTurn => ({ entered: [], disguised: new Set() }));
  const turnAt = turns.flatMap((turn, at) => turn.map(() => at));
  walk(lines, (_body, _side, index) => entries.get(index)!, (slots, parts, index) => {
    const turn = fielded[turnAt[index]];
    const entry = entries.get(index);
    if (entry) turn.entered.push({ slot: parts[2].slice(0, 3), species: speciesOf(bodyOf(entry)) });
    if (turnAt[index + 1] === turnAt[index]) return;
    for (const [slot, standing] of slots) if (standing.holder) turn.disguised.add(slot);
  });
  return fielded;
}
