import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Battle, Pokemon, PokemonSet } from '@pkmn/sim';
import { openingEdge } from '../src/score/first-move';
import { lastPairRace } from '../src/score/last-pair';
import { matchupTerms } from '../src/score/matchup';
import { createMatchupCache, singleMoveFraction, threatGetter, type MatchupCache } from '../src/score/threat';
import { unansweredMons } from '../src/score/unanswered';
import { FixedDice, priorityAtUse, setAskCheck } from '../src/sim-ask';
import { sweepSelection } from './dice-fixtures';
import { fingerprint } from './power-oracle';
import { ALL_VIEWS, battleIn, known, mon, type SimView } from './sim-views';

type Entry = Record<string, unknown> & { id: string; name: string; exists: boolean; isNonstandard?: string | null; condition?: Record<string, unknown> };

const real = <T extends { exists: boolean; isNonstandard?: string | null }>(entries: readonly T[]): T[] => entries.filter(entry => entry.exists && entry.isNonstandard !== 'Future');
const abilities = (view: SimView): Entry[] => real(view.dex.abilities.all() as unknown as Entry[]);
const damaging = (view: SimView): string[] => [...new Set(real(view.dex.moves.all()).filter(move => !move.isMax && !move.isZ && move.category !== 'Status' && !move.flags.charge).map(move => move.id as string))].sort();
const shifting = (view: SimView): string[] => abilities(view).filter(ability => 'onModifyPriority' in ability).map(ability => ability.name);

const readsPriority = (entry: Record<string, unknown>): string[] =>
  Object.keys(entry).filter(key => /^on.*Try/.test(key) && typeof entry[key] === 'function' && /\bpriority\b/.test(String(entry[key])));

const TERRAINS = ['', 'grassyterrain', 'psychicterrain'];
const terrainsOf = (view: SimView): string[] => TERRAINS.filter(id => !id || (view.dex.moves.get(id).exists && view.dex.moves.get(id).isNonstandard !== 'Future'));

interface Board { user?: Partial<PokemonSet>; partner?: Partial<PokemonSet>; foe?: Partial<PokemonSet>; ally?: Partial<PokemonSet>; terrain?: string; foeTypes?: string[]; prepare?: (battle: Battle) => void }

const FINISHED = 1e-6;
const repliesTo = (id: string): string[] => (id === 'upperhand' ? ['quickattack'] : ['tackle']);

function boardOf(view: SimView, moveId: string, { user, partner, foe, ally, terrain, foeTypes, prepare }: Board): Battle {
  const second = view.doubles ? [mon('Chansey', ['splash'], partner)] : [];
  const other = view.doubles ? [mon('Chansey', ['splash'], ally)] : [];
  const battle = battleIn(view, [mon('Snorlax', [moveId, 'splash'], user), ...second], [mon('Mew', repliesTo(moveId), { ...foe, evs: { hp: 252, atk: 0, def: 252, spa: 0, spd: 252, spe: 0 } }), ...other]);
  if (foeTypes) battle.sides[1].active[0]!.types = foeTypes;
  if (terrain) battle.field.setTerrain(terrain, battle.sides[1].active[0]!);
  prepare?.(battle);
  return battle;
}

const bodiesOf = (battle: Battle): [Pokemon, Pokemon] => [battle.sides[0].active[0]!, battle.sides[1].active[0]!];

function flagged(battle: Battle, cache: MatchupCache = createMatchupCache('standard')): boolean {
  const [a, b] = bodiesOf(battle);
  return openingEdge({ threat: threatGetter(battle, cache), a, b }, 1, FINISHED).a.priority;
}

const deals = (battle: Battle): boolean => {
  const [a, b] = bodiesOf(battle);
  const { physical, special, axes } = threatGetter(battle)(a, b);
  return physical > 0 || special > 0 || !!axes;
};

function playsFirst(view: SimView, moveId: string, battle: Battle): boolean {
  const [user, foe] = bodiesOf(battle);
  let priority = 0;
  let landed = false;
  const run = battle.runEvent.bind(battle) as (...args: unknown[]) => unknown;
  battle.runEvent = ((event: string, target: unknown, source: unknown, effect: { id?: string } | null, ...rest: unknown[]) => {
    const answer = run(event, target, source, effect, ...rest);
    if (effect?.id !== moveId || (target !== user && source !== user)) return answer;
    if (event === 'ModifyPriority') priority = Number(answer);
    if (event === 'TryHit') landed = Array.isArray(answer) && Array.isArray(target) ? !!answer[target.indexOf(foe)] : !!answer;
    return answer;
  }) as typeof battle.runEvent;
  const clicks = view.doubles ? ['move 1 1, move 1', 'move 1, move 1', 'move 1 1, pass'] : ['move 1'];
  for (const side of battle.sides) expect(clicks.some(click => battle.choose(side.id, click))).toBe(true);
  return priority > 0 && landed;
}

describe.each(ALL_VIEWS)('a priority move at use, held to the turn the simulator plays: $name', view => {
  beforeAll(() => setAskCheck(true));
  afterAll(() => setAskCheck(null));

  const moves = damaging(view);
  const shifters = shifting(view);
  const raw = moves.filter(id => view.dex.moves.get(id).priority > 0);
  const own = moves.filter(id => 'onModifyPriority' in view.dex.moves.get(id));
  const shiftedBy = (ability: string): string[] => moves.filter(id => {
    const battle = boardOf(view, id, { user: { ability } });
    return priorityAtUse(battle, bodiesOf(battle)[0], id) > view.dex.moves.get(id).priority;
  });

  test('every damaging move under every shifting ability, on every terrain, at full HP and hurt, reads the priority the queue gives it', () => {
    const wrong = ['No Ability', ...shifters].flatMap(ability => terrainsOf(view).flatMap(terrain => [false, true].flatMap(hurt => [false, true].flatMap(muted => {
      const battle = boardOf(view, 'tackle', { user: { ability }, terrain });
      const [user] = bodiesOf(battle);
      if (hurt) user.hp -= 1;
      if (muted) user.addVolatile('gastroacid');
      return moves.flatMap(id => {
        const [action] = battle.queue.resolveAction({ choice: 'move', pokemon: user, moveid: id, targetLoc: 1 } as never).filter(each => each.choice === 'move');
        const got = priorityAtUse(battle, user, id);
        return got === action.priority ? [] : [`${id} of ${ability}${muted ? ' muted' : ''}${hurt ? ' hurt' : ''} on ${terrain || 'no terrain'}: ${got}, the queue ${action.priority}`];
      });
    }))));
    expect(wrong).toEqual([]);
  });

  const stoppers = abilities(view).filter(ability => readsPriority(ability).length > 0).map(ability => ability.name);
  const breakers = abilities(view).filter(ability => /ignoreAbility\s*=\s*true/.test(String(ability.onModifyMove))).map(ability => ability.name);

  test('the handlers that read a priority to refuse a move are the ones the reading asks', () => {
    const events = new Set(abilities(view).flatMap(readsPriority));
    const conditions = real(view.dex.moves.all() as unknown as Entry[]).filter(move => move.condition && readsPriority(move.condition).length > 0).map(move => move.id);
    expect([...events].filter(event => event !== 'onFoeTryMove')).toEqual([]);
    expect(conditions.filter(id => id !== 'psychicterrain' && id !== 'quickguard')).toEqual([]);
    if (view.dex.gen === 9) expect([stoppers.length > 2, conditions.length]).toEqual([true, 2]);
  });

  const mute = (body: (battle: Battle) => Pokemon) => (battle: Battle): void => { body(battle).addVolatile('gastroacid'); };
  const terrain = terrainsOf(view).find(id => id === 'psychicterrain');
  const boards: { name: string; board: Board }[] = [
    { name: 'nothing in the way', board: {} },
    ...stoppers.flatMap(ability => [
      { name: `${ability} on the target`, board: { foe: { ability } } },
      { name: `${ability} muted`, board: { foe: { ability }, prepare: mute(battle => battle.sides[1].active[0]!) } },
      ...breakers.map(breaker => ({ name: `${ability} against ${breaker}`, board: { foe: { ability }, user: { ability: breaker } } })),
      { name: `${ability} behind an Ability Shield`, board: { foe: { ability, item: 'Ability Shield' }, user: { ability: breakers[0] } } },
      ...(view.doubles ? [
        { name: `${ability} beside the target`, board: { ally: { ability } } },
        { name: `${ability} beside the target, muted`, board: { ally: { ability }, prepare: mute(battle => battle.sides[1].active[1]!) } },
        { name: `${ability} beside the target against ${breakers[0]}`, board: { ally: { ability }, user: { ability: breakers[0] } } },
        { name: `${ability} beside the user`, board: { partner: { ability } } },
        { name: `${ability} on a fallen partner of the target`, board: { ally: { ability }, prepare: (battle: Battle) => { battle.sides[1].active[1]!.faint(); battle.resolveFaints(); } } },
      ] : []),
    ]),
    ...(terrain ? [
      { name: 'Psychic Terrain', board: { terrain } },
      { name: 'Psychic Terrain, a Flying target', board: { terrain, foeTypes: ['Flying'] } },
      { name: 'Psychic Terrain, a target with Levitate', board: { terrain, foe: { ability: 'Levitate' } } },
      { name: 'Psychic Terrain, a muted Levitate', board: { terrain, foe: { ability: 'Levitate' }, prepare: mute((battle: Battle) => battle.sides[1].active[0]!) } },
      { name: 'Psychic Terrain, an Air Balloon', board: { terrain, foe: { item: 'Air Balloon' } } },
      { name: 'Psychic Terrain, a Flying target with an Iron Ball', board: { terrain, foeTypes: ['Flying'], foe: { item: 'Iron Ball' } } },
      { name: 'Psychic Terrain, an airborne user', board: { terrain, user: { item: 'Air Balloon' } } },
    ] : []),
    ...terrainsOf(view).filter(id => id === 'grassyterrain').map(id => ({ name: 'Grassy Terrain', board: { terrain: id } })),
  ];

  const users: { id: string; ability?: string }[] = [
    ...[...raw, ...own].map(id => ({ id })), ...shifters.flatMap(ability => sweepSelection(shiftedBy(ability), 'moves').map(id => ({ id, ability }))),
  ];

  test('every priority move against every handler that can stop it goes first exactly where the turn lets it through', () => {
    const seen = new Set<boolean>();
    const cache = createMatchupCache('standard');
    const wrong = users.flatMap(({ id, ability }) => boards.filter(({ board }) => !ability || !board.user?.ability).flatMap(({ name, board }) => {
      const battle = boardOf(view, id, ability ? { ...board, user: { ...board.user, ability } } : board);
      if (!deals(battle)) return [];
      const before = fingerprint(battle, battle.sides.flatMap(side => side.pokemon), id);
      const [shared, fresh] = [flagged(battle, cache), flagged(battle)];
      if (fingerprint(battle, battle.sides.flatMap(side => side.pokemon), id) !== before) return [`${id}, ${name}: the live battle changed`];
      const truth = playsFirst(view, id, battle);
      seen.add(truth);
      return shared === truth && fresh === truth ? [] : [`${id}${ability ? ` of ${ability}` : ''}, ${name}: first ${fresh}, over a shared memo ${shared}, the simulator ${truth}`];
    }));
    expect(wrong).toEqual([]);
    expect(seen.has(true)).toBe(true);
    if (terrain || stoppers.length > 0) expect(seen.has(false)).toBe(true);
  });

  test.runIf(known(view, ['quickguard']).length > 0 && view.dex.gen > 4)('Quick Guard stops the move in its own turn and is gone at the next choice', () => {
    const wrong = raw.filter(id => !['fakeout', 'firstimpression', 'suckerpunch', 'thunderclap', 'upperhand'].includes(id) && view.dex.moves.get(id).priority < 3).flatMap(id => {
      const battle = boardOf(view, id, { foe: { moves: ['quickguard'] } });
      if (!deals(battle)) return [];
      const [, foe] = bodiesOf(battle);
      const hp = foe.hp;
      expect([battle.choose('p1', view.doubles ? 'move 1 1, move 1' : 'move 1'), battle.choose('p2', view.doubles ? 'move 1, move 1' : 'move 1')]).toEqual([true, true]);
      const bypasses = !view.dex.moves.get(id).flags.protect;
      return (foe.hp === hp) === !bypasses && !('quickguard' in foe.side.sideConditions) && flagged(battle) ? [] : [id];
    });
    expect(wrong).toEqual([]);
  });
});

const VIEWS = ALL_VIEWS.filter(view => view.dex.gen >= 7);
const SIDES = [0, 1] as const;
const JET = ['aquajet', 'liquidation'];

interface Duel { moves?: string[]; user?: Partial<PokemonSet>; foe?: Partial<PokemonSet>; replies?: string[]; terrain?: string; faster?: boolean }
type HpOf = (hits: { weak: number; strong: number }) => number;

const AT_ONCE: HpOf = ({ weak }) => weak * 0.8;
const NOT_AT_ONCE: HpOf = ({ weak, strong }) => (weak + strong) / 2;
const ON_THE_SECOND_TURN: HpOf = ({ weak, strong }) => strong + weak / 2;
const NOT_ON_THE_SECOND_TURN: HpOf = ({ weak, strong }) => strong + (weak + strong) / 2;

function duelOf(view: SimView, at: 0 | 1, foeHp: HpOf, { moves = JET, user = {}, foe = {}, replies = ['bodyslam'], terrain, faster = false }: Duel = {}): Battle {
  const filler = view.doubles ? [mon('Chansey', ['splash'])] : [];
  const bulky = { hp: 252, atk: 0, def: 252, spa: 0, spd: 4, spe: 0 };
  const teams = [[mon('Azumarill', moves, { evs: { ...bulky, atk: 252, def: 4 }, ...user }), ...filler], [mon('Snorlax', replies, { evs: bulky, ...foe }), ...filler]];
  const battle = battleIn(view, teams[at], teams[1 - at]);
  if (view.doubles) {
    for (const side of battle.sides) side.active[1]!.faint();
    battle.resolveFaints();
  }
  if (terrain) battle.field.setTerrain(terrain, battle.sides[0].active[0]!);
  const [mine, other] = [battle.sides[at].active[0]!, battle.sides[1 - at].active[0]!];
  const [weak, strong] = moves.map(id => singleMoveFraction(mine, other, id, battle));
  const left = foeHp({ weak, strong });
  const turns = Math.ceil(left / strong);
  const taken = singleMoveFraction(other, mine, replies[0], battle) * (turns - 0.5);
  expect([weak < 0.6 * strong, left < 1, taken < 1]).toEqual([true, true, true]);
  other.hp = Math.ceil(other.maxhp * left);
  mine.hp = Math.ceil(mine.maxhp * taken);
  [mine.storedStats.spe, other.storedStats.spe] = faster ? [200, 100] : [100, 200];
  return battle;
}

function firstOf(battle: Battle, at: 0 | 1): boolean | 'guess' {
  const race = lastPairRace(battle, createMatchupCache('standard'))!;
  expect(race.margin).toBe(0);
  const { matchup } = matchupTerms(battle, createMatchupCache('standard'));
  expect(Math.sign(matchup)).toBe(race.guess ? 0 : race.winner === 0 ? 1 : -1);
  return race.guess ? 'guess' : race.winner === at;
}

function wins(battle: Battle, at: 0 | 1, turns: number, last: 1 | 2): boolean {
  battle.prng = new FixedDice({ likely: true });
  const foe = battle.sides[1 - at].active[0]!;
  const click = (move: number) => (battle.gameType === 'doubles' ? `move ${move} 1, pass` : `move ${move}`);
  for (let turn = 1; turn <= turns && !battle.ended; turn++) {
    if (!battle.choose(battle.sides[at].id, click(turn === turns ? last : 2))) return false;
    expect(battle.choose(battle.sides[1 - at].id, click(1))).toBe(true);
  }
  expect(battle.ended).toBe(true);
  return foe.fainted;
}

describe.each(VIEWS)('an even race and a priority move: $name', view => {
  const has = (id: string): boolean => real([view.dex.moves.get(id)]).length > 0;
  const rows: [scene: string, hp: HpOf, turns: number, duel: Duel, expected: boolean][] = [
    ['a priority move weaker than the HP left leaves the tie to Speed', NOT_AT_ONCE, 1, {}, false],
    ['the same from the faster side', NOT_AT_ONCE, 1, { faster: true }, true],
    ['a priority move that finishes the foe goes first', AT_ONCE, 1, {}, true],
    ['one that finishes the foe after a turn of the strong move goes first', ON_THE_SECOND_TURN, 2, {}, true],
    ['one too weak for the HP left after a turn leaves the tie to Speed', NOT_ON_THE_SECOND_TURN, 2, {}, false],
    ['a Fake Out goes first on the first turn', AT_ONCE, 1, { moves: ['fakeout', 'liquidation'] }, true],
    ['a Fake Out that would finish on the second turn is spent', ON_THE_SECOND_TURN, 2, { moves: ['fakeout', 'liquidation'] }, false],
    ['Psychic Terrain stops the finishing move', AT_ONCE, 1, { terrain: 'psychicterrain' }, false],
    ['Queenly Majesty stops the finishing move', AT_ONCE, 1, { foe: { ability: 'Queenly Majesty' } }, false],
    ...(has('grassyglide') ? [
      ['Grassy Glide goes first on Grassy Terrain', AT_ONCE, 1, { moves: ['grassyglide', 'hammerarm'], terrain: 'grassyterrain' }, true],
      ['Grassy Glide without the terrain is no priority move', AT_ONCE, 1, { moves: ['grassyglide', 'hammerarm'] }, false],
    ] as [string, HpOf, number, Duel, boolean][] : []),
  ];

  test.each(rows)('%s', (_scene, hp, turns, duel, expected) => {
    for (const at of SIDES) {
      expect(firstOf(duelOf(view, at, hp, duel), at)).toBe(expected);
      const played = [1, 2].some(last => wins(duelOf(view, at, hp, duel), at, turns, last as 1 | 2));
      expect(played).toBe(expected);
    }
  });

  test('a Fake Out that leaves the foe standing leaves the tie to Speed, whatever its flinch is worth', () => {
    for (const at of SIDES) expect(firstOf(duelOf(view, at, NOT_AT_ONCE, { moves: ['fakeout', 'liquidation'] }), at)).toBe(false);
  });

  test('a Sucker Punch that waits on the foe is a guess only where it finishes the foe', () => {
    const duel: Duel = { moves: ['suckerpunch', 'doubleedge'], replies: ['bodyslam', 'protect'] };
    for (const at of SIDES) {
      expect([AT_ONCE, NOT_AT_ONCE].map(hp => firstOf(duelOf(view, at, hp, duel), at))).toEqual(['guess', false]);
    }
  });

  test('a Focus Sash keeps the foe standing: the priority move finishes it only once the Sash is spent', () => {
    const opening = (item: string): boolean => {
      const battle = boardOf(view, 'extremespeed', { foe: { item }, prepare: ({ sides }) => { sides[0].active[0]!.storedStats.atk = 9999; } });
      const [a, b] = bodiesOf(battle);
      return openingEdge({ threat: threatGetter(battle, createMatchupCache('standard')), a, b }, 1, 1).a.priority;
    };
    expect([opening(''), opening('Focus Sash')]).toEqual([true, false]);
  });

  test('a sweeper has its Fake Out for the first foe only', () => {
    const decided = (moves: string[]) => {
      const foes = [1, 2].map(() => mon('Snorlax', ['bodyslam']));
      const battle = battleIn(view, [mon('Azumarill', moves), ...(view.doubles ? [mon('Chansey', ['splash'])] : [])], foes);
      if (view.doubles) { battle.sides[0].active[1]!.faint(); battle.resolveFaints(); }
      for (const body of battle.sides.flatMap(side => side.pokemon)) if (!body.fainted) [body.hp, body.storedStats.spe] = [1, body.side.n ? 200 : 100];
      return unansweredMons(battle, createMatchupCache('standard')).decided?.side;
    };
    expect([decided(JET), decided(['fakeout', 'liquidation'])]).toEqual(['p1', undefined]);
  });
});

const upperHandLeftToSpeed = (sides: string[][]): boolean => sides.some(clicks => clicks.join() === 'upperhand') ||
  sides.some(clicks => clicks.includes('upperhand')) && sides.some(clicks => clicks.includes('fakeout'));

describe.each(ALL_VIEWS.filter(view => view.dex.gen > 3))('a finishing priority move on both seats: $name', view => {
  const moves = damaging(view).filter(id => (view.dex.moves.get(id).priority > 0 || 'onModifyPriority' in view.dex.moves.get(id)) && deals(boardOf(view, id, {})));

  const boardWith = (mine: string[], theirs: string[], faster: boolean, terrain: string): Battle => {
    const filler = view.doubles ? [mon('Chansey', ['splash'])] : [];
    const battle = battleIn(view, [mon('Snorlax', mine), ...filler], [mon('Mew', theirs), ...filler]);
    for (const side of battle.sides) if (view.doubles) side.active[1]!.faint();
    battle.resolveFaints();
    bodiesOf(battle).forEach((body, index) => { Object.assign(body, { types: ['???'], hp: 1 }); body.storedStats.spe = (index === 0) === faster ? 200 : 100; });
    if (terrain) battle.field.setTerrain(terrain, battle.sides[0].active[0]!);
    battle.prng = new FixedDice({ likely: true });
    return battle;
  };

  function winnerOf(mine: string[], theirs: string[], faster: boolean, terrain: string): 'a' | 'b' | 'guess' {
    const click = (index: number) => (view.doubles ? `move ${index + 1} 1, pass` : `move ${index + 1}`);
    const played = mine.map((_, row) => theirs.map((_, column) => {
      const battle = boardWith(mine, theirs, faster, terrain);
      expect([battle.choose('p1', click(row)), battle.choose('p2', click(column))]).toEqual([true, true]);
      return bodiesOf(battle).map(body => body.fainted);
    }));
    if (played.some(row => row.every(([, foe]) => foe))) return 'a';
    return theirs.some((_, column) => played.every(row => row[column][0])) ? 'b' : 'guess';
  }

  test('every pair of priority moves, with and without a plain attack beside them: the one the turn plays first wins', () => {
    const landing = moves.filter(id => winnerOf([id], repliesTo(id), true, id === 'grassyglide' ? 'grassyterrain' : '') === 'a');
    const pairs = sweepSelection(landing.flatMap(mine => landing.map(theirs => `${mine} ${theirs}`)), 'moves').map(pair => pair.split(' '));
    const seen = new Map<string, number>();
    const cache = createMatchupCache('standard');
    const wrong = pairs.flatMap(([mine, theirs]) => [[[mine], [theirs]], [[mine, 'tackle'], [theirs]], [[mine], [theirs, 'tackle']], [[mine, 'tackle'], [theirs, 'tackle']]].flatMap(([own, other]) => [true, false].flatMap(faster => {
      const terrain = [mine, theirs].includes('grassyglide') ? 'grassyterrain' : '';
      const race = lastPairRace(boardWith(own, other, faster, terrain), cache)!;
      const [read, truth] = [race.guess ? 'guess' : race.winner === 0 ? 'a' : 'b', winnerOf(own, other, faster, terrain)];
      seen.set(truth, (seen.get(truth) ?? 0) + 1);
      return read === truth || upperHandLeftToSpeed([own, other]) ? [] : [`${own.join('+')} against ${other.join('+')}, ${faster ? 'faster' : 'slower'}: read ${read}, played ${truth}`];
    })));
    expect(wrong).toEqual([]);
    expect([seen.get('a')! > 0, seen.get('b')! > 0]).toEqual([true, true]);
  });
});

describe.each(['gen9customgame', 'gen9doublescustomgame'])('two finishing priority moves at 5 %% HP, %s', format => {
  const DRAGONITE = (moves: string[]) => mon('Dragonite', moves, { ability: 'Inner Focus' });
  const rows: [scene: string, mine: PokemonSet, theirs: PokemonSet][] = [
    ['Extreme Speed against the Aqua Jet of a faster Barraskewda', DRAGONITE(['extremespeed']), mon('Barraskewda', ['aquajet'], { ability: 'Swift Swim' })],
    ['Extreme Speed against the Sucker Punch of a faster Meowscarada', DRAGONITE(['extremespeed']), mon('Meowscarada', ['suckerpunch'], { ability: 'Overgrow' })],
    ['Extreme Speed or Dragon Claw against the Sucker Punch of a faster Meowscarada', DRAGONITE(['extremespeed', 'dragonclaw']), mon('Meowscarada', ['suckerpunch'], { ability: 'Overgrow' })],
  ];

  test.each(rows)('%s: Dragonite wins, on either seat', (_scene, mine, theirs) => {
    const view = ALL_VIEWS.find(each => each.format === format)!;
    const filler = view.doubles ? [mon('Blissey', ['softboiled'])] : [];
    for (const at of SIDES) {
      const teams = [[mine, ...filler], [theirs, ...filler]];
      const battle = battleIn(view, teams[at], teams[1 - at]);
      for (const side of battle.sides) if (view.doubles) side.active[1]!.faint();
      battle.resolveFaints();
      const [dragonite, other] = [battle.sides[at].active[0]!, battle.sides[1 - at].active[0]!];
      for (const body of [dragonite, other]) body.sethp(Math.floor(body.maxhp * 0.05));
      expect(dragonite.storedStats.spe).toBeLessThan(other.storedStats.spe);
      const { decided } = unansweredMons(battle, createMatchupCache('standard'));
      expect([lastPairRace(battle)?.winner, Math.sign(matchupTerms(battle).matchup), decided?.species]).toEqual([at, at ? -1 : 1, 'Dragonite']);
      battle.prng = new FixedDice({ likely: true });
      const click = view.doubles ? 'move 1 1, pass' : 'move 1';
      expect([battle.choose('p1', click), battle.choose('p2', click), dragonite.fainted, other.fainted]).toEqual([true, true, false, true]);
    }
  });
});
