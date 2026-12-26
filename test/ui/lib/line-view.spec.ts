import { describe, expect, test } from 'vitest';
import { DIE_KINDS, winPctText, type EvalLine, type ForcedDie, type LineDie, type LineStep } from '@fulllifegames/eval-engine';
import type { TurnSnapshot } from '@fulllifegames/replay-core';
import { activeNamesAt, LINE_DIFFERS_SENTENCE, LINE_PROVEN_SENTENCE, RANK_TITLE, REPLY_OFF_TOP_TITLE, differsSentences, lineBlocks, lineHelp, type LineViewContext } from '../../../src/lib/line-view';
import { REVIVAL_HELP, STOP_HELP } from '../../../src/lib/line-stop';
import { bothRolesLine, doublesLine, DOUBLES_NAMES, playedLine, singlesLine, SINGLES_NAMES } from '../fixtures/lines';

const singles: LineViewContext = { turn: 20, playerNames: SINGLES_NAMES, doubles: false, rules: { gen: 9, mod: undefined } };
const doubles: LineViewContext = {
  turn: 4, playerNames: DOUBLES_NAMES, doubles: true, rules: { gen: 9, mod: undefined },
  actives: { p1: ['Incineroar', 'Amoonguss'], p2: ['Urshifu', 'Rillaboom'] },
};

describe('lineBlocks', () => {
  test('a singles line is one row per step with both players, numbered from the graded turn', () => {
    const [block] = lineBlocks([singlesLine], singles);
    expect(block.player).toBe('Pepitopalotin');
    expect(block.role).toBe('engine: Hydro Pump');
    expect(block.rows.map(row => [row.turn, row.sides.map(side => `${side.player} ${side.text}`)])).toEqual([
      ['T20', ['Tzon Draining Kiss', 'Pepitopalotin Hydro Pump']],
      ['T21', ['Tzon → Corviknight', 'Pepitopalotin Moonblast']],
      ['T22', ['Tzon Brave Bird', 'Pepitopalotin Moonblast']],
    ]);
  });

  test('the head of a line of a body knocked out before it moved says staying in, never that it was played', () => {
    const asNever = { ...singles, neverActed: { p2: true } };
    expect(lineBlocks([playedLine], asNever)[0].role).toBe('staying in: Hyper Voice');
    expect(lineBlocks([{ ...playedLine, for: ['engine', 'played'] }], asNever)[0].role).toBe('engine: Hyper Voice');
    expect(lineBlocks([singlesLine], asNever)[0].role).toBe('engine: Hydro Pump');
    expect(lineBlocks([bothRolesLine], asNever)[0].role).toBe('played the engine\'s move: Draining Kiss');
  });

  test.each([
    ['fell', 'Incineroar was knocked out before it moved, so the log shows no choice'],
    ['ended', 'Incineroar was cut off by the end of the game, so the log shows no choice'],
  ] as const)('the role of a doubles line with a slot that showed no choice (%s) names the slot that moved and why, never the stand-in', (reason, words) => {
    const standIn = { ...doublesLine, label: 'Fake Out → Rillaboom + Spore → Zamazenta', for: ['played'] } as EvalLine;
    const ctx = { ...doubles, noChoice: { p1: { slots: [{ slot: 0, reason }], words } } } as LineViewContext;
    expect(lineBlocks([standIn], ctx)[0].role).toBe(`played: Spore → Zamazenta · ${words}`);
    expect(lineBlocks([{ ...standIn, for: ['engine', 'played'] }], ctx)[0].role).toBe(`played the engine's move: Spore → Zamazenta · ${words}`);
    expect(lineBlocks([{ ...standIn, for: ['engine'] }], ctx)[0].role).toBe('engine: Fake Out → Rillaboom + Spore → Zamazenta');
    expect(lineBlocks([{ ...standIn, side: 'p2' }], ctx)[0].role).toBe('played: Fake Out → Rillaboom + Spore → Zamazenta');
    expect(lineBlocks([standIn], doubles)[0].role).toBe('played: Fake Out → Rillaboom + Spore → Zamazenta');
  });

  test.each([
    ['fell', 'Incineroar was knocked out before it moved, so the log shows no choice'],
    ['ended', 'Incineroar was cut off by the end of the game, so the log shows no choice'],
  ] as const)('the first step of a doubles played line names the click that moved, why the other slot shows none (%s), and what the line plays for it', (reason, words) => {
    const standIn = { ...doublesLine, label: 'Fake Out → Rillaboom + Spore → Zamazenta', for: ['played'] } as EvalLine;
    const ctx = { ...doubles, noChoice: { p1: { slots: [{ slot: 0, reason }], words } } } as LineViewContext;
    const first = (line: EvalLine, at: LineViewContext) => lineBlocks([line], at)[0].rows[0].sides.map(side => side.text);
    const shown = `Spore → Zamazenta · ${words} · the line plays Fake Out → Rillaboom`;
    expect(first(standIn, ctx)).toEqual([shown]);
    expect(first({ ...standIn, for: ['engine', 'played'] }, ctx)).toEqual([shown]);
    expect(first({ ...standIn, for: ['engine'] }, ctx)).toEqual(['Fake Out → Rillaboom + Spore → Zamazenta']);
    expect(lineBlocks([standIn], ctx)[0].rows[1].sides[0].text).toBe('Sucker Punch → Terapagos + Protect');
    expect(first(standIn, doubles)).toEqual(['Fake Out → Rillaboom + Spore → Zamazenta']);
    expect(first({ ...standIn, side: 'p2' }, ctx)).toEqual(['Fake Out → Rillaboom + Spore → Zamazenta']);
  });

  test('a singles played line says why the log shows no choice and names what the line plays, never as a click of the player', () => {
    const words = 'Urshifu was cut off by the end of the game, so the log shows no choice';
    const ctx: LineViewContext = { ...singles, noChoice: { p2: { slots: [{ slot: 0, reason: 'ended' }], words } } };
    expect(lineBlocks([playedLine], ctx)[0].rows[0].sides.map(side => side.text)).toEqual(['Draining Kiss', `${words} · the line plays Hyper Voice`]);
  });

  test('chips name the dice that could have gone the other way and nothing quiet (3a)', () => {
    const [block] = lineBlocks([singlesLine], singles);
    const chips = block.rows.map(row => row.sides.map(side => side.chips));
    expect(chips[0]).toEqual([[], ['Hydro Pump: hits (80%)']]);
    expect(chips[1]).toEqual([[], []]);
    expect(chips[2]).toEqual([['Brave Bird: KO (10 of 16 rolls)'], []]);
  });

  describe('a step where the game leaves a side one choice', () => {
    const marked = (line: EvalLine, at: number, side: 'p1' | 'p2', onlyChoice: number[]): EvalLine =>
      ({ ...line, steps: line.steps.map((step, index) => (index === at ? { ...step, [side]: { ...step[side], onlyChoice } } : step)) });
    const texts = (line: EvalLine, ctx: LineViewContext) => lineBlocks([line], ctx)[0].rows.flatMap(row => row.sides.map(side => `${side.side} ${side.text}`));

    test('singles: the label stands beside the choice and no other step carries it', () => {
      expect(texts(marked(singlesLine, 2, 'p1', [0]), singles)).toEqual([
        'p1 Draining Kiss', 'p2 Hydro Pump', 'p1 → Corviknight', 'p2 Moonblast', 'p1 Brave Bird (only choice)', 'p2 Moonblast',
      ]);
    });

    test('doubles: the label names the held slot\'s choice, a switch with its arrow', () => {
      const held = marked(marked(doublesLine, 0, 'p1', [1]), 0, 'p2', [0]);
      expect(texts(held, doubles).slice(0, 2)).toEqual([
        'p1 Fake Out → Rillaboom + Spore → Zamazenta (only choice: Spore)',
        'p2 Sucker Punch → Terapagos + Protect (only choice: Sucker Punch)',
      ]);
      const bench = { ...doublesLine, steps: doublesLine.steps.map((step, index) => (index === 0 ? { ...step, p1: { ...step.p1, slots: [step.p1.slots[0], { kind: 'switch' as const, speciesId: 'garchomp', pokemonName: 'Garchomp' }], onlyChoice: [1] } } : step)) };
      expect(texts(bench, doubles)[0]).toBe('p1 Fake Out → Rillaboom + Spore → Zamazenta (only choice: → Garchomp)');
    });

    test('doubles: both slots held, or a replacement of one body, read plainly', () => {
      expect(texts(marked(doublesLine, 0, 'p1', [0, 1]), doubles)[0]).toBe('p1 Fake Out → Rillaboom + Spore → Zamazenta (only choice)');
      expect(texts(marked(doublesLine, 1, 'p2', [0]), doubles)[2]).toBe('p2 replaces: → Zamazenta-Crowned (only choice)');
    });
  });

  test('the tooltip of the play button lists every forced die, the quiet ones too', () => {
    const [block] = lineBlocks([singlesLine], singles);
    expect(block.tooltip).toContain('Play this line as a variation');
    expect(block.tooltip.split('\n').slice(1)).toEqual([
      'T20: Hydro Pump: hits (80%)',
      'T20: Hydro Pump: no crit (96%)',
      'T21: Moonblast: no Special Attack change (70%)',
      'T22: Brave Bird: damage roll 8 (KO in 10 of 16 rolls)',
    ]);
  });

  test('a line that forces no die says so in its tooltip', () => {
    expect(lineBlocks([playedLine], singles)[0].tooltip).toBe('Play this line as a variation, with these dice: none to force.');
  });

  test('the end value reads as the turn card writes a win chance, for the line\'s own player', () => {
    expect(lineBlocks([singlesLine], singles)[0].end).toMatch(/^ends at \d+% for Pepitopalotin$/);
    expect(lineBlocks([bothRolesLine], singles)[0].end).toMatch(/ for Tzon$/);
  });

  test('player 1 first, each player\'s engine line before the played line; a player who played the engine\'s move has one line', () => {
    const blocks = lineBlocks([playedLine, singlesLine, bothRolesLine], singles);
    expect(blocks.map(block => `${block.player} · ${block.role}`)).toEqual([
      'Tzon · played the engine\'s move: Draining Kiss',
      'Pepitopalotin · engine: Hydro Pump',
      'Pepitopalotin · played: Hyper Voice',
    ]);
  });

  test('doubles: one row per player and step, the turn number on the first row of a step, a replacement as its own row', () => {
    const [block] = lineBlocks([doublesLine], doubles);
    expect(block.rows.map(row => [row.turn, row.sides.map(side => `${side.player} ${side.text}`)])).toEqual([
      ['T4', ['pixelfrost Fake Out → Rillaboom + Spore → Zamazenta']],
      ['', ['Mstr_Hawk Sucker Punch → Terapagos + Protect']],
      ['', ['Mstr_Hawk replaces: → Zamazenta-Crowned']],
      ['T5', ['pixelfrost Fake Out → Zamazenta-Crowned + Protect']],
      ['', ['Mstr_Hawk Behemoth Bash → Rillaboom + Protect']],
    ]);
  });

  test('doubles chips ride on the player whose slot holds the die: a speed tie by the name of the body, a roll by the move', () => {
    const [block] = lineBlocks([doublesLine], doubles);
    expect(block.rows[0].sides[0].chips).toEqual(['Speed tie: Urshifu first (50%)', 'Spore: hits (75%)']);
    expect(block.rows[1].sides[0].chips).toEqual([]);
    expect(block.rows[4].sides[0].chips).toEqual(['Behemoth Bash: KO (12 of 16 rolls)']);
  });

  test('a line that leaves a draw to the seed says what the click cannot force', () => {
    const [block] = lineBlocks([{ ...singlesLine, unforced: ['hit-count', 'unnamed draw'] }], singles);
    expect(block.note).toBe('The click cannot force the number of hits of a multi-hit move, draws that no die names. The seed decides them.');
    expect(lineBlocks([singlesLine], singles)[0].note).toBeNull();
  });
});

describe('lineBlocks: the tester\'s smaller items', () => {
  const hitDie = (slot: string, moveId: string, targetSlot: string): ForcedDie => ({ name: { slot, moveId, targetSlot, kind: 'accuracy' }, result: { happens: true } });
  const shown = (die: ForcedDie, chance: number): LineDie => ({ die, chance, shown: true });
  const stepWith = (dice: LineDie[], over: Partial<LineStep> = {}): LineStep => ({
    p1: { choice: 'move 1, move 2', label: 'Rock Slide + Protect', slots: [{ kind: 'move', moveId: 'rockslide', moveName: 'Rock Slide', dice: dice.map(entry => entry.die) }, { kind: 'move', moveId: 'protect', moveName: 'Protect' }] },
    p2: { choice: 'move 1, move 2', label: 'Protect + Protect', slots: [{ kind: 'move', moveId: 'protect', moveName: 'Protect' }, { kind: 'move', moveId: 'protect', moveName: 'Protect' }] },
    dice, ...over,
  });
  const lineOf = (steps: LineStep[], over: Partial<EvalLine> = {}): EvalLine => ({ ...doublesLine, steps, ...over });

  test('a spread move\'s one die per target names its target, in the chips and in the tooltip (Rock Slide hits twice)', () => {
    const dice = [shown(hitDie('p1a', 'rockslide', 'p2a'), 0.9), shown(hitDie('p1a', 'rockslide', 'p2b'), 0.9)];
    const [block] = lineBlocks([lineOf([stepWith(dice)])], doubles);
    expect(block.rows[0].sides[0].chips).toEqual(['Rock Slide → Urshifu: hits (90%)', 'Rock Slide → Rillaboom: hits (90%)']);
    expect(block.tooltip.split('\n').slice(1)).toEqual(['T4: Rock Slide → Urshifu: hits (90%)', 'T4: Rock Slide → Rillaboom: hits (90%)']);
    const single = lineBlocks([lineOf([stepWith([dice[0]])])], doubles)[0];
    expect(single.rows[0].sides[0].chips).toEqual(['Rock Slide: hits (90%)']);
  });

  const stallOn = (line: EvalLine, side: 'p1' | 'p2', at: number, slot: string): EvalLine => {
    const die: ForcedDie = { name: { slot, moveId: 'protect', kind: 'stalling', effectId: 'protect' }, result: { happens: false } };
    const [first, ...later] = line.steps;
    const choice = first[side];
    const slots = choice.slots.map((entry, index) => (index === at && entry?.kind === 'move' ? { ...entry, moveId: 'protect', moveName: 'Protect', dice: [die] } : entry));
    return { ...line, steps: [{ ...first, [side]: { ...choice, slots }, dice: [{ die, chance: 2 / 3, shown: true }] }, ...later] };
  };
  test.each([
    ['singles', singles, stallOn(singlesLine, 'p2', 0, 'p2a')],
    ['doubles', doubles, stallOn(doublesLine, 'p2', 1, 'p2b')],
  ] as const)('a stalling move that fails shows its chip, %s', (_kind, ctx, line) => {
    const [block] = lineBlocks([line], ctx);
    expect(block.rows.flatMap(row => row.sides.flatMap(side => side.chips))).toContain('Protect: fails (67%)');
  });

  test('the dice of a replacement inside a turn are filed under that turn, not under "Replacement:"', () => {
    const roll = shown({ name: { slot: 'p1a', moveId: 'woodhammer', targetSlot: 'p2a', kind: 'crit' }, result: { happens: false } }, 0.96);
    const pivot = stepWith([]);
    const replacement: LineStep = { ...stepWith([roll]), replacement: 'p1' };
    const [block] = lineBlocks([lineOf([pivot, replacement])], doubles);
    expect(block.tooltip.split('\n').slice(1)).toEqual(['T4: Wood Hammer: no crit (96%)']);
    const [opening] = lineBlocks([lineOf([replacement])], doubles);
    expect(opening.tooltip.split('\n').slice(1)).toEqual(['T4: Wood Hammer: no crit (96%)']);
  });

  test.each([['singles', singles], ['doubles', doubles]] as const)('%s: a die of a click that a replacement finishes stands on the row that names the move', (_type, ctx) => {
    const roll = shown({ name: { slot: 'p1a', moveId: 'rockslide', targetSlot: 'p2a', kind: 'accuracy' }, result: { happens: true } }, 0.9);
    const pivot = stepWith([]);
    const replacement: LineStep = {
      p1: { choice: 'switch 3', label: '→ Garchomp', slots: [{ kind: 'switch', speciesId: 'garchomp', pokemonName: 'Garchomp', dice: [roll.die] }] },
      p2: pivot.p2, dice: [roll], replacement: 'p1',
    };
    const [block] = lineBlocks([lineOf([pivot, replacement])], ctx);
    expect(block.rows.flatMap(row => row.sides.map(side => [side.text, side.chips]))).toEqual([
      ['Rock Slide + Protect', ['Rock Slide: hits (90%)']], ['Protect + Protect', []], ['replaces: → Garchomp', []],
    ]);
  });

  test('a damage roll that decides a knock-out says its chance once: the rolls say the same thing', () => {
    const roll: ForcedDie = { name: { slot: 'p1a', moveId: 'weatherball', targetSlot: 'p2a', kind: 'damage-roll' }, result: { step: 8 } };
    const [block] = lineBlocks([lineOf([stepWith([{ die: roll, chance: 0.5625, shown: true, ko: { rolls: 9, of: 16 } }])])], doubles);
    expect(block.tooltip.split('\n')[1]).toBe('T4: Weather Ball: damage roll 9 (KO in 9 of 16 rolls)');
  });

  // Rolls from `of - rolls` up knock out, read against the boundary the simulator found (`ko`).
  test.each([
    ['roll 9 of a move that knocks out in 1 of 16 rolls', 8, 1, 'Vacuum Wave: no KO (15 of 16 rolls)', 'T4: Vacuum Wave: damage roll 9 (no KO in 15 of 16 rolls)'],
    ['the highest roll of that move', 15, 1, 'Vacuum Wave: KO (1 of 16 rolls)', 'T4: Vacuum Wave: damage roll 16 (KO in 1 of 16 rolls)'],
    ['the lowest roll that knocks out', 6, 10, 'Vacuum Wave: KO (10 of 16 rolls)', 'T4: Vacuum Wave: damage roll 7 (KO in 10 of 16 rolls)'],
    ['the roll just under the boundary', 5, 10, 'Vacuum Wave: no KO (6 of 16 rolls)', 'T4: Vacuum Wave: damage roll 6 (no KO in 6 of 16 rolls)'],
  ])('%s: the chip and the tooltip say what the forced roll does', (_name, step, rolls, chip, tooltip) => {
    for (const ctx of [singles, doubles]) {
      const roll: ForcedDie = { name: { slot: 'p1a', moveId: 'vacuumwave', targetSlot: 'p2a', kind: 'damage-roll' }, result: { step } };
      const [block] = lineBlocks([lineOf([stepWith([{ die: roll, chance: step >= 16 - rolls ? rolls / 16 : (16 - rolls) / 16, shown: true, ko: { rolls, of: 16 } }])])], { ...ctx, turn: 4 });
      expect(block.rows[0].sides.flatMap(side => side.chips)).toEqual([chip]);
      expect(block.tooltip.split('\n')[1]).toBe(tooltip);
    }
  });

  test('the note\'s last sentence agrees with its noun: one hit count is "it", draws are "them"', () => {
    expect(lineBlocks([{ ...singlesLine, unforced: ['hit-count'] }], singles)[0].note).toMatch(/The seed decides it\.$/);
    expect(lineBlocks([{ ...singlesLine, unforced: ['unnamed draw'] }], singles)[0].note).toMatch(/The seed decides them\.$/);
  });
});

describe('the note under a line names what the click cannot force', () => {
  const noteOf = (...unforced: string[]) => lineBlocks([{ ...singlesLine, unforced }], singles)[0].note;

  test('a random target reads as plain English, with its article and its plural', () => {
    expect(noteOf('random-target')).toBe('The click cannot force random targets. The seed decides them.');
    expect(noteOf('hit-count', 'random-target')).toBe('The click cannot force the number of hits of a multi-hit move, random targets. The seed decides them.');
  });

  test.each([
    ['one move', ['Thrash'], 'the target of Thrash', 'it'],
    ['two moves, in the order of the line', ['Thrash', 'Outrage'], 'the targets of Thrash and Outrage', 'them'],
    ['three moves', ['Outrage', 'Thrash', 'Petal Dance'], 'the targets of Outrage, Thrash and Petal Dance', 'them'],
    ['two Pokémon with one move', ['Outrage', 'Outrage'], 'the target of Outrage', 'it'],
  ])('a doubles line names the move whose target the seed picks: %s', (_name, moves, words, last) => {
    const unforcedTargets = moves.map((move, slot) => ({ side: 'p1' as const, slot: slot % 2, move }));
    const [block] = lineBlocks([{ ...doublesLine, unforced: ['random-target'], unforcedTargets }], doubles);
    expect(block.note).toBe(`The click cannot force ${words}. The seed decides ${last}.`);
    expect(block.seed).toBe(`seed decides: ${words}`);
  });

  test('other draws keep their words beside a named target', () => {
    const unforcedTargets = [{ side: 'p2' as const, slot: 0, move: 'Thrash' }];
    const [block] = lineBlocks([{ ...doublesLine, unforced: ['hit-count', 'random-target'], unforcedTargets }], doubles);
    expect(block.note).toBe('The click cannot force the number of hits of a multi-hit move, the target of Thrash. The seed decides them.');
  });

  test.each([...DIE_KINDS, 'unnamed draw'])('the kind "%s" has words of its own, not its name with the hyphens taken out', kind => {
    const note = noteOf(kind)!;
    const slug = `The click cannot force ${kind.replace(/-/g, ' ')}. The seed decides it.`;
    expect(note).toMatch(/^The click cannot force .+\. The seed decides (it|them)\.$/);
    expect(note, kind).not.toBe(slug);
    expect(note.slice('The click cannot force '.length), kind).not.toContain(':');
  });

  test.each([
    ['partiallytrapped turns', 'trap turns'], ['partialtrappinglock turns', 'trap turns'], ['slp turns', 'sleep turns'], ['confusion turns', 'confusion turns'], ['lockedmove turns', 'lock turns'],
  ])('the duration word "%s" reads "%s" in the note and in the seed row, singles and doubles', (word, words) => {
    expect(noteOf(word)).toBe(`The click cannot force ${words}. The seed decides them.`);
    expect(lineBlocks([{ ...singlesLine, unforced: [word] }], singles)[0].seed).toBe(`seed decides: ${words}`);
    expect(lineBlocks([{ ...doublesLine, unforced: [word, 'unnamed draw'] }], doubles)[0].seed).toBe(`seed decides: ${words}, draws that no die names`);
  });

  test('a condition word the app has no sentence for reads through the fallback, never as the bare protocol word with a colon', () => {
    expect(noteOf('encore turns')).toBe('The click cannot force encore turns. The seed decides it.');
  });

  test('every kind reads differently from every other', () => {
    const notes = [...DIE_KINDS, 'unnamed draw'].map(kind => noteOf(kind));
    expect(new Set(notes).size).toBe(notes.length);
  });
});

describe('the names a line\'s dice give a body that came in during the line', () => {
  const clicked = (label: string, ...slots: LineStep['p1']['slots']) => ({ choice: label, label, slots });
  const into = (pokemonName: string, species: string) => ({ kind: 'switch' as const, speciesId: species.toLowerCase().replace(/[^a-z]/g, ''), pokemonName });
  const used = (moveId: string, moveName: string, ...dice: ForcedDie[]) => ({ kind: 'move' as const, moveId, moveName, dice });
  const miss = (slot: string, moveId: string, targetSlot: string): ForcedDie => ({ name: { slot, moveId, targetSlot, kind: 'accuracy' }, result: { happens: false } });
  const tie: ForcedDie = { name: { slot: 'p2a', moveId: '', targetSlot: 'p1a', kind: 'speed-tie' }, result: { first: 'p1a' } };
  const stepOf = (p1: LineStep['p1'], p2: LineStep['p2'], ...dice: ForcedDie[]): LineStep => ({ p1, p2, dice: dice.map(die => ({ die, shown: true })) });
  const tooltip = (ctx: LineViewContext, ...steps: LineStep[]) => lineBlocks([{ ...singlesLine, steps }], ctx)[0].tooltip.split('\n').slice(1);

  test('singles: a nicknamed body that came in is named as the row that brought it in names it', () => {
    const steps = [
      stepOf(clicked('→ Urshifu-Rapid-Strike', into('Fists', 'Urshifu-Rapid-Strike')), clicked('Splash', used('splash', 'Splash'))),
      stepOf(clicked('Splash', used('splash', 'Splash')), clicked('Splash', used('splash', 'Splash', tie)), tie),
    ];
    expect(tooltip({ ...singles, actives: { p1: ['Snorlax'], p2: ['Slowbro'] } }, ...steps)).toEqual(['T21: Speed tie: Urshifu-Rapid-Strike first']);
  });

  test.each([
    ['singles', singles, ['Farigiraf'], ['Farigiraf'], 'Tzon'],
    ['doubles', doubles, ['Farigiraf', 'Amoonguss'], ['Urshifu', 'Farigiraf'], 'pixelfrost'],
  ] as const)('%s: a speed tie between two Pokémon of one name says whose goes first, in the row\'s chip and the tooltip', (_type, ctx, p1, p2, player) => {
    const between: ForcedDie = { name: { slot: 'p1a', moveId: '', targetSlot: p2.length > 1 ? 'p2b' : 'p2a', kind: 'speed-tie' }, result: { first: 'p1a' } };
    const click = clicked('Splash', used('splash', 'Splash', between));
    const step = stepOf(click, clicked('Splash', used('splash', 'Splash')), between);
    const at = { ...ctx, actives: { p1: [...p1], p2: [...p2] } };
    const [block] = lineBlocks([{ ...singlesLine, side: 'p1', steps: [step] }], at);
    const named = `Speed tie: ${player}'s Farigiraf first`;
    expect(block.rows[0].sides[0].chips).toEqual([named]);
    expect(block.tooltip.split('\n').slice(1)).toEqual([`T${ctx.turn}: ${named}`]);
  });

  const spread = [miss('p2a', 'rockslide', 'p1a'), miss('p2a', 'rockslide', 'p1b')];
  const slide = clicked('Rock Slide + Splash', used('rockslide', 'Rock Slide', ...spread), used('splash', 'Splash'));
  const idle = clicked('Splash + Splash', used('splash', 'Splash'), used('splash', 'Splash'));
  const actives = { p1: ['Snorlax', 'Amoonguss'], p2: ['Urshifu', 'Rillaboom'] };

  test('doubles: a body hit on a later turn, or on the turn it came in, is named by the species it came in with', () => {
    const arrive = stepOf(clicked('Splash + → Mamoswine', used('splash', 'Splash'), into('Big', 'Mamoswine')), idle);
    const named = ['Rock Slide → Snorlax: misses', 'Rock Slide → Mamoswine: misses'];
    expect(tooltip({ ...doubles, actives }, arrive, stepOf(idle, slide, ...spread))).toEqual(named.map(text => `T5: ${text}`));
    expect(tooltip({ ...doubles, actives }, stepOf(arrive.p1, slide, ...spread))).toEqual(named.map(text => `T4: ${text}`));
  });

  test('doubles: a replacement brings a body in too, and a partner that reads as a foe reads "ally"', () => {
    const replaced: LineStep = { p1: clicked('→ Rillaboom', null, into('Drum', 'Rillaboom')), p2: clicked('(waiting)', null, null), dice: [], replacement: 'p1' };
    const hits = [miss('p1a', 'earthquake', 'p1b'), miss('p1a', 'earthquake', 'p2b')];
    const quake = clicked('Earthquake + Splash', used('earthquake', 'Earthquake', ...hits), used('splash', 'Splash'));
    expect(tooltip({ ...doubles, actives }, stepOf(idle, idle), replaced, stepOf(quake, idle, ...hits)))
      .toEqual(['T5: Earthquake → ally Rillaboom: misses', 'T5: Earthquake → Rillaboom: misses']);
  });
});

describe('why a line ends', () => {
  test.each([['singles', singlesLine, singles, 1], ['doubles', doublesLine, doubles, 2]] as const)('%s: a line whose last step is a replacement names the body in its turn and shows no stop', (_type, line, ctx, slots) => {
    const step: LineStep = {
      p1: { choice: 'wait', label: '(waiting)', slots: Array.from({ length: slots }, () => null) },
      p2: { choice: 'switch 3', label: '→ Slowbro', slots: [{ kind: 'switch', speciesId: 'slowbro', pokemonName: 'Slowbro' }] }, dice: [], replacement: 'p2',
    };
    const [block] = lineBlocks([{ ...line, steps: [line.steps[0], step] }], ctx);
    expect(block.rows.at(-1)).toMatchObject({ turn: '', sides: [{ player: ctx.playerNames[1], text: 'replaces: → Slowbro' }] });
    expect([block.stop, block.endNote]).toEqual([null, null]);
  });

  test('a line that stops at an open replacement says so and names its end, with the player\'s name (singles and doubles)', () => {
    const [single] = lineBlocks([{ ...singlesLine, awaits: 'p1' }], singles);
    expect(single.endNote).toBe(`The line stops before ${SINGLES_NAMES[0]} sends in a replacement. Its end is the board before the switch-in.`);
    const [pair] = lineBlocks([{ ...doublesLine, awaits: 'p2' }], doubles);
    expect(pair.endNote).toBe(`The line stops before ${DOUBLES_NAMES[1]} sends in a replacement. Its end is the board before the switch-in.`);
    expect(lineBlocks([{ ...singlesLine, awaits: 'both' }], singles)[0].endNote).toBe(`The line stops before ${SINGLES_NAMES[0]} and ${SINGLES_NAMES[1]} send in their replacements. Its end is the board before the switch-in.`);
  });

  test.each([['singles', singlesLine, singles], ['doubles', doublesLine, doubles]] as const)('%s: a line that ends at a revival says who revives a Pokémon, in the note, the short row and the help', (_type, line, ctx) => {
    const [first, second] = ctx.playerNames;
    const [block] = lineBlocks([{ ...line, awaits: 'p1', revives: 'p1' }], ctx);
    expect(block.endNote).toBe(`The line stops before ${first} revives a Pokémon. Its end is the board before the revival.`);
    expect([block.stop, block.stopTitle]).toEqual([`stops before ${first} revives a Pokémon`, 'Its end is the board before the revival.']);
    expect(lineHelp([block])).toContain(REVIVAL_HELP);
    expect(lineHelp([block])).not.toContain(STOP_HELP);
    const [mixed] = lineBlocks([{ ...line, awaits: 'both', revives: 'p2' }], ctx);
    expect(mixed.stop).toBe(`stops before ${first}'s replacement and ${second} revives a Pokémon`);
    expect(mixed.endNote).toBe(`The line stops before ${first} sends in a replacement and ${second} revives a Pokémon. Its end is the board before either.`);
    expect(lineHelp([mixed])).toEqual(expect.arrayContaining([STOP_HELP, REVIVAL_HELP]));
  });

  test('a line that ends for another reason has no such note', () => {
    expect(lineBlocks([singlesLine], singles)[0].endNote).toBeNull();
    expect(lineBlocks([doublesLine], doubles)[0].endNote).toBeNull();
  });
});

describe('both numbers on a line', () => {
  const endOf = (line: EvalLine) => winPctText(line.end, line.endFainted);

  test('singles: the engine line carries its row value and the end value, and differs when the two print differently', () => {
    expect(endOf(singlesLine)).not.toBe('23%');
    const [block] = lineBlocks([singlesLine], { ...singles, rowValues: { p2: { engine: '23%', played: '40%' } } });
    expect(block.row).toBe('23%');
    expect(block.end).toBe(`row 23%, this line ends at ${endOf(singlesLine)}`);
    expect(block.differs).toBe(true);
    const [played] = lineBlocks([playedLine], { ...singles, rowValues: { p2: { engine: '23%', played: '40%' } } });
    expect(played.row).toBe('40%');
    expect(played.end).toBe(`row 40%, this line ends at ${endOf(playedLine)}`);
    const [both] = lineBlocks([bothRolesLine], { ...singles, rowValues: { p1: { engine: '11%', played: '12%' } } });
    expect(both.row).toBe('11%');
  });

  test('doubles: the pair\'s line reads its side\'s row value', () => {
    const [block] = lineBlocks([doublesLine], { ...doubles, rowValues: { p1: { engine: '61%' }, p2: { engine: '5%' } } });
    expect(block.end).toBe(`row 61%, this line ends at ${endOf(doublesLine)}`);
    expect(block.differs).toBe(true);
  });

  test('a line whose end prints as its row has both numbers and no difference to explain', () => {
    const [block] = lineBlocks([singlesLine], { ...singles, rowValues: { p2: { engine: endOf(singlesLine) } } });
    expect(block.end).toBe(`row ${endOf(singlesLine)}, this line ends at ${endOf(singlesLine)}`);
    expect(block.differs).toBe(false);
  });

  test('without a row value the block keeps today\'s words and never differs (the win-path lines have none)', () => {
    for (const rowValues of [undefined, {}, { p1: { engine: '50%' } }]) {
      const [block] = lineBlocks([singlesLine], { ...singles, ...(rowValues ? { rowValues } : {}) });
      expect(block.end).toBe(`ends at ${endOf(singlesLine)} for Pepitopalotin`);
      expect(block.row).toBeNull();
      expect(block.differs).toBe(false);
    }
  });

  test('the end value alone is on the block, for the Game review', () => {
    expect(lineBlocks([singlesLine], singles)[0].endPct).toBe(endOf(singlesLine));
  });
});

// `winPercent` shows exactly 100 only for an ended evaluation; a line stops before the game ends.
describe('the sentences under a section of lines', () => {
  const block = (row: string | null, endPct: string) => lineBlocks([singlesLine], { ...singles, ...(row ? { rowValues: { p2: { engine: row } } } : {}) })
    .map(item => ({ ...item, endPct }))[0];
  const rowOf = (row: string) => { const item = block(row, '50%'); return { differs: item.differs, row: item.row }; };

  test.each([['singles', singles], ['doubles', doubles]])('%s: a differing row gets the averages sentence, and a proven row the second one too', (_kind, ctx) => {
    const line = ctx === singles ? singlesLine : doublesLine;
    const at = (row: string) => lineBlocks([line], { ...ctx, rowValues: { p1: { engine: row }, p2: { engine: row } } });
    const rows = (blocks: ReturnType<typeof at>) => differsSentences(blocks);
    expect(rows(at('23%'))).toEqual([LINE_DIFFERS_SENTENCE]);
    expect(rows(at('100%'))).toEqual([LINE_DIFFERS_SENTENCE, LINE_PROVEN_SENTENCE]);
    expect(rows(at('0%'))).toEqual([LINE_DIFFERS_SENTENCE, LINE_PROVEN_SENTENCE]);
    const same = lineBlocks([line], { ...ctx, rowValues: { p1: { engine: lineBlocks([line], ctx)[0].endPct }, p2: { engine: lineBlocks([line], ctx)[0].endPct } } });
    expect(rows(same)).toEqual([]);
  });

  test('the proven sentence says what the row is and why the line differs, with no dash', () => {
    expect(LINE_PROVEN_SENTENCE).toBe('A row at 100% (or 0%) is one where every answer and die ends the game; its line stops before the game ends, so its end is the estimate of the position it stops at.');
    expect(rowOf('100%').row).toBe('100%');
  });
});

describe('the answer a line meets', () => {
  const ranked = (...p1: string[]) => ({ p1, p2: ['Hydro Pump', 'Hyper Voice'] });

  test('singles: the first answer reads as the opponent\'s top, second or third choice, or by its number', () => {
    const replyOf = (...order: string[]) => lineBlocks([singlesLine], { ...singles, ranks: ranked(...order) })[0].reply;
    expect(replyOf('Draining Kiss', 'Surf')).toEqual({ label: 'Draining Kiss', rank: "Tzon's top choice", off: false });
    expect(replyOf('Surf', 'Draining Kiss')).toEqual({ label: 'Draining Kiss', rank: "Tzon's second choice in this search", off: true });
    expect(replyOf('Surf', 'Earthquake', 'Draining Kiss')).toEqual({ label: 'Draining Kiss', rank: "Tzon's third choice in this search", off: true });
    expect(replyOf('A', 'B', 'C', 'Draining Kiss')).toEqual({ label: 'Draining Kiss', rank: "Tzon's fourth choice in this search", off: true });
    expect(replyOf('A', 'B', 'C', 'D', 'Draining Kiss')).toEqual({ label: 'Draining Kiss', rank: "Tzon's fifth choice in this search", off: true });
    expect(replyOf('A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'Draining Kiss')?.rank).toBe("Tzon's 12th choice in this search");
  });

  test('a pivot\'s pair rows stand for the bare move a line names', () => {
    expect(lineBlocks([singlesLine], { ...singles, ranks: ranked('Surf', 'Draining Kiss → Mew', 'Draining Kiss → Corviknight') })[0].reply)
      .toEqual({ label: 'Draining Kiss', rank: "Tzon's second choice in this search", off: true });
    expect(lineBlocks([singlesLine], { ...singles, ranks: ranked('Draining Kiss → Mew', 'Surf') })[0].reply)
      .toEqual({ label: 'Draining Kiss', rank: "Tzon's top choice", off: false });
  });

  test('a doubles joint choice with a switch part is never cut at its arrow', () => {
    const joint = 'Protect + → Basculegion';
    const line = { ...doublesLine, steps: [{ ...doublesLine.steps[0], p2: { ...doublesLine.steps[0].p2, label: 'Protect' } }, ...doublesLine.steps.slice(1)] };
    expect(lineBlocks([line], { turn: 4, playerNames: DOUBLES_NAMES, doubles: true, rules: { gen: 9, mod: undefined }, ranks: { p1: [], p2: [joint] } })[0].reply?.rank)
      .toBe("not among Mstr_Hawk's ranked choices");
  });

  test('an answer the ranking does not hold is named as such', () => {
    expect(lineBlocks([singlesLine], { ...singles, ranks: ranked('Surf') })[0].reply).toEqual({ label: 'Draining Kiss', rank: "not among Tzon's ranked choices", off: true });
  });

  test('the answer of the other side is read for either side\'s line: player 1\'s line meets player 2\'s answer', () => {
    expect(lineBlocks([bothRolesLine], { ...singles, ranks: ranked('Surf') })[0].reply).toEqual({ label: 'Hydro Pump', rank: "Pepitopalotin's top choice", off: false });
    expect(lineBlocks([bothRolesLine], { ...singles, ranks: { p1: [], p2: ['Surf', 'Hydro Pump'] } })[0].reply?.rank).toBe("Pepitopalotin's second choice in this search");
  });

  test('doubles: the pair of the other player is the answer, ranked by its combined label', () => {
    const pair = 'Sucker Punch → Terapagos + Protect';
    const [top] = lineBlocks([doublesLine], { ...doubles, ranks: { p1: [], p2: [pair, 'Other'] } });
    expect(top.reply).toEqual({ label: pair, rank: "Mstr_Hawk's top choice", off: false });
    const [second] = lineBlocks([doublesLine], { ...doubles, ranks: { p1: [], p2: ['Other', pair] } });
    expect(second.reply).toEqual({ label: pair, rank: "Mstr_Hawk's second choice in this search", off: true });
    expect(lineBlocks([doublesLine], { ...doubles, ranks: { p1: [], p2: ['Other'] } })[0].reply?.rank).toBe("not among Mstr_Hawk's ranked choices");
  });

  test('a line that opens with a replacement meets no answer, and a context without ranks names none', () => {
    const opening: EvalLine = { ...doublesLine, steps: [doublesLine.steps[1], ...doublesLine.steps.slice(2)] };
    expect(lineBlocks([opening], { ...doubles, ranks: { p1: [], p2: ['x'] } })[0].reply).toBeNull();
    expect(lineBlocks([singlesLine], singles)[0].reply).toBeNull();
    expect(lineBlocks([doublesLine], doubles)[0].reply).toBeNull();
  });
});

describe('the reply the search rates lowest, in the bracket', () => {
  const ranks = { p1: ['Draining Kiss', 'Surf'], p2: ['Hydro Pump', 'Hyper Voice'] };
  const worst = (label: string, basis: 'cell' | 'punisher' = 'cell', cell: string | null = basis === 'cell' ? '49%' : null) => () => ({ label, basis, cell });

  test('singles: a move, a switch and a thin cell', () => {
    expect(lineBlocks([bothRolesLine], { ...singles, ranks, worst: worst('Hydro Pump') })[0].reply)
      .toEqual({ label: 'Hydro Pump', rank: 'the reply the search rates lowest for this choice, 49% in its cell', off: false });
    expect(lineBlocks([bothRolesLine], { ...singles, ranks, worst: worst('Hydro Pump', 'punisher') })[0].reply?.rank)
      .toBe('the reply the search rates lowest for this choice, from a thinly searched cell');
  });

  test('a cell the matrix cannot price leaves the value out of the bracket', () => {
    expect(lineBlocks([bothRolesLine], { ...singles, ranks, worst: worst('Hydro Pump', 'cell', null) })[0].reply?.rank).toBe('the reply the search rates lowest for this choice');
  });

  test('a pair row of the card is the bare move the line meets: no "No line against" sentence, the bracket names the reply', () => {
    const [block] = lineBlocks([bothRolesLine], { ...singles, ranks, worst: worst('Hydro Pump → Mew') });
    expect(block.reply).toEqual({ label: 'Hydro Pump', rank: 'the reply the search rates lowest for this choice, 49% in its cell', off: false });
    expect(block.worstNote).toBeNull();
  });

  test('a line that meets another reply keeps its rank words and gets the sentence, which names the choice by those words too', () => {
    const [block] = lineBlocks([bothRolesLine], { ...singles, ranks, worst: worst('Hyper Voice') });
    expect(block.reply?.rank).toBe("Pepitopalotin's top choice");
    expect(block.worstNote).toBe('No line against Hyper Voice, the reply the search rates lowest for this choice. This line meets Hydro Pump.');
  });

  test('doubles: the joint choice is not repeated', () => {
    const joint = 'Sucker Punch → Terapagos + Protect';
    const [block] = lineBlocks([doublesLine], { turn: 4, playerNames: DOUBLES_NAMES, doubles: true, rules: { gen: 9, mod: undefined }, ranks: { p1: [], p2: [joint] }, worst: worst(joint) });
    expect(block.reply?.rank).toBe('the reply the search rates lowest for this choice, 49% in its cell');
  });
});

describe('a replacement names the bodies that come in, not the slot that passes', () => {
  const withPass: typeof doublesLine = {
    ...doublesLine,
    steps: doublesLine.steps.map(step => (step.replacement ? { ...step, p2: { ...step.p2, label: '→ Zamazenta-Crowned + pass' } } : step)),
  };

  test('the row of the Lines section', () => {
    const [block] = lineBlocks([withPass], doubles);
    expect(block.rows[2].sides[0].text).toBe('replaces: → Zamazenta-Crowned');
  });
});

describe('the short head of a line in the Lines section', () => {
  const ranks = { p1: ['Draining Kiss', 'Surf'], p2: ['Hydro Pump', 'Hyper Voice'] };
  const worst = (label: string, basis: 'cell' | 'punisher' = 'cell', cell: string | null = basis === 'cell' ? '49%' : null) => () => ({ label, basis, cell });
  const withLine = (line: EvalLine, ctx: LineViewContext) => lineBlocks([line], ctx)[0];
  const NUMBERS_TITLE = 'At worst: the win chance against the reply that hurts this choice most, averaged over every die the search tried. Only replies the search ranks and tried often enough count. A line follows one answer with each die at its likeliest result.';

  test.each([
    ['engine line', singlesLine, {}],
    ['played line', playedLine, {}],
    ["played · engine's move", bothRolesLine, {}],
    ['staying in', playedLine, { neverActed: { p2: true } }],
    ['engine line', { ...playedLine, for: ['engine', 'played'] } as EvalLine, { neverActed: { p2: true } }],
  ])('the role reads "%s" without the choice, which step one names', (text, line, extra) => {
    expect(withLine(line, { ...singles, ...extra }).roleShort).toBe(text);
  });

  test.each([['singles', singlesLine, singles], ['doubles', doublesLine, doubles]] as const)('%s: the numbers lead with the row and end, with no sentence in the text', (_kind, line, ctx) => {
    const withRow = { ...ctx, rowValues: { [line.side]: { engine: '12%' } } };
    expect(withLine(line, withRow).numbers).toBe(`row 12% · line ends ${winPctText(line.end, line.endFainted)}`);
    expect(withLine(line, ctx).numbers).toBe(`line ends ${winPctText(line.end, line.endFainted)}`);
    expect(withLine(line, withRow).numbersTitle).toBe(LINE_DIFFERS_SENTENCE);
  });

  test.each([
    ['top choice', ['Hydro Pump', 'Surf'], false],
    ['second choice', ['Surf', 'Hydro Pump'], true],
    ['not ranked', ['Surf'], true],
  ] as const)('the tag of the reply reads "(%s)", its title says it counts the order of the opponent\'s choices on the card, and the off-top explanation follows when the reply is not the top one', (short, order, off) => {
    const { tag } = withLine(bothRolesLine, { ...singles, ranks: { ...ranks, p2: [...order] } });
    expect(tag).toEqual({ text: `(${short})`, hurts: false, title: off ? `${RANK_TITLE} ${REPLY_OFF_TOP_TITLE}` : RANK_TITLE });
  });

  test('the rank title names the order of the opponent\'s choices on the card and the matrix share', () => {
    expect(RANK_TITLE).toBe("The order of the opponent's choices in this search, which can differ from the share the matrix shows; the card lists the top three.");
  });

  test('doubles: the tag of a pair reply carries the same title', () => {
    const pair = 'Sucker Punch → Terapagos + Protect';
    const { tag } = withLine(doublesLine, { ...doubles, ranks: { p1: [], p2: ['Other pair', pair] } });
    expect(tag).toEqual({ text: '(second choice)', hurts: false, title: `${RANK_TITLE} ${REPLY_OFF_TOP_TITLE}` });
  });

  test.each([['singles', bothRolesLine, singles, 'Hydro Pump'], ['doubles', doublesLine, { ...doubles, ranks: { p1: [], p2: ['Sucker Punch → Terapagos + Protect'] } }, 'Sucker Punch → Terapagos + Protect']] as const)('%s: a reply that hurts most puts "at worst" before the line end and tags "(hurts most)"', (_kind, line, ctx, reply) => {
    const block = withLine(line, { ...ctx, ranks: ctx.ranks ?? ranks, worst: worst(reply) });
    expect(block.numbers).toBe(`at worst 49% · line ends ${winPctText(line.end, line.endFainted)}`);
    expect(block.numbersTitle).toBe(NUMBERS_TITLE);
    expect(block.tag).toEqual({ text: '(hurts most)', hurts: true, title: 'The lowest win chance for this choice among the replies the search ranks and tried often enough.' });
    expect(block.readRow).toBe('same line as above: its reply hurts most (at worst 49%)');
    expect(block.readTitle).toBe(NUMBERS_TITLE);
  });

  test('a thin cell prices no "at worst", and the tag title says why', () => {
    const block = withLine(bothRolesLine, { ...singles, ranks, rowValues: { p1: { engine: '20%' } }, worst: worst('Hydro Pump', 'punisher') });
    expect(block.numbers).toBe(`row 20% · line ends ${winPctText(bothRolesLine.end, bothRolesLine.endFainted)}`);
    expect(block.tag?.title).toBe("No reply of this choice was tried often enough; this is the row's lowest reply, from a thinly searched cell.");
    expect(block.readTitle).toBeNull();
  });

  test('a line against another reply gets the row that says no line exists, and a worst line gets none', () => {
    const missing = withLine(bothRolesLine, { ...singles, ranks, worst: worst('Hyper Voice') });
    expect(missing.readRow).toBe('no line against Hyper Voice, the reply that hurts most (at worst 49%)');
    expect(missing.readTitle).toBe(NUMBERS_TITLE);
    const floor = withLine(bothRolesLine, { ...singles, ranks, worst: worst('Hyper Voice', 'punisher') });
    expect(floor).toMatchObject({ readRow: 'no line against Hyper Voice, the reply that hurts most', readTitle: null });
    expect(withLine({ ...bothRolesLine, versus: 'worst' }, { ...singles, ranks, worst: worst('Hydro Pump') }).readRow).toBeNull();
    expect(withLine(bothRolesLine, { ...singles, ranks }).readRow).toBeNull();
    expect(withLine(bothRolesLine, { ...singles, ranks, worst: () => null }).readRow).toBe('same line as above: the search names no reply that hurts it more');
  });

  test('doubles: the row that says no line exists names the joint reply and its cell', () => {
    const block = withLine(doublesLine, { ...doubles, ranks: { p1: [], p2: ['Sucker Punch → Terapagos + Protect'] }, worst: worst('Fake Out → Rillaboom + Spore → Zamazenta') });
    expect(block).toMatchObject({ readRow: 'no line against Fake Out → Rillaboom + Spore → Zamazenta, the reply that hurts most (at worst 49%)', readTitle: NUMBERS_TITLE });
  });

  test.each([['singles', 'p1', singles], ['doubles', 'p2', doubles]] as const)('%s: a stop is a short row naming the player, with the second sentence as its title, and a draw is a short seed row', (_kind, awaits, ctx) => {
    const line = ctx.doubles ? doublesLine : singlesLine;
    const block = withLine({ ...line, awaits, unforced: ['unnamed draw'] }, ctx);
    expect(block.stop).toBe(`stops before ${ctx.playerNames[awaits === 'p1' ? 0 : 1]}'s replacement`);
    expect(block.stopTitle).toBe('Its end is the board before the switch-in.');
    expect(block.seed).toBe('seed decides: draws that no die names');
    expect(withLine({ ...line, awaits: 'both' }, ctx).stop).toBe(`stops before ${ctx.playerNames[0]}'s and ${ctx.playerNames[1]}'s replacements`);
    expect(withLine(line, ctx)).toMatchObject({ stop: null, seed: null });
  });
});

describe('the sentences of "How to read a line"', () => {
  test.each([['singles', singlesLine, singles], ['doubles', doublesLine, doubles]] as const)('%s: the numbers sentence always, the proven sentence for a proven row, the stop and seed sentences only where a line has them', (_kind, line, ctx) => {
    const plain = lineBlocks([line], ctx);
    expect(lineHelp(plain)).toEqual([LINE_DIFFERS_SENTENCE]);
    const proven = lineBlocks([line], { ...ctx, rowValues: { [line.side]: { engine: '100%' } } });
    expect(lineHelp(proven)).toEqual([LINE_DIFFERS_SENTENCE, LINE_PROVEN_SENTENCE]);
    const stopped = lineBlocks([{ ...line, awaits: 'p1', unforced: ['random-target'] }], ctx);
    expect(lineHelp(stopped)).toEqual([LINE_DIFFERS_SENTENCE, STOP_HELP, 'The click cannot force random targets. The seed decides them.']);
  });

  test('two lines with the same draw note give it once', () => {
    const drawn = { ...singlesLine, unforced: ['random-target'] } as EvalLine;
    expect(lineHelp(lineBlocks([drawn, { ...playedLine, unforced: ['random-target'] }], singles)).filter(sentence => sentence.startsWith('The click'))).toHaveLength(1);
  });

  test('every row of a step carries whether it belongs to the first step, one row per side in doubles', () => {
    expect(lineBlocks([singlesLine], singles)[0].rows.map(row => row.first)).toEqual([true, false, false]);
    expect(lineBlocks([doublesLine], doubles)[0].rows.map(row => row.first)).toEqual([true, true, false, false, false]);
  });
});

describe('the names of the active slots', () => {
  test('a nicknamed body is named by its species, the name the rest of the card uses, in singles and doubles', () => {
    const mon = (name: string, speciesForme: string, slot: number) => ({ name, speciesForme, isActive: true, slot });
    const snapshot = {
      p1: { pokemon: [mon('TeraTurtle', 'Terapagos-Stellar', 0), mon('Amoonguss', 'Amoonguss', 1), { name: 'Bench', speciesForme: 'Pikachu', isActive: false }] },
      p2: { pokemon: [mon('Rilla', 'Rillaboom', 0)] },
    } as unknown as TurnSnapshot;
    expect(activeNamesAt(snapshot)).toEqual({ p1: ['Terapagos-Stellar', 'Amoonguss'], p2: ['Rillaboom'] });
  });

  test('a disguised body is named by itself, as the board and the options name it', () => {
    const side = (speciesForme: string) => ({ pokemon: [{ name: speciesForme, speciesForme, isActive: true, slot: 0 }] });
    const snapshot = { p1: side('Absol'), p2: side('Rillaboom'), standing: { p1: side('Zoroark-Hisui'), p2: side('Rillaboom') } } as unknown as TurnSnapshot;
    expect(activeNamesAt(snapshot)).toEqual({ p1: ['Zoroark-Hisui'], p2: ['Rillaboom'] });
  });
});
