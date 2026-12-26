import { actedLabel, dieKey, dieLabel, replacesText, shownTarget, splitCombinedLabel, winPctText, type DieWords, type ForcedDie, type EvalLine, type EvalResult, type LineChoice, type LineDie, type LineStep, type NoChoiceSlot } from '@fulllifegames/eval-engine';
import { rulesDex, type GameRules, type TurnSnapshot } from '@fulllifegames/replay-core';
import { wordsOf } from './branch-dice';
import type { WinPathsHost } from './win-paths-host';
import type { BringListHost } from './bring-list-host';
import { unforcedNote, unforcedParts } from './line-draws';
import { sameAnswer, type WorstLookup } from './worst-reply';
import { endBoard, endNote, stopHelp, stopRow } from './line-stop';


type Side = 'p1' | 'p2';
type Battle = Parameters<typeof wordsOf>[0];
type Actives = { p1: string[]; p2: string[] };

export interface LineSideView { side: Side; player: string; text: string; chips: string[] }
export interface LineRowView { key: string; turn: string; sides: LineSideView[]; first: boolean }
export interface LineBlockView {
  key: string;
  line: EvalLine;
  player: string;
  role: string;
  end: string;
  endPct: string;
  /** The percentage the line's own row shows; null when the context holds none (a win-path line has none). */
  row: string | null;
  reply: LineReply | null;
  differs: boolean;
  rows: LineRowView[];
  tooltip: string;
  note: string | null;
  endNote: string | null;
  worstNote: string | null;
  roleShort: string;
  numbers: string;
  numbersTitle: string;
  tag: LineTag | null;
  stop: string | null;
  stopTitle: string;
  seed: string | null;
  readRow: string | null;
  readTitle: string | null;
}

export interface LineTag { text: string; hurts: boolean; title?: string }

export interface LineConfirm {
  anchor: string;
  message: string;
  proceed: () => void;
  cancel: () => void;
}

export type LinePlace = 'lines' | 'review';

export const lineAnchor = (line: EvalLine, turn: number, place: LinePlace = 'lines'): string => `${place}|${turn}|${line.side}|${line.label}|${line.for.join('+')}${line.versus ? `|${line.versus}` : ''}`;

export interface LinesHost {
  rules: GameRules;
  snapshot?: TurnSnapshot | null;
  snapshotAt?: (turn: number) => TurnSnapshot | null;
  onPlay?: (line: EvalLine, turn: number, place?: LinePlace) => void;
  confirm?: LineConfirm | null;
  winPaths?: WinPathsHost;
  bring?: BringListHost;
  earlyLines?: { done: number; total: number; stop: () => void } | null;
  hardMode?: boolean;
  /** What a turn without lines waits for: "stage" (the early-lines search) or "sweep" (the game analysis runs). */
  lineComing?: (turn: number) => 'stage' | 'sweep' | null;
}

/** `rank` is the words inside the brackets ("Tzon's top choice"); `off` marks an answer that is not the top one. */
export interface LineReply { label: string; rank: string; off: boolean }

export const REPLY_OFF_TOP_TITLE = "Each of the search's trees follows the answer it explored most, so a line can meet another answer than the top one.";

export const ranksOf = (result: Pick<EvalResult, 'perSide'>): { p1: string[]; p2: string[] } => ({
  p1: result.perSide.p1.map(choice => choice.label), p2: result.perSide.p2.map(choice => choice.label),
});

export interface RowValues { engine?: string; played?: string }

export const LINE_DIFFERS_SENTENCE = "A row's value averages every answer and die the search tried; a line follows one answer with each die at its likeliest result.";

// 100% only shows for an ended evaluation (`winPercent`), so "averages" does not describe such a row.
export const LINE_PROVEN_SENTENCE = 'A row at 100% (or 0%) is one where every answer and die ends the game; its line stops before the game ends, so its end is the estimate of the position it stops at.';

export function differsSentences(blocks: readonly Pick<LineBlockView, 'differs' | 'row'>[]): string[] {
  const differing = blocks.filter(block => block.differs);
  if (differing.length === 0) return [];
  return differing.some(block => block.row === '100%' || block.row === '0%') ? [LINE_DIFFERS_SENTENCE, LINE_PROVEN_SENTENCE] : [LINE_DIFFERS_SENTENCE];
}

export const READS_FOLD_LABEL = 'Lines if the opponent reads the move';

export const READS_FOLD_SENTENCE = 'Each line meets the reply that hurts its choice most, with each die at its likeliest result.';

export function lineHelp(blocks: readonly Pick<LineBlockView, 'differs' | 'row' | 'note' | 'line'>[]): string[] {
  const notes = [...new Set(blocks.flatMap(block => (block.note ? [block.note] : [])))];
  return [LINE_DIFFERS_SENTENCE, ...differsSentences(blocks).filter(sentence => sentence !== LINE_DIFFERS_SENTENCE), ...stopHelp(blocks.map(block => block.line)), ...notes];
}

/** The slots of a side without a choice and the words that say why. */
export interface LineNoChoice { slots: readonly NoChoiceSlot[]; words: string }

/** A played line's first clicks: those the player made, why a slot shows none, and what the line plays there. */
export function firstClicks(label: string, noChoice: LineNoChoice): string {
  const parts = splitCombinedLabel(label);
  const standIn = (_: string, slot: number) => noChoice.slots.some(entry => entry.slot === slot);
  const planned = parts.filter(standIn);
  if (planned.length === 0) return label;
  return [parts.filter((part, slot) => !standIn(part, slot)).join(' + '), noChoice.words, `the line plays ${planned.join(' + ')}`].filter(Boolean).join(' · ');
}

export interface LineViewContext {
  turn: number;
  rowValues?: { p1?: RowValues; p2?: RowValues };
  /** Sides whose body was knocked out before it moved (`neverActedOf`): their played line is a stand-in. */
  neverActed?: { p1?: boolean; p2?: boolean };
  noChoice?: { p1?: LineNoChoice; p2?: LineNoChoice };
  ranks?: { p1: readonly string[]; p2: readonly string[] };
  playerNames: [string, string];
  doubles: boolean;
  rules: GameRules;
  actives?: Actives;
  worst?: WorstLookup;
}

const SIDE_INDEX: Record<Side, 0 | 1> = { p1: 0, p2: 1 };

export function activeNamesAt(snapshot: TurnSnapshot | null | undefined): Actives | undefined {
  if (!snapshot) return undefined;
  const read = (side: Side): string[] => {
    const names: string[] = [];
    (snapshot.standing ?? snapshot)[side].pokemon.filter(mon => mon.isActive).forEach((mon, index) => { names[mon.slot ?? index] = mon.speciesForme; });
    return Array.from(names, name => name ?? '');
  };
  return { p1: read('p1'), p2: read('p2') };
}

function wordsFor(rules: GameRules, actives: Actives): DieWords {
  let dex: unknown;
  try {
    dex = rulesDex(rules.gen, rules.mod);
  } catch {
    return { move: id => id, effect: id => id, slot: slot => slot };
  }
  const stand = { dex, sides: (['p1', 'p2'] as const).map(side => ({ active: actives[side].map(name => ({ name })) })) };
  return wordsOf(stand as unknown as Battle);
}

export function dieText(entry: LineDie, words: DieWords): string {
  const base = dieLabel(entry.die, words);
  return entry.chance !== undefined && entry.chance < 1 ? `${base} (${Math.round(entry.chance * 100)}%)` : base;
}

// Read against the boundary the simulator found (`ko`), not the die's class: a roll below it does not knock out.
function rollOutcome(entry: LineDie): { text: string; rolls: number } | null {
  const { die, ko } = entry;
  if (die.name.kind !== 'damage-roll' || !ko || !('step' in die.result)) return null;
  const knocks = die.result.step >= ko.of - ko.rolls;
  return { text: knocks ? 'KO' : 'no KO', rolls: knocks ? ko.rolls : ko.of - ko.rolls };
}

export function chipText(entry: LineDie, words: DieWords): string {
  const outcome = rollOutcome(entry);
  if (outcome && entry.die.name.kind === 'damage-roll') return `${words.move(entry.die.name.moveId)}: ${outcome.text} (${outcome.rolls} of ${entry.ko!.of} rolls)`;
  return dieText(entry, words);
}

const tooltipText = (entry: LineDie, words: DieWords): string => {
  const outcome = rollOutcome(entry);
  return outcome ? `${dieLabel(entry.die, words)} (${outcome.text} in ${outcome.rolls} of ${entry.ko!.of} rolls)` : dieText(entry, words);
};

function alliedWords(words: DieWords, actives: Actives, own: string): DieWords {
  const foes = actives[own.startsWith('p1') ? 'p2' : 'p1'];
  return { ...words, slot: slot => (slot !== own && slot.slice(0, 2) === own.slice(0, 2) ? shownTarget(words.slot(slot), -1, foes) : words.slot(slot)) };
}

function wordsOfDie(entry: LineDie, step: LineStep, actives: Actives, stood: DieWords): DieWords {
  const { name } = entry.die;
  const words = alliedWords(stood, actives, name.slot);
  if (!name.targetSlot || !name.moveId) return words;
  const sameDie = (other: LineDie) => other.die.name.slot === name.slot && other.die.name.moveId === name.moveId
    && other.die.name.kind === name.kind && other.die.name.effectId === name.effectId && other.die.name.hit === name.hit;
  const targets = new Set(step.dice.filter(sameDie).map(other => other.die.name.targetSlot));
  if (targets.size < 2) return words;
  return { ...words, move: id => (id === name.moveId ? `${words.move(id)} → ${words.slot(name.targetSlot!)}` : words.move(id)) };
}

function actAfter(actives: Actives, step: LineStep): Actives {
  const next: Actives = { p1: [...actives.p1], p2: [...actives.p2] };
  for (const side of ['p1', 'p2'] as const) {
    const { label, slots } = side === 'p1' ? step.p1 : step.p2;
    const named = splitCombinedLabel(label).filter(part => part.startsWith('→ '));
    let came = 0;
    slots.forEach((slot, index) => {
      if (slot?.kind === 'switch') next[side][index] = named[came++]?.slice(2) ?? slot.pokemonName;
    });
  }
  return next;
}

const roleShortText = (line: EvalLine, neverActed = false): string => {
  if (neverActed) return line.for.includes('engine') ? 'engine line' : 'staying in';
  if (line.for.includes('engine') && line.for.includes('played')) return "played · engine's move";
  return `${line.for.includes('engine') ? 'engine' : 'played'} line`;
};

const roleText = (line: EvalLine, neverActed = false, noChoice?: LineNoChoice): string => {
  if (neverActed) return line.for.includes('engine') ? `engine: ${line.label}` : `staying in: ${line.label}`;
  const label = noChoice && line.for.includes('played') ? `${actedLabel(line.label, noChoice.slots)} · ${noChoice.words}` : line.label;
  if (line.for.includes('engine') && line.for.includes('played')) return `played the engine's move: ${label}`;
  return `${line.for.includes('engine') ? 'engine' : 'played'}: ${label}`;
};

function onlyChoiceNote(choice: LineChoice): string {
  const held = choice.onlyChoice ?? [];
  const slots = choice.slots.flatMap((slot, index) => (slot ? [{ slot, held: held.includes(index) }] : []));
  if (held.length === 0) return '';
  if (slots.length < 2 || slots.every(entry => entry.held)) return ' (only choice)';
  return ` (only choice: ${slots.filter(entry => entry.held).map(({ slot }) => (slot.kind === 'switch' ? `→ ${slot.pokemonName}` : slot.moveName)).join(' and ')})`;
}

function stepViews(line: EvalLine, ctx: LineViewContext): { rows: LineRowView[]; every: string[] } {
  const rows: LineRowView[] = [];
  const every: string[] = [];
  let actives: Actives = ctx.actives ?? { p1: [], p2: [] };
  let turn = ctx.turn;
  let clicked: Partial<Record<Side, { view: LineSideView; choice: LineChoice }>> = {};
  const rowOf = (die: ForcedDie) => {
    const mover = clicked[die.name.slot.slice(0, 2) as Side];
    return mover?.choice.slots.some(slot => slot?.kind === 'move' && slot.moveId === die.name.moveId) ? mover.view : null;
  };
  line.steps.forEach((step, index) => {
    actives = actAfter(actives, step);
    const words = wordsFor(ctx.rules, actives);
    const label = !step.replacement || index === 0 ? `T${turn++}` : '';
    const sides = (step.replacement === 'p1' ? ['p1'] : step.replacement === 'p2' ? ['p2'] : ['p1', 'p2']) as Side[];
    const views = sides.map((side): LineSideView => {
      const choice = side === 'p1' ? step.p1 : step.p2;
      const chips: string[] = [];
      for (const die of choice.slots.flatMap(slot => slot?.dice ?? [])) {
        const entry = step.dice.find(candidate => dieKey(candidate.die.name) === dieKey(die.name));
        if (entry?.shown) ((step.replacement && rowOf(die)?.chips) || chips).push(chipText(entry, wordsOfDie(entry, step, actives, words)));
      }
      const noChoice = index === 0 && side === line.side && line.for.includes('played') ? ctx.noChoice?.[side] : undefined;
      const shown = noChoice ? firstClicks(choice.label, noChoice) : choice.label;
      return { side, player: ctx.playerNames[SIDE_INDEX[side]], text: `${step.replacement ? replacesText([choice.label]) : shown}${onlyChoiceNote(choice)}`, chips };
    });
    if (!step.replacement) clicked = Object.fromEntries(views.map(view => [view.side, { view, choice: step[view.side] }]));
    // A replacement inside a turn plays on in the turn before it: its dice belong to that turn's number.
    for (const entry of step.dice) every.push(`${label || `T${turn - 1}`}: ${tooltipText(entry, wordsOfDie(entry, step, actives, words))}`);
    if (ctx.doubles) views.forEach((view, at) => rows.push({ key: `${index}-${view.side}`, turn: at === 0 ? label : '', sides: [view], first: index === 0 }));
    else rows.push({ key: String(index), turn: label, sides: views, first: index === 0 });
  });
  return { rows, every };
}

const ORDINALS = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];

export function rankWords(rank: number): string {
  if (rank <= 1) return 'top choice';
  if (rank < ORDINALS.length) return `${ORDINALS[rank]} choice`;
  const tens = rank % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[rank % 10] ?? 'th';
  return `${rank}${suffix} choice`;
}

const RATES_LOWEST = 'the reply the search rates lowest for this choice';

interface ReplyParts extends LineReply { short: string; hurts?: { cell: string | null; thin: boolean } }

function replyParts(line: EvalLine, ctx: Pick<LineViewContext, 'ranks' | 'playerNames' | 'worst'>): ReplyParts | null {
  const first = line.steps[0];
  if (!ctx.ranks || !first || first.replacement) return null;
  const other: Side = line.side === 'p1' ? 'p2' : 'p1';
  const label = first[other].label;
  const name = ctx.playerNames[SIDE_INDEX[other]];
  const hurt = ctx.worst?.(line.side, line);
  if (hurt && hurt.basis !== 'best' && sameAnswer(hurt.label, label)) {
    const thin = hurt.basis === 'punisher';
    const stands = thin ? ', from a thinly searched cell' : hurt.cell === null ? '' : `, ${hurt.cell} in its cell`;
    return { label, rank: `${RATES_LOWEST}${stands}`, off: false, short: 'hurts most', hurts: { cell: hurt.cell, thin } };
  }
  const at = ctx.ranks[other].findIndex(ranked => sameAnswer(ranked, label));
  if (at < 0) return { label, rank: `not among ${name}'s ranked choices`, off: true, short: 'not ranked' };
  if (at === 0) return { label, rank: `${name}'s ${rankWords(1)}`, off: false, short: rankWords(1) };
  return { label, rank: `${name}'s ${rankWords(at + 1)} in this search`, off: true, short: rankWords(at + 1) };
}

const CELL_TAG_TITLE = 'The lowest win chance for this choice among the replies the search ranks and tried often enough.';

const THIN_TAG_TITLE = "No reply of this choice was tried often enough; this is the row's lowest reply, from a thinly searched cell.";

export const RANK_TITLE = "The order of the opponent's choices in this search, which can differ from the share the matrix shows; the card lists the top three.";

const tagOf = (parts: ReplyParts | null): LineTag | null => {
  if (!parts) return null;
  const text = `(${parts.short})`;
  if (parts.hurts) return { text, hurts: true, title: parts.hurts.thin ? THIN_TAG_TITLE : CELL_TAG_TITLE };
  return { text, hurts: false, title: parts.off ? `${RANK_TITLE} ${REPLY_OFF_TOP_TITLE}` : RANK_TITLE };
};

const READ_NUMBERS_TITLE = 'At worst: the win chance against the reply that hurts this choice most, averaged over every die the search tried. Only replies the search ranks and tried often enough count. A line follows one answer with each die at its likeliest result.';

function readRowOf(line: EvalLine, parts: ReplyParts | null, ctx: Pick<LineViewContext, 'worst'>): { text: string; title: string | null } | null {
  if (!ctx.worst || line.versus === 'worst') return null;
  const hurt = ctx.worst(line.side, line);
  const title = hurt?.cell ? READ_NUMBERS_TITLE : null;
  if (hurt && hurt.basis !== 'best' && parts?.hurts) return { text: `same line as above: its reply hurts most${hurt.cell === null ? '' : ` (at worst ${hurt.cell})`}`, title };
  if (hurt && hurt.basis !== 'best' && parts) return { text: `no line against ${hurt.label}, the reply that hurts most${hurt.cell === null ? '' : ` (at worst ${hurt.cell})`}`, title };
  return { text: 'same line as above: the search names no reply that hurts it more', title: null };
}

function worstNote(line: EvalLine, reply: LineReply | null, ctx: Pick<LineViewContext, 'worst'>): string | null {
  const hurt = ctx.worst?.(line.side, line);
  if (!hurt || hurt.basis === 'best' || !reply || sameAnswer(hurt.label, reply.label)) return null;
  return `No line against ${hurt.label}, ${RATES_LOWEST}. This line meets ${reply.label}.`;
}

function tooltipOf(every: string[]): string {
  const head = 'Play this line as a variation, with these dice';
  return every.length === 0 ? `${head}: none to force.` : `${head}:\n${every.join('\n')}`;
}

type ShortHead = Pick<LineBlockView, 'roleShort' | 'numbers' | 'numbersTitle' | 'tag' | 'stop' | 'stopTitle' | 'seed' | 'readRow' | 'readTitle'>;

function shortHead(line: EvalLine, parts: ReplyParts | null, row: string | null, ctx: LineViewContext): ShortHead {
  const endPct = winPctText(line.end, line.endFainted);
  const cell = parts?.hurts?.cell;
  const draws = unforcedParts(line);
  const read = readRowOf(line, parts, ctx);
  return {
    roleShort: roleShortText(line, ctx.neverActed?.[line.side]), tag: tagOf(parts), stop: stopRow(line, ctx.playerNames), stopTitle: endBoard(line),
    seed: draws && `seed decides: ${draws.words}`, readRow: read?.text ?? null, readTitle: read?.title ?? null,
    numbers: cell ? `at worst ${cell} · line ends ${endPct}` : row === null ? `line ends ${endPct}` : `row ${row} · line ends ${endPct}`,
    numbersTitle: cell ? READ_NUMBERS_TITLE : LINE_DIFFERS_SENTENCE,
  };
}

/** Player 1's lines first, each player's engine line before the played line; a played engine move has one line. */
export function lineBlocks(lines: readonly EvalLine[], ctx: LineViewContext): LineBlockView[] {
  const order = (line: EvalLine) => (line.side === 'p1' ? 0 : 2) + (line.for.includes('engine') ? 0 : 1);
  return [...lines].sort((a, b) => order(a) - order(b)).map((line, index) => {
    const { rows, every } = stepViews(line, ctx);
    const player = ctx.playerNames[SIDE_INDEX[line.side]];
    const endPct = winPctText(line.end, line.endFainted);
    const row = ctx.rowValues?.[line.side]?.[line.for.includes('engine') ? 'engine' : 'played'] ?? null;
    const parts = replyParts(line, ctx);
    const reply = parts && { label: parts.label, rank: parts.rank, off: parts.off };
    return {
      key: `${line.side}-${line.label}-${index}`, line, player, role: roleText(line, ctx.neverActed?.[line.side], ctx.noChoice?.[line.side]),
      end: row === null ? `ends at ${endPct} for ${player}` : `row ${row}, this line ends at ${endPct}`, endPct, row, differs: row !== null && row !== endPct, reply,
      rows, tooltip: tooltipOf(every), note: unforcedNote(line), endNote: endNote(line, ctx.playerNames), worstNote: worstNote(line, reply, ctx),
      ...shortHead(line, parts, row, ctx),
    };
  });
}
