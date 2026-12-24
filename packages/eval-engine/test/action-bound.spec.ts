import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import type { Battle } from '@pkmn/sim';
import {
  buildTeamsFromReplay, formatEnforcesSleepClause, getBranchSimulatorFormat, logRules, replayRuleset, parseReplayLog, parseReplayLogWithObservations, replayBringOnly, type ReplayData, inferReplayFormatId,
} from '@fulllifegames/replay-core';
import { buildChoiceLockContext } from '../src/choice-lock';
import { reconstructBranchRuntime } from '../src/branch-engine';
import { getMainChoice, parseTurnBlocks } from '../src/branch/protocol-choices';
import { certainlyBehind, certainlyFirst, playedBoundsOf, ruledOutMoves } from '../src/branch/action-bound';
import type { SimBattle } from '../src/branch/types';
import { loadSimMods } from '../src/forward/sim-mods';
import { copyOf, FixedDice } from '../src/sim-ask/copy';
import { parsePlayedActions, parsePlayedActionsDoubles, turnEvents, type FellMark } from '../src/played';
import { analyzeTurn } from '../src/analysis';
import { searchPosition } from '../src/search';
import { serializeLiveBattle } from '../src/serialize';
import { resolveTeraPreference } from '../src/tera';
import { CHAMPIONS, mon, playClicks, RULES, type Rules } from './dice-fixtures';
import { battleOf } from './power-oracle';

await loadSimMods('gen9championsou');

const ANSWERS = [false, true] as const;
const rules = logRules('');

describe('the shared order rules', () => {
  const other = { priority: 0, speed: 100 };
  test('a higher bracket is first, a lower one is behind', () => {
    expect([certainlyFirst(1, 50, other), certainlyBehind(1, 50, other)]).toEqual([true, false]);
    expect([certainlyFirst(-1, 150, other), certainlyBehind(-1, 150, other)]).toEqual([false, true]);
  });
  test('the same bracket goes by speed, a tie of speed proves nothing, and a body off the field has no speed', () => {
    expect([certainlyFirst(0, 101, other), certainlyBehind(0, 99, other)]).toEqual([true, true]);
    expect([certainlyFirst(0, 100, other), certainlyBehind(0, 100, other)]).toEqual([false, false]);
    expect([certainlyFirst(0, 500, { priority: 0, speed: null }), certainlyBehind(0, 1, { priority: 0, speed: null })]).toEqual([false, false]);
  });
  test('without a speed proof only the bracket counts', () => {
    expect([certainlyFirst(0, 101, other, false), certainlyFirst(1, 1, other, false)]).toEqual([false, true]);
  });
});

function actsFirst(board: Battle, clicks: { p1: string; p2: string }, ownSlot: string, foeSlot: string, chance: boolean): boolean {
  const copy = copyOf(board);
  copy.prng = new FixedDice({ chance });
  const start = copy.log.length;
  playClicks(copy, clicks);
  const lines = copy.log.slice(start);
  const own = lines.findIndex(line => line.startsWith(`|move|${ownSlot}:`));
  const foe = lines.findIndex(line => line.startsWith(`|move|${foeSlot}:`));
  return own >= 0 && (foe < 0 || own < foe);
}

function firstUnderBoth(board: Battle, click: (id: string, slot: number) => { p1: string; p2: string }, ownSlot: string, foeSlot: string): string[] {
  const body = board.sides[0].active[0]!;
  return body.moveSlots.map(slot => slot.id).filter((id, index) =>
    ANSWERS.every(chance => actsFirst(board, click(id, index + 1), ownSlot, foeSlot, chance))).sort();
}

describe('doubles: replay 2710981835 turn 7', () => {
  const replay = JSON.parse(readFileSync(new URL('./fixtures/gen9championsvgc2026regmc-2710981835.json', import.meta.url), 'utf-8')) as ReplayData;
  const REPORTED_SET = ['extremespeed', 'dragonpulse', 'thunderbolt', 'protect'];

  async function sceneOf(dragonite?: string[]): Promise<{ battle: SimBattle; preUpkeep: string[] }> {
    await loadSimMods(inferReplayFormatId(replay));
    const { snapshots, observations, speedOrders } = parseReplayLogWithObservations(replay.log);
    const { p1Team, p2Team } = buildTeamsFromReplay(replay.log, { observations, speedOrders });
    if (dragonite) p1Team.find(set => set.species.startsWith('Dragonite'))!.moves = dragonite;
    const runtime = await reconstructBranchRuntime({
      format: getBranchSimulatorFormat(replay), p1Team, p2Team, replayLog: replay.log, targetTurn: 7, snapshot: snapshots[6] ?? null,
      playerNames: [replay.players[0], replay.players[1]],
      choiceLocks: buildChoiceLockContext(replay.log, { p1Team, p2Team }, observations),
      bringOnly: replayBringOnly(replay, parseReplayLog(replay.log)) ?? undefined,
      deadlineMs: 120_000,
    });
    const preUpkeep = parseTurnBlocks(replay.log).turns.find(turn => turn.turn === 7)!.preUpkeep;
    return { battle: runtime.battleStream.battle as unknown as SimBattle, preUpkeep };
  }

  const mark = (): FellMark => {
    const turn = parsePlayedActionsDoubles(turnEvents(replay.log, 7));
    return turn.fell!.p1![0]!;
  };

  test('the parse of the turn marks Dragonite after Floette\'s Dazzling Gleam, with no speed line before the fall', () => {
    expect(mark().before).toEqual([{ slot: 'p2a', move: 'Dazzling Gleam' }]);
    expect(mark().speedMoved).toBe(false);
  });

  test.each([
    ['the teams the log gives', undefined, ['dragonpulse', 'thunderbolt']],
    ['the moves of the report', REPORTED_SET, REPORTED_SET],
  ] as [string, string[] | undefined, string[]][])('with %s the bound rules out the moves that act ahead of Floette', async (_name, moves, held) => {
    const scene = await sceneOf(moves);
    const board = scene.battle as unknown as Battle;
    const dragonite = scene.battle.sides[0].active[0]!;
    expect(dragonite.moveSlots.map(slot => slot.id).sort()).toEqual([...held].sort());
    const before = JSON.stringify(board.toJSON());
    const bound = ruledOutMoves(scene.battle, dragonite, mark());
    expect(JSON.stringify(board.toJSON())).toBe(before);
    const p2 = getMainChoice(scene.preUpkeep, 'p2', scene.battle);
    const click = (id: string, index: number) => ({
      p1: `${board.dex.moves.get(id).target === 'self' ? `move ${index}` : `move ${index} 1`}, move 1 1`, p2,
    });
    const acting = firstUnderBoth(board, click, 'p1a', 'p2a');
    expect([...bound.moves].sort()).toEqual(acting);
    expect(bound.switchOut).toBe(true);
    expect(bound.moves.every(id => ['extremespeed', 'protect'].includes(id))).toBe(true);
    if (moves) expect([...bound.moves].sort()).toEqual(['extremespeed', 'protect']);
    else expect(bound.moves).toEqual([]);
  }, 240_000);

  test('the bounds of the turn: the fallen slot gets its bound, the others none, and a turn without a fall none at all', async () => {
    const scene = await sceneOf(REPORTED_SET);
    const turn = parsePlayedActionsDoubles(turnEvents(replay.log, 7));
    expect(playedBoundsOf(scene.battle, turn)).toEqual({ p1: [{ moves: ['extremespeed', 'protect'], switchOut: true }, null] });
    expect(playedBoundsOf(scene.battle, undefined)).toBeUndefined();
    expect(playedBoundsOf(scene.battle, parsePlayedActionsDoubles(['|move|p1a: Dragonite|Dragon Pulse|p2a: Floette']))).toBeUndefined();
  }, 240_000);

  test('a speed proof stands only while no line before the fall moved a speed', async () => {
    const scene = await sceneOf();
    const dragonite = scene.battle.sides[0].active[0]!;
    const floette = scene.battle.sides[1].active[0]!;
    expect(dragonite.getActionSpeed()).toBeLessThan(floette.getActionSpeed());
    for (const speedMoved of [false, true]) {
      expect(ruledOutMoves(scene.battle, dragonite, { ...mark(), speedMoved }).moves).toEqual([]);
    }
  }, 240_000);
});

interface Row {
  name: string;
  scene: string;
  rules: Rules;
  body: { species: string; ability: string; item: string; moves: string[] };
  foe: { species: string; move: string; item?: string };
  grassy?: boolean;
  expected: string[];
}
const GEN9 = RULES.find(entry => entry.generation === 9 && entry !== CHAMPIONS)!;
const ROWS: Row[] = [
  { name: 'Prankster Parting Shot', scene: 'smogtours-gen9ou-671362 turn 9 p2a', rules: GEN9,
    body: { species: 'Grafaiai', ability: 'prankster', item: 'choiceband', moves: ['partingshot', 'lowkick', 'foulplay', 'gunkshot'] },
    foe: { species: 'Iron Valiant', move: 'psyshock' }, expected: ['partingshot'] },
  { name: 'Grassy Glide in Grassy Terrain (Champions)', scene: 'gen9championsou-2691527224 turn 14 p2a', rules: CHAMPIONS,
    body: { species: 'Rillaboom', ability: 'grassysurge', item: 'rockyhelmet', moves: ['grassyglide', 'uturn', 'knockoff', 'swordsdance'] },
    foe: { species: 'Meowscarada', move: 'uturn' }, grassy: true, expected: ['grassyglide'] },
];

function boardOfRow(row: Row, foe = row.foe): Battle {
  const body = { ...mon(row.rules, { species: row.body.species, moves: row.body.moves, gender: 'M' }), ability: row.body.ability, item: row.body.item };
  const other = mon(row.rules, { species: foe.species, moves: [foe.move], gender: 'M' });
  const board = battleOf(row.rules.singles, [body], [other]);
  if (row.grassy) board.field.setTerrain('grassyterrain', board.sides[0].active[0]);
  return board;
}

function markOf(row: Row, board: Battle, extra: string[] = []): FellMark {
  const lines = [`|move|p2a: ${row.foe.species}|${board.dex.moves.get(row.foe.move).name}|p1a: ${row.body.species}`, ...extra, `|faint|p1a: ${row.body.species}`];
  return parsePlayedActions(lines, rules).fell!.p1![0]!;
}

describe.each(ROWS)('singles: $name ($scene)', row => {
  const click = (_id: string, index: number) => ({ p1: `move ${index}`, p2: 'move 1' });

  test('the moves ruled out are the moves that act ahead of the foe under both answers of the dice', () => {
    const board = boardOfRow(row);
    const body = board.sides[0].active[0]!;
    const before = JSON.stringify(board.toJSON());
    const bound = ruledOutMoves(board as unknown as SimBattle, body, markOf(row, board));
    expect(JSON.stringify(board.toJSON())).toBe(before);
    expect([...bound.moves].sort()).toEqual(firstUnderBoth(board, click, 'p1a', 'p2a'));
    expect([...bound.moves].sort()).toEqual(row.expected);
    expect(bound.switchOut).toBe(true);
  });

  test('a line that can move a speed leaves only the bracket proof', () => {
    const board = boardOfRow(row);
    const body = board.sides[0].active[0]!;
    const bound = ruledOutMoves(board as unknown as SimBattle, body, markOf(row, board, [`|-unboost|p2a: ${row.foe.species}|spe|1`]));
    expect([...bound.moves].sort()).toEqual(row.expected);
  });
});

describe('singles: the bounds of the turn', () => {
  test('the side that fell gets one slot, the other side none', () => {
    const row = ROWS[0];
    const board = boardOfRow(row);
    const lines = [`|move|p2a: ${row.foe.species}|Psyshock|p1a: ${row.body.species}`, `|faint|p1a: ${row.body.species}`];
    expect(playedBoundsOf(board as unknown as SimBattle, parsePlayedActions(lines, rules))).toEqual({ p1: [{ moves: ['partingshot'], switchOut: true }] });
  });
});

describe('singles: a body that is faster than the foe and has no priority move', () => {
  const row: Row = { name: 'faster', scene: 'constructed', rules: GEN9,
    body: { species: 'Grafaiai', ability: 'poisontouch', item: 'choiceband', moves: ['lowkick', 'foulplay', 'gunkshot'] },
    foe: { species: 'Snorlax', move: 'bodyslam' }, expected: [] };

  test('every move stands ahead by speed while no line moved one; a speed line takes that proof back', () => {
    const board = boardOfRow(row);
    const body = board.sides[0].active[0]!;
    const sure = ruledOutMoves(board as unknown as SimBattle, body, markOf(row, board));
    expect([...sure.moves].sort()).toEqual(['foulplay', 'gunkshot', 'lowkick']);
    expect([...sure.moves].sort()).toEqual(firstUnderBoth(board, (_id, index) => ({ p1: `move ${index}`, p2: 'move 1' }), 'p1a', 'p2a'));
    expect(ruledOutMoves(board as unknown as SimBattle, body, markOf(row, board, ['|-unboost|p2a: Snorlax|spe|1'])).moves).toEqual([]);
  });
});

describe('the bound abstains when the log\'s own order contradicts the queue', () => {
  test('an earlier action that the queue puts behind a later one means the queue was moved', () => {
    const row = ROWS[0];
    const board = boardOfRow(row);
    const body = board.sides[0].active[0]!;
    const mark: FellMark = {
      before: [{ slot: 'p2a', move: 'Psyshock' }, { slot: 'p2a', move: 'Quick Attack' }], speedMoved: false, activations: [],
    };
    expect(ruledOutMoves(board as unknown as SimBattle, body, mark)).toEqual({ moves: [], switchOut: false });
  });

  test('no earlier action, no proof', () => {
    const row = ROWS[0];
    const board = boardOfRow(row);
    expect(ruledOutMoves(board as unknown as SimBattle, board.sides[0].active[0]!, { before: [], speedMoved: false, activations: [] }))
      .toEqual({ moves: [], switchOut: false });
  });
});

const DOUBLES_GEN9 = GEN9.doubles!;
const CUT_CHOICES = ['move 1 1', 'move 2 1', 'move 3', 'move 4', 'switch 3'];
const CUT_MOVES = ['extremespeed', 'machpunch', 'dragondance', 'protect'];

function cutBoard(trickRoom: boolean): Battle {
  const board = battleOf(DOUBLES_GEN9, [
    mon(GEN9, { species: 'Dragonite', moves: CUT_MOVES, gender: 'M' }),
    mon(GEN9, { species: 'Azumarill', moves: ['aquajet', 'splash'] }),
    mon(GEN9, { species: 'Snorlax', moves: ['splash'], gender: 'M' }),
  ], [mon(GEN9, { species: 'Pikachu', moves: ['splash'] }), mon(GEN9, { species: 'Chansey', moves: ['splash'] })]);
  const foe = board.sides[1];
  foe.active[0]!.hp = 1;
  const lost = foe.active[1]!;
  Object.assign(lost, { hp: 0, fainted: true, status: 'fnt' });
  foe.pokemonLeft = 1;
  if (trickRoom) board.field.addPseudoWeather('trickroom', board.sides[0].active[0]!);
  return board;
}

function turnOf(board: Battle, first: string): string[] {
  const copy = copyOf(board);
  copy.prng = new FixedDice({ chance: true });
  const start = copy.log.length;
  playClicks(copy, { p1: `${first}, move 1 1`, p2: 'move 1, pass' });
  return copy.log.slice(start);
}

describe.each([['plain', false], ['Trick Room', true]] as const)('doubles: the game ends before the slower slot acts, %s (synthetic Doubles OU board)', (_name, trickRoom) => {
  test('the bound of the cut-off slot is the set of choices the simulator plays ahead of the end', () => {
    const board = cutBoard(trickRoom);
    const logs = CUT_CHOICES.map(choice => turnOf(board, choice));
    const acted = logs.map(lines => lines.some(line => /^\|(move|switch)\|p1a:/.test(line)));
    const played = parsePlayedActionsDoubles(logs[2]);
    expect(played.ended?.p1?.map(mark => mark !== null)).toEqual([true, false]);
    const before = JSON.stringify(board.toJSON());
    const bound = playedBoundsOf(board as unknown as SimBattle, played);
    expect(JSON.stringify(board.toJSON())).toBe(before);
    expect(bound?.p1?.[1]).toBeNull();
    expect(bound?.p1?.[0]?.switchOut).toBe(acted[4]);
    expect([...(bound?.p1?.[0]?.moves ?? [])].sort()).toEqual(CUT_MOVES.filter((_, index) => acted[index]).sort());
    expect(acted[1]).toBe(!trickRoom);
    expect(bound?.p2?.[1]).toBeNull();
  });
});

describe('doubles: a switch that the log shows no sign of is ruled out only while a move can have run ahead of it', () => {
  const GEN7 = RULES.find(entry => entry.generation === 7)!;
  const board = (foeMove: string) => battleOf(GEN7.doubles!, [
    mon(GEN7, { species: 'Dragonite', moves: ['dragondance'], gender: 'M' }),
    mon(GEN7, { species: 'Azumarill', moves: ['splash'] }),
    mon(GEN7, { species: 'Snorlax', moves: ['splash'], gender: 'M' }),
  ], [mon(GEN7, { species: 'Tyranitar', moves: [foeMove], gender: 'M' }), mon(GEN7, { species: 'Pikachu', moves: ['splash'] })]);

  test.each([['pursuit', 'switch 3', 'Pursuit', undefined], ['machpunch', 'move 1', undefined, true]] as const)('%s on the slot that falls first: its switch stays possible only under Pursuit', (foeMove, own, caught, ruledOut) => {
    const start = board(foeMove);
    start.sides[0].active[0]!.hp = 1;
    const copy = copyOf(start);
    copy.prng = new FixedDice({ chance: true });
    const mark = copy.log.length;
    playClicks(copy, { p1: `${own}, move 1`, p2: `move 1 1, move 1` });
    const lines = copy.log.slice(mark);
    expect(lines.some(line => line.startsWith('|faint|p1a'))).toBe(true);
    expect(lines.some(line => line.startsWith('|switch|p1a'))).toBe(false);
    const played = parsePlayedActionsDoubles(lines);
    expect(played.p1Slots?.[0]?.caughtBy).toBe(caught);
    expect(playedBoundsOf(start as unknown as SimBattle, played)?.p1?.[0]?.switchOut).toBe(ruledOut);
  });
});

describe('doubles: replay 2682637901 turn 6, the game ends before the first slot acts', () => {
  const replay = JSON.parse(readFileSync(new URL('./fixtures/gen9championsvgc2026regmbbo3-2682637901.json', import.meta.url), 'utf-8')) as ReplayData;

  test('the played row of the cut-off slot is no switch', async () => {
    await loadSimMods(inferReplayFormatId(replay));
    const { snapshots, observations, speedOrders } = parseReplayLogWithObservations(replay.log);
    const { p1Team, p2Team } = buildTeamsFromReplay(replay.log, { observations, speedOrders });
    const format = getBranchSimulatorFormat(replay);
    const runtime = await reconstructBranchRuntime({
      format, p1Team, p2Team, replayLog: replay.log, targetTurn: 6, snapshot: snapshots[5] ?? null,
      playerNames: [replay.players[0], replay.players[1]],
      choiceLocks: buildChoiceLockContext(replay.log, { p1Team, p2Team }, observations),
      bringOnly: replayBringOnly(replay, parseReplayLog(replay.log)) ?? undefined,
      deadlineMs: 120_000,
    });
    const played = parsePlayedActionsDoubles(turnEvents(replay.log, 6));
    const result = searchPosition(serializeLiveBattle(runtime.battleStream.battle!), {
      depth: 1, samples: 1, tera: resolveTeraPreference('auto', inferReplayFormatId(replay), replay.log),
      sleepClause: formatEnforcesSleepClause(format), keepPlayed: played, ruleset: replayRuleset(replay),
    });
    expect(result.playedBounds?.p1?.[0]?.switchOut).toBe(true);
    const analysis = analyzeTurn({
      turn: 6, result, played, playedOutcome: null, scoreBefore: result.score, scoreAfter: null, playedTracking: true,
      actives: { p1: null, p2: null, gen: 9 },
    });
    expect(analysis.p1.played?.choice.split(',')[0]).not.toMatch(/^\s*switch/);
  }, 300_000);
});

describe.each([['VGC', GEN9], ['Champions VGC', CHAMPIONS]] as const)('doubles: a slot that Fake Out held (%s, synthetic board)', (_game, game) => {
  const WHIMSICOTT = ['tailwind', 'moonblast', 'encore', 'protect'];
  const board = () => battleOf(game.doubles!, [
    mon(game, { species: 'Rillaboom', moves: ['fakeout'], gender: 'M' }),
    mon(game, { species: 'Basculegion', moves: ['flipturn'], gender: 'M' }),
  ], [
    { ...mon(game, { species: 'Whimsicott', moves: WHIMSICOTT }), ability: 'prankster' },
    mon(game, { species: 'Sneasler', moves: ['protect'] }),
    mon(game, { species: 'Charizard', moves: ['splash'], gender: 'M' }),
  ]);
  const turnAfter = (start: Battle, own: string): string[] => {
    const copy = copyOf(start);
    copy.prng = new FixedDice({ chance: true });
    const mark = copy.log.length;
    playClicks(copy, { p1: 'move 1 1, move 1 2', p2: `${own}, move 1` });
    return copy.log.slice(mark);
  };
  const clickOf = (start: Battle, id: string, index: number) => `move ${index + 1}${start.dex.moves.get(id).target === 'normal' ? ' 1' : ''}`;

  test('the bound rules out the switch and every move the simulator plays ahead of Fake Out', () => {
    const start = board();
    const held = WHIMSICOTT.filter((id, index) => turnAfter(start, clickOf(start, id, index)).some(line => line.startsWith('|cant|p2a')));
    const lines = turnAfter(start, clickOf(start, 'tailwind', 0));
    const before = JSON.stringify(start.toJSON());
    const bound = playedBoundsOf(start as unknown as SimBattle, parsePlayedActionsDoubles(lines))?.p2?.[0];
    expect(JSON.stringify(start.toJSON())).toBe(before);
    expect(bound?.switchOut).toBe(true);
    expect([...(bound?.moves ?? [])].sort()).toEqual(WHIMSICOTT.filter(id => !held.includes(id)).sort());
    expect(bound?.moves).toEqual(['protect']);
    expect(bound?.gimmick).toEqual({ tera: false, mega: false, ultra: false });
  });

  test('a cant line that names the clicked move keeps only that move', () => {
    const start = board();
    const lines = ['|move|p1a: Rillaboom|Taunt|p2a: Whimsicott', '|cant|p2a: Whimsicott|move: Taunt|Encore', '|move|p2b: Sneasler|Protect|p2b: Sneasler'];
    const bound = playedBoundsOf(start as unknown as SimBattle, parsePlayedActionsDoubles(lines))?.p2?.[0];
    expect([...(bound?.moves ?? [])].sort()).toEqual(['moonblast', 'protect', 'tailwind']);
    expect(bound?.switchOut).toBe(true);
  });
});
