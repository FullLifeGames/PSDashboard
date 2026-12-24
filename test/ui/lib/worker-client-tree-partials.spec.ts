import { afterEach, beforeAll, describe, expect, onTestFinished, test, vi } from 'vitest';
import { Battle, Teams } from '@pkmn/sim';
import type { PokemonSet } from '@pkmn/sim';
import { configureSearchBudget, parseSearchBudget, serializeLiveBattle, type EvalResult, type EvalSettings, type EvalWorkerRequest, type EvalWorkerResponse } from '@fulllifegames/eval-engine';
import { EvalWorkerClient } from '../../../src/lib/eval/worker-client';

const posted: EvalWorkerRequest[] = [];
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
  postMessage(request: EvalWorkerRequest) {
    posted.push(request);
    askers.set(request.id, this);
    queueMicrotask(() => { void scope.onmessage?.({ data: request } as MessageEvent<EvalWorkerRequest>); });
  }
  deliver(message: EvalWorkerResponse) {
    queueMicrotask(() => this.onmessage?.({ data: message } as MessageEvent<EvalWorkerResponse>));
  }
  terminate() {}
}

const mon = (species: string, moves: string[]): PokemonSet => ({
  name: species, species, item: '', ability: 'No Ability', moves, nature: 'Hardy', gender: '', level: 50,
  evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
});

function battleOf(formatid: string, p1: PokemonSet[], p2: PokemonSet[]): string {
  const battle = new Battle({
    formatid: formatid as never, seed: '1,2,3,4',
    p1: { name: 'Alpha', team: Teams.pack(p1) },
    p2: { name: 'Beta', team: Teams.pack(p2) },
  });
  if (battle.sides[0].requestState === 'teampreview') {
    battle.choose('p1', 'default');
    battle.choose('p2', 'default');
  }
  return serializeLiveBattle(battle);
}

const BATTLES = {
  doubles: '',
  singles: '',
};

beforeAll(async () => {
  vi.stubGlobal('self', scope);
  await import('../../../src/workers/eval-worker');
  vi.unstubAllGlobals();
  BATTLES.doubles = battleOf(
    'gen9doublescustomgame',
    [mon('Garchomp', ['earthquake', 'dragonclaw']), mon('Rillaboom', ['woodhammer', 'fakeout'])],
    [mon('Heatran', ['magmastorm', 'earthpower']), mon('Gholdengo', ['makeitrain', 'shadowball'])],
  );
  BATTLES.singles = battleOf('gen9customgame', [mon('Garchomp', ['earthquake', 'dragonclaw'])], [mon('Heatran', ['magmastorm', 'earthpower'])]);
});

afterEach(() => {
  posted.length = 0;
  answered.length = 0;
  askers.clear();
  vi.unstubAllGlobals();
});

async function evaluate(serialized: string, onPartial?: (result: EvalResult) => void) {
  // The main thread reads the tree count before the first message stamps the budget: set the lean one on both routes.
  localStorage.setItem('ps-replay-interceptor:search-budget', 'trees=2,iterations=200');
  configureSearchBudget(parseSearchBudget('trees=2,iterations=200'));
  onTestFinished(() => { localStorage.removeItem('ps-replay-interceptor:search-budget'); configureSearchBudget(null); });
  vi.stubGlobal('Worker', RealWorker);
  const client = new EvalWorkerClient();
  const settings: EvalSettings = { depth: 1, samples: 1, mode: 'mcts', tera: false, ruleset: 'standard', prove: false };
  try {
    return await client.evaluate(serialized, settings, onPartial ? { onPartial } : undefined);
  } finally {
    client.dispose();
  }
}

const treeMessages = () => posted.filter((request): request is Extract<EvalWorkerRequest, { type: 'mctstree' }> => request.type === 'mctstree');

describe.each(['doubles', 'singles'] as const)('worker client tree partials (%s)', game => {
  test('a listener makes the pool ask tree 0, and only tree 0, for its interim result', async () => {
    const heard: EvalResult[] = [];
    await evaluate(BATTLES[game], result => heard.push(result));
    const trees = treeMessages();
    expect(trees.map(request => [request.seedOffset, request.partials])).toEqual([[0, true], [1, undefined]]);
    expect(heard.length).toBeGreaterThan(0);
  });

  test('the interim result reaches the listener before the first tree is answered', async () => {
    const heard: EvalResult[] = [];
    await evaluate(BATTLES[game], result => heard.push(result));
    const firstPartial = answered.findIndex(message => message.type === 'partial');
    const firstTree = answered.findIndex(message => message.type === 'mctsTreeResult');
    expect(firstPartial, 'the worker posted an interim result').toBeGreaterThanOrEqual(0);
    expect(firstPartial).toBeLessThan(firstTree);
    expect(heard[0].perSide.p1.length + heard[0].perSide.p2.length).toBeGreaterThan(0);
  });

  test('every message carries the page\'s speed-layer levers, and each request\'s last answer, only that one, the worker\'s report', async () => {
    localStorage.setItem('ps-replay-interceptor:sim-fast', 'clone');
    onTestFinished(() => localStorage.removeItem('ps-replay-interceptor:sim-fast'));
    await evaluate(BATTLES[game], () => undefined);
    expect(treeMessages().length).toBeGreaterThan(0);
    for (const request of posted) expect(request.simFast, request.type).toEqual(['clone']);
    for (const request of posted) {
      const reported = answered.filter(message => message.id === request.id).map(message => message.simFast !== undefined);
      expect(reported, request.type).toEqual([...reported.slice(0, -1).map(() => false), true]);
    }
    expect(answered.some(message => message.type === 'partial')).toBe(true);
  });

  test('without a listener no tree message asks for interim results', async () => {
    await evaluate(BATTLES[game]);
    expect(treeMessages().length).toBeGreaterThan(0);
    expect(treeMessages().every(request => request.partials === undefined)).toBe(true);
    expect(answered.some(message => message.type === 'partial' && posted.find(request => request.id === message.id)?.type === 'mctstree')).toBe(false);
  });
});

describe('the root list of a tree search', () => {
  test('doubles: one worker makes the list before the first tree, and every tree carries it', async () => {
    await evaluate(BATTLES.doubles);
    const types = posted.map(request => request.type);
    expect(types.indexOf('rootlist')).toBeGreaterThanOrEqual(0);
    expect(types.indexOf('rootlist')).toBeLessThan(types.indexOf('mctstree'));
    expect(posted.filter(request => request.type === 'rootlist')).toHaveLength(1);
    const asked = posted.find(request => request.type === 'rootlist')!;
    const made = answered.find(message => message.type === 'rootListResult' && message.id === asked.id) as { list: { p1: string[]; p2: string[] } };
    expect(made.list.p1.length).toBeGreaterThan(0);
    for (const tree of treeMessages()) expect(tree.settings.rootList).toEqual(made.list);
  });

  test('doubles: the sketch of a turn plays no small game, its trees price the game over the pool', async () => {
    configureSearchBudget(parseSearchBudget('trees=2,iterations=200'));
    onTestFinished(() => configureSearchBudget(null));
    vi.stubGlobal('Worker', RealWorker);
    const client = new EvalWorkerClient();
    const settings = { depth: 1, samples: 1, tera: false, ruleset: 'standard', prove: false } as const;
    const draws = () => posted.flatMap(request => (request.type === 'cells' ? request.jobs : [])).filter(job => job.listDraw);
    await client.evaluate(BATTLES.doubles, { ...settings, mode: 'matrix', hintList: true });
    expect(posted.map(request => request.type)).not.toContain('rootpools');
    expect(draws()).toEqual([]);
    await client.evaluate(BATTLES.doubles, { ...settings, mode: 'mcts' });
    expect(posted.filter(request => request.type === 'rootpools')).toHaveLength(1);
    client.dispose();
  });

  test('singles: no worker is asked', async () => {
    await evaluate(BATTLES.singles);
    expect(posted.filter(request => request.type === 'rootlist')).toEqual([]);
    for (const tree of treeMessages()) expect(tree.settings.rootList).toBeUndefined();
  });
});
