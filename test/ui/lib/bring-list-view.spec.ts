import { describe, expect, test } from 'vitest';
import { BRING_CUT, type BringRanking, type BringRankingRequest, type BringSetValue } from '@fulllifegames/eval-engine';
import { BRING_FAILED, bringListAllowed, bringProgress, bringQuestion, bringView } from '../../../src/lib/bring-list-view';

const value = (percent: number): number => percent / 50 - 1;

function played(set: number, bodies: string[], lead: string[], percent: number, close: string[][] = []): BringSetValue {
  return { set, bodies, first: 0, value: value(percent), lead, close };
}

function request(count: number, always: number[], foe: BringRankingRequest['foe']): Pick<BringRankingRequest, 'count' | 'always' | 'foe'> {
  return { count, always, foe };
}

const FOUR = [{ list: ['W', 'X', 'Y', 'Z'], guessed: 0, weight: 1 }];
const VGC: BringRanking = {
  side: 'p1', count: 4, sets: [
    played(4, ['Incineroar', 'Rillaboom', 'Urshifu-Rapid-Strike', 'Zamazenta-Crowned'], ['Incineroar', 'Rillaboom'], 72, [['Rillaboom', 'Zamazenta-Crowned']]),
    played(9, ['Calyrex-Shadow', 'Incineroar', 'Rillaboom', 'Zamazenta-Crowned'], ['Rillaboom', 'Zamazenta-Crowned'], 70),
    played(2, ['Calyrex-Shadow', 'Rillaboom', 'Urshifu-Rapid-Strike', 'Zamazenta-Crowned'], ['Rillaboom', 'Zamazenta-Crowned'], 62),
    played(7, ['Incineroar', 'Rillaboom', 'Tornadus', 'Zamazenta-Crowned'], ['Rillaboom', 'Zamazenta-Crowned'], 62),
    { set: 1, bodies: ['Incineroar', 'Tornadus', 'Urshifu-Rapid-Strike', 'Zamazenta-Crowned'], first: 0.1 },
    { set: 3, bodies: ['Calyrex-Shadow', 'Rillaboom', 'Tornadus', 'Zamazenta-Crowned'], first: 0.05 },
  ],
};

describe('the bring list view', () => {
  test('the question follows the player and the bring count', () => {
    expect(bringQuestion('Ava', 4)).toBe('Which four should Ava have brought?');
    expect(bringQuestion('Eli', 3)).toBe('Which three should Eli have brought?');
  });

  test('VGC: leads, the back pair, the close second lead, the gap to the first row and the brought row without a lead', () => {
    const view = bringView(VGC, request(4, [2], FOUR), { own: 'Ava', foe: 'Ben' });
    expect(view.intro).toBe('Ranked against the four Ben brought. Ava could not see them at Team Preview.');
    expect(view.note).toBeNull();
    expect(view.rows[0]).toMatchObject({
      rank: 1, label: 'Lead Incineroar + Rillaboom', percent: 72, percentText: '72%', gap: null, badge: null,
      back: 'back: Urshifu-Rapid-Strike, Zamazenta-Crowned', close: 'also close: lead Rillaboom + Zamazenta-Crowned', note: null,
    });
    expect(view.rows[1]).toMatchObject({ rank: 2, label: 'Lead Rillaboom + Zamazenta-Crowned', gap: '(−2%)', back: 'back: Calyrex-Shadow, Incineroar', close: null });
    expect(view.rows[2]).toMatchObject({
      label: 'Calyrex-Shadow, Rillaboom, Urshifu-Rapid-Strike, Zamazenta-Crowned', badge: 'brought', percentText: '62%', gap: '(−10%)',
      back: null, close: null, note: 'the lead rows at the top of the card rank this set\'s leads',
    });
  });

  test('a row whose turn 1 was played hands over its lead, in the card\'s order, and its back two; a "quick look" row hands over nothing', () => {
    const cards = [['Rillaboom', 'Incineroar']];
    const view = bringView(VGC, request(4, [2], FOUR), { own: 'Ava', foe: 'Ben', cards });
    expect(view.rows[0].picks).toEqual({ lead: ['Rillaboom', 'Incineroar'], back: ['Urshifu-Rapid-Strike', 'Zamazenta-Crowned'] });
    expect(view.rows[2]).toMatchObject({ badge: 'brought', picks: { lead: ['Rillaboom', 'Zamazenta-Crowned'], back: ['Calyrex-Shadow', 'Urshifu-Rapid-Strike'] } });
    const running: BringRanking = { side: 'p1', count: 4, playing: 1, sets: [{ set: 0, bodies: ['A', 'B', 'C', 'D'], first: 0 }] };
    expect(bringView(running, request(4, [], FOUR), { own: 'Ava', foe: 'Ben' }).rows[0].picks).toBeNull();
  });

  test('rows with the same shown percent share the rank number, and the next one skips', () => {
    const view = bringView(VGC, request(4, [2], FOUR), { own: 'Ava', foe: 'Ben' });
    expect(view.rows.map(row => row.rank)).toEqual([1, 2, 3, 3]);
  });

  test('the rest names its sets and says why the engine did not play them', () => {
    const view = bringView(VGC, request(4, [2], FOUR), { own: 'Ava', foe: 'Ben' });
    expect(view.rest).toEqual({
      title: '2 more sets',
      reason: 'The quick look puts these sets lower, so the engine did not play turn 1 for them.',
      sets: ['Incineroar, Tornadus, Urshifu-Rapid-Strike, Zamazenta-Crowned', 'Calyrex-Shadow, Rillaboom, Tornadus, Zamazenta-Crowned'],
    });
    expect(bringView({ ...VGC, sets: VGC.sets.slice(0, 4) }, request(4, [2], FOUR), { own: 'Ava', foe: 'Ben' }).rest).toBeNull();
  });

  test('the foot says the list plays turn 1 first; the brought set can read differently from a bar whose leads did not play it', () => {
    expect(bringView(VGC, request(4, [2], FOUR), { own: 'Ava', foe: 'Ben' }).foot)
      .toBe('The list plays turn 1 before it reads a set. The brought set can therefore read differently from the bar above.');
    expect(bringView(VGC, request(4, [2], FOUR), { own: 'Ava', foe: 'Ben', leadsPlayed: true }).foot)
      .toBe('The list plays turn 1 before it reads a set, as the lead rows above do.');
  });

  test('Battle Stadium Singles: one lead, three of a team, the number words follow the count', () => {
    const ranking: BringRanking = { side: 'p1', count: 3, sets: [
      played(0, ['Dragonite', 'Gholdengo', 'Iron Hands'], ['Iron Hands'], 68, [['Dragonite']]),
      played(5, ['Dondozo', 'Flutter Mane', 'Garchomp'], ['Dondozo'], 31),
    ] };
    const view = bringView(ranking, request(3, [5], [{ list: ['A', 'B', 'C'], guessed: 0, weight: 1 }]), { own: 'Eli', foe: 'Fay' });
    expect(view.intro).toBe('Ranked against the three Fay brought. Eli could not see them at Team Preview.');
    expect(view.rows[0]).toMatchObject({ label: 'Lead Iron Hands', back: 'back: Dragonite, Gholdengo', close: 'also close: lead Dragonite' });
    expect(view.rows[1]).toMatchObject({ badge: 'brought', label: 'Dondozo, Flutter Mane, Garchomp', gap: '(−37%)' });
  });

  test('a format that fields every body of the set has no back line', () => {
    const ranking: BringRanking = { side: 'p2', count: 2, sets: [played(0, ['A', 'B'], ['A', 'B'], 55), played(1, ['A', 'C'], ['A', 'C'], 51)] };
    const view = bringView(ranking, request(2, [1], [{ list: ['X', 'Y'], guessed: 0, weight: 1 }]), { own: 'Ann', foe: 'Bob' });
    expect(view.rows.map(row => row.back)).toEqual([null, null]);
    expect(view.rows[0].label).toBe('Lead A + B');
  });

  test('own side short: the fielded bodies are named, the sets that hold them read "possible", none reads "brought"', () => {
    const ranking: BringRanking = { side: 'p1', count: 4, sets: [
      played(0, ['Araquanid', 'Heatran', 'Rillaboom', 'Scream Tail'], ['Heatran', 'Rillaboom'], 29),
      played(1, ['Chien-Pao', 'Heatran', 'Rillaboom', 'Scream Tail'], ['Raging Bolt', 'Rillaboom'], 26),
      played(2, ['Heatran', 'Raging Bolt', 'Rillaboom', 'Scream Tail'], ['Raging Bolt', 'Rillaboom'], 25),
    ] };
    const view = bringView(ranking, request(4, [0, 1, 2], FOUR), { own: 'Cleo', foe: 'Dan' });
    expect(view.note).toBe('The log shows three of Cleo\'s four: Heatran, Rillaboom, Scream Tail. The rows marked possible hold all three.');
    expect(view.rows.map(row => row.badge)).toEqual(['possible', 'possible', 'possible']);
    expect(view.rows[0].label).toBe('Lead Heatran + Rillaboom');
    expect(view.foot).toBe('The list plays turn 1 before it reads a set. A possible set can therefore read differently from the bar above.');
  });

  test('other side short: the likeliest fourths are named, blended by usage', () => {
    const foe = [
      { list: ['A', 'B', 'C', 'Dondozo'], guessed: 1, weight: 0.5 },
      { list: ['A', 'B', 'C', 'Weezing'], guessed: 1, weight: 0.3 },
      { list: ['A', 'B', 'C', 'Tatsugiri'], guessed: 1, weight: 0.2 },
    ];
    const view = bringView(VGC, request(4, [2], foe), { own: 'Cleo', foe: 'Dan' });
    expect(view.note).toBe('The log shows three of Dan\'s four. The list plays the likeliest fourths (Dondozo, Weezing, Tatsugiri) and blends them by usage.');
  });

  test('both sides short: both sentences, the own side first', () => {
    const ranking: BringRanking = { side: 'p1', count: 3, sets: [played(0, ['A', 'B', 'C'], ['A'], 50), played(1, ['A', 'B', 'D'], ['A'], 40)] };
    const view = bringView(ranking, request(3, [0, 1], [{ list: ['X', 'Y', 'Z'], guessed: 1, weight: 1 }]), { own: 'Cleo', foe: 'Dan' });
    expect(view.note).toBe('The log shows two of Cleo\'s three: A, B. The rows marked possible hold both. The log shows two of Dan\'s three. The list plays the likeliest thirds (Z) and blends them by usage.');
  });

  test('until the first meter the bar has no number; a full first pass switches the sentence to the second pass at once', () => {
    expect(bringProgress(null, 15, [2])).toEqual({ text: 'Reading all 15 sets…', percent: null });
    expect(bringProgress({ pass: 'first', done: 90, total: 540 }, 15, [2])).toEqual({ text: 'Reading all 15 sets…', percent: 17 });
    expect(bringProgress({ pass: 'first', done: 540, total: 540 }, 15, [2]))
      .toEqual({ text: `Read all 15 sets. Playing turn 1 for the best ${BRING_CUT.best} and the brought one…`, percent: null });
    expect(bringProgress({ pass: 'played', done: 36, total: 288, beyondBest: 1 }, 15, [2]))
      .toEqual({ text: `Read all 15 sets. Playing turn 1 for the best ${BRING_CUT.best} and the brought one…`, percent: 13 });
    expect(bringProgress({ pass: 'played', done: 288, total: 288, beyondBest: 2 }, 20, [1, 2]).text).toBe(`Read all 20 sets. Playing turn 1 for the best ${BRING_CUT.best} and the possible ones…`);
  });

  test('the sentence names only the sets that play: a brought or possible set inside the cut adds nothing', () => {
    expect(bringProgress({ pass: 'played', done: 1, total: 288, beyondBest: 0 }, 15, [2]).text).toBe(`Read all 15 sets. Playing turn 1 for the best ${BRING_CUT.best}…`);
    expect(bringProgress({ pass: 'first', done: 540, total: 540, beyondBest: 0 }, 15, [1, 2]).text).toBe(`Read all 15 sets. Playing turn 1 for the best ${BRING_CUT.best}…`);
  });

  test('a lead pair the Turn 0 card names keeps the card\'s order in the headline and in "also close"; other pairs keep the list\'s', () => {
    const names = { own: 'Ava', foe: 'Ben', cards: [['Zamazenta-Crowned', 'Rillaboom']] };
    const view = bringView(VGC, request(4, [2], FOUR), names);
    expect(view.rows.map(row => row.label).filter((_, index) => index !== 2)).toEqual([
      'Lead Incineroar + Rillaboom', 'Lead Zamazenta-Crowned + Rillaboom', 'Lead Zamazenta-Crowned + Rillaboom',
    ]);
    expect(view.rows[0].close).toBe('also close: lead Zamazenta-Crowned + Rillaboom');
    expect(bringView(VGC, request(4, [2], FOUR), { own: 'Ava', foe: 'Ben' }).rows[1].label).toBe('Lead Rillaboom + Zamazenta-Crowned');
  });

  test('while turn 1 plays: the rows keep the quick look\'s order and carry no rank, a played row reads its value, a waiting row its quick look, marked', () => {
    const brought = ['Calyrex-Shadow', 'Rillaboom', 'Urshifu-Rapid-Strike', 'Zamazenta-Crowned'];
    const running: BringRanking = { side: 'p1', count: 4, playing: 3, sets: [
      { set: 9, bodies: ['Calyrex-Shadow', 'Incineroar', 'Rillaboom', 'Zamazenta-Crowned'], first: value(66) },
      { ...played(4, VGC.sets[0].bodies, ['Incineroar', 'Rillaboom'], 72, [['Rillaboom', 'Zamazenta-Crowned']]), first: value(64) },
      { set: 2, bodies: brought, first: value(60) },
      { set: 1, bodies: ['Incineroar', 'Tornadus', 'Urshifu-Rapid-Strike', 'Zamazenta-Crowned'], first: value(55) },
    ] };
    const view = bringView(running, request(4, [2], FOUR), { own: 'Ava', foe: 'Ben' });
    expect(view.rows.map(row => [row.rank, row.percentText, row.waiting, row.gap])).toEqual([
      [null, '66%', 'quick look', null], [null, '72%', null, null], [null, '60%', 'quick look', null],
    ]);
    expect(view.rows[0]).toMatchObject({ label: 'Calyrex-Shadow, Incineroar, Rillaboom, Zamazenta-Crowned', badge: null, back: null, close: null, note: null });
    expect(view.rows[1]).toMatchObject({ label: 'Lead Incineroar + Rillaboom', back: 'back: Urshifu-Rapid-Strike, Zamazenta-Crowned', close: 'also close: lead Rillaboom + Zamazenta-Crowned' });
    expect(view.rows[2]).toMatchObject({ label: brought.join(', '), badge: 'brought' });
    expect(view.rest?.sets).toEqual(['Incineroar, Tornadus, Urshifu-Rapid-Strike, Zamazenta-Crowned']);
    expect(bringView(VGC, request(4, [2], FOUR), { own: 'Ava', foe: 'Ben' }).rows.map(row => row.waiting)).toEqual([null, null, null, null]);
  });

  test('the failure sentence', () => {
    expect(BRING_FAILED).toBe('The list could not be built.');
  });
});

describe('where the bring list is offered', () => {
  const base = { turn: 0, hasLeadResult: true, viewingVariation: false, externalEngine: false };

  test('only on Turn 0 with a lead result, outside a variation, and with the built-in engine', () => {
    expect(bringListAllowed(base)).toBe(true);
    expect(bringListAllowed({ ...base, turn: 1 })).toBe(false);
    expect(bringListAllowed({ ...base, turn: null })).toBe(false);
    expect(bringListAllowed({ ...base, hasLeadResult: false })).toBe(false);
    expect(bringListAllowed({ ...base, viewingVariation: true })).toBe(false);
    expect(bringListAllowed({ ...base, externalEngine: true })).toBe(false);
  });
});
