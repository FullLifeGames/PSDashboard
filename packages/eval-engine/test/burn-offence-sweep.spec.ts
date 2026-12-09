import { describe, expect, test } from 'vitest';
import type { Battle, Pokemon } from '@pkmn/sim';
import { evalFeatures } from '../src/eval-function';
import { stageValue } from '../src/score/boost-bite';
import { burnHalves } from '../src/score/status-factor';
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
