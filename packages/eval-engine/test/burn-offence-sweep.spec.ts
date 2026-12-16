import { describe, expect, test } from 'vitest';
import type { Battle, Pokemon, PokemonSet } from '@pkmn/sim';
import { evalFeatures } from '../src/eval-function';
import { stageValue } from '../src/score/boost-bite';
import { burnHalves, statusApplied } from '../src/score/status-factor';
import { sweepSelection } from './dice-fixtures';
import { ALL_VIEWS, battleIn, known, mon, type SimView } from './sim-views';

const SCENE_MOVES = ['tackle', 'moonblast', 'closecombat', 'facade', 'seismictoss', 'counter', 'psyshock', 'foulplay', 'superfang', 'photongeyser'];

const isReal = (view: SimView, id: string): boolean => {
  const move = view.dex.moves.get(id);
  return move.exists && move.isNonstandard !== 'Future' && !move.isMax && !move.isZ;
};

const damagingMoves = (view: SimView): string[] => {
  const every = [...new Set(view.dex.moves.all().filter(move => isReal(view, move.id) && move.category !== 'Status').map(move => move.id))].sort();
  return [...new Set([...known(view, SCENE_MOVES).filter(id => every.includes(id)), ...sweepSelection(every, 'moves')])].sort();
};

function dealt(view: SimView, moveId: string, ability: string, status: 'brn' | 'psn', physicalHigher: boolean, seed: string): { damage: number; crit: boolean } | null {
  const stats = physicalHigher ? { nature: 'Adamant', evs: { hp: 252, atk: 252, def: 0, spa: 0, spd: 4, spe: 0 } } : { nature: 'Modest', ivs: { hp: 31, atk: 0, def: 31, spa: 31, spd: 31, spe: 31 }, evs: { hp: 252, atk: 0, def: 0, spa: 252, spd: 4, spe: 0 } };
  const mine = [mon('Snorlax', [moveId, 'splash'], { ability: ability === 'noability' ? 'No Ability' : ability, ...stats })];
  const foes = [mon('Snorlax', ['splash'])];
  if (view.doubles) { mine.push(mon('Snorlax', ['splash'])); foes.push(mon('Snorlax', ['splash'])); }
  const battle = battleIn(view, mine, foes, seed);
  const attacker = battle.sides[0].active[0]!;
  const foe = battle.sides[1].active[0]!;
  foe.types = ['???'];
  foe.maxhp = foe.hp = 9999;
  if (!attacker.setStatus(status, null, null, true)) return null;
  if (status === 'brn') (attacker as unknown as { modifyStat?: (stat: string, factor: number) => void }).modifyStat?.('atk', 0.5);
  let damage = 0;
  battle.onEvent('Damage', battle.format, -100, function (this: Battle, amount: number, target: Pokemon, _source: Pokemon, effect: { id: string }) {
    if (!damage && effect.id === moveId && target.side !== attacker.side) damage = amount;
  });
  const clicks = view.doubles ? ['move 1 1, move 1', 'move 1, move 1'] : ['move 1'];
  for (let turn = 0; turn < 2 && !damage && !battle.ended; turn++) {
    if (!(turn === 0 ? clicks.some(click => battle.choose('p1', click)) : battle.choose('p1', 'default'))) return null;
    if (!battle.choose('p2', view.doubles ? 'move 1, move 1' : 'move 1')) return null;
  }
  return damage ? { damage, crit: battle.log.some(line => line.startsWith('|-crit|')) } : null;
}

type Truth = 'halved' | 'whole' | 'unread';

const SEEDS = ['1,2,3,4', '5,6,7,8', '9,10,11,12', '13,14,15,16'];

function simulatorTruth(view: SimView, moveId: string, ability: string, physicalHigher: boolean): Truth {
  for (const seed of SEEDS) {
    const steady = dealt(view, moveId, ability, 'psn', physicalHigher, seed);
    const burned = steady && !steady.crit ? dealt(view, moveId, ability, 'brn', physicalHigher, seed) : null;
    if (steady && steady.damage >= 10 && burned && !burned.crit) return burned.damage < 0.75 * steady.damage ? 'halved' : 'whole';
  }
  return 'unread';
}

const PICKS_ITS_CATEGORY = new Set(['photongeyser', 'lightthatburnsthesky', 'shellsidearm', 'terablast', 'terastarstorm', 'hiddenpower', 'present']);


function ruleHalves(view: SimView, moveId: string, ability: string): boolean {
  const move = view.dex.moves.get(moveId);
  if (move.category !== 'Physical' || move.damage || move.damageCallback || move.ohko) return false;
  if (ability === 'guts') return false;
  return !(moveId === 'facade' && view.dex.gen >= 6);
}

const dataHalves = (view: SimView, id: string): boolean => {
  const move = view.dex.moves.get(id);
  return move.category === 'Physical' && !move.damage && !move.damageCallback && !move.ohko;
};

describe('burn halves a move\'s damage as the simulator plays it, and the engine reads the same', { timeout: 600_000 }, () => {
  describe.each(ALL_VIEWS)('$name', view => {
    const moves = damagingMoves(view);
    const abilities = ['noability', ...(view.dex.gen >= 3 && view.dex.abilities.get('guts').exists ? ['guts'] : [])];
    const reads = new Map<string, { id: string; truth: Truth }[]>();
    const played = (ability: string, higher: boolean) => {
      const key = `${ability}|${higher}`;
      if (!reads.has(key)) reads.set(key, moves.map(id => ({ id, truth: simulatorTruth(view, id, ability, higher) })));
      return reads.get(key)!;
    };
    const probed = (ability: string, higher = true) => played(ability, higher).filter(entry => entry.truth !== 'unread');

    test('the sweep reaches the scene\'s moves', () => {
      expect(moves.length).toBeGreaterThan(0);
      expect(probed('noability').length).toBeGreaterThan(0);
    });

    test('a move no turn plays reads by its Dex category', () => {
      const wrong = played('noability', true).filter(entry => entry.truth === 'unread')
        .filter(entry => burnHalves(view.dex, 'noability', entry.id, true) !== dataHalves(view, entry.id)).map(entry => entry.id);
      expect(wrong).toEqual([]);
    });

    test.each(abilities)('the simulator halves exactly what the rule says, ability %s', ability => {
      const wrong = probed(ability).filter(entry => !PICKS_ITS_CATEGORY.has(entry.id) && (entry.truth === 'halved') !== ruleHalves(view, entry.id, ability))
        .map(entry => `${entry.id} ${entry.truth}`);
      expect(wrong).toEqual([]);
    });

    test.each(abilities.flatMap(ability => [[ability, true], [ability, false]] as const))('the engine\'s reading equals the simulator\'s, ability %s, Attack above Special Attack %s', (ability, higher) => {
      const wrong = probed(ability, higher).filter(entry => burnHalves(view.dex, ability, entry.id, higher) !== (entry.truth === 'halved'))
        .map(entry => `${entry.id} ${entry.truth}`);
      expect(wrong).toEqual([]);
    });
  });
});

function sceneBattle(view: SimView, moves: string[], status: 'brn' | null): Battle {
  const mine = [mon('Gardevoir', moves)];
  const foes = [mon('Snorlax', ['splash'])];
  if (view.doubles) { mine.push(mon('Snorlax', ['splash'])); foes.push(mon('Snorlax', ['splash'])); }
  const battle = battleIn(view, mine, foes);
  if (status) battle.sides[0].active[0]!.setStatus(status, null, null, true);
  return battle;
}

const bodies = (view: SimView, moves: string[], status: 'brn' | null): number => evalFeatures(sceneBattle(view, moves, status)).bodies;
const boostOf = (view: SimView, moves: string[], status: 'brn' | null, stat: string): number =>
  stageValue(sceneBattle(view, moves, status).sides[0].active[0] as Pokemon, stat, 1);

describe.each(ALL_VIEWS.filter(view => view.dex.gen >= 4))('a burned Gardevoir, $name', view => {
  const SPECIAL = ['moonblast', 'psychic'];
  const PHYSICAL = ['closecombat', 'earthquake'];
  const MIXED = ['moonblast', 'closecombat'];

  test('a special attacker keeps its whole body value and its raised stages', () => {
    expect(bodies(view, SPECIAL, 'brn')).toBe(bodies(view, SPECIAL, null));
    expect(boostOf(view, SPECIAL, 'brn', 'spa')).toBe(boostOf(view, SPECIAL, null, 'spa'));
  });

  test('a physical attacker pays the whole discount, a mixed one half of it', () => {
    const healthy = bodies(view, PHYSICAL, null);
    const full = bodies(view, PHYSICAL, 'brn');
    expect(full).toBeLessThan(healthy);
    expect(bodies(view, MIXED, 'brn')).toBeCloseTo((healthy + full) / 2, 10);
    expect(boostOf(view, PHYSICAL, 'brn', 'atk')).toBeLessThan(boostOf(view, PHYSICAL, null, 'atk'));
  });
});

const readsCategory = (view: SimView, id: string): boolean => {
  const move = view.dex.moves.get(id) as unknown as Record<string, unknown>;
  return ['onModifyMove', 'onModifyType'].some(key => typeof move[key] === 'function' && /\bcategory\s*=/.test(String(move[key])));
};

type Lean = 'physical' | 'special' | 'even';
const LEANS: Lean[] = ['physical', 'special', 'even'];
const BOOSTS = ['none', 'atk', 'spa'] as const;
type Boost = (typeof BOOSTS)[number];

interface Scene { species: string; lean: Lean; boost: Boost; tera: boolean; foeLean: 'def' | 'spd' }

const SCENE_SPECIES = ['Snorlax', 'Terapagos-Stellar'];

function userSet(view: SimView, moveId: string, scene: Scene): PokemonSet {
  const evs = { hp: 252, atk: scene.lean === 'special' ? 0 : 252, def: 0, spa: scene.lean === 'physical' ? 0 : 252, spd: 4, spe: 0 };
  const ivs = { hp: 31, atk: scene.lean === 'special' ? 0 : 31, def: 31, spa: scene.lean === 'physical' ? 0 : 31, spd: 31, spe: 31 };
  return mon(scene.species, [moveId, 'splash'], { evs, ivs, teraType: scene.species.startsWith('Terapagos') ? 'Stellar' : 'Fire' });
}

function foeSet(foeLean: 'def' | 'spd'): PokemonSet {
  return mon('Snorlax', ['splash'], { evs: { hp: 252, atk: 0, def: foeLean === 'def' ? 252 : 0, spa: 0, spd: foeLean === 'spd' ? 252 : 0, spe: 0 } });
}

function playedScene(view: SimView, moveId: string, scene: Scene, status: 'brn' | 'psn', seed: string): { battle: Battle; user: Pokemon; foes: Pokemon[] } | null {
  const mine = [userSet(view, moveId, scene)];
  const foes = [foeSet(scene.foeLean)];
  if (view.doubles) { mine.push(mon('Snorlax', ['splash'])); foes.push(foeSet(scene.foeLean === 'def' ? 'spd' : 'def')); }
  const battle = battleIn(view, mine, foes, seed);
  const user = battle.sides[0].active[0]!;
  if (scene.tera) {
    battle.actions.terastallize(user);
    if (!user.terastallized) return null;
  }
  if (scene.boost !== 'none') user.boosts[scene.boost] = 2;
  if (!user.setStatus(status, null, null, true)) return null;
  for (const foe of battle.sides[1].active) { foe.types = ['???']; foe.maxhp = foe.hp = 9999; }
  return { battle, user, foes: battle.sides[1].active as Pokemon[] };
}

function damageTo(view: SimView, moveId: string, scene: Scene, status: 'brn' | 'psn', seed: string, at: number): { damage: number; crit: boolean } | null {
  const played = playedScene(view, moveId, scene, status, seed);
  if (!played) return null;
  const { battle, user, foes } = played;
  let damage = 0;
  battle.onEvent('Damage', battle.format, -100, function (this: Battle, amount: number, target: Pokemon, _source: Pokemon, effect: { id: string }) {
    if (!damage && effect.id === moveId && target === foes[at]) damage = amount;
  });
  const clicks = view.doubles ? [`move 1 ${at + 1}, move 1`, 'move 1, move 1'] : ['move 1'];
  if (!clicks.some(click => battle.choose('p1', click))) return null;
  if (!battle.choose('p2', view.doubles ? 'move 1, move 1' : 'move 1')) return null;
  return damage && user ? { damage, crit: battle.log.some(line => line.startsWith('|-crit|')) } : null;
}

function halvedAt(view: SimView, moveId: string, scene: Scene, at: number): boolean | null {
  for (const seed of SEEDS) {
    const steady = damageTo(view, moveId, scene, 'psn', seed, at);
    const burned = steady && !steady.crit ? damageTo(view, moveId, scene, 'brn', seed, at) : null;
    if (steady && steady.damage >= 10 && burned && !burned.crit) return burned.damage < 0.75 * steady.damage;
  }
  return null;
}

const HALF_APPLIED = 0.5;

function engineShare(view: SimView, moveId: string, scene: Scene): number | null {
  const played = playedScene(view, moveId, scene, 'brn', SEEDS[0]);
  return played ? (1 - statusApplied(played.user, HALF_APPLIED)) / (1 - HALF_APPLIED) : null;
}

const pickersOf = (view: SimView): string[] => [...new Set(view.dex.moves.all().filter(move => isReal(view, move.id) && move.category !== 'Status' && readsCategory(view, move.id)).map(move => move.id))].sort();

describe.each(ALL_VIEWS.filter(view => pickersOf(view).length > 0))('a burned body whose move picks its category, $name', { timeout: 600_000 }, view => {
  const pickers = pickersOf(view);
  const seen = new Set<number>();
  const scenes: Scene[] = SCENE_SPECIES.filter(species => view.dex.species.get(species).exists).flatMap(species =>
    LEANS.flatMap(lean => BOOSTS.flatMap(boost => [false, true].flatMap(tera => (['def', 'spd'] as const).map(foeLean => ({ species, lean, boost, tera, foeLean }))))));

  test('the sweep finds the moves that pick their category', () => {
    expect(pickers.length).toBeGreaterThan(0);
  });

  test.each(pickers)('the engine halves %s where the simulator does, for this user, Tera state and foe', moveId => {
    const wrong: string[] = [];
    for (const scene of scenes) {
      const truths = (view.doubles ? [0, 1] : [0]).map(at => halvedAt(view, moveId, scene, at));
      if (truths.some(truth => truth === null)) continue;
      const share = (truths as boolean[]).filter(Boolean).length / truths.length;
      seen.add(share);
      const read = engineShare(view, moveId, scene);
      if (read === null || Math.abs(read - share) > 1e-9) wrong.push(`${JSON.stringify(scene)} simulator ${share} engine ${read}`);
    }
    expect(wrong).toEqual([]);
  });

  test.runIf(view.dex.gen >= 7)('the scenes include a halved and a whole move', () => {
    expect(seen).toContain(0);
    expect(seen).toContain(1);
  });
});

function burnedShare(view: SimView, ability: string, benched: boolean): number | null {
  const set = mon('Snorlax', ['tackle', 'moonblast'], { ability });
  const filler = () => mon('Snorlax', ['splash']);
  const mine = view.doubles ? (benched ? [filler(), filler(), set, filler()] : [set, filler(), filler(), filler()]) : (benched ? [filler(), set] : [set, filler()]);
  const battle = battleIn(view, mine, [filler(), ...(view.doubles ? [filler()] : [])]);
  const body = battle.sides[0].pokemon[benched ? (view.doubles ? 2 : 1) : 0];
  if (!body.setStatus('brn', null, null, true)) body.status = 'brn' as typeof body.status;
  return (1 - statusApplied(body, HALF_APPLIED)) / (1 - HALF_APPLIED);
}

describe.each(ALL_VIEWS.filter(view => view.dex.gen >= 5))('a burned body on the bench reads its ability as it acts once active, $name', { timeout: 600_000 }, view => {
  const changing = view.dex.abilities.all().filter(ability => ability.exists && !ability.isNonstandard && !ability.id.startsWith('noability'))
    .map(ability => ability.name).filter(name => simulatorTruth(view, 'tackle', name, true) === 'whole');

  test('the sweep finds an ability that stops the halving', () => {
    expect(changing.length).toBeGreaterThan(0);
  });

  test.each(changing)('%s', ability => {
    const [active, benched] = [burnedShare(view, ability, false), burnedShare(view, ability, true)];
    expect(active).not.toBeNull();
    expect(benched).toBe(active);
  });
});
