import { toId } from './ids.ts';
import { argsFrom, arg, type LogLine } from './log-line.ts';
import { addUnique, newMember, type Member, type ReaderState, type SideState } from './state.ts';

/** A set in Showdown's export format, as a player posts it in the battle chat. */
export interface PostedSet {
  nickname: string | null;
  species: string;
  item: string | null;
  ability: string | null;
  teraType: string | null;
  moves: string[];
}

const INFOBOX = '/raw <div class="infobox">';
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeHtml(text: string): string {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (name.startsWith('#x') || name.startsWith('#X')) return String.fromCodePoint(parseInt(name.slice(2), 16));
    if (name.startsWith('#')) return String.fromCodePoint(Number(name.slice(1)));
    return ENTITIES[name.toLowerCase()] ?? entity;
  });
}

/** The sets of a `!showteam` or `!showset` post; a post of something else gives none. */
export function parsePostedSets(message: string): PostedSet[] {
  if (!message.startsWith(INFOBOX)) return [];
  let content = message.slice(INFOBOX.length);
  const summaryEnd = content.indexOf('</summary>');
  if (summaryEnd >= 0) content = content.slice(summaryEnd + '</summary>'.length);
  const detailsEnd = content.indexOf('</details>');
  if (detailsEnd >= 0) content = content.slice(0, detailsEnd);
  const sets: PostedSet[] = [];
  let lines: string[] = [];
  for (const raw of [...content.split('<br />'), '']) {
    const line = decodeHtml(raw.replace(/<[^>]+>/g, '')).trim();
    if (line) {
      lines.push(line);
    } else if (lines.length > 0) {
      sets.push(parseSet(lines));
      lines = [];
    }
  }
  return sets.filter(set => set.ability !== null || set.moves.length > 0);
}

function parseSet(lines: string[]): PostedSet {
  let header = lines[0];
  let item: string | null = null;
  const itemAt = header.lastIndexOf(' @ ');
  if (itemAt >= 0) {
    item = header.slice(itemAt + 3).trim();
    header = header.slice(0, itemAt).trim();
  }
  if (header.endsWith(' (M)') || header.endsWith(' (F)')) header = header.slice(0, -4).trimEnd();
  let nickname: string | null = null;
  let species = header;
  const speciesAt = header.lastIndexOf(' (');
  if (header.endsWith(')') && speciesAt > 0) {
    nickname = header.slice(0, speciesAt).trim();
    species = header.slice(speciesAt + 2, -1).trim();
  }
  const field = (label: string) => lines.slice(1).findLast(line => line.startsWith(label))?.slice(label.length).trim() ?? null;
  const moves = lines.slice(1).filter(line => line.startsWith('- ')).map(line => line.slice(2).trim());
  return { nickname, species, item, ability: field('Ability:'), teraType: field('Tera Type:'), moves };
}

/** Sets a player posted in the chat are the sets they brought. */
export function readPostedSets(state: ReaderState, line: LogLine): void {
  if (line.cmd !== 'c' || line.args.length < 3) return;
  const message = argsFrom(line, 2);
  const side = Object.values(state.sides).find(candidate => toId(candidate.player) && toId(candidate.player) === toId(arg(line, 1)));
  const sets = side ? parsePostedSets(message) : [];
  if (!side || sets.length === 0) return;
  // Only "!showteam" marks the whole team; a single posted set must match a Pokémon the team has shown.
  const onlyKnown = !message.includes('<summary>View team</summary>');
  state.posted.clear();
  for (const set of sets) applySet(state, side, set, onlyKnown);
}

function applySet(state: ReaderState, side: SideState, set: PostedSet, onlyKnown: boolean): void {
  let member = postedMember(state, side, set);
  if (!member) {
    if (onlyKnown) return;
    member = newMember(set.species);
    side.team.push(member);
  }
  addUnique(member.altNames, set.nickname);
  addUnique(member.nicknames, set.nickname);
  state.posted.add(member);
  if (set.item !== null) member.items = [set.item];
  if (set.ability !== null) member.abilities = [set.ability];
  if (set.teraType !== null) member.teraTypes = [set.teraType];
  if (set.moves.length > 0) member.moves = [...set.moves];
}

function postedMember(state: ReaderState, side: SideState, set: PostedSet): Member | undefined {
  const named = set.nickname === null ? undefined : side.nicknames.get(set.nickname);
  if (named) return named;
  const open = side.team.filter(member => !state.posted.has(member));
  const isSpecies = (member: Member) => member.name === set.species || member.formName === set.species;
  const nicknamed = new Set(side.nicknames.values());
  return open.find(member => set.nickname !== null && member.altNames.includes(set.nickname))
    ?? open.find(member => isSpecies(member) && !nicknamed.has(member))
    ?? open.find(isSpecies);
}
