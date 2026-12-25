import { describe, expect, test } from 'vitest';
import { Battle, Teams, toID } from '@pkmn/sim';
import type { PokemonSet } from '@pkmn/sim';
import { healProfile, raceClocks, type RaceSide } from '../src/score/races';
import { fingerprint } from '../src/sim-ask';
import { loadSimMods } from '../src/forward/sim-mods';
import { playDuel, type Fighter } from './heal-duel';
import { set } from './move-oracle';
import { battleOf } from './power-oracle';

await loadSimMods('gen9championscustomgame');

const CHAMPIONS = 'gen9championscustomgame';
const FORMATS = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(gen => `gen${gen}customgame`).concat(CHAMPIONS);
const WINDOW = 12;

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

const read = (format: string, moveId: string, field: Field): number => {
  const battle = withField(duel(format, [moveId], 'Chansey', field.terrain !== ''), field);
  return healProfile(battle.sides[0].active[0]!, battle).rate;
};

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
        for (const weather of weathers) for (const terrain of terrains) {
          const field = { weather, terrain };
          const [sim, ours] = [playedRate(format, move.id, field), read(format, move.id, field)];
          rows++;
          if (Math.abs(sim - ours) > 0.005) mismatches.push(`${format} ${move.id} ${weather || 'clear'} ${terrain || '-'}: sim ${sim.toFixed(3)}, healProfile ${ours.toFixed(3)}`);
        }
      }
    }
    expect(rows).toBeGreaterThan(1000);
    expect(mismatches).toEqual([]);
  }, 600_000);

  test.each(['gen9doublescustomgame', 'gen9championsdoublescustomgame', 'gen9championsvgc2026regmcbo3'])('doubles (%s): the same rates on a board of two bodies a side, Shore Up in sand and Heal Pulse for the foe', format => {
    const board = () => battleOf(format, [set('Palossand', ['shoreup', 'healpulse', 'junglehealing']), set('Snorlax', ['splash'])], [set('Snorlax', ['splash']), set('Snorlax', ['splash'])]);
    const clear = board();
    const sand = board();
    sand.field.setWeather('sandstorm', sand.sides[1].active[0]!);
    const [user, sandUser] = [clear.sides[0].active[0]!, sand.sides[0].active[0]!];
    expect(healProfile(user, clear).rate).toBeCloseTo(1 / 2, 2);
    expect(healProfile(sandUser, sand).rate).toBeCloseTo(2 / 3, 2);
    // Jungle Healing heals a quarter and Heal Pulse the target's HP (0 for the user): the rate is the quarter.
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

const everyDuel = process.env.DICE_SWEEPS === 'full';
const RATES: Record<string, number> = { recover: 1 / 2, lifedew: 1 / 4, rest: 0.2504, wish: 0.2496 };
const sideOf = ({ hit, hp = 1, heal, pp = 8 }: Fighter): RaceSide => {
  const rate = heal ? RATES[heal] : 0;
  return { hp, frac: hit, residual: 0, healRate: rate, healAbsorb: pp * rate, ppBudget: 64 };
};
const readWinner = (fighters: [Fighter, Fighter], first: 0 | 1): 0 | 1 | null => {
  const { turnsA, turnsB } = raceClocks(sideOf(fighters[0]), sideOf(fighters[1]));
  if (turnsA === turnsB) return turnsA === Infinity ? null : first;
  return turnsA < turnsB ? 0 : 1;
};

const HITS = everyDuel ? [0.05, 0.1, 0.15, 0.2, 0.225, 0.24, 0.26, 0.3, 0.35, 0.4, 0.45, 0.48, 0.5, 0.52, 0.55, 0.6, 0.7, 0.8, 0.95] : [0.1, 0.2, 0.24, 0.26, 0.35, 0.45, 0.52, 0.7];
const KNOCKOUTS = everyDuel ? [1, 2, 3, 4, 6, 9] : [1, 3, 6];
const healerDuels = function* (heal: string): Generator<{ fighters: [Fighter, Fighter]; first: 0 | 1; name: string }> {
  for (const hp of [1, 0.5]) for (const hits of KNOCKOUTS) for (const first of [0, 1] as const) for (const hit of HITS) {
    yield { fighters: [{ hit: 1 / hits + 0.002, hp, heal }, { hit }], first, name: `${heal}, ${hp} HP, ${hits} hits to go, hit for ${hit}, ${first ? 'second' : 'first'}` };
  }
};

describe('raceClocks reads the duel the simulator plays with fixed damage, both sides playing for the win', () => {
  test.each([
    ['recover', 'gen9customgame'], ['recover', 'gen9doublescustomgame'], ['lifedew', 'gen9customgame'], ['lifedew', 'gen9doublescustomgame'],
  ])('%s in %s: the healer attacks as often as its KO needs, so the winner read is the winner played', (heal, format) => {
    const wrong: string[] = [];
    for (const { fighters, first, name } of healerDuels(heal)) {
      const played = playDuel(format, fighters, first).p > 0.5 ? 0 : 1;
      if (readWinner(fighters, first) !== played) wrong.push(`${name}: the simulator says ${played ? 'the attacker' : 'the healer'}`);
    }
    expect(wrong).toEqual([]);
  }, 600_000);

  test.each(['rest', 'wish'])('%s heals in lumps and is read by its mean rate: a healer read to win wins', heal => {
    const wrong: string[] = [];
    for (const { fighters, first, name } of healerDuels(heal)) {
      if (readWinner(fighters, first) === 0 && playDuel('gen9customgame', fighters, first).p <= 0.5) wrong.push(name);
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
      expect(readWinner(fighters, 0), `read: ${title}`).toBe(winner);
    }
  }, 120_000);

  test.each(['gen9customgame', 'gen9doublescustomgame', 'gen9championscustomgame'])('two bodies with five Recovers each (%s): the loser heals on, and the clock read is the length played', format => {
    const HITS_TAKEN = [[0.46, 0.54], [0.46, 0.46], [0.55, 0.3], [0.1, 0.35]];
    const apart: string[] = [];
    for (const hits of HITS_TAKEN) {
      const fighters = hits.map(hit => ({ hit, heal: 'recover', pp: 5 })) as [Fighter, Fighter];
      const { turnsA, turnsB } = raceClocks(sideOf(fighters[0]), sideOf(fighters[1]));
      const [read, { turns }] = [Math.min(turnsA, turnsB), playDuel(format, fighters, 0)];
      if (read > 1.5 * turns || turns > 1.5 * read) apart.push(`${hits.join(' against ')}: read ${read}, played ${turns}`);
    }
    expect(apart).toEqual([]);
  }, 120_000);
});
