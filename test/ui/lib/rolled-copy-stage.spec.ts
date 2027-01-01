import { beforeEach, describe, expect, test, vi } from 'vitest';
import { getBranchSimulatorFormat, logRules } from '@fulllifegames/replay-core';
import { analyzeTurn, type BiggestRoll } from '@fulllifegames/eval-engine';
import { evalGraph, evalResult } from '../fixtures/eval-result';
import { replayFixture } from '../fixtures/replay';
import { rolledCopyParams } from '../../../src/lib/rolled-copy-stage';
import type { RolledCopyJob, RolledCopyOutcome } from '../../../src/lib/replay-jobs/types';

vi.mock('@fulllifegames/eval-engine', async importOriginal => {
  const engine = await importOriginal<typeof import('@fulllifegames/eval-engine')>();
  return { ...engine, analyzeTurn: vi.fn(engine.analyzeTurn) };
});

const { replayData, snapshots } = replayFixture('singles');
const FORMAT = getBranchSimulatorFormat(replayData);

const roll: BiggestRoll = { turn: 2, side: 'p1', winner: 'p2', amount: 0.3, move: 'Fire Fang', accuracy: 0.95, after: { score: -0.6 } };
const doublesRoll: BiggestRoll = { ...roll, move: 'Precipice Blades', target: 'Koraidon', slot: 0 };
const outcome: RolledCopyOutcome = { serialized: 'copy', stage: 'request', terminal: null };

class FakeClient {
  jobs: RolledCopyJob[] = [];
  disposed = 0;
  answer: RolledCopyOutcome | null | Error = outcome;
  async rolledCopy(job: RolledCopyJob) {
    this.jobs.push(job);
    if (this.answer instanceof Error) throw this.answer;
    return this.answer;
  }
  dispose() {
    this.disposed += 1;
  }
}

let client: FakeClient;
const stageOf = () => rolledCopyParams({
  replayData, snapshots, rules: logRules(replayData.log), setsFingerprint: 'fp1', guessed: { p1: [], p2: [] }, makeClient: () => client,
});

beforeEach(() => {
  client = new FakeClient();
});

describe('the app\'s half of the biggest-roll stage', () => {
  test('the worker gets the replay\'s log, the turn\'s start position and the roll in the report\'s words; singles name no target or slot', async () => {
    const copy = await stageOf().playCopy(roll, 'position-2');
    expect(copy).toEqual(outcome);
    expect(client.jobs).toEqual([{
      format: FORMAT, replayLog: replayData.log, position: 'position-2', turn: 2, roll: { side: 'p2', move: 'Fire Fang' },
    }]);
  });

  test('a doubles click carries its target body and the attacker\'s slot', async () => {
    await stageOf().playCopy(doublesRoll, 'position-2');
    expect(client.jobs[0].roll).toEqual({ side: 'p2', move: 'Precipice Blades', target: 'Koraidon', slot: 0 });
  });

  test('the worker lives for the one call: it ends after an answer, an empty answer and a failure alike', async () => {
    const stage = stageOf();
    await stage.playCopy(roll, 'position-2');
    client.answer = null;
    expect(await stage.playCopy(roll, 'position-2')).toBeNull();
    client.answer = new Error('replay worker crashed');
    await expect(stage.playCopy(roll, 'position-2')).rejects.toThrow('crashed');
    expect(client.disposed).toBe(3);
  });

  test('the copy\'s evaluation is cached beside the turn keys of the replay', () => {
    expect(stageOf().keyFor(2)).toMatch(new RegExp(`^${replayData.id}:2x:fp1`));
    expect(stageOf().keyFor(2)).not.toBe(stageOf().keyFor(3));
  });

  const plainGraph = (kind: 'singles' | 'doubles', turns: number) => {
    const scores = evalGraph(kind).scores.slice(0, turns);
    return {
      scores, results: scores.map(score => evalResult(kind, { score })), turnSettings: scores.map(() => null),
      faintedFractions: scores.map(() => null), played: scores.map(() => null), playedOutcome: scores.map(() => null),
      verified: scores.map(() => null), sensitivity: scores.map(() => null), evalErrors: scores.map(() => null),
      lead: null, replacements: scores.map(() => null), rollFlip: null, notice: null,
    };
  };

  test('the roll is the report\'s: a graph of plain turns names none', () => {
    expect(stageOf().namedRoll(plainGraph('singles', snapshots.length))).toBeNull();
  });

  test.each(['singles', 'doubles'] as const)('%s: the roll is named from analyses that know the guessed moves, as the report\'s are', kind => {
    const fixture = replayFixture(kind);
    const log = `${fixture.replayData.log}\n|win|${fixture.replayData.players[0]}`;
    const { speciesForme: species } = fixture.snapshots[0].p1.pokemon.find(body => body.isActive && body.slot === 0)!;
    vi.mocked(analyzeTurn).mockClear();
    rolledCopyParams({
      replayData: { ...fixture.replayData, log }, snapshots: fixture.snapshots, rules: logRules(log), setsFingerprint: 'fp1',
      guessed: { p1: [{ species, moves: ['protect'] }], p2: [] }, makeClient: () => client,
    }).namedRoll(plainGraph(kind, fixture.snapshots.length));
    expect(vi.mocked(analyzeTurn).mock.calls[0][0]).toMatchObject({ turn: 1, guessedMoves: { p1: [{ slot: 0, species, moves: ['protect'] }], p2: [] } });
  });
});

