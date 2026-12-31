import type { EvalResult, RankedChoice } from '../types.ts';
import type { PlayedAction, PlayedBounds, PlayedTurn, SlotBound } from '../played.ts';
import type { HeldSlot, NoChoiceSlot, SideAnalysis, TurnAnalysis } from './types.ts';
import { dexOf, toId, type GameRules, type RulesDex } from '@fulllifegames/replay-core';
import { setupMoves } from '../dex-facts/setup.ts';
import { clickText, type BranchMoveModifier } from '../click-text.ts';

/** Pure self-boosting moves (dex-facts/setup.ts), held to the simulator by test/setup-moves-oracle.spec.ts. */
export const setupMovesOf = (dex: RulesDex): ReadonlySet<string> => setupMoves(dex);

export function setupMoveClicked(side: Pick<SideAnalysis, 'playedSlots' | 'playedRaw'>, dex: RulesDex): string | null {
  const actions = side.playedSlots?.filter((action): action is PlayedAction => action !== null) ??
    (side.playedRaw ? [side.playedRaw] : []);
  const setup = actions.find(action => action.kind === 'move' && setupMovesOf(dex).has(toId(action.name)));
  return setup?.name ?? null;
}

/** The setup move this side actually clicked, if any (display name), as the record carries it. */
export const playedSetupMove = (side: Pick<SideAnalysis, 'setupMove'>): string | null => side.setupMove ?? null;

export const splitCombinedLabel = (label: string): string[] => label.split(' + ');

function slotMatches(choicePart: string, labelPart: string, action: PlayedAction): boolean {
  if (action.caughtBy) return choicePart.startsWith('switch ');
  if (action.kind === 'switch') return labelPart === `→ ${action.species ?? action.name}`;
  // A pivot pair ("move uturn > switch 4") must bring in the Pokémon chosen; target unknown: any pair of the move.
  if (action.pivotTarget && choicePart.includes(' > ') &&
    labelPart.split(' → ').pop() !== action.pivotTarget) {
    return false;
  }
  const tokens = choicePart.split(' ');
  if (tokens[0] !== 'move' || tokens[1] !== toId(action.name)) return false;
  if (tokens.includes('terastallize') !== !!action.tera) return false;
  if (tokens.includes('mega') !== !!action.mega) return false;
  if (tokens.includes('ultra') !== !!action.ultra) return false;
  const locToken = tokens.find(token => /^-?\d+$/.test(token));
  if (locToken !== undefined && action.targetLoc != null && parseInt(locToken, 10) !== action.targetLoc) return false;
  return true;
}

export function findPlayedOption<T extends { choice: string; label: string }>(
  options: T[],
  slots: (PlayedAction | null)[] | undefined,
): T | null {
  const actions = (slots ?? []).filter((action): action is PlayedAction => action !== null);
  if (actions.length === 0 || actions.some(action => action.caughtBy)) return null;
  return options.find(option => {
    const choiceParts = option.choice.split(',').map(part => part.trim());
    if (choiceParts.length !== actions.length) return false;
    const labelParts = splitCombinedLabel(option.label);
    return choiceParts.every((part, index) => slotMatches(part, labelParts[index] ?? '', actions[index]));
  }) ?? null;
}

export function findConsistentOptions<T extends { choice: string; label: string }>(
  options: T[],
  slots: (PlayedAction | null)[] | undefined,
): T[] {
  if (!slots || slots.every(action => action === null)) return [];
  return options.filter(option => {
    const choiceParts = option.choice.split(',').map(part => part.trim());
    if (choiceParts.length !== slots.length) return false;
    const labelParts = splitCombinedLabel(option.label);
    return slots.every((action, index) =>
      action === null || slotMatches(choiceParts[index], labelParts[index] ?? '', action));
  });
}

function ruledOut(choicePart: string, bound: SlotBound): boolean {
  const tokens = choicePart.split(' ');
  if (tokens[0] === 'switch') return bound.switchOut;
  if (tokens[0] !== 'move') return false;
  const pin = bound.gimmick;
  return bound.moves.includes(tokens[1] ?? '') ||
    (!!pin && (tokens.includes('terastallize') !== pin.tera || tokens.includes('mega') !== pin.mega || tokens.includes('ultra') !== pin.ultra));
}

export function rowsWithinBounds<T extends { choice: string }>(options: T[], slots: (PlayedAction | null)[], bounds: (SlotBound | null)[]): T[] {
  return options.filter(option => {
    const parts = option.choice.split(',').map(part => part.trim());
    return slots.every((action, index) => {
      const bound = bounds[index];
      return action !== null || !bound || !ruledOut(parts[index] ?? '', bound);
    });
  });
}

/** The rows whose fill in each slot without an action the order bound allows; a bound that leaves none is no proof. */
export function withinBounds<T extends { choice: string }>(options: T[], slots: (PlayedAction | null)[], bounds: (SlotBound | null)[] | undefined): T[] {
  if (!bounds) return options;
  const kept = rowsWithinBounds(options, slots, bounds);
  return kept.length > 0 ? kept : options;
}

/** Doubles matcher: the exact combo when every slot was observed, else the charitable pick (regret a lower bound). */
export function matchPlayedSlots(
  options: RankedChoice[],
  slots: (PlayedAction | null)[] | undefined,
  bounds?: (SlotBound | null)[],
): { played: RankedChoice | null; partial: boolean } {
  const exact = findPlayedOption(options, slots);
  if (exact) return { played: exact, partial: false };
  const consistent = findConsistentOptions(options, slots);
  if (consistent.length === 0 || !slots?.some(action => action === null || action.caughtBy)) {
    return { played: null, partial: false };
  }
  const played = withinBounds(consistent, slots, bounds).reduce((a, b) => (b.ev > a.ev ? b : a));
  return { played, partial: true };
}

export function noChoiceSlots(played: PlayedTurn | null | undefined, side: 'p1' | 'p2', bodies: number): NoChoiceSlot[] {
  const slots = side === 'p1' ? played?.p1Slots : played?.p2Slots;
  if (!slots) return [];
  const missing = bodies - slots.filter(action => action !== null).length;
  const fell = slots.flatMap((action, slot): NoChoiceSlot[] =>
    action === null && played?.fell?.[side]?.[slot] ? [{ slot, reason: 'fell' }] : []);
  const ended = slots.flatMap((action, slot): NoChoiceSlot[] =>
    action === null && !played?.fell?.[side]?.[slot] && played?.ended?.[side]?.[slot] ? [{ slot, reason: 'ended' }] : []);
  const named = missing - fell.length >= ended.length ? [...fell, ...ended] : fell;
  const caught = slots.flatMap((action, slot): NoChoiceSlot[] => (action?.caughtBy ? [{ slot, reason: 'caught', move: action.caughtBy }] : []));
  return [...named.slice(0, Math.max(0, missing)), ...caught].sort((a, b) => a.slot - b.slot);
}

export function heldSlots(played: PlayedTurn | null | undefined, side: 'p1' | 'p2'): HeldSlot[] {
  const slots = side === 'p1' ? played?.p1Slots : played?.p2Slots;
  return (slots ?? [null]).flatMap((action, slot): HeldSlot[] => {
    const mark = played?.held?.[side]?.[slot];
    return (action === null || !slots) && mark ? [{ slot, reason: mark.reason, ...(mark.named ? { named: mark.named } : {}) }] : [];
  });
}

export const standInSlots = (side: Pick<SideAnalysis, 'noChoiceSlots' | 'heldSlots'>): Pick<NoChoiceSlot, 'slot'>[] =>
  [...(side.noChoiceSlots ?? []), ...(side.heldSlots ?? [])].map(({ slot }) => ({ slot })).sort((a, b) => a.slot - b.slot);

export function holdsStandIn(choice: string, standIn: string, noChoice: readonly Pick<NoChoiceSlot, 'slot'>[]): boolean {
  const parts = choice.split(',').map(part => part.trim());
  const held = standIn.split(',').map(part => part.trim());
  return parts.length === held.length && noChoice.every(({ slot }) => parts[slot] === held[slot]);
}

/** The grading reference: the top row, or the best row that holds the stand-in's part in each slot without a choice. */
export function referenceRow(
  options: RankedChoice[],
  played: RankedChoice | null,
  noChoice: Pick<NoChoiceSlot, 'slot'>[],
): RankedChoice | null {
  if (!played || noChoice.length === 0) return options[0] ?? null;
  return options.find(option => holdsStandIn(option.choice, played.choice, noChoice)) ?? options[0] ?? null;
}

/** The grading reference row of one side, read from the result and the played turn. */
export function referenceForSide(
  result: EvalResult,
  side: 'p1' | 'p2',
  played: PlayedTurn | null,
  playedChoice: RankedChoice | null,
): RankedChoice | null {
  const options = result.perSide[side];
  return referenceRow(options, playedChoice, noChoiceSlots(played, side, options[0]?.choice.split(',').length ?? 0));
}

export const hiddenSlots = (side: Pick<SideAnalysis, 'playedSlots' | 'noChoiceSlots'>): number =>
  Math.max(0, (side.playedSlots?.filter(action => action === null).length ?? 1) -
    (side.noChoiceSlots?.filter(entry => entry.reason !== 'caught').length ?? 0));

/** The played line rests on a stand-in: a singles body KO'd before it acted, or a doubles slot with no action. */
export const standsIn = (side: Pick<SideAnalysis, 'neverActed' | 'noChoiceSlots'>): boolean =>
  side.neverActed === true || (side.noChoiceSlots?.length ?? 0) > 0;

/** Either side's played line rests on a stand-in, so the turn's swing is not split into choices and rolls. */
export const swingStandsIn = (analysis: Pick<TurnAnalysis, 'p1' | 'p2'>): boolean => standsIn(analysis.p1) || standsIn(analysis.p2);

/** The label of the slots that acted; the whole label when no slot or every slot lacks a choice. */
export function actedLabel(label: string, noChoice: readonly Pick<NoChoiceSlot, 'slot'>[] | undefined): string {
  if (!noChoice?.length) return label;
  const parts = splitCombinedLabel(label).filter((_, slot) => !noChoice.some(entry => entry.slot === slot));
  return parts.length > 0 ? parts.join(' + ') : label;
}

const GIMMICK_NAMES: Record<string, string> = {
  mega: 'Mega Evolution',
  terastallize: 'Terastallization',
  ultra: 'Ultra Burst',
};

// "Tera Blast" is a move's own name, so only the choice says whether a gimmick word leads the label.
const moveDisplayName = (labelPart: string, choice: readonly string[]): string => {
  const gimmick = choice.find((token): token is BranchMoveModifier => token in GIMMICK_NAMES);
  const word = gimmick ? clickText('', gimmick) : '';
  return labelPart.slice(labelPart.startsWith(word) ? word.length : 0).split('→')[0];
};

const partPhrase = (labelPart: string): string =>
  labelPart.startsWith('→ ') ? `switching to ${labelPart.slice(2)}` : labelPart;

const slotDifference = (
  bestLabels: string[], playedLabels: string[], bestWhole: string, playedWhole: string, held: readonly Pick<NoChoiceSlot, 'slot'>[], index: number,
): string => {
  const bestPart = bestLabels[index] ?? bestWhole;
  const playedPart = playedLabels[index] ?? playedWhole;
  if (!held.some(entry => entry.slot === index)) return `${partPhrase(bestPart)} instead of ${partPhrase(playedPart)}`;
  return bestPart.startsWith('→ ') ? partPhrase(bestPart) : `playing ${bestPart}`;
};

/** The condensed "why" between played and recommended choice: the single structural difference, else null. */
export function diffChoices(played: RankedChoice, best: RankedChoice, held: readonly Pick<NoChoiceSlot, 'slot'>[] = []): string | null {
  const playedParts = played.choice.split(',').map(part => part.trim().split(' '));
  const bestParts = best.choice.split(',').map(part => part.trim().split(' '));
  if (playedParts.length !== bestParts.length) return null;
  const playedLabels = splitCombinedLabel(played.label);
  const bestLabels = splitCombinedLabel(best.label);
  const stripGimmicks = (tokens: string[]) => tokens.filter(token => !(token in GIMMICK_NAMES));
  const stripLocs = (tokens: string[]) => tokens.filter(token => !/^-?\d+$/.test(token));

  const diffs: string[] = [];
  for (let index = 0; index < playedParts.length; index++) {
    const from = playedParts[index];
    const to = bestParts[index];
    if (from.join(' ') === to.join(' ')) continue;
    if (stripGimmicks(from).join(' ') === stripGimmicks(to).join(' ')) {
      const changed = [...from, ...to].find(token =>
        token in GIMMICK_NAMES && from.includes(token) !== to.includes(token));
      diffs.push(`only the ${changed ? GIMMICK_NAMES[changed] : 'gimmick'}`);
      continue;
    }
    if (from[0] === 'move' && to[0] === 'move' && from[1] === to[1] &&
      stripLocs(from).join(' ') === stripLocs(to).join(' ')) {
      diffs.push(`only the target of ${moveDisplayName(bestLabels[index] ?? best.label, to)}`);
      continue;
    }
    if (playedParts.length === 1) return null;
    diffs.push(slotDifference(bestLabels, playedLabels, best.label, played.label, held, index));
  }
  return diffs.length === 1 ? diffs[0] : null;
}

/** The ranked option a side's played action matches: doubles slots when present, the singles action otherwise. */
export function matchPlayedSide(
  result: EvalResult,
  side: 'p1' | 'p2',
  played: PlayedTurn | null,
  bounds?: PlayedBounds,
): RankedChoice | null {
  if (!played) return null;
  const slots = side === 'p1' ? played.p1Slots : played.p2Slots;
  if (slots) return matchPlayedSlots(result.perSide[side], slots, bounds?.[side]).played;
  return matchPlayedChoice(result, side, played[side]);
}

/** The choice a side CLICKED (the opponent's column in a hindsight read); a hidden doubles slot gives no click. */
export function matchClickedColumn(
  result: EvalResult,
  side: 'p1' | 'p2',
  played: PlayedTurn | null | undefined,
): RankedChoice | null {
  if (!played) return null;
  const slots = side === 'p1' ? played.p1Slots : played.p2Slots;
  if (slots) return findPlayedOption(result.perSide[side], slots);
  return matchPlayedChoice(result, side, played[side]);
}

// A KO before acting proves a MOVE was chosen; a cant gets no rows.
function stayInRows(
  result: EvalResult,
  side: 'p1' | 'p2',
  played: PlayedTurn | null | undefined,
  rules: GameRules | undefined,
  bound?: SlotBound | null,
): RankedChoice[] {
  if (!played || played[side] !== null || !rules) return [];
  const dex = dexOf(rules);
  if (played.p1Slots || played.p2Slots) return [];
  if (played.prevented?.[side] !== 'faint') return [];
  const moves = result.perSide[side].filter(candidate => candidate.choice.startsWith('move '));
  const idOf = (candidate: RankedChoice): string => candidate.choice.split(' ')[1] ?? '';
  const open = bound ? moves.filter(candidate => !bound.moves.includes(idOf(candidate))) : [];
  // Dex priority misses Prankster and Grassy Glide (ModifyPriority), so a bound, when there is one, picks the moves.
  return open.length > 0 ? open : moves.filter(candidate => (dex.moves.get(idOf(candidate)).priority ?? 0) === 0);
}

/** The stay-in phantom: the ranked move that stands for a side KO'd before it acted, or null. */
export function phantomStayIn(
  result: EvalResult,
  side: 'p1' | 'p2',
  played: PlayedTurn | null | undefined,
  rules: GameRules | undefined,
  bound?: SlotBound | null,
): RankedChoice | null {
  const [option] = stayInRows(result, side, played, rules, bound);
  return option ? { ...option, label: 'stayed in (KO’d before acting)' } : null;
}

/** The rows a click the log hides may have been, every logged slot as in `standIn`; none for a logged click. */
export function hiddenClickRows(
  result: EvalResult, side: 'p1' | 'p2', played: PlayedTurn | null, standIn: RankedChoice, rules: GameRules | undefined,
): RankedChoice[] {
  const slots = side === 'p1' ? played?.p1Slots : played?.p2Slots;
  const bounds = result.playedBounds?.[side];
  if (!slots) return stayInRows(result, side, played, rules, bounds?.[0]);
  if (!slots.some(action => action === null || action.caughtBy)) return [];
  const logged = slots.flatMap((action, slot) => (action && !action.caughtBy ? [{ slot }] : []));
  return withinBounds(findConsistentOptions(result.perSide[side], slots), slots, bounds)
    .filter(row => holdsStandIn(row.choice, standIn.choice, logged));
}

export function matchPlayedChoice(
  result: EvalResult,
  side: 'p1' | 'p2',
  action: PlayedAction | null,
): RankedChoice | null {
  if (!action || action.caughtBy) return null;
  const options = result.perSide[side];
  // The matrix lists a pivot ONLY as pairs ("move uturn > switch 2"): an exact-choice lookup would miss it.
  if (action.kind === 'move') return findPlayedOption(options, [action]);
  // Labels carry species names; the nickname is only a fallback for logs where the species could not be parsed.
  return (action.species ? options.find(option => option.label === `→ ${action.species}`) : undefined) ??
    options.find(option => option.label === `→ ${action.name}`) ?? null;
}
