import { describe, expect, test } from 'vitest';
import { rollsStall } from '../src/dex-facts/protect';
import { loadSimMods } from '../src/forward/sim-mods';
import type { Battle } from '@pkmn/sim';
import { mon, playClicks, sampleCases, seedOf, sweepSelection, type Mode, type Rules } from './dice-fixtures';
import { endgameChildren } from '../src/endgame/children';
import { delayFacts, heldStall } from '../src/endgame/delay-facts';
import { readDelay } from '../src/endgame/delay-rule';
import { PROVER_BUDGET } from '../src/endgame/prover';
import { positionBattle } from '../src/forward-model';
import { dexOfRules, inGame, SWEEP_CASES, sweepMoves } from './dice-sweep-support';
import { battleOf } from './power-oracle';
import { chancesOf, delayBoard, foeClick, missingOneInTen, missOf, ownClick, PP_LISTS, proofOf, stalledCell, strikeOf, WELL_UNDER_100 } from './forced-win-delay-support';

await loadSimMods('gen9championsou');

const WITH_STALL = sampleCases(SWEEP_CASES.filter(({ rules }) => rules.generation >= 2));
const SEEDS = 300;
const TURNS = 12;

const has = (rules: Rules, ids: string[]): boolean => {
  const dex = dexOfRules(rules);
  return ids.every(id => inGame(dex, dex.moves.get(id)) || inGame(dex, dex.items.get(id)));
};

function winRate(build: (seed: string) => Battle, own: string, foe: 1 | 2): number {
  let wins = 0;
  for (let index = 0; index < SEEDS; index++) {
    const battle = build(seedOf(index));
    for (let turn = 0; turn < TURNS && !battle.ended; turn++) {
      try {
        const spent = battle.sides[1].active[0]!.moveSlots[foe - 1].pp === 0;
        playClicks(battle, { p1: own, p2: foeClick(spent ? 3 - foe : foe) });
      } catch {
        break;
      }
    }
    if (battle.ended && battle.winner === battle.sides[0].name) wins++;
  }
  return wins / SEEDS;
}

interface Kind {
  name: string;
  needs: string[];
  stall: string;
  attack: string;
  delay?: string;
  build(rules: Rules, mode: Mode, seed: string): Battle;
}

const KINDS: Kind[] = [
  { name: 'a heal at the end of the turn (Leftovers)', needs: ['protect', 'tackle', 'leftovers'], stall: 'protect', attack: 'tackle', build: (rules, mode, seed) => delayBoard(rules, mode, 'tackle', { stall: 'protect', foeItem: 'leftovers' }, seed) },
  {
    name: 'a poisoned attacker', needs: ['protect', 'tackle'], stall: 'protect', attack: 'tackle',
    build: (rules, mode, seed) => {
      const battle = delayBoard(rules, mode, 'tackle', { stall: 'protect' }, seed);
      battle.sides[0].active[0]!.setStatus('psn');
      return battle;
    },
  },
  {
    name: 'a weather that ticks', needs: ['protect', 'tackle', 'raindance'], stall: 'protect', attack: 'tackle', delay: 'protect',
    build: (rules, mode, seed) => {
      const battle = delayBoard(rules, mode, 'tackle', { stall: 'protect' }, seed);
      battle.field.setWeather('raindance', battle.sides[1].active[0]!);
      return battle;
    },
  },
  { name: 'a contact shield that hurts the attacker', needs: ['spikyshield', 'tackle'], stall: 'spikyshield', attack: 'tackle', build: (rules, mode, seed) => delayBoard(rules, mode, 'tackle', { stall: 'spikyshield' }, seed) },
  {
    name: 'an Endure that holds a body up from full HP', needs: ['endure', 'tackle'], stall: 'endure', attack: 'tackle',
    build: (rules, mode, seed) => {
      const battle = delayBoard(rules, mode, 'tackle', { stall: 'endure' }, seed);
      battle.sides[1].active[0]!.hp = battle.sides[1].active[0]!.maxhp;
      return battle;
    },
  },
];

describe.each(WITH_STALL)('the sweep plays only what the game has, $name', ({ rules }) => {
  test('Spiky Shield, a Gen 6 move, is in the game from Gen 6 on', () => {
    expect(has(rules, ['spikyshield'])).toBe(rules.generation >= 6);
  });
});

describe.each(WITH_STALL)('a repeated stall is a delay, $name', ({ rules, mode }) => {
  const dex = dexOfRules(rules);
  const { moves } = sweepMoves(rules, move => rollsStall(dex, move), false);
  const strike = strikeOf(rules, mode);

  test('the rule set has a move that cannot miss and knocks a 1 HP body out, and a stalling move that rolls', () => {
    expect(strike, 'a move that cannot miss').not.toBeNull();
    expect(moves.length).toBeGreaterThan(0);
  });

  test.each(moves.map(move => move.id))('%s: a foe at 1 HP that stalls is knocked out with mass 1 in 2 turns, and the proof names the stall', stall => {
    const proof = proofOf(delayBoard(rules, mode, strike!.id, { stall }), rules);
    expect(proof.mass).toBeCloseTo(1, 9);
    expect(proof.delay).toBe(stall);
    expect(proof.turns).toBe(2);
  });

  test.each(moves.map(move => move.id))('%s: the proof names the stall as the Dex does', stall => {
    const proof = proofOf(delayBoard(rules, mode, strike!.id, { stall }), rules);
    expect(proof.delayName).toBe(dex.moves.get(stall).name);
  });

  describe.each(KINDS.filter(kind => has(rules, kind.needs)))('the stall that matters: $name', kind => {
    test(`${kind.delay ? 'a Protect delay once the weather ends' : 'no delay'}, and no mass above what the simulator plays out`, () => {
      const proof = proofOf(kind.build(rules, mode, '1,2,3,4'), rules);
      expect(proof.delay, kind.delay ? 'the weather ends, the held turns repeat' : 'the held turn changes the board').toBe(kind.delay);
      if (proof.mass === 0) return;
      const own = ownClick(mode, true, 1);
      const rates = ([1, 2] as const).map(slot => winRate(seed => kind.build(rules, mode, seed), own, slot));
      expect(proof.mass, `the rollouts win ${rates.join(' and ')}`).toBeLessThanOrEqual(Math.min(...rates) + 0.1);
    });
  });
});

describe.each(WITH_STALL.filter(({ rules }) => has(rules, ['protect'])))('a repeated Protect against a move that can miss, $name', ({ rules, mode }) => {
  const miss = missOf(rules, mode, WELL_UNDER_100);

  test('the rule set has a move under 100 % that knocks a 1 HP body out', () => {
    expect(miss, 'a move that can miss').not.toBeNull();
  });

  test('the second Protect: every cell whose draws disagree is priced through its dice, and a hit is the failure times the recorded chance', () => {
    for (const pp of sweepSelection(PP_LISTS, 'pool')) {
      const cell = stalledCell(rules, mode, miss!, 'protect', pp);
      const children = endgameChildren(cell.root, cell.own, cell.foe, undefined, { tree: false });
      if (!children.unpriced) continue;
      const read = children.delaySplit?.();
      expect(read, `own PP ${pp.own}, foe PP ${pp.foe}: the recorded dice explain every draw`).toBeTruthy();
      const { hold, hit } = chancesOf(cell);
      expect(read!.reduce((total, child) => total + child.share, 0)).toBeLessThanOrEqual(1 + 1e-12);
      expect(read!.filter(child => child.ended).reduce((total, child) => total + child.share, 0), `own PP ${pp.own}, foe PP ${pp.foe}`).toBeCloseTo((1 - hold) * hit, 12);
    }
  });

  test('a miss after a failed hold is a new position, not a delay: the foe\'s stall counter is back at its start', () => {
    const cell = stalledCell(rules, mode, miss!, 'protect', { own: 12, foe: 4 });
    const root = positionBattle(cell.root);
    const children = endgameChildren(cell.root, cell.own, cell.foe);
    const failedHold = children.children.findIndex(child => !child.ended && !heldStall(root, positionBattle(child.position), 'p2') && delayFacts(positionBattle(child.position), 'p2') === delayFacts(root, 'p2'));
    expect(failedHold, 'a child where the Protect failed and the move missed').toBeGreaterThanOrEqual(0);
    const read = readDelay(root, 'p1', { ...children, p1Choice: cell.own, p2Choice: cell.foe });
    expect(read, 'the held Protect is still a delay').not.toBeNull();
    expect(read!.delays[failedHold]).toBe(false);
  });

  test('a foe at 1 HP whose Protect PP the attacker\'s PP passes: the proof claims no more than the rollouts win', () => {
    const build = (seed: string): Battle => {
      const battle = delayBoard(rules, mode, miss!.id, { stall: 'protect' }, seed);
      battle.sides[1].active[0]!.moveSlots[0].pp = 4;
      return battle;
    };
    const proof = proofOf(build('1,2,3,4'), rules);
    const rates = ([1, 2] as const).map(slot => winRate(build, miss!.click, slot));
    expect(proof.mass, `the rollouts win ${rates.join(' and ')}`).toBeLessThanOrEqual(Math.min(...rates) + 0.1);
  });

  const nearlySure = missingOneInTen(rules, mode);
  test.skipIf(!nearlySure || rules.generation < 6)('a 90 % move with as many PP as the foe\'s Protect (a repeat holds one time in three): the proof reads the later tries too', () => {
    const board = delayBoard(rules, mode, nearlySure!.id, { stall: 'protect' });
    const [own, foe] = board.sides.map(side => side.active[0]!.moveSlots[0]);
    own.pp = foe.pp;
    const proof = proofOf(board, rules);
    expect(proof.mass).toBeGreaterThan(0.98);
    expect(proof.cells).toBeLessThanOrEqual(PROVER_BUDGET.cells);
  });
});

describe('the foe\'s partner attacks while the repeat holds (doubles)', () => {
  test.each(WITH_STALL.filter(({ mode, rules }) => mode === 'doubles' && has(rules, ['protect', 'tackle'])))('$name: the held Protect lets the partner hit, so no delay', ({ rules }) => {
    const partner = battleOf(rules.doubles!, [mon(rules, { species: 'Snorlax', moves: ['tackle', 'splash'], gender: 'M' }), mon(rules, { species: 'Blissey', moves: ['splash'] })], [mon(rules, { species: 'Vaporeon', moves: ['protect', 'splash'] }), mon(rules, { species: 'Machamp', moves: ['tackle'] })]);
    partner.sides[1].active[0]!.hp = 1;
    expect(proofOf(partner, rules).delay).toBeUndefined();
  });
});
