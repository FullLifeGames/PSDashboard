import { describe, expect, test } from 'vitest';
import type { SideAnalysis, TurnAnalysis } from '../src/analysis';
import { summarizeTurn } from '../src/summary';
import type { RankedChoice } from '../src/types';

const choice = (id: string, label: string, ev: number): RankedChoice => ({ choice: id, label, ev, floor: ev } as RankedChoice);
const side = (fields: Partial<SideAnalysis> = {}): SideAnalysis =>
  ({ playedRaw: null, played: null, best: null, safe: null, regret: null, ...fields });
const NAMES: [string, string] = ['komeiji5', 'Beta'];

const turn = (p1: SideAnalysis, p2: SideAnalysis, attribution: TurnAnalysis['attribution'] = 'shift'): TurnAnalysis => ({
  turn: 7, scoreBefore: 0.1, scoreAfter: -0.2, swing: -0.3, playedOutcome: -0.2, decisionDelta: -0.3, chanceDelta: 0.16,
  attribution, p1, p2, playedTracking: true, rolledFor: { p1: false, p2: false },
} as TurnAnalysis);

const SPLIT = /the choices and the part no roll explains|% expected, /;

describe('a turn whose slot fell before it moved keeps its swing whole', () => {
  const doublesFallen = (mix: string, noSlot: number) => side({
    played: choice('move protect, move protect', 'Protect', -0.2), best: choice('x', 'x', -0.2), regret: 0,
    playedSlots: [null, { kind: 'move', name: 'Protect' }], noChoiceSlots: [{ slot: noSlot, reason: 'fell', name: 'Orthworm' }],
    forcedMix: { label: mix, weight: 0.9 },
  });

  test.each([
    ['Doubles OU 2663093831 t7', '→ Ting-Lu + Scale Shot→Incineroar'],
    ['VGC, Scarlet/Violet and Champions: a four-body side', '→ Ting-Lu + Protect'],
  ])('%s: no split into the choices and the part no roll explains, and no equilibrium sentence for the fallen switch', (_title, mix) => {
    const text = summarizeTurn(turn(doublesFallen(mix, 0), side()), NAMES);
    expect(text).not.toMatch(SPLIT);
    expect(text).not.toContain('The equilibrium all but commits');
    expect(text).toContain('No single mistake stands out; the swing built up without a clear culprit.');
  });

  test('the fallen slot is the partner of the switch: the equilibrium sentence names the slot that acted', () => {
    const text = summarizeTurn(turn(doublesFallen('→ Ting-Lu + Scale Shot→Incineroar', 1), side()), NAMES);
    expect(text).toContain('The equilibrium all but commits komeiji5 to switching to Ting-Lu here (90%)');
    expect(text).not.toContain('Scale Shot');
    expect(text).not.toMatch(SPLIT);
  });

  test('the foe side fell before it moved: the swing stays whole too', () => {
    const text = summarizeTurn(turn(side(), doublesFallen('x', 1)), NAMES);
    expect(text).not.toMatch(SPLIT);
  });

  test('singles: a side knocked out before it moved keeps the swing whole and its equilibrium sentence in the row\'s words', () => {
    const idle = side({
      played: choice('move toxic', 'stayed in (KO’d before acting)', -0.8), neverActed: true,
      forcedMix: { label: '→ Gliscor', weight: 0.95 },
    });
    const text = summarizeTurn(turn(idle, side()), NAMES);
    expect(text).not.toMatch(SPLIT);
    expect(text).toContain('switching to Gliscor here (95%), but komeiji5 was knocked out before it moved');
  });

  test('a turn where every slot acted keeps the split and the equilibrium sentence', () => {
    const acted = side({
      played: choice('move protect, move protect', 'Protect + Protect', -0.2), forcedMix: { label: '→ Ting-Lu + Protect', weight: 0.9 },
    });
    const text = summarizeTurn(turn(acted, side()), NAMES);
    expect(text).toContain('the choices and the part no roll explains pulled in opposite directions');
    expect(text).toContain('−15% expected, +8% with no roll behind it');
    expect(text).toContain('The equilibrium all but commits komeiji5 to switching to Ting-Lu and playing Protect here (90%), but Protect + Protect came instead.');
  });
});

describe('a turn with a body caught on its way out', () => {
  const best = choice('move protect', 'Protect', 0.1);

  test('singles: the other side alone played the preferred line; no side is said to have played both', () => {
    const caught = side({ playedRaw: { kind: 'switch', name: '', caughtBy: 'Pursuit' } });
    const text = summarizeTurn(turn(caught, side({ played: best, best, regret: 0 }), 'quiet'), NAMES);
    expect(text).toContain("A quiet turn: Beta played the engine's preferred line.");
  });

  test('doubles: the graded note names the caught slot', () => {
    const graded = side({
      played: choice('switch 3, move protect', '→ Snorlax + Protect', -0.2), best: choice('switch 3, move tackle', '→ Snorlax + Tackle', 0.4),
      regret: 0.6, tier: 'blunder', playedPartial: true,
      playedSlots: [{ kind: 'switch', name: '', caughtBy: 'Pursuit' }, { kind: 'move', name: 'Protect' }],
      noChoiceSlots: [{ slot: 0, reason: 'caught', move: 'Pursuit', name: 'Gengar' }],
    });
    const text = summarizeTurn(turn(graded, side(), 'p1-decision'), NAMES);
    expect(text).toContain('(Pursuit caught Gengar on its way out; graded on the visible slot.)');
  });
});

describe('a turn whose slot was held names the Pokémon from the slot names', () => {
  test('the graded note reads "Orthworm flinched", and "Its partner flinched" without names', () => {
    const held = side({
      played: choice('move protect, move bodypress 1', 'Protect + Body Press→Calyrex-Ice', -0.4), best: choice('move astralbarrage, move bodypress 1', 'Astral Barrage + Body Press→Calyrex-Ice', -0.1),
      safe: choice('x', 'x', -0.1), regret: 0.3, tier: 'mistake', playedPartial: true,
      playedSlots: [null, { kind: 'move', name: 'Body Press' }], heldSlots: [{ slot: 0, reason: 'flinch' }],
    });
    const analysis = turn(held, side(), 'p1-decision');
    expect(summarizeTurn(analysis, NAMES, { p1: ['Orthworm', 'Calyrex-Ice'], p2: [] })).toContain('(Orthworm flinched; graded on the visible slot.)');
    expect(summarizeTurn(analysis, NAMES)).toContain('(Its partner flinched; graded on the visible slot.)');
  });
});

describe('the card of a singles side that fell before it moved names its Pokémon', () => {
  const stayIn = choice('move toxic', 'stayed in (KO’d before acting)', -0.2);
  const better = choice('move grassyglide', 'Grassy Glide', 0.1);
  const names = { p1: ['Rillaboom'], p2: ['Medicham-Mega'] };
  const fallen = (fields: Partial<SideAnalysis>) => side({ played: stayIn, best: better, neverActed: true, ...fields });

  test('smogtours-gen9ou-751543 turn 25: the inaccuracy', () => {
    const text = summarizeTurn(turn(fallen({ tier: 'inaccuracy', regret: 0.28 }), side(), 'quiet'), NAMES, names);
    expect(text).toContain('Rillaboom was knocked out before it moved, so the log shows no choice; staying in 41%, Grassy Glide was slightly better (55%).');
    expect(text).not.toContain(stayIn.label);
  });

  test('smogtours-gen6ou-649664 turn 23: the equilibrium sentence', () => {
    const text = summarizeTurn(turn(side(), fallen({ forcedMix: { label: 'Zen Headbutt', weight: 0.95 } }), 'quiet'), NAMES, names);
    expect(text).toContain('here (95%), but Medicham-Mega was knocked out before it moved, so the log shows no choice.');
    expect(text).not.toContain('Beta was knocked out');
  });

  test.each([
    ['Doubles OU', ['Orthworm', 'Incineroar']],
    ['VGC', ['Orthworm', 'Calyrex-Ice']],
    ['Champions VGC', ['Orthworm', 'Sinistcha']],
  ])('%s: a fallen slot keeps the words it had', (_game, slots) => {
    const doubles = side({
      played: choice('move protect, move protect', 'Protect', -0.2), noChoiceSlots: [{ slot: 0, reason: 'fell' }],
      forcedMix: { label: 'Tailwind + Protect', weight: 0.9 },
    });
    const text = summarizeTurn(turn(doubles, side()), NAMES, { p1: slots });
    expect(text).toContain('but Protect came instead (Orthworm was knocked out before it moved, so the log shows no choice).');
  });

  test('a Champions OU side that moved keeps its words', () => {
    const moved = side({ played: choice('move surf', 'Surf', -0.2), best: better, regret: 0.28, tier: 'inaccuracy' });
    const text = summarizeTurn(turn(moved, side(), 'quiet'), NAMES, names);
    expect(text).toContain("komeiji5's Surf was an inaccuracy; Grassy Glide was slightly better (55% vs 41%).");
  });
});
