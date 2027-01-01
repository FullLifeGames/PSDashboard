import { describe, expect, test } from 'vitest';
import type { Battle, Pokemon } from '@pkmn/sim';
import { HALVING_MOVES, singleMoveFraction } from '../src/score/threat';
import { orderByOdds } from '../src/endgame/prover-order';
import { fingerprint } from './power-oracle';
import { ALL_VIEWS, battleIn, mon, type SimView } from './sim-views';

// The Dex gives a fixed number in `damage`; a `damageCallback` names no result, halving included.

describe('HALVING_MOVES is held to the simulator', () => {
  describe.each(ALL_VIEWS)('$name', view => {
    const withCallback = view.dex.moves.all()
      .filter(move => move.exists && move.category !== 'Status' && (move as unknown as { damageCallback?: unknown }).damageCallback)
      .map(move => move.id);

    function damageAt(moveId: string, targetHp: number): unknown {
      const battle = battleIn(view, [mon('Blissey', ['splash']), mon('Blissey', ['splash'])], [mon('Snorlax', ['splash']), mon('Snorlax', ['splash'])]);
      const user = battle.sides[0].active[0];
      const target = battle.sides[1].active[0];
      user.hp = 300;
      target.hp = targetHp;
      return battle.actions.getDamage(user, target, moveId);
    }

    test('the moves that deal half the target\'s current HP are the listed ones', () => {
      expect(withCallback.length).toBeGreaterThan(0);
      const halving = withCallback.filter(id => damageAt(id, 500) === 250 && damageAt(id, 401) === 200);
      const listed = [...HALVING_MOVES].filter(id => view.dex.moves.get(id).exists);
      expect(halving.length).toBeGreaterThan(0);
      expect(halving.sort()).toEqual(listed.sort());
    });
  });
});

const TARGETS = ['Snorlax', 'Gengar', 'Clefable'];

interface Board { battle: Battle; user: Pokemon; target: Pokemon }

function boardOf(view: SimView, moveId: string, species: string, seed: number): Board {
  const team = (name: string, moves: string[]) => (view.doubles ? [0, 1] : [0]).map(() => mon(name, moves, { level: 77 }));
  const battle = battleIn(view, team('Chansey', [moveId, 'splash']), team(species, ['splash']), `${seed},2,3,4`);
  const user = battle.sides[0].active[0];
  user.hp = 100;
  return { battle, user, target: battle.sides[1].active[0] };
}

const readOf = ({ battle, user, target }: Board, moveId: string): number =>
  singleMoveFraction(user, target, moveId, battle) * target.maxhp;

function playedLoss(view: SimView, moveId: string, species: string, shielded: boolean): number {
  for (let seed = 1; seed <= 8; seed++) {
    const { battle, user, target } = boardOf(view, moveId, species, seed);
    if (shielded) target.addVolatile('substitute');
    const left = () => (shielded ? Number(target.volatiles.substitute?.hp ?? 0) : target.hp);
    const before = left();
    const own = view.doubles ? ', move 1' : '';
    battle.choose('p1', `move 1${view.doubles && targetsOne(view, moveId) ? ' 1' : ''}${own && ', move 2'}`);
    battle.choose('p2', `move 1${own}`);
    if (user.fainted) return 0;
    if (left() < before) return before - left();
  }
  return 0;
}

const targetsOne = (view: SimView, moveId: string): boolean =>
  ['normal', 'any', 'adjacentFoe'].includes(view.dex.moves.get(moveId).target);

function drawnMean(view: SimView, moveId: string, species: string): number {
  const { battle, user, target } = boardOf(view, moveId, species, 1);
  const draws = Array.from({ length: 3000 }, () => Number(battle.actions.getDamage(user, target, moveId)));
  return (Math.min(...draws) + Math.max(...draws)) / 2;
}

const isRandom = (view: SimView, moveId: string): boolean =>
  String((view.dex.moves.get(moveId) as unknown as { damageCallback?: unknown }).damageCallback).includes('random(');

describe('a move with its own damage reads what the simulator takes', () => {
  describe.each(ALL_VIEWS)('$name', view => {
    const own = view.dex.moves.all().filter(move => move.exists && move.gen <= view.dex.gen && !move.isZ && !move.isMax &&
      (move.damage || (move as unknown as { damageCallback?: unknown }).damageCallback));
    const fixed = own.filter(move => move.damage).map(move => move.id);
    const computed = own.filter(move => !move.damage).map(move => move.id);
    const species = TARGETS.filter(name => view.dex.species.get(name).gen <= view.dex.gen);

    test('a fixed number, on every kind of target', () => {
      expect(fixed.length).toBeGreaterThan(0);
      const rows = fixed.flatMap(id => species.map(name => ({ id, name })));
      const read = rows.map(({ id, name }) => ({ id, name, hp: Math.round(readOf(boardOf(view, id, name, 1), id)) }));
      expect(read).toEqual(rows.map(({ id, name }) => ({ id, name, hp: playedLoss(view, id, name, false) })));
    });

    test('a fixed number, into a Substitute', () => {
      const read = fixed.map(id => ({ id, hp: Math.round(readOf(boardOf(view, id, 'Snorlax', 1), id)) }));
      expect(read).toEqual(fixed.map(id => ({ id, hp: playedLoss(view, id, 'Snorlax', true) })));
    });

    test('a computed hit (the level for Generation 2 Psywave); a reaction or a sacrifice reads nothing', () => {
      expect(computed.length).toBeGreaterThan(0);
      const rows = computed.flatMap(id => species.map(name => ({ id, name })));
      const read = rows.map(({ id, name }) => ({ id, name, hp: Math.round(readOf(boardOf(view, id, name, 1), id) * 2) / 2 }));
      expect(read).toEqual(rows.map(({ id, name }) => {
        const random = isRandom(view, id);
        const hp = !random ? playedLoss(view, id, name, false)
          : view.dex.gen === 2 ? boardOf(view, id, name, 1).user.level : drawnMean(view, id, name);
        return { id, name, hp };
      }));
    });

    test('the prover tries it ahead of a weaker attack, and the read leaves the battle unchanged', () => {
      const item = view.dex.items.get('scopelens').gen <= view.dex.gen ? 'scopelens' : '';
      const rows = own.map(({ id }) => {
        const team = (name: string, moves: string[], held = '') => (view.doubles ? [0, 1] : [0]).map(() => mon(name, moves, { item: held }));
        const battle = battleIn(view, team('Chansey', [id, 'pound']), team('Snorlax', ['splash'], item));
        const [user, target] = [battle.sides[0].active[0], battle.sides[1].active[0]];
        const dealsMore = singleMoveFraction(user, target, id, battle) > singleMoveFraction(user, target, 'pound', battle);
        const before = fingerprint(battle, [user, target], id);
        const [first] = orderByOdds(battle, 'p1', ['pound', id].map(move => ({ choice: `move ${move}`, label: move })));
        return { id, first: first.choice, dealsMore, untouched: fingerprint(battle, [user, target], id) === before };
      });
      expect(rows.some(row => row.dealsMore)).toBe(true);
      expect(rows.map(({ id, first, untouched }) => ({ id, first, untouched })))
        .toEqual(rows.map(({ id, dealsMore }) => ({ id, first: `move ${dealsMore ? id : 'pound'}`, untouched: true })));
    });
  });
});
