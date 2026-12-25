import { test, expect, describe } from 'vitest';
import type { TurnSnapshot } from '@fulllifegames/replay-core';
import { logRules } from '@fulllifegames/replay-core';
import { detectSacks } from '../src/played';
import { phantomStayIn } from '../src/analysis';
import { sackClause, inaccuracyClause, readCreditClause, sideClause, forcedClause, heldRiskNote } from '../src/prose/clauses';
import { heldWords } from '../src/prose/held-words';
import type { SideAnalysis } from '../src/analysis';
import type { EvalResult, PlayedTurn, RankedChoice } from '../src/types';
import { phrase } from '../src/prose/phrases';
import { seedPhrase } from '../src/win-reason';

const mon = (name: string, speciesForme: string, hpPercent: number, isActive: boolean) => ({
  name, speciesForme, hp: hpPercent, maxhp: 100, hpPercent,
  status: '', fainted: false, isActive, boosts: {}, moves: [],
  ability: '', item: '', terastallized: '', level: 100, gender: '',
});

const snapshot = (p1: ReturnType<typeof mon>[], p2: ReturnType<typeof mon>[]): TurnSnapshot => ({
  turn: 1,
  p1: { name: 'P1', id: 'p1', sideConditions: {}, pokemon: p1 },
  p2: { name: 'P2', id: 'p2', sideConditions: {}, pokemon: p2 },
  field: { weather: '', terrain: '', pseudoWeather: {} },
  log: [],
});

const side = (fields: Partial<SideAnalysis>): SideAnalysis =>
  ({ playedRaw: null, played: null, best: null, safe: null, regret: null, ...fields });

describe('a sack names the other bodies the side lost on the turn', () => {
  test('doubles (912045 t1 shape): Ogerpon fed at 9%, Rillaboom fell to the same spread move', () => {
    const events = [
      '|move|p1b: Gholdengo|Make It Rain|p2a: Ogerpon|[spread] p2a,p2b',
      '|-damage|p2a: Ogerpon|0 fnt',
      '|-damage|p2b: Rillaboom|0 fnt',
      '|faint|p2a: Ogerpon',
      '|faint|p2b: Rillaboom',
    ];
    const before = snapshot(
      [mon('Gholdengo', 'Gholdengo', 100, true)],
      [mon('Ogerpon', 'Ogerpon-Cornerstone', 9, true), mon('Rillaboom', 'Rillaboom', 78, true)],
    );
    expect(detectSacks(events, before, logRules('')).p2).toEqual({
      name: 'Ogerpon', species: 'Ogerpon-Cornerstone', hpFraction: 0.09, alsoFell: ['Rillaboom'],
      others: [{ name: 'Rillaboom', species: 'Rillaboom', hpFraction: 0.78, stayed: true }],
    });
  });

  test('singles (653785 t26 shape): the replacement the hazards took after the fed body is named', () => {
    const events = [
      '|move|p2a: Dragonite|Dragon Claw|p1a: Tornadus',
      '|-damage|p1a: Tornadus|0 fnt',
      '|faint|p1a: Tornadus',
      '|switch|p1a: Volcanion|Volcanion|109/363',
      '|-damage|p1a: Volcanion|0 fnt|[from] Spikes',
      '|faint|p1a: Volcanion',
    ];
    const before = snapshot(
      [mon('Tornadus', 'Tornadus-Therian', 10, true), mon('Volcanion', 'Volcanion', 30, false)],
      [mon('Dragonite', 'Dragonite', 100, true)],
    );
    expect(detectSacks(events, before, logRules('')).p1).toEqual({
      name: 'Tornadus', species: 'Tornadus-Therian', hpFraction: 0.1, alsoFell: ['Volcanion'],
      others: [{ name: 'Volcanion', species: 'Volcanion', hpFraction: 109 / 363, healthy: true }],
    });
  });

  test('the sack sentence names them; a one-body sack (573756 t68) says nothing more', () => {
    expect(sackClause('Alpha', side({ sacrifice: { name: 'Ogerpon', hpFraction: 0.09, alsoFell: ['Rillaboom'] } })))
      .toContain('a low-cost trade, not graded as a misplay. Alpha also lost Rillaboom on this turn.');
    const single = sackClause('Alpha', side({ sacrifice: { name: 'T-34-85', hpFraction: 0.77, stayed: true, verified: true } }));
    expect(single).not.toContain('also lost');
    expect(single).toContain('verified as a win-condition sacrifice');
  });
});

const choice = (choiceStr: string, label: string, ev: number, worstCase = ev): RankedChoice =>
  ({ choice: choiceStr, label, worstCase, expected: ev, ev, punishedBy: 'Reply' });

const quiet = side({});

describe('every clause on a partial side names the hidden slot', () => {
  test('the read credit (2629703929 t1 shape) says it credits the visible slot', () => {
    const played = choice('move tailwind, move solarbeam 1', 'Tailwind + Solar Beam→Groudon', 0.4, -0.2);
    const safe = choice('move tailwind terastallize, move solarbeam 1', 'Tera Tailwind + Solar Beam→Groudon', 0.3, -0.1);
    const credit = { played, best: safe, safe, regret: 0.05, readCredit: { payoff: 0.6 } };
    expect(readCreditClause('Alpha', side({ ...credit, playedPartial: true }), null))
      .toMatch(/\(Partner's action hidden; credited on the visible slot\.\)$/);
    expect(readCreditClause('Alpha', side(credit), null)).not.toContain('hidden');
  });

  test('the inaccuracy (2630685175 t5 shape) and the verdict clause say they grade the visible slot, without a dash', () => {
    const played = choice('move protect, move bodypress 1', 'Protect + Body Press→Calyrex-Ice', 0.1);
    const best = choice('move astralbarrage, move bodypress 1', 'Astral Barrage + Body Press→Calyrex-Ice', 0.25);
    expect(inaccuracyClause('Alpha', side({ played, best, safe: best, regret: 0.15, tier: 'inaccuracy', playedPartial: true })))
      .toMatch(/\(Partner's action hidden; graded on the visible slot\.\)$/);
    expect(sideClause('Alpha', side({ played, best, safe: best, regret: 0.25, tier: 'mistake', playedPartial: true }), quiet))
      .toMatch(/\(Partner's action hidden; graded on the visible slot\.\)$/);
  });

  test.each([
    ['fell', 'Its partner was knocked out before it moved, so the log shows no choice'],
    ['ended', 'Its partner was cut off by the end of the game, so the log shows no choice'],
  ] as const)('a partner with no logged action because it %s says why, never "hidden" (2663093831 t7 and 2682637901 t6 shapes)', (reason, words) => {
    const played = choice('move protect, move bodypress 1', 'Protect + Body Press→Calyrex-Ice', 0.1);
    const best = choice('move astralbarrage, move bodypress 1', 'Astral Barrage + Body Press→Calyrex-Ice', 0.25);
    const named = side({
      played, best, safe: best, regret: 0.25, tier: 'mistake', playedPartial: true,
      playedSlots: [null, { kind: 'move', name: 'Body Press' }], noChoiceSlots: [{ slot: 0, reason }],
    });
    const note = new RegExp(`\\(${words}; graded on the visible slot\\.\\)$`);
    expect(sideClause('Alpha', named, quiet)).toMatch(note);
    expect(sideClause('Alpha', named, quiet)).not.toContain('hidden');
    expect(sideClause('Alpha', { ...named, noChoiceSlots: undefined }, quiet)).toContain("Partner's action hidden");
  });

  test('a held slot leaves the played label like a fallen slot: the verdict names the slot that moved', () => {
    const played = choice('move protect, move bodypress 1', 'Protect + Body Press→Calyrex-Ice', 0.1);
    const best = choice('move astralbarrage, move bodypress 1', 'Astral Barrage + Body Press→Calyrex-Ice', 0.25);
    const held = side({
      played, best, safe: best, regret: 0.25, tier: 'mistake', playedPartial: true,
      playedSlots: [null, { kind: 'move', name: 'Body Press' }], heldSlots: [{ slot: 0, reason: 'flinch' }],
    });
    const text = sideClause('Alpha', held, quiet)!;
    expect(text).toContain('Alpha played Body Press→Calyrex-Ice (');
    expect(text).not.toMatch(/played Protect|Protect and/);
    expect(text).toContain('(Its partner flinched; graded on the visible slot.)');
    expect(text).not.toContain('hidden');
    const named = sideClause('Alpha', { ...held, heldSlots: [{ slot: 0, reason: 'flinch', name: 'Orthworm' }] }, quiet)!;
    expect(named).toContain('(Orthworm flinched; graded on the visible slot.)');
  });

  test('a held slot is cut from the played side only: the engine side keeps its switch, and no sentence names the fill', () => {
    const played = choice('move protect, move bodypress 1', 'Protect + Body Press→Calyrex-Ice', 0.1);
    const best = choice('switch 3, move bodypress 1', '→ Chien-Pao + Body Press→Calyrex-Ice', 0.3);
    const held = side({
      played, best, safe: best, regret: 0.2, tier: 'mistake', playedPartial: true,
      playedSlots: [null, { kind: 'move', name: 'Body Press' }], heldSlots: [{ slot: 0, reason: 'flinch', name: 'Orthworm' }],
    });
    const text = sideClause('Alpha', held, quiet)!;
    expect(text).toContain('safer was switching to Chien-Pao and playing Body Press→Calyrex-Ice');
    expect(text).toContain('The difference: switching to Chien-Pao.');
    expect(text).not.toContain('Protect');
    const read = side({ ...held, riskUnpunished: true, safe: best, played: { ...played, punishedBy: 'Reply' } });
    const came = sideClause('Alpha', read, side({ played: choice('move protect, move bodypress 1', 'Protect + Body Press→Calyrex-Ice', 0), heldSlots: [{ slot: 0, reason: 'flinch', name: 'Orthworm' }] }))!;
    expect(came).toContain('Body Press→Calyrex-Ice came instead (Orthworm flinched)');
    expect(came).not.toContain('Protect +');
  });

  test('the true odds of a held slot\'s stand-in move are dropped', () => {
    const played = { ...choice('move protect, move bodypress 1', 'Protect + Body Press→Calyrex-Ice', 0.1), koOdds: { accuracy: 1, killFraction: 0.04, label: 'Protect→Rillaboom', attacker: { slot: 0, species: 'X' } } };
    const best = choice('move astralbarrage, move bodypress 1', 'Astral Barrage + Body Press→Calyrex-Ice', 0.3);
    const held = side({
      played, best, safe: best, regret: 0.2, tier: 'mistake', playedPartial: true,
      playedSlots: [null, { kind: 'move', name: 'Body Press' }], heldSlots: [{ slot: 0, reason: 'flinch' }],
    });
    expect(sideClause('Alpha', held, quiet)!).not.toContain('True odds: Protect');
  });

  test.each([
    ['flinch', 'Orthworm flinched'], ['slp', 'Orthworm was asleep'], ['frz', 'Orthworm was frozen'], ['par', 'Orthworm was fully paralyzed'],
    ['recharge', 'Orthworm had to recharge'], ['forced', 'Orthworm was forced out'], ['drag', 'Orthworm was dragged out'], ['Truant', 'Orthworm could not move'],
  ])('the words of a held slot (%s)', (reason, words) => {
    expect(heldWords({ slot: 0, reason }, 'Orthworm')).toBe(words);
    expect(heldWords({ slot: 0, reason: 'move: Taunt', named: 'Spore' }, 'Orthworm')).toBe('Taunt stopped Spore');
  });

  describe.each([
    ['fell', 'knocked out before it moved, so the log shows no choice'],
    ['ended', 'cut off by the end of the game, so the log shows no choice'],
  ] as const)('a doubles slot with no logged action (%s): the sentences name the slot that moved, not the stand-in', (reason, words) => {
    const standIn = choice('move protect, move bodypress 1', 'Protect + Body Press→Calyrex-Ice', 0.1, -0.2);
    const better = choice('move protect, move astralbarrage', 'Protect + Astral Barrage', 0.3, 0.1);
    const named = (fields: Partial<SideAnalysis>) => side({
      played: standIn, best: better, safe: better, regret: 0.2, playedPartial: true,
      playedSlots: [null, { kind: 'move', name: 'Body Press' }], noChoiceSlots: [{ slot: 0, reason }], ...fields,
    });
    const note = `(Its partner was ${words}; graded on the visible slot.)`;

    test('the verdict, the inaccuracy and the credit read the moved slot and keep the reason', () => {
      const mistake = sideClause('Alpha', named({ tier: 'mistake' }), quiet)!;
      expect(mistake).toContain('Alpha played Body Press→Calyrex-Ice (');
      expect(mistake).toContain(note);
      expect(mistake).not.toMatch(/played Protect|Protect and/);
      const blunder = sideClause('Alpha', named({ tier: 'blunder' }), quiet)!;
      expect(blunder).toContain('Alpha played Body Press→Calyrex-Ice (');
      expect(blunder).toContain(note);
      const slight = inaccuracyClause('Alpha', named({ tier: 'inaccuracy' }))!;
      expect(slight).toContain("Alpha's Body Press→Calyrex-Ice was an inaccuracy;");
      expect(slight).not.toContain('Protect + Body Press');
      const credit = readCreditClause('Alpha', named({ readCredit: { payoff: 0.35 }, regret: 0.05 }), null)!;
      expect(credit).toContain('Alpha played Body Press→Calyrex-Ice, a read the engine gave no weight');
      expect(credit).toContain(note.replace('graded', 'credited'));
      expect(credit).not.toContain('played Protect');
    });

    test('the read and the held risk read the moved slot, and the foe that stands in names its slot too', () => {
      const read = sideClause('Alpha', named({ riskPaidOff: true, riskPayoff: 0.2, tier: 'mistake' }), quiet)!;
      expect(read).toContain('Alpha played Body Press→Calyrex-Ice: a read that paid off');
      expect(read).not.toContain('played Protect');
      const unpunished = sideClause('Alpha', named({ tier: 'mistake', riskUnpunished: true, safe: choice('move protect, move protect', 'Protect + Protect', 0.1, 0.1) }), quiet)!;
      expect(unpunished).toContain('Alpha played Body Press→Calyrex-Ice as a read');
      expect(unpunished).not.toContain('played Protect');
      const foe = named({});
      const priced = sideClause('Alpha', side({
        ...named({}), riskPaidOff: true, riskPayoff: 0.2, played: { ...standIn, punishedBy: 'Fake Out→Incineroar' },
      }), foe, true, 'Beta')!;
      expect(priced).toContain(`Fake Out→Incineroar; Body Press→Calyrex-Ice came instead (Beta's partner was ${words}).`);
      expect(priced).not.toMatch(/Protect \+ Body|Protect and Body/);
    });

    test('the better row, its odds, the conditional note and the loss seed name the slot that moved, not the stand-in', () => {
      const koOdds = { accuracy: 1, killFraction: 0.5 };
      const fields = { best: { ...better, koOdds }, conditional: { mixLabel: 'Tailwind + Protect', mixWeight: 0.5, bestWhen: null, mixWhen: null } };
      const blunder = sideClause('Alpha', named({ tier: 'blunder', ...fields }), quiet)!;
      expect(blunder).toContain('a blunder; clearly better was Astral Barrage (');
      expect(blunder).toContain('(True odds: Astral Barrage kills ~50% of the time.)');
      expect(blunder).not.toMatch(/better was Protect|Protect \+ Astral/);
      const mistake = sideClause('Alpha', named({ tier: 'mistake' }), quiet)!;
      expect(mistake).toContain('safer was Astral Barrage (');
      expect(inaccuracyClause('Alpha', named({ tier: 'inaccuracy' }))).toContain('Astral Barrage was slightly better (');
      const conditional = { mixLabel: 'Tailwind + Protect', mixWeight: 0.5, bestWhen: 'Fake Out→Incineroar', mixWhen: null };
      expect(sideClause('Alpha', named({ tier: 'mistake', conditional }), quiet)).toContain(
        "The engine's own equilibrium leans Tailwind + Protect (50%): Astral Barrage is the pick only if you expect Fake Out→Incineroar.");
      const seed = seedPhrase({
        turn: 7, scoreBefore: 0, scoreAfter: -0.3, swing: -0.3, playedOutcome: -0.2, decisionDelta: -0.2, chanceDelta: -0.1,
        attribution: 'p1-decision', p1: named({ tier: 'mistake' }), p2: side({}),
      }, 'p1');
      expect(seed).toContain('safer was Astral Barrage)');
    });

    test('a slot that carries its Pokémon names it in the equilibrium clause and in the graded note; without a name the partner stays', () => {
      const slots = [{ slot: 0, reason, name: 'Orthworm' }];
      const mixed = named({ forcedMix: { label: 'Tailwind + Protect', weight: 0.9 }, noChoiceSlots: slots });
      expect(forcedClause('Beta', mixed)).toBe(
        `The equilibrium all but commits Beta to Tailwind + Protect here (90%), but Body Press→Calyrex-Ice came instead (Orthworm was ${words}).`,
      );
      expect(sideClause('Alpha', named({ tier: 'mistake', noChoiceSlots: slots }), quiet)).toContain(`(Orthworm was ${words}; graded on the visible slot.)`);
      expect(forcedClause('Beta', named({ forcedMix: { label: 'Tailwind + Protect', weight: 0.9 } }))).toContain("(Beta's partner was");
    });

    test('the equilibrium clause and the report seed read the moved slot', () => {
      const mixed = named({ forcedMix: { label: 'Tailwind + Protect', weight: 0.9 } });
      expect(forcedClause('Beta', mixed)).toBe(
        `The equilibrium all but commits Beta to Tailwind + Protect here (90%), but Body Press→Calyrex-Ice came instead (Beta's partner was ${words}).`,
      );
      const seed = seedPhrase({
        turn: 7, scoreBefore: 0, scoreAfter: -0.3, swing: -0.3, playedOutcome: -0.2, decisionDelta: -0.2, chanceDelta: -0.1,
        attribution: 'p1-decision', p1: named({ tier: 'mistake' }), p2: side({}),
      }, 'p1');
      expect(seed).toContain(`turn 7 (Body Press→Calyrex-Ice; its partner was ${words}, `);
      expect(seed).not.toContain('Protect and');
    });
  });

  test('singles: a body that fell before it moved keeps its words, and a plain doubles pair keeps its label', () => {
    const idle = side({ played: choice('move toxic', 'stayed in (KO’d before acting)', -0.8), neverActed: true });
    const read = sideClause('Alpha', side({
      played: { ...choice('move surf', 'Surf', 0.2), punishedBy: 'Earthquake' }, best: choice('move surf', 'Surf', 0.2),
      safe: choice('move protect', 'Protect', 0.1), riskPaidOff: true, riskPayoff: 0.2,
    }), idle, true, 'Beta')!;
    expect(read).toContain('The floor priced in Earthquake; Beta was knocked out before it moved, so the log shows no choice');
    const pair = inaccuracyClause('Alpha', side({
      played: choice('move protect, move bodypress 1', 'Protect + Body Press→Calyrex-Ice', 0.1),
      best: choice('move astralbarrage, move bodypress 1', 'Astral Barrage + Body Press→Calyrex-Ice', 0.25), regret: 0.15, tier: 'inaccuracy',
    }))!;
    expect(pair).toContain("Alpha's Protect + Body Press→Calyrex-Ice was an inaccuracy;");
    expect(pair).toContain('Astral Barrage + Body Press→Calyrex-Ice was slightly better');
  });

  test('guard: the sack clause stays without the note (the hidden slot is the fed body itself)', () => {
    const sack = sackClause('Alpha', side({ playedPartial: true, sacrifice: { name: 'TeraTurtle', hpFraction: 0.5, stayed: true, verified: true } }));
    expect(sack).not.toContain('hidden');
  });
});

describe('the read template reads as English', () => {
  test('singles paid-off read (653785 t25 shape): "switched to", "the safe switch to"', () => {
    const played = choice('switch 4', '→ Cofagrigus', 0.3, -0.1);
    const safe = choice('switch 5', '→ Volcanion', 0.2, 0.0);
    const clause = sideClause('Alpha', side({ played, best: safe, safe, regret: 0.25, tier: 'mistake', riskPaidOff: true, riskPayoff: 0.3 }), quiet);
    expect(clause).toContain('Alpha switched to Cofagrigus: a read that paid off, +15% over the safe switch to Volcanion (50% guaranteed).');
    expect(clause).not.toContain('switching to');
  });

  test('singles read credit (649664 t2 shape): the switch is a verb, a move stays a noun', () => {
    const played = choice('switch 3', '→ Keldeo', 0.1, -0.3);
    const safe = choice('move hurricane', 'Hurricane', 0.05, -0.2);
    const clause = readCreditClause('Alpha', side({ played, best: safe, safe, regret: 0.05, readCredit: { payoff: 0.35, payoffTurn: 1 } }), null);
    expect(clause).toContain('Alpha switched to Keldeo, a read the engine gave no weight: one turn later, before the rolls, it stood +18% over the safe Hurricane');
  });

  test('singles punished misplay (655336 t22 shape) and unpunished read: "switched to", the gerund stays where English takes it', () => {
    const played = choice('switch 2', '→ Dragonite', 0.1);
    const best = choice('move uturn', 'U-turn', 0.4);
    expect(sideClause('Alpha', side({ played, best, safe: best, regret: 0.3, tier: 'mistake' }), quiet))
      .toContain('Alpha switched to Dragonite (55%); safer was U-turn (68%)');
    const safe = choice('switch 5', '→ Volcanion', 0.2, 0.1);
    const risky = choice('switch 4', '→ Cofagrigus', 0.0, -0.4);
    const unpunished = sideClause('Alpha', side({
      played: risky, best: safe, safe, regret: 0.2, tier: 'mistake', riskUnpunished: true,
    }), side({ played: choice('move flamethrower', 'Flamethrower', 0) }));
    expect(unpunished).toContain('Alpha switched to Cofagrigus as a read:');
    expect(unpunished).toContain("The engine's safe line was switching to Volcanion");
  });

  test('doubles paid-off read (2629703929 t4 shape): each slot gets its verb, the safe pair its nouns', () => {
    const played = choice('switch 3, move protect', '→ Calyrex-Shadow + Protect', 0.3, -0.1);
    const safe = choice('switch 4, move collisioncourse 1', '→ Chi-Yu + Collision Course→Chien-Pao', 0.2, -0.2);
    const clause = sideClause('Alpha', side({ played, best: safe, safe, regret: 0.25, tier: 'mistake', riskPaidOff: true, riskPayoff: 0.34 }), quiet);
    expect(clause).toContain('Alpha switched to Calyrex-Shadow and played Protect: a read that paid off, +17% over the safe switch to Chi-Yu and Collision Course→Chien-Pao');
  });

  test('doubles: a switch in the second slot (2663093831 t2) and a Tera slot keep one slot each', () => {
    const played = choice('move heatwave, switch 4', 'Heat Wave + → Incineroar', 0.2, -0.1);
    const safe = choice('move heatwave terastallize, move spikyshield', 'Tera Heat Wave + Spiky Shield', 0.1, 0.05);
    const clause = sideClause('Alpha', side({ played, best: safe, safe, regret: 0.25, tier: 'mistake', riskPaidOff: true, riskPayoff: 0.14 }), quiet);
    expect(clause).toContain('Alpha played Heat Wave and switched to Incineroar: a read that paid off, +7% over the safe Tera Heat Wave and Spiky Shield');
  });

  test('guard: a gerund in subject position stays (the 648453 t13 pin "switching to Lopunny-Mega came instead")', () => {
    const forced = forcedClause('Alpha', side({
      played: choice('switch 6', '→ Lopunny-Mega', 0), forcedMix: { label: '→ Bisharp', weight: 0.95 },
    }));
    expect(forced).toBe('The equilibrium all but commits Alpha to switching to Bisharp here (95%), but switching to Lopunny-Mega came instead.');
  });
});

const ranked = (choice: string, label: string, ev: number): RankedChoice =>
  ({ choice, label, worstCase: ev, expected: ev, ev, punishedBy: null });

describe('a doubles pair reads per slot in the gerund templates', () => {
  test('a pair with a switch reads per slot in the gerund, slots of one kind share the verb, a gimmick stays with its move', () => {
    expect(phrase('→ Ting-Lu + Scale Shot→Incineroar')).toBe('switching to Ting-Lu and playing Scale Shot→Incineroar');
    expect(phrase('Parting Shot→Orthworm + → Volcanion')).toBe('playing Parting Shot→Orthworm and switching to Volcanion');
    expect(phrase('→ Calyrex-Shadow + → Chi-Yu')).toBe('switching to Calyrex-Shadow and Chi-Yu');
    expect(phrase('Tera Heat Wave + → Incineroar')).toBe('playing Tera Heat Wave and switching to Incineroar');
  });

  test('singles labels and pairs of moves keep their form', () => {
    expect(phrase('→ Heatran')).toBe('switching to Heatran');
    expect(phrase('Close Combat')).toBe('Close Combat');
    expect(phrase('Tera Heat Wave')).toBe('Tera Heat Wave');
    expect(phrase('Tailwind + Solar Beam→Groudon')).toBe('Tailwind + Solar Beam→Groudon');
  });

  test('2663093831 t7 shape: the misplay, the inaccuracy and the report seed read the pairs per slot', () => {
    const misplay = side({
      played: ranked('move irondefense, move protect', 'Iron Defense + Protect', -0.1),
      best: ranked('switch 3, move scaleshot 2', '→ Ting-Lu + Scale Shot→Incineroar', 0.3), regret: 0.4, tier: 'mistake',
    });
    const clause = sideClause('komeiji5', misplay, side({})) ?? '';
    expect(clause).toContain('safer was switching to Ting-Lu and playing Scale Shot→Incineroar');
    expect(clause).not.toContain('switching to Ting-Lu + ');
    const inaccurate = side({
      played: ranked('move partingshot 1, switch 4', 'Parting Shot→Orthworm + → Volcanion', 0.1),
      best: ranked('move partingshot 1, move protect', 'Parting Shot→Orthworm + Protect', 0.22), regret: 0.12, tier: 'inaccuracy',
    });
    expect(inaccuracyClause('herq', inaccurate)).toContain("herq's playing Parting Shot→Orthworm and switching to Volcanion was an inaccuracy");
    expect(inaccuracyClause('herq', inaccurate)).not.toContain('+ →');
    const seed = seedPhrase({
      turn: 7, scoreBefore: 0, scoreAfter: -0.3, swing: -0.3, playedOutcome: -0.2, decisionDelta: -0.2, chanceDelta: -0.1,
      attribution: 'p1-decision', p1: misplay, p2: side({}),
    }, 'p1');
    expect(seed).toContain('safer was switching to Ting-Lu and playing Scale Shot→Incineroar');
  });
});

describe('a replacement step in the engine line names the player who replaces', () => {
  const names = ['Alpha', 'Beta'] as const;
  test.each([
    ['singles', 'Dragon Dance', 'Surf', 'p2', '→ Gyarados', 'Beta replaces: → Gyarados'],
    ['Doubles OU', 'Fake Out→Rillaboom + Spore→Tornadus', 'Protect + Protect', 'p1', '→ Sinistcha + pass', 'Alpha replaces: → Sinistcha'],
    ['VGC', 'Tailwind + Protect', 'Protect + Protect', 'p2', 'pass + → Zamazenta-Crowned', 'Beta replaces: → Zamazenta-Crowned'],
  ] as const)('%s: the safer line ends "then <player> replaces: ..."', (_kind, played, best, replacing, label, words) => {
    const worse = choice('move a', played, 0.1);
    const better = {
      ...choice('move b', best, 0.3),
      line: [{ p1: replacing === 'p1' ? label : '(waiting)', p2: replacing === 'p2' ? label : '(waiting)', replacement: replacing }],
    };
    const clause = sideClause('Alpha', side({ played: worse, best: better, safe: better, regret: 0.2, tier: 'mistake' }), quiet, true, 'Beta', names)!;
    expect(clause).toContain(`, then ${words}`);
  });
});

describe('a singles side knocked out before it moved is named, and no clause prints the stand-in', () => {
  const result = { perSide: { p1: [choice('move uturn', 'U-turn', -0.2)], p2: [] } } as unknown as EvalResult;
  const played = { p1: null, p2: null, prevented: { p1: 'faint' } } as PlayedTurn;
  const phantom = phantomStayIn(result, 'p1', played, logRules(''))!;
  const glide = choice('move grassyglide', 'Grassy Glide', 0.1);
  const roost = choice('move roost', 'Roost', 0.0);
  const koOdds = { accuracy: 0.9, killFraction: 1 };
  const fallen = (fields: Partial<SideAnalysis>): SideAnalysis =>
    side({ played: { ...phantom, koOdds }, best: glide, safe: roost, regret: 0.28, neverActed: true, fallenName: 'Rillaboom', ...fields });
  const lead = 'Rillaboom was knocked out before it moved, so the log shows no choice; staying in 41%';
  const clean = (text: string | null): string => {
    expect(text).not.toContain(phantom.label);
    expect(text).not.toContain('True odds: stay');
    return text!;
  };

  test('the inaccuracy keeps its chances', () => {
    expect(clean(inaccuracyClause('Alpha', fallen({ tier: 'inaccuracy' })))).toBe(`${lead}, Grassy Glide was slightly better (55%).`);
  });

  test.each([
    ['mistake', `${lead}, safer was Grassy Glide (55%).`],
    ['blunder', `${lead}, a blunder; clearly better was Grassy Glide (55%).`],
  ] as const)('the %s keeps its grade', (tier, text) => {
    expect(clean(sideClause('Alpha', fallen({ tier }), quiet))).toBe(text);
  });

  test('the unpunished read, the paid read, the held risk and the read credit', () => {
    const opponent = side({ played: choice('move knockoff', 'Knock Off', 0) });
    expect(clean(sideClause('Alpha', fallen({ tier: 'mistake', riskUnpunished: true }), opponent))).toContain(`${lead} was a read: its floor risked Reply (down to 41%); Knock Off came instead.`);
    expect(clean(sideClause('Alpha', fallen({ tier: 'mistake', riskPaidOff: true, riskPayoff: 0.2 }), opponent))).toContain(`${lead} was a read that paid off, +10% over the safe Roost`);
    const held = { against: 'Knock Off', playedValue: -0.2, safeValue: 0 };
    expect(clean(heldRiskNote('Alpha', fallen({ safeAgainstClick: held })))).toContain(`${lead} was a risk that went unpunished.`);
    expect(clean(readCreditClause('Alpha', fallen({ readCredit: { payoff: 0.3 } }), null))).toContain(`${lead}, a read the engine gave no weight: before the rolls, it stood +15% over the safe Roost`);
  });

  test('without a slot name the player stands for it', () => {
    expect(clean(inaccuracyClause('Alpha', fallen({ tier: 'inaccuracy', fallenName: undefined })))).toMatch(/^Alpha was knocked out before it moved/);
  });
});
