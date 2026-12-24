import { actedLabel, caughtWords, heldWords, type ForcedWinCaveat, type HeldSlot, type NoChoiceSlot, type WinStep } from '@fulllifegames/eval-engine';
import type { WinPathsRun } from './win-paths-host';
import { activeNamesAt, lineBlocks, rankWords, type LineBlockView, type LinesHost } from './line-view';

type Side = 'p1' | 'p2';

const TURNS = 3;
const turnWords = (turns: number): string => `${turns} turn${turns === 1 ? '' : 's'}`;

export type WinStepKind = WinStep['kind'];
export interface WinStepView {
  kind: WinStepKind;
  title: string;
  headline: string | null;
  lineNote: string | null;
  empty: string | null;
  block: LineBlockView | null;
}

export interface WinPathsViewContext {
  turn: number;
  playerNames: [string, string];
  doubles: boolean;
  host: LinesHost;
  side: Side;
  question?: 'lost' | 'proof';
  turns?: number;
  mass?: number;
  proofMass?: number;
  playedLabel: string | null;
  /** The loser was knocked out before it moved: `playedLabel` stands in for a choice the log does not show. */
  playedNeverActed?: boolean;
  playedNoChoice?: readonly NoChoiceSlot[];
  playedHeld?: readonly HeldSlot[];
}

export { rankWords };

export function chanceText(chance: number): string {
  const percent = chance * 100;
  return `${percent < 20 ? (Math.round(percent * 10) / 10).toString() : Math.round(percent).toString()} %`;
}

export const proofShare = (mass: number): string => `${mass >= 1 ? 100 : Math.min(99, Math.round(mass * 100))} %`;

const NONE = `None within ${TURNS} turns.`;
const NONE_LUCK = `None within ${TURNS} turns at 1 in 1,000 or better.`;
const noProof = (turns: number): string => `The proof did not replay within ${turnWords(turns)}.`;
const STOPPED = 'Stopped at the search limit; nothing found so far.';
const FAILED = 'This step could not run.';

function emptySentence(step: WinStep, ctx: WinPathsViewContext): string | null {
  if (step.status === 'found') return null;
  if (step.status === 'stopped') {
    if (ctx.proofMass === undefined || !isBestChance(step, ctx)) return STOPPED;
    const player = ctx.playerNames[ctx.side === 'p1' ? 0 : 1];
    return `Stopped at the search limit; the engine proved that ${player} wins in ${proofShare(ctx.proofMass)} of the dice (turn ${ctx.turn}, "How does ${player} win from here?").`;
  }
  if (step.status === 'failed') return FAILED;
  if (ctx.question === 'proof') return noProof(ctx.turns ?? TURNS);
  return step.kind === 'luck' ? NONE_LUCK : NONE;
}

const sequenceOf = (step: WinStep): string => (step.chance === undefined ? '' : `This sequence: ${chanceText(step.chance)}.`);

function mistakeHeadline(step: WinStep, opponent: string, player: string): string | null {
  const { deviation } = step;
  if (!deviation) return sequenceOf(step) || null;
  const chance = step.chance === undefined ? '' : `: this sequence has ${chanceText(step.chance)}`;
  return `If ${opponent} had played ${deviation.label} (its ${rankWords(deviation.rank)}) on turn ${deviation.turn}, ${player} wins${chance}.`;
}

const PREFIXES: Record<string, string> = { Tera: 'Terastallize', Mega: 'Mega Evolve', Ultra: 'Ultra Burst' };

export function showdownWords(label: string): string {
  const words = (part: string): string => {
    const switched = /^→ (.+)$/.exec(part);
    return switched ? `a switch to ${switched[1]}` : part.replace('→', ' on ');
  };
  const parts = label.split(' + ');
  const out: string[] = [];
  for (let at = 0; at < parts.length; at += 1) {
    const prefix = PREFIXES[parts[at]];
    if (prefix && at + 1 < parts.length) {
      out.push(`${prefix} and ${words(parts[at + 1])}`);
      at += 1;
    } else out.push(words(parts[at]));
  }
  return out.join(' + ');
}

const stepTurns = (step: WinStep, ctx: WinPathsViewContext): number => (ctx.question === 'proof' ? step.turns : undefined) ?? ctx.turns ?? TURNS;

type PlayedChoice = Pick<WinPathsViewContext, 'doubles' | 'playedLabel' | 'playedNeverActed' | 'playedNoChoice' | 'playedHeld'>;

const standIns = (ctx: PlayedChoice): { slot: number; reason: string }[] =>
  [...(ctx.playedNoChoice ?? []), ...(ctx.doubles ? ctx.playedHeld ?? [] : [])].sort((a, b) => a.slot - b.slot);

const allSlotsStandIn = (ctx: PlayedChoice): boolean =>
  standIns(ctx).length > 0 && ctx.playedLabel !== null && actedLabel(ctx.playedLabel, standIns(ctx)) === ctx.playedLabel;

export const noChoiceInLog = (ctx: PlayedChoice): boolean => !!ctx.playedNeverActed || allSlotsStandIn(ctx);

function standInWords(ctx: WinPathsViewContext, names: readonly string[] | undefined): string {
  const held = ctx.playedHeld ?? [];
  const words = standIns(ctx).map(entry => {
    const name = names?.[entry.slot] || 'Its partner';
    const hold = held.find(candidate => candidate.slot === entry.slot);
    if (hold) return heldWords(hold, name);
    if (entry.reason === 'caught') return caughtWords((entry as NoChoiceSlot).move!, name);
    return `${name} was ${entry.reason === 'fell' ? 'knocked out before it moved' : 'cut off by the end of the game'}`;
  });
  return `${words.join(' and ')}, so the log shows no choice${words.length > 1 ? 's' : ''}`;
}

function fellWords(ctx: WinPathsViewContext, names: readonly string[] | undefined): string {
  const slots = ctx.playedNoChoice?.length ? ctx.playedNoChoice : undefined;
  const fallen = (slots ? slots.map(entry => names?.[entry.slot]) : [names?.[0]]).filter(Boolean);
  const body = fallen.length > 0 ? fallen.join(' and ') : slots ? 'Both Pokémon' : 'The Pokémon';
  const plural = !!slots && slots.length > 1;
  if (slots?.some(entry => entry.reason !== 'fell')) return `${body} ${plural ? 'have' : 'has'} no choice in the log`;
  return plural ? `${body} were knocked out before they moved, so the log shows no choices` : `${body} was knocked out before it moved, so the log shows no choice`;
}

function fallenWords(ctx: WinPathsViewContext): string {
  const names = activeNamesAt(ctx.host.snapshotAt?.(ctx.turn) ?? ctx.host.snapshot)?.[ctx.side];
  return ctx.doubles && ctx.playedHeld?.length ? standInWords(ctx, names) : fellWords(ctx, names);
}

function heldNote(ctx: WinPathsViewContext): string {
  if (!ctx.playedHeld?.length) return '';
  const names = activeNamesAt(ctx.host.snapshotAt?.(ctx.turn) ?? ctx.host.snapshot)?.[ctx.side];
  return ` (${ctx.playedHeld.map(entry => heldWords(entry, names?.[entry.slot] || 'Its partner')).join(' and ')})`;
}

function neverActedSentence(step: WinStep, ctx: WinPathsViewContext, played: number): string {
  const staying = played > 0 ? `staying in wins in ${chanceText(played)} of the dice` : `the engine proves no win within ${turnWords(stepTurns(step, ctx))} for staying in`;
  return `${fallenWords(ctx)}; ${staying}.`;
}

function playedSentence(step: WinStep, ctx: WinPathsViewContext): string {
  if (step.played === undefined) return '';
  if (noChoiceInLog(ctx)) return neverActedSentence(step, ctx, step.played);
  const player = ctx.playerNames[ctx.side === 'p1' ? 0 : 1];
  if (ctx.question === 'proof' && ctx.playedLabel !== null && ctx.playedLabel === step.line?.label) return `${player} played this choice.`;
  const choice = ctx.playedLabel ? `, ${showdownWords(actedLabel(ctx.playedLabel, [...(ctx.playedNoChoice ?? []), ...(ctx.playedHeld ?? [])]))}${heldNote(ctx)}` : '';
  if (step.played === 0) return `The engine proves no win within ${turnWords(stepTurns(step, ctx))} for what ${player} played${choice}.`;
  return `What ${player} played${choice ? `${choice},` : ''} wins in ${chanceText(step.played)} of the dice.`;
}

function lineNoteOf(step: WinStep, ctx: WinPathsViewContext): string | null {
  if (step.kind !== 'stronger' || !step.line) return null;
  const taken = step.line.steps.filter(entry => !entry.replacement).length;
  const span = stepTurns(step, ctx);
  return taken < span ? `This line is the likeliest way to win and takes ${turnWords(taken)}; other winning dice take up to ${span}.` : null;
}

const CAVEAT_SUFFIX: Partial<Record<ForcedWinCaveat, string>> = { 'middle-roll': ' (with the middle damage roll after a hit)', 'sampled-rolls': ' (over sampled rolls)' };

const BEST_CHANCE_GAP = 0.05;

function isBestChance(step: WinStep, ctx: WinPathsViewContext): boolean {
  if (step.kind !== 'stronger' || ctx.question === 'proof') return false;
  if (noChoiceInLog(ctx)) return true;
  return step.status === 'found' && step.chance !== undefined && step.played !== undefined && step.chance - step.played < BEST_CHANCE_GAP - 1e-9;
}

const shownDice = (block: LineBlockView | null): string[] => [...new Set(block?.rows.flatMap(row => row.sides.flatMap(side => side.chips)) ?? [])];

function restsOn(block: LineBlockView | null): string {
  const dice = shownDice(block);
  return dice.length > 0 ? `It rests on ${dice.join('; ')}.` : '';
}

const koClause = (chip: string): string[] => {
  const match = /^(.+): (KO|no KO) \((\d+ of \d+ rolls)\)$/.exec(chip);
  return match ? [`if ${match[1]} ${match[2] === 'KO' ? 'knocks out' : 'does not KO'} (${match[3]})`] : [];
};

function diceClause(block: LineBlockView | null): string {
  const chips = shownDice(block);
  const crits = chips.flatMap(chip => /^.+: crit \((\d+)%\)$/.exec(chip)?.[1] ?? []).map(percent => `a ${percent} % critical hit`);
  return [...(crits.length > 0 ? [`on ${crits.join(' and ')}`] : []), ...chips.flatMap(koClause)].join(' and ');
}

function strongerHeadline(step: WinStep, ctx: WinPathsViewContext, opponent: string, block: LineBlockView | null): string | null {
  const own = step.line?.label ?? 'This choice';
  const sampled = step.caveat === undefined ? (ctx.doubles ? CAVEAT_SUFFIX['sampled-rolls'] : '') : CAVEAT_SUFFIX[step.caveat] ?? '';
  const turns = turnWords(stepTurns(step, ctx));
  const dice = diceClause(block);
  const reach = lineNoteOf(step, ctx) === null ? `; the line below wins within ${turns}${dice ? ` ${dice}` : ''}` : '';
  const wins = ctx.question === 'proof' && ctx.mass !== undefined
    ? `The engine proved the win in ${proofShare(ctx.mass)} of the dice whatever ${opponent} plays${sampled}. ${own} is one way to reach it${reach}.`
    : step.chance === undefined ? '' : `${own} wins within ${turns} in ${chanceText(step.chance)} of the dice whatever ${opponent} plays${sampled}.`;
  return [wins, isBestChance(step, ctx) ? restsOn(block) : '', playedSentence(step, ctx)].filter(Boolean).join(' ') || null;
}

function headlineOf(step: WinStep, ctx: WinPathsViewContext, block: LineBlockView | null): string | null {
  if (step.status !== 'found') return null;
  const opponent = ctx.playerNames[ctx.side === 'p1' ? 1 : 0];
  if (step.kind === 'luck') return sequenceOf(step) || null;
  return step.kind === 'mistake' ? mistakeHeadline(step, opponent, ctx.playerNames[ctx.side === 'p1' ? 0 : 1]) : strongerHeadline(step, ctx, opponent, block);
}

const PROOF_TITLE = 'The proof\'s line';
const NAMES: Record<WinStepKind, (opponent: string) => string> = {
  stronger: () => 'A stronger play',
  luck: () => 'Luck',
  mistake: opponent => `A mistake by ${opponent}`,
};
const NUMBERS: Record<WinStepKind, number> = { stronger: 1, luck: 2, mistake: 3 };
const STEP_ORDER: readonly WinStepKind[] = ['stronger', 'luck', 'mistake'];

export const STEP_COUNT = 3;
export const stepName = (kind: WinStepKind, opponent: string): string => NAMES[kind](opponent);
const BEST_CHANCE = 'The best chance';

export const stepAt = (index: number): WinStepKind => STEP_ORDER[Math.min(index, STEP_COUNT - 1)];

export function searchShare(run: Pick<WinPathsRun, 'steps' | 'question'>, percent: number): number {
  const count = run.question === 'proof' ? 1 : STEP_COUNT;
  return Math.min(99, Math.floor((100 * Math.min(run.steps.length, count) + percent) / count));
}

export const SEQUENCE_NOTE = 'A sequence\'s chance multiplies the dice whose other result would change who faints; a die that changes nothing counts as certain, and other sequences that also win are not added.';
export const sequenceNote = (views: readonly WinStepView[]): string | null =>
  views.some(view => view.kind !== 'stronger' && view.headline !== null) ? SEQUENCE_NOTE : null;

export function winStepViews(steps: readonly WinStep[], ctx: WinPathsViewContext): WinStepView[] {
  const opponent = ctx.playerNames[ctx.side === 'p1' ? 1 : 0];
  return steps.map((step): WinStepView => {
    const [block] = step.status === 'found' && step.line
      ? lineBlocks([step.line], { turn: ctx.turn, playerNames: ctx.playerNames, doubles: ctx.doubles, rules: ctx.host.rules, actives: activeNamesAt(ctx.host.snapshotAt?.(ctx.turn) ?? ctx.host.snapshot) })
      : [];
    return { kind: step.kind, title: ctx.question === 'proof' ? PROOF_TITLE : `${NUMBERS[step.kind]} · ${isBestChance(step, ctx) ? BEST_CHANCE : stepName(step.kind, opponent)}`, headline: headlineOf(step, ctx, block ?? null), lineNote: lineNoteOf(step, ctx), empty: emptySentence(step, ctx), block: block ?? null };
  });
}
