import { ANNOUNCEMENTS, DEX, HYPHENATED } from './data.ts';
import { identOf } from './log-line.ts';
import type { Side } from './types.ts';

/** A Pokémon while its log is read, named as the C# reader names it. */
export interface Member {
  /** The species of the team preview or the first switch-in, "-*" dropped. */
  name: string;
  /** The forme it showed in battle, where that differs from `name`. */
  formName: string | null;
  /** The team preview hid its forme behind "-*". */
  hidden: boolean;
  entryForme: string | null;
  /** Every name a line may use for it: the preview's base name and its nicknames. */
  altNames: string[];
  nicknames: string[];
  abilities: string[];
  items: string[];
  teraTypes: string[];
  moves: string[];
  lead: boolean;
  switchIns: number;
}

export interface SideState {
  side: Side;
  player: string;
  rating?: number;
  team: Member[];
  /** Nickname of an ident ("p1a: Nick") -> the Pokémon it stands for now. */
  nicknames: Map<string, Member>;
  tera?: { member: Member; type: string; turn: number };
}

export interface ReaderState {
  sides: Record<Side, SideState>;
  turn: number;
  /** The nickname that first identified each Pokémon: two of one species stay apart. */
  owners: Map<Member, string>;
  /** Position ("p1a") -> its Pokémon and what that Pokémon showed before it came in, for Illusion. */
  active: Map<string, Entry>;
  /** A transformed Pokémon -> the one it copied: the moves and abilities it shows are that one's. */
  transformed: Map<Member, Member>;
  /** Pokémon holding an ability they did not bring (Trace, Skill Swap, Mummy) until their next switch-in. */
  borrowing: Set<Member>;
  /** Pokémon a battle turned into a forme with other abilities (a Mega): an ability shown afterwards is the forme's. */
  reformed: Set<Member>;
  /** Pokémon holding an item they did not bring. */
  foreignItems: Set<Member>;
  /** A berry a Pokémon ate or was hit with that was not its own (Bug Bite, Fling), until the turn ends. */
  eaten: { member: Member; item: string } | null;
  /** A Fling of this move: the item it threw belongs to the user, the effect shows on the target. */
  thrown: { user: string | null; target: string | null } | null;
  swap: { user: string | null; target: string | null; foreignBefore: Set<Member> };
  /** The Pokémon a chat post of sets has filled so far. */
  posted: Set<Member>;
}

/** A Pokémon's entry on a position: what it had shown before, whether that made it a lead or held a foreign item. */
export interface Entry {
  member: Member;
  before: Shown;
  madeLead: boolean;
  foreign: boolean;
}

export interface Shown {
  moves: string[];
  items: string[];
  abilities: string[];
}

export const shownOf = (member: Member): Shown => ({
  moves: [...member.moves], items: [...member.items], abilities: [...member.abilities],
});

export function newMember(name: string): Member {
  return {
    name: name.replace('-*', ''), formName: null, hidden: name.includes('-*'), entryForme: null, altNames: [],
    nicknames: [], abilities: [], items: [], teraTypes: [], moves: [], lead: false, switchIns: 0,
  };
}

export function addUnique(list: string[], value: string | null | undefined): void {
  const text = value?.trim();
  if (text && !list.includes(text)) list.push(text);
}

/** "Urshifu-Rapid-Strike" is a forme of "Urshifu"; "Porygon-Z" is none of "Porygon". */
export function isFormOf(species: string, base: string | null): boolean {
  return !!base && !HYPHENATED.has(species) && species.toLowerCase().startsWith(`${base.toLowerCase()}-`);
}

export function isSameSpecies(species: string, member: Member): boolean {
  return member.name === species || member.formName === species || isFormOf(species, member.name)
    || isFormOf(member.name, species);
}

const goesBy = (member: Member, name: string): boolean =>
  member.name === name || member.formName === name || member.altNames.includes(name);

function addIfMissing(side: SideState, candidate: string): Member {
  let member = side.team.find(other => goesBy(other, candidate));
  if (!member) {
    member = side.team.find(other => isFormOf(candidate, other.name));
    if (member) {
      member.formName = candidate;
    } else {
      member = newMember(candidate);
      side.team.push(member);
    }
  }
  return member;
}

/** The Pokémon an ident stands for, added when the log names one it has not shown yet. */
export function resolve(state: ReaderState, ident: string | null): Member | null {
  const parsed = identOf(ident);
  if (!parsed) return null;
  const side = state.sides[parsed.side];
  return side.nicknames.get(parsed.nickname) ?? addIfMissing(side, parsed.nickname);
}

/** Books a shown ability to the set it belongs to; a borrowed one, a forme's or an announced part is none. */
export function bookAbility(state: ReaderState, member: Member | null, ability: string | null | undefined): void {
  const text = ability?.trim();
  if (!member || !text || state.borrowing.has(member)) return;
  const owner = state.transformed.get(member) ?? member;
  if (state.reformed.has(owner) || owner.abilities.some(own => ANNOUNCEMENTS[own]?.includes(text))) return;
  addUnique(owner.abilities, DEX.speciesAbilityNames[owner.formName ?? owner.name]?.[text] ?? text);
}

/** The Pokémon an ident stands for, only if a switch-in already named it. */
export function find(state: ReaderState, ident: string | null): Member | null {
  const parsed = identOf(ident);
  return parsed ? state.sides[parsed.side].nicknames.get(parsed.nickname) ?? null : null;
}
