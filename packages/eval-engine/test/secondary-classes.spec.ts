import type { Battle } from '@pkmn/sim';
import { planCellEvents } from '../src/cell-blend';
import { classChildren } from '../src/search/outcome-children';
import { describe, expect, test } from 'vitest';
import { createMatchupCache } from '../src/eval-function';
import { advancePositionWithLog, positionBattle } from '../src/forward-model';
import { loadSimMods } from '../src/forward/sim-mods';
import { secondaryEffectId } from '../src/dice/recognize';
import { drawPair } from '../src/pair/draw';
import { mon, SWEEPS_FULL, type Mode, type Rules } from './dice-fixtures';
import { battleOf } from './power-oracle';
import { SEARCH_SEEDS } from './seed-streams';
import {
  clicksAccepted, dexOfRules, effectShown, isCharge, isDelayed, outfitBoard, SWEEP_CASES, sweepBoard, sweepClicks, sweepMoves, sweepTargets,
  type DexMove, type SecondaryEntry,
} from './dice-sweep-support';
import {
  entriesOf, FAST, handlerHolders, hasChanceEntry, liveOf, playedChances, readOn, rootOf, row, sameChances, toleranceOf,
} from './secondary-classes-support';

// A plain run plays the sample of `sweepSelection`; `DICE_SWEEPS=full` plays every Dex move.
await loadSimMods('gen9championsou');

const aimed = (mode: Mode, move: DexMove): string => (mode === 'singles' ? '' : (['normal', 'any', 'adjacentFoe'].includes(move.target) ? ' 1' : ''));
const choicesOf = (mode: Mode, move: DexMove): { p1: string; p2: string } => (mode === 'singles'
  ? { p1: `move ${move.id}`, p2: 'move splash' }
  : { p1: `move ${move.id}${aimed(mode, move)}, move splash`, p2: 'move splash, move splash' });

const playable = (move: DexMove): boolean => !isDelayed(move) && !isCharge(move);

describe.each(SWEEP_CASES)('the oracle sees the entries of a played move: $name', ({ rules, mode }) => {
  const board = (ability?: string): Battle => outfitBoard(rules, mode, { species: FAST, moves: ['flamethrower'] }, { species: 'Vaporeon', ...(ability ? { ability } : {}) });

  test('Flamethrower draws one burn die of 10 percent for the foe it hits', () => {
    const seen = playedChances(board(), sweepClicks(mode, 'normal'), ['p2a']).get('p2a');
    expect(seen, `${rules.name} ${mode}`).toBeDefined();
    expect(sameChances(seen!, [{ effectId: 'brn', chance: 0.1 }], toleranceOf(rules))).toBeNull();
  });

  test('a target with Shield Dust draws no die (Gens 3 and up)', () => {
    if (rules.generation < 3 || !dexOfRules(rules).abilities.get('shielddust').exists) return;
    const seen = playedChances(board('Shield Dust'), sweepClicks(mode, 'normal'), ['p2a']).get('p2a');
    expect(seen).toEqual([]);
  });
});

describe.each(SWEEP_CASES)('the reader against the simulator: $name', ({ rules, mode, name }) => {
  const { moves } = sweepMoves(rules, move => hasChanceEntry(move) && !isDelayed(move));
  let exercised = 0;

  function problem(first: Battle, move: DexMove, label: string): string | null {
    const slots = sweepTargets(mode, move.target);
    const { live: board, clicks } = liveOf(first, move, sweepClicks(mode, move.target), sweepClicks(mode, move.target, true));
    if (!clicksAccepted(board, clicks)) return null;
    const played = playedChances(board, clicks, slots, !!move.multihit);
    if (played.size === 0) return null;
    exercised++;
    for (const [slot, want] of played) {
      const { chances, unchanged } = readOn(board, move.id, slot);
      if (!unchanged) return `${label} ${slot}: the reader changed the live battle`;
      const differs = sameChances(chances, want, toleranceOf(rules));
      if (differs) return `${label} ${slot}: ${differs}`;
    }
    return null;
  }

  row('reader')(`${name}: every move with a chance entry, no outfit`, () => {
    const before = exercised;
    const problems = moves.map(move => problem(sweepBoard(rules, move.id, mode, '1,2,3,4', false, FAST), move, move.id)).filter(Boolean);
    expect(problems.join(' | ')).toBe('');
    expect(exercised).toBeGreaterThan(before);
  });

  const outfitted = SWEEPS_FULL ? moves : moves.slice(0, 6);
  const kinds = [['abilities', rules.generation >= 3], ['items', rules.generation >= 2]] as const;
  for (const [kind, present] of kinds) {
    if (!present) continue;
    for (const side of ['user', 'target'] as const) {
      row('reader-outfit')(`${name}: ${side} ${kind} with a handler that can touch a secondary`, () => {
        const before = exercised;
        const problems: (string | null)[] = [];
        for (const holder of handlerHolders(rules, kind)) {
          const own = kind === 'abilities' ? { ability: holder } : { item: holder };
          for (const move of outfitted) {
            const board = outfitBoard(
              rules, mode,
              { species: FAST, moves: [move.id], ...(side === 'user' ? own : {}) },
              { species: 'Vaporeon', ...(side === 'target' ? own : {}) },
            );
            problems.push(problem(board, move, `${side} ${holder} ${move.id}`));
          }
        }
        expect(problems.filter(Boolean).join(' | ')).toBe('');
        expect(exercised).toBeGreaterThan(before);
      });
    }
  }
});

function scriptedLog(mode: Mode, move: DexMove, board: Battle, secondary: Record<string, boolean>): string[] {
  const script = { hit: true, crit: false, roll: 7, secondary };
  const choices = choicesOf(mode, move);
  if (mode === 'singles') {
    return advancePositionWithLog(rootOf(board), choices.p1, choices.p2, '1,2,3,4', { scripts: new Map([[`p1:${move.id}`, script]]) as never }).log;
  }
  return drawPair(rootOf(board), choices.p1, choices.p2, '1,2,3,4', new Map([[`p1a:${move.id}>p2a`, script]]) as never, createMatchupCache()).log;
}

const witnessed = (entry: SecondaryEntry): boolean =>
  entry.chance !== undefined && entry.chance < 100 && !entry.self && !!(entry.status || entry.volatileStatus === 'flinch' || entry.boosts);

describe.each(SWEEP_CASES)('a script answers the secondary die: $name', ({ rules, mode, name }) => {
  // multi-hit moves draw the entry at every hit (Twineedle, Double Iron Bash): a script answers it once per effect
  const { moves } = sweepMoves(rules, move => entriesOf(move).some(witnessed) && playable(move) && move.priority >= 0 && !move.multihit);
  const target = (['normal', 'any', 'adjacentFoe', 'allAdjacentFoes', 'allAdjacent'] as const);

  row(mode === 'singles' ? 'script-singles' : 'script-doubles')(`${name}: yes shows the effect, no does not, the others of the move stay off`, () => {
    const problems: string[] = [];
    let scripted = 0;
    for (const move of moves.filter(candidate => (target as readonly string[]).includes(candidate.target))) {
      const board = sweepBoard(rules, move.id, mode, '1,2,3,4', false, FAST);
      if (!clicksAccepted(board, sweepClicks(mode, move.target))) continue;
      const entries = entriesOf(move).filter(witnessed);
      for (const entry of entries) {
        const id = secondaryEffectId(entry);
        for (const happens of [true, false]) {
          const secondary = Object.fromEntries(entriesOf(move).filter(other => other.chance !== undefined && other.chance < 100).map(other => [secondaryEffectId(other), false]));
          secondary[id] = happens;
          const log = scriptedLog(mode, move, board, secondary);
          if (!log.some(line => line.startsWith('|-damage|p2a:'))) continue;
          scripted++;
          const shown = effectShown({ log } as unknown as Battle, 0, entry, 'p2a', 'p1a') && !log.some(line => line.startsWith('|-miss|') && (line.split('|')[3] === undefined || line.split('|')[3].startsWith('p2a:')));
          if (shown !== happens) problems.push(`${move.id} ${id} ${happens ? 'yes' : 'no'}: the protocol shows ${shown ? 'the effect' : 'no effect'}`);
        }
      }
    }
    expect(problems.join(' | ')).toBe('');
    expect(scripted).toBeGreaterThan(0);
  });
});

function lastPairBoard(rules: Rules, moveId: string, own: 0 | 1, foe: 0 | 1): Battle {
  const placed = (survivor: ReturnType<typeof mon>, slot: 0 | 1) => {
    const partner = mon(rules, { species: 'Blissey', moves: ['splash'] });
    return slot === 0 ? [survivor, partner] : [partner, survivor];
  };
  const battle = battleOf(rules.doubles!, placed(mon(rules, { species: FAST, moves: [moveId] }), own), placed(mon(rules, { species: 'Vaporeon', moves: ['thunder'] }), foe));
  for (const [side, slot] of [[0, own], [1, foe]] as const) {
    battle.sides[side].active[1 - slot].faint();
    battle.sides[side].active[slot].sethp(60);
  }
  battle.resolveFaints();
  battle.makeRequest('move');
  return battle;
}

interface PairReading { plan: string; classes: string }

function lastPairReading(rules: Rules, move: DexMove, own: 0 | 1, foe: 0 | 1, played: boolean): PairReading | null {
  const root = rootOf(lastPairBoard(rules, move.id, own, foe));
  const battle = positionBattle(root);
  const aim = ['normal', 'any', 'adjacentFoe'].includes(move.target) ? ` ${foe + 1}` : '';
  const [p1, p2] = [`move ${move.id}${aim}`, `move thunder ${own + 1}`];
  if (!clicksAccepted(battle, { p1, p2 })) return null;
  const plan = planCellEvents(battle, p1, p2);
  const letters = { p1: 'ab'[own], p2: 'ab'[foe] };
  const placeless = plan.kind !== 'events' ? plan.kind : JSON.stringify(plan.events, (_, value: unknown) =>
    (typeof value === 'string' ? value.replace(new RegExp(`^(p1${letters.p1}|p2${letters.p2})(?=:|$)`), slot => slot.slice(0, 2)) : value));
  const drawn = played && classChildren(root, p1, p2, { baseSeeds: SEARCH_SEEDS.slice(0, 2), forcedCap: 16 });
  const classes = drawn ? [...drawn.children, ...drawn.missing].map(entry => `${entry.key}=${entry.share.toFixed(6)}`).sort().join(' ') : 'none';
  return { plan: placeless, classes };
}

describe.each(SWEEP_CASES.filter(({ mode }) => mode === 'doubles'))('the class plan reads the last pair in every slot: $name', ({ rules, name }) => {
  const { moves } = sweepMoves(rules, playable);

  row('last-pair')(`${name}: slots a/b, b/a and b/b read the classes of a/a, and the simulator's turns land in them`, () => {
    const problems: string[] = [];
    let priced = 0;
    for (const [index, move] of moves.entries()) {
      const played = !SWEEPS_FULL || index % 8 === 0;
      const home = lastPairReading(rules, move, 0, 0, played);
      if (!home) continue;
      if (home.classes !== 'none') priced++;
      for (const [own, foe] of [[0, 1], [1, 0], [1, 1]] as const) {
        const got = lastPairReading(rules, move, own, foe, played);
        if (got?.plan !== home.plan) problems.push(`${move.id} ${own}${foe}: plan ${got?.plan}, in a/a ${home.plan}`);
        else if (got.classes !== home.classes) problems.push(`${move.id} ${own}${foe}: classes ${got.classes}, in a/a ${home.classes}`);
      }
    }
    expect(problems.join(' | ')).toBe('');
    expect(priced).toBeGreaterThan(0);
  });
});
