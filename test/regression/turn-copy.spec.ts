import { test, expect, describe } from 'vitest';
import { TIER_THRESHOLDS, winDeltaText, winPctText, winPercent, type RankedChoice, type SideAnalysis, type TurnAnalysis } from '@fulllifegames/eval-engine';
import { comparisonTarget, ENGINE_EQUIVALENT_EPSILON, engineChoice, evTitle, inaccuracyView, leadGradeSize, NEVER_ACTED_WORDS, noChoiceOf, playedSlotsLabel, playedTextFor, regretView, RISK_DISPLAY_GAP } from '../../src/components/eval/turn-copy';

const ranked = (label: string, ev: number, worstCase = ev - 0.2): RankedChoice =>
  ({ choice: label.toLowerCase(), label, ev, expected: ev, worstCase, punishedBy: null });
const side = (extra: Partial<SideAnalysis> = {}) => ({ riskUnpunished: false, riskPaidOff: false, ...extra }) as unknown as SideAnalysis;

describe('turn copy', () => {
  test('the constants tie the display to the engine thresholds', () => {
    expect(RISK_DISPLAY_GAP).toBe(TIER_THRESHOLDS.mistake);
    expect(ENGINE_EQUIVALENT_EPSILON).toBe(0.01);
    expect(evTitle('Alice')).toBe("Alice's win probability with this choice against balanced play; higher is better for Alice.");
  });

  test('the played text names the matched line with its win chance, else the raw or slot action, else why nothing surfaced', () => {
    expect(playedTextFor(side({ played: ranked('Earthquake', 0.3) }))).toEqual({ acted: true, playedText: expect.stringMatching(/^Earthquake \(.*%\)$/) });
    expect(playedTextFor(side({ playedRaw: { kind: 'switch', name: 'Heatran', species: 'Heatran' } as SideAnalysis['playedRaw'] })))
      .toEqual({ acted: true, playedText: "→ Heatran (not among the engine's options)" });
    expect(playedTextFor(side({ playedSlots: [{ kind: 'move', name: 'Fake Out' }, null, { kind: 'switch', name: 'Rillaboom', species: 'Rillaboom' }] as SideAnalysis['playedSlots'] })))
      .toEqual({ acted: true, playedText: "Fake Out + → Rillaboom (not among the engine's candidates)" });
    expect(playedTextFor(side({ prevented: 'faint' })).playedText).toBe('fainted before its action came out');
    expect(playedTextFor(side({}))).toEqual({ acted: false, playedText: 'choice never surfaced' });
  });

  test.each([
    ['flinch', 'Whimsicott flinched'],
    ['slp', 'Whimsicott was asleep'],
    ['frz', 'Whimsicott was frozen'],
    ['par', 'Whimsicott was fully paralyzed'],
    ['recharge', 'Whimsicott had to recharge'],
    ['forced', 'Whimsicott was forced out'],
    ['drag', 'Whimsicott was dragged out'],
    ['confusion', 'Whimsicott could not move'],
    ['move: Taunt', 'Whimsicott could not move'],
  ])('singles: a held side with no grade reads its own words, never a stand-in (%s)', (reason, words) => {
    expect(playedTextFor(side({ prevented: reason, heldSlots: [{ slot: 0, reason }] }), ['Whimsicott'])).toEqual({ acted: false, playedText: words });
    expect(playedTextFor(side({ prevented: reason }), ['Whimsicott'])).toEqual({ acted: false, playedText: words });
  });

  test('singles: a turn stopped by Taunt reads the named move beside its grade, and the card keeps the clicked move', () => {
    const shown = playedTextFor(side({ played: ranked('Thunder Wave', 0.3), prevented: 'move: Taunt', heldSlots: [{ slot: 0, reason: 'move: Taunt', named: 'Thunder Wave' }] }), ['Whimsicott']);
    expect(shown).toEqual({ acted: true, playedText: expect.stringMatching(/^Thunder Wave \(.*%\)$/), noChoice: 'Taunt stopped Thunder Wave' });
  });

  test.each([
    ['flinched', 'flinch', 'Charizard flinched'],
    ['forced out', 'forced', 'Charizard was forced out'],
    ['dragged out', 'drag', 'Charizard was dragged out'],
    ['stopped by a named move', 'move: Disable', 'Disable stopped Heat Wave'],
  ])('doubles, VGC and Champions VGC: a slot held (%s) names what moved and gives the slot its words, never the fill', (_scene, reason, words) => {
    const slots = [{ kind: 'move', name: 'Tailwind' }, null] as SideAnalysis['playedSlots'];
    const held = [{ slot: 1, reason, ...(reason.startsWith('move: ') ? { named: 'Heat Wave' } : {}) }];
    const shown = playedTextFor(side({ playedSlots: slots, played: ranked('Tailwind + Protect', 0.28), heldSlots: held }), ['Whimsicott', 'Charizard']);
    expect(shown).toEqual({ acted: true, playedText: `Tailwind (${winPctText(0.28)})`, noChoice: words });
    expect(shown.playedText).not.toContain('Protect');
  });

  test('doubles: a fallen slot and a held slot of one side both read their words, in slot order', () => {
    const slots = [null, null] as SideAnalysis['playedSlots'];
    const shown = playedTextFor(side({ playedSlots: slots, noChoiceSlots: [{ slot: 1, reason: 'fell' }], heldSlots: [{ slot: 0, reason: 'flinch' }] }), ['Whimsicott', 'Charizard']);
    expect(shown).toEqual({ acted: false, playedText: `Whimsicott flinched · Charizard was ${NEVER_ACTED_WORDS}` });
  });

  test('the engine choice keeps a held slot and drops a fallen one; the line note drops both', () => {
    const held = side({ heldSlots: [{ slot: 1, reason: 'flinch' }], best: ranked('Tailwind + Protect', 0.4), tier: 'fine' as SideAnalysis['tier'] });
    expect(engineChoice(held)?.shown).toBe('Tailwind + Protect');
    expect(engineChoice({ ...held, heldSlots: undefined, noChoiceSlots: [{ slot: 1, reason: 'fell' }] })?.shown).toBe('Tailwind');
    expect(noChoiceOf({ p1: held, p2: side({}) } as TurnAnalysis, { p1: ['Whimsicott', 'Charizard'] })?.p1).toEqual({ slots: [{ slot: 1 }], words: 'Charizard flinched' });
  });

  test('the played label of a slot keeps its Tera, Mega or Ultra, on a held turn and a fallen one', () => {
    const slots = [{ kind: 'move', name: 'Extreme Speed', targetLoc: 1, tera: true }, { kind: 'move', name: 'Protect', mega: true }, { kind: 'move', name: 'Hyper Voice', ultra: true }] as SideAnalysis['playedSlots'];
    expect(playedSlotsLabel(side({ playedSlots: slots }), [], ['Rillaboom'])).toBe('Tera + Extreme Speed→Rillaboom + Mega + Protect + Ultra + Hyper Voice');
    const held = playedTextFor(side({ playedSlots: [{ kind: 'move', name: 'Extreme Speed', targetLoc: 1, tera: true }, null] as SideAnalysis['playedSlots'], played: ranked('Tera + Extreme Speed→Rillaboom + Protect', 0.7), heldSlots: [{ slot: 1, reason: 'flinch' }] }), ['Dragonite', 'Chien-Pao'], ['Rillaboom']);
    expect(held.playedText).toContain('Tera + Extreme Speed→Rillaboom');
  });

  test('doubles: a played move names its target like the engine label does, a foe by its slot and an ally by its own', () => {
    const slots = [{ kind: 'move', name: 'Fake Out', targetLoc: 1 }, { kind: 'move', name: 'Drain Punch', targetLoc: 2 }, { kind: 'move', name: 'Helping Hand', targetLoc: -1 }, { kind: 'move', name: 'Protect', targetLoc: null }] as SideAnalysis['playedSlots'];
    expect(playedTextFor(side({ playedSlots: slots }), ['Rillaboom', 'Conkeldurr'], ['Incineroar', 'Ursaluna-Bloodmoon']).playedText)
      .toBe("Fake Out→Incineroar + Drain Punch→Ursaluna-Bloodmoon + Helping Hand→Rillaboom + Protect (not among the engine's candidates)");
    expect(playedTextFor(side({ playedSlots: slots })).playedText).toBe("Fake Out + Drain Punch + Helping Hand + Protect (not among the engine's candidates)");
  });

  test('the comparison target is the best line, the safe line for a risk, or the null-move alternative', () => {
    const best = ranked('Earthquake', 0.4);
    const safe = ranked('Protect', 0.1, 0.05);
    expect(comparisonTarget(side({}), best)).toEqual({ asSafe: false, target: best, swapped: null, value: 0.4 });
    expect(comparisonTarget(side({ riskUnpunished: true, safe }), best)).toEqual({ asSafe: true, target: safe, swapped: null, value: 0.05 });
    expect(comparisonTarget(side({ riskPaidOff: true }), best)).toMatchObject({ asSafe: true, target: best, value: best.worstCase });
    const alternative = ranked('Stone Edge', 0.35);
    expect(comparisonTarget(side({ bestNull: { alternative } as SideAnalysis['bestNull'] }), best)).toEqual({ asSafe: false, target: best, swapped: alternative, value: 0.35 });
  });

  test.each([
    ['opening, the rounded chances part from the linear points', 0.35, 0.24, undefined, '66%', '61%', '−5%'],
    ['a fainted share of 0.5 stretches the sigmoid', 0.3, 0.18, 0.5, '72%', '64%', '−8%'],
    ['a high share where the linear points read one more', 0.6, 0.48, 0.5, '87%', '82%', '−5%'],
    ['chances and points agree', 0.35, 0.23, 0.1, '66%', '60%', '−6%'],
  ])('an inaccuracy card\'s size is the difference of its two printed chances: %s', (_scene, best, played, share, bestPct, playedPct, size) => {
    const view = inaccuracyView(side({ best: ranked('Earthquake', best), played: ranked('Stone Edge', played), faintedFraction: share, regret: best - played }));
    expect(`${winPercent(best, share)}%`).toBe(bestPct);
    expect(`${winPercent(played, share)}%`).toBe(playedPct);
    expect(view.text).toBe(size);
    expect(view.title).toContain(`regret of ${(best - played).toFixed(2)} on the score scale`);
  });

  test('an inaccuracy card without a pair of chances keeps the linear points', () => {
    expect(inaccuracyView(side({ regret: 0.12 })).text).toBe(winDeltaText(-0.12));
    expect(inaccuracyView(side({ best: ranked('Earthquake', 0.35) })).text).toBe(winDeltaText(0));
  });

  const gapText = (better: number, played: number, share?: number) => `−${winPercent(better, share) - winPercent(played, share)}%`;

  test.each([
    ['singles, opening, mistake', 'mistake', 0.35, 0.1, undefined, '66%', '55%', '−11%'],
    ['singles, opening, blunder', 'blunder', 0.35, -0.15, undefined, '66%', '43%', '−23%'],
    ['doubles, three of eight down, mistake', 'mistake', 0.3, 0.02, 0.5, '72%', '52%', '−20%'],
    ['doubles, three of eight down, blunder', 'blunder', 0.42, -0.1, 0.5, '79%', '42%', '−37%'],
  ] as const)('a %s chip is the difference of the two chances on the card, never the linear points', (_scene, tier, best, played, share, bestPct, playedPct, size) => {
    const regret = best - played;
    const view = regretView('Alice', side({ tier, best: ranked('Earthquake', best), played: ranked('Stone Edge', played), faintedFraction: share, regret }), regret);
    expect(`${winPercent(best, share)}%`).toBe(bestPct);
    expect(`${winPercent(played, share)}%`).toBe(playedPct);
    expect(view.text).toBe(size);
    expect(view.text).not.toBe(winDeltaText(-regret));
  });

  test('the chip reads the grade\'s own pair: the null-move alternative or the best, in a read\'s frame too', () => {
    const base = { tier: 'mistake', best: ranked('Earthquake', 0.35), played: ranked('Stone Edge', 0.1), regret: 0.25 } as const;
    expect(regretView('Alice', side(base), 0.25).text).toBe(gapText(0.35, 0.1));
    const alternative = ranked('Fire Blast', 0.3);
    expect(regretView('Alice', side({ ...base, bestNull: { alternative } as SideAnalysis['bestNull'] }), 0.25).text).toBe(gapText(0.3, 0.1));
    const safe = ranked('Protect', 0.2, 0.18);
    expect(regretView('Alice', side({ ...base, riskUnpunished: true, safe }), 0.25).text).toBe(gapText(0.35, 0.1));
    expect(regretView('Alice', side({ ...base, riskPaidOff: true, safe }), 0.25).text).toBe(gapText(0.35, 0.1));
  });

  test.each([
    ['singles, gen6ou 655336 turn 15', 'mistake', 0.35, 0.1, 0.18, '−11%', '−3%'],
    ['doubles, Champions VGC 2695803506 turn 6', 'blunder', 0.15, -0.3, -0.28, '−21%', '−1%'],
  ] as const)('%s: a safe line whose floor sits near the played chance leaves the chip at the grade\'s pair', (_scene, tier, best, played, floor, size, floorGap) => {
    const regret = best - played;
    const safe = { ...ranked('Weather Ball', best), worstCase: floor };
    const view = regretView('juacox300', side({ tier, riskUnpunished: true, safe, best: ranked('Weather Ball', best), played: ranked('Heat Wave', played), regret }), regret);
    expect(gapText(floor, played)).toBe(floorGap);
    expect(view.text).toBe(size);
  });

  test('a regret over 1 still names the two chances; without a pair the linear points stay', () => {
    const base = { tier: 'mistake', best: ranked('Astral Barrage', 0.92), played: ranked('Taunt', -0.767), regret: 1.687 } as const;
    expect(regretView('Alice', side(base), 1.687).text).toBe(`${winPctText(0.92)} to ${winPctText(-0.767)}`);
    expect(regretView('Alice', side({ regret: 0.25 }), 0.25).text).toBe(winDeltaText(-0.25));
    expect(regretView('Alice', side({ best: ranked('Earthquake', 0.35), regret: 0.25 }), 0.25).text).toBe(winDeltaText(-0.25));
  });

  test.each([
    ['a mistake', -0.1, -0.4],
    ['a blunder', -0.1, -0.6],
    ['an inaccuracy', -0.1, -0.15],
  ])('a lead card\'s size (%s) is the difference of the chances of its led and better lines, opening scale', (_scene, best, played) => {
    expect(leadGradeSize({ best: ranked('Lead A', best), played: ranked('Lead B', played), regret: best - played })).toBe(gapText(best, played));
    expect(leadGradeSize({ best: ranked('Lead A', best), played: null, regret: best - played })).toBe(winDeltaText(-(best - played)));
    expect(leadGradeSize({ best: null, played: ranked('Lead B', played), regret: null })).toBe(winDeltaText(0));
  });

  test('singles: a side Pursuit knocked out on its way out reads so, with no grade', () => {
    const caught = side({ playedRaw: { kind: 'switch', name: '', caughtBy: 'Pursuit' } });
    expect(playedTextFor(caught, ['Gengar'])).toEqual({ acted: false, playedText: 'Pursuit caught Gengar on its way out' });
    expect(playedTextFor(caught).playedText).toBe('Pursuit caught its Pokémon on its way out');
  });

  test('doubles: the caught slot reads its words and the partner keeps its move', () => {
    const caught = side({
      playedSlots: [{ kind: 'switch', name: '', caughtBy: 'Pursuit' }, { kind: 'move', name: 'Splash' }],
      played: ranked('→ Snorlax + Splash', 0.3), noChoiceSlots: [{ slot: 0, reason: 'caught', move: 'Pursuit' }],
    });
    expect(playedTextFor(caught, ['Gengar', 'Blissey'])).toEqual({
      acted: true, playedText: `Splash (${winPctText(0.3)})`, noChoice: 'Pursuit caught Gengar on its way out',
    });
  });
});
