import { Teams, type PokemonSet } from '@pkmn/sim';
import { formatRules } from '@fulllifegames/replay-core';
import { blendValues, type BringWorld } from './branch/bring-worlds.ts';
import { serializePreviewPosition } from './branch/state.ts';
import { trimTeamsToBring } from './branch/team-order.ts';
import { bringSets, type BringMeter, type BringRankingRequest, type BringReading, type BringShare } from './bring-ranking.ts';
import { loadSimMods } from './forward/sim-mods.ts';
import { leadSpeciesOf } from './leads.ts';
import { solveMatrixGame } from './rank.ts';
import type { StaticRuleset } from './score/weights.ts';
import { createLocalExecutor } from './search/position.ts';
import type { EvalCellJob, EvalSettings } from './types.ts';

const CLOSE_LEAD = 0.02;

type BringGame = Pick<BringRankingRequest, 'side' | 'count' | 'format' | 'teams' | 'tera' | 'sleepClause'>;
type ForeignList = BringRankingRequest['foe'][number];

const otherSide = (side: 'p1' | 'p2'): 'p1' | 'p2' => (side === 'p1' ? 'p2' : 'p1');

/** The request of one side from the game's worlds; null where every body comes or a bring list names no set. */
export function bringRequestOf(game: BringGame, worlds: readonly BringWorld[]): BringRankingRequest | null {
  const { side, count, format, teams } = game;
  const own = teams[side];
  if (worlds.length === 0 || own.length <= count) return null;
  const foe = otherSide(side);
  const lists = new Map<string, ForeignList>();
  const always: number[] = [];
  const sets = bringSets(own.length, count).map(set => set.join());
  for (const world of worlds) {
    const trimmed = trimTeamsToBring(teams.p1, teams.p2, world, formatRules(format));
    if (trimmed[side].length !== count || trimmed[foe].length > count) return null;
    const set = sets.indexOf(trimmed[side].map(body => own.indexOf(body)).sort((a, b) => a - b).join());
    if (!always.includes(set)) always.push(set);
    const key = world[foe].join('|');
    const held = lists.get(key);
    if (held) held.weight += world.weight;
    else lists.set(key, { list: world[foe], guessed: world.guessed[foe], weight: world.weight });
  }
  return { ...game, foe: [...lists.values()], always };
}

// The simulator draws a missing gender in party order; a sorted set reads the same under every party order.
function fieldOrder(team: PokemonSet[], set: number[]): number[] {
  const keys = new Map(set.map(index => [index, Teams.pack([team[index]])]));
  return [...set].sort((a, b) => (keys.get(a)! < keys.get(b)! ? -1 : keys.get(a)! > keys.get(b)! ? 1 : a - b));
}

function previewOf(request: BringRankingRequest, bodies: number[], foe: ForeignList): string {
  const { side, format, teams } = request;
  const own = bodies.map(index => teams[side][index]);
  const both = side === 'p1' ? { p1: own, p2: teams.p2 } : { p1: teams.p1, p2: own };
  const lists = { [side]: own.map(body => body.name || body.species), [otherSide(side)]: foe.list } as { p1: string[]; p2: string[] };
  const guessed = { p1: 0, p2: 0, [otherSide(side)]: foe.guessed };
  const trimmed = trimTeamsToBring(both.p1, both.p2, { ...lists, guessed }, formatRules(format));
  if (trimmed[otherSide(side)].length > foe.list.length) throw new Error('bring list: the opponent\'s list names no set of its team');
  const serialized = serializePreviewPosition(format, trimmed.p1, trimmed.p2);
  if (!serialized) throw new Error(`bring list: ${format} starts without Team Preview`);
  return serialized;
}

interface LeadValue { positions: number[]; names: string[]; value: number }
interface SetGame { value: number; leads: LeadValue[] }

async function solveSet(
  request: BringRankingRequest, ruleset: StaticRuleset, pass: BringShare['pass'], serialized: string, onCells: (done: number, total: number) => void,
): Promise<SetGame> {
  const { side, tera, sleepClause } = request;
  const executor = createLocalExecutor(serialized, ruleset);
  const { p1, p2 } = await executor.choices(tera, undefined, sleepClause);
  const deepen: EvalSettings = { depth: 1, samples: 1, mode: 'matrix', prove: false, tera, sleepClause, ruleset };
  const jobs = p1.flatMap((first, i) => p2.map((second, j): EvalCellJob => ({
    i, j, p1Choice: first.choice, p2Choice: second.choice, samples: 1, ...(pass === 'played' ? { plain: true, deepen, everyAction: true } : {}),
  })));
  onCells(0, jobs.length);
  const values = p1.map(() => p2.map(() => 0));
  for (const cell of await executor.evalCells(jobs, done => onCells(done, jobs.length))) values[cell.i][cell.j] = cell.value;
  const { value, p1Mix, p2Mix } = solveMatrixGame(values);
  const ev = side === 'p1'
    ? values.map(row => row.reduce((sum, cell, j) => sum + cell * p2Mix[j], 0))
    : p2.map((_, j) => -values.reduce((sum, row, i) => sum + row[j] * p1Mix[i], 0));
  const leads = (side === 'p1' ? p1 : p2).map((option, index) => {
    const names = leadSpeciesOf(option.label);
    return { positions: [...option.choice.replace(/^team /, '')].slice(0, names.length).map(digit => Number(digit) - 1), names, value: ev[index] };
  });
  return { value: side === 'p1' ? value : -value, leads };
}

function readingOf(share: BringShare, set: number, bodies: number[], games: SetGame[], weights: number[]): BringReading {
  const { leads } = games[weights.indexOf(Math.max(...weights))];
  const nameOf = new Map(leads.flatMap(lead => lead.positions.map((position, index) => [bodies[position], lead.names[index]] as const)));
  const named = (indices: number[]): string[] => [...indices].sort((a, b) => a - b).map(index => nameOf.get(index)!);
  const reading: BringReading = { set, pass: share.pass, bodies: named(bodies), value: blendValues(games.map(game => game.value), weights) };
  if (share.pass === 'first') return reading;
  const [best, ...rest] = [...leads].sort((a, b) => b.value - a.value);
  const leadOf = (lead: LeadValue) => named(lead.positions.map(position => bodies[position]));
  return { ...reading, lead: leadOf(best), close: rest.filter(lead => best.value - lead.value <= CLOSE_LEAD).map(leadOf) };
}

/** Reads a share's sets, each its own matrix game of leads; `onReading` fires per set, `onMeter` per cell. */
export async function readBringSets(
  request: BringRankingRequest, ruleset: StaticRuleset, share: BringShare,
  onReading?: (reading: BringReading) => void, onMeter?: (meter: BringMeter) => void,
): Promise<BringReading[]> {
  await loadSimMods(request.format);
  const { pass, sets } = share;
  const all = bringSets(request.teams[request.side].length, request.count);
  const weights = request.foe.map(foe => foe.weight);
  const readings: BringReading[] = [];
  let games = 0;
  for (const set of sets) {
    const bodies = fieldOrder(request.teams[request.side], all[set]);
    const solved: SetGame[] = [];
    for (const foe of request.foe) {
      solved.push(await solveSet(request, ruleset, pass, previewOf(request, bodies, foe), (done, cells) => {
        if (done > 0 || games === 0) onMeter?.({ pass, done: games * cells + done, total: sets.length * request.foe.length * cells });
      }));
      games += 1;
    }
    const reading = readingOf(share, set, bodies, solved, weights);
    readings.push(reading);
    onReading?.(reading);
  }
  return readings;
}
