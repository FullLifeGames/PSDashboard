import { describe, expect, test } from 'vitest';
import type { Battle, Pokemon } from '@pkmn/sim';
import { parseReplayLogWithObservations } from '../src/protocol-parser';
import { raceSpeed } from '../src/spreads/race-speed';
import type { RulesDex } from '../src/rules-dex';
import type { RaceSpeedEffects } from '../src/types';
import { RULE_VIEWS } from './screen-scenes';
import { SINGLES_VIEWS, battleIn, mon, type SimView } from './sim-views';

type Class = 'factor' | 'first-drop' | 'second-drop' | 'hidden';

const CLASSES: Record<string, { class: Class; reason: string }> = {
  choicescarf: { class: 'factor', reason: 'the item path of scarfedSpeed' },
  protosynthesis: { class: 'factor', reason: 'the volatile the log starts, Speed only when its stat is spe' },
  quarkdrive: { class: 'factor', reason: 'the volatile the log starts, Speed only when its stat is spe' },
  tailwind: { class: 'factor', reason: 'a side condition the client keeps' },
  grasspledge: { class: 'factor', reason: 'a side condition the client keeps' },
  slowstart: { class: 'factor', reason: 'the volatile of the counting ability' },
  quickfeet: { class: 'factor', reason: 'revealed with the status it reads; hidden it drops the first mover' },
  chlorophyll: { class: 'first-drop', reason: 'weather doubles the first mover; the ability may be unrevealed' },
  swiftswim: { class: 'first-drop', reason: 'weather doubles the first mover; the ability may be unrevealed' },
  sandrush: { class: 'first-drop', reason: 'weather doubles the first mover; the ability may be unrevealed' },
  slushrush: { class: 'first-drop', reason: 'weather doubles the first mover; the ability may be unrevealed' },
  surgesurfer: { class: 'first-drop', reason: 'terrain doubles the first mover; the ability may be unrevealed' },
  unburden: { class: 'first-drop', reason: 'a lost item doubles the first mover; the ability may be unrevealed' },
  par: { class: 'factor', reason: 'a status the client keeps, read as the twin\'s status' },
  ironball: { class: 'hidden', reason: 'the item may be unrevealed' },
  machobrace: { class: 'hidden', reason: 'the item may be unrevealed' },
  poweranklet: { class: 'hidden', reason: 'the item may be unrevealed' },
  powerband: { class: 'hidden', reason: 'the item may be unrevealed' },
  powerbelt: { class: 'hidden', reason: 'the item may be unrevealed' },
  powerbracer: { class: 'hidden', reason: 'the item may be unrevealed' },
  powerlens: { class: 'hidden', reason: 'the item may be unrevealed' },
  powerweight: { class: 'hidden', reason: 'the item may be unrevealed' },
  quickpowder: { class: 'hidden', reason: 'the item may be unrevealed' },
};

const HANDLER_COUNT: Record<string, number> = {
  'Gen 1': 0, 'Gen 2': 1, 'Gen 3': 4, 'Gen 4': 17, 'Gen 5': 19, 'Gen 6': 19, 'Gen 7': 21, 'Gen 8': 21, 'Gen 9': 23, Champions: 23,
};

type Entry = { id: string; gen?: number } & Record<string, unknown>;

function handlerIds(dex: RulesDex, hook: string): string[] {
  const entries = [
    ...dex.abilities.all(), ...dex.items.all(), ...dex.moves.all(),
    ...Object.keys(dex.data.Conditions).map(id => dex.conditions.get(id)),
  ] as unknown as Entry[];
  const ids = entries.filter(entry => {
    const condition = entry['condition'] as Record<string, unknown> | undefined;
    return (entry[hook] !== undefined || condition?.[hook] !== undefined) && (entry.gen ?? 0) <= dex.gen;
  }).map(entry => entry.id);
  return [...new Set(ids)].sort();
}

const asDex = (view: SimView) => view.dex as unknown as RulesDex;

describe('every Speed handler of the Dex has a class, Past and Unobtainable ones too (a Custom Game plays them)', () => {
  test.each(SINGLES_VIEWS)('$name', view => {
    const ids = handlerIds(asDex(view), 'onModifySpe');
    expect(ids).toHaveLength(HANDLER_COUNT[view.name]);
    expect(ids.filter(id => !CLASSES[id])).toEqual([]);
  });

  test('Champions plays the Speed handlers of Generation 9, the Dex the parser reads its side conditions from', () => {
    expect(handlerIds(asDex(SINGLES_VIEWS[9]), 'onModifySpe')).toEqual(handlerIds(asDex(SINGLES_VIEWS[8]), 'onModifySpe'));
  });

  test('every class names a handler of some Dex', () => {
    const named = new Set(SINGLES_VIEWS.flatMap(view => handlerIds(asDex(view), 'onModifySpe')));
    expect(Object.keys(CLASSES).filter(id => !named.has(id))).toEqual([]);
  });
});

const ORDER_READERS: Record<string, string> = {
  custapberry: 'quickActed', quickclaw: 'quickActed', quickdraw: 'quickActed', galewings: 'conditionalPriority',
  grassyglide: 'conditionalPriority', prankster: 'conditionalPriority', triage: 'conditionalPriority',
  myceliummight: 'secondMoverContaminated', stall: 'secondMoverContaminated', fullincense: 'hidden item', laggingtail: 'hidden item',
};

describe('the order handlers outside onModifySpe and where they are read', () => {
  test('Gen 9 holds exactly the fractional-priority and priority handlers the parser names', () => {
    const dex = asDex(SINGLES_VIEWS[8]);
    expect([...handlerIds(dex, 'onFractionalPriority'), ...handlerIds(dex, 'onModifyPriority')].sort()).toEqual(Object.keys(ORDER_READERS).sort());
  });
});

interface Factor {
  title: string;
  effects: RaceSpeedEffects;
  handlers: string[];
  applies: (dex: RulesDex, view: SimView) => boolean;
  setup: (view: SimView, scarf: boolean) => Battle;
}

const split = (view: SimView, own: string, foe: string) => (view.doubles ? `${own}, move splash` : own) + '|' + (view.doubles ? `${foe}, move splash` : foe);
const play = (battle: Battle, view: SimView, own: string, foe = 'move splash'): void => {
  const [p1, p2] = split(view, own, foe).split('|');
  battle.makeChoices(p1, p2);
};
const team = (view: SimView, lead: Parameters<typeof mon>) => [mon(...lead), ...(view.doubles ? [mon('Blissey', ['splash'])] : [])];
const leadOf = (battle: Battle): Pokemon => battle.sides[0].active[0]!;
const hasScarf = (dex: RulesDex) => dex.items.get('choicescarf').exists && dex.items.get('choicescarf').gen <= dex.gen;

const PARADOX = [
  { volatile: 'protosynthesis', species: 'Walking Wake', ability: 'Protosynthesis', setter: 'sunnyday' },
  { volatile: 'quarkdrive', species: 'Iron Bundle', ability: 'Quark Drive', setter: 'electricterrain' },
];

const QUICK_FEET = [
  { title: 'paralysis', status: 'par', move: 'thunderwave' },
  { title: 'sleep', status: 'slp', move: 'spore' },
];

const FACTORS: Factor[] = [
  {
    title: 'a Speed stage', effects: { stage: 2 }, handlers: [], applies: dex => dex.gen >= 2,
    setup: (view, scarf) => {
      const battle = battleIn(view, team(view, ['Smeargle', ['agility', 'splash'], { item: scarf ? 'Choice Scarf' : '' }]), team(view, ['Smeargle', ['splash']]));
      play(battle, view, 'move agility');
      return battle;
    },
  },
  {
    title: 'Tailwind', effects: { sideConditions: ['tailwind'] }, handlers: ['tailwind'], applies: dex => dex.moves.get('tailwind').gen <= dex.gen && dex.moves.get('tailwind').exists,
    setup: (view, scarf) => {
      const battle = battleIn(view, team(view, ['Smeargle', ['tailwind', 'splash'], { item: scarf ? 'Choice Scarf' : '' }]), team(view, ['Smeargle', ['splash']]));
      play(battle, view, 'move tailwind');
      return battle;
    },
  },
  ...PARADOX.map(paradox => ({
    title: `${paradox.species} under ${paradox.ability} Speed`,
    effects: { volatile: paradox.volatile } as RaceSpeedEffects,
    handlers: [paradox.volatile],
    applies: (dex: RulesDex) => dex.gen >= 9 && dex.abilities.get(paradox.ability).exists,
    setup: (view: SimView, scarf: boolean) => {
      const own = mon(paradox.species, ['splash'], {
        item: scarf ? 'Choice Scarf' : '', ability: paradox.ability, nature: 'Jolly',
        evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 252 }, ivs: { hp: 31, atk: 0, def: 31, spa: 0, spd: 31, spe: 31 },
      });
      const battle = battleIn(view, [own, ...(view.doubles ? [mon('Blissey', ['splash'])] : [])], [mon('Smeargle', [paradox.setter, 'splash']), ...(view.doubles ? [mon('Smeargle', ['splash'])] : [])]);
      play(battle, view, 'move splash', `move ${paradox.setter}`);
      return battle;
    },
  })),
  ...[
    { title: 'paralysis', effects: { status: 'par' }, stage: 0 },
    { title: 'a negative Speed stage', effects: { stage: -1 }, stage: -1 },
    { title: 'paralysis and a stage of -2', effects: { stage: -2, status: 'par' }, stage: -2 },
  ].map(lowered => ({
    title: lowered.title, effects: lowered.effects as RaceSpeedEffects, handlers: lowered.effects.status ? ['par'] : [], applies: (dex: RulesDex) => dex.gen >= 2,
    setup: (view: SimView, scarf: boolean) => {
      const battle = battleIn(view, team(view, ['Smeargle', ['splash'], { item: scarf ? 'Choice Scarf' : '' }]), team(view, ['Smeargle', ['splash']]));
      const holder = leadOf(battle);
      if (lowered.effects.status) holder.setStatus(lowered.effects.status);
      if (lowered.stage) holder.boosts.spe = lowered.stage;
      return battle;
    },
  })),
  ...QUICK_FEET.map(quick => ({
    title: `Quick Feet under ${quick.title}`,
    effects: { ability: 'quickfeet', status: quick.status } as RaceSpeedEffects,
    handlers: ['quickfeet'],
    applies: (dex: RulesDex) => dex.gen >= 4 && dex.abilities.get('Quick Feet').exists,
    setup: (view: SimView, scarf: boolean) => {
      const own = mon('Smeargle', ['splash'], { item: scarf ? 'Choice Scarf' : '', ability: 'Quick Feet' });
      const battle = battleIn(view, [own, ...(view.doubles ? [mon('Blissey', ['splash'])] : [])], [mon('Smeargle', [quick.move, 'splash']), ...(view.doubles ? [mon('Smeargle', ['splash'])] : [])]);
      play(battle, view, 'move splash', `move ${quick.move}${view.doubles ? ' 1' : ''}`);
      return battle;
    },
  })),
  {
    title: 'Slow Start', effects: { ability: 'slowstart' }, handlers: ['slowstart'],
    applies: dex => dex.gen >= 4 && dex.abilities.get('Slow Start').exists,
    setup: (view, scarf) => battleIn(view, team(view, ['Regigigas', ['splash'], { item: scarf ? 'Choice Scarf' : '', ability: 'Slow Start' }]), team(view, ['Smeargle', ['splash']])),
  },
  {
    title: 'the Grass Pledge swamp', effects: { sideConditions: ['grasspledge'] }, handlers: ['grasspledge'],
    applies: (dex, view) => view.doubles && dex.gen >= 5 && dex.moves.get('grasspledge').exists,
    setup: (view, scarf) => {
      const battle = battleIn(view, [mon('Blissey', ['splash'], { item: scarf ? 'Choice Scarf' : '' }), mon('Blissey', ['splash'])],
        [mon('Smeargle', ['waterpledge', 'splash']), mon('Smeargle', ['grasspledge', 'splash'])]);
      battle.makeChoices('move splash, move splash', 'move waterpledge 1, move grasspledge 1');
      return battle;
    },
  },
];

const SPEEDS = [100, 257, 412];

describe.each(RULE_VIEWS.filter(view => view.dex.gen >= 2))('a race Speed with effects equals the simulator\'s action Speed: $name', view => {
  const dex = asDex(view);
  for (const scarf of [false, true]) {
    if (scarf && !hasScarf(dex)) continue;
    for (const factor of FACTORS.filter(entry => entry.applies(dex, view))) {
      test(`${factor.title}, Scarf ${scarf ? 'on' : 'off'}`, () => {
        const battle = factor.setup(view, scarf);
        const holder = leadOf(battle);
        if (factor.effects.volatile) {
          expect(holder.volatiles[factor.effects.volatile], 'the paradox volatile started').toBeDefined();
          expect(holder.volatiles[factor.effects.volatile].bestStat).toBe('spe');
        }
        if (factor.effects.stage) expect(holder.boosts.spe).toBe(factor.effects.stage);
        if (factor.effects.status) expect(holder.status).toBe(factor.effects.status);
        for (const id of factor.effects.sideConditions ?? []) expect(holder.side.sideConditions[id], 'the side condition stands').toBeDefined();
        for (const speed of SPEEDS) {
          holder.storedStats.spe = speed;
          expect(raceSpeed(dex, speed, scarf, [factor.effects]), `Speed ${speed}`).toBe(holder.getActionSpeed());
        }
      });
    }
  }
});

const hasRoom = (dex: RulesDex) => dex.moves.get('trickroom').exists && dex.moves.get('trickroom').gen <= dex.gen;
const putRoom = (battle: Battle): void => void battle.field.addPseudoWeather('trickroom', battle.sides[1].active[0]!);
const ROOM_VIEWS = RULE_VIEWS.filter(view => hasRoom(asDex(view)));

describe.each(ROOM_VIEWS)('a race Speed under Trick Room equals the simulator\'s action Speed: $name', view => {
  const dex = asDex(view);
  for (const scarf of [false, true]) {
    if (scarf && !hasScarf(dex)) continue;
    const bare = () => battleIn(view, team(view, ['Smeargle', ['splash'], { item: scarf ? 'Choice Scarf' : '' }]), team(view, ['Smeargle', ['splash']]));
    const factors = FACTORS.filter(entry => entry.applies(dex, view)).map(entry => ({ title: entry.title, effects: [entry.effects], setup: () => entry.setup(view, scarf) }));
    for (const factor of [{ title: 'no effect', effects: undefined, setup: bare }, ...factors]) {
      test(`${factor.title}, Scarf ${scarf ? 'on' : 'off'}`, () => {
        const battle = factor.setup();
        putRoom(battle);
        const holder = leadOf(battle);
        for (const speed of [...SPEEDS, 1808, 1809, 2000]) {
          holder.storedStats.spe = speed;
          expect(raceSpeed(dex, speed, scarf, factor.effects, 'max', true), `Speed ${speed}`).toBe(holder.getActionSpeed());
        }
      });
    }
  }
});

describe.each(ROOM_VIEWS)('the simulator moves the slower Speed first under Trick Room: $name', view => {
  const dex = asDex(view);
  const slow: Parameters<typeof mon> = ['Smeargle', ['splash'], { nature: 'Brave', ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 0 } }];
  const fast: Parameters<typeof mon> = ['Smeargle', ['splash'], { nature: 'Jolly', evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 252 } }];
  const statOf = (lead: Parameters<typeof mon>) => leadOf(battleIn(view, team(view, lead), team(view, ['Smeargle', ['splash']]))).storedStats.spe;
  const movedFirst = (room: boolean) => {
    const battle = battleIn(view, team(view, slow), team(view, fast));
    if (room) putRoom(battle);
    play(battle, view, 'move splash');
    return battle.log.find(line => /^\|move\|p[12]a/.test(line))!.slice(6, 8);
  };

  test('the order reads the action Speed raceSpeed reads, in the room and out of it', () => {
    expect(movedFirst(false)).toBe('p2');
    expect(movedFirst(true)).toBe('p1');
    expect(raceSpeed(dex, statOf(slow), false, undefined, 'max', true)).toBeGreaterThan(raceSpeed(dex, statOf(fast), false, undefined, 'min', true));
    expect(raceSpeed(dex, statOf(slow), false)).toBeLessThan(raceSpeed(dex, statOf(fast), false));
  });

  test.runIf(hasScarf(dex))('a Choice Scarf moves its holder first out of the room and last in it, at equal base Speed', () => {
    const plain: Parameters<typeof mon> = ['Smeargle', ['splash']];
    const scarfedFirst = (room: boolean) => {
      const battle = battleIn(view, team(view, ['Smeargle', ['splash'], { item: 'Choice Scarf' }]), team(view, plain));
      if (room) putRoom(battle);
      play(battle, view, 'move splash');
      return battle.log.find(line => /^\|move\|p[12]a/.test(line))!.slice(6, 8) === 'p1';
    };
    expect(scarfedFirst(false)).toBe(true);
    expect(scarfedFirst(true)).toBe(false);
    const stat = statOf(plain);
    expect(raceSpeed(dex, stat, true)).toBeGreaterThan(raceSpeed(dex, stat, false));
    expect(raceSpeed(dex, stat, true, undefined, 'max', true)).toBeLessThan(raceSpeed(dex, stat, false, undefined, 'max', true));
  });
});

describe('every factor class of the table has a twin row', () => {
  test('the factors the twin plays are the factor classes, the Scarf item and the stage aside', () => {
    const classes = Object.keys(CLASSES).filter(id => CLASSES[id].class === 'factor' && id !== 'choicescarf').sort();
    expect([...new Set(FACTORS.flatMap(factor => factor.handlers))].sort()).toEqual(classes);
  });
});

describe('raceSpeed reads a list of effects by its pick', () => {
  const dex = asDex(SINGLES_VIEWS[8]);
  const plain: RaceSpeedEffects = {};
  const tailwind: RaceSpeedEffects = { sideConditions: ['tailwind'] };

  test('the winner reads the faster entry, the loser the slower', () => {
    expect(raceSpeed(dex, 300, false, [plain, tailwind], 'max')).toBe(600);
    expect(raceSpeed(dex, 300, false, [plain, tailwind], 'min')).toBe(300);
    expect(raceSpeed(dex, 300, true, [plain, tailwind], 'min')).toBe(450);
  });

  test('under Trick Room the slower entry is the one that moves first: the entries read by the room\'s action Speed', () => {
    expect(raceSpeed(dex, 300, false, [plain, tailwind], 'max', true)).toBe(raceSpeed(dex, 300, false, undefined, 'max', true));
    expect(raceSpeed(dex, 300, false, [plain, tailwind], 'min', true)).toBe(raceSpeed(dex, 600, false, undefined, 'max', true));
  });

  test('an effect-less race keeps the plain and the Scarf path', () => {
    expect(raceSpeed(dex, 300, false)).toBe(300);
    expect(raceSpeed(dex, 300, true)).toBe(450);
    expect(raceSpeed(dex, 300, false, undefined, 'min')).toBe(300);
  });

  test('one key reads the same value in any call order across other keys', () => {
    const first = raceSpeed(dex, 257, true, [{ stage: 1 }]);
    raceSpeed(dex, 257, true, [{ volatile: 'protosynthesis' }]);
    raceSpeed(dex, 412, false, [tailwind]);
    expect(raceSpeed(dex, 257, true, [{ stage: 1 }])).toBe(first);
  });
});

type Kind = 'singles' | 'doubles';
const KINDS: Kind[] = ['singles', 'doubles'];

const sceneLog = (kind: Kind, tier: string, gen: number, setup: string[], turn: string[]) => [
  '|player|p1|Alice|', '|player|p2|Bob|', '|teamsize|p1|2', '|teamsize|p2|2',
  `|gen|${gen}`, `|gametype|${kind}`, `|tier|${tier}`, '|start',
  ...setup, '|turn|1', ...turn, '|turn|2',
].join('\n');
const racesOf = (log: string) => parseReplayLogWithObservations(log).speedOrders;

describe('the parser records the Speed effects the loser stood under', () => {
  test('925992 t35: Walking Wake under Protosynthesis Speed falls to Zamazenta and the race records the paradox', () => {
    const log = sceneLog('singles', '[Gen 9] OU', 9, [
      '|switch|p1a: Wake|Walking Wake|100/100', '|-activate|p1a: Wake|ability: Protosynthesis', '|-start|p1a: Wake|protosynthesisspe',
      '|switch|p2a: Zam|Zamazenta|100/100',
    ], ['|move|p2a: Zam|Close Combat|p1a: Wake', '|-damage|p1a: Wake|0 fnt', '|faint|p1a: Wake']);
    expect(racesOf(log)).toEqual([{
      firstSide: 'p2', firstSpecies: 'Zamazenta', secondSide: 'p1', secondSpecies: 'Walking Wake', turn: 1, knockOut: true,
      secondSpeed: [{ volatile: 'protosynthesis' }],
    }]);
  });

  test('a paradox volatile that boosts Attack records no Speed effect', () => {
    const log = sceneLog('singles', '[Gen 9] OU', 9, [
      '|switch|p1a: Wake|Walking Wake|100/100', '|-activate|p1a: Wake|ability: Protosynthesis', '|-start|p1a: Wake|protosynthesisatk',
      '|switch|p2a: Zam|Zamazenta|100/100',
    ], ['|move|p2a: Zam|Close Combat|p1a: Wake', '|-damage|p1a: Wake|0 fnt', '|faint|p1a: Wake']);
    expect(racesOf(log).map(race => race.secondSpeed)).toEqual([undefined]);
  });

  test('Neutralizing Gas on the field: no paradox factor on the loser', () => {
    const log = sceneLog('singles', '[Gen 9] OU', 9, [
      '|switch|p1a: Wake|Walking Wake|100/100', '|-activate|p1a: Wake|ability: Protosynthesis', '|-start|p1a: Wake|protosynthesisspe',
      '|switch|p2a: Wee|Weezing-Galar, M|100/100', '|-ability|p2a: Wee|Neutralizing Gas',
    ], ['|move|p2a: Wee|Sludge Bomb|p1a: Wake', '|-damage|p1a: Wake|0 fnt', '|faint|p1a: Wake']);
    const races = racesOf(log);
    expect(races).toHaveLength(1);
    expect(races[0].secondSpeed).toBeUndefined();
  });

  test('a VGC knock-out across the field on a victim under its side\'s Tailwind records the Tailwind', () => {
    const log = sceneLog('doubles', '[Gen 9] Doubles OU', 9, [
      '|switch|p1a: Zam|Zamazenta|100/100', '|switch|p1b: Gar|Garchomp, M|100/100',
      '|switch|p2a: King|Kingambit, M|100/100', '|switch|p2b: Gho|Gholdengo|100/100',
      '|-sidestart|p2: Bob|move: Tailwind',
    ], ['|move|p1a: Zam|Close Combat|p2b: Gho', '|-damage|p2b: Gho|0 fnt', '|faint|p2b: Gho']);
    expect(racesOf(log)).toEqual([{
      firstSide: 'p1', firstSpecies: 'Zamazenta', secondSide: 'p2', secondSpecies: 'Gholdengo', turn: 1, knockOut: true,
      secondSpeed: [{ sideConditions: ['tailwind'] }],
    }]);
  });

  const doubles = (turn: string[]) => sceneLog('doubles', '[Gen 9] Doubles OU', 9, [
    '|switch|p1a: Zam|Zamazenta|100/100', '|switch|p1b: Gar|Garchomp, M|100/100',
    '|switch|p2a: King|Kingambit, M|100/100', '|switch|p2b: Gho|Gholdengo|100/100',
  ], turn);
  const pair = (first: string, second: string, extra: object = {}) => ({
    firstSide: first === 'Zamazenta' ? 'p1' : 'p2', firstSpecies: first, secondSide: first === 'Zamazenta' ? 'p2' : 'p1', secondSpecies: second, turn: 1, ...extra,
  });

  test('the loser\'s partner sets Tailwind after the first mover acted: no effect', () => {
    const races = racesOf(doubles([
      '|move|p1a: Zam|Close Combat|p2a: King', '|-damage|p2a: King|50/100',
      '|move|p2b: Gho|Tailwind|p2b: Gho', '|-sidestart|p2: Bob|move: Tailwind',
      '|move|p2a: King|Iron Head|p1a: Zam', '|-damage|p1a: Zam|60/100',
    ]));
    expect(races).toEqual([pair('Zamazenta', 'Gholdengo'), pair('Zamazenta', 'Kingambit'), pair('Gholdengo', 'Kingambit', { secondSide: 'p2' })]);
  });

  test('the loser\'s partner sets Tailwind before the first mover acted: from Generation 8 on the loser raced with it', () => {
    const races = racesOf(doubles([
      '|move|p2b: Gho|Tailwind|p2b: Gho', '|-sidestart|p2: Bob|move: Tailwind',
      '|move|p1a: Zam|Close Combat|p2a: King', '|-damage|p2a: King|50/100',
      '|move|p2a: King|Iron Head|p1a: Zam', '|-damage|p1a: Zam|60/100',
    ]));
    expect(races).toEqual([pair('Gholdengo', 'Zamazenta'), pair('Gholdengo', 'Kingambit', { secondSide: 'p2' }), pair('Zamazenta', 'Kingambit', { secondSpeed: [{ sideConditions: ['tailwind'] }] })]);
  });

  test.each(KINDS)('a Speed stage on the loser enters its race: %s', kind => {
    const lead = kind === 'singles'
      ? ['|switch|p1a: Zam|Zamazenta|100/100', '|switch|p2a: King|Kingambit, M|100/100', '|-boost|p2a: King|spe|1']
      : ['|switch|p1a: Zam|Zamazenta|100/100', '|switch|p1b: Gar|Garchomp, M|100/100', '|switch|p2a: Gho|Gholdengo|100/100', '|switch|p2b: King|Kingambit, M|100/100', '|-boost|p2b: King|spe|1'];
    const victim = kind === 'singles' ? 'p2a: King' : 'p2b: King';
    const log = sceneLog(kind, kind === 'singles' ? '[Gen 9] OU' : '[Gen 9] Doubles OU', 9, lead,
      ['|move|p1a: Zam|Close Combat|' + victim, `|-damage|${victim}|0 fnt`, `|faint|${victim}`]);
    expect(racesOf(log).map(race => race.secondSpeed)).toEqual([[{ stage: 1 }]]);
  });

  test.each(KINDS)('a loser slowed by a stage or paralysis keeps its knock-out race with the effect recorded: %s', kind => {
    const slowed = (line: string) => {
      const lead = kind === 'singles'
        ? ['|switch|p1a: Zam|Zamazenta|100/100', '|switch|p2a: King|Kingambit, M|100/100', line.replace('X', 'p2a: King')]
        : ['|switch|p1a: Zam|Zamazenta|100/100', '|switch|p1b: Gar|Garchomp, M|100/100', '|switch|p2a: Gho|Gholdengo|100/100', '|switch|p2b: King|Kingambit, M|100/100', line.replace('X', 'p2b: King')];
      const victim = kind === 'singles' ? 'p2a: King' : 'p2b: King';
      return racesOf(sceneLog(kind, kind === 'singles' ? '[Gen 9] OU' : '[Gen 9] Doubles OU', 9, lead,
        ['|move|p1a: Zam|Close Combat|' + victim, `|-damage|${victim}|0 fnt`, `|faint|${victim}`]));
    };
    const lost = (secondSpeed: object[]) => [{ firstSide: 'p1', firstSpecies: 'Zamazenta', secondSide: 'p2', secondSpecies: 'Kingambit', turn: 1, knockOut: true, secondSpeed }];
    expect(slowed('|-status|X|par')).toEqual(lost([{ status: 'par' }]));
    expect(slowed('|-unboost|X|spe|1')).toEqual(lost([{ stage: -1 }]));
  });

  test('a loser paralysed at the first mover\'s action and cured before its own keeps the race with the paralysis', () => {
    const log = sceneLog('singles', '[Gen 9] OU', 9, [
      '|switch|p1a: Zam|Zamazenta|100/100', '|switch|p2a: King|Kingambit, M|100/100', '|-status|p2a: King|par',
    ], [
      '|move|p1a: Zam|Close Combat|p2a: King', '|-damage|p2a: King|50/100', '|-curestatus|p2a: King|par',
      '|move|p2a: King|Iron Head|p1a: Zam', '|-damage|p1a: Zam|60/100',
    ]);
    expect(racesOf(log).map(race => race.secondSpeed)).toEqual([[{ status: 'par' }]]);
  });

  test('Gen 1 records no Speed effect and Gen 2 a stage; a paralysed loser drops the race in Gen 1 only', () => {
    const gen = (n: number, setup: string[]) => racesOf(sceneLog('singles', `[Gen ${n}] OU`, n, [
      '|switch|p1a: Zap|Zapdos|100/100', '|switch|p2a: Snor|Snorlax, M|100/100', ...setup,
    ], ['|move|p1a: Zap|Thunderbolt|p2a: Snor', '|-damage|p2a: Snor|50/100', '|move|p2a: Snor|Body Slam|p1a: Zap', '|-damage|p1a: Zap|60/100']));
    expect(gen(1, ['|-boost|p2a: Snor|spe|1']).map(race => race.secondSpeed)).toEqual([undefined]);
    expect(gen(2, ['|-boost|p2a: Snor|spe|1']).map(race => race.secondSpeed)).toEqual([[{ stage: 1 }]]);
    expect(gen(1, ['|-status|p2a: Snor|par'])).toEqual([]);
    expect(gen(2, ['|-status|p2a: Snor|par']).map(race => race.secondSpeed)).toEqual([[{ status: 'par' }]]);
  });
});

describe('the parser records the Speed effects the winner stood under', () => {
  const duel = (kind: Kind, setup: string[], turn: string[], gen = 9) => {
    const lead = kind === 'singles'
      ? ['|switch|p1a: Zam|Zamazenta|100/100', '|switch|p2a: King|Kingambit, M|100/100']
      : ['|switch|p1a: Zam|Zamazenta|100/100', '|switch|p1b: Gar|Garchomp, M|100/100', '|switch|p2a: King|Kingambit, M|100/100', '|switch|p2b: Gho|Gholdengo|100/100'];
    return racesOf(sceneLog(kind, kind === 'singles' ? `[Gen ${gen}] OU` : '[Gen 9] Doubles OU', gen, [...lead, ...setup], turn));
  };
  const zamFirst = ['|move|p1a: Zam|Close Combat|p2a: King', '|-damage|p2a: King|50/100', '|move|p2a: King|Iron Head|p1a: Zam', '|-damage|p1a: Zam|60/100'];
  const race = (extra: object = {}) => ({ firstSide: 'p1', firstSpecies: 'Zamazenta', secondSide: 'p2', secondSpecies: 'Kingambit', turn: 1, ...extra });

  test.each(KINDS)('a Speed stage on the winner enters its race, and so does the stage of both movers: %s', kind => {
    expect(duel(kind, ['|-boost|p1a: Zam|spe|2'], zamFirst)).toEqual([race({ firstSpeed: [{ stage: 2 }] })]);
    expect(duel(kind, ['|-boost|p1a: Zam|spe|2', '|-boost|p2a: King|spe|1'], zamFirst))
      .toEqual([race({ firstSpeed: [{ stage: 2 }], secondSpeed: [{ stage: 1 }] })]);
  });

  test.each(KINDS)('a winner that is paralysed or at a negative stage keeps its race with the effect recorded: %s', kind => {
    expect(duel(kind, ['|-status|p1a: Zam|par'], zamFirst)).toEqual([race({ firstSpeed: [{ status: 'par' }] })]);
    expect(duel(kind, ['|-unboost|p1a: Zam|spe|1'], zamFirst)).toEqual([race({ firstSpeed: [{ stage: -1 }] })]);
    expect(duel(kind, ['|-status|p1a: Zam|par', '|-boost|p1a: Zam|spe|1'], zamFirst))
      .toEqual([race({ firstSpeed: [{ stage: 1, status: 'par' }] })]);
  });

  test('a winner under its side\'s Tailwind keeps its race with the effect recorded (VGC)', () => {
    expect(duel('doubles', ['|-sidestart|p1: Alice|move: Tailwind'], zamFirst)).toEqual([race({ firstSpeed: [{ sideConditions: ['tailwind'] }] })]);
  });

  test('a winner\'s partner sets Tailwind before the winner acted: from Generation 8 on the winner raced with it (VGC)', () => {
    const races = duel('doubles', [], [
      '|move|p1b: Gar|Tailwind|p1b: Gar', '|-sidestart|p1: Alice|move: Tailwind', ...zamFirst,
    ]);
    expect(races).toEqual([
      { firstSide: 'p1', firstSpecies: 'Garchomp', secondSide: 'p1', secondSpecies: 'Zamazenta', turn: 1 },
      { firstSide: 'p1', firstSpecies: 'Garchomp', secondSide: 'p2', secondSpecies: 'Kingambit', turn: 1 },
      race({ firstSpeed: [{ sideConditions: ['tailwind'] }] }),
    ]);
  });

  test('925992 t35 mirrored: a winner under Protosynthesis Speed keeps the race with the paradox, by a move and by a knock-out', () => {
    const lead = ['|switch|p1a: Wake|Walking Wake|100/100', '|-activate|p1a: Wake|ability: Protosynthesis', '|-start|p1a: Wake|protosynthesisspe', '|switch|p2a: Zam|Zamazenta|100/100'];
    const wake = (turn: string[]) => racesOf(sceneLog('singles', '[Gen 9] OU', 9, lead, turn));
    const pairOf = { firstSide: 'p1', firstSpecies: 'Walking Wake', secondSide: 'p2', secondSpecies: 'Zamazenta', turn: 1, firstSpeed: [{ volatile: 'protosynthesis' }] };
    expect(wake(['|move|p1a: Wake|Hydro Steam|p2a: Zam', '|-damage|p2a: Zam|50/100', '|move|p2a: Zam|Close Combat|p1a: Wake', '|-damage|p1a: Wake|60/100']))
      .toEqual([pairOf]);
    expect(wake(['|move|p1a: Wake|Hydro Steam|p2a: Zam', '|-damage|p2a: Zam|0 fnt', '|faint|p2a: Zam']))
      .toEqual([{ ...pairOf, knockOut: true }]);
  });

  test('a winner whose paradox boosts Attack, or whose ability Neutralizing Gas holds down, records no Speed effect', () => {
    const lead = (stat: string) => ['|switch|p1a: Wake|Walking Wake|100/100', '|-activate|p1a: Wake|ability: Protosynthesis', `|-start|p1a: Wake|protosynthesis${stat}`, '|switch|p2a: Wee|Weezing-Galar, M|100/100'];
    const turn = ['|move|p1a: Wake|Hydro Steam|p2a: Wee', '|-damage|p2a: Wee|50/100', '|move|p2a: Wee|Sludge Bomb|p1a: Wake', '|-damage|p1a: Wake|60/100'];
    const wake = (setup: string[]) => racesOf(sceneLog('singles', '[Gen 9] OU', 9, setup, turn));
    const kept = { firstSide: 'p1', firstSpecies: 'Walking Wake', secondSide: 'p2', secondSpecies: 'Weezing-Galar', turn: 1 };
    expect(wake(lead('atk'))).toEqual([kept]);
    expect(wake([...lead('spe'), '|-ability|p2a: Wee|Neutralizing Gas'])).toEqual([kept]);
  });

  test('Gen 2 records a stage on the winner and Gen 1, which keeps Speed in modifiedStats, drops the race', () => {
    const gen = (n: number) => racesOf(sceneLog('singles', `[Gen ${n}] OU`, n, [
      '|switch|p1a: Zap|Zapdos|100/100', '|switch|p2a: Snor|Snorlax, M|100/100', '|-boost|p1a: Zap|spe|1',
    ], ['|move|p1a: Zap|Thunderbolt|p2a: Snor', '|-damage|p2a: Snor|50/100', '|move|p2a: Snor|Body Slam|p1a: Zap', '|-damage|p1a: Zap|60/100']));
    expect(gen(2).map(race => race.firstSpeed)).toEqual([[{ stage: 1 }]]);
    expect(gen(1)).toEqual([]);
  });
});

describe('the parser reads Quick Feet, Slow Start and the Grass Pledge swamp', () => {
  const SIDES: Record<Kind, { own: string[]; foe: string[] }> = {
    singles: { own: ['|switch|p1a: Jol|Jolteon|100/100'], foe: ['|switch|p2a: King|Kingambit, M|100/100'] },
    doubles: {
      own: ['|switch|p1a: Jol|Jolteon|100/100', '|switch|p1b: Gar|Garchomp, M|100/100'],
      foe: ['|switch|p2a: King|Kingambit, M|100/100', '|switch|p2b: Gho|Gholdengo|100/100'],
    },
  };
  const tier = (kind: Kind, gen = 9) => (kind === 'singles' ? `[Gen ${gen}] OU` : `[Gen ${gen}] Doubles OU`);
  const jolteonFirst = ['|move|p1a: Jol|Thunderbolt|p2a: King', '|-damage|p2a: King|50/100', '|move|p2a: King|Iron Head|p1a: Jol', '|-damage|p1a: Jol|60/100'];
  const jolteonFell = ['|move|p2a: King|Iron Head|p1a: Jol', '|-damage|p1a: Jol|0 fnt', '|faint|p1a: Jol'];
  const scene = (kind: Kind, setup: string[], turn: string[]) => racesOf(sceneLog(kind, tier(kind), 9, [...SIDES[kind].own, ...SIDES[kind].foe, ...setup], turn));
  const jolteonWon = (extra: object = {}) => ({ firstSide: 'p1', firstSpecies: 'Jolteon', secondSide: 'p2', secondSpecies: 'Kingambit', turn: 1, ...extra });
  const jolteonLost = (extra: object = {}) => ({ firstSide: 'p2', firstSpecies: 'Kingambit', secondSide: 'p1', secondSpecies: 'Jolteon', turn: 1, knockOut: true, ...extra });

  test.each(KINDS)('a statused Jolteon that may have Quick Feet drops the race it won: %s', kind => {
    expect(scene(kind, ['|-status|p1a: Jol|brn'], jolteonFirst)).toEqual([]);
    expect(scene(kind, ['|-status|p1a: Jol|par'], jolteonFirst)).toEqual([]);
  });

  test.each(KINDS)('a Jolteon whose other ability is shown, or that bears no status, keeps the race it won: %s', kind => {
    expect(scene(kind, ['|-status|p1a: Jol|brn', '|-ability|p1a: Jol|Volt Absorb'], jolteonFirst)).toEqual([jolteonWon()]);
    expect(scene(kind, [], jolteonFirst)).toEqual([jolteonWon()]);
  });

  test.each(KINDS)('a first mover statused at the turn\'s start and cured before its action still drops the race: %s', kind => {
    expect(scene(kind, ['|-status|p1a: Jol|brn'], ['|-curestatus|p1a: Jol|brn', ...jolteonFirst])).toEqual([]);
  });

  test.each(KINDS)('a statused loser that may have Quick Feet keeps the race it lost: %s', kind => {
    expect(scene(kind, ['|-status|p1a: Jol|brn'], jolteonFell)).toEqual([jolteonLost()]);
  });

  test.each(KINDS)('a revealed Quick Feet under paralysis is one factor, on the winner and on the loser: %s', kind => {
    const quick = ['|-status|p1a: Jol|par', '|-ability|p1a: Jol|Quick Feet'];
    expect(scene(kind, quick, jolteonFirst)).toEqual([jolteonWon({ firstSpeed: [{ ability: 'quickfeet', status: 'par' }] })]);
    expect(scene(kind, quick, jolteonFell)).toEqual([jolteonLost({ secondSpeed: [{ ability: 'quickfeet', status: 'par' }] })]);
  });

  test.each(KINDS)('a revealed Quick Feet without a status records nothing, and Neutralizing Gas leaves paralysis recorded: %s', kind => {
    expect(scene(kind, ['|-ability|p1a: Jol|Quick Feet'], jolteonFirst)).toEqual([jolteonWon()]);
    expect(scene(kind, ['|-status|p1a: Jol|par', '|-ability|p1a: Jol|Quick Feet', '|-ability|p2a: King|Neutralizing Gas'], jolteonFell))
      .toEqual([jolteonLost({ secondSpeed: [{ status: 'par' }] })]);
  });

  const regigigas = (kind: Kind, gen: number, setup: string[], turn: string[]) => {
    const own = gen === 4 ? 'Garchomp, M' : 'Zamazenta';
    const lead = kind === 'singles'
      ? [`|switch|p1a: Zam|${own}|100/100`, '|switch|p2a: Regi|Regigigas|100/100']
      : [`|switch|p1a: Zam|${own}|100/100`, '|switch|p1b: Gar|Garchomp, M|100/100', '|switch|p2a: Regi|Regigigas|100/100', '|switch|p2b: Gho|Blissey, F|100/100'];
    return racesOf(sceneLog(kind, tier(kind, gen), gen, [...lead, ...setup], turn));
  };
  const regiFell = ['|move|p1a: Zam|Close Combat|p2a: Regi', '|-damage|p2a: Regi|0 fnt', '|faint|p2a: Regi'];
  const regiFirst = ['|move|p2a: Regi|Body Slam|p1a: Zam', '|-damage|p1a: Zam|50/100', '|move|p1a: Zam|Close Combat|p2a: Regi', '|-damage|p2a: Regi|60/100'];
  const slowStart = '|-start|p2a: Regi|ability: Slow Start';

  test.each([9, 4].flatMap(gen => KINDS.map(kind => [gen, kind] as const)))('Slow Start on the loser enters its race: Gen %i %s', (gen, kind) => {
    const races = regigigas(kind, gen, [slowStart], regiFell);
    expect(races).toHaveLength(1);
    expect(races[0].secondSpeed).toEqual([{ ability: 'slowstart' }]);
  });

  test.each(KINDS)('Slow Start on the winner enters its race: %s', kind => {
    const races = regigigas(kind, 9, [slowStart], regiFirst);
    expect(races.map(race => [race.firstSpecies, race.firstSpeed])).toEqual([['Regigigas', [{ ability: 'slowstart' }]]]);
  });

  test.each(KINDS)('Slow Start enters no race once its end line stood, and again after the next start: %s', kind => {
    expect(regigigas(kind, 9, [slowStart, '|-end|p2a: Regi|Slow Start'], regiFell)[0].secondSpeed).toBeUndefined();
    expect(regigigas(kind, 9, [slowStart, '|-end|p2a: Regi|Slow Start|[silent]'], regiFell)[0].secondSpeed).toBeUndefined();
    expect(regigigas(kind, 9, [slowStart, '|-end|p2a: Regi|Slow Start', slowStart], regiFell)[0].secondSpeed).toEqual([{ ability: 'slowstart' }]);
  });

  test.each(KINDS)('a Slow Start that Neutralizing Gas holds down enters no race: %s', kind => {
    const gas = '|-ability|p1a: Zam|Neutralizing Gas';
    expect(regigigas(kind, 9, [slowStart, gas], regiFell)[0].secondSpeed).toBeUndefined();
  });

  test.each([5, 9].map(gen => [gen] as const))('the Grass Pledge swamp on the loser\'s side enters its race, and on the winner\'s: Gen %i doubles', gen => {
    const lead = ['|switch|p1a: Zam|Zamazenta|100/100', '|switch|p1b: Gar|Garchomp, M|100/100', '|switch|p2a: King|Kingambit, M|100/100', '|switch|p2b: Gho|Gholdengo|100/100'];
    const swamp = (side: 'p1' | 'p2') => racesOf(sceneLog('doubles', tier('doubles', gen), gen, [...lead, `|-sidestart|${side}: ${side === 'p1' ? 'Alice' : 'Bob'}|Grass Pledge`],
      ['|move|p1a: Zam|Close Combat|p2a: King', '|-damage|p2a: King|50/100', '|move|p2a: King|Iron Head|p1a: Zam', '|-damage|p1a: Zam|60/100']));
    expect(swamp('p2')).toEqual([expect.objectContaining({ secondSpeed: [{ sideConditions: ['grasspledge'] }] })]);
    expect(swamp('p1')).toEqual([expect.objectContaining({ firstSpeed: [{ sideConditions: ['grasspledge'] }] })]);
  });
});

describe('the parser reads a race under Trick Room on the room\'s action Speed', () => {
  const GENS = [4, 5, 6, 7, 8, 9];
  const ROOM = '|-fieldstart|move: Trick Room';
  const CASES = GENS.flatMap(gen => KINDS.map(kind => [gen, kind] as const));
  const tier = (kind: Kind, gen: number) => (kind === 'singles' ? `[Gen ${gen}] OU` : `[Gen ${gen}] Doubles OU`);
  const scene = (kind: Kind, gen: number, setup: string[], turn: string[], own = 'Garchomp, M', foe = 'Gengar, M', format = tier(kind, gen)) => racesOf(sceneLog(
    kind, format, gen, [
      `|switch|p1a: Own|${own}|100/100`, ...(kind === 'doubles' ? ['|switch|p1b: Bli|Blissey, F|100/100'] : []),
      `|switch|p2a: Foe|${foe}|100/100`, ...(kind === 'doubles' ? ['|switch|p2b: Sno|Snorlax, M|100/100'] : []), ...setup,
    ], turn));
  const ownFirst = ['|move|p1a: Own|Crunch|p2a: Foe', '|-damage|p2a: Foe|50/100', '|move|p2a: Foe|Shadow Ball|p1a: Own', '|-damage|p1a: Own|60/100'];
  const foeFell = ['|move|p1a: Own|Crunch|p2a: Foe', '|-damage|p2a: Foe|0 fnt', '|faint|p2a: Foe'];
  const pair = (extra: object = {}, own = 'Garchomp', foe = 'Gengar') => ({ firstSide: 'p1', firstSpecies: own, secondSide: 'p2', secondSpecies: foe, turn: 1, ...extra });

  test.each(CASES)('a race the room stood over at the turn\'s start and at the first mover\'s action carries the flag, by a move and a knock-out: Gen %i %s', (gen, kind) => {
    expect(scene(kind, gen, [ROOM], ownFirst)).toEqual([pair({ trickRoom: true })]);
    expect(scene(kind, gen, [ROOM], foeFell)).toEqual([pair({ trickRoom: true, knockOut: true })]);
    expect(scene(kind, gen, [ROOM], [...ownFirst, '|-fieldend|move: Trick Room'])).toEqual([pair({ trickRoom: true })]);
  });

  test.each(CASES)('a race without the room carries no flag, and a room that goes up after the pair acted leaves it plain: Gen %i %s', (gen, kind) => {
    expect(scene(kind, gen, [], ownFirst)).toEqual([pair()]);
    expect(scene(kind, gen, [], [...ownFirst, ROOM])).toEqual([pair()]);
  });

  test.each(CASES)('a room that ends or starts before the first mover acted drops the race: Gen %i %s', (gen, kind) => {
    expect(scene(kind, gen, [ROOM], ['|-fieldend|move: Trick Room', ...ownFirst])).toEqual([]);
    expect(scene(kind, gen, [], [ROOM, ...ownFirst])).toEqual([]);
  });

  test.each(CASES)('a winner raised by Tailwind keeps its race under the room, the raise recorded: Gen %i %s', (gen, kind) => {
    expect(scene(kind, gen, [ROOM, '|-sidestart|p1: Alice|move: Tailwind'], ownFirst))
      .toEqual([pair({ trickRoom: true, firstSpeed: [{ sideConditions: ['tailwind'] }] })]);
  });

  test.each(CASES)('paralysis or a negative stage on either mover keeps the race with the effect recorded: Gen %i %s', (gen, kind) => {
    const par = [{ status: 'par' }];
    expect(scene(kind, gen, [ROOM, '|-status|p1a: Own|par'], ownFirst)).toEqual([pair({ trickRoom: true, firstSpeed: par })]);
    expect(scene(kind, gen, [ROOM, '|-unboost|p1a: Own|spe|1'], ownFirst)).toEqual([pair({ trickRoom: true, firstSpeed: [{ stage: -1 }] })]);
    expect(scene(kind, gen, [ROOM, '|-status|p2a: Foe|par'], ownFirst)).toEqual([pair({ trickRoom: true, secondSpeed: par })]);
    expect(scene(kind, gen, [ROOM, '|-unboost|p2a: Foe|spe|1'], ownFirst)).toEqual([pair({ trickRoom: true, secondSpeed: [{ stage: -1 }] })]);
    expect(scene(kind, gen, ['|-status|p1a: Own|par'], ownFirst)).toEqual([pair({ firstSpeed: par })]);
    expect(scene(kind, gen, ['|-status|p2a: Foe|par'], ownFirst)).toEqual([pair({ secondSpeed: par })]);
  });

  test.each(CASES)('a possible Swift Swim drops the loser under the room and the winner out of it: Gen %i %s', (gen, kind) => {
    const rain = '|-weather|RainDance';
    expect(scene(kind, gen, [ROOM, rain], ownFirst, 'Kingdra, M')).toEqual([pair({ trickRoom: true }, 'Kingdra')]);
    expect(scene(kind, gen, [ROOM, rain], ownFirst, 'Garchomp, M', 'Kingdra, M')).toEqual([]);
    expect(scene(kind, gen, [rain], ownFirst, 'Kingdra, M')).toEqual([]);
    expect(scene(kind, gen, [rain], ownFirst, 'Garchomp, M', 'Kingdra, M')).toEqual([pair({}, 'Garchomp', 'Kingdra')]);
  });

  test.each(KINDS)('a statused Jolteon that may have Quick Feet keeps the race it won under the room and drops the one it lost: %s', kind => {
    expect(scene(kind, 9, [ROOM, '|-status|p1a: Own|brn'], ownFirst, 'Jolteon')).toEqual([pair({ trickRoom: true }, 'Jolteon')]);
    expect(scene(kind, 9, [ROOM, '|-status|p2a: Foe|brn'], ownFirst, 'Garchomp, M', 'Jolteon')).toEqual([]);
  });

  test.each(CASES)('a second mover that may have Stall drops the race under the room: Gen %i %s', (gen, kind) => {
    expect(scene(kind, gen, [ROOM], ownFirst, 'Garchomp, M', 'Sableye, M')).toEqual([]);
  });

  test.each(['singles', 'doubles'] as Kind[])('Champions reads the room too: %s', kind => {
    const format = kind === 'singles' ? '[Gen 9 Champions] OU' : '[Gen 9 Champions] Doubles OU';
    expect(scene(kind, 9, [ROOM], ownFirst, 'Garchomp, M', 'Gengar, M', format)).toEqual([pair({ trickRoom: true })]);
  });
});
