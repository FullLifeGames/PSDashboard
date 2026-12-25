import { BRING_CUT, type BringRanking, type BringRankingRequest, type BringSetValue } from '@fulllifegames/eval-engine';
import type { BringProgressMeter, BringRowPicks } from './bring-list-host';

export const BRING_FAILED = 'The list could not be built.';

type BringAsk = Pick<BringRankingRequest, 'count' | 'always' | 'foe'>;

export interface BringRowView {
  rank: number | null;
  label: string;
  percent: number;
  percentText: string;
  gap: string | null;
  waiting: string | null;
  badge: 'brought' | 'possible' | null;
  back: string | null;
  close: string | null;
  note: string | null;
  picks: BringRowPicks | null;
}

export interface BringListView {
  intro: string;
  note: string | null;
  rows: BringRowView[];
  rest: { title: string; reason: string; sets: string[] } | null;
  foot: string;
}

const WORDS = ['none', 'one', 'two', 'three', 'four', 'five', 'six'];
const ORDINALS = ['', 'firsts', 'seconds', 'thirds', 'fourths', 'fifths', 'sixths'];
export const countWord = (count: number): string => WORDS[count] ?? String(count);

export const bringQuestion = (player: string, count: number): string => `Which ${countWord(count)} should ${player} have brought?`;

const percentOf = (value: number): number => Math.round((value + 1) * 50);
type Cards = readonly (readonly string[])[] | undefined;

const inCardOrder = (names: readonly string[], cards: Cards = []): readonly string[] => {
  const key = [...names].sort().join('|');
  return cards.find(card => [...card].sort().join('|') === key) ?? names;
};

const joined = (names: readonly string[], cards: Cards): string => inCardOrder(names, cards).join(' + ');

function rowPicks(row: BringSetValue, cards: Cards): BringRowPicks | null {
  const { lead } = row;
  if (row.value === undefined || !lead) return null;
  return { lead: [...inCardOrder(lead, cards)], back: row.bodies.filter(body => !lead.includes(body)) };
}

function shortNotes(ranking: BringRanking, ask: BringAsk, names: { own: string; foe: string }): string | null {
  const notes: string[] = [];
  if (ask.always.length > 1) {
    const held = ask.always.map(set => ranking.sets.find(row => row.set === set)?.bodies ?? []);
    const fielded = held[0].filter(body => held.every(bodies => bodies.includes(body))).sort((a, b) => a.localeCompare(b));
    notes.push(`The log shows ${countWord(fielded.length)} of ${names.own}'s ${countWord(ask.count)}: ${fielded.join(', ')}. The rows marked possible hold ${fielded.length === 2 ? 'both' : `all ${countWord(fielded.length)}`}.`);
  }
  const guessed = Math.max(0, ...ask.foe.map(foe => foe.guessed));
  if (guessed > 0) {
    const named = [...new Set(ask.foe.flatMap(foe => foe.list.slice(foe.list.length - foe.guessed)))];
    const noun = guessed === 1 ? ORDINALS[ask.count] ?? 'guesses' : 'guesses';
    notes.push(`The log shows ${countWord(ask.count - guessed)} of ${names.foe}'s ${countWord(ask.count)}. The list plays the likeliest ${noun} (${named.join(', ')}) and blends them by usage.`);
  }
  return notes.length > 0 ? notes.join(' ') : null;
}

function leadLines(row: BringSetValue, bare: boolean, cards: Cards): Pick<BringRowView, 'label' | 'back' | 'close'> {
  if (bare) return { label: row.bodies.join(', '), back: null, close: null };
  const lead = row.lead ?? [];
  const back = row.bodies.filter(body => !lead.includes(body));
  const close = row.close?.[0];
  return {
    label: `Lead ${joined(lead, cards)}`,
    back: back.length > 0 ? `back: ${back.join(', ')}` : null,
    close: close ? `also close: lead ${joined(close, cards)}` : null,
  };
}

/** The sentences and rows of one player's list, from the engine's ranking and the request that made it. */
export function bringView(ranking: BringRanking, ask: BringAsk, names: { own: string; foe: string; cards?: Cards; leadsPlayed?: boolean }): BringListView {
  const own = ask.always.length === 1 ? 'brought' : 'possible';
  const running = ranking.playing !== undefined;
  const head = ranking.playing ?? ranking.sets.filter(row => row.value !== undefined).length;
  const shown = ranking.sets.slice(0, head).map(row => ({ row, percent: percentOf(row.value ?? row.first) }));
  const top = shown.length > 0 ? shown[0].percent : 0;
  const rows = shown.map(({ row, percent }, index): BringRowView => {
    const flagged = ask.always.includes(row.set);
    const brought = flagged && own === 'brought';
    return {
      rank: running ? null : 1 + shown.slice(0, index).filter(earlier => earlier.percent !== percent).length,
      ...leadLines(row, brought || row.value === undefined, names.cards),
      percent,
      percentText: `${percent}%`,
      gap: !running && top > percent ? `(−${top - percent}%)` : null,
      waiting: row.value === undefined ? 'quick look' : null,
      badge: flagged ? own : null,
      note: brought ? 'the lead rows at the top of the card rank this set\'s leads' : null,
      picks: rowPicks(row, names.cards),
    };
  });
  const rest = ranking.sets.slice(head);
  return {
    intro: `Ranked against the ${countWord(ask.count)} ${names.foe} brought. ${names.own} could not see them at Team Preview.`,
    note: shortNotes(ranking, ask, names),
    rows,
    rest: rest.length > 0
      ? { title: `${rest.length} more sets`, reason: 'The quick look puts these sets lower, so the engine did not play turn 1 for them.', sets: rest.map(row => row.bodies.join(', ')) }
      : null,
    foot: names.leadsPlayed ? 'The list plays turn 1 before it reads a set, as the lead rows above do.' : `The list plays turn 1 before it reads a set. ${own === 'brought' ? 'The brought set' : 'A possible set'} can therefore read differently from the bar above.`,
  };
}

/** The sentence and bar share of a running list (`null`: no number yet); the meter counts cells of its pass. */
export function bringProgress(meter: BringProgressMeter | null, setCount: number, always: readonly number[]): { text: string; percent: number | null } {
  if (!meter) return { text: `Reading all ${setCount} sets…`, percent: null };
  const percent = meter.total > 0 ? Math.round((100 * meter.done) / meter.total) : null;
  if (meter.pass === 'first' && meter.done < meter.total) return { text: `Reading all ${setCount} sets…`, percent };
  const extra = meter.beyondBest === 0 ? '' : ` and ${always.length === 1 ? 'the brought one' : 'the possible ones'}`;
  const settled = meter.pass === 'first' ? null : percent;
  return { text: `Read all ${setCount} sets. Playing turn 1 for the best ${BRING_CUT.best}${extra}…`, percent: settled };
}

/** Whether the Turn 0 card may offer the bring ranking: its lead numbers must be the built-in engine's own. */
export function bringListAllowed(card: { turn: number | null; hasLeadResult: boolean; viewingVariation: boolean; externalEngine: boolean }): boolean {
  return card.turn === 0 && card.hasLeadResult && !card.viewingVariation && !card.externalEngine;
}
