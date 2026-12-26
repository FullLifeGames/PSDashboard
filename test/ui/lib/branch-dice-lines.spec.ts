import { describe, expect, test } from 'vitest';
import type { DiceReport, DieReport, DieName, DieResult } from '@fulllifegames/eval-engine';
import { branchFrameLog } from '../../../src/lib/branch-log';
import { DIE_LINE, dieLines, dieText, entryDice, withDieLines, type TurnWindow } from '../../../src/lib/branch-dice-lines';
import { wordsOf } from '../../../src/lib/branch-dice';
import { diceMarksOf } from '../../../src/lib/branch-dice-marks';
import { loadSimMods } from '@fulllifegames/eval-engine';
import { diceBattle, setOf, type DiceBoard } from '../fixtures/dice-battle';

await loadSimMods('gen9championscustomgame');

// The report's index counts the battle's log (a `|split|` line, both versions of a line); the shown log has one.
const words = wordsOf(diceBattle({ p1: [setOf('Noivern', ['airslash', 'splash'])], p2: [setOf('Snorlax', ['splash'])] }));

const BATTLE_LOG = [
  '|old', '|old two',
  '|move|p1a: Noivern|Air Slash|p2a: Snorlax',
  '|split|p2', '|-damage|p2a: Snorlax|60/100', '|-damage|p2a: Snorlax|60/100',
  '|move|p2a: Snorlax|Splash|p2a: Snorlax',
  '|-activate|p2a: Snorlax|move: Splash',
  '|upkeep',
  '|turn|2',
];
const SHOWN_LOG = [
  '|old', '|old two',
  '|move|p1a: Noivern|Air Slash|p2a: Snorlax',
  '|-damage|p2a: Snorlax|60/100',
  '|move|p2a: Snorlax|Splash|p2a: Snorlax',
  '|-activate|p2a: Snorlax|move: Splash',
  '|upkeep',
  '|turn|2',
];
const WINDOW: TurnWindow = { battleLog: BATTLE_LOG, battleStart: 2, shownLog: SHOWN_LOG, shownStart: 2, complete: true };

const name = (kind: DieName['kind'], extra: Partial<DieName> = {}): DieName => ({ slot: 'p1a', moveId: 'airslash', targetSlot: 'p2a', kind, ...extra });
const report = (kind: DieName['kind'], result: DieResult, rest: Partial<DieReport>, extra: Partial<DieName> = {}): DieReport =>
  ({ die: { name: name(kind, extra), result }, took: 'applied', ...rest });
const turnReport = (...forced: DieReport[]): DiceReport => ({ forced, naturalEndSeed: '1,2,3,4' });

describe('the text of a forced die', () => {
  test('a chance names its result and the chance of that result, as a percent', () => {
    expect(dieText(report('secondary', { happens: true }, { chance: 0.3 }, { effectId: 'flinch' }), words)).toBe('Forced: Air Slash flinch, 30 %');
    expect(dieText(report('accuracy', { happens: false }, { chance: 0.95 }), words)).toBe('Forced: Air Slash misses, 5 %');
    expect(dieText(report('crit', { happens: true }, { chance: 1 / 24 }), words)).toBe('Forced: Air Slash crit, 4.2 %');
    expect(dieText(report('secondary', { happens: true }, { chance: 0.6 }, { effectId: 'flinch' }), words)).toBe('Forced: Air Slash flinch, 60 %');
  });

  test.each([
    ['accuracy', 'hits', 'misses', 0.95, '95 %', '5 %', {}],
    ['crit', 'crit', 'no crit', 1 / 24, '4.2 %', '95.8 %', {}],
    ['stalling', 'succeeds again', 'fails', 1 / 3, '33.3 %', '66.7 %', {}],
    ['secondary', 'flinch', 'no flinch', 0.3, '30 %', '70 %', { effectId: 'flinch' }],
  ] as const)('a %s die forced each way names the chance of the result it forced', (kind, happensWord, otherWord, chance, happensPercent, otherPercent, extra) => {
    const text = (happens: boolean) => dieText(report(kind, { happens }, { chance }, extra), words);
    expect(text(true)).toMatch(new RegExp(`^Forced: .+ ${happensWord}, ${happensPercent.replace('.', '\\.')}$`));
    expect(text(false)).toMatch(new RegExp(`^Forced: .+ ${otherWord}, ${otherPercent.replace('.', '\\.')}$`));
  });

  test('a die forced to happen at certainty reads 100 %', () => {
    expect(dieText(report('secondary', { happens: true }, { chance: 1 }, { effectId: 'brn' }), words)).toBe('Forced: Air Slash burn, 100 %');
  });

  test('a die with no chance to name leaves the percent out', () => {
    expect(dieText(report('damage-roll', { step: 8 }, {}), words)).toBe('Forced: Air Slash damage roll 9');
    expect(dieText(report('hit-count', { hits: 3 }, {}), words)).toBe('Forced: Air Slash 3 hits');
    expect(dieText(report('speed-tie', { first: 'p2a' }, {}, { moveId: '', slot: 'p1a', targetSlot: 'p2a' }), words)).toBe('Forced: Speed tie, Snorlax first');
  });
});

describe('the lines of a turn', () => {
  test('a die that took effect gets one line, before the lines of its event', () => {
    const lines = dieLines(turnReport(report('accuracy', { happens: false }, { chance: 0.95, logIndex: 3 })), WINDOW, words);
    expect(lines).toEqual([{ at: 3, text: 'Forced: Air Slash misses, 5 %' }]);
  });

  test('the index of the battle\'s log counts the split lines the shown log does not have', () => {
    // index 6 is after the damage triple (three lines in the battle's log, one in the shown log)
    const lines = dieLines(turnReport(report('secondary', { happens: true }, { chance: 0.3, logIndex: 6 }, { effectId: 'flinch' })), WINDOW, words);
    expect(lines).toEqual([{ at: 4, text: 'Forced: Air Slash flinch, 30 %' }]);
  });

  test('a die that drew and had no effect adds a line at the end of its action, with the report\'s reason', () => {
    const lines = dieLines(turnReport(report('secondary', { happens: true }, { chance: 1, logIndex: 3, took: 'blocked', reason: 'the target already has a status' }, { effectId: 'brn' })), WINDOW, words);
    expect(lines).toEqual([
      { at: 3, text: 'Forced: Air Slash burn, 100 %' },
      { at: 4, text: 'Forced burn had no effect: the target already has a status' },
    ]);
  });

  test('a die the draw cannot answer gets the no-effect line alone: it decided nothing', () => {
    const lines = dieLines(turnReport(report('accuracy', { happens: false }, { chance: 1, logIndex: 3, took: 'no-chance', reason: 'the draw has no way to give this answer' })), WINDOW, words);
    expect(lines).toEqual([{ at: 4, text: 'Forced miss had no effect: the draw has no way to give this answer' }]);
  });

  test('a die the simulator never drew says so at the end of the turn, once the turn is complete', () => {
    const never = report('secondary', { happens: true }, { took: 'no-draw', reason: 'Air Slash drew no secondary this turn' }, { effectId: 'brn' });
    expect(dieLines(turnReport(never), WINDOW, words)).toEqual([{ at: 6, text: 'Forced burn had no effect: Air Slash drew no secondary this turn' }]);
    expect(dieLines(turnReport(never), { ...WINDOW, complete: false }, words)).toEqual([]);
  });

  test('a die drawn before this part of a paused turn has its lines from the part that drew it', () => {
    const earlier = report('accuracy', { happens: false }, { chance: 0.95, logIndex: 1 });
    expect(dieLines(turnReport(earlier), WINDOW, words)).toEqual([]);
  });

  test('a turn without a forced die has no line', () => {
    expect(dieLines(turnReport(), WINDOW, words)).toEqual([]);
  });
});

describe('the dice part of a history entry', () => {
  const never = report('secondary', { happens: true }, { took: 'no-draw', reason: 'Air Slash drew no secondary this turn' }, { effectId: 'brn' });
  const start = { battleStart: 2, shownStart: 2, words };
  const battle = { log: BATTLE_LOG, sides: [{ active: [null] }] } as never;
  const marksOf = (report: DiceReport) => diceMarksOf(report, words);

  test('a turn with no forced die leaves the entry as it was', () => {
    expect(entryDice(undefined, start, battle, SHOWN_LOG, false)).toEqual({});
    expect(entryDice(turnReport(), start, battle, SHOWN_LOG, false)).toEqual({ diceReport: turnReport(), diceMarks: marksOf(turnReport()) });
  });

  test('a turn that waits for a replacement after its actions ended is complete: the end-of-turn faint comes after the last action', () => {
    expect(entryDice(turnReport(never), start, battle, SHOWN_LOG, true)).toEqual({
      diceReport: turnReport(never),
      diceMarks: marksOf(turnReport(never)),
      dieLines: [{ at: 6, text: 'Forced burn had no effect: Air Slash drew no secondary this turn' }],
    });
  });

  test('a turn that paused for a switch in the middle has more to play: a die not drawn yet stays quiet', () => {
    const midTurn = SHOWN_LOG.slice(0, 5);
    expect(entryDice(turnReport(never), start, battle, midTurn, true)).toEqual({ diceReport: turnReport(never), diceMarks: marksOf(turnReport(never)) });
    expect(entryDice(turnReport(never), start, battle, SHOWN_LOG, false)).toEqual({
      diceReport: turnReport(never),
      diceMarks: marksOf(turnReport(never)),
      dieLines: [{ at: 6, text: 'Forced burn had no effect: Air Slash drew no secondary this turn' }],
    });
  });
});

const publicLines = (log: readonly string[]): string[] => log.filter((line, index, all) => !all[index - 1]?.startsWith('|split|') && !line.startsWith('|t:|'))
  .map((line, index, all) => (line.startsWith('|split|') ? all[index + 1] : line));

function markedTurn(board: DiceBoard, p1: string, p2: string, ...forced: DieReport[]) {
  const battle = diceBattle(board);
  const start = { battleStart: battle.log.length, shownStart: publicLines(battle.log).length, words: wordsOf(battle) };
  battle.choose('p1', p1);
  battle.choose('p2', p2);
  const marks = entryDice(turnReport(...forced), start, battle, publicLines(battle.log), false).diceMarks!;
  return [...marks.p1, ...marks.p2].map(mark => mark.label);
}

const forcedMiss = (moveId: string, targetSlot: string): DieReport => ({ die: { name: { slot: 'p1a', moveId, targetSlot, kind: 'accuracy' }, result: { happens: false } }, took: 'applied' });

describe('the names in the marks of a turn', () => {
  test('singles: a speed tie names the species with its forme, not the nickname', () => {
    const tie: DieReport = { die: { name: { slot: 'p1a', moveId: '', targetSlot: 'p2a', kind: 'speed-tie' }, result: { first: 'p2a' } }, took: 'applied' };
    const board = { p1: [setOf('Snorlax', ['splash'])], p2: [setOf('Calyrex-Shadow', ['splash'], { name: 'Rider' })] };
    expect(markedTurn(board, 'move splash', 'move splash', tie)).toEqual(['Speed tie: Calyrex-Shadow first']);
  });

  test('singles: the body a drag brings out is named by species', () => {
    const drag: DieReport = { die: { name: { slot: 'p2a', moveId: '', kind: 'drag' }, result: { option: 'Big' } }, took: 'applied' };
    const board = { p1: [setOf('Skarmory', ['whirlwind'])], p2: [setOf('Snorlax', ['splash']), setOf('Mamoswine', ['splash'], { name: 'Big' })] };
    expect(markedTurn(board, 'move whirlwind', 'move splash', drag)).toEqual(['Snorlax: dragged out for Mamoswine']);
  });

  test('Doubles OU: the target of a spread move is named with its forme, not as its base species', () => {
    const board = {
      format: 'gen9doublescustomgame',
      p1: [setOf('Calyrex-Ice', ['glaciallance']), setOf('Snorlax', ['splash'])],
      p2: [setOf('Calyrex-Shadow', ['splash'], { name: 'Calyrex' }), setOf('Snorlax', ['splash'])],
    };
    expect(markedTurn(board, 'move glaciallance, move splash', 'move splash, move splash', forcedMiss('glaciallance', 'p2a')))
      .toEqual(['Glacial Lance → Calyrex-Shadow: misses']);
  });

  test('VGC: a nicknamed target is named by species, and a partner that shows a foe\'s name reads "ally"', () => {
    const level = { level: 50 };
    const board = {
      format: 'gen9doublescustomgame',
      p1: [setOf('Sylveon', ['earthquake', 'dazzlinggleam'], level), setOf('Snorlax', ['splash'], level)],
      p2: [setOf('Snorlax', ['splash'], level), setOf('Mamoswine', ['splash'], { ...level, name: 'JOHN MAMMAL' })],
    };
    expect(markedTurn(board, 'move dazzlinggleam, move splash', 'move splash, move splash', forcedMiss('dazzlinggleam', 'p2b')))
      .toEqual(['Dazzling Gleam → Mamoswine: misses']);
    expect(markedTurn(board, 'move earthquake, move splash', 'move splash, move splash', forcedMiss('earthquake', 'p1b'), forcedMiss('earthquake', 'p2a')))
      .toEqual(['Earthquake → ally Snorlax: misses', 'Earthquake → Snorlax: misses']);
  });

  test('Champions VGC: a body that Mega Evolved is named with its Mega forme', () => {
    const board = {
      format: 'gen9championsdoublescustomgame',
      p1: [setOf('Garchomp', ['rockslide']), setOf('Snorlax', ['protect'])],
      p2: [setOf('Charizard', ['protect'], { name: 'Zard', item: 'Charizardite Y' }), setOf('Snorlax', ['protect'])],
    };
    expect(markedTurn(board, 'move rockslide, move protect', 'move protect mega, move protect', forcedMiss('rockslide', 'p2a')))
      .toEqual(['Rock Slide → Charizard-Mega-Y: misses']);
  });
});

describe('the shown log with the lines in it', () => {
  const lines = [{ at: 3, text: 'Forced: Air Slash misses, 5 %' }, { at: 4, text: 'Forced burn had no effect' }, { at: 4, text: 'Forced crit had no effect' }];

  test('puts each line before the line at its index, keeping the order of lines with one index', () => {
    const shown = withDieLines(SHOWN_LOG, lines);
    expect(shown).toEqual([
      '|old', '|old two',
      '|move|p1a: Noivern|Air Slash|p2a: Snorlax',
      `${DIE_LINE}Forced: Air Slash misses, 5 %`,
      '|-damage|p2a: Snorlax|60/100',
      `${DIE_LINE}Forced burn had no effect`,
      `${DIE_LINE}Forced crit had no effect`,
      '|move|p2a: Snorlax|Splash|p2a: Snorlax',
      '|-activate|p2a: Snorlax|move: Splash',
      '|upkeep',
      '|turn|2',
    ]);
  });

  test('a line at the end of the log goes last', () => {
    expect(withDieLines(['|a', '|b'], [{ at: 2, text: 'Forced x' }])).toEqual(['|a', '|b', `${DIE_LINE}Forced x`]);
  });

  // The replay client splits a line at every pipe and prints its first field, so a quoted protocol line broke off.
  test('a reason that quotes protocol lines reaches the frame whole: its pipes leave the line one field after the message type', () => {
    const reason = 'Triple Axel drew no accuracy: the protocol shows "|-activate|p1a: Glimmora|ability: Toxic Debris" and "|-miss|p2a: Weavile|p1a: Glimmora"';
    const shown = withDieLines(['|a'], [{ at: 1, text: `Forced 3 hits had no effect: ${reason}` }])[1];
    expect(shown.startsWith(DIE_LINE)).toBe(true);
    const text = shown.slice(DIE_LINE.length);
    expect(text).not.toContain('|');
    expect(text.replace(/\u00a6/g, '|')).toBe(`Forced 3 hits had no effect: ${reason}`);
    expect(shown.split('|')).toEqual(['', '-message', text]);
    expect(branchFrameLog(['|a'], [{ at: 1, text: 'Forced x: "|-miss|p1a: A"' }]).split('\n')[1]).toBe(`${DIE_LINE}Forced x: "\u00a6-miss\u00a6p1a: A"`);
  });

  test('no lines leave the log as it is', () => {
    expect(withDieLines(SHOWN_LOG, [])).toBe(SHOWN_LOG);
  });

  test('the frame log keeps the lines (the replay client renders a message line) and still drops what the embed must not show', () => {
    const frame = branchFrameLog([...SHOWN_LOG, '|c|chat'], lines);
    expect(frame.split('\n')).toContain(`${DIE_LINE}Forced: Air Slash misses, 5 %`);
    expect(frame).not.toContain('|c|');
    expect(branchFrameLog(SHOWN_LOG)).toBe(SHOWN_LOG.join('\n'));
  });

  test('the line is a message line, which the replay client prints as it is', () => {
    expect(DIE_LINE).toBe('|-message|');
  });
});
