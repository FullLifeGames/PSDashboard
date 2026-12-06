import { ABILITY_CHANGING_FORMES, DEX } from './data.ts';
import { arg, identOf, speciesOf, type LogLine } from './log-line.ts';
import {
  addUnique, isFormOf, isSameSpecies, newMember, resolve, shownOf, type Entry, type Member, type ReaderState, type SideState,
} from './state.ts';

/** Team preview, switch-ins (nicknames, formes, Illusion), forme changes and Terastallization. */
export function readTeamLine(state: ReaderState, line: LogLine): void {
  switch (line.cmd) {
    case 'poke':
      return readPoke(state, line);
    case 'switch':
    case 'drag':
    case 'replace':
      return readSwitch(state, line);
    case 'detailschange':
      return readDetailsChange(state, line);
    case '-terastallize':
      return readTera(state, line);
  }
}

function readPoke(state: ReaderState, line: LogLine): void {
  const side = arg(line, 1);
  const details = arg(line, 2);
  if (details === null || (side !== 'p1' && side !== 'p2')) return;
  const member = newMember(speciesOf(details));
  member.altNames.push(details.split('-')[0]);
  state.sides[side].team.push(member);
}

function readSwitch(state: ReaderState, line: LogLine): void {
  const details = arg(line, 2);
  const ident = identOf(arg(line, 1));
  if (details === null || !ident) return;
  // Old Gen 1 replays give only the level ("|switch|p1a: Zapdos|, L68|"): the nickname is all there is.
  const species = speciesOf(details) || ident.nickname;
  const side = state.sides[ident.side];
  const member = switchedIn(state, side, ident.nickname, species);
  if (!state.owners.has(member)) state.owners.set(member, ident.nickname);
  // Transform and a borrowed ability last until the Pokémon leaves the field.
  state.transformed.delete(member);
  state.borrowing.delete(member);
  member.entryForme ??= species;
  const disguise = state.active.get(ident.position);
  if (line.cmd === 'replace' && disguise && disguise.member !== member) {
    endIllusion(state, disguise, member);
  } else {
    member.switchIns++;
  }
  const madeLead = state.turn === 0 && !member.lead;
  if (state.turn === 0) member.lead = true;
  state.active.set(ident.position, { member, before: shownOf(member), madeLead, foreign: state.foreignItems.has(member) });
}

function switchedIn(state: ReaderState, side: SideState, nickname: string, species: string): Member {
  const unclaimed = side.team.filter(member => (state.owners.get(member) ?? nickname) === nickname);
  const known = side.nicknames.get(nickname);
  // Old replays allowed one nickname for several Pokémon: the nickname counts only where the species fits.
  if (known && isSameSpecies(species, known)) {
    if (known.name === species || known.formName === species) return known;
    // Without Species Clause "Arceus" and "Arceus-Fairy" can share a nickname: one of exactly this forme comes in.
    const sameForm = unclaimed.find(other => other !== known && (other.name === species || other.formName === species));
    if (sameForm) return identify(side, nickname, sameForm);
    known.formName = species;
    return known;
  }
  let member = unclaimed.find(other => other.name === species || other.formName === species);
  if (!member) {
    member = unclaimed.find(other => isFormOf(species, other.name))
      ?? unclaimed.find(other => other.name === nickname || other.formName === nickname || other.altNames.includes(nickname));
    if (member) {
      member.formName = species;
    } else {
      member = newMember(species);
      side.team.push(member);
    }
  }
  return identify(side, nickname, member);
}

function identify(side: SideState, nickname: string, member: Member): Member {
  side.nicknames.set(nickname, member);
  addUnique(member.altNames, nickname);
  addUnique(member.nicknames, nickname);
  return member;
}

const added = (before: string[], after: string[]) => after.filter(value => !before.includes(value));

// Illusion ended: what the disguise showed since it came in belongs to the Pokémon behind it, and so does its entry.
function endIllusion(state: ReaderState, disguise: Entry, actual: Member): void {
  const { member: shown, before } = disguise;
  if (state.foreignItems.has(shown) && !disguise.foreign) {
    state.foreignItems.delete(shown);
    state.foreignItems.add(actual);
  }
  for (const move of added(before.moves, shown.moves)) addUnique(actual.moves, move);
  for (const item of added(before.items, shown.items)) addUnique(actual.items, item);
  for (const ability of added(before.abilities, shown.abilities)) addUnique(actual.abilities, ability);
  shown.moves = shown.moves.filter(move => before.moves.includes(move));
  shown.items = [...before.items];
  shown.abilities = [...before.abilities];
  shown.switchIns--;
  actual.switchIns++;
  if (disguise.madeLead) {
    shown.lead = false;
    actual.lead = true;
  }
}

function readDetailsChange(state: ReaderState, line: LogLine): void {
  const details = arg(line, 2);
  const member = resolve(state, arg(line, 1));
  if (!member || details === null) return;
  const species = speciesOf(details);
  member.formName = species;
  if (ABILITY_CHANGING_FORMES.has(species)) state.reformed.add(member);
  // Old replays show a Mega Evolution only as a details change, without "|-mega|".
  addUnique(member.items, DEX.formeItems[species]);
}

function readTera(state: ReaderState, line: LogLine): void {
  const type = arg(line, 2)?.trim();
  const ident = identOf(arg(line, 1));
  const member = resolve(state, arg(line, 1));
  if (!member || !ident || !type) return;
  addUnique(member.teraTypes, type);
  const side = state.sides[ident.side];
  side.tera ??= { member, type, turn: state.turn };
}
