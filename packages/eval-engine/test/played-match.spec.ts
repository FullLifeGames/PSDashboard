import { describe, expect, test } from 'vitest';
import { logRules, rulesDex } from '@fulllifegames/replay-core';
import {
  matchPlayedSide,
  matchPlayedSlots,
  noChoiceSlots,
  phantomStayIn,
  referenceRow,
  standsIn,
  findConsistentOptions,
  findPlayedOption,
  setupMoveClicked,
  heldSlots,
  rowsWithinBounds,
  standInSlots,
  actedLabel,
} from '../src/turn-analysis/played-match';
import { Battle, Teams, toID } from '@pkmn/sim';
import { loadSimMods } from '../src/forward/sim-mods';
import { toPosition } from '../src/forward/position';
import { parsePlayedActionsDoubles, type PlayedAction, type PlayedTurn, type SlotBound } from '../src/played';
import type { EvalResult, RankedChoice, EvalSettings } from '../src/types';
import { readFileSync } from 'node:fs';
import { tiedReferenceRows, TIE_EPSILON } from '../src/ranking/ties';
import { createRootPosition, legalChoices, positionBattle } from '../src/forward-model';
import { makeNode } from '../src/search/mcts-node';
import { searchOptions } from '../src/search/options';
import { playedBoundsOf } from '../src/branch/action-bound';
import { createLocalExecutor } from '../src/search/position';
import { searchOrchestrated } from '../src/orchestrator';
import { createMatchupCache } from '../src/eval-function';
import { createLocalTreeExecutor, searchTreesOrchestrated } from '../src/tree-orchestrator';
import type { StaticRuleset } from '../src/eval-function';
import { analyzeTurn, playedSetupMove, type SideAnalysis } from '../src/analysis';

const option = (choice: string, label: string, ev: number): RankedChoice => ({ choice, label, worstCase: ev, expected: ev, ev, punishedBy: 'Reply' });
const move = (name: string, targetLoc: number | null = null): PlayedAction => ({ kind: 'move', name, tera: false, targetLoc });

describe('doubles: the slot that fell before it acted (replay 2710981835 turn 7)', () => {
  const options = [
    option('move extremespeed 1, move flashcannon 1', 'Extreme Speed→Floette + Flash Cannon→Floette', 0.9),
    option('move protect, move flashcannon 1', 'Protect + Flash Cannon→Floette', 0.8),
    option('switch 3, move flashcannon 1', '→ Sylveon + Flash Cannon→Floette', 0.95),
    option('move dragonpulse 1, move flashcannon 1', 'Dragon Pulse→Floette + Flash Cannon→Floette', 0.5),
    option('move thunderbolt 1, move flashcannon 1', 'Thunderbolt→Floette + Flash Cannon→Floette', 0.4),
  ];
  const slots = [null, move('Flash Cannon', 1)];
  const bound: SlotBound = { moves: ['extremespeed', 'protect'], switchOut: true };

  test('without a bound the charitable pick is the best consistent option, as before', () => {
    expect(matchPlayedSlots(options, slots)).toMatchObject({ played: { choice: 'switch 3, move flashcannon 1' }, partial: true });
    expect(matchPlayedSlots(options, slots, undefined)).toEqual(matchPlayedSlots(options, slots));
  });

  test('with the bound Extreme Speed, Protect and the switch drop out: Dragon Pulse is the best that is left', () => {
    expect(matchPlayedSlots(options, slots, [bound, null])).toMatchObject({ played: { choice: 'move dragonpulse 1, move flashcannon 1' }, partial: true });
  });

  test('a bound on a slot that was seen is not read, and a null bound leaves the slot alone', () => {
    expect(matchPlayedSlots(options, slots, [null, bound]).played?.choice).toBe('switch 3, move flashcannon 1');
    expect(matchPlayedSlots(options, [move('Extreme Speed', 1), move('Flash Cannon', 1)], [bound, null]))
      .toMatchObject({ played: { choice: 'move extremespeed 1, move flashcannon 1' }, partial: false });
  });

  test('a bound that rules out every consistent option is no proof', () => {
    const all: SlotBound = { moves: ['extremespeed', 'protect', 'dragonpulse', 'thunderbolt'], switchOut: true };
    expect(matchPlayedSlots(options, slots, [all, null]).played?.choice).toBe('switch 3, move flashcannon 1');
  });

  test('a tera or mega marker does not hide the move id', () => {
    const marked = [option('move extremespeed 1 mega, move flashcannon 1', 'Mega + Extreme Speed→Floette + Flash Cannon→Floette', 0.99), ...options.slice(3)];
    expect(matchPlayedSlots(marked, slots, [bound, null]).played?.choice).toBe('move dragonpulse 1, move flashcannon 1');
  });

  test('the side dispatcher passes the bound of its side', () => {
    const result: EvalResult = { score: 0, interval: 0, depthCompleted: 1, perSide: { p1: options, p2: [] } };
    const played: PlayedTurn = { p1: null, p2: null, p1Slots: slots, p2Slots: undefined };
    expect(matchPlayedSide(result, 'p1', played)?.choice).toBe('switch 3, move flashcannon 1');
    expect(matchPlayedSide(result, 'p1', played, { p1: [bound, null] })?.choice).toBe('move dragonpulse 1, move flashcannon 1');
  });
});

describe('doubles: the slots that show no choice in the log', () => {
  const mark = { before: [], speedMoved: false, activations: [] };
  const turn = (slots: (PlayedAction | null)[], extra: Partial<PlayedTurn> = {}): PlayedTurn => ({ p1: null, p2: null, p1Slots: slots, ...extra });

  test('a body that fell before it acted: its slot is named with the reason, the slot that moved is not', () => {
    expect(noChoiceSlots(turn([null, move('Protect')], { fell: { p1: [mark, null] } }), 'p1', 2)).toEqual([{ slot: 0, reason: 'fell' }]);
    expect(noChoiceSlots(turn([move('Protect'), null], { fell: { p1: [null, mark] } }), 'p1', 2)).toEqual([{ slot: 1, reason: 'fell' }]);
  });

  test('a body the game ended before it moved is named too, and a fall beside it keeps its own reason', () => {
    expect(noChoiceSlots(turn([null, move('Aqua Jet')], { ended: { p1: [mark, null] } }), 'p1', 2)).toEqual([{ slot: 0, reason: 'ended' }]);
    expect(noChoiceSlots(turn([null, null], { fell: { p1: [mark, null] }, ended: { p1: [null, mark] } }), 'p1', 2))
      .toEqual([{ slot: 0, reason: 'fell' }, { slot: 1, reason: 'ended' }]);
  });

  test('an empty slot is no body: a side of one body names the fallen slot alone, and an ambiguous one names none', () => {
    expect(noChoiceSlots(turn([null, null], { fell: { p1: [null, mark] }, ended: { p1: [mark, null] } }), 'p1', 1)).toEqual([{ slot: 1, reason: 'fell' }]);
    expect(noChoiceSlots(turn([null, move('Protect')], { ended: { p1: [mark, null] } }), 'p1', 1)).toEqual([]);
    expect(noChoiceSlots(turn([null, null], { ended: { p1: [mark, mark] } }), 'p1', 1)).toEqual([]);
  });

  test('a slot with a cant, a hidden action or no mark is not named, and a side without slots has none', () => {
    expect(noChoiceSlots(turn([null, move('Protect')]), 'p1', 2)).toEqual([]);
    expect(noChoiceSlots(turn([move('Protect'), move('Surf')], { fell: { p1: [null, null] } }), 'p1', 2)).toEqual([]);
    expect(noChoiceSlots({ p1: move('Surf'), p2: null }, 'p1', 1)).toEqual([]);
    expect(noChoiceSlots(null, 'p1', 2)).toEqual([]);
  });

  test('a side stands in when its played line rests on a stand-in: the singles stand-in or a slot with no choice', () => {
    expect(standsIn({ neverActed: true })).toBe(true);
    expect(standsIn({ noChoiceSlots: [{ slot: 0, reason: 'ended' }] })).toBe(true);
    expect(standsIn({ noChoiceSlots: [] })).toBe(false);
    expect(standsIn({})).toBe(false);
  });
});

describe('doubles: the reference row of a side with a slot that showed no choice', () => {
  const rows = [
    option('switch 3, move protect', '→ Sinistcha + Protect', 0.9),
    option('move scaleshot 1, move protect', 'Scale Shot→Foe + Protect', 0.7),
    option('move shedtail, move icebeam 1', 'Shed Tail + Ice Beam→Foe', 0.6),
    option('move shedtail, move surf', 'Shed Tail + Surf', 0.5),
    option('move shedtail, move protect', 'Shed Tail + Protect', 0.4),
  ];
  const stood = rows[4];
  const fell = [{ slot: 0, reason: 'fell' as const }];

  test('the slot without a choice holds the stand-in part and the moved slot stays free', () => {
    expect(referenceRow(rows, stood, fell)?.choice).toBe('move shedtail, move icebeam 1');
    expect(referenceRow(rows, rows[2], fell)?.choice).toBe('move shedtail, move icebeam 1');
  });

  test('a slot the game ended before it moved is held like a fallen one', () => {
    const second = [option('switch 3, move surf', '→ Mon + Surf', 0.95), option('move protect, move surf', 'Protect + Surf', 0.8), option('move protect, move earthpower 1', 'Protect + Earth Power→Foe', 0.3)];
    expect(referenceRow(second, second[2], [{ slot: 0, reason: 'ended' }])?.choice).toBe('move protect, move surf');
  });

  test('either slot can be the one without a choice', () => {
    const held = [{ slot: 1, reason: 'fell' as const }];
    expect(referenceRow(rows, rows[0], held)?.choice).toBe('switch 3, move protect');
    expect(referenceRow(rows, rows[2], held)?.choice).toBe('move shedtail, move icebeam 1');
  });

  test('a side with no slot without a choice, or with no played row, keeps the top row', () => {
    expect(referenceRow(rows, stood, [])).toBe(rows[0]);
    expect(referenceRow(rows, null, fell)).toBe(rows[0]);
    expect(referenceRow([], null, fell)).toBeNull();
  });

  test('a played row that no listed row can hold falls back to the top row', () => {
    expect(referenceRow(rows, option('move absent, move protect', 'Absent + Protect', 0), fell)).toBe(rows[0]);
  });
});

describe('doubles: the grade of a side with a slot that showed no choice', () => {
  const mark = { before: [{ slot: 'p2a', move: 'Flare Blitz' }], speedMoved: false, activations: [] };
  const rows = (punisher: string): EvalResult => ({
    score: 0, interval: 0, depthCompleted: 1,
    perSide: {
      p1: [option('move surf 1, move earthpower 1', 'Surf→Foe + Earth Power→Foe', 0.5), { ...option('move irondefense, move protect', 'Iron Defense + Protect', -0.2), punishedBy: punisher }],
      p2: [option('move flareblitz 1, move stealthrock', 'Flare Blitz→Foe + Stealth Rock', 0.2), option('move icebeam 1, move stealthrock', 'Ice Beam→Foe + Stealth Rock', 0.1)],
    },
  });
  const turnOf = (played: PlayedTurn) => analyzeTurn({
    turn: 7, result: rows('Flare Blitz→Foe + Stealth Rock'), played, playedOutcome: null, scoreBefore: 0, scoreAfter: 0, playedTracking: true,
  });
  const foe = [move('Ice Beam', 1), move('Stealth Rock')];
  const log = (extra: Partial<PlayedTurn>): PlayedTurn => ({ p1: null, p2: null, p1Slots: [null, move('Protect')], p2Slots: foe, ...extra });

  test('the fallen slot is named, the moved slot is matched, and the grade stays the stay-in against the best', () => {
    const plain = turnOf(log({}));
    const fell = turnOf(log({ fell: { p1: [mark, null] } }));
    expect(fell.p1.noChoiceSlots).toEqual([{ slot: 0, reason: 'fell' }]);
    expect(plain.p1.noChoiceSlots).toBeUndefined();
    expect(fell.p1.played?.choice).toBe('move irondefense, move protect');
    expect(fell.p1.playedPartial).toBe(true);
    expect([fell.p1.tier, fell.p1.regret, fell.p1.best?.choice]).toEqual([undefined, 0, 'move irondefense, move protect']);
    expect(plain.p1.tier).toBe('blunder');
  });

  test('the fallen slot is graded on the slot that moved: the best row holds the stand-in, regret and tier read the moved slot', () => {
    const result = rows('Flare Blitz→Foe + Stealth Rock');
    result.perSide.p1.splice(1, 0,
      option('switch 3, move protect', '→ Sinistcha + Protect', 0.1),
      option('move irondefense, move surf 1', 'Iron Defense + Surf→Foe', 0.05));
    result.playedBounds = { p1: [{ moves: [], switchOut: true }, null] };
    const graded = (extra: Partial<PlayedTurn>) => analyzeTurn({
      turn: 7, result, played: log(extra), playedOutcome: null, scoreBefore: 0, scoreAfter: 0, playedTracking: true,
    }).p1;
    const fell = graded({ fell: { p1: [mark, null] } });
    expect(fell.best?.choice).toBe('move irondefense, move surf 1');
    expect(fell.regret).toBeCloseTo(0.25, 6);
    expect(fell.tier).toBe('mistake');
    expect(graded({}).best?.choice).toBe('move surf 1, move earthpower 1');
    expect(graded({}).regret).toBeCloseTo(0.7, 6);
  });

  test('a held reference is acquitted when the deep pair prices it, and kept when the deep pair still reads the regret', () => {
    const result = rows('Flare Blitz→Foe + Stealth Rock');
    result.perSide.p1.splice(1, 0, option('move irondefense, move surf 1', 'Iron Defense + Surf→Foe', 0.05));
    const graded = (verified: { playedDeep: number; bestDeep: number }) => analyzeTurn({
      turn: 7, result, played: log({ fell: { p1: [mark, null] } }), playedOutcome: null, scoreBefore: 0, scoreAfter: 0,
      playedTracking: true, verified: { p1: verified },
    }).p1;
    const cleared = graded({ playedDeep: -0.1, bestDeep: 0.05 });
    expect([cleared.best?.choice, cleared.verifiedAtDepth, cleared.tier]).toEqual(['move irondefense, move surf 1', true, 'inaccuracy']);
    expect(cleared.regret).toBeCloseTo(0.15, 6);
    const kept = graded({ playedDeep: -0.3, bestDeep: 0.05 });
    expect([kept.verifiedAtDepth, kept.tier]).toEqual([undefined, 'mistake']);
    expect(kept.regret).toBeCloseTo(0.25, 6);
  });

  test('a slot cut off by the end of the game is held at the stand-in: the played row is its own reference', () => {
    const ended = turnOf(log({ ended: { p1: [mark, null] } }));
    expect(ended.p1.noChoiceSlots).toEqual([{ slot: 0, reason: 'ended' }]);
    expect(ended.p1.best?.choice).toBe('move irondefense, move protect');
    expect(ended.p1.regret).toBe(0);
    expect(ended.p1.tier).toBeUndefined();
  });

  test('a stand-in earns no risk framing: the unpunished risk of the plain turn is gone', () => {
    expect(turnOf(log({})).p1.riskUnpunished).toBe(true);
    expect(turnOf(log({ fell: { p1: [mark, null] } })).p1.riskUnpunished).toBeUndefined();
    expect(turnOf(log({ ended: { p1: [mark, null] } })).p1.riskUnpunished).toBeUndefined();
  });

  test('both bodies without an action: no played line, both slots named', () => {
    const none = turnOf({ p1: null, p2: null, p1Slots: [null, null], p2Slots: foe, fell: { p1: [mark, null] }, ended: { p1: [null, mark] } });
    expect(none.p1.noChoiceSlots).toEqual([{ slot: 0, reason: 'fell' }, { slot: 1, reason: 'ended' }]);
    expect(none.p1.played).toBeNull();
    expect(none.p1.regret).toBeNull();
  });

  test('the foe side, whose two slots both moved, carries no mark', () => {
    expect(turnOf(log({ fell: { p1: [mark, null] } })).p2.noChoiceSlots).toBeUndefined();
  });
});

describe('singles: the stay-in phantom of a side that fell before it acted', () => {
  const rules = logRules('');
  const result = (...p2: RankedChoice[]): EvalResult => ({ score: 0, interval: 0, depthCompleted: 1, perSide: { p1: [], p2 } });
  const played: PlayedTurn = { p1: move('Psyshock'), p2: null, prevented: { p2: 'faint' } };
  const grafaiai = result(
    option('switch 2', '→ Gholdengo', 0.9),
    option('move partingshot', 'Parting Shot', 0.6),
    option('move lowkick', 'Low Kick', 0.3),
    option('move gunkshot', 'Gunk Shot', 0.2),
  );

  test('without a bound the Dex priority picks, as before', () => {
    expect(phantomStayIn(grafaiai, 'p2', played, rules)?.choice).toBe('move partingshot');
  });

  test('with the bound the Prankster move is out and the best move that is left stays in', () => {
    const phantom = phantomStayIn(grafaiai, 'p2', played, rules, { moves: ['partingshot'], switchOut: true });
    expect(phantom?.choice).toBe('move lowkick');
    expect(phantom?.label).toContain('stayed in');
  });

  test('with a bound the Dex priority is not read: a priority move the queue does not rule out stands in', () => {
    const withPriority = result(option('move suckerpunch', 'Sucker Punch', 0.7), option('move lowkick', 'Low Kick', 0.3));
    expect(phantomStayIn(withPriority, 'p2', played, rules)?.choice).toBe('move lowkick');
    expect(phantomStayIn(withPriority, 'p2', played, rules, { moves: [], switchOut: true })?.choice).toBe('move suckerpunch');
  });

  test('a bound that rules out every move falls back to the Dex pick', () => {
    expect(phantomStayIn(grafaiai, 'p2', played, rules, { moves: ['partingshot', 'lowkick', 'gunkshot'], switchOut: true })?.choice).toBe('move partingshot');
  });

  test('the marker still decides: no faint prevention, no phantom, bound or not', () => {
    const bound: SlotBound = { moves: ['partingshot'], switchOut: true };
    expect(phantomStayIn(grafaiai, 'p2', { ...played, prevented: { p2: 'slp' } }, rules, bound)).toBeNull();
    expect(phantomStayIn(grafaiai, 'p2', { ...played, prevented: {} }, rules, bound)).toBeNull();
  });

  test('a doubles-shaped parse gets no phantom, bound or not', () => {
    expect(phantomStayIn(grafaiai, 'p2', { ...played, p2Slots: [null, null] }, rules, { moves: [], switchOut: true })).toBeNull();
  });
});

interface Position {
  serialized: string;
  tera: EvalSettings['tera'];
  sleepClause: boolean;
  ruleset: StaticRuleset;
  keepPlayed: NonNullable<EvalSettings['keepPlayed']>;
}

const fixture = (name: string): Position =>
  JSON.parse(readFileSync(new URL(`./fixtures/positions/${name}.json`, import.meta.url), 'utf-8')) as Position;

const slotsOf = (position: Position, side: 'p1' | 'p2'): (PlayedAction | null)[] => position.keepPlayed[`${side}Slots`] ?? [];

const matched = (options: { choice: string; label: string }[], slots: (PlayedAction | null)[]) =>
  findPlayedOption(options, slots) ?? (slots.some(action => action === null) ? findConsistentOptions(options, slots)[0] ?? null : null);

const CASES: [string, 'p1' | 'p2', string][] = [
  ['gen9vgc2026regi-2630685175-t7-played', 'p2', 'Pollen Puff heals Rillaboom'],
  ['smogtours-gen9doublesou-938276-t10-played', 'p1', 'Pollen Puff on the partner beside Flare Blitz'],
  ['smogtours-gen9doublesou-938281-t8-played', 'p2', 'U-turn into the partner, the other slot hidden'],
];

describe('moves onto the partner at the root', () => {
  test.each(CASES)('%s %s: the played partner move is a root option (%s)', (name, side) => {
    const position = fixture(name);
    const root = createRootPosition(position.serialized, position.ruleset);
    const slots = slotsOf(position, side);
    const options = searchOptions(root, side, { tera: position.tera, keep: slots, sleepClause: position.sleepClause });
    expect(matched(options, slots)?.choice).toMatch(/ -[12]\b/);
  });

  test('2630685175 t7: the orchestrated search ranks and grades p2\'s played Pollen Puff', { timeout: 120_000 }, async () => {
    const position = fixture('gen9vgc2026regi-2630685175-t7-played');
    const result = await searchTreesOrchestrated(createLocalTreeExecutor(position.serialized, position.ruleset), {
      depth: 1, samples: 1, mode: 'mcts', tera: position.tera, sleepClause: position.sleepClause, ruleset: position.ruleset, keepPlayed: position.keepPlayed,
    });
    const played = { p1: null, p2: null, p1Slots: position.keepPlayed.p1Slots, p2Slots: position.keepPlayed.p2Slots };
    expect(matchPlayedSide(result, 'p2', played)?.choice).toMatch(/^move pollenpuff -2/);
  });

  test('a played own-side target the simulator rejects adds no option', () => {
    const position = fixture('gen9vgc2026regi-2630685175-t7-played');
    const root = createRootPosition(position.serialized, position.ruleset);
    // Wide Guard covers the own side without a target: the simulator rejects a slot for it.
    const slots: (PlayedAction | null)[] = [null, { kind: 'move', name: 'Wide Guard', tera: false, targetLoc: -1 }];
    expect(legalChoices(root, 'p2', { tera: position.tera, partner: slots }).map(option => option.choice))
      .toEqual(legalChoices(root, 'p2', { tera: position.tera }).map(option => option.choice));
  });

  test('singles lists and the nodes below the root stay as they are', () => {
    const singles = JSON.parse(readFileSync(new URL('./fixtures/positions/smogtours-gen6ou-649664-t14-g1.json', import.meta.url), 'utf-8')) as Position;
    const singlesRoot = createRootPosition(singles.serialized, singles.ruleset);
    const keep = [{ kind: 'move', name: 'Scald', tera: false, targetLoc: -1 }] as PlayedAction[];
    expect(searchOptions(singlesRoot, 'p1', { tera: false, keep }).map(option => option.choice))
      .toEqual(searchOptions(singlesRoot, 'p1', { tera: false }).map(option => option.choice));
    const position = fixture('gen9vgc2026regi-2630685175-t7-played');
    const child = makeNode(createRootPosition(position.serialized, position.ruleset), position.tera ?? true, createMatchupCache(position.ruleset), undefined, position.sleepClause);
    expect(child.p2Options.some(option => / -[12]\b/.test(option.choice) && /pollenpuff|uturn/.test(option.choice))).toBe(false);
    expect(positionBattle(child.position).gameType).toBe('doubles');
  });
});

const movesOf = (rows: { choice: string }[]): Set<string> => new Set(rows.flatMap(row => row.choice.split(',').flatMap((part, slot) => {
  const [verb, id] = part.trim().split(' ');
  return verb === 'move' ? [`${slot} ${id}`] : [];
})));

function unlistedMoves(
  root: ReturnType<typeof createRootPosition>, side: 'p1' | 'p2', rows: { choice: string }[], keep: (PlayedAction | null)[], bounds: (SlotBound | null)[],
): string[] {
  const listed = movesOf(rowsWithinBounds(rows, keep, bounds));
  return [...movesOf(rowsWithinBounds(legalChoices(root, side, { tera: true }), keep, bounds))].filter(move => !listed.has(move));
}

describe('doubles: the root list of a slot that fell before it moved (Doubles OU 2663093831 turn 7, Orthworm)', () => {
  const name = 'gen9doublesou-2663093831-t7-played';
  const fellSlot = (position: Position) => slotsOf(position, 'p1').indexOf(null);
  const allowedFill = (choice: string, bound: SlotBound, slot: number): boolean => {
    const tokens = (choice.split(',')[slot] ?? '').trim().split(' ');
    return tokens[0] === 'switch' ? !bound.switchOut : !bound.moves.includes(tokens[1] ?? '');
  };
  const boundOf = (position: Position, root: ReturnType<typeof createRootPosition>) => {
    const bound = playedBoundsOf(positionBattle(root), position.keepPlayed)?.p1?.[fellSlot(position)];
    if (!bound) throw new Error('the board carries no order bound');
    return bound;
  };

  test('the log rules out Protect and the switch before Orthworm, and the search is told so', () => {
    const position = fixture(name);
    const root = createRootPosition(position.serialized, position.ruleset);
    expect(boundOf(position, root)).toEqual({ moves: ['protect'], switchOut: true });
  });

  test('the root list keeps a row of the played Protect whose fill the bound allows, with or without the fall mark', () => {
    const position = fixture(name);
    const root = createRootPosition(position.serialized, position.ruleset);
    const bound = boundOf(position, root);
    const keep = slotsOf(position, 'p1');
    const listed = (played?: Pick<PlayedTurn, 'fell' | 'ended'>) => findConsistentOptions(
      searchOptions(root, 'p1', { tera: position.tera, keep, sleepClause: position.sleepClause, played }), keep);
    expect(listed(position.keepPlayed).some(row => allowedFill(row.choice, bound, fellSlot(position)))).toBe(true);
    expect(listed(undefined).some(row => allowedFill(row.choice, bound, fellSlot(position)))).toBe(false);
  });

  test('every move of both slots that the log allows stands in a row the log allows', () => {
    const position = fixture(name);
    const root = createRootPosition(position.serialized, position.ruleset);
    const keep = slotsOf(position, 'p1');
    const rows = searchOptions(root, 'p1', { tera: position.tera, keep, sleepClause: position.sleepClause, played: position.keepPlayed, root: true });
    expect(unlistedMoves(root, 'p1', rows, keep, playedBoundsOf(positionBattle(root), position.keepPlayed)!.p1!)).toEqual([]);
  });

  test('the tree root lists the same allowed fill', () => {
    const position = fixture(name);
    const root = createRootPosition(position.serialized, position.ruleset);
    const bound = boundOf(position, root);
    const node = makeNode(root, position.tera ?? true, createMatchupCache(position.ruleset), position.keepPlayed, position.sleepClause);
    expect(findConsistentOptions(node.p1Options, slotsOf(position, 'p1')).some(row => allowedFill(row.choice, bound, fellSlot(position)))).toBe(true);
  });

  test('a side without a fall mark lists the same rows with or without the bound', () => {
    const position = fixture('gen9vgc2026regi-2630685175-t7-played');
    const root = createRootPosition(position.serialized, position.ruleset);
    const keep = slotsOf(position, 'p2');
    const rows = (fell?: PlayedTurn['fell']) => searchOptions(root, 'p2', { tera: position.tera, keep, sleepClause: position.sleepClause, fell }).map(row => row.choice);
    expect(rows(position.keepPlayed.fell)).toEqual(rows(undefined));
  });

  test('the depth-1 grade holds the fallen slot at a fill the log allows: the best row keeps the played fill, no tier', { timeout: 300_000 }, async () => {
    const position = fixture(name);
    const root = createRootPosition(position.serialized, position.ruleset);
    const bound = boundOf(position, root);
    const result = await searchOrchestrated(createLocalExecutor(position.serialized, position.ruleset), {
      depth: 1, samples: 1, mode: 'matrix', tera: position.tera, sleepClause: position.sleepClause, ruleset: position.ruleset, keepPlayed: position.keepPlayed,
    });
    const { p1 } = analyzeTurn({
      turn: 7, result, played: { p1: null, p2: null, ...position.keepPlayed }, playedOutcome: null, scoreBefore: result.score, scoreAfter: null, playedTracking: true,
    });
    expect(p1.noChoiceSlots).toEqual([{ slot: fellSlot(position), reason: 'fell' }]);
    const fillOf = (choice = '') => (choice.split(',')[fellSlot(position)] ?? '').trim();
    expect(allowedFill(p1.played?.choice ?? '', bound, fellSlot(position))).toBe(true);
    expect(allowedFill(p1.best?.choice ?? '', bound, fellSlot(position))).toBe(true);
    expect(fillOf(p1.best?.choice)).toBe(fillOf(p1.played?.choice));
    const added = result.perSide.p1.filter(row => row.choice.includes('extremespeed') && allowedFill(row.choice, bound, fellSlot(position)));
    expect(added).toHaveLength(1);
    expect(p1.tier).toBeUndefined();
    expect(p1.regret).toBeLessThan(0.1);
  });
});

const side = (over: Partial<SideAnalysis>): SideAnalysis =>
  ({ playedRaw: null, played: null, best: null, regret: null, ...over });
const dex = rulesDex(9);

describe('setup-move detection', () => {
  test('singles: the played move is recognized by name', () => {
    expect(setupMoveClicked(side({ playedRaw: { kind: 'move', name: 'Swords Dance' } }), dex)).toBe('Swords Dance');
    expect(setupMoveClicked(side({ playedRaw: { kind: 'move', name: 'Ice Beam' } }), dex)).toBeNull();
    expect(setupMoveClicked(side({ playedRaw: { kind: 'switch', name: 'Curse' } }), dex)).toBeNull();
    expect(setupMoveClicked(side({}), dex)).toBeNull();
  });

  test('doubles: any slot clicking a setup move counts', () => {
    expect(setupMoveClicked(side({ playedSlots: [null, { kind: 'move', name: 'Dragon Dance' }] }), dex)).toBe('Dragon Dance');
    expect(setupMoveClicked(side({ playedSlots: [{ kind: 'move', name: 'Protect' }, { kind: 'move', name: 'Fake Out' }] }), dex)).toBeNull();
  });

  test('the record names the clicked setup move, and none without one', () => {
    expect(playedSetupMove(side({ setupMove: 'Swords Dance' }))).toBe('Swords Dance');
    expect(playedSetupMove(side({}))).toBeNull();
  });
});

describe('the rows tied with the grading reference', () => {
  const list = (...rows: [string, number][]): EvalResult => ({
    score: 0, interval: 0, depthCompleted: 1,
    perSide: { p1: rows.map(([choice, ev]) => option(choice, choice, ev)), p2: [option('move tackle', 'Tackle', 0)] },
  });

  test('singles: every row within the margin of the best joins, the reference first', () => {
    const result = list(['move a', 0.6], ['move b', 0.6 - TIE_EPSILON / 2], ['move c', 0.6 - 2 * TIE_EPSILON], ['move d', 0.1]);
    const rows = tiedReferenceRows(result, 'p1', null, result.perSide.p1[3]);
    expect(rows.map(row => row.choice)).toEqual(['move a', 'move b']);
  });

  test('doubles: only rows that hold the stand-in slot are tied with the reference', () => {
    const fell = { before: [], speedMoved: false, activations: [] };
    const turn = { p1: null, p2: null, p1Slots: [null, move('Protect')], p2Slots: [move('Tackle'), move('Tackle')], fell: { p1: [fell, null] } } as unknown as PlayedTurn;
    const result = list(['switch 3, move 1', 0.6], ['move 2, move 3', 0.5], ['move 2, move 4', 0.49], ['move 2, move 1', 0.1]);
    const rows = tiedReferenceRows(result, 'p1', turn, result.perSide.p1[3]);
    expect(rows.map(row => row.choice)).toEqual(['move 2, move 3', 'move 2, move 4']);
  });
});

describe('doubles: a slot that Fake Out held (the order bound of a held slot)', () => {
  const options = [
    option('switch 3, move protect', '→ Charizard + Protect', 0.6),
    option('move protect, move protect', 'Protect + Protect', 0.58),
    option('move moonblast 1 terastallize, move protect', 'Tera + Moonblast→Rillaboom + Protect', 0.55),
    option('move moonblast 1, move protect', 'Moonblast→Rillaboom + Protect', 0.4),
    option('move tailwind, move protect', 'Tailwind + Protect', 0.3),
  ];
  const slots = [null, move('Protect')];
  const held: SlotBound = { moves: ['protect'], switchOut: true, gimmick: { tera: false, mega: false, ultra: false } };

  test('the fill is never a switch nor a move ahead of Fake Out: Moonblast + Protect stands, though → Charizard + Protect is worth more', () => {
    expect(matchPlayedSlots(options, slots, [held, null])).toMatchObject({ played: { label: 'Moonblast→Rillaboom + Protect' }, partial: true });
  });

  test('the fill carries exactly the gimmick the log showed', () => {
    const tera: SlotBound = { ...held, gimmick: { tera: true, mega: false, ultra: false } };
    expect(matchPlayedSlots(options, slots, [tera, null]).played?.label).toBe('Tera + Moonblast→Rillaboom + Protect');
  });

  test('the record names the held slot and its reason; a slot that fell or moved is no held slot', () => {
    const mark = { before: [], after: [], speedMoved: false, activations: [], reason: 'flinch', tera: false, mega: false, ultra: false };
    const turn: PlayedTurn = { p1: null, p2: null, p2Slots: slots, held: { p2: [mark, null] } };
    expect(heldSlots(turn, 'p2')).toEqual([{ slot: 0, reason: 'flinch' }]);
    expect(heldSlots(turn, 'p1')).toEqual([]);
    expect(heldSlots({ ...turn, p2Slots: [move('Tailwind'), move('Protect')] }, 'p2')).toEqual([]);
  });

  test('the record keeps the move a cant line names, and a singles side holds slot 0', () => {
    const named = { before: [], after: [], speedMoved: false, activations: [], reason: 'move: Taunt', named: 'Thunder Wave', tera: false, mega: false, ultra: false };
    expect(heldSlots({ p1: null, p2: null, p2Slots: slots, held: { p2: [named, null] } }, 'p2')).toEqual([{ slot: 0, reason: 'move: Taunt', named: 'Thunder Wave' }]);
    expect(heldSlots({ p1: null, p2: move('Thunder Wave'), held: { p2: [named] } }, 'p2')).toEqual([{ slot: 0, reason: 'move: Taunt', named: 'Thunder Wave' }]);
    expect(heldSlots({ p1: null, p2: null }, 'p2')).toEqual([]);
  });

  test('the slots whose label part stands in are the fallen, the cut off and the held ones, in slot order', () => {
    expect(standInSlots({ noChoiceSlots: [{ slot: 1, reason: 'fell' }], heldSlots: [{ slot: 0, reason: 'flinch' }] })).toEqual([{ slot: 0 }, { slot: 1 }]);
    expect(standInSlots({})).toEqual([]);
    expect(actedLabel('Tailwind + Protect', standInSlots({ heldSlots: [{ slot: 1, reason: 'flinch' }] }))).toBe('Tailwind');
  });
});

describe.each([['VGC', 'gen9doublescustomgame', 100], ['Champions VGC', 'gen9championsdoublescustomgame', 50]] as const)(
  'doubles: the root list of a slot that Fake Out held (%s, synthetic board)', (_game, format, level) => {
    const set = (species: string, moves: string[], ability = 'No Ability') => ({
      name: species, species, item: '', ability, moves, nature: 'Hardy', gender: '', level,
      evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
    });
    const board = () => {
      const battle = new Battle({
        formatid: toID(format), seed: [1, 2, 3, 4],
        p1: { name: 'Alpha', team: Teams.pack([set('Rillaboom', ['fakeout', 'woodhammer', 'highhorsepower', 'grassyglide']),
          set('Basculegion', ['wavecrash', 'flipturn', 'lastrespects', 'aquajet']), set('Excadrill', ['earthquake'])]) },
        p2: { name: 'Beta', team: Teams.pack([set('Whimsicott', ['tailwind', 'moonblast', 'encore', 'protect'], 'Prankster'),
          set('Sneasler', ['protect', 'direclaw', 'closecombat', 'fakeout']), set('Charizard', ['heatwave']), set('Gholdengo', ['makeitrain'])]) },
      });
      if (battle.sides.some(side => side.requestState === 'teampreview')) {
        battle.choose('p1', 'team 123');
        battle.choose('p2', 'team 1234');
      }
      return battle;
    };

    const heldTurn = async () => {
      await loadSimMods(format);
      const start = board();
      const turn = board();
      const mark = turn.log.length;
      turn.choose('p1', 'move 1 1, move 2 2');
      turn.choose('p2', 'move 1, move 1');
      const played = parsePlayedActionsDoubles(turn.log.slice(mark));
      expect(played.held?.p2?.[0]?.reason).toBe('flinch');
      return { root: toPosition(start), played, keep: played.p2Slots! };
    };

    test('the search root lists every move the bound allows in a row the bound allows', async () => {
      const { root, played, keep } = await heldTurn();
      const rows = searchOptions(root, 'p2', { tera: true, keep, played, root: true });
      expect(unlistedMoves(root, 'p2', rows, keep, playedBoundsOf(positionBattle(root), played)!.p2!)).toEqual([]);
    });

    test('the root keeps every move fill the bound allows: each Whimsicott move but Protect, beside Sneasler\'s Protect', async () => {
      const { root, played, keep } = await heldTurn();
      const bounds = playedBoundsOf(positionBattle(root), played)!.p2!;
      const rows = rowsWithinBounds(findConsistentOptions(searchOptions(root, 'p2', { tera: true, keep, played }), keep), keep, bounds);
      const fills = rows.filter(row => row.choice.startsWith('move ')).map(row => row.label).sort();
      expect(fills).toEqual(['Encore→Basculegion + Protect', 'Encore→Rillaboom + Protect', 'Moonblast→Basculegion + Protect',
        'Moonblast→Rillaboom + Protect', 'Tailwind + Protect']);
    });
  },
);
