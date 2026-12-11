import { describe, expect, test } from 'vitest';
import type { Battle, Pokemon, PokemonSet } from '@pkmn/sim';
import { choiceList } from '../src/forward/choices';
import { createRootPosition, forkBattle } from '../src/forward/position';
import { applyChoice } from '../src/forward/switches';
import { serializeBattleStable } from '../src/forward/serialize';
import { ALL_VIEWS, battleIn, mon, type SimView } from './sim-views';

const SEED: [number, number, number, number] = [1, 2, 3, 4];
const FILLER = mon('Blissey', ['splash']);

interface Way {
  id: string;
  body: string[];
  bodyExtra?: { item?: string; ability?: string };
  disabler: string[];
  turns: { body: string; foe: string }[];
  firstPp?: number;
}

const WAYS: Way[] = [
  { id: 'imprison', body: ['splash'], disabler: ['imprison', 'splash'], turns: [{ body: 'splash', foe: 'imprison' }] },
  { id: 'disable', body: ['splash'], disabler: ['disable', 'splash'], turns: [{ body: 'splash', foe: 'splash' }, { body: 'splash', foe: 'disable' }] },
  { id: 'taunt', body: ['splash'], disabler: ['taunt', 'splash'], turns: [{ body: 'splash', foe: 'taunt' }] },
  { id: 'torment', body: ['splash'], disabler: ['torment', 'splash'], turns: [{ body: 'splash', foe: 'torment' }] },
  { id: 'healblock', body: ['recover'], disabler: ['healblock', 'splash'], turns: [{ body: 'recover', foe: 'healblock' }] },
  { id: 'throatchop', body: ['hypervoice'], disabler: ['throatchop', 'splash'], turns: [{ body: 'hypervoice', foe: 'throatchop' }] },
  { id: 'gravity', body: ['bounce'], disabler: ['gravity', 'splash'], turns: [{ body: 'splash', foe: 'gravity' }] },
  { id: 'belch', body: ['belch'], disabler: ['splash'], turns: [] },
  { id: 'stuffcheeks', body: ['stuffcheeks'], disabler: ['splash'], turns: [] },
  { id: 'assaultvest', body: ['splash'], bodyExtra: { item: 'Assault Vest' }, disabler: ['splash'], turns: [] },
  { id: 'encore 0 pp', body: ['splash', 'recover'], disabler: ['encore', 'splash'], turns: [{ body: 'splash', foe: 'encore' }], firstPp: 1 },
  { id: 'choice lock 0 pp', body: ['tackle', 'splash'], bodyExtra: { item: 'Choice Band' }, disabler: ['splash'], turns: [{ body: 'tackle', foe: 'splash' }], firstPp: 1 },
  { id: 'gorilla tactics 0 pp', body: ['tackle', 'splash'], bodyExtra: { ability: 'Gorilla Tactics' }, disabler: ['splash'], turns: [{ body: 'tackle', foe: 'splash' }], firstPp: 1 },
  { id: 'imprison and heal block', body: ['splash', 'recover'], disabler: ['imprison', 'healblock', 'splash'], turns: [{ body: 'splash', foe: 'healblock' }, { body: 'splash', foe: 'imprison' }] },
  { id: 'fake out after the first turn', body: ['fakeout'], disabler: ['splash'], turns: [{ body: 'fakeout', foe: 'splash' }] },
  { id: 'last resort alone', body: ['lastresort'], disabler: ['splash'], turns: [] },
  { id: 'no pp', body: ['splash'], disabler: ['splash'], turns: [{ body: 'splash', foe: 'splash' }], firstPp: 1 },
];

// Every Dex entry with a disable handler maps to the way that plays it or to the reason it leaves a move.
const HANDLERS: Record<string, string> = {
  'Moves:imprison': 'imprison', 'Moves:disable': 'disable', 'Moves:taunt': 'taunt', 'Moves:torment': 'torment',
  'Moves:encore': 'encore 0 pp', 'Moves:healblock': 'healblock', 'Moves:throatchop': 'throatchop', 'Moves:gravity': 'gravity',
  'Moves:belch': 'belch', 'Moves:stuffcheeks': 'stuffcheeks', 'Items:assaultvest': 'assaultvest',
  'Abilities:gorillatactics': 'gorilla tactics 0 pp', 'Conditions:choicelock': 'choice lock 0 pp',
  'Moves:fakeout': 'fake out after the first turn', 'Moves:firstimpression': 'fake out after the first turn',
  'Moves:lastresort': 'last resort alone',
  'Moves:bide': 'none: a locked entry', 'Conditions:slp': 'none: Gen 1 Fight button', 'Conditions:frz': 'none: Gen 1 Fight button',
  'Conditions:partiallytrapped': 'none: Gen 1 Fight button', 'Conditions:fakepartiallytrapped': 'none: Gen 1 Fight button',
  'Conditions:partialtrappinglock': 'none: a locked entry',
};

const REQUIRED = ['imprison', 'imprison and heal block', 'disable', 'taunt', 'torment', 'assaultvest', 'no pp'];

const TARGETS = (slot: number): string[] => [` ${slot + 1}`, '', ' 1', ' 2', ' -1', ' -2'];

function choose(battle: Battle, side: 'p1' | 'p2', parts: { move: string; slot: number }[], doubles: boolean): boolean {
  if (!doubles) return battle.choose(side, `move ${parts[0].move}`);
  const [a, b] = parts;
  for (const ta of TARGETS(a.slot)) {
    for (const tb of TARGETS(b.slot)) {
      const text = `move ${a.move}${ta}, move ${b.move}${tb}`;
      if (battle.choose(side, text)) return true;
      battle.sides[side === 'p1' ? 0 : 1].clearChoice();
    }
  }
  return false;
}

function existsIn(view: SimView, way: Way): boolean {
  const { item, ability } = way.bodyExtra ?? {};
  return view.dex.moves.get(way.body[0]).exists && way.disabler.every(id => view.dex.moves.get(id).exists) &&
    (!item || view.dex.items.get(item).exists) && (!ability || view.dex.abilities.get(ability).exists);
}

function teams(view: SimView, way: Way, bodySlot: number): { p1: PokemonSet[]; p2: PokemonSet[] } {
  const bodySet = mon('Snorlax', way.body, { item: way.bodyExtra?.item ?? '', ability: way.bodyExtra?.ability ?? 'No Ability' });
  const foe = mon('Snorlax', way.disabler, { evs: { hp: 252, atk: 0, def: 0, spa: 0, spd: 4, spe: 0 } });
  if (!view.doubles) return { p1: [bodySet, FILLER], p2: [foe, FILLER] };
  return { p1: bodySlot === 0 ? [bodySet, FILLER, FILLER, FILLER] : [FILLER, bodySet, FILLER, FILLER], p2: [foe, FILLER, FILLER, FILLER] };
}

function playTurn(view: SimView, battle: Battle, turn: { body: string; foe: string }, bodySlot: number): boolean {
  const idle = { move: 'splash', slot: 0 };
  const mine = view.doubles
    ? (bodySlot === 0 ? [{ move: turn.body, slot: 0 }, { ...idle, slot: 1 }] : [idle, { move: turn.body, slot: 1 }])
    : [{ move: turn.body, slot: 0 }];
  const theirs = view.doubles ? [{ move: turn.foe, slot: bodySlot }, idle] : [{ move: turn.foe, slot: 0 }];
  return choose(battle, 'p1', mine, view.doubles) && choose(battle, 'p2', theirs, view.doubles);
}

function reach(view: SimView, way: Way, bodySlot: number): Battle | null {
  if (!existsIn(view, way)) return null;
  const { p1, p2 } = teams(view, way, bodySlot);
  const battle = battleIn(view, p1, p2);
  const body = battle.sides[0].active[bodySlot]!;
  if (way.firstPp !== undefined) body.moveSlots[0].pp = way.firstPp;
  if (!way.turns.every(turn => playTurn(view, battle, turn, bodySlot))) return null;
  return body.hp > 0 && battle.sides[0].requestState === 'move' ? battle : null;
}

function simStruggles(battle: Battle, bodySlot: number): boolean {
  const body = battle.sides[0].active[bodySlot] as Pokemon;
  return !body.getLockedMove() && !body.getSemiLockedMove() && body.getMoves().length === 0;
}

interface Verdict { struggles: boolean; offered: string[]; rejected: string[]; playedStruggle: string[]; playedOther: string[] }

function verdict(battle: Battle, bodySlot: number): Verdict {
  const position = createRootPosition(serializeBattleStable(battle));
  const { options, slots } = choiceList(position, 'p1');
  const part = slots.indexOf(bodySlot);
  const result: Verdict = { struggles: simStruggles(battle, bodySlot), offered: options.map(option => option.choice), rejected: [], playedStruggle: [], playedOther: [] };
  for (const choice of result.offered) {
    const fork = forkBattle(position, SEED);
    try {
      applyChoice(fork, 'p1', choice);
    } catch (error) {
      result.rejected.push(`${choice}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    const body = fork.sides[0].active[bodySlot];
    const action = fork.sides[0].choice.actions.find(entry => entry.pokemon === body);
    if (!action || action.choice !== 'move') continue;
    (action.moveid === 'struggle' ? result.playedStruggle : result.playedOther).push(part >= 0 ? choice.split(',')[part].trim() : choice);
  }
  return result;
}

describe.each(ALL_VIEWS)('$name: a body with no usable move gets the Struggle the simulator plays', view => {
  const slots = view.doubles ? [0, 1] : [0];
  const reached: { way: string; slot: number; battle: Battle; struggles: boolean }[] = [];
  for (const way of WAYS) {
    for (const slot of slots) {
      const battle = reach(view, way, slot);
      if (battle) reached.push({ way: way.id, slot, battle, struggles: simStruggles(battle, slot) });
    }
  }

  test('the ways that leave a body without a move are reached', () => {
    const struggling = new Set(reached.filter(entry => entry.struggles).map(entry => entry.way));
    expect(REQUIRED.filter(way => !struggling.has(way))).toEqual([]);
  });

  test('every offered choice is accepted, a struggling body offers Struggle and no other move, a body with a move never Struggles', () => {
    const wrong: string[] = [];
    for (const { way, slot, battle, struggles } of reached) {
      const seen = verdict(battle, slot);
      const label = `${way} slot ${slot + 1}`;
      if (seen.rejected.length) wrong.push(`${label}: rejected ${JSON.stringify(seen.rejected)}`);
      if (struggles && seen.playedStruggle.length === 0) wrong.push(`${label}: no Struggle offered (${JSON.stringify(seen.offered)})`);
      if (struggles && seen.playedOther.length > 0) wrong.push(`${label}: a move offered that the simulator turns into Struggle`);
      if (!struggles && seen.playedStruggle.length > 0) wrong.push(`${label}: Struggle offered to a body with a move`);
    }
    expect(wrong).toEqual([]);
  });
});

test('every Dex entry with a disable handler is a way of this sweep or leaves a locked request', () => {
  const found = new Set<string>();
  for (const view of ALL_VIEWS) {
    const data = view.dex.data as unknown as Record<string, Record<string, { condition?: Record<string, unknown> } & Record<string, unknown>>>;
    for (const kind of ['Conditions', 'Items', 'Abilities', 'Moves']) {
      for (const [id, entry] of Object.entries(data[kind])) {
        const holder = (value: Record<string, unknown> | undefined): boolean => !!value && (!!value.onDisableMove || !!value.onFoeDisableMove);
        if (holder(entry) || holder(entry.condition)) found.add(`${kind}:${id}`);
      }
    }
  }
  expect([...found].filter(key => !(key in HANDLERS))).toEqual([]);
  const unknown = Object.values(HANDLERS).filter(way => !way.startsWith('none: ') && !WAYS.some(entry => entry.id === way));
  expect(unknown).toEqual([]);
});
