import { describe, expect, test } from 'vitest';
import type { Battle, Pokemon, PokemonSet } from '@pkmn/sim';
import { evalFeatures } from '../src/eval-function';
import { stageValue } from '../src/score/boost-bite';
import { statusApplied } from '../src/score/status-factor';
import { singleMoveFraction } from '../src/score/threat';
import { categoryAtUse, picksItsCategory } from '../src/sim-ask';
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

function statusedBoard(view: SimView, moveId: string, ability: string, status: 'brn' | 'psn', physicalHigher: boolean, seed: string): { battle: Battle; attacker: Pokemon; foe: Pokemon } | null {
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
  return { battle, attacker, foe };
}

function dealt(view: SimView, moveId: string, ability: string, status: 'brn' | 'psn', physicalHigher: boolean, seed: string): { damage: number; crit: boolean } | null {
  const board = statusedBoard(view, moveId, ability, status, physicalHigher, seed);
  if (!board) return null;
  const { battle, attacker } = board;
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

function staticHalves(view: SimView, moveId: string, ability: string, physicalHigher: boolean): boolean | null {
  const [steady, burned] = (['psn', 'brn'] as const).map(status => {
    const board = statusedBoard(view, moveId, ability, status, physicalHigher, SEEDS[0]);
    return board ? singleMoveFraction(board.attacker, board.foe, moveId, board.battle) * board.foe.maxhp : 0;
  });
  return steady >= READABLE_DAMAGE ? burned < 0.75 * steady : null;
}

// Below this the simulator's rounding hides a halving: Frustration at full happiness has 1 base power.
const READABLE_DAMAGE = 10;

type Truth = 'halved' | 'whole' | 'unread';

const SEEDS = ['1,2,3,4', '5,6,7,8', '9,10,11,12', '13,14,15,16'];

function simulatorTruth(view: SimView, moveId: string, ability: string, physicalHigher: boolean): Truth {
  for (const seed of SEEDS) {
    const steady = dealt(view, moveId, ability, 'psn', physicalHigher, seed);
    const burned = steady && !steady.crit ? dealt(view, moveId, ability, 'brn', physicalHigher, seed) : null;
    if (steady && steady.damage >= READABLE_DAMAGE && burned && !burned.crit) return burned.damage < 0.75 * steady.damage ? 'halved' : 'whole';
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
        .filter(entry => (staticHalves(view, entry.id, 'noability', true) ?? dataHalves(view, entry.id)) !== dataHalves(view, entry.id)).map(entry => entry.id);
      expect(wrong).toEqual([]);
    });

    test.each(abilities)('the simulator halves exactly what the rule says, ability %s', ability => {
      const wrong = probed(ability).filter(entry => !PICKS_ITS_CATEGORY.has(entry.id) && (entry.truth === 'halved') !== ruleHalves(view, entry.id, ability))
        .map(entry => `${entry.id} ${entry.truth}`);
      expect(wrong).toEqual([]);
    });

    test.each(abilities.flatMap(ability => [[ability, true], [ability, false]] as const))('the static damage equals the simulator\'s, ability %s, Attack above Special Attack %s', (ability, higher) => {
      const halves = (id: string) => staticHalves(view, id, ability, higher);
      const wrong = probed(ability, higher).filter(entry => (halves(entry.id) ?? entry.truth === 'halved') !== (entry.truth === 'halved'))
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

  test('a special attacker pays only the residual part of the burn, in its body value and its raised stages', () => {
    const healthy = bodies(view, PHYSICAL, null);
    const full = bodies(view, PHYSICAL, 'brn');
    expect(bodies(view, SPECIAL, 'brn')).toBeLessThan(bodies(view, SPECIAL, null));
    expect(bodies(view, SPECIAL, 'brn')).toBeGreaterThan(full);
    expect(boostOf(view, SPECIAL, 'brn', 'spa')).toBeLessThan(boostOf(view, SPECIAL, null, 'spa'));
    expect(boostOf(view, SPECIAL, 'brn', 'spa')).toBeGreaterThanOrEqual(boostOf(view, PHYSICAL, 'brn', 'atk'));
    expect(healthy).toBeGreaterThan(full);
  });

  test('a physical attacker pays the whole discount, a mixed one the residual part and half of the rest', () => {
    const [healthy, full, special] = [bodies(view, PHYSICAL, null), bodies(view, PHYSICAL, 'brn'), bodies(view, SPECIAL, 'brn')];
    expect(full).toBeLessThan(healthy);
    expect(bodies(view, MIXED, 'brn')).toBeCloseTo((special + full) / 2, 10);
    expect(boostOf(view, PHYSICAL, 'brn', 'atk')).toBeLessThan(boostOf(view, PHYSICAL, null, 'atk'));
  });
});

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
  const mine = [userSet(view, moveId, scene), mon('Snorlax', ['splash'])];
  const foes = [foeSet(scene.foeLean)];
  if (view.doubles) foes.push(foeSet(scene.foeLean === 'def' ? 'spd' : 'def'));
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

function damageTo(view: SimView, moveId: string, scene: Scene, status: 'brn' | 'psn', seed: string, at: number): { damage: number; crit: boolean; category: string } | null {
  const played = playedScene(view, moveId, scene, status, seed);
  if (!played) return null;
  const { battle, user, foes } = played;
  let damage = 0;
  let category = '';
  battle.onEvent('Damage', battle.format, -100, function (this: Battle, amount: number, target: Pokemon, _source: Pokemon, effect: { id: string; category?: string }) {
    if (!damage && effect.id === moveId && target === foes[at]) [damage, category] = [amount, effect.category ?? ''];
  });
  const clicks = view.doubles ? [`move 1 ${at + 1}, move 1`, 'move 1, move 1'] : ['move 1'];
  if (!clicks.some(click => battle.choose('p1', click))) return null;
  if (!battle.choose('p2', view.doubles ? 'move 1, move 1' : 'move 1')) return null;
  return damage && user ? { damage, crit: battle.log.some(line => line.startsWith('|-crit|')), category } : null;
}

function halvedAt(view: SimView, moveId: string, scene: Scene, at: number): boolean | null {
  for (const seed of SEEDS) {
    const steady = damageTo(view, moveId, scene, 'psn', seed, at);
    const burned = steady && !steady.crit ? damageTo(view, moveId, scene, 'brn', seed, at) : null;
    if (steady && steady.damage >= READABLE_DAMAGE && burned && !burned.crit) return burned.damage < 0.75 * steady.damage;
  }
  return null;
}

function engineShare(view: SimView, moveId: string, scene: Scene): number | null {
  const [steady, burned] = (['psn', 'brn'] as const).map(status => {
    const played = playedScene(view, moveId, scene, status, SEEDS[0]);
    return played ? played.foes.map(foe => singleMoveFraction(played.user, foe, moveId, played.battle)) : [];
  });
  if (!steady.length || !steady.every(Boolean)) return null;
  return burned.filter((hit, at) => hit < 0.75 * steady[at]).length / steady.length;
}

const pickersOf = (view: SimView): string[] => [...new Set(view.dex.moves.all().filter(move => isReal(view, move.id) && move.category !== 'Status' && picksItsCategory(view.dex, move.id)).map(move => move.id))].sort();

const scenesOf = (view: SimView): Scene[] => SCENE_SPECIES.filter(species => view.dex.species.get(species).exists).flatMap(species =>
  LEANS.flatMap(lean => BOOSTS.flatMap(boost => [false, true].flatMap(tera => (['def', 'spd'] as const).map(foeLean => ({ species, lean, boost, tera, foeLean }))))));

describe.each(ALL_VIEWS)('a move whose category at use differs from its Dex category is one the engine asks, $name', { timeout: 600_000 }, view => {
  test('found by playing every scene', () => {
    const scenes = scenesOf(view).filter(scene => scene.boost === 'none' && scene.lean !== 'even');
    const changed = damagingMoves(view).filter(id => scenes.some(scene => {
      const hit = damageTo(view, id, scene, 'psn', SEEDS[0], 0);
      return !!hit && hit.category !== view.dex.moves.get(id).category;
    }));
    expect(changed.filter(id => !picksItsCategory(view.dex, id))).toEqual([]);
  });
});

describe.each(ALL_VIEWS.filter(view => pickersOf(view).length > 0))('a burned body whose move picks its category, $name', { timeout: 600_000 }, view => {
  const pickers = pickersOf(view);
  const scenes = scenesOf(view);
  const reads = new Map<string, { scene: Scene; share: number }[]>();
  const playedShares = (moveId: string) => {
    let read = reads.get(moveId);
    if (!read) {
      read = [];
      for (const scene of scenes) {
        const truths = (view.doubles ? [0, 1] : [0]).map(at => halvedAt(view, moveId, scene, at));
        if (truths.every(truth => truth !== null)) read.push({ scene, share: truths.filter(Boolean).length / truths.length });
      }
      reads.set(moveId, read);
    }
    return read;
  };

  test('the sweep finds the moves that pick their category', () => {
    expect(pickers.length).toBeGreaterThan(0);
  });

  test.each(pickers)('the engine halves %s where the simulator does, for this user, Tera state and foe', moveId => {
    const read = playedShares(moveId);
    expect(read.length).toBeGreaterThan(0);
    const wrong = read.filter(({ scene, share }) => {
      const engine = engineShare(view, moveId, scene);
      return engine === null || Math.abs(engine - share) > 1e-9;
    }).map(({ scene, share }) => `${JSON.stringify(scene)} simulator ${share} engine ${engineShare(view, moveId, scene)}`);
    expect(wrong).toEqual([]);
  });

  test.runIf(view.dex.gen >= 7)('the scenes include a halved and a whole move', () => {
    const seen = new Set(pickers.flatMap(moveId => playedShares(moveId).map(entry => entry.share)));
    expect(seen).toContain(0);
    expect(seen).toContain(1);
  });
});

const EVEN_STATS: Partial<PokemonSet> = { nature: 'Hardy', evs: { hp: 252, atk: 128, def: 128, spa: 128, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 } };

describe.each(ALL_VIEWS.filter(view => isReal(view, 'shellsidearm') && view.dex.species.get('Mew').exists))('a Shell Side Arm tie, $name', view => {
  const tieBoard = (seed?: string) => battleIn(view,
    [mon('Mew', ['shellsidearm'], EVEN_STATS), ...(view.doubles ? [mon('Snorlax', ['splash'])] : [])],
    [mon('Mew', ['splash'], { ...EVEN_STATS, evs: { ...EVEN_STATS.evs!, spd: 128 } }), ...(view.doubles ? [mon('Snorlax', ['splash'])] : [])], seed);

  test('the simulator settles it by dice, its handler fails in the view, and the engine keeps the Dex category', () => {
    const played = new Set(SEEDS.map(seed => {
      const battle = tieBoard(seed);
      let category = '';
      battle.onEvent('Damage', battle.format, -100, function (this: Battle, _amount: number, target: Pokemon, _source: Pokemon, effect: { id: string; category?: string }) {
        if (!category && effect.id === 'shellsidearm' && target.side.n === 1) category = effect.category ?? '';
      });
      battle.choose('p1', view.doubles ? 'move 1 1, move 1' : 'move 1');
      battle.choose('p2', view.doubles ? 'move 1, move 1' : 'move 1');
      return category;
    }));
    expect(played).toEqual(new Set(['Physical', 'Special']));
    const battle = tieBoard();
    expect(categoryAtUse(battle, battle.sides[0].active[0]!, battle.sides[1].active[0]!, 'shellsidearm')).toBe(view.dex.moves.get('shellsidearm').category);
  });
});

function burnedShare(view: SimView, ability: string, benched: boolean): number {
  const set = mon('Snorlax', ['tackle', 'moonblast'], { ability });
  const filler = () => mon('Snorlax', ['splash']);
  const mine = view.doubles ? (benched ? [filler(), filler(), set, filler()] : [set, filler(), filler(), filler()]) : (benched ? [filler(), set] : [set, filler()]);
  const battle = battleIn(view, mine, [filler(), ...(view.doubles ? [filler()] : [])]);
  const body = battle.sides[0].pokemon[benched ? (view.doubles ? 2 : 1) : 0];
  const hit = (status: string) => {
    body.status = status as typeof body.status;
    return singleMoveFraction(body, battle.sides[1].active[0]!, 'tackle', battle);
  };
  return hit('brn') / hit('psn');
}

describe.each(ALL_VIEWS.filter(view => view.dex.gen >= 5))('a burned body on the bench reads its ability as it acts once active, $name', { timeout: 600_000 }, view => {
  const changing = view.dex.abilities.all().filter(ability => ability.exists && !ability.isNonstandard && !ability.id.startsWith('noability'))
    .map(ability => ability.name).filter(name => simulatorTruth(view, 'tackle', name, true) === 'whole');

  test('the sweep finds an ability that stops the halving', () => {
    expect(changing.length).toBeGreaterThan(0);
  });

  test.each(changing)('%s', ability => {
    const [active, benched] = [burnedShare(view, ability, false), burnedShare(view, ability, true)];
    expect(active).toBeCloseTo(1, 1);
    expect(benched).toBeCloseTo(active, 10);
  });
});

const MORE_SEEDS = ['17,18,19,20', '21,22,23,24', '25,26,27,28', '29,30,31,32'];

const POISON_APPLIED = 0.9;
const BURN_APPLIED = 0.85;

function idleLoss(view: SimView, ability: string, status: 'brn' | 'psn' | null, seed = SEEDS[0]): number | null {
  const set = mon('Snorlax', ['splash'], { ability });
  const battle = battleIn(view, [set, ...(view.doubles ? [mon('Snorlax', ['splash'])] : [])], [mon('Snorlax', ['splash']), ...(view.doubles ? [mon('Snorlax', ['splash'])] : [])], seed);
  const body = battle.sides[0].active[0]!;
  if (status && !body.setStatus(status, null, null, true)) return null;
  const hp = body.hp;
  battle.choose('p1', view.doubles ? 'move 1, move 1' : 'move 1');
  battle.choose('p2', view.doubles ? 'move 1, move 1' : 'move 1');
  return (hp - body.hp) / body.maxhp;
}

function burnedPays(view: SimView, ability: string, moves: string[], outOfPp = false): number {
  const mine = [mon('Snorlax', moves, { ability })];
  const foes = [mon('Snorlax', ['splash'])];
  if (view.doubles) { mine.push(mon('Snorlax', ['splash'])); foes.push(mon('Snorlax', ['splash'])); }
  const body = battleIn(view, mine, foes).sides[0].active[0]!;
  body.setStatus('brn', null, null, true);
  if (outOfPp) for (const slot of body.moveSlots) slot.pp = 0;
  return 1 - statusApplied(body, BURN_APPLIED, POISON_APPLIED);
}

describe.each(ALL_VIEWS)('the burn pays a residual part like poison and a halving part by its share of halved moves, $name', { timeout: 600_000 }, view => {
  const plain = idleLoss(view, 'noability', 'brn')!;
  const poison = idleLoss(view, 'noability', 'psn')!;
  const typical = (1 - POISON_APPLIED) * (plain / poison);

  test('a body without ability pays the residual part by the simulator\'s burn against poison, and the whole discount with every move halved', () => {
    expect(burnedPays(view, 'noability', ['psychic'])).toBeCloseTo(typical, 2);
    expect(burnedPays(view, 'noability', ['tackle'])).toBeCloseTo(1 - BURN_APPLIED, 10);
  });

  test('a body with only status moves, or damaging moves out of PP, pays the residual part alone', () => {
    const special = burnedPays(view, 'noability', ['psychic']);
    expect(burnedPays(view, 'noability', ['splash'])).toBeCloseTo(special, 10);
    expect(burnedPays(view, 'noability', ['tackle'], true)).toBeCloseTo(special, 10);
  });

  test('the halving part follows the share of halved moves', () => {
    const [special, full] = [burnedPays(view, 'noability', ['psychic']), burnedPays(view, 'noability', ['tackle'])];
    expect(burnedPays(view, 'noability', ['tackle', 'psychic'])).toBeCloseTo((special + full) / 2, 10);
  });

  test.runIf(view.dex.gen >= 4)('every ability pays the share of the residual part its played burn keeps, found by playing it', () => {
    const burnCost = (ability: string, seed: string) => {
      const [burned, healthy] = [idleLoss(view, ability, 'brn', seed), idleLoss(view, ability, null, seed)];
      return burned === null || healthy === null ? null : burned - healthy;
    };
    const kept = (ability: string): number | null => {
      const shareOn = (seed: string) => {
        const [cost, base] = [burnCost(ability, seed), burnCost('noability', seed)];
        return cost === null || base === null ? null : Math.min(1, Math.max(0, cost / base));
      };
      const shares = SEEDS.map(shareOn);
      return shares.some(share => share === null || Math.abs(share - shares[0]!) > 1e-9) ? null : shares[0];
    };
    const abilities = view.dex.abilities.all().filter(ability => ability.exists && !ability.isNonstandard && !ability.id.startsWith('noability'));
    const byChance = (ability: string) => MORE_SEEDS.some(seed => burnCost(ability, seed) !== burnCost(ability, SEEDS[0]));
    const wrong: string[] = [];
    const shares = new Set<number>();
    for (const ability of abilities) {
      const share = kept(ability.name);
      if (share === null) continue;
      shares.add(Math.round(share * 100) / 100);
      const paid = burnedPays(view, ability.id, ['psychic']);
      const right = Math.abs(paid - typical * share) <= 0.003 || (byChance(ability.name) && paid >= 0 && paid <= typical + 1e-9);
      if (!right) wrong.push(`${ability.id} played ${(typical * share).toFixed(4)} engine ${paid.toFixed(4)}`);
    }
    expect(wrong).toEqual([]);
    expect([...shares]).toEqual(expect.arrayContaining([0, 1]));
  });
});

function duel(view: SimView, moves: string[], foeMove: string, status: 'brn' | null): Battle {
  const partner = view.doubles ? [mon('Blissey', ['splash'])] : [];
  const battle = battleIn(view, [mon('Garchomp', moves), ...partner], [mon('Snorlax', [foeMove]), ...partner]);
  if (status) battle.sides[0].active[0]!.setStatus(status, null, null, true);
  return battle;
}

function lastStanding(battle: Battle, aimed: string): 'mine' | 'foe' {
  const [mine, foe] = battle.sides.map(side => side.active[0]!);
  while (!mine.fainted && !foe.fainted && battle.turn < 20) {
    battle.choose('p1', battle.gameType === 'doubles' ? `move 1 1, move 1` : 'move 1');
    battle.choose('p2', battle.gameType === 'doubles' ? `${aimed}, move 1` : 'move 1');
  }
  return foe.fainted ? 'mine' : 'foe';
}

describe.each(ALL_VIEWS.filter(view => view.dex.gen >= 4))('a burn is charged once: the damage reads the halved hits, the body value the residual, $name', view => {
  const [PHYSICAL, SPECIAL] = [['dragonclaw'], ['dragonpulse']];
  const costs = (moves: string[], foeMove: string) => {
    const [healthy, burned] = [null, 'brn' as const].map(status => evalFeatures(duel(view, moves, foeMove, status)));
    return { bodies: healthy.bodies - burned.bodies, matchup: healthy.matchup - burned.matchup, burned: burned.matchup, healthy: healthy.matchup };
  };

  test('where the burned body still wins its races, a physical attacker pays what a special one pays', () => {
    const [physical, special] = [costs(PHYSICAL, 'splash'), costs(SPECIAL, 'splash')];
    expect(physical.bodies).toBeGreaterThan(0);
    expect(physical.bodies).toBeCloseTo(special.bodies, 10);
    expect(physical.matchup).toBeCloseTo(special.matchup, 10);
  });

  test('where the halved hits lose the played duel, the matchup alone pays for them', () => {
    expect(lastStanding(duel(view, PHYSICAL, 'strength', null), 'move 1 1')).toBe('mine');
    expect(lastStanding(duel(view, PHYSICAL, 'strength', 'brn'), 'move 1 1')).toBe('foe');
    const [physical, special] = [costs(PHYSICAL, 'strength'), costs(SPECIAL, 'strength')];
    expect(physical.healthy).toBeGreaterThan(physical.burned);
    expect(physical.matchup).toBeGreaterThan(special.matchup);
    expect(physical.bodies).toBeCloseTo(special.bodies, 10);
  });
});
