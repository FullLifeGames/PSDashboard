import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Battle } from '@pkmn/sim';
import { setAskCheck, tryReading } from '../src/sim-ask';
import { ALL_VIEWS, battleIn, known, mon, type SimView } from './sim-views';

type Verdict = 'tried' | 'refused' | 'unoffered';

const REPLIES = ['splash', 'tackle', 'protect', 'quickattack', 'extremespeed'];

const isReal = (view: SimView, id: string): boolean => {
  const move = view.dex.moves.get(id);
  return move.exists && move.isNonstandard !== 'Future' && !move.isMax && !move.isZ;
};

const priorityMoves = (view: SimView): string[] =>
  [...new Set(view.dex.moves.all().filter(move => isReal(view, move.id) && move.priority > 0 && move.category !== 'Status').map(move => move.id))].sort();

const slowUserBoard = (view: SimView, moveId: string, reply: string): Battle => battleIn(view,
  [mon('Snorlax', [moveId, 'splash']), mon('Snorlax', ['splash'])], [mon('Blissey', [reply, 'splash']), mon('Blissey', ['splash'])]);

function simulatorVerdict(view: SimView, moveId: string, reply: string): Verdict {
  const battle = slowUserBoard(view, moveId, reply);
  let verdict: Verdict = 'unoffered';
  const original = battle.singleEvent.bind(battle);
  battle.singleEvent = ((eventid: string, effect: { id: string; effectType: string }, ...rest: unknown[]) => {
    const answer = (original as (...args: unknown[]) => unknown)(eventid, effect, ...rest);
    if (eventid === 'Try' && effect.effectType === 'Move' && effect.id === moveId) verdict = answer ? 'tried' : 'refused';
    return answer;
  }) as typeof battle.singleEvent;
  const clicks = view.doubles ? ['move 1 1, move 1', 'move 1, move 1'] : ['move 1'];
  if (!clicks.some(click => battle.choose('p1', click))) return 'unoffered';
  const foeClicks = view.doubles ? ['move 1 1, move 1', 'move 1, move 1'] : ['move 1'];
  if (!foeClicks.some(click => battle.choose('p2', click))) return 'unoffered';
  return verdict;
}

const subsets = <T>(items: T[]): T[][] =>
  Array.from({ length: 2 ** items.length - 1 }, (_, bits) => items.filter((_item, index) => ((bits + 1) >> index) & 1));

describe('a priority move that waits on the foe\'s choice is a guess, held to the simulator', () => {
  beforeAll(() => setAskCheck(true));
  afterAll(() => setAskCheck(null));

  describe.each(ALL_VIEWS)('$name', view => {
    const replies = known(view, REPLIES);
    const moves = priorityMoves(view);
    const truth = new Map(moves.map(id => [id, new Map(replies.map(reply => [reply, simulatorVerdict(view, id, reply)]))]));
    const verdictsOf = (id: string, against: string[]) => against.map(reply => truth.get(id)!.get(reply)!);

    const expectedGuess = (ids: string[], against: string[]): boolean => {
      const passes = (id: string, kind: Verdict) => verdictsOf(id, against).some(verdict => verdict === kind);
      const holds = ids.some(id => !passes(id, 'refused'));
      return !holds && ids.some(id => passes(id, 'tried'));
    };

    const askModule = (ids: string[], against: string[]): boolean => {
      const battle = slowUserBoard(view, ids[0], 'splash');
      const [user, foe] = [battle.sides[0].active[0]!, battle.sides[1].active[0]!];
      return tryReading(battle, user, foe, ids, against).reading === 'waits';
    };

    test('the sweep reaches priority moves, and Sucker Punch is a guess where the Dex has it', () => {
      expect(moves.length).toBeGreaterThan(0);
      if (view.dex.moves.get('suckerpunch').exists && isReal(view, 'suckerpunch')) {
        expect(expectedGuess(['suckerpunch'], replies)).toBe(true);
      }
    });

    test('every priority move, against every set of replies, reads as the simulator\'s Try event answers', () => {
      const wrong = moves.flatMap(id => subsets(replies).filter(against => askModule([id], against) !== expectedGuess([id], against))
        .map(against => `${id} against ${against.join('+')}`));
      expect(wrong).toEqual([]);
    });

    test('two priority moves together: one that holds against every reply ends the guess', () => {
      const partners = known(view, ['quickattack', 'suckerpunch']).filter(id => moves.includes(id));
      const wrong = moves.flatMap(id => partners.filter(other => other !== id).flatMap(other =>
        subsets(replies).filter(against => askModule([id, other], against) !== expectedGuess([id, other], against))
          .map(against => `${id}+${other} against ${against.join('+')}`)));
      expect(wrong).toEqual([]);
    });
  });
});
