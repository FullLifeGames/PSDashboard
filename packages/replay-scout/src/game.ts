import { readAbilityLine } from './ability-lines.ts';
import { toId } from './ids.ts';
import { readItemLine } from './item-lines.ts';
import { arg, identOf, readLine, type LogLine } from './log-line.ts';
import { readMoveLine } from './move-lines.ts';
import { readPostedSets } from './posted-sets.ts';
import { readShowteam } from './showteam.ts';
import { find, isFormOf, type Member, type ReaderState, type SideState } from './state.ts';
import { readTeamLine } from './team-lines.ts';
import type { GameEnd, ScoutGame, ScoutPokemon, ScoutSide, Side } from './types.ts';

interface Facts {
  format: string;
  gen: number;
  gameType: string;
  rated: boolean;
  teamPreview: boolean;
  winner: string | null;
  tie: boolean;
  end: 'forfeit' | 'timer' | null;
  faints: { side: Side; member: Member; turn: number }[];
}

const newSide = (side: Side): SideState => ({ side, player: '', team: [], nicknames: new Map() });

/** Reads one Game from its replay log: both teams, what each Pokémon showed, and how the Game went. */
export function readGame(log: string): ScoutGame {
  const state: ReaderState = {
    sides: { p1: newSide('p1'), p2: newSide('p2') }, turn: 0, owners: new Map(), active: new Map(),
    transformed: new Map(), borrowing: new Set(), reformed: new Set(), foreignItems: new Set(), eaten: null, thrown: null,
    swap: { user: null, target: null, foreignBefore: new Set() }, posted: new Set(),
  };
  const facts: Facts = {
    format: '', gen: 0, gameType: 'singles', rated: false, teamPreview: false, winner: null, tie: false, end: null, faints: [],
  };
  for (const raw of log.split('\n')) {
    const line = readLine(raw);
    if (line.args.length === 0) continue;
    readHeader(state, facts, line);
    readProgress(state, facts, line);
    // The team lines run first, so the others find the Pokémon a switch-in named.
    readTeamLine(state, line);
    readMoveLine(state, line);
    readItemLine(state, line);
    readAbilityLine(state, line);
    readPostedSets(state, line);
    readShowteam(state, line);
  }
  return gameOf(state, facts);
}

function readHeader(state: ReaderState, facts: Facts, line: LogLine): void {
  const value = arg(line, 1) ?? '';
  switch (line.cmd) {
    case 'player':
      return readPlayer(state, line);
    case 'tier':
      facts.format = value;
      return;
    case 'gen':
      facts.gen = Number(value) || 0;
      return;
    case 'gametype':
      facts.gameType = value;
      return;
    case 'rated':
      facts.rated = value === '';
      return;
    case 'teampreview':
      facts.teamPreview = true;
  }
}

// The log repeats `|player|p1|` without a name when a player leaves.
function readPlayer(state: ReaderState, line: LogLine): void {
  const value = arg(line, 1);
  const side = value === 'p1' || value === 'p2' ? state.sides[value] : null;
  if (!side || side.player || !arg(line, 2)) return;
  side.player = arg(line, 2) ?? '';
  const rating = Number(arg(line, 4));
  if (arg(line, 4) && Number.isFinite(rating)) side.rating = rating;
}

function readProgress(state: ReaderState, facts: Facts, line: LogLine): void {
  const value = arg(line, 1) ?? '';
  if (line.cmd === 'turn') state.turn = Number(value) || state.turn;
  else if (line.cmd === 'win') facts.winner = value;
  else if (line.cmd === 'tie') facts.tie = true;
  else if (line.cmd === '-message' && value.endsWith(' forfeited.')) facts.end = 'forfeit';
  else if (line.cmd === '-message' && value.endsWith(' lost due to inactivity.')) facts.end = 'timer';
  else if (line.cmd === 'faint') {
    const ident = identOf(value);
    const member = find(state, value);
    if (ident && member) facts.faints.push({ side: ident.side, member, turn: state.turn });
  }
}

const speciesOf = (member: Member): string => (member.hidden && member.entryForme ? member.entryForme : member.name);

function pokemonOf(member: Member): ScoutPokemon {
  const species = speciesOf(member);
  const forme = member.formName && member.formName !== species ? member.formName : undefined;
  return {
    species, ...(forme ? { forme } : {}),
    // A Pokémon without a nickname goes by its base species ("p2a: Floette" for Floette-Eternal).
    names: member.nicknames.filter(name => ![species, member.name, forme]
      .some(own => own && (own === name || isFormOf(own, name)))),
    abilities: member.abilities, items: member.items, teraTypes: member.teraTypes, moves: member.moves,
    lead: member.lead, brought: member.switchIns > 0,
  };
}

function sideOf(side: SideState): ScoutSide {
  return {
    side: side.side, player: side.player, ...(side.rating === undefined ? {} : { rating: side.rating }),
    team: side.team.map(pokemonOf),
    ...(side.tera ? { tera: { pokemon: speciesOf(side.tera.member), type: side.tera.type, turn: side.tera.turn } } : {}),
  };
}

function winnerOf(state: ReaderState, name: string | null): Side | null {
  if (name === null) return null;
  const sides = [state.sides.p1, state.sides.p2];
  return (sides.find(side => side.player === name) ?? sides.find(side => toId(side.player) === toId(name)))?.side ?? null;
}

function gameOf(state: ReaderState, facts: Facts): ScoutGame {
  const winner = facts.tie ? null : winnerOf(state, facts.winner);
  const end: GameEnd = facts.tie ? 'tie' : facts.winner === null ? 'unfinished' : facts.end ?? 'faint';
  return {
    format: facts.format, formatId: toId(facts.format), gen: facts.gen || Number(/Gen (\d+)/.exec(facts.format)?.[1] ?? 0),
    gameType: facts.gameType, rated: facts.rated, teamPreview: facts.teamPreview, turns: state.turn, winner, end,
    sides: [sideOf(state.sides.p1), sideOf(state.sides.p2)],
    faints: facts.faints.map(faint => ({ side: faint.side, pokemon: speciesOf(faint.member), turn: faint.turn })),
  };
}
