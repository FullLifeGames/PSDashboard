import { describe, expect, test } from 'vitest';
import type { EvalLine, ForcedDie, WinStep } from '@fulllifegames/eval-engine';
import { chanceText, rankWords, sequenceNote, winStepViews, type WinPathsViewContext } from '../../../src/lib/win-paths-view';
import { doublesLine, DOUBLES_NAMES, singlesLine, SINGLES_NAMES } from '../fixtures/lines';

const ctx = (extra: Partial<WinPathsViewContext> = {}): WinPathsViewContext =>
  ({ turn: 23, playerNames: SINGLES_NAMES, doubles: false, host: { rules: { gen: 9, mod: undefined } }, side: 'p2', playedLabel: null, ...extra });
const spent = { cells: 3, turns: 5 };
const step = (kind: WinStep['kind'], status: WinStep['status'], extra: Partial<WinStep> = {}): WinStep => ({ kind, status, spent, ...extra });
const line = (extra: Partial<EvalLine> = {}): EvalLine => ({ ...singlesLine, for: [], ...extra });

describe('the win-path words', () => {
  test('the step names and the empty sentences', () => {
    const views = winStepViews([step('stronger', 'none'), step('luck', 'none'), step('mistake', 'none')], ctx());
    expect(views.map(view => view.title)).toEqual(['1 · A stronger play', '2 · Luck', '3 · A mistake by Tzon']);
    expect(views.map(view => view.empty)).toEqual(['None within 3 turns.', 'None within 3 turns at 1 in 1,000 or better.', 'None within 3 turns.']);
    expect(views.every(view => view.block === null && view.headline === null)).toBe(true);
  });

  test.each([
    { game: 'singles', extra: {} },
    { game: 'doubles and VGC', extra: { playerNames: DOUBLES_NAMES, doubles: true, side: 'p1' as const } },
  ])('$game: an empty best chance names the proof above it when that side wins in the proof', ({ extra }) => {
    const never = { playedNeverActed: true, playedLabel: 'stayed in (KO’d before acting)', ...extra };
    const [stopped] = winStepViews([step('stronger', 'stopped')], ctx({ ...never, proofMass: 0.56 }));
    expect(stopped.title).toContain('The best chance');
    const who = (extra as { playerNames?: string[] }).playerNames ? DOUBLES_NAMES[0] : SINGLES_NAMES[1];
    expect(stopped.empty).toBe(`Stopped at the search limit; the engine proved that ${who} wins in 56 % of the dice (turn 23, "How does ${who} win from here?").`);
    const [alone] = winStepViews([step('stronger', 'stopped')], ctx(never));
    expect(alone.empty).toBe('Stopped at the search limit; nothing found so far.');
  });

  test('a stopped step and a failed one each have one sentence', () => {
    const [stopped, failed] = winStepViews([step('luck', 'stopped'), step('stronger', 'failed', { error: 'broke' })], ctx());
    expect(stopped.empty).toBe('Stopped at the search limit; nothing found so far.');
    expect(failed.empty).toBe('This step could not run.');
    expect(failed.empty).not.toContain('broke');
  });

  test('step 1 names the chance whatever the opponent answers, beside the played choice', () => {
    const [view] = winStepViews([step('stronger', 'found', { chance: 0.5175, played: 0, line: line() })], ctx({ playedLabel: 'Hydro Pump' }));
    expect(view.headline).toBe('Hydro Pump wins within 3 turns in 52 % of the dice whatever Tzon plays. The engine proves no win within 3 turns for what Pepitopalotin played, Hydro Pump.');
    expect(view.empty).toBeNull();
    expect(view.block?.line.label).toBe('Hydro Pump');
    expect(view.block?.tooltip).toContain('Play this line as a variation');
  });

  test('step 1 without a played choice in the log shows the number alone; in doubles it says the rolls were sampled', () => {
    const [single] = winStepViews([step('stronger', 'found', { chance: 1, line: line() })], ctx());
    expect(single.headline).toBe('Hydro Pump wins within 3 turns in 100 % of the dice whatever Tzon plays.');
    const [pair] = winStepViews([step('stronger', 'found', { chance: 0.25, played: 0.1, line: { ...doublesLine, for: [] } })], ctx({ playerNames: DOUBLES_NAMES, doubles: true, side: 'p1', playedLabel: 'Protect + Protect' }));
    expect(pair.headline).toBe('Fake Out → Rillaboom + Spore → Zamazenta wins within 3 turns in 25 % of the dice whatever Mstr_Hawk plays (over sampled rolls). What pixelfrost played, Protect + Protect, wins in 10 % of the dice.');
    expect(pair.block?.rows.length).toBeGreaterThan(3);
  });

  test('step 1 on a body that was knocked out before it moved says so instead of naming a choice', () => {
    const host = { rules: { gen: 9, mod: undefined }, snapshot: { p1: { pokemon: [{ name: 'Tentacruel', speciesForme: 'Tentacruel', isActive: true }] }, p2: { pokemon: [{ name: 'Rotom-Wash', speciesForme: 'Rotom-Wash', isActive: true }] } } } as unknown as WinPathsViewContext['host'];
    const [view] = winStepViews([step('stronger', 'found', { chance: 0.106, played: 0.04, line: line() })], ctx({ host, playedLabel: 'stayed in (KO’d before acting)', playedNeverActed: true }));
    expect(view.headline).toBe('Hydro Pump wins within 3 turns in 10.6 % of the dice whatever Tzon plays. It rests on Hydro Pump: hits (80%); Brave Bird: KO (10 of 16 rolls). Rotom-Wash was knocked out before it moved, so the log shows no choice; staying in wins in 4 % of the dice.');
    expect(view.headline).not.toContain('Played');
  });

  describe('the best chance and the stronger play', () => {
    const dice = (view: { block: { rows: { sides: { chips: string[] }[] }[] } | null }) => [...new Set(view.block!.rows.flatMap(row => row.sides.flatMap(side => side.chips)))];
    const shown = (played: number | undefined, extra: Partial<WinPathsViewContext> = {}, doubles = false) =>
      winStepViews([step('stronger', 'found', { chance: 0.5, ...(played === undefined ? {} : { played }), line: doubles ? { ...doublesLine, for: [] } : line() })], ctx({ ...(doubles ? { playerNames: DOUBLES_NAMES, doubles: true, side: 'p1' as const } : {}), playedLabel: 'Protect', ...extra }))[0];

    test.each([
      ['singles', false],
      ['doubles and VGC', true],
    ])('%s: a side with no choice in the log reads "The best chance" and names the dice the chance rests on', (_game, doubles) => {
      const view = shown(0.2, { playedNeverActed: true, playedLabel: 'stayed in (KO’d before acting)' }, doubles);
      expect(view.title).toBe('1 · The best chance');
      expect(dice(view).length).toBeGreaterThan(0);
      expect(view.headline).toContain(`It rests on ${dice(view).join('; ')}.`);
    });

    test('a side whose every slot fell reads "The best chance" as well', () => {
      const view = shown(0.2, { playedLabel: 'Protect + Protect', playedNoChoice: [{ slot: 0, reason: 'fell' }, { slot: 1, reason: 'fell' }] }, true);
      expect(view.title).toBe('1 · The best chance');
    });

    test.each([
      ['singles', false],
      ['doubles and VGC', true],
    ])('%s: "A stronger play" stays only where the played choice wins at least 5 points less often', (_game, doubles) => {
      expect(shown(0.45, {}, doubles).title).toBe('1 · A stronger play');
      expect(shown(0.2, {}, doubles).title).toBe('1 · A stronger play');
      expect(shown(0.46, {}, doubles).title).toBe('1 · The best chance');
      expect(shown(0.5, {}, doubles).title).toBe('1 · The best chance');
      expect(shown(0, {}, doubles).title).toBe('1 · A stronger play');
      expect(shown(0.2, {}, doubles).headline).not.toContain('It rests on');
    });

    test('a played choice that is not known keeps the old title, and a proof keeps its own', () => {
      expect(shown(undefined).title).toBe('1 · A stronger play');
      expect(shown(0.2, { question: 'proof', turns: 2, playedNeverActed: true }).title).toBe('The proof\'s line');
      expect(shown(0.2, { question: 'proof', turns: 2, playedNeverActed: true }).headline).not.toContain('It rests on');
    });
  });

  describe('a doubles side with a slot that fell before it moved', () => {
    const snapshot = { p1: { pokemon: [{ name: 'Rillaboom', speciesForme: 'Rillaboom', isActive: true, slot: 0 }, { name: 'Zamazenta', speciesForme: 'Zamazenta', isActive: true, slot: 1 }] }, p2: { pokemon: [] } };
    const host = { rules: { gen: 9, mod: undefined }, snapshot } as unknown as WinPathsViewContext['host'];
    const doubles = (extra: Partial<WinPathsViewContext>) => ctx({ host, playerNames: DOUBLES_NAMES, doubles: true, side: 'p1', ...extra });
    const found = (played: number) => step('stronger', 'found', { chance: 0.25, played, line: { ...doublesLine, for: [] } });
    const fell = (slot: number) => ({ slot, reason: 'fell' as const });

    test.each([
      ['wins', 0.38, 'What pixelfrost played, Fake Out on Rillaboom, wins in 38 % of the dice.'],
      ['proves none', 0, 'The engine proves no win within 3 turns for what pixelfrost played, Fake Out on Rillaboom.'],
    ])('the sentence prints the slot that moved and leaves the stand-in out: %s', (_name, played, sentence) => {
      const [view] = winStepViews([found(played)], doubles({ playedLabel: 'Fake Out→Rillaboom + Protect', playedNoChoice: [fell(1)] }));
      expect(view.headline).toContain(sentence);
      expect(view.headline).not.toContain('Protect');
    });

    test('a held slot leaves the sentence and gets its words; singles keeps the clicked move with the named stop', () => {
      const [view] = winStepViews([found(0.38)], doubles({ playedLabel: 'Fake Out→Rillaboom + Protect', playedHeld: [{ slot: 1, reason: 'flinch' }] }));
      expect(view.headline).toContain('What pixelfrost played, Fake Out on Rillaboom (Zamazenta flinched), wins in 38 % of the dice.');
      expect(view.headline).not.toContain('Protect');
      const [singles] = winStepViews([step('stronger', 'found', { chance: 0.5, played: 0.2, line: { ...singlesLine, for: [] } })], ctx({ side: 'p1', playedLabel: 'Thunder Wave', playedHeld: [{ slot: 0, reason: 'move: Taunt', named: 'Thunder Wave' }] }));
      expect(singles.headline).toContain('What Tzon played, Thunder Wave (Taunt stopped Thunder Wave), wins in 20 % of the dice.');
    });

    test('a caught slot beside a held one reads that the move caught it', () => {
      const caught = { slot: 0, reason: 'caught' as const, move: 'Pursuit' };
      const [view] = winStepViews([found(0.04)], doubles({ playedLabel: 'Protect + Protect', playedNoChoice: [caught], playedHeld: [{ slot: 1, reason: 'flinch' }] }));
      expect(view.headline).toContain('Pursuit caught Rillaboom on its way out and Zamazenta flinched');
    });

    test.each([
      ['a fallen slot and a held one', [fell(0)], [{ slot: 1, reason: 'recharge' }], 'Rillaboom was knocked out before it moved and Zamazenta had to recharge, so the log shows no choices; staying in wins in 4 % of the dice.'],
      ['both slots held', [], [{ slot: 0, reason: 'flinch' }, { slot: 1, reason: 'flinch' }], 'Rillaboom flinched and Zamazenta flinched, so the log shows no choices; staying in wins in 4 % of the dice.'],
    ])('%s: step 1 reads "The best chance" and the sentence names no stand-in', (_name, noChoice, held, sentence) => {
      const [view] = winStepViews([found(0.04)], doubles({ playedLabel: 'Protect + Protect', playedNoChoice: noChoice, playedHeld: held }));
      expect(view.title).toBe('1 · The best chance');
      expect(view.headline).toContain(sentence);
      expect(view.headline).not.toContain('Protect');
    });

    test('the played-this-choice sentence still compares the raw label', () => {
      const [view] = winStepViews([found(1)], doubles({ question: 'proof', turns: 2, playedLabel: doublesLine.label, playedNoChoice: [fell(1)] }));
      expect(view.headline).toContain('pixelfrost played this choice.');
    });

    test('both slots fell: the sentence names both Pokémon instead of a choice', () => {
      const [view] = winStepViews([found(0.04)], doubles({ playedLabel: 'Protect + Protect', playedNoChoice: [fell(0), fell(1)] }));
      expect(view.headline).toContain('Rillaboom and Zamazenta were knocked out before they moved, so the log shows no choices; staying in wins in 4 % of the dice.');
      expect(view.headline).not.toContain('Protect');
      const [none] = winStepViews([found(0)], doubles({ playedLabel: 'Protect + Protect', playedNoChoice: [fell(0), fell(1)] }));
      expect(none.headline).toContain('Rillaboom and Zamazenta were knocked out before they moved, so the log shows no choices; the engine proves no win within 3 turns for staying in.');
    });

    test('singles keeps its own sentence when the side has no slots without a choice', () => {
      const single = { rules: { gen: 9, mod: undefined }, snapshot: { p1: { pokemon: [{ name: 'Tentacruel', speciesForme: 'Tentacruel', isActive: true }] }, p2: { pokemon: [{ name: 'Rotom-Wash', speciesForme: 'Rotom-Wash', isActive: true }] } } } as unknown as WinPathsViewContext['host'];
      const [view] = winStepViews([step('stronger', 'found', { chance: 0.106, played: 0.04, line: line() })], ctx({ host: single, playedLabel: 'stayed in (KO’d before acting)', playedNeverActed: true, playedNoChoice: [] }));
      expect(view.headline).toContain('Rotom-Wash was knocked out before it moved, so the log shows no choice; staying in wins in 4 % of the dice.');
      const [played] = winStepViews([step('stronger', 'found', { chance: 0.5, played: 0.25, line: line() })], ctx({ playedLabel: 'Hydro Pump', playedNoChoice: [] }));
      expect(played.headline).toContain('What Pepitopalotin played, Hydro Pump, wins in 25 % of the dice.');
    });
  });

  test.each([
    ['a switch', '→ Corviknight', 'a switch to Corviknight'],
    ['a move with a target', 'Heat Wave→Ursaluna', 'Heat Wave on Ursaluna'],
    ['a Tera move', 'Tera Hydro Pump', 'Tera Hydro Pump'],
    ['a Tera move whose own name starts with Tera', 'Tera Tera Blast→Ursaluna + Protect', 'Tera Tera Blast on Ursaluna + Protect'],
    ['a doubles pair', 'Fake Out→Rillaboom + Protect', 'Fake Out on Rillaboom + Protect'],
    ['a pivot', 'U-turn → Latias', 'U-turn, then Latias comes in'],
    ['a doubles pivot with a target', 'U-turn→Rillaboom → Latias + Protect', 'U-turn on Rillaboom, then Latias comes in + Protect'],
    ['a Mega move', 'Mega Flare Blitz', 'Mega Flare Blitz'],
  ])('the played choice is written in Showdown\'s words: %s', (_name, label, words) => {
    const [view] = winStepViews([step('stronger', 'found', { chance: 0.5, played: 0.25, line: line() })], ctx({ playedLabel: label }));
    expect(view.headline).toContain(`What Pepitopalotin played, ${words}, wins in 25 % of the dice.`);
  });

  test('step 2 names the chance of the dice, with its chips on the rows', () => {
    const [view] = winStepViews([step('luck', 'found', { chance: 0.108, line: line() })], ctx());
    expect(view.headline).toBe('This sequence: 10.8 %.');
    expect(view.block?.rows.flatMap(row => row.sides.flatMap(side => side.chips)).length).toBeGreaterThan(0);
  });

  test('step 3 names the slip by its rank and turn, then the chance of the dice', () => {
    const [view] = winStepViews([step('mistake', 'found', { chance: 0.84375, deviation: { turn: 24, label: 'Scald', rank: 2 }, line: line() })], ctx());
    expect(view.headline).toBe('If Tzon had played Scald (its second choice) on turn 24, Pepitopalotin wins: this sequence has 84 %.');
  });

  test('step 3 is one sentence in singles and in doubles, with or without a chance', () => {
    const deviation = { turn: 23, label: 'Icy Wind', rank: 3 };
    const [singles] = winStepViews([step('mistake', 'found', { chance: 0.86, deviation, line: line() })], ctx());
    expect(singles.headline).toBe('If Tzon had played Icy Wind (its third choice) on turn 23, Pepitopalotin wins: this sequence has 86 %.');
    const [doubles] = winStepViews([step('mistake', 'found', { chance: 0.25, deviation, line: { ...doublesLine, for: [] } })], ctx({ playerNames: DOUBLES_NAMES, doubles: true, side: 'p1' }));
    expect(doubles.headline).toBe('If Mstr_Hawk had played Icy Wind (its third choice) on turn 23, pixelfrost wins: this sequence has 25 %.');
    const [bare] = winStepViews([step('mistake', 'found', { deviation, line: line() })], ctx());
    expect(bare.headline).toBe('If Tzon had played Icy Wind (its third choice) on turn 23, Pepitopalotin wins.');
    const [noSlip] = winStepViews([step('mistake', 'found', { chance: 0.5, line: line() })], ctx());
    expect(noSlip.headline).toBe('This sequence: 50 %.');
  });

  // A sequence's number multiplies the dice whose other result would change who faints; the stronger play's share
  // adds every winning sequence.
  test('a luck or mistake step that found a path carries the note on what its number counts; the other steps do not', () => {
    const found = (kind: WinStep['kind']) => winStepViews([step(kind, 'found', { chance: 0.5, line: line() })], ctx());
    expect(sequenceNote(found('luck'))).toBe('A sequence\'s chance multiplies the dice whose other result would change who faints; a die that changes nothing counts as certain, and other sequences that also win are not added.');
    expect(sequenceNote(found('mistake'))).not.toBeNull();
    expect(sequenceNote(found('stronger'))).toBeNull();
    expect(sequenceNote(winStepViews([step('luck', 'none'), step('mistake', 'stopped')], ctx()))).toBeNull();
    expect(sequenceNote(winStepViews([step('luck', 'found', { chance: 0.25, line: { ...doublesLine, for: [] } })], ctx({ playerNames: DOUBLES_NAMES, doubles: true, side: 'p1' })))).not.toBeNull();
  });

  test('chances and ordinals', () => {
    expect([0.0005, 0.004, 0.108, 0.19, 0.2, 0.5175, 1].map(chanceText)).toEqual(['0.1 %', '0.4 %', '10.8 %', '19 %', '20 %', '52 %', '100 %']);
    expect([2, 3, 4, 5, 10, 11, 12, 21, 22, 23].map(rankWords)).toEqual(['second choice', 'third choice', 'fourth choice', 'fifth choice', 'tenth choice', '11th choice', '12th choice', '21st choice', '22nd choice', '23rd choice']);
  });

  test('a found step with no line (the witness search found none) keeps its sentence and shows no play button data', () => {
    const [view] = winStepViews([step('stronger', 'found', { chance: 0.6 })], ctx());
    expect(view.block).toBeNull();
    expect(view.headline).toContain('60 %');
  });
});

describe('the words of the winner\'s line', () => {
  const proof = (extra: Partial<WinPathsViewContext> = {}): WinPathsViewContext => ctx({ question: 'proof', turns: 2, ...extra });

  describe('the sentence names the die the shown line rests on', () => {
    const crit: ForcedDie = { name: { slot: 'p2a', moveId: 'bloodmoon', kind: 'crit', targetSlot: 'p1a' }, result: { happens: true } };
    const onlyDie = (base: EvalLine, dice: boolean): EvalLine => ({
      ...base, for: [],
      steps: base.steps.map((entry, at) => {
        const own = base.side === 'p1' ? 'p1' : 'p2';
        const choice = entry[own];
        const slots = choice.slots.map(slot => (slot?.kind === 'move' ? { ...slot, dice: at === 0 && dice ? [crit] : undefined } : slot));
        return { ...entry, [own]: { ...choice, slots }, dice: at === 0 && dice ? [{ die: crit, chance: 0.04, shown: true }] : [] };
      }),
    });
    const games = [
      { game: 'singles', extra: {}, base: singlesLine, rival: 'Tzon' },
      { game: 'doubles and VGC', extra: { playerNames: DOUBLES_NAMES, doubles: true, side: 'p1' as const }, base: doublesLine, rival: 'Mstr_Hawk' },
    ];

    test.each(games)('$game: a line that wins on a critical hit says so', ({ extra, base, rival }) => {
      const [view] = winStepViews([step('stronger', 'found', { chance: 0.59, turns: 1, line: onlyDie(base, true) })], proof({ ...extra, turns: 1, mass: 0.59 }));
      expect(view.headline).toContain(`The engine proved the win in 59 % of the dice whatever ${rival} plays`);
      expect(view.headline).toContain('the line below wins within 1 turn on a 4 % critical hit.');
    });

    test('a line that rests on two critical hits names both, and a line with other shown dice names only the crit', () => {
      const second: ForcedDie = { ...crit, name: { ...crit.name, slot: 'p2b', moveId: 'hydropump' } };
      const base = onlyDie(singlesLine, true);
      const steps = base.steps.map((entry, at) => (at === 0 ? { ...entry, dice: [...entry.dice, { die: second, chance: 0.1, shown: true }], p2: { ...entry.p2, slots: entry.p2.slots.map(slot => (slot?.kind === 'move' ? { ...slot, dice: [crit, second] } : slot)) } } : entry));
      const [view] = winStepViews([step('stronger', 'found', { chance: 0.59, turns: 1, line: { ...base, steps } })], proof({ turns: 1, mass: 0.59 }));
      expect(view.headline).toContain('wins within 1 turn on a 4 % critical hit and a 10 % critical hit.');
      const [plain] = winStepViews([step('stronger', 'found', { chance: 0.59, turns: 1, line: { ...singlesLine, for: [] } })], proof({ turns: 1, mass: 0.59 }));
      expect(plain.headline).not.toContain('critical');
    });

    test.each([
      { game: 'singles', extra: {}, base: singlesLine, turns: 3, clause: 'wins within 3 turns if Brave Bird knocks out (10 of 16 rolls).' },
      { game: 'doubles and VGC', extra: { playerNames: DOUBLES_NAMES, doubles: true, side: 'p1' as const }, base: doublesLine, turns: 2, clause: 'wins within 2 turns if Behemoth Bash knocks out (12 of 16 rolls).' },
    ])('$game: a line that rests on a KO roll names it like the critical hit', ({ extra, base, turns, clause }) => {
      const [view] = winStepViews([step('stronger', 'found', { chance: 0.59, turns, line: base })], proof({ ...extra, turns, mass: 0.59 }));
      expect(view.headline).toContain(clause);
    });

    test('a KO roll that misses reads "does not KO", and a critical hit joins it with and', () => {
      const missed = { ...singlesLine, steps: singlesLine.steps.map(entry => ({ ...entry, dice: entry.dice.map(die => ('ko' in die && die.ko ? { ...die, die: { ...die.die, result: { step: 3 } } } : die)) })) };
      const [view] = winStepViews([step('stronger', 'found', { chance: 0.59, turns: 3, line: missed })], proof({ turns: 3, mass: 0.59 }));
      expect(view.headline).toContain('wins within 3 turns if Brave Bird does not KO (6 of 16 rolls).');
    });

    test.each(games)('$game: a line without a shown die keeps the sentence', ({ extra, base }) => {
      const [view] = winStepViews([step('stronger', 'found', { chance: 0.59, turns: 1, line: onlyDie(base, false) })], proof({ ...extra, turns: 1, mass: 0.59 }));
      expect(view.headline).toContain('is one way to reach it; the line below wins within 1 turn.');
    });
  });

  test('the step is the proof\'s line, and the sentence counts the proof\'s turns: one, then four', () => {
    const [one] = winStepViews([step('stronger', 'found', { chance: 1, line: line() })], proof({ turns: 1 }));
    expect(one.title).toBe('The proof\'s line');
    expect(one.headline).toBe('Hydro Pump wins within 1 turn in 100 % of the dice whatever Tzon plays.');
    const [four] = winStepViews([step('stronger', 'found', { chance: 0.667, line: line() })], proof({ turns: 4 }));
    expect(four.headline).toBe('Hydro Pump wins within 4 turns in 67 % of the dice whatever Tzon plays.');
  });

  test('in doubles the sentence says the rolls were sampled', () => {
    const [view] = winStepViews([step('stronger', 'found', { chance: 0.667, line: { ...doublesLine, for: [] } })], proof({ playerNames: DOUBLES_NAMES, doubles: true, side: 'p1', turns: 4 }));
    expect(view.headline).toBe('Fake Out → Rillaboom + Spore → Zamazenta wins within 4 turns in 67 % of the dice whatever Mstr_Hawk plays (over sampled rolls).');
  });

  test.each([
    { game: 'singles', extra: {}, own: 'Hydro Pump', rival: 'Tzon', turns: 3 },
    { game: 'doubles', extra: { playerNames: DOUBLES_NAMES, doubles: true, side: 'p1' as const }, own: 'Fake Out → Rillaboom + Spore → Zamazenta', rival: 'Mstr_Hawk', turns: 2 },
  ])('$game: a played choice with no proven win says the engine proves none, with the proof\'s turns, not 0 %', ({ extra, own, rival, turns }) => {
    const base = { chance: 0.5, played: 0, caveat: 'none' as const, turns, line: own === 'Hydro Pump' ? line() : { ...doublesLine, for: [] } };
    const [lost] = winStepViews([step('stronger', 'found', base)], ctx({ ...extra, playedLabel: 'Protect' }));
    expect(lost.headline).toContain(`The engine proves no win within 3 turns for what ${extra.playerNames ? 'pixelfrost' : 'Pepitopalotin'} played, Protect.`);
    const [won] = winStepViews([step('stronger', 'found', base)], ctx({ ...extra, question: 'proof', turns: 4, playedLabel: 'Protect' }));
    expect(won.headline).toBe(`${own} wins within ${turns} turns in 50 % of the dice whatever ${rival} plays. The engine proves no win within ${turns} turns for what ${extra.playerNames ? 'pixelfrost' : 'Pepitopalotin'} played, Protect.`);
    expect(`${lost.headline}${won.headline}`).not.toMatch(/\b0 % of the dice/);
  });

  test('a body knocked out before it moved, with no proven win for staying in, says the engine proves none', () => {
    const host = { rules: { gen: 9, mod: undefined }, snapshot: { p1: { pokemon: [{ name: 'Tentacruel', speciesForme: 'Tentacruel', isActive: true }] }, p2: { pokemon: [{ name: 'Rotom-Wash', speciesForme: 'Rotom-Wash', isActive: true }] } } } as unknown as WinPathsViewContext['host'];
    const [view] = winStepViews([step('stronger', 'found', { chance: 0.106, played: 0, line: line() })], ctx({ host, playedLabel: 'stayed in (KO’d before acting)', playedNeverActed: true }));
    expect(view.headline).toBe('Hydro Pump wins within 3 turns in 10.6 % of the dice whatever Tzon plays. It rests on Hydro Pump: hits (80%); Brave Bird: KO (10 of 16 rolls). Rotom-Wash was knocked out before it moved, so the log shows no choice; the engine proves no win within 3 turns for staying in.');
  });

  test.each([
    { game: 'singles', extra: {}, own: 'Hydro Pump' },
    { game: 'doubles', extra: { playerNames: DOUBLES_NAMES, doubles: true, side: 'p1' as const }, own: 'Fake Out → Rillaboom + Spore → Zamazenta' },
  ])('$game: a proof over sampled rolls says so, in singles as in doubles', ({ extra, own }) => {
    const [view] = winStepViews([step('stronger', 'found', { chance: 0.85, caveat: 'sampled-rolls', line: own === 'Hydro Pump' ? line() : { ...doublesLine, for: [] } })], ctx({ ...extra, question: 'proof', turns: 2 }));
    expect(view.headline).toMatch(/ of the dice whatever \w+ plays \(over sampled rolls\)\.$/);
  });

  test.each([
    { game: 'singles', extra: {}, own: 'Hydro Pump' },
    { game: 'doubles', extra: { playerNames: DOUBLES_NAMES, doubles: true, side: 'p1' as const }, own: 'Fake Out → Rillaboom + Spore → Zamazenta' },
  ])('$game: a proof that plays on after a hit says it used the middle damage roll; a proof without that caveat says nothing', ({ extra, own }) => {
    const found = (caveat: WinStep['caveat']) => winStepViews([step('stronger', 'found', { chance: 0.85, caveat, line: { ...(own === 'Hydro Pump' ? line() : { ...doublesLine, for: [] }) } })], proof({ ...extra, turns: 2 }))[0].headline;
    expect(found('middle-roll')).toMatch(/ of the dice whatever \w+ plays \(with the middle damage roll after a hit\)\.$/);
    expect(found('none')).toMatch(/ of the dice whatever \w+ plays\.$/);
  });

  test('a line that opens with a faster win counts its own turns, in singles and doubles; the loser\'s step keeps its three', () => {
    const [single] = winStepViews([step('stronger', 'found', { chance: 1, played: 1, turns: 1, line: line() })], proof({ turns: 4, playedLabel: 'Hydro Pump' }));
    expect(single.headline).toBe('Hydro Pump wins within 1 turn in 100 % of the dice whatever Tzon plays. Pepitopalotin played this choice.');
    const [pair] = winStepViews([step('stronger', 'found', { chance: 1, played: 1, turns: 2, line: { ...doublesLine, for: [] } })], proof({ playerNames: DOUBLES_NAMES, doubles: true, side: 'p1', turns: 4, playedLabel: 'Fake Out → Rillaboom + Spore → Zamazenta' }));
    expect(pair.headline).toBe('Fake Out → Rillaboom + Spore → Zamazenta wins within 2 turns in 100 % of the dice whatever Mstr_Hawk plays (over sampled rolls). pixelfrost played this choice.');
    const [lost] = winStepViews([step('stronger', 'found', { chance: 0.6, turns: 1, line: line() })], ctx());
    expect(lost.headline).toContain('wins within 3 turns in 60 %');
  });

  test.each([
    { game: 'singles', extra: {}, base: singlesLine, steps: 1, turns: 2, note: 'This line is the likeliest way to win and takes 1 turn; other winning dice take up to 2.' },
    { game: 'singles', extra: {}, base: singlesLine, steps: 2, turns: 2, note: null },
    { game: 'doubles', extra: { playerNames: DOUBLES_NAMES, doubles: true, side: 'p1' as const }, base: doublesLine, steps: 1, turns: 3, note: 'This line is the likeliest way to win and takes 1 turn; other winning dice take up to 3.' },
    { game: 'doubles', extra: { playerNames: DOUBLES_NAMES, doubles: true, side: 'p1' as const }, base: doublesLine, steps: 3, turns: 2, note: null },
  ])('$game: a line of $steps step(s) under a proof of $turns turns: the likeliest way is told apart from the proof\'s span (a replacement is no turn)', ({ extra, base, steps, turns, note }) => {
    const [view] = winStepViews([step('stronger', 'found', { chance: 0.8185, turns, line: { ...base, for: [], steps: base.steps.slice(0, steps) } })], proof({ ...extra, turns }));
    expect(view.lineNote).toBe(note);
  });

  test('only a stronger step carries the note, and a step without a line has none', () => {
    const [none] = winStepViews([step('stronger', 'found', { chance: 0.5 })], proof({ turns: 3 }));
    expect(none.lineNote).toBeNull();
    const [luck] = winStepViews([step('luck', 'found', { chance: 0.5, line: line({ steps: singlesLine.steps.slice(0, 1) }) })], proof({ turns: 3 }));
    expect(luck.lineNote).toBeNull();
  });

  test('a player who chose the line\'s first choice is told so; another choice keeps the sentence of the stronger play', () => {
    const found = step('stronger', 'found', { chance: 1, played: 1, line: line() });
    expect(winStepViews([found], proof({ playedLabel: 'Hydro Pump' }))[0].headline).toBe('Hydro Pump wins within 2 turns in 100 % of the dice whatever Tzon plays. Pepitopalotin played this choice.');
    expect(winStepViews([found], proof({ playedLabel: 'Scald' }))[0].headline).toBe('Hydro Pump wins within 2 turns in 100 % of the dice whatever Tzon plays. What Pepitopalotin played, Scald, wins in 100 % of the dice.');
    const never = winStepViews([found], proof({ playedLabel: 'stayed in (KO’d before acting)', playedNeverActed: true }))[0].headline;
    expect(never).toContain('was knocked out before it moved');
  });

  test('a proof that did not replay, one that hit the limit and one that failed each have one sentence', () => {
    const views = winStepViews([step('stronger', 'none'), step('stronger', 'stopped'), step('stronger', 'failed')], proof({ turns: 1 }));
    expect(views.map(view => view.empty)).toEqual(['The proof did not replay within 1 turn.', 'Stopped at the search limit; nothing found so far.', 'This step could not run.']);
    expect(winStepViews([step('stronger', 'none')], proof({ turns: 3 }))[0].empty).toBe('The proof did not replay within 3 turns.');
  });
});

