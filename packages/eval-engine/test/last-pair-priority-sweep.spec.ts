import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Battle, Pokemon } from '@pkmn/sim';
import { holderActsInFront, pairRace, raceBodies } from '../src/score/boost-race';
import { hitReader } from '../src/score/contact';
import { matchupTerms, sweepCells } from '../src/score/matchup';
import { residualReader } from '../src/score/residuals';
import { createMatchupCache, type MatchupCache, type PairThreat } from '../src/score/threat';
import { unansweredMons } from '../src/score/unanswered';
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

const REPLY_SETS = [['splash'], ['tackle'], ['splash', 'tackle'], ['tackle', 'protect'], ['quickattack', 'tackle'], ['quickattack', 'splash']];

interface Flags { priority: boolean; priorityMoves?: string[] }
interface Rates { user: number; foe: number }
interface Scene { battle: Battle; userSide: 0 | 1; threatWith: (flags: [user: Flags, foe: Flags], rates: Rates) => (attacker: Pokemon) => PairThreat }

const NONE: Flags = { priority: false };
const FIRM: Flags = { priority: true };

function pairScene(view: SimView, moveId: string, replies: string[], userSide: 0 | 1, userExtra: string[], foeExtra: string[]): Scene {
  const size = view.doubles ? 3 : 2;
  const users = Array.from({ length: size }, () => mon('Snorlax', [moveId, ...userExtra]));
  const foes = Array.from({ length: size }, () => mon('Blissey', [...replies, ...foeExtra]));
  const battle = userSide === 0 ? battleIn(view, users, foes) : battleIn(view, foes, users);
  return {
    battle, userSide,
    threatWith: ([user, foe], rates) => attacker => attacker.side.n === userSide
      ? { physical: rates.user, special: 0, ...user } : { physical: rates.foe, special: 0, ...foe },
  };
}

function cacheOf(scene: Scene, threat: (attacker: Pokemon) => PairThreat): MatchupCache {
  const bySide = scene.battle.sides.map(side => threat(side.active[0]!));
  return Object.assign(createMatchupCache('standard'), { get: (key: string) => bySide[key.startsWith('p1:') ? 0 : 1] });
}

interface Frame { name: string; rates: Rates; foeExtra?: string[]; stage?: number; yesOrNo?: true; read: (scene: Scene, threat: (attacker: Pokemon) => PairThreat) => unknown }

const MATCHUP_FRAMES: Frame[] = [
  { name: 'the tie of a pair', rates: { user: 2, foe: 2 }, yesOrNo: true, read: (scene, threat) => matchupTerms(scene.battle, cacheOf(scene, threat)).matchup },
  { name: 'a healer taken down before it heals', rates: { user: 1, foe: 0.4 }, foeExtra: ['softboiled'], read: (scene, threat) => matchupTerms(scene.battle, cacheOf(scene, threat)) },
  { name: 'a sweep that rests on the tie', rates: { user: 0.7, foe: 1 }, stage: 1, read: (scene, threat) => sweepCells(scene.userSide, scene.battle, threat, new Set()) },
  { name: 'the fast cell of a sweep', rates: { user: 0.3, foe: 0.34 }, stage: 2, read: (scene, threat) => sweepCells(scene.userSide, scene.battle, threat, new Set()) },
];

const UNANSWERED_FRAMES: Frame[] = [
  { name: 'the tie of an entry and of a sweep', rates: { user: 2, foe: 2 }, read: (scene, threat) => unansweredMons(scene.battle, cacheOf(scene, threat)) },
  { name: 'the hits a sweeper takes', rates: { user: 0.5, foe: 0.3 }, read: (scene, threat) => unansweredMons(scene.battle, cacheOf(scene, threat)) },
];

function racesOf({ battle, userSide }: Scene, threat: (attacker: Pokemon) => PairThreat) {
  const [user, foe] = [battle.sides[userSide].active[0]!, battle.sides[1 - userSide].active[0]!];
  const bodies = raceBodies(battle, residualReader(battle));
  return [[user, foe], [foe, user]].map(([mine, other]) => {
    const race = pairRace(mine, other, battle, threat, bodies, hitReader(battle));
    return [race.held, race.full, race.without('atk')];
  });
}

const BOOST_FRAMES: Frame[] = [
  { name: 'the race of a raised stage', rates: { user: 1, foe: 1 }, stage: 1, read: racesOf },
  {
    name: 'a holder taken down before it acts', rates: { user: 0.4, foe: 1 }, stage: 1,
    read: ({ battle, userSide }, threat) => holderActsInFront(battle.sides[userSide].active[0]!, [battle.sides[1 - userSide].active[0]!], battle, threat),
  },
];

describe('a priority move that waits on the foe\'s choice is a guess, held to the simulator', () => {
  beforeAll(() => setAskCheck(true));
  afterAll(() => setAskCheck(null));

  describe.each(ALL_VIEWS)('$name', view => {
    const replies = known(view, REPLIES);
    const asked = [...replies, ...known(view, ['softboiled'])];
    const moves = priorityMoves(view);
    const truth = new Map(moves.map(id => [id, new Map(asked.map(reply => [reply, simulatorVerdict(view, id, reply)]))]));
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

    const verdictOf = (id: string, against: string[]): 'holds' | 'waits' | 'spent' => {
      const tried = verdictsOf(id, against).filter(verdict => verdict === 'tried').length;
      return tried === against.length ? 'holds' : tried > 0 ? 'waits' : 'spent';
    };
    const sets = REPLY_SETS.map(set => known(view, set)).filter((set, index) => set.length === REPLY_SETS[index].length);
    const canFail = (id: string) => asked.some(reply => truth.get(id)!.get(reply) === 'refused');
    const scenesOf = moves.flatMap(id => (canFail(id) ? sets : [['tackle']]).filter(against => !verdictsOf(id, against).includes('unoffered') && verdictOf(id, against) !== 'spent')
      .flatMap(against => ([0, 1] as const).map(userSide => ({ id, against, userSide }))));

    function problemsOf(frame: Frame): string[] {
      return scenesOf.flatMap(({ id, against, userSide }) => {
        const scene = pairScene(view, id, against, userSide, ['splash'], frame.foeExtra ?? []);
        if (frame.stage) for (const body of scene.battle.sides[userSide].active) body!.boosts.atk = frame.stage;
        const foeMoves = against.filter(reply => moves.includes(reply));
        const foeFlag: Flags = foeMoves.length > 0 ? { priority: true, priorityMoves: foeMoves } : NONE;
        const read = (flags: [Flags, Flags]): string => JSON.stringify(frame.read(scene, scene.threatWith(flags, frame.rates)));
        const slow = read([NONE, NONE]);
        if (read([FIRM, NONE]) === slow) return [`${id}: the frame does not see the flag`];
        const verdict = verdictOf(id, [...against, ...(frame.foeExtra ?? [])]);
        const guess = verdict === 'waits' && foeMoves.length === 0;
        const firm = verdict === 'holds' && foeMoves.length === 0;
        const expected = guess && frame.yesOrNo ? '0' : firm ? read([FIRM, NONE]) : slow;
        const got = read([{ priority: true, priorityMoves: [id] }, foeFlag]);
        return got === expected ? [] : [`${id} of side ${userSide} against ${against.join('+')}: ${got} instead of ${expected}`];
      });
    }

    describe('the terms, the leak check off: the rows above hold it', () => {
      beforeAll(() => setAskCheck(false));
      afterAll(() => setAskCheck(true));

      test.each(BOOST_FRAMES)('boost race, $name: a guess is no first move', frame => {
        expect(problemsOf(frame)).toEqual([]);
      });

      test.each(UNANSWERED_FRAMES)('unanswered, $name: a guess is no first move', frame => {
        expect(problemsOf(frame)).toEqual([]);
      });

      test.each(MATCHUP_FRAMES)('matchup, $name: a guess is no first move', frame => {
        expect(problemsOf(frame)).toEqual([]);
      });
    });
  });
});
