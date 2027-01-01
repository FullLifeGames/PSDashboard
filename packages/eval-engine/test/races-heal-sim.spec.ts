import { describe, expect, test } from 'vitest';
import { Battle, Teams, toID } from '@pkmn/sim';
import type { PokemonSet } from '@pkmn/sim';
import { healProfile, type HealLump, type HealProfile } from '../src/score/heal-profile';
import { raceClocks, raceSide } from '../src/score/races';
import { fingerprint } from '../src/sim-ask';
import { loadSimMods } from '../src/forward/sim-mods';
import { playDuel, type Fighter } from './heal-duel';
import { set } from './move-oracle';
import { battleOf } from './power-oracle';

await loadSimMods('gen9championscustomgame');

const CHAMPIONS = 'gen9championscustomgame';
const FORMATS = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(gen => `gen${gen}customgame`).concat(CHAMPIONS);
const WINDOW = 12;
const everyDuel = process.env.DICE_SWEEPS === 'full';

const plain = (moves: string[], item = ''): PokemonSet => ({
  name: 'Chansey', species: 'Chansey', item, ability: '', moves, nature: '', gender: '',
  evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, level: 100,
});

function duel(format: string, moves: string[], foe = 'Chansey', float = false): Battle {
  const battle = new Battle({
    formatid: toID(format), seed: '1,2,3,4' as never,
    p1: { name: 'Healer', team: Teams.pack([plain(moves, float ? 'airballoon' : '')]) }, p2: { name: 'Foe', team: Teams.pack([{ ...plain(['harden']), name: foe, species: foe }]) },
  });
  if (battle.sides.some(side => side.requestState === 'teampreview')) battle.makeChoices('team 1', 'team 1');
  return battle;
}

interface Field { weather: string; terrain: string }

function withField(battle: Battle, field: Field): Battle {
  const foe = battle.sides[1].active[0]!;
  if (field.weather) { battle.field.setWeather(field.weather, foe); battle.field.weatherState.duration = 0; }
  if (field.terrain) { battle.field.setTerrain(field.terrain, foe); battle.field.terrainState.duration = 0; }
  return battle;
}

function gained(format: string, moveId: string, field: Field, foe: string): number {
  const battle = withField(duel(format, [moveId], foe, field.terrain !== ''), field);
  const user = battle.sides[0].active[0]!;
  for (const slot of user.moveSlots) slot.pp = slot.maxpp = 99;
  let total = 0;
  for (let turn = 0; turn < WINDOW && !battle.ended; turn++) {
    user.sethp(Math.floor(user.maxhp / 4));
    battle.sides[1].active[0]!.sethp(battle.sides[1].active[0]!.maxhp);
    const before = user.hp;
    battle.makeChoices('move 1', 'move 1');
    total += user.hp - before;
  }
  return total / (WINDOW * user.maxhp);
}

function playedRate(format: string, moveId: string, field: Field): number {
  const [weak, strong] = ['Chansey', 'Machamp'].map(foe => Math.max(0, gained(format, moveId, field, foe) - gained(format, 'harden', field, foe)));
  return Math.abs(weak - strong) > 0.005 ? 1 / 2 : weak;
}

const profileOf = (battle: Battle): HealProfile => healProfile(battle.sides[0].active[0]!, battle);
const profile = (format: string, moveId: string, field: Field): HealProfile =>
  profileOf(withField(duel(format, [moveId], 'Chansey', field.terrain !== ''), field));
const read = (format: string, moveId: string, field: Field): number => profile(format, moveId, field).rate;

function playedLump(battle: Battle): HealLump | null {
  const [user, foe] = battle.sides.map(side => side.active[0]!);
  battle.randomChance = () => false;
  const seen = { jump: 0 };
  const heal = user.heal.bind(user);
  user.heal = (...args) => {
    const from = user.hp;
    const healed = heal(...args);
    if (user.hp - from > user.maxhp / 4) seen.jump = user.hp >= user.maxhp ? 1 : (user.hp - from) / user.maxhp;
    return healed;
  };
  user.removeVolatile('confusion');
  const clicks: { size: number; delay: number; spent: number }[] = [];
  while (clicks.length < 2) {
    const click = { size: 0, delay: -1, spent: -1 };
    for (let turn = 0; turn < 5 && (click.spent < 0 || click.delay < 0); turn++) {
      for (const slot of user.moveSlots) slot.pp = slot.maxpp;
      foe.sethp(foe.maxhp);
      user.sethp(Math.floor(user.maxhp / 4));
      seen.jump = 0;
      const from = battle.log.length;
      if (!battle.choose('p1', turn ? 'move 2' : 'move 1')) battle.choose('p1', 'move 1');
      battle.choose('p2', 'move 1');
      if (click.delay < 0 && seen.jump > 0) Object.assign(click, { delay: turn, size: seen.jump });
      if (click.spent < 0 && turn && battle.log.slice(from).some(line => line.startsWith('|move|p1a') && line.includes('|Harden|'))) click.spent = turn;
    }
    if (click.delay < 0 || click.spent < 0) return null;
    clicks.push(click);
  }
  return { size: clicks[1].size, delay: clicks[1].delay, spent: [clicks[0].spent, clicks[1].spent] };
}

const shownLump = (lump: HealLump | null | undefined): string => (lump ? `${lump.size.toFixed(2)} after ${lump.delay} for ${lump.spent.join(' and ')}` : 'none');
const isEven = (lump: HealLump | null): boolean => !lump || (lump.delay === 0 && lump.spent[1] === 1);

const NONE: Field = { weather: '', terrain: '' };

describe('healProfile reads the heal the simulator plays', () => {
  test('scenes: Shore Up heals half in clear weather and two thirds in sand; Heal Pulse heals the foe, not the user', () => {
    expect(read('gen9customgame', 'shoreup', NONE)).toBeCloseTo(1 / 2, 2);
    expect(read('gen9customgame', 'shoreup', { weather: 'sandstorm', terrain: '' })).toBeCloseTo(2 / 3, 2);
    expect(read('gen9customgame', 'healpulse', NONE)).toBe(0);
    expect(read('gen9customgame', 'junglehealing', NONE)).toBeCloseTo(1 / 4, 2);
  });

  test('scenes: the Moonlight family scales with the weather the live battle has', () => {
    for (const id of ['moonlight', 'synthesis', 'morningsun']) {
      expect(read('gen9customgame', id, NONE), id).toBeCloseTo(1 / 2, 2);
      expect(read('gen9customgame', id, { weather: 'sunnyday', terrain: '' }), id).toBeCloseTo(2 / 3, 2);
      expect(read('gen9customgame', id, { weather: 'raindance', terrain: '' }), id).toBeCloseTo(1 / 4, 2);
    }
  });

  test('Strength Sap heals by the Attack of the foe: no rate of the healer alone, the proxy of one half stays', () => {
    expect(read('gen9customgame', 'strengthsap', NONE)).toBe(1 / 2);
  });

  test('the sweep: every heal move of every generation and the Champions mod, under every weather and terrain', () => {
    const mismatches: string[] = [];
    let rows = 0;
    for (const format of FORMATS) {
      const dex = duel(format, ['harden']).dex;
      const weathers = ['', ...['sunnyday', 'raindance', 'sandstorm', 'hail', 'snowscape'].filter(id => dex.conditions.get(id).exists)];
      const terrains = dex.gen >= 6 ? ['', 'grassyterrain'] : [''];
      const moves = dex.moves.all().filter(move => move.exists && !move.isNonstandard && move.flags['heal'] && !move.drain && !move.isMax && !move.isZ);
      for (const move of moves) {
        const even = isEven(playedLump(duel(format, [move.id, 'harden'])));
        for (const weather of weathers) for (const terrain of terrains) {
          const field = { weather, terrain };
          const ours = profile(format, move.id, field);
          rows++;
          if (!even) {
            const lump = playedLump(withField(duel(format, [move.id, 'harden'], 'Chansey', terrain !== ''), field));
            if (shownLump(lump) !== shownLump(ours.lump)) mismatches.push(`${format} ${move.id} ${weather || 'clear'} ${terrain || '-'}: sim ${shownLump(lump)}, healProfile ${shownLump(ours.lump)}`);
            continue;
          }
          expect(ours.lump, `${format} ${move.id}`).toBeUndefined();
          const sim = playedRate(format, move.id, field);
          if (Math.abs(sim - ours.rate) > 0.005) mismatches.push(`${format} ${move.id} ${weather || 'clear'} ${terrain || '-'}: sim ${sim.toFixed(3)}, healProfile ${ours.rate.toFixed(3)}`);
        }
      }
    }
    expect(rows).toBeGreaterThan(1000);
    expect(mismatches).toEqual([]);
  }, 600_000);

  const LUMP_MOVES = ['rest', 'wish'];
  const bodyWith = (format: string, moveId: string, extra: Partial<PokemonSet>, weather = ''): Battle => {
    const battle = battleOf(format, [set('Chansey', [moveId, 'harden'], extra)], [set('Chansey', ['harden'])]);
    if (weather) withField(battle, { weather, terrain: '' });
    return battle;
  };
  const lumpRows = (format: string, moveId: string, extra: Partial<PokemonSet>, weather = ''): string[] => {
    const [sim, ours] = [playedLump(bodyWith(format, moveId, extra, weather)), profileOf(bodyWith(format, moveId, extra, weather)).lump];
    return shownLump(sim) === shownLump(ours) ? [] : [`${format} ${moveId} ${extra.ability ?? extra.item} ${weather}: sim ${shownLump(sim)}, healProfile ${shownLump(ours)}`];
  };

  test('scenes: Rest fills the bar for three turns, Early Bird sleeps one less, a Chesto Berry wakes once, Insomnia never sleeps', () => {
    const lumpOf = (moveId: string, extra: Partial<PokemonSet> = {}) => profileOf(bodyWith('gen9customgame', moveId, extra)).lump;
    expect(lumpOf('rest')).toEqual({ size: 1, delay: 0, spent: [3, 3] });
    expect(lumpOf('rest', { ability: 'Early Bird' })).toEqual({ size: 1, delay: 0, spent: [2, 2] });
    expect(lumpOf('rest', { item: 'Chesto Berry' })).toEqual({ size: 1, delay: 0, spent: [1, 3] });
    expect(profileOf(bodyWith('gen9customgame', 'rest', { ability: 'Insomnia' }))).toEqual({ rate: 0, absorb: 0 });
    expect(lumpOf('wish')).toEqual({ size: 0.5, delay: 1, spent: [1, 1] });
  });

  test('the sweep: Rest and Wish under every ability and item of every generation and the Champions mod', () => {
    const mismatches: string[] = [];
    let rows = 0;
    for (const format of FORMATS) {
      const { dex } = duel(format, ['harden']);
      const known = (entry: { exists: boolean; isNonstandard?: unknown; gen: number }) => entry.exists && !entry.isNonstandard && entry.gen <= dex.gen;
      const abilities = dex.gen >= 3 ? dex.abilities.all().filter(known) : [];
      const items = dex.gen >= 2 ? dex.items.all().filter(known) : [];
      const picked = <T>(entries: readonly T[]): readonly T[] => (everyDuel ? entries : entries.filter((_, index) => index % 8 === dex.gen % 8));
      for (const moveId of LUMP_MOVES.filter(id => dex.moves.get(id).gen <= dex.gen)) {
        for (const { name } of picked(abilities)) for (const weather of ['', 'raindance', 'sunnyday']) { rows++; mismatches.push(...lumpRows(format, moveId, { ability: name }, weather)); }
        for (const { name } of picked(items)) { rows++; mismatches.push(...lumpRows(format, moveId, { item: name })); }
      }
    }
    expect(rows).toBeGreaterThan(1000);
    expect(mismatches).toEqual([]);
  }, 900_000);

  test.each(['gen3doublescustomgame', 'gen5doublescustomgame', 'gen9doublescustomgame', 'gen9championsdoublescustomgame', 'gen9championsvgc2026regmcbo3'])('doubles (%s): a Wish heals the slot it was made in, so its user is the healer and the partner beside it is none', format => {
    const board = () => {
      const battle = battleOf(format, [set('Chansey', ['wish', 'harden']), set('Snorlax', ['harden']), set('Magikarp', ['splash'])], [set('Chansey', ['harden']), set('Snorlax', ['harden']), set('Magikarp', ['splash'])]);
      for (const body of battle.sides[0].pokemon) body.sethp(Math.floor(body.maxhp / 4));
      return battle;
    };
    const stays = board();
    const [wisher, partner] = stays.sides[0].active.map(body => body!);
    expect(healProfile(wisher, stays).lump).toEqual({ size: Math.floor(wisher.maxhp / 2) / wisher.maxhp, delay: 1, spent: [1, 1] });
    expect(healProfile(partner, stays)).toEqual({ rate: 0, absorb: 0 });
    const before = [wisher.hp, partner.hp];
    stays.makeChoices('move 1, move 1', 'move 1, move 1');
    expect([wisher.hp, partner.hp]).toEqual(before);
    stays.makeChoices('move 2, move 1', 'move 1, move 1');
    expect([wisher.hp - before[0], partner.hp - before[1]]).toEqual([Math.floor(wisher.maxhp / 2), 0]);

    const leaves = board();
    const [away, , receiver] = leaves.sides[0].pokemon;
    const waiting = receiver.hp;
    leaves.makeChoices('move 1, move 1', 'move 1, move 1');
    leaves.makeChoices('switch 3, move 1', 'move 1, move 1');
    // Until Generation 4 a Wish heals by the receiver's HP, from Generation 5 by its user's.
    expect(receiver.hp).toBe(Math.min(receiver.maxhp, waiting + Math.floor((leaves.gen >= 5 ? away : receiver).maxhp / 2)));
  });

  test.each(['gen9doublescustomgame', 'gen9championsdoublescustomgame', 'gen9championsvgc2026regmcbo3'])('doubles (%s): the same rates on a board of two bodies a side, Shore Up in sand and Heal Pulse for the foe', format => {
    const board = () => battleOf(format, [set('Palossand', ['shoreup', 'healpulse', 'junglehealing']), set('Snorlax', ['splash'])], [set('Snorlax', ['splash']), set('Snorlax', ['splash'])]);
    const clear = board();
    const sand = board();
    sand.field.setWeather('sandstorm', sand.sides[1].active[0]!);
    const [user, sandUser] = [clear.sides[0].active[0]!, sand.sides[0].active[0]!];
    expect(healProfile(user, clear).rate).toBeCloseTo(1 / 2, 2);
    expect(healProfile(sandUser, sand).rate).toBeCloseTo(2 / 3, 2);
    const weak = battleOf(format, [set('Palossand', ['healpulse', 'junglehealing']), set('Snorlax', ['splash'])], [set('Snorlax', ['splash']), set('Snorlax', ['splash'])]);
    expect(healProfile(weak.sides[0].active[0]!, weak).rate).toBeCloseTo(1 / 4, 2);
  });

  test('healProfile leaves the live battle as it found it', () => {
    const battle = withField(duel('gen9customgame', ['shoreup', 'moonlight', 'rest']), { weather: 'sandstorm', terrain: '' });
    const before = fingerprint(battle);
    healProfile(battle.sides[0].active[0]!, battle);
    expect(fingerprint(battle)).toBe(before);
  });
});

interface Duel { fighters: [Fighter, Fighter]; first: 0 | 1 }

function bodiesIn(format: string, fighters: [Fighter, Fighter]): Battle {
  const team = ({ heal, ability, item }: Fighter) => [
    set('Chansey', ['tackle', heal ?? 'splash'], { evs: { hp: 252, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, ...(ability && { ability }), ...(item && { item }) }),
    ...(format.includes('doubles') ? [set('Magikarp', ['splash'])] : []),
  ];
  const battle = battleOf(format, team(fighters[0]), team(fighters[1]));
  fighters.forEach(({ pp = 8 }, index) => battle.sides[index].active[0]!.moveSlots.forEach((slot, at) => { slot.pp = at ? pp : 60; }));
  return battle;
}
const clocksOf = (format: string, fighters: [Fighter, Fighter]) => {
  const battle = bodiesIn(format, fighters);
  const [a, b] = fighters.map(({ hit, hp = 1 }, index) => {
    const body = battle.sides[index].active[0]!;
    const whole = (share: number) => Math.round(share * body.maxhp) / body.maxhp;
    return raceSide(body, whole(hp), whole(hit), battle);
  });
  return raceClocks(a, b);
};
const readWinner = (format: string, { fighters, first }: Duel): 0 | 1 | null => {
  const { turnsA, turnsB } = clocksOf(format, fighters);
  if (turnsA === turnsB) return turnsA === Infinity ? null : first;
  return turnsA < turnsB ? 0 : 1;
};

const HITS = everyDuel ? [0.05, 0.1, 0.15, 0.2, 0.225, 0.24, 0.26, 0.3, 0.35, 0.4, 0.45, 0.48, 0.5, 0.52, 0.55, 0.6, 0.7, 0.8, 0.95] : [0.1, 0.2, 0.24, 0.26, 0.35, 0.45, 0.52, 0.7];
const KNOCKOUTS = everyDuel ? [1, 2, 3, 4, 6, 9] : [1, 3, 6];
const healerDuels = function* (healer: Pick<Fighter, 'heal' | 'ability' | 'item'>): Generator<Duel & { name: string }> {
  for (const hp of [1, 0.5]) for (const hits of KNOCKOUTS) for (const first of [0, 1] as const) for (const hit of HITS) {
    yield { fighters: [{ hit: 1 / hits + 0.002, hp, ...healer }, { hit }], first, name: `${hp} HP, ${hits} hits to go, hit for ${hit}, ${first ? 'second' : 'first'}` };
  }
};

const LUMP_FORMATS = ['gen9customgame', 'gen9doublescustomgame', 'gen9championsdoublescustomgame'];
const DUELS: [string, string, Pick<Fighter, 'heal' | 'ability' | 'item'>][] = [
  ...['recover', 'lifedew'].flatMap(heal => ['gen9customgame', 'gen9doublescustomgame'].map((format): typeof DUELS[number] => [heal, format, { heal }])),
  ...['rest', 'wish'].flatMap(heal => LUMP_FORMATS.map((format): typeof DUELS[number] => [heal, format, { heal }])),
  ['rest with Early Bird', 'gen9customgame', { heal: 'rest', ability: 'Early Bird' }],
  ['rest with a Chesto Berry', 'gen9doublescustomgame', { heal: 'rest', item: 'Chesto Berry' }],
];

describe('raceClocks reads the duel the simulator plays with fixed damage, both sides playing for the win', () => {
  test.each(DUELS)('%s in %s: the healer attacks as often as its KO needs, so the winner read is the winner played', (_, format, healer) => {
    const wrong: string[] = [];
    for (const { fighters, first, name } of healerDuels(healer)) {
      const played = playDuel(format, fighters, first).p > 0.5 ? 0 : 1;
      if (readWinner(format, { fighters, first }) !== played) wrong.push(`${name}: the simulator says ${played ? 'the attacker' : 'the healer'}`);
    }
    expect(wrong).toEqual([]);
  }, 600_000);

  const TWO_HEALERS: [Fighter, Fighter, 0 | 1][] = [
    [{ hit: 0.46 }, { hit: 0.54 }, 1], [{ hit: 0.54 }, { hit: 0.46 }, 0], [{ hit: 0.46 }, { hit: 0.46 }, 0],
    [{ hit: 0.55, hp: 0.4 }, { hit: 0.42 }, 0], [{ hit: 0.42, hp: 0.4 }, { hit: 0.8, hp: 0.4 }, 0],
  ];
  test.each(['gen9customgame', 'gen9doublescustomgame', 'gen9championscustomgame'])('two bodies with five Recovers each (%s): the winner read is the winner played', format => {
    for (const [mine, theirs, winner] of TWO_HEALERS) {
      const fighters: [Fighter, Fighter] = [{ ...mine, heal: 'recover', pp: 5 }, { ...theirs, heal: 'recover', pp: 5 }];
      const title = `${mine.hit} at ${mine.hp ?? 1} HP against ${theirs.hit} at ${theirs.hp ?? 1} HP`;
      expect(playDuel(format, fighters, 0).p > 0.5 ? 0 : 1, `played: ${title}`).toBe(winner);
      expect(readWinner(format, { fighters, first: 0 }), `read: ${title}`).toBe(winner);
    }
  }, 120_000);

  test.each(LUMP_FORMATS.concat(CHAMPIONS))('Recover against a Wish that the full attack uses up (%s): the wisher does not attack on top of its heals, so the first to move wins', format => {
    const fighters: [Fighter, Fighter] = [{ hit: 0.517, hp: 0.305, heal: 'recover', pp: 4 }, { hit: 0.428, heal: 'wish', pp: 8 }];
    for (const first of [0, 1] as const) {
      expect(playDuel(format, fighters, first).p > 0.5 ? 0 : 1, `played, ${first} first`).toBe(first);
      expect(readWinner(format, { fighters, first }), `read, ${first} first`).toBe(first);
    }
  }, 120_000);

  test.each(['gen9customgame', 'gen9doublescustomgame', 'gen9championscustomgame'])('two bodies with five Recovers each (%s): the loser heals on, and the clock read is the length played', format => {
    const HITS_TAKEN = [[0.46, 0.54], [0.46, 0.46], [0.55, 0.3], [0.1, 0.35]];
    const apart: string[] = [];
    for (const hits of HITS_TAKEN) {
      const fighters = hits.map(hit => ({ hit, heal: 'recover', pp: 5 })) as [Fighter, Fighter];
      const { turnsA, turnsB } = clocksOf(format, fighters);
      const [read, { turns }] = [Math.min(turnsA, turnsB), playDuel(format, fighters, 0)];
      if (read > 1.5 * turns || turns > 1.5 * read) apart.push(`${hits.join(' against ')}: read ${read}, played ${turns}`);
    }
    expect(apart).toEqual([]);
  }, 120_000);
});
