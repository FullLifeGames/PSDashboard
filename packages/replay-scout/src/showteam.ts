import { DEX } from './data.ts';
import { toId } from './ids.ts';
import { arg, type LogLine } from './log-line.ts';
import { addUnique, isFormOf, newMember, type Member, type ReaderState, type SideState } from './state.ts';

// One entry of a packed sheet: NICKNAME|SPECIES|ITEM|ABILITY|MOVES|NATURE|EVS|GENDER|IVS|SHINY|LEVEL|MISC.
interface SheetEntry {
  name: string;
  species: string;
  item: string;
  ability: string;
  moves: string[];
  teraType: string;
}

// Showdown packs a name by dropping every character but letters and digits: "Heavy-Duty Boots" -> "HeavyDutyBoots".
const splitPacked = (packed: string): string => packed.replace(/([a-z\d])([A-Z])/g, '$1 $2');

function unpack(packed: string, table: Record<string, string>, shown: readonly string[]): string {
  if (!packed) return '';
  return shown.find(name => toId(name) === toId(packed)) ?? table[packed] ?? splitPacked(packed);
}

function entriesOf(packed: string): SheetEntry[] {
  return packed.split(']').map(entry => {
    const fields = entry.split('|');
    const misc = (fields[11] ?? '').split(',');
    return {
      name: fields[0] ?? '', species: fields[1] ?? '', item: fields[2] ?? '', ability: fields[3] ?? '',
      moves: (fields[4] ?? '').split(',').filter(move => move), teraType: misc[5] ?? '',
    };
  }).filter(entry => entry.name || entry.species);
}

/** An Open Team Sheet (`|showteam|p1|...`): the side's sets, public to both players. */
export function readShowteam(state: ReaderState, line: LogLine): void {
  const side = arg(line, 1);
  if (line.cmd !== 'showteam' || (side !== 'p1' && side !== 'p2')) return;
  const claimed = new Set<Member>();
  for (const entry of entriesOf(line.args.slice(2).join('|'))) applyEntry(state.sides[side], entry, claimed);
}

function speciesMember(side: SideState, species: string, claimed: Set<Member>): Member | undefined {
  const id = toId(species);
  const unclaimed = side.team.filter(member => !claimed.has(member));
  return unclaimed.find(member => [member.name, member.formName, member.entryForme].some(name => name !== null && toId(name) === id))
    ?? unclaimed.find(member => member.hidden && isFormOf(species, member.name));
}

function applyEntry(side: SideState, entry: SheetEntry, claimed: Set<Member>): void {
  const nickname = entry.species ? entry.name : null;
  const known = side.team.flatMap(member => [member.name, member.formName ?? '']);
  const species = entry.species ? unpack(entry.species, {}, known) : entry.name;
  let member = (nickname === null ? undefined : side.nicknames.get(nickname)) ?? speciesMember(side, species, claimed);
  if (!member) {
    member = newMember(species);
    side.team.push(member);
  }
  claimed.add(member);
  if (member.hidden) member.entryForme ??= species;
  addUnique(member.altNames, nickname);
  addUnique(member.nicknames, nickname);
  const shown = (kind: 'moves' | 'items' | 'abilities') => side.team.flatMap(other => other[kind]);
  if (entry.item) member.items = [unpack(entry.item, DEX.packedItems, shown('items'))];
  if (entry.ability) member.abilities = [unpack(entry.ability, DEX.packedAbilities, shown('abilities'))];
  if (entry.teraType) member.teraTypes = [entry.teraType];
  if (entry.moves.length > 0) member.moves = entry.moves.map(move => unpack(move, DEX.packedMoves, shown('moves')));
}
