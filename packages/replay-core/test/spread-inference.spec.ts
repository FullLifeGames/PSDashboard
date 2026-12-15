import './champions-mod';
import { test, expect, describe } from 'vitest';
import { Generations, Pokemon, Move, calculate } from '@smogon/calc';
import { inferSpreads } from '../src/spread-inference';
import { buildSolveContext, observationError, calcPokemon, keyOf, speedStat, spreadFor } from '../src/spreads/fit';
import { toId } from '../src/ids';
import type { SpeedKnowledge, SpeedKnowledgeMap } from '../src/spreads/scarf';
import type { DamageObservation, PokemonEvs } from '../src/types';
import { Battle, TeamValidator, type PokemonSet } from '@pkmn/sim';
import { buildCalcPokemon } from '../src/calc-build';
import { calcGenerationFor } from '../src/calc-gen';
import { evTotal } from '../src/spreads/ev-budget';

const gen = Generations.get(9);

const set = (species: string, moves: string[]): PokemonSet => ({
  name: species, species, item: '', ability: '', moves,
  nature: 'Hardy',
  evs: { hp: 252, atk: 252, def: 0, spa: 0, spd: 4, spe: 0 },
  ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
  level: 50, gender: '',
});

function observe(moveName: string, defEvs: Partial<Record<'hp' | 'def' | 'spd', number>>, defNature: string, lethal = false, roll?: number): DamageObservation {
  const attacker = new Pokemon(gen, 'Landorus-Therian', {
    level: 50, nature: 'Hardy',
    evs: { hp: 252, atk: 252, def: 0, spa: 0, spd: 4, spe: 0 },
  });
  const defender = new Pokemon(gen, 'Uxie', { level: 50, nature: defNature, evs: defEvs });
  const result = calculate(gen, attacker, defender, new Move(gen, moveName));
  const rolls = (Array.isArray(result.damage) ? (result.damage as number[]).flat() : [Number(result.damage)]).map(Number);
  const mid = rolls[roll ?? Math.floor(rolls.length / 2)];
  return {
    attackerSpecies: 'Landorus-Therian',
    defenderSpecies: 'Uxie',
    attackerSide: 'p2',
    moveId: toId(moveName),
    observedFraction: mid / defender.maxHP(),
    lethal,
    attackerBoosts: {}, defenderBoosts: {}, attackerStatus: '',
    screens: [], weather: '',
  };
}

const sets = {
  p1: [set('Uxie', ['Stealth Rock', 'U-turn'])],
  p2: [set('Landorus-Therian', ['U-turn', 'Knock Off'])],
};

describe('damage-consistent spread inference', () => {
  test('recovers a physically bulky defender from its observed damage', () => {
    const observations = [
      observe('U-turn', { hp: 252, def: 252 }, 'Bold'),
      observe('Knock Off', { hp: 252, def: 252 }, 'Bold'),
    ];
    const inferred = inferSpreads(observations, sets, 'gen9customgame');
    const uxie = inferred.get('p1:uxie');
    expect(uxie).toBeTruthy();
    expect(uxie!.evs.hp).toBe(252);
    expect(uxie!.evs.def).toBe(252);
  });

  test('recovers an uninvested defender and skips under-observed mons', () => {
    const observations = [
      observe('U-turn', {}, 'Hardy'),
      observe('Knock Off', {}, 'Hardy'),
    ];
    const inferred = inferSpreads(observations, sets, 'gen9customgame');
    const uxie = inferred.get('p1:uxie');
    expect(uxie).toBeTruthy();
    expect(uxie!.evs.hp).toBeLessThan(252);
    expect(uxie!.evs.def).toBeLessThan(252);
    const ctx = buildSolveContext(observations, sets, 'gen9customgame', []);
    for (const obs of observations) expect(observationError(ctx, obs, 'p1:uxie', uxie!)).toBeLessThan(1e-12);

    const single = inferSpreads([observe('U-turn', {}, 'Hardy')], sets, 'gen9customgame');
    expect(single.get('p1:uxie')).toBeUndefined();
  });

  test('a lethal hit is a lower bound: overkill rungs are not refuted, short rungs are', () => {
    // A knock-out that left 5% is a bound: read as damage it punishes every rung whose weakest roll tops 5%.
    const clean = [observe('U-turn', {}, 'Hardy'), observe('Knock Off', {}, 'Hardy')];
    const lethal: DamageObservation = { ...observe('Knock Off', {}, 'Hardy', true), observedFraction: 0.05 };
    const inferred = inferSpreads([...clean, lethal], sets, 'gen9customgame');
    const uxie = inferred.get('p1:uxie');
    expect(uxie).toBeTruthy();
    expect(uxie!.evs.hp).toBeLessThan(252);
    expect(uxie!.evs.def).toBeLessThan(252);
    const misread = inferSpreads([...clean, { ...lethal, lethal: false }], sets, 'gen9customgame').get('p1:uxie');
    expect(misread === undefined || misread.evs.hp > 0 || misread.evs.def > 0).toBe(true);
    const ctx = buildSolveContext([...clean, lethal], sets, 'gen9customgame', []);
    const uninvested = { nature: 'Hardy', evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 } };
    const bulky = { nature: 'Bold', evs: { hp: 252, atk: 0, def: 252, spa: 0, spd: 0, spe: 0 } };
    expect(observationError(ctx, lethal, 'p1:uxie', uninvested)).toBe(0);
    expect(observationError(ctx, lethal, 'p1:uxie', bulky)).toBe(0);
    const midLeft = { ...lethal, observedFraction: clean[1].observedFraction };
    expect(observationError(ctx, midLeft, 'p1:uxie', uninvested)).toBe(0);
    expect(observationError(ctx, midLeft, 'p1:uxie', bulky)).toBeGreaterThan(0);
  });

  test('solving bulk preserves Speed and nature but never exceeds the EV budget', () => {
    // The legal budget (508) binds: with 252 HP and 252 Spe kept, the unmeasured 252 SpA yields first.
    const timidSets = {
      p1: [{
        ...set('Uxie', ['Stealth Rock', 'U-turn']),
        nature: 'Timid',
        evs: { hp: 0, atk: 0, def: 0, spa: 252, spd: 0, spe: 252 },
      }],
      p2: [set('Landorus-Therian', ['U-turn', 'Knock Off'])],
    };
    const observations = [
      observe('U-turn', { hp: 252 }, 'Hardy'),
      observe('Knock Off', { hp: 252 }, 'Hardy'),
    ];
    const uxie = inferSpreads(observations, timidSets, 'gen9customgame').get('p1:uxie');
    expect(uxie).toBeTruthy();
    expect(uxie!.evs.hp).toBe(252);
    expect(uxie!.evs.spe).toBe(252);
    expect(uxie!.nature).toBe('Timid');
    const total = Object.values(uxie!.evs).reduce((sum, value) => sum + value, 0);
    expect(total).toBeLessThanOrEqual(508);
    expect(uxie!.evs.spa).toBeLessThanOrEqual(4);
  });

  test('an incomplete winner is topped up in unmeasured non-Speed stats', () => {
    const emptyPriorSets = {
      p1: [{ ...set('Uxie', ['Stealth Rock', 'U-turn']), evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 } }],
      p2: [set('Landorus-Therian', ['U-turn', 'Knock Off'])],
    };
    const observations = [
      observe('U-turn', { hp: 252 }, 'Hardy'),
      observe('Knock Off', { hp: 252 }, 'Hardy'),
    ];
    const uxie = inferSpreads(observations, emptyPriorSets, 'gen9customgame').get('p1:uxie');
    expect(uxie).toBeTruthy();
    expect(uxie!.evs.hp).toBe(252);
    expect(uxie!.evs.atk).toBe(252);
    expect(uxie!.evs.spe).toBe(0);
    const total = Object.values(uxie!.evs).reduce((sum, value) => sum + value, 0);
    expect(total).toBeLessThanOrEqual(508);
    expect(total).toBeGreaterThanOrEqual(500);
  });

  test('Champions formats use the 32-per-stat / 66-total budget', () => {
    const observations = [
      observe('U-turn', { hp: 252 }, 'Hardy'),
      observe('Knock Off', { hp: 252 }, 'Hardy'),
    ];
    const uxie = inferSpreads(observations, sets, 'gen9championsvgc2026regma').get('p1:uxie');
    expect(uxie).toBeTruthy();
    for (const value of Object.values(uxie!.evs)) expect(value).toBeLessThanOrEqual(32);
    const total = Object.values(uxie!.evs).reduce((sum, value) => sum + value, 0);
    expect(total).toBeLessThanOrEqual(66);
  });
});

describe('a revealed nature stays: the ladder offers no rung that claims another', () => {
  const bold = [
    observe('U-turn', { hp: 252, def: 252 }, 'Bold', false, 0),
    observe('Knock Off', { hp: 252, def: 252 }, 'Bold', false, 0),
  ];
  const adamantUxie = (nature: string) => ({
    p1: [{ ...set('Uxie', ['Stealth Rock', 'U-turn']), nature }],
    p2: sets.p2,
  });
  const revealed = (nature: string): SpeedKnowledgeMap => new Map([['p1:uxie', {
    itemKnown: false, scarfRuledOut: false, spreadKnown: false, spreads: [], nature,
  }]]);

  test.each(['gen9customgame', 'gen9doublescustomgame'])('the damage that asks for Bold bulk fits as Adamant when the sheet said Adamant (%s)', formatid => {
    const free = inferSpreads(bold, adamantUxie('Adamant'), formatid).get('p1:uxie');
    expect(free).toMatchObject({ nature: 'Bold', evs: { hp: 252, def: 252 } });
    const kept = inferSpreads(bold, adamantUxie('Adamant'), formatid, [], revealed('Adamant')).get('p1:uxie');
    expect(kept).toMatchObject({ nature: 'Adamant', evs: { hp: 252, def: 252 } });
  });

  test('the revealed nature is the one the rungs inherit, whichever nature the prior set carries', () => {
    const kept = inferSpreads(bold, adamantUxie('Hardy'), 'gen9customgame', [], revealed('Adamant')).get('p1:uxie');
    expect(kept?.nature).toBe('Adamant');
  });
});

describe('speed-order constraints', () => {
  const speedSet = (species: string, spe: number, item = ''): PokemonSet => ({
    name: species, species, item, ability: '', moves: ['Protect'],
    nature: 'Hardy',
    evs: { hp: 0, atk: 0, def: 0, spa: 252, spd: 4, spe },
    ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
    level: 100, gender: '',
  });
  const order = { firstSide: 'p1' as const, firstSpecies: 'Noivern', secondSide: 'p2' as const, secondSpecies: 'Iron Valiant', turn: 5 };

  test('a proven move order forces the spread to reproduce it (GPL Noivern)', () => {
    // Noivern 0 Spe (base 123: 282) against Iron Valiant 252 Spe (base 116: 369).
    const sets = { p1: [speedSet('Noivern', 0)], p2: [speedSet('Iron Valiant', 252)] };
    const solved = inferSpreads([], sets, 'gen9', [order]);
    const noivern = solved.get('p1:noivern');
    expect(noivern).toBeTruthy();
    const noivernSpe = new Pokemon(gen, 'Noivern', {
      level: 100, nature: noivern!.nature, evs: noivern!.evs,
    }).stats.spe;
    const valiant = solved.get('p2:ironvaliant');
    const valiantSpe = new Pokemon(gen, 'Iron Valiant', {
      level: 100, nature: valiant?.nature ?? 'Hardy', evs: valiant?.evs ?? sets.p2[0].evs,
    }).stats.spe;
    expect(noivernSpe).toBeGreaterThanOrEqual(valiantSpe);
  });

  test('a Scarf on the built set satisfies the order without Speed EVs', () => {
    const sets = { p1: [speedSet('Noivern', 0, 'Choice Scarf')], p2: [speedSet('Iron Valiant', 252)] };
    const solved = inferSpreads([], sets, 'gen9', [order]);
    // 282 × 1.5 = 423 ≥ 369: the prior already reproduces the order.
    expect(solved.get('p1:noivern')!.evs.spe).toBe(0);
  });

  test('the slower mon can also be the constrained one', () => {
    const sets = { p1: [speedSet('Noivern', 0)], p2: [speedSet('Iron Valiant', 252)] };
    const flipped = { firstSide: 'p1' as const, firstSpecies: 'Noivern', secondSide: 'p2' as const, secondSpecies: 'Iron Valiant', turn: 3 };
    const solved = inferSpreads([], sets, 'gen9', [flipped]);
    const valiant = solved.get('p2:ironvaliant');
    expect(valiant).toBeTruthy();
  });

  const usage = (entries: [string, number, number][]) =>
    entries.map(([nature, spe, probability]) => ({ nature, probability, evs: { hp: 0, atk: 0, def: 0, spa: 252, spd: 4, spe } }));
  const knowledge = (entries: [string, Partial<SpeedKnowledge>][]): Map<string, SpeedKnowledge> => new Map(entries.map(([key, value]) => [key, {
    itemKnown: false, scarfRuledOut: false, spreadKnown: false, spreads: [], ...value,
  }]));
  const speOf = (species: string, candidate: { nature: string; evs: PokemonEvs } | undefined, fallback: PokemonSet) =>
    new Pokemon(gen, species, { level: 100, nature: candidate?.nature ?? fallback.nature, evs: candidate?.evs ?? fallback.evs }).stats.spe;
  const magOrder = { firstSide: 'p1' as const, firstSpecies: 'Magnezone', secondSide: 'p2' as const, secondSpecies: 'Garchomp', turn: 72 };
  const tuskOrder = { firstSide: 'p1' as const, firstSpecies: 'Gholdengo', secondSide: 'p2' as const, secondSpecies: 'Great Tusk', turn: 6 };
  const jolly = (set: PokemonSet): PokemonSet => ({ ...set, nature: 'Jolly' });

  test('a mover that cannot reach the order at full Speed holds a Choice Scarf (573756 Magnezone)', () => {
    // Magnezone (240 at most) before a Jolly 252 Garchomp (333).
    const sets = { p1: [{ ...speedSet('Magnezone', 0), moves: ['Flash Cannon'] }], p2: [jolly(speedSet('Garchomp', 252))] };
    const solved = inferSpreads([], sets, 'gen8', [magOrder], knowledge([
      ['p1:magnezone', { spreads: usage([['Timid', 252, 0.44], ['Bold', 176, 0.1]]) }],
      ['p2:garchomp', { spreads: usage([['Jolly', 252, 0.5], ['Adamant', 252, 0.3], ['Careful', 16, 0.1]]) }],
    ]));
    const magnezone = solved.get('p1:magnezone')!;
    expect(magnezone.item).toBe('Choice Scarf');
    expect(magnezone.itemReason).toBe('moved-first');
    // Neutral 252 with the Scarf (328) stays under 333: the plus nature carries the order.
    expect(magnezone.nature).toBe('Timid');
    expect(magnezone.evs.spe).toBe(252);
    expect(speOf('Garchomp', solved.get('p2:garchomp'), sets.p2[0])).toBe(333);
  });

  test('a species that never invests in Speed gets no Scarf (Ho-Oh)', () => {
    const sets = { p1: [speedSet('Ho-Oh', 0)], p2: [speedSet('Koraidon', 252)] };
    const hoOhOrder = { firstSide: 'p1' as const, firstSpecies: 'Ho-Oh', secondSide: 'p2' as const, secondSpecies: 'Koraidon', turn: 3 };
    const solved = inferSpreads([], sets, 'gen9', [hoOhOrder], knowledge([
      ['p1:hooh', { spreads: usage([['Impish', 0, 0.6], ['Careful', 8, 0.3]]) }],
      ['p2:koraidon', { spreads: usage([['Jolly', 252, 0.9]]) }],
    ]));
    expect(solved.get('p1:hooh')?.item).toBeUndefined();
  });

  test('an opponent with a common slow spread makes the order reachable: no Scarf', () => {
    // Gholdengo (293 at most) before a Great Tusk whose usage splits into a 252-Spe sweeper and a 0-Spe wall (210).
    const sets = { p1: [speedSet('Gholdengo', 0)], p2: [speedSet('Great Tusk', 252)] };
    const solved = inferSpreads([], sets, 'gen9', [tuskOrder], knowledge([
      ['p1:gholdengo', { spreads: usage([['Timid', 252, 0.6]]) }],
      ['p2:greattusk', { spreads: usage([['Jolly', 252, 0.5], ['Impish', 0, 0.4]]) }],
    ]));
    expect(solved.get('p1:gholdengo')?.item).toBeUndefined();
  });

  test('a confident fast guess counts like knowledge (camp rule)', () => {
    const sets = { p1: [speedSet('Gholdengo', 0)], p2: [speedSet('Great Tusk', 252)] };
    const solved = inferSpreads([], sets, 'gen9', [tuskOrder], knowledge([
      ['p1:gholdengo', { spreads: usage([['Timid', 252, 0.6]]) }],
      ['p2:greattusk', { spreads: usage([['Jolly', 252, 0.9], ['Impish', 0, 0.06]]) }],
    ]));
    expect(solved.get('p1:gholdengo')?.item).toBe('Choice Scarf');
  });

  test('a known opponent spread beats the usage floor', () => {
    const sets = { p1: [speedSet('Gholdengo', 0)], p2: [jolly(speedSet('Great Tusk', 252))] };
    const solved = inferSpreads([], sets, 'gen9', [tuskOrder], knowledge([
      ['p1:gholdengo', { spreads: usage([['Timid', 252, 0.6]]) }],
      ['p2:greattusk', { spreadKnown: true, spreads: usage([['Jolly', 252, 0.5], ['Impish', 0, 0.4]]) }],
    ]));
    expect(solved.get('p1:gholdengo')?.item).toBe('Choice Scarf');
  });

  test('a known mover spread caps its top speed: no Scarf on 0 Speed EVs', () => {
    const sets = { p1: [speedSet('Magnezone', 0)], p2: [speedSet('Garchomp', 252)] };
    const solved = inferSpreads([], sets, 'gen8', [magOrder], knowledge([
      ['p1:magnezone', { spreadKnown: true }],
      ['p2:garchomp', { spreads: usage([['Jolly', 252, 0.9]]) }],
    ]));
    expect(solved.get('p1:magnezone')?.item).toBeUndefined();
  });

  test('a guessed Scarf the order contradicts is dropped (Kyogre)', () => {
    // Koraidon (405 at most) before a Kyogre with a guessed Scarf: 306 × 1.5 = 459.
    const sets = { p1: [speedSet('Koraidon', 252)], p2: [speedSet('Kyogre', 252, 'Choice Scarf')] };
    const kyogreOrder = { firstSide: 'p1' as const, firstSpecies: 'Koraidon', secondSide: 'p2' as const, secondSpecies: 'Kyogre', turn: 4 };
    const solved = inferSpreads([], sets, 'gen9', [kyogreOrder], knowledge([
      ['p1:koraidon', { spreads: usage([['Jolly', 252, 0.9]]) }],
      ['p2:kyogre', { spreads: usage([['Timid', 252, 0.5], ['Modest', 0, 0.3]]) }],
    ]));
    const kyogre = solved.get('p2:kyogre')!;
    expect(kyogre.item).toBe('');
    expect(kyogre.itemReason).toBe('moved-second');
  });

  test('known items and ruled-out Scarfs are never touched', () => {
    const sets = { p1: [speedSet('Magnezone', 0)], p2: [speedSet('Garchomp', 252)] };
    for (const known of [{ itemKnown: true }, { scarfRuledOut: true }]) {
      const solved = inferSpreads([], sets, 'gen8', [magOrder], knowledge([
        ['p1:magnezone', { ...known, spreads: usage([['Timid', 252, 0.44]]) }],
        ['p2:garchomp', { spreads: usage([['Jolly', 252, 0.9]]) }],
      ]));
      expect(solved.get('p1:magnezone')?.item).toBeUndefined();
    }
  });

  test('without knowledge the solver behaves as before', () => {
    const sets = { p1: [speedSet('Noivern', 0)], p2: [speedSet('Iron Valiant', 252)] };
    const solved = inferSpreads([], sets, 'gen9', [order]);
    expect(solved.get('p1:noivern')?.item).toBeUndefined();
  });
});

describe('goodness-of-fit forfeit', () => {
  test('contradictory observations keep the prior instead of a least-bad spread', () => {
    const contradictory = ['0.10', '0.60'].map(fraction => ({
      attackerSpecies: 'Landorus-Therian',
      defenderSpecies: 'Uxie',
      attackerSide: 'p2' as const,
      moveId: 'knockoff',
      observedFraction: Number(fraction),
      lethal: false,
      attackerBoosts: {}, defenderBoosts: {}, attackerStatus: '',
      screens: [], weather: '',
    }));
    const solved = inferSpreads(contradictory, sets, 'gen9');
    expect(solved.has('p1:uxie')).toBe(false);
    expect(solved.has('p2:landorustherian')).toBe(false);
  });

  test('a typeless HP observation is fitted with the set\'s resolved type', () => {
    // The protocol only records "hiddenpower"; the builder puts the typed variant into the set; the fit must use it.
    const gen7 = Generations.get(7);
    const attacker = new Pokemon(gen7, 'Manectric', {
      level: 50, nature: 'Hardy',
      evs: { hp: 252, atk: 252, def: 0, spa: 0, spd: 4, spe: 0 },
    });
    const trueDefender = new Pokemon(gen7, 'Landorus-Therian', {
      level: 50, nature: 'Calm', evs: { hp: 252, spd: 252 },
    });
    const result = calculate(gen7, attacker, trueDefender, new Move(gen7, 'Hidden Power Ice'));
    const rolls = (Array.isArray(result.damage) ? (result.damage as number[]).flat() : [Number(result.damage)]).map(Number);
    const mid = rolls[Math.floor(rolls.length / 2)];
    const hpObservation: DamageObservation = {
      attackerSpecies: 'Manectric', defenderSpecies: 'Landorus-Therian',
      attackerSide: 'p1', moveId: 'hiddenpower',
      observedFraction: mid / trueDefender.maxHP(),
      lethal: false,
      attackerBoosts: {}, defenderBoosts: {}, attackerStatus: '', screens: [], weather: '',
    };
    const typedSets = {
      p1: [set('Manectric', ['Hidden Power Ice', 'Thunderbolt'])],
      p2: [set('Landorus-Therian', ['Earthquake', 'U-turn'])],
    };
    const inferred = inferSpreads([hpObservation, hpObservation], typedSets, 'gen7customgame');
    const lando = inferred.get('p2:landorustherian');
    expect(lando).toBeTruthy();
    expect(lando!.evs.hp).toBe(252);
    expect(lando!.evs.spd).toBe(252);
  });
});

describe('evidence that cannot measure keeps the prior', () => {
  type Side = { species: string; side: 'p1' | 'p2'; nature: string; evs: PokemonSet['evs']; item?: string };
  const mon = (species: string, side: 'p1' | 'p2', nature: string, evs: PokemonSet['evs'], item = ''): Side => ({ species, side, nature, evs, item });
  const asSet = (m: Side, moves: string[]): PokemonSet => ({
    name: m.species, species: m.species, item: m.item ?? '', ability: '', moves,
    nature: m.nature, evs: m.evs,
    ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
    level: 100, gender: '',
  });
  function hit(attacker: Side, defender: Side, moveName: string, lethal = false): DamageObservation {
    const a = new Pokemon(gen, attacker.species, { level: 100, nature: attacker.nature, evs: attacker.evs, item: attacker.item || undefined });
    const d = new Pokemon(gen, defender.species, { level: 100, nature: defender.nature, evs: defender.evs });
    const result = calculate(gen, a, d, new Move(gen, moveName));
    const rolls = (Array.isArray(result.damage) ? (result.damage as number[]).flat() : [Number(result.damage)]).map(Number);
    const mid = rolls[Math.floor(rolls.length / 2)];
    return {
      attackerSpecies: attacker.species, defenderSpecies: defender.species, attackerSide: attacker.side,
      moveId: toId(moveName), observedFraction: mid / d.maxHP(), lethal,
      attackerBoosts: {}, defenderBoosts: {}, attackerStatus: '', screens: [], weather: '',
    };
  }
  const offensive = { hp: 0, atk: 252, def: 0, spa: 0, spd: 4, spe: 252 };
  const bulky = { hp: 252, atk: 0, def: 0, spa: 0, spd: 252, spe: 4 };

  for (const formatid of ['gen9ou', 'gen9doublesou']) {
    test(`knock-outs alone keep the prior's offense investment (${formatid})`, () => {
      const garchomp = mon('Garchomp', 'p2', 'Jolly', offensive);
      const magnezone = mon('Magnezone', 'p1', 'Modest', { hp: 0, atk: 0, def: 4, spa: 252, spd: 0, spe: 252 }, 'Choice Specs');
      const clefable = mon('Clefable', 'p1', 'Bold', { hp: 252, atk: 0, def: 252, spa: 0, spd: 4, spe: 0 });
      const sets = {
        p1: [asSet(magnezone, ['Flash Cannon']), asSet(clefable, ['Moonblast'])],
        p2: [asSet(garchomp, ['Earthquake', 'Swords Dance'])],
      };
      const observations = [
        { ...hit(garchomp, clefable, 'Earthquake'), observedFraction: 0.3, lethal: true },
        { ...hit(garchomp, magnezone, 'Earthquake'), observedFraction: 0.5, lethal: true },
        hit(magnezone, { ...garchomp, evs: bulky }, 'Flash Cannon'),
      ];
      const solved = inferSpreads(observations, sets, formatid).get('p2:garchomp');
      const evs = solved?.evs ?? sets.p2[0].evs;
      expect(evs.atk).toBe(252);
      const measured = [
        hit({ ...garchomp, evs: bulky }, clefable, 'Earthquake'),
        hit({ ...garchomp, evs: bulky }, magnezone, 'Earthquake'),
        hit(magnezone, { ...garchomp, evs: bulky }, 'Flash Cannon'),
      ];
      const weak = inferSpreads(measured, sets, formatid).get('p2:garchomp');
      expect(weak?.evs.atk).toBeLessThanOrEqual(4);
      expect(weak?.evs.spe).toBe(252);
    });
  }

  for (const [formatid, room] of [['gen9ou', false], ['gen9doublesou', false], ['gen9ou', true], ['gen9doublesou', true]] as const) {
    test(`a move order no Speed can repair gets a Scarf after every legal Speed (${formatid}${room ? ', Trick Room, the later mover' : ''})`, () => {
      // Toxapex's fastest Speed (185) stays under Garchomp's slowest legal one (216): no spread explains the order.
      const garchomp = mon('Garchomp', 'p2', 'Jolly', offensive);
      const toxapex = mon('Toxapex', 'p1', 'Bold', { hp: 252, atk: 0, def: 252, spa: 0, spd: 4, spe: 0 });
      const clefable = mon('Clefable', 'p1', 'Bold', { hp: 252, atk: 0, def: 252, spa: 0, spd: 4, spe: 0 });
      const magnezone = mon('Magnezone', 'p1', 'Modest', { hp: 0, atk: 0, def: 4, spa: 252, spd: 0, spe: 252 }, 'Choice Specs');
      const sets = {
        p1: [asSet(toxapex, ['Scald']), asSet(clefable, ['Moonblast']), asSet(magnezone, ['Flash Cannon'])],
        p2: [asSet(garchomp, ['Earthquake'])],
      };
      const order = room
        ? { firstSide: 'p2' as const, firstSpecies: 'Garchomp', secondSide: 'p1' as const, secondSpecies: 'Toxapex', turn: 4, trickRoom: true as const }
        : { firstSide: 'p1' as const, firstSpecies: 'Toxapex', secondSide: 'p2' as const, secondSpecies: 'Garchomp', turn: 4 };
      const observations = [
        hit(clefable, { ...garchomp, evs: bulky }, 'Moonblast'),
        hit(clefable, { ...garchomp, evs: bulky }, 'Moonblast'),
        hit(magnezone, { ...garchomp, evs: bulky }, 'Flash Cannon'),
        hit(magnezone, { ...garchomp, evs: bulky }, 'Flash Cannon'),
      ];
      const solved = inferSpreads(observations, sets, formatid, [order]);
      const speedOf = (side: 'p1' | 'p2', set: PokemonSet) => {
        const spread = solved.get(`${side}:${toId(set.species)}`) ?? set;
        return new Pokemon(gen, set.species, { level: 100, nature: spread.nature, evs: spread.evs }).stats.spe;
      };
      expect(solved.get('p1:toxapex')?.item).toBe('Choice Scarf');
      expect(solved.get('p1:toxapex')?.itemReason).toBe(room ? 'moved-second-room' : 'moved-first');
      expect(speedOf('p1', sets.p1[0]) * 1.5).toBeGreaterThan(speedOf('p2', sets.p2[0]));
      const free = inferSpreads(observations, sets, formatid, []).get('p2:garchomp');
      expect(free?.evs.spe ?? 252).toBe(252);
      expect(solved.get('p2:garchomp')?.evs.spe ?? 252).toBeLessThan(free?.evs.spe ?? 252);
    });
  }

  test('a move order the prior already satisfies keeps the prior Speed and nature', () => {
    const garchomp = mon('Garchomp', 'p2', 'Jolly', offensive);
    const clefable = mon('Clefable', 'p1', 'Bold', { hp: 252, atk: 0, def: 252, spa: 0, spd: 4, spe: 0 });
    const magnezone = mon('Magnezone', 'p1', 'Modest', { hp: 0, atk: 0, def: 4, spa: 252, spd: 0, spe: 252 }, 'Choice Specs');
    const sets = {
      p1: [asSet(clefable, ['Moonblast']), asSet(magnezone, ['Flash Cannon'])],
      p2: [asSet(garchomp, ['Earthquake', 'Swords Dance'])],
    };
    const order = { firstSide: 'p2' as const, firstSpecies: 'Garchomp', secondSide: 'p1' as const, secondSpecies: 'Clefable', turn: 70 };
    const bulkyFast = { hp: 252, atk: 252, def: 0, spa: 0, spd: 0, spe: 4 };
    const observations = [
      { ...hit(garchomp, clefable, 'Earthquake'), observedFraction: 0.6, lethal: true },
      hit(clefable, { ...garchomp, evs: bulkyFast }, 'Moonblast'),
      hit(magnezone, { ...garchomp, evs: bulkyFast }, 'Flash Cannon'),
      hit(magnezone, { ...garchomp, evs: bulkyFast }, 'Flash Cannon'),
    ];
    const solved = inferSpreads(observations, sets, 'gen9ou', [order]).get('p2:garchomp');
    expect(solved?.evs.spe).toBe(252);
    expect(solved?.nature).toBe('Jolly');
    const free = inferSpreads(observations, sets, 'gen9ou', []).get('p2:garchomp');
    expect(free?.evs.spe ?? 252).toBe(252);
    expect(free?.nature ?? 'Jolly').toBe('Jolly');
  });

  test("the log's max HP fixes the HP EVs, and Speed outlasts a knock-out-only offense (573756 Garchomp)", () => {
    // 409/409 is 208 HP EVs for Garchomp; the 252-HP rung (420 HP) contradicts the log.
    const truth = { hp: 208, atk: 48, def: 0, spa: 0, spd: 0, spe: 252 };
    const garchomp = mon('Garchomp', 'p2', 'Jolly', offensive);
    const clefable = mon('Clefable', 'p1', 'Bold', { hp: 252, atk: 0, def: 252, spa: 0, spd: 4, spe: 0 });
    const magnezone = mon('Magnezone', 'p1', 'Modest', { hp: 0, atk: 0, def: 4, spa: 252, spd: 0, spe: 252 }, 'Choice Specs');
    const sets = {
      p1: [asSet(clefable, ['Moonblast']), asSet(magnezone, ['Flash Cannon'])],
      p2: [asSet(garchomp, ['Earthquake', 'Swords Dance'])],
    };
    const order = { firstSide: 'p2' as const, firstSpecies: 'Garchomp', secondSide: 'p1' as const, secondSpecies: 'Clefable', turn: 70 };
    // The top roll of the 48-Atk truth on this Clefable is about 37%.
    const observations = [
      { ...hit(garchomp, clefable, 'Earthquake'), observedFraction: 0.3, lethal: true },
      hit(clefable, { ...garchomp, evs: truth }, 'Moonblast'),
      hit(magnezone, { ...garchomp, evs: truth }, 'Flash Cannon'),
    ];
    const maxHp = new Map([['p2:garchomp', { maxhp: 409, level: 100 }]]);
    const solved = inferSpreads(observations, sets, 'gen9ou', [order], new Map(), maxHp).get('p2:garchomp');
    expect(solved?.evs).toEqual(truth);
    expect(solved?.nature).toBe('Jolly');
    const alone = inferSpreads([], sets, 'gen9ou', [], new Map(), maxHp).get('p2:garchomp');
    expect(alone?.evs.hp).toBe(208);
    expect(alone?.evs.spe).toBe(252);
    expect(Object.values(alone?.evs ?? {}).reduce((sum, value) => sum + value, 0)).toBeLessThanOrEqual(508);
    expect(inferSpreads([], sets, 'gen9ou', [], new Map(), new Map()).get('p2:garchomp')).toBeUndefined();
  });

  test('a bulk rung the budget cannot express beside the kept stats is not offered (no nature-only bulk)', () => {
    const garchomp = mon('Garchomp', 'p2', 'Jolly', offensive);
    const clefable = mon('Clefable', 'p1', 'Bold', { hp: 252, atk: 0, def: 252, spa: 0, spd: 4, spe: 0 });
    const magnezone = mon('Magnezone', 'p1', 'Modest', { hp: 0, atk: 0, def: 4, spa: 252, spd: 0, spe: 252 }, 'Choice Specs');
    const sets = {
      p1: [asSet(clefable, ['Moonblast']), asSet(magnezone, ['Flash Cannon'])],
      p2: [asSet(garchomp, ['Earthquake'])],
    };
    const order = { firstSide: 'p2' as const, firstSpecies: 'Garchomp', secondSide: 'p1' as const, secondSpecies: 'Clefable', turn: 70 };
    const specialWall = { hp: 252, atk: 0, def: 0, spa: 0, spd: 252, spe: 4 };
    const observations = [
      { ...hit(garchomp, clefable, 'Earthquake'), observedFraction: 0.6, lethal: true },
      hit(clefable, { ...garchomp, evs: specialWall, nature: 'Calm' }, 'Moonblast'),
      hit(clefable, { ...garchomp, evs: specialWall, nature: 'Calm' }, 'Moonblast'),
      hit(magnezone, { ...garchomp, evs: specialWall, nature: 'Calm' }, 'Flash Cannon'),
    ];
    const solved = inferSpreads(observations, sets, 'gen9ou', [order]).get('p2:garchomp');
    expect(solved?.nature ?? 'Jolly').toBe('Jolly');
    expect(solved?.evs.spe ?? 252).toBe(252);
    expect(solved?.evs.atk ?? 252).toBe(252);
  });

  test('a fixed HP is never shaved for a bulk rung the damage lines ask for', () => {
    const truth = { hp: 208, atk: 0, def: 0, spa: 0, spd: 252, spe: 48 };
    const garchomp = mon('Garchomp', 'p2', 'Jolly', { ...offensive, spe: 48 });
    const clefable = mon('Clefable', 'p1', 'Bold', { hp: 252, atk: 0, def: 252, spa: 0, spd: 4, spe: 0 });
    const magnezone = mon('Magnezone', 'p1', 'Modest', { hp: 0, atk: 0, def: 4, spa: 252, spd: 0, spe: 252 }, 'Choice Specs');
    const sets = {
      p1: [asSet(clefable, ['Moonblast']), asSet(magnezone, ['Flash Cannon'])],
      p2: [asSet(garchomp, ['Earthquake'])],
    };
    const observations = [
      hit(clefable, { ...garchomp, evs: truth }, 'Moonblast'),
      hit(clefable, { ...garchomp, evs: truth }, 'Moonblast'),
      hit(magnezone, { ...garchomp, evs: truth }, 'Flash Cannon'),
      hit(magnezone, { ...garchomp, evs: truth }, 'Flash Cannon'),
    ];
    const maxHp = new Map([['p2:garchomp', { maxhp: 409, level: 100 }]]);
    const solved = inferSpreads(observations, sets, 'gen9ou', [], new Map(), maxHp).get('p2:garchomp');
    expect(solved?.evs.hp).toBe(208);
    expect(solved?.evs.spd).toBe(252);
    expect(Object.values(solved?.evs ?? {}).reduce((sum, value) => sum + value, 0)).toBeLessThanOrEqual(508);
    const fast = { p1: sets.p1, p2: [asSet(mon('Garchomp', 'p2', 'Jolly', offensive), ['Earthquake'])] };
    const kept = inferSpreads(observations, fast, 'gen9ou', [], new Map(), maxHp).get('p2:garchomp');
    expect(kept?.evs.hp).toBe(208);
    expect(kept?.evs.spe).toBe(252);
    expect(Object.values(kept?.evs ?? {}).reduce((sum, value) => sum + value, 0)).toBeLessThanOrEqual(508);
  });
});

const FORMATS = [{ formatid: 'gen1ou', num: 1 }, { formatid: 'gen2ou', num: 2 }];
const ZERO: PokemonEvs = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };

type Sheet = Pick<PokemonSet, 'species' | 'moves'> & { evs?: PokemonEvs };
const setOf = (sheet: Sheet): PokemonSet => ({
  name: sheet.species, species: sheet.species, item: '', ability: '', moves: sheet.moves, nature: '', evs: sheet.evs as PokemonEvs,
  ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, level: 100, gender: '',
});

function simBody(formatid: string, set: PokemonSet) {
  const played = JSON.parse(JSON.stringify(set)) as PokemonSet;
  new TeamValidator(formatid).validateSet(played, {});
  const battle = new Battle({
    formatid: formatid as never, seed: [1, 2, 3, 4], p1: { team: [played] }, p2: { team: [{ species: 'Snorlax', moves: ['tackle'] } as PokemonSet] },
  } as never);
  const mon = battle.p1.pokemon[0];
  return { stats: mon.storedStats, maxHp: mon.maxhp, evs: played.evs };
}

const STATS = ['atk', 'def', 'spa', 'spd', 'spe'] as const;
const hitBy = (attackerSpecies: string, defenderSpecies: string, moveId: string, observedFraction: number): DamageObservation => ({
  attackerSpecies, defenderSpecies, attackerSide: 'p1', moveId, observedFraction, lethal: false,
  attackerBoosts: {}, defenderBoosts: {}, attackerStatus: '', screens: [], weather: '',
});

for (const { formatid, num } of FORMATS) {
  const starmie = (evs?: PokemonEvs) => setOf({ species: 'Starmie', moves: ['Psychic'], evs });
  const snorlax = (evs?: PokemonEvs) => setOf({ species: 'Snorlax', moves: ['Body Slam'], evs });

  describe(`Gen ${num} bodies equal the simulator's (${formatid}, singles only)`, () => {
    test('a set without EVs starts from the EVs the server gives, not from zero', () => {
      const sets = { p1: [starmie()], p2: [snorlax()] };
      const ctx = buildSolveContext([], sets, formatid, []);
      const oracle = simBody(formatid, sets.p1[0]);
      expect(oracle.evs.atk).toBeGreaterThan(0);
      const body = calcPokemon(ctx, 'p1', 'Starmie', spreadFor(ctx, 'p1', 'Starmie'));
      expect(body.maxHP()).toBe(oracle.maxHp);
      for (const stat of STATS) expect(body.stats[stat], stat).toBe(oracle.stats[stat]);
    });

    test('Special Attack apart from Special Defense reads as the server plays it: one Special', () => {
      // Gen 1's validator copies Special Attack to Special Defense and Gen 2's refuses the set: the oracle is the copy.
      const apart = { ...ZERO, hp: 252, spa: 252, spd: 0 };
      const sets = { p1: [starmie(apart)], p2: [snorlax()] };
      const ctx = buildSolveContext([], sets, formatid, []);
      const oracle = simBody(formatid, starmie({ ...apart, spd: apart.spa }));
      const spread = spreadFor(ctx, 'p1', 'Starmie');
      const body = calcPokemon(ctx, 'p1', 'Starmie', spread);
      expect(body.maxHP()).toBe(oracle.maxHp);
      for (const stat of STATS) expect(body.stats[stat], stat).toBe(oracle.stats[stat]);
      expect(speedStat(ctx, 'p1', 'Starmie', spread)).toBe(oracle.stats.spe);
    });
  });

  describe(`a spread with Special Attack not equal to Special Defense is not skipped (${formatid})`, () => {
    const sets = { p1: [starmie({ ...ZERO, hp: 252, spa: 252, spd: 252 })], p2: [snorlax({ ...ZERO, hp: 252, def: 252, spa: 252, spd: 252 })] };
    const ctx = buildSolveContext([], sets, formatid, []);
    const trueFraction = (() => {
      const gen = calcGenerationFor(num);
      const make = (species: string) => buildCalcPokemon(gen, species, { level: 100, evs: { hp: 252, atk: 0, def: 252, spa: 252, spd: 252, spe: 0 } });
      const defender = make('Snorlax');
      const rolls = (calculate(gen, make('Starmie'), defender, new Move(gen, 'Psychic')).damage as number[]).map(Number);
      return Math.max(...rolls) / defender.maxHP();
    })();
    const observation = (fraction: number) => hitBy('Starmie', 'Snorlax', toId('Psychic'), fraction);
    const candidate = (evs: Partial<PokemonEvs>) => ({ evs: { ...ZERO, ...evs }, nature: '' });

    test('the coupled body explains the true hit and misses a far one', () => {
      const coupled = candidate({ hp: 252, spa: 252, spd: 252 });
      expect(observationError(ctx, observation(trueFraction), keyOf('p1', 'Starmie'), coupled)).toBe(0);
      expect(observationError(ctx, observation(Math.min(1, trueFraction + 0.4)), keyOf('p1', 'Starmie'), coupled)).toBeGreaterThan(0);
    });

    test('an apart spread is priced, not skipped as an observation that cannot judge', () => {
      const far = observation(Math.min(1, trueFraction + 0.4));
      const error = (evs: Partial<PokemonEvs>) => observationError(ctx, far, keyOf('p1', 'Starmie'), candidate(evs));
      const coupled = error({ hp: 252, spa: 252, spd: 252 });
      expect(coupled).toBeGreaterThan(0);
      expect(error({ hp: 252, spa: 252, spd: 0 })).toBe(coupled);
      expect(error({ hp: 252, spa: 0, spd: 252 })).toBeGreaterThan(coupled);
    });

    test('the solver answers one Special for a mon whose lines claim both, and keeps the server start where nothing measures', () => {
      const unspread = { p1: [starmie()], p2: [snorlax()] };
      const lines = [0.2, 0.22, 0.21].map(fraction => observation(fraction));
      const solved = inferSpreads(lines, unspread, formatid, []);
      expect(solved.size).toBeGreaterThan(0);
      for (const [key, spread] of solved) {
        expect(spread.evs.spa, key).toBe(spread.evs.spd);
        expect(spread.evs.spe, key).toBe(252);
        expect(evTotal(spread.evs), key).toBeGreaterThan(508);
      }
    });
  });
}
