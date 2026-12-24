import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { Battle, Teams } from '@pkmn/sim';
import type { PokemonSet } from '@pkmn/sim';
import {
  serializeLiveBattle, type BringMeter, type BringPass, type BringRanking, type BringRankingRequest, type BringReading,
  type EvalResult, type EvalWorkerRequest, type EvalWorkerResponse, type WinPaths, type WinPathsMeter, type WinPathsRequest, type WinStep,
} from '@fulllifegames/eval-engine';
import { EvalWorkerClient } from '../../../src/lib/eval/worker-client';

const workers: FakeWorker[] = [];

class FakeWorker {
  onmessage: ((event: MessageEvent<EvalWorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  posted: EvalWorkerRequest[] = [];
  terminated = false;
  constructor() { workers.push(this); }
  postMessage(request: EvalWorkerRequest) { this.posted.push(request); }
  terminate() { this.terminated = true; }
  say(response: EvalWorkerResponse) { this.onmessage?.({ data: response } as MessageEvent<EvalWorkerResponse>); }
}

const jobWorkers = () => workers.filter(worker => worker.posted.some(request => request.type === 'job'));
const poolWorkers = () => workers.filter(worker => !worker.posted.some(request => request.type === 'job'));

const step = (kind: WinStep['kind'], status: WinStep['status'] = 'found'): WinStep => ({ kind, status, spent: { cells: 3, turns: 5 } });
const reading = (kind: WinStep['kind'], percent: number): { kind: 'winPaths'; meter: WinPathsMeter } => ({ kind: 'winPaths', meter: { step: kind, percent } });
const paths = (steps: WinStep[]): WinPaths => ({ side: 'p2', turn: 23, steps });
const REQUEST: WinPathsRequest = { side: 'p2', turn: 23, first: { p1: 'move scald' }, played: 'move highjumpkick', tera: true };

afterEach(() => {
  workers.length = 0;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the win-paths job in the client', () => {
  test('the message names the job, the position and the rule set; steps arrive one by one; the result closes it', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const client = new EvalWorkerClient();
    const seen: WinStep[] = [];
    const run = client.winPaths('{"position":1}', REQUEST, 'champions', { onStep: item => seen.push(item) });
    const worker = jobWorkers()[0];
    const message = worker.posted.find(request => request.type === 'job')!;
    expect(message).toMatchObject({ type: 'job', serializedBattle: '{"position":1}', ruleset: 'champions', job: { kind: 'winPaths', request: REQUEST } });
    const id = message.id;
    worker.say({ type: 'jobStep', id, step: { kind: 'winPaths', step: step('stronger') } });
    expect(seen.map(item => item.kind)).toEqual(['stronger']);
    worker.say({ type: 'jobStep', id, step: { kind: 'winPaths', step: step('luck', 'none') } });
    expect(seen.map(item => item.kind)).toEqual(['stronger', 'luck']);
    const all = paths([step('stronger'), step('luck', 'none'), step('mistake', 'none')]);
    worker.say({ type: 'jobResult', id, result: { kind: 'winPaths', paths: all } });
    await expect(run).resolves.toEqual(all);
    client.dispose();
  });

  test('readings of the running step reach onMeter in order and settle nothing; the result still closes the job', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const client = new EvalWorkerClient();
    const readings: WinPathsMeter[] = [];
    const run = client.winPaths('{"position":1}', REQUEST, 'standard', { onMeter: item => readings.push(item) });
    const worker = jobWorkers()[0];
    const id = worker.posted[0].id;
    worker.say({ type: 'jobMeter', id, meter: reading('stronger', 0) });
    worker.say({ type: 'jobMeter', id, meter: reading('stronger', 41) });
    worker.say({ type: 'jobStep', id, step: { kind: 'winPaths', step: step('stronger') } });
    worker.say({ type: 'jobMeter', id, meter: reading('luck', 0) });
    expect(readings).toEqual([{ step: 'stronger', percent: 0 }, { step: 'stronger', percent: 41 }, { step: 'luck', percent: 0 }]);
    expect(worker.terminated, 'a reading does not end the job').toBe(false);
    const all = paths([step('stronger'), step('luck', 'none'), step('mistake', 'none')]);
    worker.say({ type: 'jobResult', id, result: { kind: 'winPaths', paths: all } });
    await expect(run).resolves.toEqual(all);
    client.dispose();
  });

  test('a reading that comes after a cancel is dropped', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const client = new EvalWorkerClient();
    const readings: WinPathsMeter[] = [];
    const controller = new AbortController();
    const run = client.winPaths('{"position":1}', REQUEST, 'standard', { onMeter: item => readings.push(item), signal: controller.signal });
    const failed = expect(run).rejects.toThrow('cancelled');
    const job = jobWorkers()[0];
    job.say({ type: 'jobMeter', id: job.posted[0].id, meter: reading('stronger', 12) });
    controller.abort();
    await failed;
    job.say({ type: 'jobMeter', id: job.posted[0].id, meter: reading('stronger', 30) });
    expect(readings).toEqual([{ step: 'stronger', percent: 12 }]);
    client.dispose();
  });

  test('it runs on a worker of its own: the sweep keeps its pending search, a cancel of the sweep leaves the job', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const client = new EvalWorkerClient();
    const pair = client.evalPair('{"position":1}', 'move a', 'move b', { depth: 1, samples: 1, tera: false, ruleset: 'standard' });
    pair.catch(() => undefined);
    const pool = poolWorkers();
    expect(pool.some(worker => worker.posted.some(request => request.type === 'cells'))).toBe(true);
    const run = client.winPaths('{"position":1}', REQUEST, 'standard');
    run.catch(() => undefined);
    const job = jobWorkers();
    expect(job).toHaveLength(1);
    expect(pool).not.toContain(job[0]);
    client.cancel();
    expect(pool.filter(worker => worker.posted.length > 0).every(worker => worker.terminated)).toBe(true);
    expect(job[0].terminated).toBe(false);
    await expect(pair).rejects.toThrow('cancelled');
    const id = job[0].posted[0].id;
    job[0].say({ type: 'jobResult', id, result: { kind: 'winPaths', paths: paths([step('stronger')]) } });
    await expect(run).resolves.toMatchObject({ turn: 23 });
    client.dispose();
  });

  test('a cancel ends the job alone: its promise rejects, the sweep keeps its pending search, a late step is dropped', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const client = new EvalWorkerClient();
    const pair = client.evalPair('{"position":1}', 'move a', 'move b', { depth: 1, samples: 1, tera: false, ruleset: 'standard' });
    const settled = vi.fn();
    pair.then(settled, settled);
    const seen: WinStep[] = [];
    const controller = new AbortController();
    const run = client.winPaths('{"position":1}', REQUEST, 'standard', { onStep: item => seen.push(item), signal: controller.signal });
    const failed = expect(run).rejects.toThrow('cancelled');
    const job = jobWorkers()[0];
    job.say({ type: 'jobStep', id: job.posted[0].id, step: { kind: 'winPaths', step: step('stronger') } });
    controller.abort();
    await failed;
    expect(job.terminated).toBe(true);
    expect(seen.map(item => item.kind)).toEqual(['stronger']);
    job.say({ type: 'jobStep', id: job.posted[0].id, step: { kind: 'winPaths', step: step('luck') } });
    expect(seen).toHaveLength(1);
    await Promise.resolve();
    expect(poolWorkers().some(worker => worker.terminated)).toBe(false);
    expect(settled).not.toHaveBeenCalled();
    client.dispose();
  });

  test('a signal that is aborted already starts no worker', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const client = new EvalWorkerClient();
    const controller = new AbortController();
    controller.abort();
    await expect(client.winPaths('{"position":1}', REQUEST, 'standard', { signal: controller.signal })).rejects.toThrow('cancelled');
    expect(workers).toHaveLength(0);
  });

  test('a worker that answers an error rejects the job and the next job starts a fresh worker', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const client = new EvalWorkerClient();
    const run = client.winPaths('{"position":1}', REQUEST, 'standard');
    const failed = expect(run).rejects.toThrow('the position cannot be revived');
    const job = jobWorkers()[0];
    job.say({ type: 'error', id: job.posted[0].id, message: 'the position cannot be revived' });
    await failed;
    expect(job.terminated).toBe(true);
    client.winPaths('{"position":1}', REQUEST, 'standard').catch(() => undefined);
    expect(jobWorkers()).toHaveLength(2);
    client.dispose();
  });

  test('the sweep\'s own calls post no job message: only winPaths starts one', () => {
    vi.stubGlobal('Worker', FakeWorker);
    const client = new EvalWorkerClient();
    client.evalPair('{"position":1}', 'move a', 'move b', { depth: 1, samples: 1, tera: false, ruleset: 'standard' }).catch(() => undefined);
    client.cancel();
    const everything = workers.flatMap(worker => worker.posted.map(request => request.type));
    expect(everything.length).toBeGreaterThan(0);
    expect(everything).not.toContain('job');
    client.dispose();
  });

  test('a finished job is kept: the second open answers from the memo, step by step, with no message', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const client = new EvalWorkerClient();
    const run = client.winPaths('{"position":1}', REQUEST, 'standard');
    const job = jobWorkers()[0];
    const all = paths([step('stronger'), step('luck'), step('mistake', 'none')]);
    job.say({ type: 'jobResult', id: job.posted[0].id, result: { kind: 'winPaths', paths: all } });
    await run;
    const seen: WinStep[] = [];
    const readings: WinPathsMeter[] = [];
    await expect(client.winPaths('{"position":1}', { ...REQUEST }, 'standard', { onStep: item => seen.push(item), onMeter: item => readings.push(item) })).resolves.toEqual(all);
    expect(seen).toEqual(all.steps);
    expect(readings, 'a kept answer replays its steps and sends no reading').toEqual([]);
    expect(jobWorkers()).toHaveLength(1);
    client.winPaths('{"position":2}', REQUEST, 'standard').catch(() => undefined);
    client.winPaths('{"position":1}', REQUEST, 'vgc').catch(() => undefined);
    client.winPaths('{"position":1}', { ...REQUEST, side: 'p1' }, 'standard').catch(() => undefined);
    expect(jobWorkers()).toHaveLength(4);
    client.dispose();
  });

  test('a cancelled or failed job is not kept', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const client = new EvalWorkerClient();
    const controller = new AbortController();
    const first = client.winPaths('{"position":1}', REQUEST, 'standard', { signal: controller.signal });
    first.catch(() => undefined);
    controller.abort();
    client.winPaths('{"position":1}', REQUEST, 'standard').catch(() => undefined);
    expect(jobWorkers()).toHaveLength(2);
    client.dispose();
  });

  test('dispose ends the job worker too', () => {
    vi.stubGlobal('Worker', FakeWorker);
    const client = new EvalWorkerClient();
    client.winPaths('{"position":1}', REQUEST, 'standard').catch(() => undefined);
    client.dispose();
    expect(jobWorkers()[0].terminated).toBe(true);
  });
});

const answered: EvalWorkerResponse[] = [];
const askers = new Map<number, RealWorker>();
const scope = {
  onmessage: null as ((event: MessageEvent<EvalWorkerRequest>) => Promise<void>) | null,
  postMessage: (message: EvalWorkerResponse) => {
    answered.push(message);
    askers.get(message.id)?.deliver(message);
  },
};
class RealWorker {
  onmessage: ((event: MessageEvent<EvalWorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  protected drop = false;
  postMessage(request: EvalWorkerRequest) {
    askers.set(request.id, this);
    const sent = this.drop && request.type === 'job' ? { ...request, ruleset: undefined } : request;
    queueMicrotask(() => { void scope.onmessage?.({ data: sent } as MessageEvent<EvalWorkerRequest>); });
  }
  deliver(message: EvalWorkerResponse) { queueMicrotask(() => this.onmessage?.({ data: message } as MessageEvent<EvalWorkerResponse>)); }
  terminate() {}
}

const mon = (species: string, moves: string[]): PokemonSet => ({
  name: species, species, item: '', ability: 'No Ability', moves, nature: 'Hardy', gender: '', level: 50,
  evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
});

describe('the win-paths job through the worker module', () => {
  let serialized = '';
  beforeAll(async () => {
    vi.stubGlobal('self', scope);
    await import('../../../src/workers/eval-worker');
    vi.unstubAllGlobals();
    const battle = new Battle({
      formatid: 'gen9customgame' as never, seed: '1,2,3,4',
      p1: { name: 'Alpha', team: Teams.pack([mon('Garchomp', ['earthquake', 'dragonclaw'])]) },
      p2: { name: 'Beta', team: Teams.pack([mon('Heatran', ['magmastorm', 'earthpower'])]) },
    });
    if (battle.sides[0].requestState === 'teampreview') { battle.choose('p1', 'team 1'); battle.choose('p2', 'team 1'); }
    battle.sides[0].pokemon[0].hp = 1;
    battle.sides[1].pokemon[0].hp = 1;
    serialized = serializeLiveBattle(battle);
  });

  test('the steps come in the ruled order, each as its own message, and the result holds them all', async () => {
    answered.length = 0;
    vi.stubGlobal('Worker', RealWorker);
    const client = new EvalWorkerClient();
    const seen: string[] = [];
    const readings: WinPathsMeter[] = [];
    try {
      const result = await client.winPaths(serialized, { side: 'p1', budget: { cells: 40, turns: 60 } }, 'standard', { onStep: item => seen.push(`${item.kind} ${item.status}`), onMeter: item => readings.push(item) });
      expect(result.steps.map(item => item.kind)).toEqual(['stronger', 'luck', 'mistake']);
      expect(result.steps[2]).toMatchObject({ kind: 'mistake' });
      expect(['found', 'none', 'stopped']).toContain(result.steps[2].status);
      expect(seen).toHaveLength(3);
      expect(answered.map(message => message.type).filter(type => type !== 'jobMeter')).toEqual(['jobStep', 'jobStep', 'jobStep', 'jobResult']);
      const order = answered.filter(message => message.type === 'jobMeter' || message.type === 'jobStep');
      const kinds = ['stronger', 'luck', 'mistake'];
      let at = 0;
      for (const kind of kinds) {
        const end = order.findIndex((message, index) => index >= at && message.type === 'jobStep');
        const own = order.slice(at, end);
        expect(own.length, `${kind}: readings come before the step`).toBeGreaterThan(0);
        expect(own.every(message => message.type === 'jobMeter' && message.meter.meter.step === kind)).toBe(true);
        expect(own[0].type === 'jobMeter' && own[0].meter.meter.percent, `${kind}: the first reading is 0`).toBe(0);
        at = end + 1;
      }
      expect(readings.length).toBe(answered.filter(message => message.type === 'jobMeter').length);
    } finally {
      client.dispose();
    }
  });

  test('a job message without a rule set is refused by the worker', async () => {
    answered.length = 0;
    vi.stubGlobal('Worker', class extends RealWorker { drop = true; });
    const client = new EvalWorkerClient();
    try {
      await expect(client.winPaths(serialized, { side: 'p1' }, 'standard')).rejects.toThrow(/rule set/);
    } finally {
      client.dispose();
    }
  });
});

describe('the bring-ranking job in the client', () => {
  const SETS = 6;
  const request = (extra: Partial<BringRankingRequest> = {}): BringRankingRequest => ({
    side: 'p1', count: 2, format: 'gen9vgc2025regg',
    teams: { p1: Array.from({ length: 4 }, () => ({}) as PokemonSet), p2: Array.from({ length: 2 }, () => ({}) as PokemonSet) },
    foe: [{ list: ['A', 'B'], guessed: 0, weight: 1 }], always: [2], tera: false, sleepClause: false, ...extra,
  });
  const bringReading = (set: number, pass: BringPass): BringReading =>
    ({ set, pass, bodies: [`m${set}`], value: pass === 'first' ? set / 10 : (set % 3) / 10, ...(pass === 'played' ? { lead: [`m${set}`], close: [] } : {}) });
  const shareOf = (worker: FakeWorker) => (worker.posted.find(message => message.type === 'job') as Extract<EvalWorkerRequest, { type: 'job' }>);
  const bringWorkers = () => jobWorkers().filter(worker => shareOf(worker).job.kind === 'bringRanking');

  async function answerPass(pass: BringPass, answered: Set<FakeWorker>, expectCount?: number): Promise<number[][]> {
    await vi.waitFor(() => expect(bringWorkers().filter(worker => !answered.has(worker)).length).toBeGreaterThan(0));
    const fresh = bringWorkers().filter(worker => !answered.has(worker));
    if (expectCount !== undefined) expect(fresh).toHaveLength(expectCount);
    const shares: number[][] = [];
    for (const worker of fresh) {
      const { id, job } = shareOf(worker);
      if (job.kind !== 'bringRanking') throw new Error('not a bring job');
      expect(job.share.pass).toBe(pass);
      shares.push(job.share.sets);
      answered.add(worker);
      worker.say({ type: 'jobResult', id, result: { kind: 'bringRanking', readings: job.share.sets.map(set => bringReading(set, pass)) } });
    }
    return shares;
  }

  const cores = (count: number) => vi.spyOn(navigator, 'hardwareConcurrency', 'get').mockReturnValue(count);

  test('the sets of a pass are split over min(2, pool) workers of their own, each message names the share and sends no position', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    cores(12);
    const client = new EvalWorkerClient();
    const run = client.bringRanking(request(), 'vgc');
    const answered = new Set<FakeWorker>();
    const first = await answerPass('first', answered, 2);
    expect(first.flat().sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(shareOf(bringWorkers()[0])).toMatchObject({ serializedBattle: '', ruleset: 'vgc', job: { kind: 'bringRanking', request: request() } });
    await answerPass('played', answered);
    const ranking = await run;
    expect(ranking.sets).toHaveLength(SETS);
    expect(poolWorkers().filter(worker => worker.posted.length > 0)).toHaveLength(0);
    client.dispose();
  });

  test('with the Turn 0 result the brought set is not played again: its row reads that result', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    cores(12);
    const client = new EvalWorkerClient();
    const row = { choice: 'team 12', label: 'Lead m2', worstCase: 0.1, expected: 0.3, ev: 0.3, punishedBy: null };
    const leads: EvalResult = { score: 0.3, gameValue: 0.3, interval: 0, depthCompleted: 2, leadsPlayed: true, perSide: { p1: [row], p2: [] } };
    const run = client.bringRanking(request(), 'vgc', { leads });
    const answered = new Set<FakeWorker>();
    await answerPass('first', answered);
    expect((await answerPass('played', answered)).flat().sort((a, b) => a - b)).toEqual([0, 1, 3, 4, 5]);
    expect((await run).sets.find(set => set.set === 2)).toEqual({ set: 2, bodies: ['m2'], first: 0.2, value: 0.3, lead: ['m2'], close: [] });
    client.dispose();
  });

  test('the result is the same for one worker and for two', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const results: BringRanking[] = [];
    for (const count of [2, 12]) {
      vi.restoreAllMocks();
      cores(count);
      workers.length = 0;
      const client = new EvalWorkerClient();
      const run = client.bringRanking(request(), 'vgc');
      const answered = new Set<FakeWorker>();
      await answerPass('first', answered);
      await answerPass('played', answered);
      results.push(await run);
      client.dispose();
    }
    expect(results[0]).toEqual(results[1]);
  });

  test('a one-core pool still reads: one worker holds every set', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    cores(1);
    const client = new EvalWorkerClient();
    const run = client.bringRanking(request(), 'vgc');
    const answered = new Set<FakeWorker>();
    expect(await answerPass('first', answered, 1)).toEqual([[0, 1, 2, 3, 4, 5]]);
    await answerPass('played', answered);
    await run;
    client.dispose();
  });

  test('the meter adds the cells of the shares of one pass', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    cores(12);
    const client = new EvalWorkerClient();
    const meters: BringMeter[] = [];
    const run = client.bringRanking(request(), 'vgc', { onMeter: meter => meters.push(meter) });
    await vi.waitFor(() => expect(bringWorkers()).toHaveLength(2));
    const [a, b] = bringWorkers();
    a.say({ type: 'jobMeter', id: shareOf(a).id, meter: { kind: 'bringRanking', meter: { pass: 'first', done: 0, total: 100 } } });
    expect(meters, 'nothing shows before every share reported its total').toEqual([]);
    for (const worker of bringWorkers().slice(1)) worker.say({ type: 'jobMeter', id: shareOf(worker).id, meter: { kind: 'bringRanking', meter: { pass: 'first', done: 0, total: 50 } } });
    expect(meters.at(-1)).toEqual({ pass: 'first', done: 0, total: 150 });
    b.say({ type: 'jobMeter', id: shareOf(b).id, meter: { kind: 'bringRanking', meter: { pass: 'first', done: 30, total: 50 } } });
    a.say({ type: 'jobMeter', id: shareOf(a).id, meter: { kind: 'bringRanking', meter: { pass: 'first', done: 10, total: 100 } } });
    expect(meters.at(-1)).toEqual({ pass: 'first', done: 40, total: 150 });
    run.catch(() => undefined);
    client.dispose();
  });

  test('the played pass opens with a meter that counts the sets it reads beyond the best of the first pass', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    cores(12);
    const client = new EvalWorkerClient();
    const meters: BringMeter[] = [];
    const six = Array.from({ length: 6 }, () => ({}) as PokemonSet);
    const run = client.bringRanking(request({ teams: { p1: six, p2: six } }), 'vgc', { onMeter: meter => meters.push(meter) });
    const answered = new Set<FakeWorker>();
    await answerPass('first', answered);
    await vi.waitFor(() => expect(meters.at(-1)).toMatchObject({ pass: 'played', done: 0, total: 0 }));
    expect(meters.at(-1)).toMatchObject({ beyondBest: 1 });
    run.catch(() => undefined);
    client.dispose();
  });

  test('turn 1 streams set by set: the rows stand in the first reading\'s order after the first pass, and each played set fills its row', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    cores(12);
    const client = new EvalWorkerClient();
    const partials: BringRanking[] = [];
    const run = client.bringRanking(request(), 'vgc', { onPartial: ranking => partials.push(ranking) });
    const answered = new Set<FakeWorker>();
    await answerPass('first', answered);
    await vi.waitFor(() => expect(bringWorkers().length).toBeGreaterThan(2));
    expect(partials).toHaveLength(1);
    expect(partials[0]).toMatchObject({ playing: SETS, sets: [5, 4, 3, 2, 1, 0].map(set => ({ set, first: set / 10 })) });
    expect(partials[0].sets.every(row => row.value === undefined)).toBe(true);
    const played = bringWorkers().filter(worker => !answered.has(worker));
    expect(played.map(worker => { const { job } = shareOf(worker); return job.kind === 'bringRanking' ? job.share.sets : []; })).toEqual([[5, 3, 1], [4, 2, 0]]);
    const second = played[1];
    second.say({ type: 'jobStep', id: shareOf(second).id, step: { kind: 'bringRanking', step: bringReading(4, 'played') } });
    expect(partials).toHaveLength(2);
    expect(partials[1].sets.map(row => row.set)).toEqual([5, 4, 3, 2, 1, 0]);
    expect(partials[1].sets[1]).toMatchObject({ set: 4, first: 0.4, value: 0.1, lead: ['m4'] });
    expect(partials[1].sets.filter(row => row.value !== undefined)).toHaveLength(1);
    await answerPass('played', answered);
    expect((await run).playing).toBeUndefined();
    client.dispose();
  });

  test('a stopped list keeps the sets it finished: the next run of the same request reads only the missing ones and shows the played rows at once', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    cores(12);
    const client = new EvalWorkerClient();
    const stopped = new AbortController();
    const firstRun = client.bringRanking(request(), 'vgc', { signal: stopped.signal });
    const lost = expect(firstRun).rejects.toThrow('cancelled');
    const answered = new Set<FakeWorker>();
    await answerPass('first', answered);
    await vi.waitFor(() => expect(bringWorkers().length).toBeGreaterThan(2));
    const [one, two] = bringWorkers().filter(worker => !answered.has(worker));
    one.say({ type: 'jobStep', id: shareOf(one).id, step: { kind: 'bringRanking', step: bringReading(5, 'played') } });
    two.say({ type: 'jobStep', id: shareOf(two).id, step: { kind: 'bringRanking', step: bringReading(4, 'played') } });
    stopped.abort();
    await lost;
    const before = bringWorkers().length;
    const partials: BringRanking[] = [];
    const again = client.bringRanking(request(), 'vgc', { onPartial: ranking => partials.push(ranking) });
    await vi.waitFor(() => expect(bringWorkers().length).toBeGreaterThan(before));
    const fresh = bringWorkers().slice(before);
    expect(fresh.map(worker => { const { job } = shareOf(worker); return job.kind === 'bringRanking' ? [job.share.pass, job.share.sets] : []; })).toEqual([['played', [3, 1]], ['played', [2, 0]]]);
    expect(partials.at(-1)?.sets.filter(row => row.value !== undefined).map(row => row.set)).toEqual([5, 4]);
    await answerPass('played', new Set(bringWorkers().slice(0, before)));
    const ranking = await again;
    expect(ranking.sets.map(row => row.set).sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(ranking.sets.every(row => row.value !== undefined)).toBe(true);
    client.dispose();
  });

  test('an abort ends every worker of the job and rejects; a sweep cancel leaves them', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    cores(12);
    const client = new EvalWorkerClient();
    const pair = client.evalPair('{"position":1}', 'move a', 'move b', { depth: 1, samples: 1, tera: false, ruleset: 'standard' });
    pair.catch(() => undefined);
    const controller = new AbortController();
    const run = client.bringRanking(request(), 'vgc', { signal: controller.signal });
    const failed = expect(run).rejects.toThrow('cancelled');
    await vi.waitFor(() => expect(bringWorkers()).toHaveLength(2));
    client.cancel();
    expect(bringWorkers().some(worker => worker.terminated)).toBe(false);
    controller.abort();
    await failed;
    expect(bringWorkers().every(worker => worker.terminated)).toBe(true);
    client.dispose();
  });

  test('a worker that fails ends the others and rejects with its message', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    cores(12);
    const client = new EvalWorkerClient();
    const run = client.bringRanking(request(), 'vgc');
    const failed = expect(run).rejects.toThrow('bring list: the opponent\'s list names no set of its team');
    await vi.waitFor(() => expect(bringWorkers()).toHaveLength(2));
    const [first] = bringWorkers();
    first.say({ type: 'error', id: shareOf(first).id, message: 'bring list: the opponent\'s list names no set of its team' });
    await failed;
    expect(bringWorkers().every(worker => worker.terminated)).toBe(true);
    client.dispose();
  });

  test('a signal that is aborted already starts no worker', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const client = new EvalWorkerClient();
    const controller = new AbortController();
    controller.abort();
    await expect(client.bringRanking(request(), 'vgc', { signal: controller.signal })).rejects.toThrow('cancelled');
    expect(workers).toHaveLength(0);
  });

  test('a finished list is kept per request and rule set; another request starts workers again', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    cores(2);
    const client = new EvalWorkerClient();
    const run = client.bringRanking(request(), 'vgc');
    const answered = new Set<FakeWorker>();
    await answerPass('first', answered);
    await answerPass('played', answered);
    const ranking = await run;
    const count = workers.length;
    await expect(client.bringRanking(request(), 'vgc')).resolves.toEqual(ranking);
    expect(workers).toHaveLength(count);
    client.bringRanking(request({ always: [3] }), 'vgc').catch(() => undefined);
    client.bringRanking(request(), 'champions').catch(() => undefined);
    await vi.waitFor(() => expect(workers.length).toBeGreaterThan(count));
    client.dispose();
  });
});
