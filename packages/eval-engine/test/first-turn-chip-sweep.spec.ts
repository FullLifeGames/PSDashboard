import { describe, expect, test } from 'vitest';
import type { Battle, Pokemon } from '@pkmn/sim';
import { flinchChip } from '../src/score/unanswered';
import { firstTurnOnly } from '../src/sim-ask';
import { ALL_VIEWS, battleIn, mon, type SimView } from './sim-views';

type Scene = 'fresh' | 'moved' | 'benched';
const SCENES: Scene[] = ['fresh', 'moved', 'benched'];

const isReal = (view: SimView, id: string): boolean => {
  const move = view.dex.moves.get(id);
  return move.exists && move.isNonstandard !== 'Future' && !move.isMax && !move.isZ;
};

const firstTurnMoves = (view: SimView): string[] =>
  view.dex.moves.all().filter(move => isReal(view, move.id) && firstTurnOnly(view.dex as never, move.id)).map(move => move.id).sort();

function board(view: SimView, moves: string[], scene: Scene = 'fresh'): Battle {
  const body = mon('Snorlax', [...moves, 'splash']);
  const filler = mon('Snorlax', ['splash']);
  const foes = [mon('Blissey', ['splash']), mon('Blissey', ['splash'])];
  if (scene !== 'benched') return battleIn(view, view.doubles ? [body, filler, filler] : [body, filler], foes);
  return battleIn(view, view.doubles ? [filler, filler, body] : [filler, body], foes);
}

const foeClick = (view: SimView): string => (view.doubles ? 'move 1, move 1' : 'move 1');

function bodyOf(view: SimView, battle: Battle, scene: Scene): { body: Pokemon; lands: () => boolean } {
  const side = battle.sides[0];
  const attack = (): boolean => {
    const mark = battle.log.length;
    const chosen = battle.choose('p1', view.doubles ? 'move 1 1, move 1' : 'move 1');
    battle.choose('p2', foeClick(view));
    return chosen && battle.log.slice(mark).some(line => line.startsWith('|-damage|p2'));
  };
  if (scene === 'fresh') return { body: side.active[0]!, lands: attack };
  if (scene === 'moved') {
    battle.choose('p1', view.doubles ? 'move 2, move 1' : 'move 2');
    battle.choose('p2', foeClick(view));
    return { body: side.active[0]!, lands: attack };
  }
  const bench = side.pokemon[view.doubles ? 2 : 1];
  bench.activeMoveActions = 5;
  return {
    body: bench,
    lands: () => {
      battle.choose('p1', view.doubles ? 'switch 3, move 1' : 'switch 2');
      battle.choose('p2', foeClick(view));
      return attack();
    },
  };
}

describe.each(ALL_VIEWS)('the first-turn chip follows the simulator: $name', view => {
  const ids = firstTurnMoves(view);

  test.runIf(ids.length > 0)('every first-turn-only damage move, fresh, after its first action and from the bench', () => {
    const wrong: string[] = [];
    for (const id of ids) {
      if (view.dex.moves.get(id).category === 'Status') continue;
      for (const scene of SCENES) {
        const battle = board(view, [id], scene);
        const { body, lands } = bodyOf(view, battle, scene);
        const chip = flinchChip(battle, body, battle.sides[1].active[0]!);
        const truth = lands();
        if ((chip > 0) !== truth) wrong.push(`${id} ${scene}: chip ${chip}, simulator lands ${truth}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  test.runIf(isReal(view, 'fakeout'))('Fake Out on a later turn has no chip', () => {
    const battle = board(view, ['fakeout']);
    const { body } = bodyOf(view, battle, 'moved');
    expect(flinchChip(battle, body, battle.sides[1].active[0]!)).toBe(0);
  });

  test.runIf(isReal(view, 'firstimpression'))('First Impression from the bench has a chip', () => {
    const battle = board(view, ['firstimpression'], 'benched');
    const { body } = bodyOf(view, battle, 'benched');
    expect(flinchChip(battle, body, battle.sides[1].active[0]!)).toBeGreaterThan(0);
  });

  test.runIf(isReal(view, 'fakeout') && isReal(view, 'firstimpression'))('two moves give the larger chip', () => {
    const chipOf = (moves: string[]): number => {
      const battle = board(view, moves, 'benched');
      return flinchChip(battle, battle.sides[0].pokemon[view.doubles ? 2 : 1], battle.sides[1].active[0]!);
    };
    const both = chipOf(['fakeout', 'firstimpression']);
    expect(both).toBe(Math.max(chipOf(['fakeout']), chipOf(['firstimpression'])));
    expect(both).toBeGreaterThan(0);
  });
});
