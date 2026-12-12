import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { logRules } from '@fulllifegames/replay-core';
import {
  configureSearchBudget, createLocalTreeExecutor, parsePlayedActionsDoubles, parseSearchBudget, searchPosition, searchTreesOrchestrated,
} from '@fulllifegames/eval-engine';
import { bankKeepPlayed, bankSampleCount, bankSearch, bankSettings } from './bank-search';

const fixture = (name: string) =>
  (JSON.parse(readFileSync(`packages/eval-engine/test/fixtures/positions/${name}.json`, 'utf-8')) as { serialized: string }).serialized;

const references = new Map<string, ReturnType<typeof searchPosition>>();
const singlesReference = (depth: number, samples: number) => {
  const key = `${depth}|${samples}`;
  if (!references.has(key)) references.set(key, searchPosition(fixture('gen9ou-2658658993-t2'), { depth, samples, tera: false }));
  return references.get(key)!;
};

test('auto: below the threshold the bank runs the sync matrix search', async () => {
  const serialized = fixture('gen9ou-2658658993-t2');
  configureSearchBudget(parseSearchBudget('tree-from=0.25,early-samples=1'));
  try {
    const result = await bankSearch({ serialized, faintedFraction: 0, depth: 1, samples: 1, mode: 'auto', settings: { tera: false } });
    expect(result).toEqual(singlesReference(1, 1));
  } finally {
    configureSearchBudget(null);
  }
});

test('auto: at the threshold the bank runs the app tree search', { timeout: 600_000 }, async () => {
  const serialized = fixture('smogtours-gen9ou-749828-t23');
  const result = await bankSearch({ serialized, faintedFraction: 0.5, depth: 1, samples: 1, mode: 'auto', settings: { tera: false } });
  expect(result).toEqual(await searchTreesOrchestrated(createLocalTreeExecutor(serialized), { depth: 1, samples: 1, mode: 'mcts', tera: false }));
});

const header = (format: string) => `|gametype|singles\n|gen|9\n|tier|[Gen 9] ${format}\n|player|p1|A|\n|player|p2|B|\n`;

test('Tera like the app: no click -> none, ladder click -> everyone, draft click -> only the species that clicked', async () => {
  const noClick = header('OU') + '|switch|p1a: Chomp|Garchomp, M|100/100\n';
  const click = noClick + '|-terastallize|p1a: Chomp|Fire\n';
  expect((await bankSettings({ id: 'gen9ou-1', formatid: 'gen9ou', log: noClick })).tera).toBe(false);
  expect((await bankSettings({ id: 'gen9ou-2', formatid: 'gen9ou', log: click })).tera).toBe(true);
  expect((await bankSettings({ id: 'gen9draft-3', formatid: 'gen9draft', log: click })).tera).toEqual({ p1: ['Garchomp'], p2: [] });
});

const doublesLog = '|gametype|doubles\n|gen|9';

test('rule set like the app: Champions, VGC outside Champions, every other format standard', async () => {
  const settings = (formatid: string, log = doublesLog) => bankSettings({ id: `${formatid}-1`, formatid, log });
  expect((await settings('gen9championsvgc2026regmabo3')).ruleset).toBe('champions');
  expect((await settings('gen9vgc2026regi')).ruleset).toBe('vgc');
  expect((await settings('gen9doublesou')).ruleset).toBe('standard');
});

test.each([
  ['Champions VGC Reg M-B', 'gen9championsvgc2026regmbbo3', doublesLog],
  ['Champions OU', 'gen9championsou', '|gametype|singles\n|gen|9'],
])('%s: the bank settings load the Champions mods before the resolver reads the format', async (_name, formatid, log) => {
  const settings = await bankSettings({ id: `${formatid}-1`, formatid, log });
  expect(settings.ruleset).toBe('champions');
  expect(settings.sleepClause).toBeTypeOf('boolean');
});

test('played combo like the app sweep: the log of snapshot[turn], kept when a slot or a singles action was played', () => {
  const doublesTurn = ['|move|p1a: Pelipper|Hurricane|p2a: Wall', '|move|p2a: Wall|Protect|p2a: Wall', '|turn|3'];
  const kept = bankKeepPlayed([undefined, undefined, doublesTurn], 2, true, logRules(''));
  expect(kept?.p1Slots?.[0]).toMatchObject({ kind: 'move' });
  expect(bankKeepPlayed([undefined, undefined, ['|turn|3']], 2, true, logRules(''))).toEqual(parsePlayedActionsDoubles(['|turn|3']));
  const singles = bankKeepPlayed([undefined, undefined, ['|move|p1a: Chomp|Earthquake|p2a: Rotom', '|turn|3']], 2, false, logRules(''));
  expect(singles?.p1).toMatchObject({ kind: 'move' });
  expect(singles?.p1Slots).toBeUndefined();
  expect(bankKeepPlayed([undefined, undefined, ['|turn|3']], 2, false, logRules(''))).toBeUndefined();
  expect(bankKeepPlayed([], 5, false, logRules(''))).toBeUndefined();
});

test('auto reads the budget: early depth and the tree threshold', { timeout: 600_000 }, async () => {
  const serialized = fixture('gen9ou-2658658993-t2');
  configureSearchBudget(parseSearchBudget('tree-from=0.25,early-depth=2,early-samples=1'));
  try {
    const result = await bankSearch({ serialized, faintedFraction: 0, depth: 1, samples: 1, mode: 'auto', settings: { tera: false } });
    expect(result).toEqual(singlesReference(2, 1));
  } finally {
    configureSearchBudget(null);
  }
});

test('auto at the default: an early singles position runs the matrix with three draws', async () => {
  const serialized = fixture('gen9ou-2658658993-t2');
  const result = await bankSearch({ serialized, faintedFraction: 0, depth: 1, samples: 1, mode: 'auto', settings: { tera: false } });
  expect(result).toEqual(singlesReference(1, 3));
});

test('auto reads the game type off the position: each game type follows its own split', { timeout: 600_000 }, async () => {
  configureSearchBudget(parseSearchBudget('singles-tree-from=0.25,singles-early-samples=1,doubles-tree-from=0,trees=1,iterations=50'));
  const answers = process.env.EVAL_DOUBLES_ANSWERS;
  try {
    const singles = fixture('gen9ou-2658658993-t2');
    expect(await bankSearch({ serialized: singles, faintedFraction: 0, depth: 1, samples: 1, mode: 'auto', settings: { tera: false } }))
      .toEqual(singlesReference(1, 1));
    const doubles = fixture('gen9doublesou-2660802611-t2');
    process.env.EVAL_DOUBLES_ANSWERS = 'off';
    expect(await bankSearch({ serialized: doubles, faintedFraction: 0, depth: 1, samples: 1, mode: 'auto', settings: { tera: false, prove: false } }))
      .toEqual(await searchTreesOrchestrated(createLocalTreeExecutor(doubles), { depth: 1, samples: 1, mode: 'mcts', tera: false, prove: false }));
  } finally {
    if (answers === undefined) delete process.env.EVAL_DOUBLES_ANSWERS;
    else process.env.EVAL_DOUBLES_ANSWERS = answers;
    configureSearchBudget(null);
  }
});

test('draws per cell: only 1, 3 or 5 (five fixed seeds), anything else throws', () => {
  expect(bankSampleCount(undefined)).toBe(1);
  expect(bankSampleCount('3')).toBe(3);
  expect(bankSampleCount('5')).toBe(5);
  expect(() => bankSampleCount('7')).toThrow(/1, 3 or 5/);
  expect(() => bankSampleCount('2')).toThrow(/1, 3 or 5/);
});
