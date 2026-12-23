import { describe, expect, test } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import {
  buildTeamsFromReplay, formatEnforcesSleepClause, getBranchSimulatorFormat, inferReplayFormatId, parseReplayLog,
  parseReplayLogWithObservations, replayBringOnly, replayRuleset, sideIndex, toId, type ReplayData,
} from '@fulllifegames/replay-core';
import { buildChoiceLockContext } from '../src/choice-lock';
import { reconstructBranchRuntime } from '../src/branch-engine';
import { loadSimMods } from '../src/forward/sim-mods';
import { serializeLiveBattle } from '../src/serialize';
import { createLocalExecutor, searchPosition } from '../src/search';
import { createRootPosition, positionBattle } from '../src/forward-model';
import { actedLabel, analyzeTurn } from '../src/analysis';
import { allTurnEvents, parsePlayedActionsDoubles, turnEvents } from '../src/played';
import { resolveTeraPreference } from '../src/tera';

const FEEDBACK = new URL('../../../test/e2e-feedback/fixtures/', import.meta.url);
const ENGINE = new URL('./fixtures/', import.meta.url);

type Game = 'Doubles OU' | 'VGC' | 'Champions VGC';
const gameOf = (formatid: string): Game | null =>
  formatid.includes('championsvgc') ? 'Champions VGC' : formatid.includes('vgc') ? 'VGC' : formatid.includes('doublesou') ? 'Doubles OU' : null;

const replays = [FEEDBACK, ENGINE].flatMap(dir => readdirSync(dir).filter(name => name.endsWith('.json')).flatMap(name => {
  const replay = JSON.parse(readFileSync(new URL(name, dir), 'utf-8')) as ReplayData & { formatid?: string };
  const game = gameOf(replay.formatid ?? '');
  return game && /\|gametype\|doubles/.test(replay.log) ? [{ game, replay }] : [];
}));

const ownLine = (line: string, ref: string): boolean =>
  new RegExp(`^\\|(move|switch|drag|cant|faint)\\|${ref}:`).test(line) && !(line.startsWith('|cant|') && line.includes('|[of] '));

function firstLineOf(events: string[], ref: string): string | null {
  const own = events.find(line => ownLine(line, ref));
  return own ? own.split('|')[1] : null;
}

function heldInLog(events: string[], ref: string): boolean {
  const at = events.findIndex(line => ownLine(line, ref));
  const tag = at < 0 ? null : events[at].split('|')[1];
  const acted = events.slice(0, Math.max(at, 0)).some(line => line.startsWith('|cant|') || (line.startsWith('|move|') && !/\|\[from\](?!lockedmove)/.test(line)));
  return tag === 'cant' || tag === 'drag' || (tag === 'switch' && acted);
}

describe('the slots of Doubles OU, VGC and Champions VGC that show no choice, read from the logs of the corpus', () => {
  test.each(['Doubles OU', 'VGC', 'Champions VGC'] as Game[])('%s: every slot that fell before it acted, never came or was held is marked as the log shows it', game => {
    const counts = { fell: 0, ended: 0, held: 0 };
    for (const { replay } of replays.filter(entry => entry.game === game)) {
      allTurnEvents(replay.log).forEach(events => {
        if (!events) return;
        const played = parsePlayedActionsDoubles(events);
        const over = events.some(line => line.startsWith('|win|') || line.startsWith('|tie'));
        for (const side of ['p1', 'p2'] as const) {
          (['a', 'b'] as const).forEach((letter, slot) => {
            const first = firstLineOf(events, `${side}${letter}`);
            const fell = first === 'faint';
            const ended = first === null && over;
            const held = heldInLog(events, `${side}${letter}`);
            expect(played.fell?.[side]?.[slot] != null, `${replay.id} ${side}${letter} fell`).toBe(fell);
            expect(played.ended?.[side]?.[slot] != null, `${replay.id} ${side}${letter} ended`).toBe(ended);
            expect(played.held?.[side]?.[slot] != null, `${replay.id} ${side}${letter} held`).toBe(held);
            counts.fell += fell ? 1 : 0;
            counts.ended += ended ? 1 : 0;
            counts.held += held ? 1 : 0;
          });
        }
      });
    }
    expect(counts.fell).toBeGreaterThan(0);
    expect(counts.ended).toBeGreaterThan(0);
    expect(counts.held).toBeGreaterThan(0);
  });
});

interface SideExpect { side: 'p1' | 'p2'; named: { slot: number; reason: 'fell' | 'ended' }[]; mover?: number }
const SCENES: { game: Game; id: string; turn: number; file: URL; sides: SideExpect[] }[] = [
  {
    game: 'Doubles OU', id: '2663093831 t7: Orthworm fell before it moved, Dragonite used Protect', turn: 7,
    file: new URL('gen9doublesou-2663093831.json', FEEDBACK), sides: [{ side: 'p1', named: [{ slot: 0, reason: 'fell' }], mover: 1 }],
  },
  {
    game: 'VGC', id: '2630685175 t9: a body fell before it moved, High Horsepower came out', turn: 9,
    file: new URL('gen9vgc2026regi-2630685175.json', FEEDBACK), sides: [{ side: 'p1', named: [{ slot: 1, reason: 'fell' }], mover: 0 }],
  },
  {
    game: 'Champions VGC', id: '2682637901 t6: Raichu (alone) fell, the game ended before Volcarona moved', turn: 6,
    file: new URL('gen9championsvgc2026regmbbo3-2682637901.json', ENGINE),
    sides: [{ side: 'p1', named: [{ slot: 0, reason: 'ended' }], mover: 1 }, { side: 'p2', named: [{ slot: 0, reason: 'fell' }] }],
  },
];

const analysed = new Map<string, ReturnType<typeof analysedScene>>();
const sceneOf = (file: URL, turn: number) => {
  const key = `${file.href}:${turn}`;
  if (!analysed.has(key)) analysed.set(key, analysedScene(file, turn));
  return analysed.get(key)!;
};

async function boardAt(file: URL, turn: number) {
  const replay = JSON.parse(readFileSync(file, 'utf-8')) as ReplayData;
  await loadSimMods(inferReplayFormatId(replay));
  const format = getBranchSimulatorFormat(replay);
  const parsed = parseReplayLogWithObservations(replay.log);
  const { snapshots, observations, speedOrders } = parsed;
  const { p1Team, p2Team } = buildTeamsFromReplay(replay.log, { observations, speedOrders });
  const runtime = await reconstructBranchRuntime({
    format, p1Team, p2Team, replayLog: replay.log, targetTurn: turn, snapshot: snapshots[turn - 1] ?? null,
    playerNames: [replay.players[0], replay.players[1]],
    choiceLocks: buildChoiceLockContext(replay.log, { p1Team, p2Team }, observations),
    bringOnly: replayBringOnly(replay, parseReplayLog(replay.log)) ?? undefined,
    deadlineMs: 120_000,
  });
  return { replay, format, serialized: serializeLiveBattle(runtime.battleStream.battle!) };
}

async function analysedScene(file: URL, turn: number) {
  const { replay, format, serialized } = await boardAt(file, turn);
  const played = parsePlayedActionsDoubles(turnEvents(replay.log, turn));
  const result = searchPosition(serialized, {
    depth: 1, samples: 1, tera: resolveTeraPreference('auto', inferReplayFormatId(replay), replay.log),
    sleepClause: formatEnforcesSleepClause(format), keepPlayed: played, ruleset: replayRuleset(replay),
  });
  return analyzeTurn({
    turn, result, played, playedOutcome: null, scoreBefore: result.score, scoreAfter: null, playedTracking: true,
    actives: { p1: null, p2: null, gen: 9 },
  });
}

describe('the searched turn of a slot that showed no choice reads the log on the slot that moved', () => {
  test.each(SCENES)('$game, $id', async ({ turn, file, sides }) => {
    const analysis = await sceneOf(file, turn);

    for (const { side, named, mover } of sides) {
      const record = analysis[side];
      expect(record.noChoiceSlots).toEqual(named);
      expect(record.neverActed).toBeUndefined();
      if (mover === undefined) {
        expect(record.played).toBeNull();
        continue;
      }
      const moved = record.playedSlots![mover]!;
      expect(record.played?.choice.split(',')[mover].trim().split(' ')[1]).toBe(toId(moved.name));
    }
  }, 300_000);
});

// Depth 1 on the replay's own board; the numbers are the grade under the rule, the reference row held at the stand-in.
const GRADES: { game: Game; id: string; scene: number; side: 'p1' | 'p2'; held: number; best: string; regret: number; tier?: string }[] = [
  { game: 'Doubles OU', id: '2663093831 t7 p1: Orthworm fell', scene: 0, side: 'p1', held: 0, best: 'Shed Tail + Scale Shot→Incineroar', regret: 0.149, tier: 'inaccuracy' },
  { game: 'VGC', id: '2630685175 t9 p1: a body fell', scene: 1, side: 'p1', held: 1, best: 'High Horsepower + Tera Starstorm', regret: 0 },
  { game: 'Champions VGC', id: '2682637901 t6 p1: the game ended before Volcarona moved', scene: 2, side: 'p1', held: 0, best: 'Quiver Dance + Aqua Jet', regret: 0 },
];

describe('the grade of a slot that showed no choice reads the slot that moved', () => {
  test.each(GRADES)('$game, $id', async ({ scene, side, held, best, regret, tier }) => {
    const { turn, file } = SCENES[scene];
    const record = (await sceneOf(file, turn))[side];
    const parts = (choice: string | undefined) => choice?.split(',').map(part => part.trim());
    expect(parts(record.best?.choice)?.[held]).toBe(parts(record.played?.choice)?.[held]);
    expect(record.best?.label).toBe(best);
    expect(record.regret).toBeCloseTo(regret, 3);
    expect(record.tier).toBe(tier);
    expect(record.regret).toBeCloseTo(Math.max(0, record.best!.ev - record.played!.ev), 9);
  }, 300_000);
});

describe('the played label of a slot that showed no choice leaves out the stand-in', () => {
  test.each(GRADES)('$game, $id', async ({ scene, side, held }) => {
    const { turn, file } = SCENES[scene];
    const record = (await sceneOf(file, turn))[side];
    const parts = record.played!.label.split(' + ');
    const acted = actedLabel(record.played!.label, record.noChoiceSlots);
    expect(parts).toHaveLength(2);
    expect(acted).toBe(parts[1 - held]);
    expect(acted).toContain(record.playedSlots![1 - held]!.name);
  }, 300_000);
});

const HELD: { game: Game; id: string; turn: number; file: URL; side: 'p1' | 'p2'; slot: number }[] = [
  { game: 'Doubles OU', id: '2663093831 t10 p1: Ting-Lu flinched, Dragonite used Extreme Speed', turn: 10,
    file: new URL('gen9doublesou-2663093831.json', FEEDBACK), side: 'p1', slot: 0 },
  { game: 'VGC', id: '2630685175 t1 p2: Chien-Pao flinched, Dragonite used Extreme Speed', turn: 1,
    file: new URL('gen9vgc2026regi-2630685175.json', FEEDBACK), side: 'p2', slot: 0 },
  { game: 'Champions VGC', id: '2682637901 t3 p1: Corona flinched, Berry Weiss used Aqua Jet', turn: 3,
    file: new URL('gen9championsvgc2026regmbbo3-2682637901.json', ENGINE), side: 'p1', slot: 0 },
];

describe('the searched turn of a flinched slot fills it with a move the turn order allows', () => {
  test.each(HELD)('$game, $id', async ({ turn, file, side, slot }) => {
    const record = (await sceneOf(file, turn))[side];
    expect(record.heldSlots).toEqual([{ slot, reason: 'flinch' }]);
    expect(record.noChoiceSlots).toBeUndefined();
    const fill = record.played!.choice.split(',')[slot].trim().split(' ');
    expect(fill[0]).toBe('move');
    expect(fill.filter(token => ['terastallize', 'mega', 'ultra'].includes(token))).toEqual([]);
    expect(record.played!.choice.split(',')[1 - slot].trim().split(' ')[1]).toBe(toId(record.playedSlots![1 - slot]!.name));
  }, 300_000);
});

const FIRST_TURNS: { game: Game; file: URL }[] = [
  { game: 'Doubles OU', file: new URL('gen9doublesou-2663093831.json', FEEDBACK) },
  { game: 'VGC', file: new URL('gen9vgc2026regi-2630685175.json', FEEDBACK) },
  { game: 'Champions VGC', file: new URL('gen9championsvgc2026regmbbo3-2682637901.json', ENGINE) },
];

const moveIn = (choice: string, slot: number): string | undefined => {
  const [verb, id] = (choice.split(',')[slot] ?? '').trim().split(' ');
  return verb === 'move' ? id : undefined;
};

describe('the turn 1 root of a doubles search lists every move of each active body', () => {
  test.each(FIRST_TURNS)('$game', async ({ file }) => {
    const { replay, format, serialized } = await boardAt(file, 1);
    const info = await createLocalExecutor(serialized, replayRuleset(replay))
      .choices(resolveTeraPreference('auto', inferReplayFormatId(replay), replay.log), undefined, formatEnforcesSleepClause(format));
    const battle = positionBattle(createRootPosition(serialized, replayRuleset(replay)));
    for (const side of ['p1', 'p2'] as const) {
      battle.sides[sideIndex(side)].active.forEach((body, slot) => {
        const standing = new Set(info[side].map(option => moveIn(option.choice, slot)));
        expect(body.moveSlots.map(move => move.id).filter(id => !standing.has(id)), `${side} ${body.name}`).toEqual([]);
      });
    }
  }, 300_000);
});
