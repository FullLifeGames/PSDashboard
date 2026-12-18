import type { PokemonSet } from '@pkmn/sim';
import type { TeraAllowance } from './types.ts';

// Free of simulator imports: the main chunk ranks the readings its workers send (`bring-readings.ts`).

/** What a bring list asks: every set `side` could have brought against the bodies the opponent brought. */
export interface BringRankingRequest {
  side: 'p1' | 'p2';
  count: number;
  format: string;
  /** The whole teams; a set's index counts the subsets of `teams[side]` in the order of `bringSets`. */
  teams: { p1: PokemonSet[]; p2: PokemonSet[] };
  /** The opponent's bring lists with the share of each; more than one only where the log shows too few bodies. */
  foe: { list: string[]; guessed: number; weight: number }[];
  /** The sets that keep a ranked row whatever they read, likeliest first; `BRING_CUT.always` of them count. */
  always: number[];
  tera: TeraAllowance;
  sleepClause: boolean;
}

/** `first` reads the start of turn 1, `played` plays turn 1; values of the two passes do not compare. */
export type BringPass = 'first' | 'played';

export interface BringShare { pass: BringPass; sets: number[] }

/** One set read in one pass, from the side's own view (-1 to 1); the leads are read in the pass `played` alone. */
export interface BringReading { set: number; pass: BringPass; bodies: string[]; value: number; lead?: string[]; close?: string[][] }

export interface BringMeter { pass: BringPass; done: number; total: number }

export interface BringSetValue {
  set: number;
  bodies: string[];
  first: number;
  value?: number;
  lead?: string[];
  /** The other leads within one point of `lead`, best first. */
  close?: string[][];
}

export interface BringRanking {
  side: 'p1' | 'p2';
  count: number;
  sets: BringSetValue[];
  playing?: number;
}

/** How many sets get turn 1 played: the best of the first reading and the ones the request always ranks. */
export const BRING_CUT = { best: 7, always: 3 } as const;

/** Every `count`-subset of a team as ascending body indices, in lexicographic order. */
export function bringSets(teamSize: number, count: number): number[][] {
  const sets: number[][] = [];
  const pick = (from: number, chosen: number[]) => {
    if (chosen.length === count) {
      sets.push(chosen);
      return;
    }
    for (let index = from; index < teamSize; index++) pick(index + 1, [...chosen, index]);
  };
  pick(0, []);
  return sets;
}

const bodiesKey = (reading: BringReading): string => [...reading.bodies].sort().join('|');

// Equal values fall to the bodies' names: a set's index moves with the party order.
function byValue(a: BringReading, b: BringReading): number {
  if (a.value !== b.value) return b.value - a.value;
  const [first, second] = [bodiesKey(a), bodiesKey(b)];
  return first < second ? -1 : first > second ? 1 : a.set - b.set;
}

function setsToPlay(request: BringRankingRequest, first: BringReading[]): number[] {
  const best = [...first].sort(byValue).slice(0, BRING_CUT.best).map(reading => reading.set);
  return [...new Set([...best, ...request.always.slice(0, BRING_CUT.always)])];
}

/** Ranks every set, played ones first; `onPartial` gets each step, `playing` rows first in first-pass order. */
export async function bringRanking(
  request: BringRankingRequest,
  read: (share: BringShare, onReading: (reading: BringReading) => void) => Promise<BringReading[]>,
  onPartial?: (ranking: BringRanking) => void,
): Promise<BringRanking> {
  const { side, count } = request;
  const sets = bringSets(request.teams[side].length, count).map((_, set) => set);
  const first = await read({ pass: 'first', sets }, () => undefined);
  const toPlay = setsToPlay(request, first);
  const firstOf = new Map(first.map(reading => [reading.set, reading.value]));
  const rowOf = ({ set, bodies, value, lead, close }: BringReading): BringSetValue => ({ set, bodies, first: firstOf.get(set)!, value, lead, close });
  const waiting = first.filter(reading => toPlay.includes(reading.set)).sort(byValue).map(({ set, bodies, value }) => ({ set, bodies, first: value }));
  const rest = first.filter(reading => !toPlay.includes(reading.set)).sort(byValue).map(({ set, bodies, value }) => ({ set, bodies, first: value }));
  const done = new Map<number, BringSetValue>();
  const partial = (): BringRanking => ({ side, count, playing: waiting.length, sets: [...waiting.map(row => done.get(row.set) ?? row), ...rest] });
  onPartial?.(partial());
  const played = await read({ pass: 'played', sets: toPlay }, reading => {
    if (!onPartial || reading.pass !== 'played') return;
    done.set(reading.set, rowOf(reading));
    onPartial(partial());
  });
  return { side, count, sets: [...[...played].sort(byValue).map(rowOf), ...rest] };
}
