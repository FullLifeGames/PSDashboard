import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import type { Battle, Pokemon, PokemonSet } from '@pkmn/sim';
import { holderActsInFront, pairRace, raceBodies } from '../src/score/boost-race';
import { hitReader } from '../src/score/contact';
import { openingEdge } from '../src/score/first-move';
import { lastPairRace } from '../src/score/last-pair';
import { matchupTerms, sweepCells } from '../src/score/matchup';
import { residualReader } from '../src/score/residuals';
import { createMatchupCache, threatGetter, type AxisThreat, type MatchupCache, type PairThreat } from '../src/score/threat';
import { unansweredMons } from '../src/score/unanswered';
import { firstTurnOnly, priorityAtUse, setAskCheck, tryReading } from '../src/sim-ask';
import { fingerprint } from './power-oracle';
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

type Stage = 'fresh' | 'acted' | 'benched';

function stagedBoard(view: SimView, moveId: string, reply: string, stage: Stage): Battle {
  const battle = battleIn(view,
    [mon('Snorlax', [moveId, 'splash']), mon('Snorlax', ['splash']), mon('Snorlax', ['splash'])],
    [mon('Blissey', [reply, 'splash']), mon('Blissey', ['splash'])]);
  const turns = stage === 'fresh' ? [] : stage === 'acted' ? ['move splash'] : ['move splash', view.doubles ? 'switch 3' : 'switch 2'];
  for (const turn of turns) {
    expect(battle.choose('p1', view.doubles ? `${turn}, move splash` : turn)).toBe(true);
    expect(battle.choose('p2', view.doubles ? 'move splash, move splash' : 'move splash')).toBe(true);
  }
  return battle;
}

function simulatorVerdict(view: SimView, moveId: string, reply: string, stage: Stage = 'fresh', prepare: (battle: Battle) => void = () => {}): Verdict {
  const battle = stage === 'fresh' ? slowUserBoard(view, moveId, reply) : stagedBoard(view, moveId, reply, stage);
  if (stage === 'benched') {
    battle.choose('p1', view.doubles ? 'switch 3, move splash' : 'switch 2');
    battle.choose('p2', view.doubles ? 'move splash, move splash' : 'move splash');
  }
  prepare(battle);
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

type Flags = string[];
interface Rates { user: number; foe: number }
interface Scene { battle: Battle; userSide: 0 | 1; threatWith: (flags: [user: Flags, foe: Flags], rates: Rates) => (attacker: Pokemon) => PairThreat }

const NONE: Flags = [];
const FIRM: Flags = ['quickattack'];

const hitOf = (fraction: number, id: string): AxisThreat => ({ id, fraction, holder: 'attacker', offense: 'atk', defense: 'def' });

const threatOf = (fraction: number, flags: Flags): PairThreat =>
  ({ physical: fraction, special: 0, hits: [hitOf(fraction, 'bodyslam')], priorityHits: flags.map(id => hitOf(fraction, id)) });

function pairScene(view: SimView, moveId: string, replies: string[], userSide: 0 | 1, userExtra: string[], foeExtra: string[], acted: boolean): Scene {
  const size = (view.doubles ? 2 : 1) + (acted ? 0 : 1);
  const users = Array.from({ length: size }, () => mon('Snorlax', [moveId, ...userExtra]));
  const foes = Array.from({ length: size }, () => mon('Blissey', [...replies, ...foeExtra]));
  const battle = userSide === 0 ? battleIn(view, users, foes) : battleIn(view, foes, users);
  if (acted) for (const body of battle.sides[userSide].active) body!.activeMoveActions = 1;
  return {
    battle, userSide,
    threatWith: ([user, foe], rates) => attacker => attacker.side.n === userSide
      ? threatOf(rates.user, user) : threatOf(rates.foe, foe),
  };
}

function cacheOf(scene: Scene, threat: (attacker: Pokemon) => PairThreat): MatchupCache {
  const bySide = scene.battle.sides.map(side => threat(side.active[0]!));
  return Object.assign(createMatchupCache('standard'), { get: (key: string) => bySide[key.startsWith('p1:') ? 0 : 1] });
}

interface Frame { name: string; rates: Rates; foeExtra?: string[]; foeHp?: number; stage?: number; yesOrNo?: true; evenClocks?: true; twoFoes?: true; laterTurns?: true; read: (scene: Scene, threat: (attacker: Pokemon) => PairThreat) => unknown }

const MATCHUP_FRAMES: Frame[] = [
  { name: 'the tie of a pair', rates: { user: 2, foe: 2 }, yesOrNo: true, read: (scene, threat) => matchupTerms(scene.battle, cacheOf(scene, threat)).matchup },
  { name: 'a healer taken down before it heals', rates: { user: 0.4, foe: 0.6 }, foeExtra: ['softboiled'], foeHp: 0.3, evenClocks: true, read: (scene, threat) => matchupTerms(scene.battle, cacheOf(scene, threat)) },
  { name: 'a sweep that rests on the tie', rates: { user: 0.7, foe: 1 }, stage: 1, read: (scene, threat) => sweepCells(scene.userSide, scene.battle, threat, new Set()) },
  { name: 'the fast cell of a sweep', rates: { user: 0.42, foe: 0.6 }, stage: 3, read: (scene, threat) => sweepCells(scene.userSide, scene.battle, threat, new Set()) },
];

type Pace = 'faster' | 'slower' | 'tied';
const SPEEDS: Record<Pace, [user: number, foe: number]> = { faster: [200, 100], slower: [100, 200], tied: [150, 150] };
const ORDER_SEEDS = ['1,2,3,4', '5,6,7,8', '9,10,11,12', '13,14,15,16'];

function pace(battle: Battle, userSide: 0 | 1, at: Pace, trickRoom: boolean): void {
  const [user, foe] = SPEEDS[at];
  for (const side of battle.sides) for (const body of side.pokemon) body.storedStats.spe = side.n === userSide ? user : foe;
  if (trickRoom) battle.field.addPseudoWeather('trickroom', battle.sides[0].active[0]!);
}

function ordinaryMoveFirst(view: SimView, moveId: string, at: Pace, trickRoom: boolean): boolean {
  return ORDER_SEEDS.every(seed => ['tackle', 'splash'].every(reply => {
    const team = (species: string, moves: string[]) => Array.from({ length: view.doubles ? 2 : 1 }, () => mon(species, moves));
    const battle = battleIn(view, team('Snorlax', [moveId, 'tackle', 'splash']), team('Blissey', ['tackle', 'splash']), seed);
    pace(battle, 0, at, trickRoom);
    const click = (move: string) => (view.doubles ? `move ${move}${move === 'tackle' ? ' 1' : ''}, move splash` : `move ${move}`);
    expect([battle.choose('p1', click('tackle')), battle.choose('p2', click(reply))]).toEqual([true, true]);
    const order = battle.log.filter(line => /^\|move\|p[12]a/.test(line)).map(line => line.slice(6, 8));
    expect(order.length).toBeGreaterThan(0);
    return order[0] === 'p1';
  }));
}

function loneScene(view: SimView, moves: [user: string[], foe: string[]], userSide: 0 | 1, at: Pace, trickRoom: boolean): Battle {
  const team = (species: string, own: string[]) => Array.from({ length: view.doubles ? 2 : 1 }, () => mon(species, own));
  const teams = [team('Snorlax', moves[0]), team('Blissey', moves[1])];
  const battle = battleIn(view, teams[userSide], teams[1 - userSide]);
  if (view.doubles) {
    for (const side of battle.sides) side.active[1]!.faint();
    battle.resolveFaints();
  }
  pace(battle, userSide, at, trickRoom);
  return battle;
}

const UNANSWERED_FRAMES: Frame[] = [
  { name: 'the tie of an entry and of a sweep', rates: { user: 2, foe: 2 }, laterTurns: true, read: (scene, threat) => unansweredMons(scene.battle, cacheOf(scene, threat)) },
  { name: 'the hits a sweeper takes', rates: { user: 0.5, foe: 0.3 }, twoFoes: true, laterTurns: true, read: (scene, threat) => unansweredMons(scene.battle, cacheOf(scene, threat)) },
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
    name: 'a holder taken down before it acts', rates: { user: 1, foe: 1 }, stage: 1,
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
    const truthActed = new Map(moves.map(id => [id, new Map(asked.map(reply => [reply, simulatorVerdict(view, id, reply, 'acted')]))]));
    const canFail = (id: string) => asked.some(reply => truth.get(id)!.get(reply) === 'refused' || truthActed.get(id)!.get(reply) === 'refused');
    const verdictsOf = (id: string, against: string[], acted = false) => against.map(reply => (acted ? truthActed : truth).get(id)!.get(reply)!);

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

    const verdictOf = (id: string, against: string[], acted: boolean): 'holds' | 'waits' | 'spent' => {
      const tried = verdictsOf(id, against, acted).filter(verdict => verdict === 'tried').length;
      return tried === against.length ? 'holds' : tried > 0 ? 'waits' : 'spent';
    };
    const sets = REPLY_SETS.map(set => known(view, set)).filter((set, index) => set.length === REPLY_SETS[index].length);
    const scenesOf = moves.flatMap(id => (canFail(id) ? sets : [['tackle']]).flatMap(against => [false, true].filter(acted => !verdictsOf(id, against, acted).includes('unoffered'))
      .flatMap(acted => ([0, 1] as const).map(userSide => ({ id, against, userSide, acted })))));

    const leadOver = (id: string, foeMoves: readonly string[]): number =>
      view.dex.moves.get(id).priority - Math.max(...foeMoves.map(reply => view.dex.moves.get(reply).priority));

    const flagged = (verdict: string, lead: number, foeFinishes: boolean): [own: boolean, foe: boolean] =>
      [verdict === 'holds' && lead > 0, foeFinishes && (verdict === 'spent' || verdict === 'holds' && lead < 0)];

    function problemsOf(frame: Frame): string[] {
      return scenesOf.filter(({ id, acted }) => (!acted || view.doubles || !frame.twoFoes) && (acted || !frame.laterTurns || !firstTurnOnly(view.dex, id))).flatMap(({ id, against, userSide, acted }) => {
        const boardOf = (): Scene => {
          const built = pairScene(view, id, against, userSide, ['splash'], frame.foeExtra ?? [], acted);
          if (frame.stage) for (const body of built.battle.sides[userSide].active) body!.boosts.atk = frame.stage;
          if (frame.foeHp) for (const body of built.battle.sides[1 - userSide].active) body!.sethp(Math.floor(body!.maxhp * frame.foeHp));
          return built;
        };
        const scene = boardOf();
        const foeMoves = against.filter(reply => moves.includes(reply));
        const foeFinishes = foeMoves.length > 0 && frame.rates.foe >= 1;
        const read = (flags: [Flags, Flags]): string => JSON.stringify(frame.read(scene, scene.threatWith(flags, frame.rates)));
        const slow = read([NONE, NONE]);
        if (read([FIRM, NONE]) === slow) return [`${id}: the frame does not see the flag`];
        const verdict = verdictOf(id, [...against, ...(frame.foeExtra ?? [])], acted);
        const guess = verdict === 'waits' && !foeFinishes;
        const lead = foeFinishes ? leadOver(id, foeMoves) : 1;
        const [firm, spent] = flagged(verdict, lead, foeFinishes);
        const speedTie = (): string => {
          const tied = boardOf();
          pace(tied.battle, userSide, 'tied', false);
          return JSON.stringify(frame.read(tied, tied.threatWith([NONE, NONE], frame.rates)));
        };
        const guessed = frame.yesOrNo ? () => '0' : frame.evenClocks && !foeMoves.length ? speedTie : undefined;
        const expected = guess && guessed ? guessed() : firm ? read([FIRM, NONE]) : spent ? read([NONE, FIRM]) : slow;
        const got = read([[id], foeMoves]);
        return got === expected ? [] : [`${id} of side ${userSide}${acted ? ' after its first turn' : ''} against ${against.join('+')}: ${got} instead of ${expected}`];
      });
    }

    test.each(['acted', 'benched'] as const)('every priority move of a body that has %s reads as the simulator tries it, and the live battle stays', stage => {
      const offered = moves.flatMap(id => replies.map(reply => ({ id, reply, verdict: simulatorVerdict(view, id, reply, stage) })))
        .filter(({ verdict }) => verdict !== 'unoffered');
      expect(offered.length).toBeGreaterThan(0);
      const wrong = offered.flatMap(({ id, reply, verdict }) => {
        const battle = stagedBoard(view, id, reply, stage);
        const user = battle.sides[0].pokemon.find(body => body.moveSlots.some(slot => slot.id === id))!;
        const foe = battle.sides[1].active[0]!;
        const bodies = battle.sides.flatMap(side => side.pokemon);
        const before = fingerprint(battle, bodies, id);
        const reading = tryReading(battle, user, foe, [id], [reply]).reading;
        if (fingerprint(battle, bodies, id) !== before) return [`${id} against ${reply}: the live battle changed`];
        return reading === (verdict === 'tried' ? 'holds' : 'spent') ? [] : [`${id} against ${reply}: ${reading}, the simulator ${verdict}`];
      });
      expect(wrong).toEqual([]);
    });

    test('a foe whose ability shifts a priority is read in the order the queue gives it', () => {
      const shifters = view.dex.abilities.all().filter(ability => ability.exists && ability.isNonstandard !== 'Future' && 'onModifyPriority' in ability);
      const wrong = shifters.flatMap(ability => known(view, ['tackle', 'splash', 'gust', 'absorb', 'protect']).flatMap(reply => moves.filter(canFail).flatMap(id => {
        const prepare = (battle: Battle) => { battle.sides[1].active[0]!.setAbility(ability.id); };
        const verdict = simulatorVerdict(view, id, reply, 'fresh', prepare);
        if (verdict === 'unoffered') return [];
        const battle = slowUserBoard(view, id, reply);
        prepare(battle);
        const reading = tryReading(battle, battle.sides[0].active[0]!, battle.sides[1].active[0]!, [id], [reply]).reading;
        return reading === (verdict === 'tried' ? 'holds' : 'spent') ? [] : [`${id} against ${reply} of ${ability.id}: ${reading}, the simulator ${verdict}`];
      })));
      expect(wrong).toEqual([]);
    });

    test('no condition of the Dex shifts a move\'s priority, nor does an ability or item of another body', () => {
      const entries = [
        ...view.dex.abilities.all(), ...view.dex.items.all(), ...view.dex.moves.all().flatMap(move => [move, move.condition ?? {}]),
        ...Object.keys(view.dex.data.Conditions).map(id => view.dex.conditions.get(id)),
      ];
      const foreign = entries.flatMap(entry => Object.keys(entry)).filter(key => /^on.+ModifyPriority$/.test(key));
      const held = Object.keys(view.dex.data.Conditions).filter(id => 'onModifyPriority' in view.dex.conditions.get(id));
      expect([...foreign, ...held]).toEqual([]);
    });

    test('a reply whose own handler raises its priority counts with the raised priority', () => {
      const raised = view.dex.moves.all()
        .filter(move => isReal(view, move.id) && move.category !== 'Status' && 'onModifyPriority' in move).map(move => move.id as string);
      const wrong = raised.flatMap(reply => ['', 'grassyterrain', 'psychicterrain'].flatMap(terrain => moves.flatMap(id => {
        const prepare = (battle: Battle) => { if (terrain) battle.field.setTerrain(terrain, battle.sides[1].active[0]!); };
        const verdict = simulatorVerdict(view, id, reply, 'fresh', prepare);
        if (verdict === 'unoffered') return [];
        const battle = slowUserBoard(view, id, reply);
        prepare(battle);
        const reading = tryReading(battle, battle.sides[0].active[0]!, battle.sides[1].active[0]!, [id], [reply]).reading;
        return reading === (verdict === 'tried' ? 'holds' : 'spent') ? [] : [`${id} against ${reply} in ${terrain || 'no terrain'}: ${reading}, the simulator ${verdict}`];
      })));
      expect(wrong).toEqual([]);
    });

    const paces = (['faster', 'slower', 'tied'] as const).flatMap(at => [false, true].map(trickRoom => ({ at, trickRoom })));
    const sceneName = (at: Pace, trickRoom: boolean, userSide: number) => `${at} side ${userSide}${trickRoom ? ' in Trick Room' : ''}`;

    function tieReads(battle: Battle, flags: [Flags, Flags], userSide: 0 | 1): { matchup: number; race: { winner: number; guess: boolean } } {
      const threat = (attacker: Pokemon): PairThreat => threatOf(2, flags[attacker.side.n === userSide ? 0 : 1]);
      const cache = () => cacheOf({ battle, userSide, threatWith: () => threat }, threat);
      const race = lastPairRace(battle, cache())!;
      return { matchup: matchupTerms(battle, cache()).matchup, race: { winner: race.winner, guess: !!race.guess } };
    }

    test.each(paces)('a waiting move of a $at side (Trick Room $trickRoom) is a guess unless its ordinary move is first anyway', ({ at, trickRoom }) => {
      const waiting = moves.flatMap(id => [['splash', 'tackle'], ['tackle', 'protect']].filter(against => verdictOf(id, against, false) === 'waits').map(against => ({ id, against })));
      const wrong = waiting.flatMap(({ id, against }) => {
        const certain = ordinaryMoveFirst(view, id, at, trickRoom);
        return ([0, 1] as const).flatMap(userSide => {
          const battle = loneScene(view, [[id, 'tackle'], against], userSide, at, trickRoom);
          const { matchup, race } = tieReads(battle, [[id], NONE], userSide);
          const sign = userSide === 0 ? 1 : -1;
          const right = certain ? matchup === sign && race.winner === userSide && !race.guess : matchup === 0 && race.guess;
          return right ? [] : [`${id} against ${against.join('+')}, ${sceneName(at, trickRoom, userSide)}: matchup ${matchup}, winner ${race.winner}, guess ${race.guess}; first for certain ${certain}`];
        });
      });
      expect(wrong).toEqual([]);
    });

    test('two flags that stand leave the tie to Speed: both wait, or the foe holds its own', () => {
      const both = known(view, ['suckerpunch']).filter(id => moves.includes(id));
      const wrong = both.flatMap(id => [id, 'quickattack'].flatMap(foeMove => paces.filter(({ at }) => at !== 'tied').flatMap(({ at, trickRoom }) => {
        const battle = loneScene(view, [[id, 'tackle', 'splash'], [foeMove, 'tackle', 'splash']], 0, at, trickRoom);
        const { matchup, race } = tieReads(battle, [[id], [foeMove]], 0);
        const first = (at === 'faster') !== trickRoom;
        return matchup === (first ? 1 : -1) && race.winner === (first ? 0 : 1) && !race.guess ? []
          : [`${id} against ${foeMove}, ${sceneName(at, trickRoom, 0)}: matchup ${matchup}, winner ${race.winner}, guess ${race.guess}`];
      })));
      expect(wrong).toEqual([]);
    });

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

      const waitingScenes = () => scenesOf.filter(({ id, against, acted }) => verdictOf(id, against, acted) === 'waits' && !against.some(reply => moves.includes(reply)));
      const waits = waitingScenes().length > 0;
      const pacedFrames = [...BOOST_FRAMES, ...UNANSWERED_FRAMES].flatMap(frame => paces.map(({ at, trickRoom }) => ({ frame, at, trickRoom, name: frame.name })));

      test.skipIf(!waits).each(pacedFrames)('$name, the waiting user $at (Trick Room $trickRoom): the waiting move reads as Speed orders the pair', ({ frame, at, trickRoom }) => {
        const scenes = waitingScenes().filter(({ acted }) => !acted || view.doubles || !frame.twoFoes);
        expect(scenes.length).toBeGreaterThan(0);
        const wrong = scenes.flatMap(({ id, against, userSide, acted }) => {
          const scene = pairScene(view, id, against, userSide, ['splash'], frame.foeExtra ?? [], acted);
          if (frame.stage) for (const body of scene.battle.sides[userSide].active) body!.boosts.atk = frame.stage;
          pace(scene.battle, userSide, at, trickRoom);
          const read = (flags: [Flags, Flags]): string => JSON.stringify(frame.read(scene, scene.threatWith(flags, frame.rates)));
          const [plainRead, got] = [read([NONE, NONE]), read([[id], NONE])];
          return got === plainRead ? [] : [`${id} of side ${userSide}${acted ? ' after its first turn' : ''} against ${against.join('+')}: ${got} instead of ${plainRead}`];
        });
        expect(wrong).toEqual([]);
      });

      test.runIf(waits)('a Speed stage that puts the waiting user in front reads Speed in the race without the stage too', () => {
        const fresh = waitingScenes().filter(({ acted }) => !acted);
        expect(fresh.length).toBeGreaterThan(0);
        const wrong = fresh.flatMap(({ id, against, userSide }) => {
          const scene = pairScene(view, id, against, userSide, ['splash'], [], false);
          pace(scene.battle, userSide, 'slower', false);
          for (const body of scene.battle.sides[userSide].active) body!.boosts.spe = 2;
          const [user, foe] = [scene.battle.sides[userSide].active[0]!, scene.battle.sides[1 - userSide].active[0]!];
          const raceOf = (flags: [Flags, Flags]) => {
            const threat = scene.threatWith(flags, { user: 1, foe: 1 });
            const race = pairRace(user, foe, scene.battle, threat, raceBodies(scene.battle, residualReader(scene.battle)), hitReader(scene.battle));
            return { held: JSON.stringify(race.held), staged: JSON.stringify(race.without('spe')) };
          };
          const [plainRace, flagged] = [raceOf([NONE, NONE]), raceOf([[id], NONE])];
          if (plainRace.held === plainRace.staged) return [`${id} of side ${userSide}: the stage does not move the race`];
          return flagged.held === plainRace.held && flagged.staged === plainRace.staged ? [] : [`${id} of side ${userSide} against ${against.join('+')}`];
        });
        expect(wrong).toEqual([]);
      });
    });
  });
});

type Step = (user: Pokemon, foe: Pokemon) => void;
interface MemoPart { part: string; moves: [user: string[], foe: string[]]; at: Pace; steps: Step[] }

const spend = (body: Pokemon, id: string): void => { body.moveSlots.find(slot => slot.id === id)!.pp = 0; };
const hurt = (body: Pokemon): void => { body.hp = 1; };

const MEMO_PARTS: MemoPart[] = [
  { part: 'the moves of the user', moves: [['suckerpunch', 'upperhand'], ['tackle']], at: 'slower', steps: [user => spend(user, 'suckerpunch')] },
  { part: 'the replies', moves: [['suckerpunch'], ['tackle', 'splash']], at: 'slower', steps: [(_user, foe) => spend(foe, 'splash')] },
  { part: 'the ability of the foe', moves: [['upperhand'], ['drainpunch']], at: 'faster', steps: [(_user, foe) => { foe.setAbility('triage'); }] },
  { part: 'the item of the user', moves: [['upperhand'], ['fakeout']], at: 'slower', steps: [user => { user.setItem('custapberry'); }, hurt] },
  { part: 'the item of the foe', moves: [['upperhand'], ['fakeout']], at: 'faster', steps: [(_user, foe) => { foe.setItem('custapberry'); }, (_user, foe) => hurt(foe)] },
];

const FINISHED = 1e-6;

const firstMoves = (battle: Battle, body: Pokemon, other: Pokemon): string[] =>
  (threatGetter(battle)(body, other).priorityHits ?? []).map(({ id }) => id).filter(id => priorityAtUse(battle, body, id) > 0);

describe.each(ALL_VIEWS.filter(view => isReal(view, 'upperhand')))('the answers kept past a search: $name', view => {
  const edge = (battle: Battle, userSide: 0 | 1, cache: MatchupCache) =>
    openingEdge({ threat: threatGetter(battle, cache), a: battle.sides[userSide].active[0]!, b: battle.sides[1 - userSide].active[0]! }, 1, FINISHED);

  test.each(MEMO_PARTS)('a change of $part is asked again', ({ moves, at, steps }) => {
    for (const userSide of [0, 1] as const) {
      const battle = loneScene(view, moves, userSide, at, false);
      const [user, foe] = [battle.sides[userSide].active[0]!, battle.sides[1 - userSide].active[0]!];
      const cache = createMatchupCache('standard');
      const before = edge(battle, userSide, cache);
      for (const step of steps) {
        step(user, foe);
        edge(battle, userSide, cache);
      }
      const { reading } = tryReading(battle, user, foe, firstMoves(battle, user, foe), foe.moveSlots.filter(slot => slot.pp > 0).map(slot => slot.id));
      const after = edge(battle, userSide, cache);
      expect(after).not.toEqual(before);
      expect(after.a.priority).toBe(reading === 'holds');
    }
  });

  interface Game { name: string; foeMove?: string; user?: Partial<PokemonSet>; foe?: Partial<PokemonSet>; hp?: number; speeds?: [user: number, foe: number]; terrain?: string; benched?: true; foeActed?: true }

  const CUSTAP = { item: 'custapberry' };
  const FULL: Partial<PokemonSet> = { ...CUSTAP, evs: { hp: 252, atk: 252, def: 0, spa: 252, spd: 4, spe: 0 } };
  const SMALLER: Partial<PokemonSet> = { ...CUSTAP, evs: { hp: 0, atk: 252, def: 0, spa: 252, spd: 4, spe: 0 } };
  const quarter = Math.floor(play({ name: '', user: FULL }, view)[1].maxhp / 4);
  const GAMES: Game[] = [
    { name: 'the foe faster' }, { name: 'the user faster', speeds: [200, 100] }, { name: 'another reply', foeMove: 'tackle' },
    { name: 'a Fake Out that comes too late', speeds: [200, 100], foeActed: true },
    { name: 'the foe slowed by its item', foe: { item: 'laggingtail' } },
    { name: 'Triage on the foe', foeMove: 'drainpunch', foe: { ability: 'Triage' }, speeds: [200, 100] }, { name: 'no Triage', foeMove: 'drainpunch', speeds: [200, 100] },
    { name: 'a quarter of the full HP left', user: FULL, hp: quarter },
    { name: 'the same HP of a smaller body', user: SMALLER, hp: quarter },
    { name: 'the same HP at a higher level', user: { ...CUSTAP, level: 90 }, hp: quarter },
    { name: 'Grassy Terrain', foeMove: 'grassyglide', terrain: 'grassyterrain' }, { name: 'no terrain', foeMove: 'grassyglide' },
    { name: 'a benched user', foeMove: 'fakeout', speeds: [200, 100], benched: true },
  ];

  function play({ foeMove = 'fakeout', user = {}, foe = {}, hp, speeds = [100, 200], terrain, benched, foeActed }: Game, at: SimView): [Battle, Pokemon, Pokemon] {
    const filler = Array.from({ length: at.doubles ? 2 : 1 }, () => mon('Chansey', ['splash']));
    const own = mon('Snorlax', ['upperhand'], user);
    const battle = battleIn(at, benched ? [...filler, own] : [own, ...filler], [mon('Blissey', [foeMove], foe), ...filler]);
    const [mine, other] = [battle.sides[0].pokemon.find(body => body.name === 'Snorlax')!, battle.sides[1].active[0]!];
    [mine.storedStats.spe, other.storedStats.spe] = speeds;
    if (hp) mine.hp = hp;
    if (foeActed) other.activeMoveActions = 1;
    if (terrain) battle.field.setTerrain(terrain, other);
    return [battle, mine, other];
  }

  test('two games in turn through one memo, of both game types, each read as the game alone', () => {
    const views = ALL_VIEWS.filter(other => other.dex === view.dex);
    const games = views.flatMap(at => GAMES.map(game => ({ at, game })));
    const truths = games.map(({ at, game }) => {
      const [battle, user, foe] = play(game, at);
      const alone = (body: Pokemon, other: Pokemon) => {
        const moves = firstMoves(battle, body, other);
        return moves.length ? tryReading(battle, body, other, moves, other.moveSlots.map(slot => slot.id)).reading : 'spent';
      };
      return [alone(user, foe), alone(foe, user)];
    });
    const lead = games.map(({ at, game }) => {
      const [battle, user, foe] = play(game, at);
      const [mine, theirs] = [user, foe].map(body => priorityAtUse(battle, body, body.moveSlots[0].id));
      return mine - theirs;
    });
    expect(lead.some((gap, index) => gap > 0 && String(truths[index]) === 'holds,holds')).toBe(true);
    expect(new Set(truths.map(String))).toEqual(new Set(['holds,holds', 'spent,holds', 'holds,spent', 'spent,spent']));
    const wrong = games.flatMap((first, i) => games.flatMap((second, j) => {
      const cache = createMatchupCache('standard');
      return [first, second].flatMap(({ at, game }, turn) => {
        const [battle, user, foe] = play(game, at);
        const { a, b, guess } = openingEdge({ threat: threatGetter(battle, cache), a: user, b: foe }, FINISHED, FINISHED);
        const played = turn === 0 ? i : j;
        const [mine, other] = truths[played].map(reading => reading === 'holds');
        return a.priority === (mine && (!other || lead[played] > 0)) && b.priority === (other && (!mine || lead[played] < 0)) && !guess ? [] : [`${at.name}, ${game.name}, after ${games[i].at.name}, ${games[i].game.name}`];
      });
    }));
    expect(wrong).toEqual([]);
  });

  test('a second search asks no Try event the first one has asked', () => {
    const battle = loneScene(view, [['suckerpunch'], ['tackle', view.doubles ? 'growl' : 'harden']], 0, 'slower', false);
    const tries = vi.spyOn(view.dex.moves.get('suckerpunch') as unknown as { onTry: () => unknown }, 'onTry');
    const asked = [1, 2].map(() => {
      edge(battle, 0, createMatchupCache('standard'));
      return tries.mock.calls.length;
    });
    tries.mockRestore();
    expect(asked[0]).toBeGreaterThan(0);
    expect(asked[1]).toBe(asked[0]);
  });
});

const COUNT_NO_OTHER_ROW_ASKS = 1_000_000;

test('the answers kept past a search have a bound: the first question is asked again in the end', () => {
  const view = ALL_VIEWS.find(({ name }) => name === 'Gen 9')!;
  const battle = loneScene(view, [['fakeout'], ['tackle']], 0, 'slower', false);
  const [user, foe] = [battle.sides[0].active[0]!, battle.sides[1].active[0]!];
  const threat = threatGetter(battle, createMatchupCache('standard'));
  const tries = vi.spyOn(view.dex.moves.get('fakeout') as unknown as { onTry: () => unknown }, 'onTry');
  const asksAt = (turns: number): boolean => {
    user.activeMoveActions = turns;
    const before = tries.mock.calls.length;
    openingEdge({ threat, a: user, b: foe }, FINISHED, FINISHED);
    return tries.mock.calls.length > before;
  };
  const first = COUNT_NO_OTHER_ROW_ASKS;
  expect([asksAt(first), asksAt(first)]).toEqual([true, false]);
  for (let turns = first + 1; turns <= first + 20_001; turns++) asksAt(turns);
  expect(asksAt(first)).toBe(true);
  tries.mockRestore();
});
