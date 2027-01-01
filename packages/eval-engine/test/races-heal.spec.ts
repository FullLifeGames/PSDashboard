import { describe, expect, test } from 'vitest';
import type { Battle } from '@pkmn/sim';
import { healProfile, type HealLump } from '../src/score/heal-profile';
import { raceClocks, raceSide, type RaceClocks, type RaceSide } from '../src/score/races';
import { boostedFraction, pairThreat } from '../src/score/threat';
import { matchupTerms } from '../src/eval-function';
import { set } from './move-oracle';
import { battleOf } from './power-oracle';

const SINGLES = 'gen9customgame';
const body = (moves: string[]) => set('Tapu Bulu', moves, { evs: { hp: 252, atk: 252, def: 0, spa: 0, spd: 4, spe: 0 } });
const duel = (moves: string[], foeMoves: string[] = ['splash']) => battleOf(SINGLES, [body(moves)], [set('Snorlax', foeMoves)]);

function healFlagged(battle: Battle) {
  return battle.dex.moves.all().filter(move => move.exists && move.gen <= 9 && !move.isNonstandard && move.flags['heal']);
}

describe('healProfile: a drain move is an attack, not a heal', () => {
  test('the simulator: Horn Leech deals damage and heals half of it, Recover heals half of the max HP and deals none', () => {
    const leech = duel(['hornleech']);
    const user = leech.sides[0].active[0]!;
    const target = leech.sides[1].active[0]!;
    user.sethp(Math.floor(user.maxhp / 4));
    const [userBefore, targetBefore] = [user.hp, target.hp];
    leech.choose('p1', 'move 1');
    leech.choose('p2', 'move 1');
    const dealt = targetBefore - target.hp;
    expect(dealt).toBeGreaterThan(0);
    expect(user.hp - userBefore).toBe(Math.round(dealt / 2));

    const recover = duel(['recover']);
    const healer = recover.sides[0].active[0]!;
    const foe = recover.sides[1].active[0]!;
    healer.sethp(Math.floor(healer.maxhp / 4));
    const [healerBefore, foeBefore] = [healer.hp, foe.hp];
    recover.choose('p1', 'move 1');
    recover.choose('p2', 'move 1');
    expect(foe.hp).toBe(foeBefore);
    expect(healer.hp - healerBefore).toBe(Math.floor(healer.maxhp / 2));
  });

  test('Horn Leech is no healer: no rate, no fuel; Recover keeps its 1/2 and its PP', () => {
    const leech = duel(['hornleech', 'stoneedge']);
    expect(healProfile(leech.sides[0].active[0]!, leech)).toEqual({ rate: 0, absorb: 0 });
    const recover = duel(['hornleech', 'recover']);
    const mon = recover.sides[0].active[0]!;
    const slot = mon.moveSlots.find(entry => entry.id === 'recover')!;
    expect(healProfile(mon, recover)).toEqual({ rate: 0.5, absorb: slot.pp * 0.5 });
  });

  test('every move of the Dex that drains is skipped, every move that heals by a ratio is read at that ratio', () => {
    const battle = duel(['splash']);
    const flagged = healFlagged(battle);
    const drains = flagged.filter(move => move.drain);
    const ratios = flagged.filter(move => move.heal && !move.drain);
    expect(drains.map(move => move.id)).toEqual(expect.arrayContaining(['hornleech', 'gigadrain', 'drainpunch', 'drainingkiss']));
    expect(ratios.map(move => move.id)).toEqual(expect.arrayContaining(['recover', 'roost', 'slackoff', 'softboiled']));
    const read = (id: string): { rate: number; absorb: number } => {
      const test = duel([id]);
      return healProfile(test.sides[0].active[0]!, test);
    };
    for (const move of drains) expect(read(move.id), move.id).toEqual({ rate: 0, absorb: 0 });
    for (const move of ratios) expect(read(move.id).rate, move.id).toBeCloseTo(move.heal![0] / move.heal![1], 12);
  });

  test('the simulator: every drain move of the Dex heals a share of the damage it deals, and no ratio move does', () => {
    const battle = duel(['splash']);
    const dealing = (id: string) => {
      const test = battleOf(SINGLES, [body([id])], [set('Snorlax', ['splash'])]);
      const user = test.sides[0].active[0]!;
      const target = test.sides[1].active[0]!;
      if (id === 'dreameater') target.setStatus('slp');
      user.boosts.accuracy = 6;
      user.sethp(Math.floor(user.maxhp / 4));
      const [userBefore, targetBefore] = [user.hp, target.hp];
      test.choose('p1', 'move 1');
      test.choose('p2', 'move 1');
      return { dealt: targetBefore - target.hp, healed: user.hp - userBefore };
    };
    for (const move of healFlagged(battle).filter(entry => entry.drain)) {
      const { dealt, healed } = dealing(move.id);
      expect(dealt, move.id).toBeGreaterThan(0);
      expect(Math.abs(healed - (dealt * move.drain![0]) / move.drain![1]), move.id).toBeLessThanOrEqual(1);
    }
  });
});

describe('raceClocks: a pinned healer attacks when attacking wins it the race', () => {
  const side = (partial: Partial<RaceSide>): RaceSide =>
    ({ hp: 1, frac: 0, residual: 0, healRate: 0, healAbsorb: 0, ppBudget: 64, ...partial });
  const healer = (partial: Partial<RaceSide> = {}) => side({ frac: 0.45, healRate: 0.5, healAbsorb: 4, ...partial });

  test('a 5% body in front of a 100% healer under 60% pressure: the healer KOs it at once (before: it never attacked)', () => {
    const body = side({ hp: 0.05, frac: 0.6 });
    const clocks = raceClocks(body, healer());
    expect(clocks.turnsB).toBe(1);
    expect(clocks.effFracB).toBe(0.45);
    expect(clocks.turnsA).toBe(5);
  });

  test('the mirror: the clocks follow the sides, not their order', () => {
    const body = side({ hp: 0.05, frac: 0.6 });
    const swapped = raceClocks(healer(), body);
    expect(swapped.turnsA).toBe(1);
    expect(swapped.turnsB).toBe(5);
    expect(swapped.effFracA).toBe(0.45);
  });

  test('a tie in turns is not a loss: the healer attacks and the caller breaks the tie by speed', () => {
    const body = side({ hp: 0.45, frac: 0.6 });
    const clocks = raceClocks(body, healer({ hp: 0.6 }));
    expect(clocks.turnsB).toBe(1);
    expect(clocks.turnsA).toBe(1);
  });

  test('a healer the attack race would lose stays pinned: it never attacks and its held PP realize at the pin efficiency', () => {
    const body = side({ hp: 1, frac: 0.6 });
    const clocks = raceClocks(body, healer({ healAbsorb: 1 }));
    expect(clocks.effFracB).toBe(0);
    expect(clocks.turnsB).toBe(Infinity);
    expect(clocks.turnsA).toBe(Math.ceil((1 + 1 * (0.5 / 0.6)) / 0.6 - 1e-9));
    expect(raceClocks(body, healer({ healAbsorb: 4 })).turnsA).toBe(5);
  });

  test('a healer whose attack cannot land stays pinned (no damaging move)', () => {
    const clocks = raceClocks(side({ hp: 0.05, frac: 0.6 }), healer({ frac: 0 }));
    expect(clocks.turnsB).toBe(Infinity);
    expect(clocks.effFracB).toBe(0);
  });

  test('a body that faints on entry falls to the first hit of a healer, on either seat', () => {
    const fainted = side({ hp: 0, frac: 0.1, healRate: 0.5, healAbsorb: 4 });
    const clocks = raceClocks(fainted, healer({ frac: 0.2 }));
    expect(clocks.turnsB).toBe(1);
    expect(clocks.turnsA).toBeGreaterThan(1);
    expect(clocks.effFracB).toBe(0.2);
    expect(raceClocks(healer({ frac: 0.2 }), fainted).turnsA).toBe(1);
  });

  test('two pinned healers both attack when attacking is not a loss: both clocks read the whole hit', () => {
    const a = healer({ hp: 0.6, frac: 0.6 });
    const b = healer({ hp: 1, frac: 0.55 });
    const clocks = raceClocks(a, b);
    expect(clocks.turnsA).toBeLessThan(Infinity);
    expect(clocks.turnsB).toBeLessThan(Infinity);
    expect(clocks.effFracA).toBe(0.6);
    expect(clocks.effFracB).toBe(0.55);
  });

  test('a healer that loses heals on: the winner needs the hits of its whole healing and its own heals, on either seat', () => {
    const [winner, loser] = [healer({ frac: 0.55, healAbsorb: 3.5 }), healer({ frac: 0.2, healAbsorb: 3.5 })];
    expect(raceClocks(winner, loser).turnsA).toBe(8);
    expect(raceClocks(loser, winner).turnsB).toBe(8);
    expect(raceClocks(winner, loser).turnsB).toBeGreaterThan(8);
  });

  test('a healer that the first hit takes down heals nothing: clock 1', () => {
    expect(raceClocks(healer({ frac: 0.55 }), healer({ hp: 0.5, frac: 0.2 })).turnsA).toBe(1);
  });

  test('a pinned healer falls to the sequence of the simulator, a hit then a heal: n hits take 1 + (n - 1) heals (before: the held PP counted at rate/incoming, 8 turns)', () => {
    const attacker = (frac: number) => side({ hp: 0.05, frac });
    const shoreUp = (partial: Partial<RaceSide> = {}) => side({ hp: 1, frac: 0, healRate: 0.5, healAbsorb: 4, ppBudget: 16, ...partial });
    // 80% hits: the second hit lands on 20% + 50%, so two turns.
    expect(raceClocks(attacker(0.795), shoreUp()).turnsA).toBe(2);
    // 60% hits: net 10% a turn after the first heal, five hits in all, four heals of the eight PP.
    expect(raceClocks(attacker(0.6), shoreUp()).turnsA).toBe(5);
    expect(raceClocks(attacker(1.2), shoreUp()).turnsA).toBe(1);
  });

  test('a pinned healer with too few heal PP for the sequence keeps the held-PP clock', () => {
    expect(raceClocks(side({ hp: 0.05, frac: 0.6 }), side({ hp: 1, frac: 0, healRate: 0.5, healAbsorb: 1, ppBudget: 16 })).turnsA).toBe(4);
  });

  test('nobody pinned: the clocks are the old ones', () => {
    const attacker = side({ frac: 0.3, ppBudget: 16 });
    expect(raceClocks(attacker, side({ healRate: 0.5, healAbsorb: 1 })).turnsA).toBe(7);
    const calm = raceClocks(side({ frac: 0.45 }), healer({ frac: 0.2, ppBudget: 60 }));
    expect(calm.turnsB).toBe(50);
  });
});

describe('raceClocks: a weaker hit never helps the side that hits', () => {
  const asleep = (first: number): HealLump => ({ size: 1, delay: 0, spent: [first, 3] });
  const HEALS: Record<string, Pick<RaceSide, 'healRate' | 'healAbsorb' | 'lump'>> = {
    'no heal': { healRate: 0, healAbsorb: 0 }, 'eight half heals': { healRate: 1 / 2, healAbsorb: 4 }, 'two half heals': { healRate: 1 / 2, healAbsorb: 1 },
    Rest: { healRate: 1 / 3, healAbsorb: 8, lump: asleep(3) }, 'two Rests with a Chesto Berry': { healRate: 1 / 3, healAbsorb: 2, lump: asleep(1) },
    Wish: { healRate: 1 / 2, healAbsorb: 4, lump: { size: 1 / 2, delay: 1, spent: [1, 1] } },
  };
  const heals = Object.keys(HEALS);
  const HITS = Array.from({ length: 25 }, (_, index) => index * 0.05);
  const bodyOf = (hp: number, frac: number, residual: number, heal: string): RaceSide =>
    ({ hp, frac, residual, ...HEALS[heal], ppBudget: 24 });
  const signOf = ({ turnsA, turnsB }: RaceClocks, first: boolean): number => (turnsA === turnsB ? (turnsA === Infinity ? 0 : first ? 1 : -1) : turnsA < turnsB ? 1 : -1);
  const readings = (clocks: RaceClocks, first: boolean) => {
    const [sign, apart] = [signOf(clocks, first), clocks.turnsA === clocks.turnsB ? 0 : Math.abs(clocks.turnsA - clocks.turnsB)];
    return { sign, margin: sign * (6 + Math.min(3, apart)), lead: clocks.effFracA - clocks.effFracB };
  };
  const pairs = heals.flatMap(mine => heals.filter(theirs => mine !== 'no heal' || theirs !== 'no heal').map(theirs => ({ mine, theirs })));

  test.each(pairs)('$mine against $theirs: sign, margin and lead, and the two seats agree', ({ mine, theirs }) => {
    const rises = { sign: 0, margin: 0, lead: 0, seat: 0 };
    for (const hpA of [1, 0.55, 0.2]) for (const hpB of [1, 0.55, 0.2]) for (const back of [0, 0.1, 0.24, 0.35, 0.49, 0.6, 0.9]) for (const [burn, theirBurn] of [[0, 0], [1 / 16, 1 / 8]]) for (const first of [true, false]) {
      let weaker: ReturnType<typeof readings> | null = null;
      for (const hit of HITS) {
        const [a, b] = [bodyOf(hpA, hit, burn, mine), bodyOf(hpB, back, theirBurn, theirs)];
        const [clocks, mirrored] = [raceClocks(a, b), raceClocks(b, a)];
        if (mirrored.turnsA !== clocks.turnsB || mirrored.turnsB !== clocks.turnsA || mirrored.effFracA !== clocks.effFracB) rises.seat++;
        const now = readings(clocks, first);
        for (const key of ['sign', 'margin', 'lead'] as const) if (weaker && now[key] < weaker[key] - 1e-9) rises[key]++;
        weaker = now;
      }
    }
    expect(rises).toEqual({ sign: 0, margin: 0, lead: 0, seat: 0 });
  });
});

describe('the matchup term reads the same races', () => {
  test('a 5% Cobalion at +4 loses the pair to a full-HP Shore Up Palossand (before it won: the Palossand never swung back)', () => {
    const battle = battleOf(SINGLES, [set('Cobalion', ['smartstrike', 'splash'])], [set('Palossand', ['shoreup', 'earthpower'])]);
    const cobalion = battle.sides[0].active[0]!;
    cobalion.boosts.atk = 4;
    cobalion.sethp(Math.floor(cobalion.maxhp * 0.05));
    const played = battleOf(SINGLES, [set('Cobalion', ['smartstrike', 'splash'])], [set('Palossand', ['shoreup', 'earthpower'])]);
    played.sides[0].active[0]!.boosts.atk = 4;
    played.sides[0].active[0]!.sethp(cobalion.hp);
    played.choose('p1', 'move 1');
    played.choose('p2', 'move 2');
    expect(played.sides[0].active[0]!.fainted).toBe(true);
    expect(played.sides[1].active[0]!.fainted).toBe(false);
    expect(matchupTerms(battle).matchup).toBeLessThan(0);
  });

  test('Sinistcha with Matcha Gotcha is no wall: a drain move buys no heal PP, so the +0 Garchomp KOs it as fast as a body with no heal at all (before: 20 turns)', () => {
    const clocksOf = (moves: string[]) => {
      const battle = battleOf(SINGLES, [set('Sinistcha', moves)], [set('Garchomp', ['crunch', 'splash'])]);
      const [sinistcha, garchomp] = [battle.sides[0].active[0]!, battle.sides[1].active[0]!];
      const mine = pairThreat(sinistcha, garchomp, battle);
      const theirs = pairThreat(garchomp, sinistcha, battle);
      return raceClocks(
        raceSide(sinistcha, 1, boostedFraction(mine, sinistcha, garchomp), battle),
        raceSide(garchomp, 1, boostedFraction(theirs, garchomp, sinistcha), battle),
      );
    };
    const drain = clocksOf(['matchagotcha', 'splash']);
    expect(drain.turnsB).toBe(clocksOf(['splash']).turnsB);
    expect(drain.turnsB).toBeLessThan(clocksOf(['recover', 'splash']).turnsB);
    expect(drain.turnsA).toBeLessThan(Infinity);
  });
});
