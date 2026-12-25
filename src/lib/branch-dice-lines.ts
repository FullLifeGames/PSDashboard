import { dieLabel, shownTarget, type DiceReport, type DieName, type DieReport, type DieWords, type ForcedDie, type LiveHit } from '@fulllifegames/eval-engine';
import { foldHitReports, resultWord, wordsOf } from './branch-dice';
import { diceMarksOf, type DiceMarks } from './branch-dice-marks';

/** Forced-die display lines are `|-message|` lines: the replay client and the `/v1.0.2/` viewer print them as is. */

export const DIE_LINE = '|-message|';

export interface DieLine { at: number; text: string }

/** Where a turn's lines stand: `logIndex` counts the battle's log (`|split|` doubles lines), the shown log has one. */
export interface TurnWindow {
  battleLog: readonly string[];
  battleStart: number;
  shownLog: readonly string[];
  shownStart: number;
  complete: boolean;
}

const lowerFirst = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);

const percent = (chance: number): string => `${Math.round(chance * 1000) / 10} %`;

// The simulator's chance is the die's "happens" (a 95 % move hits at 0.95); a forced non-event has the complement.
const resultChance = (report: DieReport): number | undefined =>
  report.chance !== undefined && 'happens' in report.die.result && !report.die.result.happens ? 1 - report.chance : report.chance;

/** "Forced: Air Slash flinch, 60 %": subject and result of the die's label, then the chance when the die has one. */
export function dieText(report: DieReport, words: DieWords): string {
  const label = dieLabel(report.die, words);
  const cut = label.lastIndexOf(': ');
  const subject = label.slice(0, cut);
  const result = label.slice(cut + 2);
  const named = 'first' in report.die.result;
  const text = `Forced: ${subject}${named ? ', ' : ' '}${named ? result : lowerFirst(result)}`;
  const chance = resultChance(report);
  return chance === undefined ? text : `${text}, ${percent(chance)}`;
}

function noun(report: DieReport, words: DieWords): string {
  const { name, result } = report.die;
  if (name.kind === 'accuracy' && 'happens' in result) return result.happens ? 'hit' : 'miss';
  if (name.kind === 'speed-tie') return 'speed tie';
  return lowerFirst(resultWord(report.die, words));
}

const noEffectText = (report: DieReport, words: DieWords): string =>
  `Forced ${noun(report, words)}${report.landed === undefined ? ' had no effect' : `, ${report.landed} landed`}${report.reason ? `: ${report.reason}` : ''}`;

function startsAction(line: string): boolean {
  const type = line.split('|')[1];
  if (line === '|') return true;
  if (type === 'move') return !line.includes('|[from]');
  return type === 'cant' || type === 'switch' || type === 'drag' || type === 'upkeep' || type === 'turn' || type === 'win' || type === 'tie';
}

const endsTurn = (line: string): boolean => ['upkeep', 'turn', 'win', 'tie'].includes(line.split('|')[1]);

function shownIndex(window: TurnWindow, battleIndex: number): number {
  let count = 0;
  for (let index = window.battleStart; index < battleIndex; count++) {
    index += window.battleLog[index]?.startsWith('|split|') ? 3 : 1;
  }
  return window.shownStart + count;
}

function firstFrom(log: readonly string[], from: number, match: (line: string) => boolean): number {
  const found = log.findIndex((line, index) => index >= from && match(line));
  return found < 0 ? log.length : found;
}

const idOf = (text: string | undefined): string => (text ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

const isMoveOf = (line: string, name: DieName): boolean => {
  const fields = line.split('|');
  return fields[1] === 'move' && !line.includes('|[from]') && (fields[2] ?? '').split(':')[0] === name.slot && idOf(fields[3]) === name.moveId;
};

// A count the game cut short is read next to "The Pokémon was hit 1 time!", not behind the end-of-turn lines.
function afterHitCount(window: TurnWindow, name: DieName): number | undefined {
  if (name.kind !== 'hit-count') return undefined;
  const { shownLog, shownStart } = window;
  const move = shownLog.findIndex((line, index) => index >= shownStart && isMoveOf(line, name));
  if (move < 0) return undefined;
  for (let index = move + 1; index < shownLog.length && !startsAction(shownLog[index]); index++) {
    if (shownLog[index].split('|')[1] === '-hitcount') return index + 1;
  }
  return undefined;
}

/** The display lines of one executed turn; a die the simulator never drew gets its line once the turn completes. */
export function dieLines(report: DiceReport, window: TurnWindow, words: DieWords): DieLine[] {
  const lines: DieLine[] = [];
  for (const entry of foldHitReports(report.forced)) {
    const drawn = entry.logIndex !== undefined;
    if (drawn && entry.logIndex! < window.battleStart) continue;
    const at = drawn ? shownIndex(window, entry.logIndex!) : undefined;
    if (at !== undefined && (entry.took === 'applied' || entry.took === 'blocked')) lines.push({ at, text: dieText(entry, words) });
    if (entry.took === 'applied') continue;
    if (!drawn && !window.complete) continue;
    const end = at === undefined ? (afterHitCount(window, entry.die.name) ?? firstFrom(window.shownLog, window.shownStart, endsTurn)) : firstFrom(window.shownLog, at, startsAction);
    lines.push({ at: end, text: noEffectText(entry, words) });
  }
  return lines;
}

// The client splits a line at every pipe and prints the first field: a broken bar (U+00A6) stands in for a quoted pipe.
const asField = (text: string): string => text.replaceAll('|', '\u00a6');

export function withDieLines(log: readonly string[], lines: readonly DieLine[]): readonly string[] {
  if (lines.length === 0) return log;
  const sorted = lines.map((line, order) => ({ ...line, order })).sort((a, b) => a.at - b.at || a.order - b.order);
  const out: string[] = [];
  let next = 0;
  log.forEach((line, index) => {
    while (next < sorted.length && sorted[next].at <= index) out.push(`${DIE_LINE}${asField(sorted[next++].text)}`);
    out.push(line);
  });
  while (next < sorted.length) out.push(`${DIE_LINE}${asField(sorted[next++].text)}`);
  return out;
}

type Battle = LiveHit['battle'];

type Standing = Map<string, { species: string; fainted: boolean }>;

function standingAt(shown: readonly string[], end: number): Standing {
  const standing: Standing = new Map();
  for (const line of shown.slice(0, end)) {
    const [, type, ident, detail] = line.split('|');
    const slot = ident?.split(':')[0];
    if (!slot) continue;
    const body = standing.get(slot);
    if (type === 'switch' || type === 'drag' || type === 'replace') standing.set(slot, { species: detail.split(',')[0], fainted: false });
    else if (body && (type === 'detailschange' || type === '-formechange')) body.species = detail.split(',')[0];
    else if (body && type === 'faint') body.fainted = true;
    // Ally Switch: `|swap|p1a: X|1` moves X to the position of that index
    else if (body && type === 'swap') {
      const other = `${slot.slice(0, 2)}${'abc'[Number(detail)]}`;
      const moved = standing.get(other);
      standing.set(other, body);
      if (moved) standing.set(slot, moved);
      else standing.delete(slot);
    }
  }
  return standing;
}

const sideOf = (slot: string): string => slot.slice(0, 2);

function slotWordAt(standing: Standing, own: string, words: DieWords): (slot: string) => string {
  const foes = [...standing].flatMap(([slot, body]) => (sideOf(slot) === sideOf(own) || body.fainted ? [] : [body.species]));
  return slot => {
    const species = standing.get(slot)?.species;
    if (!species) return words.slot(slot);
    return slot !== own && sideOf(slot) === sideOf(own) ? shownTarget(species, -1, foes) : species;
  };
}

// A drag die's option is the protocol name of the body it brings in.
function withDraggedSpecies(battle: Battle, die: ForcedDie): ForcedDie {
  if (die.name.kind !== 'drag' || !('option' in die.result)) return die;
  const { option } = die.result;
  const dragged = battle.sides[die.name.slot[1] === '1' ? 0 : 1].pokemon?.find(body => body.name === option);
  return dragged ? { ...die, result: { option: dragged.species.name } } : die;
}

function namedIn(battle: Battle, shown: readonly string[], start: TurnStart): (entry: DieReport) => { die: ForcedDie; words: DieWords } {
  const turnFrom = shown.slice(0, start.shownStart).findLastIndex(line => line.startsWith('|turn|')) + 1;
  const window = { battleLog: battle.log, battleStart: start.battleStart, shownLog: shown, shownStart: start.shownStart, complete: true };
  return ({ die, logIndex }) => {
    const { slot: own, moveId, targetSlot } = die.name;
    const move = shown.findIndex((line, index) => index >= turnFrom && isMoveOf(line, die.name));
    const drawnAt = logIndex !== undefined && logIndex >= start.battleStart ? shownIndex(window, logIndex) : start.shownStart;
    const slotWord = slotWordAt(standingAt(shown, move < 0 ? drawnAt : move), own, start.words);
    const named = { die: withDraggedSpecies(battle, die), words: { ...start.words, slot: slotWord } };
    if (!targetSlot || targetSlot === own || !moveId || battle.sides[0].active.length < 2) return named;
    const spread = battle.dex.moves.get(moveId).target.startsWith('allAdjacent') || (move >= 0 && shown[move].includes('|[spread]'));
    if (!spread) return named;
    const arrow = (id: string) => (id === moveId ? `${start.words.move(id)} → ${slotWord(targetSlot)}` : start.words.move(id));
    return { ...named, words: { ...named.words, move: arrow } };
  };
}

export interface TurnStart { battleStart: number; shownStart: number; words: DieWords }

export const turnStart = (battle: Battle, shown: readonly string[]): TurnStart =>
  ({ battleStart: battle.log.length, shownStart: shown.length, words: wordsOf(battle) });

/** The report, display lines and marks of the turn just played; the turn is complete once `|upkeep` shows. */
export function entryDice(
  report: DiceReport | undefined, start: TurnStart, battle: Battle, shown: readonly string[], waiting: boolean,
): { diceReport?: DiceReport; dieLines?: DieLine[]; diceMarks?: DiceMarks } {
  if (!report) return {};
  const complete = !waiting || shown.some((line, index) => index >= start.shownStart && line.startsWith('|upkeep'));
  const lines = dieLines(report, { battleLog: battle.log, battleStart: start.battleStart, shownLog: shown, shownStart: start.shownStart, complete }, start.words);
  const marks = diceMarksOf(report, start.words, namedIn(battle, shown, start));
  return { diceReport: report, ...(lines.length > 0 ? { dieLines: lines } : {}), ...(marks ? { diceMarks: marks } : {}) };
}
