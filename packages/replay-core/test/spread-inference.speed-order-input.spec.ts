import './champions-mod';
import { describe, expect, test } from 'vitest';
import { Generations, Pokemon, Move, calculate } from '@smogon/calc';
import type { PokemonSet } from '@pkmn/sim';
import { parseReplayLogWithObservations } from '../src/protocol-parser';
import { inferSpreads } from '../src/spread-inference';
import type { SpeedKnowledge } from '../src/spreads/scarf';
import type { SpeedOrderObservation, DamageObservation, PokemonEvs } from '../src/types';
import { buildSolveContext, observationError } from '../src/spreads/fit';
import { toId } from '../src/ids';
import { buildTeamsFromReplay, solveReplaySpreads } from '../src/team-builder';
import { buildCalcPokemon } from '../src/calc-build';
import { calcGenerationFor } from '../src/calc-gen';

const header = (gametype: 'singles' | 'doubles') => [
  '|player|p1|Alice|', '|player|p2|Bob|', '|gen|9', `|gametype|${gametype}`,
  gametype === 'singles' ? '|tier|[Gen 9] OU' : '|tier|[Gen 9] Doubles OU', '|start',
];
const annotated = (log: string) => parseReplayLogWithObservations(log).speedOrders
  .map(o => `t${o.turn} ${o.firstSpecies}${o.firstScarf === undefined ? '' : o.firstScarf ? '+S' : '-S'}>` +
    `${o.secondSpecies}${o.secondScarf === undefined ? '' : o.secondScarf ? '+S' : '-S'}`);

describe('a race is read with the Choice Scarf the mover held that turn', () => {
  const singles = (body: string[]) => [
    ...header('singles'),
    '|switch|p1a: A|Kingambit, F|100/100', '|switch|p2a: B|Gholdengo|100/100',
    '|turn|1', ...body,
  ].join('\n');
  const race = (turn: number) => [
    '|move|p1a: A|Iron Head|p2a: B', '|-damage|p2a: B|90/100', '|move|p2a: B|Shadow Ball|p1a: A', '|-damage|p1a: A|90/100',
    `|turn|${turn + 1}`,
  ];

  test('singles: a Scarf tricked onto the mover is read at the races it ran (2663108091 t21)', () => {
    expect(annotated(singles([
      ...race(1),
      '|move|p2a: B|Trick|p1a: A', '|-activate|p2a: B|move: Trick|[of] p1a: A',
      '|-item|p1a: A|Choice Scarf|[from] move: Trick', '|-enditem|p2a: B|Choice Scarf|[silent]|[from] move: Trick',
      '|move|p1a: A|Iron Head|p2a: B', '|-damage|p2a: B|80/100', '|turn|3',
      ...race(3),
    ]))).toEqual(['t1 Kingambit-S>Gholdengo+S', 't3 Kingambit+S>Gholdengo-S']);
  });

  test('singles: a Trick that swaps two items names the giver of the Scarf (751512 t14)', () => {
    // Both held an item, so no |-enditem|: the Scarf's arrival names its giver.
    expect(annotated(singles([
      ...race(1),
      '|move|p2a: B|Trick|p1a: A', '|-activate|p2a: B|move: Trick|[of] p1a: A',
      '|-item|p1a: A|Choice Scarf|[from] move: Trick', '|-item|p2a: B|Leftovers|[from] move: Trick', '|turn|3',
      ...race(3),
    ]))).toEqual(['t1 Kingambit-S>Gholdengo+S', 't3 Kingambit+S>Gholdengo-S']);
  });

  test('singles: the races after a Knock Off stand without the Scarf', () => {
    expect(annotated(singles([
      '|move|p2a: B|Shadow Ball|p1a: A', '|-damage|p1a: A|90/100', '|move|p1a: A|Iron Head|p2a: B', '|-damage|p2a: B|90/100',
      '|turn|2',
      '|move|p1a: A|Knock Off|p2a: B', '|-damage|p2a: B|70/100', '|-enditem|p2a: B|Choice Scarf|[from] move: Knock Off|[of] p1a: A',
      '|move|p2a: B|Shadow Ball|p1a: A', '|-damage|p1a: A|80/100', '|turn|3',
      ...race(3),
    ]))).toEqual(['t1 Gholdengo+S>Kingambit', 't3 Kingambit>Gholdengo-S']);
  });

  test('doubles: a Switcheroo between p1b and p2a annotates both slots', () => {
    const log = [
      ...header('doubles'),
      '|switch|p1a: A|Kingambit, F|100/100', '|switch|p1b: C|Lopunny, F|100/100',
      '|switch|p2a: B|Latias, F|100/100', '|switch|p2b: D|Amoonguss, M|100/100',
      '|turn|1',
      '|move|p1b: C|Switcheroo|p2a: B', '|-activate|p1b: C|move: Trick|[of] p2a: B',
      '|-item|p2a: B|Choice Scarf|[from] move: Switcheroo', '|-item|p1b: C|Sitrus Berry|[from] move: Switcheroo',
      '|turn|2',
      '|move|p2a: B|Draco Meteor|p1a: A', '|-damage|p1a: A|90/100',
      '|move|p1b: C|Fake Tears|p2b: D',
      '|move|p2b: D|Spore|p1a: A',
      '|turn|3',
    ].join('\n');
    expect(annotated(log)).toEqual(['t2 Latias+S>Lopunny-S', 't2 Latias+S>Amoonguss', 't2 Lopunny-S>Amoonguss']);
  });
});

describe('the solver reads a race with the Scarf the order names', () => {
  const gen = Generations.get(9);
  const set = (species: string, item: string): PokemonSet => ({
    name: species, species, item, ability: '', moves: ['Iron Head'],
    nature: 'Adamant', evs: { hp: 0, atk: 252, def: 4, spa: 0, spd: 0, spe: 252 },
    ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, level: 100, gender: '',
  });
  const known = (entries: string[]): Map<string, SpeedKnowledge> => new Map(entries.map(key => [key, {
    itemKnown: true, scarfRuledOut: false, spreadKnown: false, spreads: [],
  }]));

  for (const formatid of ['gen9ou', 'gen9doublesou']) {
    test(`a tricked Scarf carries its holder's race (2663108091 t25, ${formatid})`, () => {
      // Kingambit (199) raced Dragonite (259) with Gholdengo's Scarf: 298 outruns it, Dragonite keeps its Speed;
      // read without the Scarf, the order slowed Dragonite to 196.
      const sets = { p1: [set('Dragonite', 'Heavy-Duty Boots')], p2: [set('Kingambit', 'Air Balloon')] };
      const order: SpeedOrderObservation = {
        firstSide: 'p2', firstSpecies: 'Kingambit', secondSide: 'p1', secondSpecies: 'Dragonite', turn: 25, firstScarf: true,
      };
      const solved = inferSpreads([], sets, formatid, [order], known(['p1:dragonite', 'p2:kingambit']));
      const dragonite = solved.get('p1:dragonite') ?? sets.p1[0];
      expect(new Pokemon(gen, 'Dragonite', { nature: dragonite.nature, evs: dragonite.evs }).stats.spe).toBe(259);
      expect(solved.get('p2:kingambit')?.item).toBeUndefined();
    });
  }
});

describe('a race is read at the Speed effects the log proves', () => {
  type Side = 'p1' | 'p2';
  const set = (species: string, nature: string, spe: number, item = ''): PokemonSet => ({
    name: species, species, item, ability: '', moves: ['Hydro Steam'], nature,
    evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, level: 100, gender: '',
  });
  const knowledge = (known: string[]): Map<string, SpeedKnowledge> => new Map(known.map(key => [key, {
    itemKnown: false, scarfRuledOut: false, spreadKnown: true, spreads: [],
  }]));
  const race = (first: [Side, string], second: [Side, string], extra: Partial<SpeedOrderObservation>): SpeedOrderObservation => ({
    firstSide: first[0], firstSpecies: first[1], secondSide: second[0], secondSpecies: second[1], turn: 35, ...extra,
  });

  test('a loser under Protosynthesis Speed gives the winner Choice Scarf (925992 t35, singles)', () => {
    // Zamazenta (412) knocked out Walking Wake, whose slowest Speed is 317 and 475 under Protosynthesis.
    const sets = { p1: [set('Walking Wake', 'Hardy', 252)], p2: [set('Zamazenta', 'Jolly', 252, 'Light Clay')] };
    const order = race(['p2', 'Zamazenta'], ['p1', 'Walking Wake'], { knockOut: true });
    const plain = inferSpreads([], sets, 'gen9ou', [order], knowledge(['p1:walkingwake']));
    expect(plain.get('p2:zamazenta')?.itemReason).toBeUndefined();
    const solved = inferSpreads([], sets, 'gen9ou', [{ ...order, secondSpeed: [{ volatile: 'protosynthesis' }] }], knowledge(['p1:walkingwake']));
    expect(solved.get('p2:zamazenta')).toMatchObject({ item: 'Choice Scarf', itemReason: 'moved-first' });
    expect(solved.get('p1:walkingwake')?.itemReason).toBeUndefined();
  });

  test.each(['gen9ou', 'gen9doublesou'])('%s: a forme that needs its own item gets no Scarf, however fast the body it beat', formatid => {
    const sets = { p1: [set('Dragapult', 'Jolly', 252)], p2: [set('Zamazenta-Crowned', 'Jolly', 252, 'Rusted Shield')] };
    const order = race(['p2', 'Zamazenta-Crowned'], ['p1', 'Dragapult'], {});
    const solved = inferSpreads([], sets, formatid, [order], knowledge(['p1:dragapult']));
    expect(solved.get('p2:zamazentacrowned')?.item).toBeUndefined();
    expect(solved.get('p2:zamazentacrowned')?.itemReason).toBeUndefined();
  });

  test.each([
    ['[Gen 9] Balanced Hackmons', 'singles', 'Choice Scarf'], ['[Gen 9] Balanced Hackmons', 'doubles', 'Choice Scarf'],
    ['[Gen 9] Custom Game', 'singles', ''], ['[Gen 9] Doubles Custom Game', 'doubles', ''],
  ])('%s %s: a forme bound to its item elsewhere may hold a Scarf only where items are free', (tier, gametype, item) => {
    const log = [
      '|player|p1|Alice|', '|player|p2|Bob|', '|gen|9', `|gametype|${gametype}`, `|tier|${tier}`, '|poke|p1|Dragapult|', '|poke|p2|Zamazenta-*|', '|start',
      '|switch|p1a: Dragapult|Dragapult|100/100', '|switch|p2a: Zamazenta|Zamazenta-Crowned|100/100', '|turn|1',
      '|move|p2a: Zamazenta|Crunch|p1a: Dragapult', '|-damage|p1a: Dragapult|60/100',
      '|move|p1a: Dragapult|Dragon Darts|p2a: Zamazenta', '|-damage|p2a: Zamazenta|80/100', '|turn|2',
    ].join('\n');
    const fast = (species: string) => ({
      species, rawCount: 100, abilities: [], moves: [], items: [],
      spreads: [{ value: 'test', probability: 1, sourceDetail: 'test', nature: 'Jolly', evs: { hp: 0, atk: 252, def: 0, spa: 0, spd: 4, spe: 252 } }],
    });
    const usageStats = { format: 'test', month: '2026-08', source: 'test', pokemon: { dragapult: fast('Dragapult'), zamazentacrowned: fast('Zamazenta-Crowned') } };
    const { speedOrders } = parseReplayLogWithObservations(log);
    expect(speedOrders).toHaveLength(1);
    const solved = solveReplaySpreads(log, [], { speedOrders, usageStats });
    expect(solved.get('p2:zamazentacrowned')?.item ?? '').toBe(item);
    const built = buildTeamsFromReplay(log, { usageStats, inferredSpreads: solved }).p2Team[0];
    expect(built.item).toBe(item || 'Rusted Shield');
  });

  test('a loser under Tailwind gives the winner Choice Scarf (VGC)', () => {
    const sets = { p1: [set('Garchomp', 'Jolly', 252)], p2: [set('Kingambit', 'Hardy', 252)] };
    const order = race(['p1', 'Garchomp'], ['p2', 'Kingambit'], {});
    expect(inferSpreads([], sets, 'gen9doublesou', [order], knowledge(['p2:kingambit'])).get('p1:garchomp')?.itemReason).toBeUndefined();
    const solved = inferSpreads([], sets, 'gen9doublesou', [{ ...order, secondSpeed: [{ sideConditions: ['tailwind'] }] }], knowledge(['p2:kingambit']));
    expect(solved.get('p1:garchomp')).toMatchObject({ item: 'Choice Scarf', itemReason: 'moved-first' });
  });

  test('a winner under Tailwind that outruns a faster loser needs no Scarf (VGC)', () => {
    const sets = { p1: [set('Ferrothorn', 'Jolly', 252)], p2: [set('Kingambit', 'Hardy', 252)] };
    const order = race(['p1', 'Ferrothorn'], ['p2', 'Kingambit'], {});
    expect(inferSpreads([], sets, 'gen9doublesou', [order], knowledge(['p2:kingambit'])).get('p1:ferrothorn')?.item).toBe('Choice Scarf');
    const solved = inferSpreads([], sets, 'gen9doublesou', [{ ...order, firstSpeed: [{ sideConditions: ['tailwind'] }] }], knowledge(['p2:kingambit']));
    expect(solved.get('p1:ferrothorn')?.itemReason).toBeUndefined();
  });

  test('a raised loser with a guessed Scarf keeps it', () => {
    // Garchomp (333) beat Walking Wake: 317 plain, 475 under Protosynthesis. Read plain, the Scarf guess was refuted.
    const sets = { p1: [set('Walking Wake', 'Hardy', 252, 'Choice Scarf')], p2: [set('Garchomp', 'Jolly', 252)] };
    const order = race(['p2', 'Garchomp'], ['p1', 'Walking Wake'], { knockOut: true });
    expect(inferSpreads([], sets, 'gen9ou', [order], knowledge(['p1:walkingwake'])).get('p1:walkingwake')?.itemReason).toBe('moved-second');
    const solved = inferSpreads([], sets, 'gen9ou', [{ ...order, secondSpeed: [{ volatile: 'protosynthesis' }] }], knowledge(['p1:walkingwake']));
    expect(solved.get('p1:walkingwake')?.itemReason).toBeUndefined();
  });
});

describe('a race under Trick Room is read on the room\'s action Speed', () => {
  const WORLDS = [
    { formatid: 'gen4ou', gen: calcGenerationFor(4), level: 100, max: 252 },
    { formatid: 'gen6ou', gen: calcGenerationFor(6), level: 100, max: 252 },
    { formatid: 'gen9ou', gen: calcGenerationFor(9), level: 100, max: 252 },
    { formatid: 'gen9doublesou', gen: calcGenerationFor(9), level: 100, max: 252 },
    { formatid: 'gen9vgc2026regi', gen: calcGenerationFor(9), level: 50, max: 252 },
    { formatid: 'gen9championsou', gen: calcGenerationFor(0), level: 50, max: 32 },
    { formatid: 'gen9championsvgc2026regma', gen: calcGenerationFor(0), level: 50, max: 32 },
  ];
  const evs = (spe: number): PokemonEvs => ({ hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe });
  const known: Map<string, SpeedKnowledge> = new Map([['p2:garchomp', { itemKnown: false, scarfRuledOut: false, spreadKnown: true, spreads: [] }]]);

  describe.each(WORLDS)('$formatid', world => {
    const set = (species: string, nature: string, spe: number, item = ''): PokemonSet => ({
      name: species, species, item, ability: '', moves: ['Protect'], nature, evs: evs(spe),
      ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, level: world.level, gender: '',
    });
    const order = (first: string, extra: Partial<SpeedOrderObservation> = {}): SpeedOrderObservation =>
      ({ firstSide: 'p1', firstSpecies: first, secondSide: 'p2', secondSpecies: 'Garchomp', turn: 4, ...extra });
    const speedOf = (species: string, solved: Map<string, PokemonSet>, sets: PokemonSet[]) => {
      const mine = solved.get(`p1:${toId(species)}`) ?? sets[0];
      return buildCalcPokemon(world.gen, species, { level: world.level, nature: mine.nature, evs: mine.evs as PokemonEvs }).stats.spe;
    };

    test('a winner faster than the loser is slowed below it', () => {
      const sets = { p1: [set('Gengar', 'Hardy', world.max)], p2: [set('Garchomp', 'Hardy', 0)] };
      const loser = buildCalcPokemon(world.gen, 'Garchomp', { level: world.level, nature: 'Hardy', evs: evs(0) }).stats.spe;
      const plain = inferSpreads([], sets, world.formatid, [order('Gengar')], known) as Map<string, PokemonSet>;
      expect(speedOf('Gengar', plain, sets.p1)).toBeGreaterThan(loser);
      const solved = inferSpreads([], sets, world.formatid, [order('Gengar', { trickRoom: true })], known) as Map<string, PokemonSet>;
      expect(speedOf('Gengar', solved, sets.p1)).toBeLessThanOrEqual(loser);
    });

    test('a winner that plain Speed could not explain without a Scarf needs none', () => {
      const sets = { p1: [set('Tyranitar', 'Hardy', world.max)], p2: [set('Garchomp', 'Jolly', world.max)] };
      const plain = inferSpreads([], sets, world.formatid, [order('Tyranitar')], known);
      expect(plain.get('p1:tyranitar')).toMatchObject({ item: 'Choice Scarf', itemReason: 'moved-first' });
      const solved = inferSpreads([], sets, world.formatid, [order('Tyranitar', { trickRoom: true })], known);
      expect(solved.get('p1:tyranitar')?.itemReason).toBeUndefined();
    });

    describe('the later mover is the faster one: a Choice Scarf explains it as it explains an early mover outside the room', () => {
      const later = (first: string, second: string, extra: Partial<SpeedOrderObservation> = {}): SpeedOrderObservation =>
        ({ firstSide: 'p2', firstSpecies: first, secondSide: 'p1', secondSpecies: second, turn: 4, ...extra });
      const fastFirst = { p1: [set('Tyranitar', 'Hardy', world.max)], p2: [set('Garchomp', 'Jolly', world.max)] };

      test('a second mover that plain Speed could not explain gets a Scarf, and the first mover none', () => {
        const plain = inferSpreads([], fastFirst, world.formatid, [later('Garchomp', 'Tyranitar')], known);
        expect(plain.get('p1:tyranitar')?.itemReason).toBeUndefined();
        const solved = inferSpreads([], fastFirst, world.formatid, [later('Garchomp', 'Tyranitar', { trickRoom: true })], known);
        expect(solved.get('p1:tyranitar')).toMatchObject({ item: 'Choice Scarf', itemReason: 'moved-second-room' });
        expect(solved.get('p2:garchomp')?.itemReason).toBeUndefined();
      });

      test('a second mover that the plain Speeds explain gets none', () => {
        const sets = { p1: [set('Gengar', 'Hardy', world.max)], p2: [set('Garchomp', 'Hardy', 0)] };
        const solved = inferSpreads([], sets, world.formatid, [later('Garchomp', 'Gengar', { trickRoom: true })], known);
        expect(solved.get('p1:gengar')?.itemReason).toBeUndefined();
      });

      test('a Scarf guessed on the first mover is ruled out when the order holds without it, as on a slow loser', () => {
        const sets = { p1: [set('Gengar', 'Hardy', world.max)], p2: [set('Garchomp', 'Hardy', 0, 'Choice Scarf')] };
        const slowLoser: SpeedOrderObservation = { firstSide: 'p1', firstSpecies: 'Gengar', secondSide: 'p2', secondSpecies: 'Garchomp', turn: 4 };
        expect(inferSpreads([], sets, world.formatid, [slowLoser]).get('p2:garchomp')).toMatchObject({ item: '', itemReason: 'moved-second' });
        const solved = inferSpreads([], sets, world.formatid, [later('Garchomp', 'Gengar', { trickRoom: true })]);
        expect(solved.get('p2:garchomp')).toMatchObject({ item: '', itemReason: 'moved-first-room' });
      });

      const caveats: [string, Partial<SpeedKnowledge>, Partial<SpeedOrderObservation>][] = [
        ['the item is known', { itemKnown: true }, {}],
        ['two moves ruled the item out', { scarfRuledOut: true }, {}],
        ['the order names the Scarf the mover held that turn', {}, { secondScarf: false }],
        ['the second mover ran a copy\'s Speed', {}, { secondHolder: { side: 'p1', species: 'Tyranitar' } }],
        ['the species\' usage spreads invest nothing in Speed', { spreads: [{ nature: 'Brave', evs: evs(0), probability: 1 }] }, {}],
      ];
      test.each(caveats)('no Scarf when %s', (_title, knowledge, extra) => {
        const withKnowledge = new Map([...known, ['p1:tyranitar', { itemKnown: false, scarfRuledOut: false, spreadKnown: false, spreads: [], ...knowledge }]]);
        const solved = inferSpreads([], fastFirst, world.formatid, [later('Garchomp', 'Tyranitar', { trickRoom: true, ...extra })], withKnowledge);
        expect(solved.get('p1:tyranitar')?.itemReason).toBeUndefined();
      });
    });
  });
});

describe('a knock-out order says the victim fell before acting', () => {
  // The victim's chosen move and its priority never show: a Trick Room or Roar it clicked would move last at any Speed.
  test('singles', () => {
    const log = [
      ...header('singles'), '|switch|p1a: A|Sylveon, F|100/100', '|switch|p2a: B|Cresselia, F|100/100', '|turn|1',
      '|move|p1a: A|Hyper Voice|p2a: B', '|-damage|p2a: B|0 fnt', '|faint|p2a: B', '|turn|2',
    ].join('\n');
    expect(parseReplayLogWithObservations(log).speedOrders.map(o => [o.firstSpecies, o.secondSpecies, o.knockOut]))
      .toEqual([['Sylveon', 'Cresselia', true]]);
  });

  test('doubles', () => {
    const log = [
      ...header('doubles'),
      '|switch|p1a: A|Dragonite, M|100/100', '|switch|p1b: C|Cresselia, F|100/100',
      '|switch|p2a: B|Scizor, M|100/100', '|switch|p2b: D|Sylveon, F|100/100',
      '|turn|1',
      '|move|p1a: A|Iron Head|p2b: D', '|-damage|p2b: D|60/100',
      '|move|p2b: D|Hyper Voice|p1b: C|[spread] p1a,p1b', '|-damage|p1a: A|70/100', '|-damage|p1b: C|0 fnt', '|faint|p1b: C',
      '|turn|2',
    ].join('\n');
    expect(parseReplayLogWithObservations(log).speedOrders.map(o => [o.firstSpecies, o.secondSpecies, o.knockOut]))
      .toEqual([['Sylveon', 'Cresselia', true], ['Dragonite', 'Sylveon', undefined]]);
  });
});

const gen = Generations.get(9);
type Mon = { species: string; side: 'p1' | 'p2'; nature: string; evs: PokemonEvs };
const evs = (hp: number, atk: number, def: number, spa: number, spd: number, spe: number): PokemonEvs => ({ hp, atk, def, spa, spd, spe });
const asSet = (m: Mon, moves: string[]): PokemonSet => ({
  name: m.species, species: m.species, item: '', ability: '', moves, nature: m.nature, evs: m.evs,
  ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, level: 100, gender: '',
});
function hit(attacker: Mon, defender: Mon, moveName: string): DamageObservation {
  const a = new Pokemon(gen, attacker.species, { level: 100, nature: attacker.nature, evs: attacker.evs });
  const d = new Pokemon(gen, defender.species, { level: 100, nature: defender.nature, evs: defender.evs });
  const rolls = (calculate(gen, a, d, new Move(gen, moveName)).damage as number[]).flat().map(Number);
  return {
    attackerSpecies: attacker.species, defenderSpecies: defender.species, attackerSide: attacker.side,
    moveId: toId(moveName), observedFraction: rolls[8] / d.maxHP(), lethal: false,
    attackerBoosts: {}, defenderBoosts: {}, attackerStatus: '', screens: [], weather: '',
  };
}
const total = (spread: PokemonEvs) => Object.values(spread).reduce((sum, value) => sum + value, 0);

describe('a solve spends the budget the damage lines leave open', () => {
  const truth: Mon = { species: 'Rillaboom', side: 'p1', nature: 'Hardy', evs: evs(100, 60, 0, 0, 0, 252) };
  const prior: Mon = { ...truth, nature: 'Adamant', evs: evs(0, 252, 4, 0, 0, 252) };
  const garchomp: Mon = { species: 'Garchomp', side: 'p2', nature: 'Jolly', evs: evs(0, 252, 4, 0, 0, 252) };
  const dragonite: Mon = { species: 'Dragonite', side: 'p2', nature: 'Adamant', evs: evs(0, 252, 4, 0, 0, 252) };
  const observations = [hit(truth, garchomp, 'Wood Hammer'), hit(dragonite, truth, 'Extreme Speed')];
  const sets = { p1: [asSet(prior, ['Wood Hammer'])], p2: [asSet(garchomp, ['Earthquake']), asSet(dragonite, ['Extreme Speed'])] };

  for (const formatid of ['gen9ou', 'gen9doublesou']) {
    test(`a rung that zeroes offense and bulk keeps the EVs its damage lines allow (${formatid})`, () => {
      const solved = inferSpreads(observations, sets, formatid)!.get('p1:rillaboom')!;
      expect(total(solved.evs)).toBeGreaterThan(440);
      expect(solved.evs.spe).toBe(252);
      const ctx = buildSolveContext(observations, sets, formatid, []);
      for (const obs of observations) expect(observationError(ctx, obs, 'p1:rillaboom', solved)).toBeLessThan(1e-12);
    });
  }
});

describe('the open budget refills toward the prior first', () => {
  const truth: Mon = { species: 'Toxapex', side: 'p1', nature: 'Bold', evs: evs(252, 0, 252, 0, 4, 0) };
  const prior: Mon = { ...truth, nature: 'Calm', evs: evs(252, 0, 4, 0, 252, 0) };
  const garchomp: Mon = { species: 'Garchomp', side: 'p2', nature: 'Jolly', evs: evs(0, 252, 4, 0, 0, 252) };
  const bolt: Mon = { species: 'Raging Bolt', side: 'p2', nature: 'Modest', evs: evs(0, 0, 4, 252, 0, 252) };
  const observations = [hit(garchomp, truth, 'Earthquake'), hit(bolt, truth, 'Thunderbolt'), hit(truth, garchomp, 'Knock Off')];
  const sets = {
    p1: [asSet(prior, ['Knock Off', 'Recover'])],
    p2: [asSet(garchomp, ['Earthquake']), asSet(bolt, ['Thunderbolt'])],
  };

  for (const formatid of ['gen9ou', 'gen9doublesou']) {
    test(`the 4 EVs the bulk rung leaves open land in SpD as in the prior, not in Attack (${formatid})`, () => {
      const solved = inferSpreads(observations, sets, formatid)!.get('p1:toxapex')!;
      expect(solved.evs).toEqual(evs(252, 0, 252, 0, 4, 0));
    });
  }
});

describe('spread-ladder-release', () => {
  const gen = Generations.get(9);
  type Side = { species: string; side: 'p1' | 'p2'; nature: string; evs: PokemonSet['evs'] };
  const mon = (species: string, side: 'p1' | 'p2', nature: string, evs: PokemonSet['evs']): Side => ({ species, side, nature, evs });
  const asSet = (m: Side, moves: string[]): PokemonSet => ({
    name: m.species, species: m.species, item: '', ability: '', moves, nature: m.nature, evs: m.evs,
    ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, level: 100, gender: '',
  });
  function hit(attacker: Side, defender: Side, moveName: string, lethal = false, rollIndex = 8): DamageObservation {
    const a = new Pokemon(gen, attacker.species, { level: 100, nature: attacker.nature, evs: attacker.evs });
    const d = new Pokemon(gen, defender.species, { level: 100, nature: defender.nature, evs: defender.evs });
    const result = calculate(gen, a, d, new Move(gen, moveName));
    const rolls = (Array.isArray(result.damage) ? (result.damage as number[]).flat() : [Number(result.damage)]).map(Number);
    return {
      attackerSpecies: attacker.species, defenderSpecies: defender.species, attackerSide: attacker.side,
      moveId: toId(moveName), observedFraction: rolls[Math.min(rollIndex, rolls.length - 1)] / d.maxHP(), lethal,
      attackerBoosts: {}, defenderBoosts: {}, attackerStatus: '', screens: [], weather: '',
    };
  }
  const evTotal = (evs: Record<string, number> | undefined) => Object.values(evs ?? {}).reduce((sum, value) => sum + value, 0);

  const offensive = { hp: 0, atk: 252, def: 0, spa: 0, spd: 4, spe: 252 };
  const bulkyAttacker = { hp: 252, atk: 252, def: 0, spa: 0, spd: 0, spe: 4 };
  const garchomp = mon('Garchomp', 'p2', 'Jolly', offensive);
  const clefable = mon('Clefable', 'p1', 'Bold', { hp: 252, atk: 0, def: 252, spa: 0, spd: 4, spe: 0 });
  const toxapex = mon('Toxapex', 'p1', 'Bold', { hp: 252, atk: 0, def: 252, spa: 0, spd: 4, spe: 0 });
  const beforeClefable = { firstSide: 'p2' as const, firstSpecies: 'Garchomp', secondSide: 'p1' as const, secondSpecies: 'Clefable', turn: 3 };
  const maxHp420 = new Map([['p2:garchomp', { maxhp: 420, level: 100 }]]);

  describe('a kept Speed gives way to a measured offense', () => {
    const truth = { ...garchomp, nature: 'Adamant', evs: bulkyAttacker };
    const sets = {
      p1: [asSet(clefable, ['Moonblast']), asSet(toxapex, ['Scald'])],
      p2: [asSet(garchomp, ['Earthquake', 'Swords Dance'])],
    };
    const observations = [hit(truth, clefable, 'Earthquake'), hit(truth, toxapex, 'Earthquake', false, 15)];

    for (const formatid of ['gen9ou', 'gen9doublesou']) {
      test(`a measured offense outlasts a kept Speed beside the log's HP (${formatid})`, () => {
        const solved = inferSpreads(observations, sets, formatid, [beforeClefable], new Map(), maxHp420).get('p2:garchomp');
        expect(solved?.evs.hp).toBe(252);
        expect(solved?.evs.atk).toBe(252);
        expect(solved?.evs.spe ?? 0).toBeLessThanOrEqual(4);
        expect(evTotal(solved?.evs)).toBeLessThanOrEqual(508);
        expect(solved?.nature).toBe('Adamant');
      });
    }

    test('without the HP reading the EVs stand, without the order the fit was already right', () => {
      const noHp = inferSpreads(observations, sets, 'gen9ou', [beforeClefable]).get('p2:garchomp');
      expect(noHp?.evs ?? offensive).toEqual(offensive);
      expect(noHp?.nature).toBe('Adamant');
      const noOrder = inferSpreads(observations, sets, 'gen9ou', [], new Map(), maxHp420).get('p2:garchomp');
      expect(noOrder?.evs.spe).toBe(252);
      expect(noOrder?.evs.hp).toBe(252);
      expect(evTotal(noOrder?.evs)).toBeLessThanOrEqual(508);
      const slowPrior = { p1: sets.p1, p2: [asSet({ ...garchomp, evs: { ...offensive, spe: 4 } }, ['Earthquake', 'Swords Dance'])] };
      const slow = inferSpreads(observations, slowPrior, 'gen9ou', [], new Map(), maxHp420).get('p2:garchomp');
      expect(slow?.evs).toEqual(bulkyAttacker);
    });

    test('a bulk claim beside an expressed offense claim does not release the kept Speed', () => {
      const defenderLines = [hit(clefable, truth, 'Moonblast'), hit(toxapex, truth, 'Scald')];
      const solved = inferSpreads([...observations, ...defenderLines], sets, 'gen9ou', [beforeClefable]).get('p2:garchomp');
      expect(solved?.evs.spe ?? 252).toBe(252);
      expect(solved?.nature).toBe('Adamant');
    });

    test('the released Speed must still satisfy the observed orders', () => {
      // Lucario Jolly 252 Spe is 306: the prior's 333 outruns it, the released bodies (241 Hardy, 265 Jolly) do not.
      const lucario = mon('Lucario', 'p1', 'Jolly', { hp: 0, atk: 252, def: 0, spa: 0, spd: 4, spe: 252 });
      const withLucario = { p1: [...sets.p1, asSet(lucario, ['Close Combat'])], p2: sets.p2 };
      const beforeLucario = { ...beforeClefable, secondSpecies: 'Lucario' };
      const solved = inferSpreads(observations, withLucario, 'gen9ou', [beforeLucario], new Map(), maxHp420).get('p2:garchomp');
      expect(solved?.evs.spe).toBe(252);
      expect(solved?.nature).toBe('Jolly');
      expect(solved?.evs.atk).toBe(0);
    });
  });

  describe('two kept stats over the budget', () => {
    const sets = {
      p1: [asSet(clefable, ['Moonblast'])],
      p2: [asSet(garchomp, ['Earthquake', 'Swords Dance'])],
    };
    const shaved = { ...garchomp, evs: { hp: 252, atk: 4, def: 0, spa: 0, spd: 0, spe: 252 } };
    const full = { ...garchomp, nature: 'Hardy', evs: { hp: 252, atk: 252, def: 0, spa: 0, spd: 0, spe: 4 } };
    const maxRoll = (attacker: Side) => hit(attacker, clefable, 'Earthquake', true, 15).observedFraction;

    test('a knock-out the shaved offense cannot reach frees the kept Speed', () => {
      expect(maxRoll(full)).toBeGreaterThan(maxRoll(shaved) + 0.04);
      const ko = (maxRoll(shaved) + 0.02 + maxRoll(full)) / 2;
      const observations = [
        { ...hit(garchomp, clefable, 'Earthquake', true), observedFraction: ko },
        hit(clefable, full, 'Moonblast'),
      ];
      const solved = inferSpreads(observations, sets, 'gen9ou', [beforeClefable], new Map(), maxHp420).get('p2:garchomp');
      expect(solved?.evs).toEqual(full.evs);
      expect(solved?.nature).toBe('Hardy');
    });

    test('a knock-out both bodies reach keeps the round-40 body (the prior nature breaks the tie)', () => {
      const observations = [
        { ...hit(garchomp, clefable, 'Earthquake', true), observedFraction: maxRoll(shaved) - 0.05 },
        hit(clefable, full, 'Moonblast'),
      ];
      const solved = inferSpreads(observations, sets, 'gen9ou', [beforeClefable], new Map(), maxHp420).get('p2:garchomp');
      expect(solved?.evs).toEqual(shaved.evs);
      expect(solved?.nature).toBe('Jolly');
    });
  });
});

const set = (species: string, spread: PokemonEvs, level = 100, moves = ['Protect']): PokemonSet => ({
  name: species, species, item: '', ability: '', moves, nature: 'Hardy', evs: spread,
  ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, level, gender: '',
});

function observe(attacker: string, defender: string, moveName: string, defEvs: Partial<PokemonEvs>, attackerSide: 'p1' | 'p2'): DamageObservation {
  const hit = new Pokemon(gen, attacker, { level: 100, nature: 'Hardy', evs: evs(0, 252, 0, 252, 0, 0) });
  const target = new Pokemon(gen, defender, { level: 100, nature: 'Hardy', evs: defEvs });
  const result = calculate(gen, hit, target, new Move(gen, moveName));
  const rolls = (Array.isArray(result.damage) ? (result.damage as number[]).flat() : [Number(result.damage)]).map(Number);
  return {
    attackerSpecies: attacker, defenderSpecies: defender, attackerSide, moveId: toId(moveName),
    observedFraction: rolls[Math.floor(rolls.length / 2)] / target.maxHP(), lethal: false,
    attackerBoosts: {}, defenderBoosts: {}, attackerStatus: '', screens: [], weather: '',
  };
}

for (const formatid of ['gen9ou', 'gen9doublesou']) {
  describe(`the origin of a solved spread (${formatid})`, () => {
    test('damage lines carry the fit: origin damage', () => {
      const sets = { p1: [set('Uxie', evs(0, 0, 0, 0, 0, 0))], p2: [set('Landorus-Therian', evs(0, 252, 0, 0, 4, 0), 100, ['U-turn', 'Knock Off'])] };
      const observations = [
        observe('Landorus-Therian', 'Uxie', 'U-turn', { hp: 252, def: 252 }, 'p2'),
        observe('Landorus-Therian', 'Uxie', 'Knock Off', { hp: 252, def: 252 }, 'p2'),
      ];
      expect(inferSpreads(observations, sets, formatid).get('p1:uxie')?.origin).toBe('damage');
    });

    test('a proven move order alone decides the spread: origin order', () => {
      const sets = { p1: [set('Noivern', evs(0, 0, 0, 252, 4, 0))], p2: [set('Iron Valiant', evs(0, 0, 0, 252, 4, 252))] };
      const order: SpeedOrderObservation = { firstSide: 'p1', firstSpecies: 'Noivern', secondSide: 'p2', secondSpecies: 'Iron Valiant', turn: 5 };
      const solved = inferSpreads([], sets, formatid, [order]);
      expect(solved.get('p1:noivern')?.origin).toBe('order');
    });

    test('the log\'s maximum HP sets the HP inside the guess: origin hp', () => {
      // Garchomp switched in at 409/409: base 108, IV 31 at level 100 is 208 HP EVs.
      const sets = { p2: [set('Garchomp', evs(0, 252, 0, 0, 4, 252), 100, ['Earthquake'])], p1: [] as PokemonSet[] };
      const solved = inferSpreads([], sets, formatid, [], new Map(), new Map([['p2:garchomp', { maxhp: 409, level: 100 }]])).get('p2:garchomp');
      expect(solved?.evs.hp).toBe(208);
      expect(solved?.origin).toBe('hp');
    });
  });
}

describe('a mon the full solve discards keeps the pre-solve\'s origin', () => {
  const contradictory = (attackerSpecies: string, defenderSpecies: string, moveId: string): DamageObservation[] =>
    [0.10, 0.60].map(observedFraction => ({
      attackerSpecies, defenderSpecies, attackerSide: 'p1' as const, moveId, observedFraction, lethal: false,
      attackerBoosts: {}, defenderBoosts: {}, attackerStatus: '', screens: [], weather: '',
    }));
  const singles = [
    '|player|p1|Alice|', '|player|p2|Bob|', '|gen|9', '|tier|[Gen 9] OU',
    '|poke|p1|Garchomp, M|', '|poke|p2|Gliscor, M|',
    '|start', '|switch|p1a: Garchomp|Garchomp, M|100/100', '|switch|p2a: Gliscor|Gliscor, M|100/100', '|turn|1',
    '|move|p2a: Gliscor|Knock Off|p1a: Garchomp', '|-damage|p1a: Garchomp|80/100',
    '|move|p1a: Garchomp|Dragon Claw|p2a: Gliscor', '|-damage|p2a: Gliscor|60/100', '|turn|2',
  ];
  const doubles = [
    '|player|p1|Alice|', '|player|p2|Bob|', '|gen|9', '|gametype|doubles', '|tier|[Gen 9] Doubles OU',
    '|poke|p1|Garchomp, M|', '|poke|p1|Amoonguss, M|', '|poke|p2|Gliscor, M|', '|poke|p2|Dondozo, M|',
    '|start',
    '|switch|p1a: Garchomp|Garchomp, M|100/100', '|switch|p1b: Amoonguss|Amoonguss, M|100/100',
    '|switch|p2a: Gliscor|Gliscor, M|100/100', '|switch|p2b: Dondozo|Dondozo, M|100/100', '|turn|1',
    '|move|p2a: Gliscor|Knock Off|p1a: Garchomp', '|-damage|p1a: Garchomp|80/100',
    '|move|p1a: Garchomp|Dragon Claw|p2a: Gliscor', '|-damage|p2a: Gliscor|60/100', '|turn|2',
  ];

  for (const [label, lines] of [['singles', singles], ['doubles', doubles]] as const) {
    test(`${label}: the order-repaired Gliscor comes back as origin order, not damage`, () => {
      const log = lines.join('\n');
      const { speedOrders } = parseReplayLogWithObservations(log);
      expect(speedOrders).toHaveLength(1);
      const solved = solveReplaySpreads(log, contradictory('Garchomp', 'Gliscor', 'dragonclaw'), { speedOrders });
      expect(solved.get('p2:gliscor')?.origin).toBe('order');
    });
  }
});

describe('spread-tempo-kept', () => {
  const WORLDS = [
    { name: 'gen9ou', formatid: 'gen9ou', gen: calcGenerationFor(9), level: 100, max: 252, low: 4 },
    { name: 'gen9doublesou', formatid: 'gen9doublesou', gen: calcGenerationFor(9), level: 100, max: 252, low: 4 },
    { name: 'Champions singles', formatid: 'gen9championsou', gen: calcGenerationFor(0), level: 50, max: 32, low: 2 },
    { name: 'Champions doubles', formatid: 'gen9championsvgc2026regma', gen: calcGenerationFor(0), level: 50, max: 32, low: 2 },
  ];
  type World = (typeof WORLDS)[number];
  type Mon = { species: string; side: 'p1' | 'p2'; nature: string; evs: PokemonEvs };

  const evs = (spread: Partial<PokemonEvs>): PokemonEvs => ({ hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0, ...spread });
  const asSet = (m: Mon, level: number, moves: string[]): PokemonSet => ({
    name: m.species, species: m.species, item: '', ability: '', moves, nature: m.nature, evs: m.evs,
    ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, level, gender: '',
  });
  function hit(world: World, attacker: Mon, defender: Mon, moveName: string, rollIndex = 8): DamageObservation {
    const body = (m: Mon) => buildCalcPokemon(world.gen, m.species, { level: world.level, nature: m.nature, evs: m.evs });
    const result = calculate(world.gen, body(attacker), body(defender), new Move(world.gen, moveName));
    const rolls = (Array.isArray(result.damage) ? (result.damage as number[]).flat() : [Number(result.damage)]).map(Number);
    return {
      attackerSpecies: attacker.species, defenderSpecies: defender.species, attackerSide: attacker.side,
      moveId: toId(moveName), observedFraction: rolls[Math.min(rollIndex, rolls.length - 1)] / body(defender).maxHP(), lethal: false,
      attackerBoosts: {}, defenderBoosts: {}, attackerStatus: '', screens: [], weather: '',
    };
  }
  const speedOf = (world: World, m: Mon) => buildCalcPokemon(world.gen, m.species, { level: world.level, nature: m.nature, evs: m.evs }).stats.spe;

  for (const world of WORLDS) {
    const { max, low } = world;
    const clefable: Mon = { species: 'Clefable', side: 'p1', nature: 'Bold', evs: evs({ hp: max, def: max }) };
    const toxapex: Mon = { species: 'Toxapex', side: 'p1', nature: 'Bold', evs: evs({ hp: max, def: max }) };
    const lucario: Mon = { species: 'Lucario', side: 'p1', nature: 'Jolly', evs: evs({ atk: max, spe: max }) };
    const prior: Mon = { species: 'Garchomp', side: 'p2', nature: 'Jolly', evs: evs({ atk: max, spe: max }) };
    const bulkyAttacker: Mon = { ...prior, evs: evs({ hp: max, atk: max, spe: low }) };
    const specialWall: Mon = { ...prior, nature: 'Calm', evs: evs({ hp: max, spd: max, spe: low }) };
    const sets = {
      p1: [asSet(clefable, world.level, ['Moonblast']), asSet(toxapex, world.level, ['Scald']), asSet(lucario, world.level, ['Close Combat'])],
      p2: [asSet(prior, world.level, ['Earthquake', 'Swords Dance'])],
    };
    const solve = (observations: DamageObservation[], orders: Parameters<typeof inferSpreads>[3] = []) =>
      inferSpreads(observations, sets, world.formatid, orders).get('p2:garchomp');

    describe(`an unmeasured Speed keeps the prior (${world.name})`, () => {
      test('lines that ask for HP beside the offense leave the Speed alone', () => {
        const observations = [
          hit(world, bulkyAttacker, clefable, 'Earthquake'), hit(world, bulkyAttacker, toxapex, 'Earthquake', 15),
          hit(world, clefable, bulkyAttacker, 'Moonblast'), hit(world, toxapex, bulkyAttacker, 'Scald'),
        ];
        const solved = solve(observations);
        expect(solved?.evs.spe ?? max).toBe(max);
        expect(solved?.nature ?? 'Jolly').toBe('Jolly');
      });

      test('lines that ask for special bulk leave the Speed alone', () => {
        const observations = [
          hit(world, clefable, specialWall, 'Moonblast'), hit(world, clefable, specialWall, 'Moonblast'),
          hit(world, toxapex, specialWall, 'Scald'), hit(world, toxapex, specialWall, 'Scald'),
        ];
        const solved = solve(observations);
        expect(solved?.evs.spe ?? max).toBe(max);
        expect(solved?.nature ?? 'Jolly').toBe('Jolly');
      });

      test('an order the prior breaks still measures the Speed', () => {
        expect(speedOf(world, prior)).toBeGreaterThan(speedOf(world, lucario));
        const observations = [hit(world, bulkyAttacker, clefable, 'Earthquake'), hit(world, clefable, bulkyAttacker, 'Moonblast')];
        const order = { firstSide: 'p1' as const, firstSpecies: 'Lucario', secondSide: 'p2' as const, secondSpecies: 'Garchomp', turn: 3 };
        const known = new Map([['p1:lucario', { itemKnown: true, scarfRuledOut: true, spreadKnown: true, spreads: [] }]]);
        const solved = inferSpreads(observations, sets, world.formatid, [order], known).get('p2:garchomp');
        expect(solved?.evs.spe ?? max).toBeLessThan(max);
      });

      test('the solved body keeps the prior unless the lines move it: the fit error never rises above the prior\'s', () => {
        const observations = [
          hit(world, bulkyAttacker, clefable, 'Earthquake'), hit(world, bulkyAttacker, toxapex, 'Earthquake', 15),
          hit(world, clefable, bulkyAttacker, 'Moonblast'),
        ];
        const solved = solve(observations);
        const ctx = buildSolveContext(observations, sets, world.formatid, []);
        const total = (spread: { evs: PokemonEvs; nature: string }) =>
          observations.reduce((sum, obs) => sum + observationError(ctx, obs, 'p2:garchomp', spread), 0);
        expect(total(solved ?? prior)).toBeLessThanOrEqual(total(prior) + 1e-12);
      });
    });
  }
});
