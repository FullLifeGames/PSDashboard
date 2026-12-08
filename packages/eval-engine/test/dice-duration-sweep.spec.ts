import { describe, expect, test } from 'vitest';
import { PRNG, type Battle } from '@pkmn/sim';
import { loadSimMods } from '../src/forward/sim-mods';
import { createRootPosition } from '../src/forward-model';
import { playLines } from '../src/search/lines';
import { searchOptions } from '../src/search/options';
import type { StaticRuleset } from '../src/eval-function';
import { durationWord, seedWords } from '../src/dice/duration';
import { otherResults, playTurnWith, type PinnedTurn } from '../src/dice/likeliest';
import { playForcedTurn } from '../src/dice/play';
import { dieKey } from '../src/dice/types';
import { copyOf } from '../src/sim-ask/copy';
import { EFFECT_SPORE, present, procBoard } from './dice-ability-support';
import { playClicks, RULES, seedOf, type Mode, type Rules } from './dice-fixtures';
import { mon, serializedBoard, type Board } from './win-paths-support';
import { clicksAccepted, dexOfRules, isCharge, SWEEP_CASES, sweepBoard, sweepClicks, sweepMoves, type DexMove } from './dice-sweep-support';

await loadSimMods('gen9championsou');

const quickClawRollAtEndOfTurn = (rules: Rules): number => (rules.generation === 2 || rules.generation === 3 ? 1 : 0);

const RESIDUAL: Record<string, string[]> = {
  'Gen 1 singles': ['metronome', 'mimic', 'psywave'],
  'Gen 2 singles': ['conversion', 'magnitude', 'metronome', 'present', 'psywave', 'spite', 'triattack'],
  'Gen 3 singles': ['conversion', 'magnitude', 'metronome', 'present', 'psywave', 'spite', 'triattack'],
  'Gen 3 doubles': ['assist', 'conversion', 'magnitude', 'metronome', 'present', 'psywave', 'spite', 'triattack'],
  'Gen 4 singles': ['acupressure', 'magnitude', 'metronome', 'naturepower', 'present', 'psywave', 'triattack'],
  'Gen 4 doubles': ['assist', 'magnitude', 'metronome', 'naturepower', 'present', 'psywave', 'triattack'],
  'Gen 5 singles': ['acupressure', 'magnitude', 'metronome', 'present', 'psywave', 'triattack'],
  'Gen 5 doubles': ['assist', 'magnitude', 'metronome', 'present', 'psywave', 'triattack'],
  'Gen 6 singles': ['acupressure', 'magnitude', 'metronome', 'naturepower', 'present', 'psywave', 'triattack'],
  'Gen 6 doubles': ['assist', 'magnitude', 'metronome', 'naturepower', 'present', 'psywave', 'triattack'],
  'Gen 7 singles': ['acupressure', 'magnitude', 'metronome', 'naturepower', 'present', 'psywave', 'triattack'],
  'Gen 7 doubles': ['assist', 'magnitude', 'metronome', 'naturepower', 'present', 'psywave', 'triattack'],
  'Gen 8 singles': ['acupressure', 'magnitude', 'metronome', 'naturepower', 'present', 'psywave', 'triattack'],
  'Gen 8 doubles': ['assist', 'magnitude', 'metronome', 'naturepower', 'present', 'psywave', 'triattack'],
  'Gen 9 singles': ['acupressure', 'direclaw', 'magnitude', 'metronome', 'naturepower', 'present', 'psywave', 'triattack'],
  'Gen 9 doubles': ['assist', 'direclaw', 'magnitude', 'metronome', 'naturepower', 'present', 'psywave', 'triattack'],
  'Champions singles': ['acupressure', 'direclaw', 'magnitude', 'metronome', 'naturepower', 'present', 'psywave', 'triattack'],
  'Champions doubles': ['assist', 'direclaw', 'magnitude', 'metronome', 'naturepower', 'present', 'psywave', 'triattack'],
};

const SEEDS = Array.from({ length: 14 }, (_, index) => seedOf(index + 1));
const PINS_PER_ROW = 2;

const timers = (battle: Battle): string => JSON.stringify(battle.sides.slice(0, 2).flatMap(side => side.pokemon.map(body => {
  const numbers = (state: object | undefined) => Object.entries(state ?? {}).filter(([, value]) => typeof value === 'number');
  return [body.status, numbers(body.statusState), Object.entries(body.volatiles).map(([id, state]) => [id, numbers(state)])];
})));

interface Seen { unnamed: number; durations: string[]; rest: number }

const seenOf = (turn: Pick<PinnedTurn, 'unnamed' | 'durations'>, rules: Rules): Seen => ({
  unnamed: turn.unnamed, durations: turn.durations, rest: turn.unnamed - turn.durations.length - quickClawRollAtEndOfTurn(rules),
});

function turnsOf(board: Battle, clicks: { p1: string; p2: string }, rules: Rules): { base: PinnedTurn; seen: Seen[] } {
  const play = (battle: Battle): void => playClicks(battle, clicks);
  const base = playTurnWith(board, play, []);
  const seen = [seenOf(base, rules)];
  for (const entry of base.dice.filter(item => item.die.name.kind === 'secondary' || item.die.name.kind === 'self-effect')) {
    for (const other of otherResults(entry, base.draws.get(dieKey(entry.die.name))).slice(0, PINS_PER_ROW)) seen.push(seenOf(playTurnWith(board, play, [other]), rules));
  }
  return { base, seen };
}

function seedsMoveTimers(board: Battle, base: PinnedTurn, clicks: { p1: string; p2: string }): number {
  const forced = base.dice.map(entry => entry.die);
  const baseline = timers(base.battle);
  return SEEDS.filter(seed => {
    const copy = copyOf(board);
    copy.prng = new PRNG(seed as ConstructorParameters<typeof PRNG>[0]);
    playForcedTurn({ live: copy, forced, play: battle => playClicks(battle, clicks) });
    return timers(copy) !== baseline;
  }).length;
}

function exercise(rules: Rules, mode: Mode, move: DexMove, name: string): void {
  const board = sweepBoard(rules, move.id, mode, '1,2,3,4', false, 'Pikachu');
  let clicks = sweepClicks(mode, move.target);
  if (isCharge(move)) {
    playClicks(board, clicks);
    clicks = sweepClicks(mode, move.target, true);
  }
  if (!clicksAccepted(board, clicks)) return;
  const { seen } = turnsOf(board, clicks, rules);
  const left = seen.map(one => one.rest);
  expect(left.some(rest => rest > 0), `${name} ${move.id}: unnamed draws beyond the end of the turn per turn played: ${left.join(' ')}`).toBe(RESIDUAL[name]?.includes(move.id) ?? false);
  for (const id of seen.flatMap(one => one.durations)) expect(dexOfRules(rules).conditions.get(id).exists, `${move.id}: ${id} is a Dex condition`).toBe(true);
}

describe.each(SWEEP_CASES)('the draws no die names, every move: $name', ({ rules, mode, name }) => {
  const { moves } = sweepMoves(rules, () => true, false);
  test.each(moves.map(move => [move.id, move] as const))('%s', (_id, move) => {
    exercise(rules, mode, move, name);
  });
});

const CONDITION_MOVES = [
  { id: 'sleep', move: 'spore', condition: 'slp' },
  { id: 'confusion', move: 'confuseray', condition: 'confusion' },
  { id: 'a partial trap', move: 'magmastorm', condition: 'partiallytrapped' },
  { id: 'a lock', move: 'outrage', condition: 'lockedmove' },
] as const;

describe.each(SWEEP_CASES)('the duration of a condition is named by the condition: $name', ({ rules, mode, name }) => {
  const dex = dexOfRules(rules);
  const rows = CONDITION_MOVES.filter(row => dex.moves.get(row.move).exists && dex.moves.get(row.move).gen <= dex.gen);
  test.each(rows.map(row => [row.id, row] as const))('%s', (_id, row) => {
    const move = dex.moves.get(row.move);
    const board = sweepBoard(rules, move.id, mode, '1,2,3,4', false, 'Pikachu');
    const clicks = sweepClicks(mode, move.target);
    const { base, seen } = turnsOf(board, clicks, rules);
    const drawn = seen.flatMap(one => one.durations);
    expect(drawn.length, `${name} ${move.id}: some turn draws the duration`).toBeGreaterThan(0);
    expect(new Set(drawn), `${name} ${move.id}: the draw names its condition`).toEqual(new Set([row.condition]));
    for (const one of seen) {
      expect(one.rest, `${name} ${move.id}: nothing else stays unnamed`).toBe(0);
      expect(seedWords(one)).toEqual([...new Set(one.durations)].map(durationWord).concat(quickClawRollAtEndOfTurn(rules) > 0 ? ['unnamed draw'] : []));
    }
    if (base.durations.length > 0) expect(seedsMoveTimers(board, base, clicks), `${name} ${move.id}: the seed moves the condition's numbers`).toBeGreaterThan(0);
  });

  test('a plain hit draws no duration and nothing beyond the end of the turn', () => {
    const board = sweepBoard(rules, 'tackle', mode, '1,2,3,4', false, 'Pikachu');
    const { base, seen } = turnsOf(board, sweepClicks(mode, 'normal'), rules);
    expect([base.durations, base.unnamed]).toEqual([[], quickClawRollAtEndOfTurn(rules)]);
    expect(seen.map(one => one.rest)).toEqual([0]);
  });
});

describe.each(RULES.filter(rules => present(rules, 'abilities', EFFECT_SPORE.id)).flatMap(rules => (rules.doubles ? ['singles', 'doubles'] as const : ['singles'] as const).map(mode => ({ rules, mode }))))('the sleep of Effect Spore is named: $rules.name $mode', ({ rules, mode }) => {
  test('the proc, pinned to happen, draws a sleep duration and leaves nothing unnamed', () => {
    const board = procBoard(rules, mode, EFFECT_SPORE);
    const clicks = sweepClicks(mode, 'normal');
    const play = (battle: Battle): void => playClicks(battle, clicks);
    const base = playTurnWith(board, play, []);
    const proc = base.dice.find(entry => entry.die.name.kind === 'ability-proc' && 'happens' in entry.die.result);
    expect(proc, 'the proc die').toBeDefined();
    const pinned = playTurnWith(board, play, [{ die: { name: proc!.die.name, result: { happens: true } }, chance: 0.3 }]);
    const sleeps = pinned.battle.log.some(line => /\|-status\|[^|]*\|slp\|/.test(line));
    expect(pinned.durations.includes('slp'), 'a sleep that the log shows has its duration named').toBe(sleeps);
    expect(seenOf(pinned, rules).rest).toBe(0);
  });
});

const HEATRAN = (moves: string[]) => mon('Heatran', moves);
const DRAGONITE = (moves: string[]) => mon('Dragonite', moves);

const BOARDS: { name: string; board: Board; ruleset: StaticRuleset }[] = [
  { name: 'singles, Gen 6', board: { format: 'gen6customgame', p1: [HEATRAN(['Magma Storm'])], p2: [DRAGONITE(['Dragon Claw'])] }, ruleset: 'standard' },
  {
    name: 'doubles, Gen 9',
    board: { format: 'gen9doublescustomgame', p1: [HEATRAN(['Magma Storm']), mon('Pikachu', ['Splash'])], p2: [DRAGONITE(['Dragon Claw']), mon('Pikachu', ['Splash'])] },
    ruleset: 'vgc',
  },
  { name: 'singles, Champions', board: { format: 'gen9championscustomgame', p1: [HEATRAN(['Magma Storm'])], p2: [DRAGONITE(['Dragon Claw'])] }, ruleset: 'champions' },
];

async function lineOf(board: Board, ruleset: StaticRuleset, move: string, reply: string) {
  const { serialized } = await serializedBoard(board);
  const root = createRootPosition(serialized, ruleset);
  const label = (side: 'p1' | 'p2', word: string): string => searchOptions(root, side, { tera: false, sleepClause: false }).find(option => option.label.includes(word))!.label;
  const [p1, p2] = [label('p1', move), label('p2', reply)];
  const [line] = playLines(serialized, ruleset, { tera: false, requests: [{ side: 'p1', label: p1, for: ['engine'], donors: [[{ p1, p2, visits: 1 }]], visits: 1 }] });
  return line;
}

describe('a line names the condition behind the draws it leaves to the seed', () => {
  test.each(BOARDS)('a partial trap that lands reads "partiallytrapped turns", not an unnamed draw: $name', async ({ board, ruleset }) => {
    const line = await lineOf(board, ruleset, 'Magma Storm', 'Dragon Claw');
    expect(line.steps).toHaveLength(1);
    expect(line.unforced).toEqual(['partiallytrapped turns']);
  }, 60_000);

  test.each(BOARDS)('a move with no duration draw leaves the line with no seed words: $name', async ({ board, ruleset }) => {
    const plain: Board = { ...board, p1: [mon('Heatran', ['Flash Cannon']), ...board.p1.slice(1)] };
    const line = await lineOf(plain, ruleset, 'Flash Cannon', 'Dragon Claw');
    expect(line.unforced).toBeUndefined();
  }, 60_000);
});
