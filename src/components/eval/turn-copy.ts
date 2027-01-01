import { actedLabel, splitCombinedLabel, clickText, caughtWords, shownTarget, chanceGapText, heldWords, REGRET_SPAN_MIN, regretText, standInSlots, TIER_THRESHOLDS, type EvalLine, type EvalResult, type HeldSlot, type LeadSideAnalysis, type NoChoiceSlot, type SideAnalysis, type TurnAnalysis, type RankedChoice, winDeltaText, winPctText } from '@fulllifegames/eval-engine';
import { rulesDex, type GameRules } from '@fulllifegames/replay-core';
import type { LineNoChoice, RowValues } from '../../lib/line-view';
import { linesForMode, worstReply, type WorstReply } from '../../lib/worst-reply';

/** The floor appears only as a labeled risk clause, and only when the row gave up mistake-sized safety. */
export const RISK_DISPLAY_GAP = TIER_THRESHOLDS.mistake;
export const evTitle = (name: string) =>
  `${name}'s win probability with this choice against balanced play; higher is better for ${name}.`;
/** Played-vs-engine EV gaps under this are display noise: the picks are equivalent. */
export const ENGINE_EQUIVALENT_EPSILON = 0.01;

function playedRawLabel(side: SideAnalysis): string | undefined {
  return side.playedRaw?.kind === 'switch'
    ? `→ ${side.playedRaw.species ?? side.playedRaw.name}`
    : side.playedRaw?.name;
}

const SIMULATOR_CHOOSABLE_TARGETS: ReadonlySet<string> = new Set(['normal', 'any', 'adjacentAlly', 'adjacentAllyOrSelf', 'adjacentFoe']);

const picksTarget = (rules: GameRules, moveName: string): boolean =>
  SIMULATOR_CHOOSABLE_TARGETS.has(rulesDex(rules.gen, rules.mod).moves.get(moveName).target);

export function playedSlotsLabel(side: SideAnalysis, own?: readonly string[], foe?: readonly string[], host?: { readonly rules: GameRules }): string | undefined {
  const targetOf = (loc: number | null | undefined): string | undefined => {
    const name = loc ? (loc > 0 ? foe?.[loc - 1] : own?.[-loc - 1]) : undefined;
    return name ? shownTarget(name, loc!, foe ?? []) : undefined;
  };
  return side.playedSlots
    ?.filter((action): action is NonNullable<typeof action> => action !== null && !action.caughtBy)
    .map(action => {
      if (action.kind === 'switch') return `→ ${action.species ?? action.name}`;
      const target = action.targetLoc && (!host || picksTarget(host.rules, action.name)) ? targetOf(action.targetLoc) : undefined;
      return clickText(action.name, action.tera ? 'terastallize' : action.mega ? 'mega' : action.ultra ? 'ultra' : null, target);
    })
    .join(' + ');
}

/** Deliberate copies of `NEVER_ACTED_WORDS` and `GAME_ENDED_WORDS` (prose/phrases.ts); copies.spec.ts compares them. */
export const NEVER_ACTED_WORDS = 'knocked out before it moved, so the log shows no choice';
export const GAME_ENDED_WORDS = 'cut off by the end of the game, so the log shows no choice';

export function neverActedText(side: { played: { ev: number } | null; faintedFraction?: number }, pokemon?: string): string {
  return `${pokemon ? `${pokemon} was ` : ''}${NEVER_ACTED_WORDS}${side.played ? ` · staying in ${winPctText(side.played.ev, side.faintedFraction)}` : ''}`;
}

type StandIn = NoChoiceSlot | HeldSlot;

function slotWords(entry: StandIn, name: string): string {
  const { reason } = entry;
  if (reason === 'fell') return `${name} was ${NEVER_ACTED_WORDS}`;
  if (reason === 'ended') return `${name} was ${GAME_ENDED_WORDS}`;
  if (reason === 'caught') return caughtWords((entry as NoChoiceSlot).move!, name);
  return heldWords(entry as HeldSlot, name);
}

export function standInsOf(side: Pick<SideAnalysis, 'noChoiceSlots' | 'heldSlots' | 'prevented' | 'playedSlots'>): StandIn[] {
  const held = side.heldSlots ?? (side.prevented && side.prevented !== 'faint' && !side.playedSlots ? [{ slot: 0, reason: side.prevented }] : []);
  return [...(side.noChoiceSlots ?? []), ...held].sort((a, b) => a.slot - b.slot);
}

export function noChoiceText(slots: readonly StandIn[], names?: readonly string[]): string {
  return slots.map(entry => slotWords(entry, names?.[entry.slot] || `Slot ${String.fromCharCode(65 + entry.slot)}`)).join(' · ');
}

export function neverActedOf(analysis: Pick<TurnAnalysis, 'p1' | 'p2'> | null | undefined): { p1: boolean; p2: boolean } | undefined {
  return analysis ? { p1: analysis.p1.neverActed === true, p2: analysis.p2.neverActed === true } : undefined;
}

/** The line note per side whose slot had no choice, null without an analysis. */
export function noChoiceOf(analysis: Pick<TurnAnalysis, 'p1' | 'p2'> | null | undefined, names?: { p1?: readonly string[]; p2?: readonly string[] }): { p1?: LineNoChoice; p2?: LineNoChoice } | undefined {
  if (!analysis) return undefined;
  const of = (key: 'p1' | 'p2'): { p1?: LineNoChoice; p2?: LineNoChoice } => {
    const slots = standInsOf(analysis[key]);
    return slots.length ? { [key]: { slots: standInSlots(analysis[key]), words: noChoiceText(slots, names?.[key]) } } : {};
  };
  return { ...of('p1'), ...of('p2') };
}

function unheldText(side: SideAnalysis, slotText: string | undefined): string {
  if (side.played) return `${side.played.label} (${winPctText(side.played.ev, side.faintedFraction)})`;
  if (slotText) return `${slotText} (not among the engine's candidates)`;
  if (side.playedRaw) return `${playedRawLabel(side)} (not among the engine's options)`;
  return side.prevented === 'faint' ? 'fainted before its action came out' : 'choice never surfaced';
}

export function playedTextFor(side: SideAnalysis, names?: readonly string[], foeNames?: readonly string[], host?: { readonly rules: GameRules }): { acted: boolean; playedText: string; noChoice?: string } {
  if (side.neverActed) return { acted: false, playedText: neverActedText(side, names?.[0]) };
  if (side.playedRaw?.caughtBy) return { acted: false, playedText: caughtWords(side.playedRaw.caughtBy, names?.[0] || 'its Pokémon') };
  const slotText = playedSlotsLabel(side, names, foeNames, host);
  const standIn = standInsOf(side);
  if (standIn.length) {
    const noChoice = noChoiceText(standIn, names);
    const shown = slotText ?? (side.playedSlots ? '' : side.played?.label);
    if (!shown) return { acted: false, playedText: noChoice };
    return { acted: true, playedText: `${shown}${side.played ? ` (${winPctText(side.played.ev, side.faintedFraction)})` : ''}`, noChoice };
  }
  const acted = Boolean(side.played || slotText || side.playedRaw);
  return { acted, playedText: unheldText(side, slotText) };
}

/** For a read the SAFE line (max floor), not the ev-best: "better" would credit what the read outperformed. */
export function comparisonTarget(side: SideAnalysis, best: RankedChoice) {
  const asSafe = side.riskUnpunished || side.riskPaidOff;
  const target = asSafe ? side.safe ?? best : best;
  const swapped = !asSafe ? side.bestNull?.alternative ?? null : null;
  const value = asSafe ? target.worstCase : swapped?.ev ?? target.ev;
  return { asSafe, target, swapped, value };
}

/** A side's engine choice: `label` finds its line, `shown` is the text; the Game review takes only its line. */
export function engineChoice(side: SideAnalysis): { label: string; shown: string; value: number; word: 'engine' | 'safe' } | null {
  const best = side.best;
  if (!best) return null;
  const named = (label: string, value: number, word: 'engine' | 'safe') =>
    ({ label, shown: word === 'engine' ? actedLabel(label, side.noChoiceSlots) : label, value, word });
  if (side.tier !== 'mistake' && side.tier !== 'blunder') return named(best.label, best.ev, 'engine');
  const { asSafe, target, swapped, value } = comparisonTarget(side, best);
  return named(swapped ? swapped.label : target.label, value, asSafe ? 'safe' : 'engine');
}

/** A line is the engine's only when it is the line of the card's engine choice (a blend keeps the heaviest world). */
export function cardLines(lines: readonly EvalLine[], analysis: Pick<TurnAnalysis, 'p1' | 'p2'> | null | undefined): EvalLine[] {
  if (!analysis) return [...lines];
  return lines.flatMap((line): EvalLine[] => {
    const engine = engineChoice(analysis[line.side]);
    const roles = line.for.filter(role => role !== 'engine' || engine === null || engine.label === line.label);
    if (roles.length === 0) return [];
    return [roles.length === line.for.length ? line : { ...line, for: roles }];
  });
}

export const usualLines = (result: Pick<EvalResult, 'lines'>, analysis: Pick<TurnAnalysis, 'p1' | 'p2'> | null | undefined): EvalLine[] => linesForMode(cardLines(result.lines ?? [], analysis), false);

export function rowValueTexts(analysis: Pick<TurnAnalysis, 'p1' | 'p2'> | null | undefined): { p1?: RowValues; p2?: RowValues } | undefined {
  if (!analysis) return undefined;
  const of = (side: SideAnalysis): RowValues => {
    const engine = engineChoice(side);
    return {
      ...(engine ? { engine: winPctText(engine.value, side.faintedFraction) } : {}),
      ...(side.played ? { played: winPctText(side.played.ev, side.faintedFraction) } : {}),
    };
  };
  return { p1: of(analysis.p1), p2: of(analysis.p2) };
}

export const lineWord = ({ variation, whatIf }: { variation: boolean; whatIf: boolean }): string =>
  (variation ? 'variation' : whatIf ? 'what if' : 'main line');

/** Names the run's position, never the pointer's; on an open replacement it names the turn the frame shows. */
export function resultPositionLabel(
  resultTag: string | null, screen: { viewTurn: number; viewingVariation: boolean; whatIfTurn?: number | null }, replacement = false,
): string {
  const match = resultTag === null ? null : /^(main|variation):(\d+)$/.exec(resultTag);
  const turn = match ? Number(match[2]) : screen.viewTurn;
  const variation = match ? match[1] === 'variation' : screen.viewingVariation;
  const line = lineWord({ variation, whatIf: turn === screen.whatIfTurn });
  return match && replacement ? `Replacement after turn ${turn - 1} · ${line}` : `Turn ${turn} · ${line}`;
}

/** The chip is the gap of the grade's own pair, in a read's frame too; over a regret of 1 it names both chances. */
export function regretView(name: string, side: SideAnalysis, regret: number): { text: string; title: string } {
  const from = side.best ? (side.bestNull?.alternative ?? side.best).ev : undefined;
  const to = side.played?.ev;
  if (from === undefined || to === undefined) {
    return { text: winDeltaText(-regret), title: `${name} gave up this much win probability vs the engine's best.` };
  }
  const text = regretText(regret, from, to, side.faintedFraction);
  if (regret <= REGRET_SPAN_MIN) return { text, title: `${name} gave up this much win probability vs the engine's best.` };
  return {
    text,
    title: `${name}'s win chance fell from ${winPctText(from, side.faintedFraction)} with the engine's line to ${winPctText(to, side.faintedFraction)} with the played choice ` +
      `(regret ${regret.toFixed(2)} on the score scale from −1 to 1).`,
  };
}

export const exploreTitle = (opponentReads = false, reply?: string): string => opponentReads
  ? `Play this turn in a variation; the opponent reads your move and ${reply ? `answers with ${reply}` : 'plays the reply the search rates lowest for it'}.`
  : 'Play this turn in a variation; the opponent plays its top choice.';

type RowLines = { result: EvalResult | null | undefined; side: 'p1' | 'p2' };

export function readsReply(opponentReads: boolean | undefined, rowLines: RowLines | undefined, row: RankedChoice): WorstReply | null {
  return opponentReads && rowLines?.result ? worstReply(rowLines.result, rowLines.side, row) : null;
}

export function readsWorstLabel(reads: WorstReply | null, row: RankedChoice): { label: string; title?: string } | null {
  if (!row.punishedBy) return null;
  if (!reads || reads.reply.label === row.punishedBy) return { label: row.punishedBy };
  const lead = 'The reply the opponent plays when it reads this move';
  return {
    label: reads.reply.label,
    title: reads.basis === 'cell'
      ? `${lead}. The lowest cell of the row, ${row.punishedBy}, rests on a thinly searched cell.`
      : `${lead}: its best choice, because the row's lowest cell, ${row.punishedBy}, matches no ranked reply.`,
  };
}

const LOWER_WORDS = { inaccuracy: 'only an inaccuracy', mistake: 'only a mistake', blunder: 'only a blunder' } as const;

export function guessView(side: SideAnalysis): { text: string; title: string } | null {
  if (!side.guess) return null;
  const [{ species, move }] = side.guess.moves;
  const pair = splitCombinedLabel(side.played?.label ?? '').length > 1;
  return {
    text: `rests on a guess: ${pair ? `${species}'s ${move}` : move}`,
    title: `Without the moves the replay never shows, this is ${side.tier ? LOWER_WORDS[side.tier] : 'no mistake'}. ` +
      'If you know the real set, enter it in the team editor.',
  };
}

export function inaccuracyView(side: Pick<SideAnalysis, 'best' | 'played' | 'faintedFraction' | 'regret'>): { text: string; title: string } {
  const regret = side.regret ?? 0;
  const { best, played } = side;
  const text = best && played ? chanceGapText(best.ev, played.ev, side.faintedFraction) : winDeltaText(-regret);
  const lead = best ? `${best.label} was a touch better: a minor imprecision, not a mistake.` : 'A minor imprecision, not a mistake.';
  return {
    text,
    title: `${lead} The size is the gap of the two win chances shown; the grade rests on a regret of ${regret.toFixed(2)} on the score scale (${TIER_THRESHOLDS.inaccuracy.toFixed(2)} or more).`,
  };
}

export function leadGradeSize(side: Pick<LeadSideAnalysis, 'best' | 'played' | 'regret'>): string {
  return side.best && side.played ? chanceGapText(side.best.ev, side.played.ev) : winDeltaText(-(side.regret ?? 0));
}
