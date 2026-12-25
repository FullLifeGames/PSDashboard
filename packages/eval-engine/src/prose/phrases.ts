import type { HeldSlot, NoChoiceSlot, SideAnalysis } from '../analysis.ts';
import type { KoOddsInfo } from '../types.ts';
import { actedLabel, splitCombinedLabel, standInSlots } from '../turn-analysis/played-match.ts';
import { caughtWords, heldWords } from './held-words.ts';
import { chanceGapText, winDeltaText, winPctText } from '../winprob.ts';

export const phrase = (label: string): string => {
  const slots = splitCombinedLabel(label);
  if (slots.length < 2 || !slots.some(part => part.startsWith('→ '))) {
    return label.startsWith('→ ') ? `switching to ${label.slice(2)}` : label;
  }
  return slots
    .map(part => (part.startsWith('→ ') ? { verb: 'switching to', object: part.slice(2) } : { verb: 'playing', object: part }))
    .map((slot, index, all) => (index > 0 && all[index - 1].verb === slot.verb ? slot.object : `${slot.verb} ${slot.object}`))
    .join(' and ');
};

/** An opponent reply label as prose; a singles reply keeps its raw label, which the singles pins read. */
export const phraseReplies = (label: string): string => (splitCombinedLabel(label).length > 1 ? phrase(label) : label);

/** The hindsight sentence; a doubles pair reads in brackets, since a bare "Against playing ..." does not parse. */
export const hindsightLine = (read: { response: string; against: string; gain: number }): string => {
  const lead = splitCombinedLabel(read.against).length > 1
    ? `Against what was clicked (${phrase(read.against)})`
    : `Against ${phrase(read.against)}`;
  return `${lead}, ${phrase(read.response)} was worth ${winDeltaText(read.gain)} more.`;
};

export const playedVerb = (label: string): string =>
  splitCombinedLabel(label)
    .map(part => (part.startsWith('→ ') ? { verb: 'switched to', object: part.slice(2) } : { verb: 'played', object: part }))
    .map((slot, index, slots) => (index > 0 && slots[index - 1].verb === slot.verb ? slot.object : `${slot.verb} ${slot.object}`))
    .join(' and ');

export const percentBelowSure = (odds: number): number => (odds >= 1 ? 100 : Math.min(99, Math.round(odds * 100)));

type ForcedCaveat = 'none' | 'barring-crit' | 'middle-roll' | 'sampled-rolls';

export const caveatWords = (caveat: ForcedCaveat): string =>
  caveat === 'barring-crit' ? ', barring a crit' : caveat === 'middle-roll' ? ', on the middle damage roll' : caveat === 'sampled-rolls' ? ' on the sampled rolls' : '';

export function forcedQualifier(forced: { mass: number; caveat: ForcedCaveat }): string {
  const tail = caveatWords(forced.caveat);
  if (forced.mass >= 1) return tail;
  const share = percentBelowSure(forced.mass);
  return forced.caveat === 'sampled-rolls' ? ` in ${share}% of the sampled rolls` : ` in ${share}% of the rolls${tail}`;
}

interface ForcedLean {
  delay?: string;
  delayName?: string;
  choiceNames?: { first: string; partner?: string };
}

/** A result cached without the stall's name says "a repeated stalling move". */
export function delayClause(forced: ForcedLean, past = false): string {
  if (!forced.delay) return '';
  return `; a repeated ${forced.delayName ?? 'stalling move'} only ${past ? 'delayed' : 'delays'} it`;
}

/** Names the winning choice when the proof wins through one the search never listed (a sure strike, doubles only). */
export function choiceSentence(forced: ForcedLean, past = false): string {
  const names = forced.choiceNames;
  if (!names) return '';
  const beside = names.partner ? `, with ${names.partner} beside it` : '';
  return ` The winning line ${past ? 'was' : 'is'} ${names.first}, which ${past ? 'struck' : 'strikes'} first${beside}.`;
}

/** The near-decided click: "sure KO" only at odds 1, else an "N% roll" (99.5% is no sure KO). */
export const rollText = (odds: number): string => (odds >= 1 ? 'sure KO' : `${percentBelowSure(odds)}% roll`);

export const choiceNoun = (label: string): string =>
  splitCombinedLabel(label)
    .map(part => (part.startsWith('→ ') ? `switch to ${part.slice(2)}` : part))
    .join(' and ');

/** The engine's stand-in label names what it graded, not what happened, so a sentence says this instead. */
export const NEVER_ACTED_WORDS = 'knocked out before it moved, so the log shows no choice';

export const GAME_ENDED_WORDS = 'cut off by the end of the game, so the log shows no choice';

/** The played label without the slots that had no choice. */
export const playedLabel = (side: SideAnalysis): string => actedLabel(side.played!.label, standInSlots(side));

/** "<Pokémon> was <reason>" when the one slot without a choice has a name, else "<owner> partner was <reason>". */
export const partnerWas = (owner: string, side: SideAnalysis): string => {
  const [slot] = side.noChoiceSlots!;
  const subject = side.noChoiceSlots!.length === 1 && slot.name ? slot.name : `${owner} partner`;
  if (slot.reason === 'caught') return caughtWords(slot.move!, subject);
  return `${subject} was ${slot.reason === 'fell' ? NEVER_ACTED_WORDS : GAME_ENDED_WORDS}`;
};

const standInWords = (owner: string, side: SideAnalysis): string => {
  const held = side.heldSlots ?? [];
  const heldText = held.length === 1 ? heldWords(held[0], held[0].name ?? 'Its partner') : 'its partner could not move';
  if (!held.length) return partnerWas(owner, side);
  return side.noChoiceSlots?.length ? `${partnerWas(owner, side)}; ${heldText}` : heldText;
};

export const cameInstead = (name: string, side: SideAnalysis): string => {
  if (side.neverActed) return `${side.fallenName ?? name} was ${NEVER_ACTED_WORDS}`;
  return standInSlots(side).length
    ? `${phrase(playedLabel(side))} came instead (${standInWords(`${name}'s`, side)})`
    : `${phrase(side.played!.label)} came instead`;
};

export const playedBest = (side: SideAnalysis) =>
  side.played !== null && side.best !== null && side.played.choice === side.best.choice;

/** The true best, unless it is mechanically null and a co-optimal one exists; `swapped` says to drop the PV line. */
export const displayBest = (side: SideAnalysis): { label: string; ev: number; swapped: boolean } => {
  const shown = side.bestNull?.alternative ?? side.best!;
  return { label: actedLabel(shown.label, side.noChoiceSlots), ev: shown.ev, swapped: !!side.bestNull?.alternative };
};

/** Regret is best minus played ev on the [−1, 1] score scale, so it reaches 2; above this the card shows chances. */
export const REGRET_SPAN_MIN = 1;

/** A grade's size as the card prints it: the gap of the two printed chances, above `REGRET_SPAN_MIN` both. */
export const regretText = (regret: number, from: number, to: number, faintedFraction?: number | null): string =>
  regret > REGRET_SPAN_MIN ? `${winPctText(from, faintedFraction)} to ${winPctText(to, faintedFraction)}` : chanceGapText(from, to, faintedFraction);

/** The grade fields a misplay row adds to its text. */
export interface MisplayExtras {
  /** The body fell before it moved; `played` is the engine's stand-in label, so the display gives its chance. */
  neverActed?: { ev: number; faintedFraction?: number };
  noChoice?: (NoChoiceSlot | HeldSlot)[];
  /** The two values the grade reads (shown best, played) and the share they print at. */
  span?: { from: number; to: number; faintedFraction?: number };
}

export const regretSpanFor = (side: SideAnalysis): Pick<MisplayExtras, 'span'> =>
  side.played && side.best
    ? { span: { from: displayBest(side).ev, to: side.played.ev, ...(side.faintedFraction === undefined ? {} : { faintedFraction: side.faintedFraction }) } }
    : {};

export const neverActedFor = (side: SideAnalysis): Pick<MisplayExtras, 'neverActed'> =>
  side.neverActed && side.played
    ? { neverActed: { ev: side.played.ev, ...(side.faintedFraction === undefined ? {} : { faintedFraction: side.faintedFraction }) } }
    : {};

const noChoiceFor = (side: SideAnalysis): Pick<MisplayExtras, 'noChoice'> =>
  standInSlots(side).length > 0 ? { noChoice: [...(side.noChoiceSlots ?? []), ...(side.heldSlots ?? [])].sort((a, b) => a.slot - b.slot) } : {};

export const misplayExtrasFor = (side: SideAnalysis) => ({ ...regretSpanFor(side), ...neverActedFor(side), ...noChoiceFor(side) });

export const nullNote = (side: SideAnalysis): string =>
  side.bestNull && !side.bestNull.alternative && side.best
    ? ` (A caveat: ${side.best.label} does nothing here because ${side.bestNull.reason}; it only pays against the rest of the team.)`
    : '';

export function koPhrase(odds: { accuracy: number; killFraction: number }): string {
  const acc = Math.round(odds.accuracy * 100);
  const kill = Math.round(odds.killFraction * 100);
  const art = (n: number) => (n === 8 || n === 11 || n === 18 || (n >= 80 && n <= 89) ? 'an' : 'a');
  if (odds.accuracy < 1 && odds.killFraction < 1) return `${art(acc)} ${acc}% roll into a ~${kill}% kill range`;
  if (odds.killFraction < 1) return `kills ~${kill}% of the time`;
  return `${art(acc)} ${acc}% roll to connect`;
}

export const oddsPart =(name: string, odds: KoOddsInfo, copula: 'was' | 'is') =>
  `${phrase(odds.label ?? name)} ${odds.killFraction < 1 && odds.accuracy === 1 ? koPhrase(odds) : `${copula} ${koPhrase(odds)}`}`;

const standInFill = (side: SideAnalysis, odds: KoOddsInfo): boolean =>
  playedLabel(side) !== side.played!.label && standInSlots(side).some(({ slot }) => slot === odds.attacker?.slot);

export const clickOdds = (side: SideAnalysis) => (side.neverActed || side.hitStopped?.played ? undefined : side.played?.koOdds);

export const oddsNote = (side: SideAnalysis): string => {
  const shown = displayBest(side);
  const shownOdds = side.bestNull?.alternative ? side.bestNull.alternative.koOdds : side.best?.koOdds;
  const parts: string[] = [];
  const odds = clickOdds(side);
  if (odds && !standInFill(side, odds) && side.played!.choice !== side.best?.choice) parts.push(oddsPart(playedLabel(side), odds, 'was'));
  if (shownOdds && !side.hitStopped?.best) parts.push(oddsPart(shown.label, shownOdds, 'is'));
  return parts.length > 0 ? ` (True odds: ${[...new Set(parts)].join('; ')}.)` : '';
};

export function conditionalNote(side: SideAnalysis): string {
  const conditional = side.conditional;
  if (!conditional || !side.best) return '';
  const segments = [
    conditional.bestWhen
      ? `${phrase(displayBest(side).label)} is the pick only if you expect ${phraseReplies(conditional.bestWhen)}`
      : null,
    conditional.mixWhen ? `${phrase(conditional.mixLabel)} covers ${phraseReplies(conditional.mixWhen)}` : null,
  ].filter((segment): segment is string => segment !== null);
  return ` The engine's own equilibrium leans ${phrase(conditional.mixLabel)} ` +
    `(${Math.round(conditional.mixWeight * 100)}%)${segments.length > 0 ? `: ${segments.join('; ')}` : ''}.`;
}

/** One-line exploitative read: the payoff spread stays visible, since a read is a priced gamble, not a mean. */
export function formatRead(read: {
  choice: { label: string };
  net: number;
  breakdown: { label: string; prob: number; value: number }[];
}, faintedFraction?: number | null): string {
  const target = read.choice.label.startsWith('→ ')
    ? `switch ${read.choice.label.slice(2)}`
    : read.choice.label;
  const parts = read.breakdown
    .map(entry => `${winPctText(entry.value, faintedFraction)} if ${entry.label} (${Math.round(entry.prob * 100)}% likely)`)
    .join(', ');
  return `Read: ${target}${parts ? `; ${parts}` : ''}; net ${winPctText(read.net, faintedFraction)}.`;
}
