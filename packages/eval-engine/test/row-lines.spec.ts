import { describe, expect, test } from 'vitest';
import { Battle, State, Teams, toID } from '@pkmn/sim';
import type { PokemonSet } from '@pkmn/sim';
import { mctsRoot, mctsTreeSearch } from '../src/mcts';
import { cellKey } from '../src/rank';
import { LINE_MIN_VISITS, lineFrom, principalVariation, rowLines as rowLinesAt, type Node } from '../src/search/mcts-node';
import { formatLine } from '../src/prose/line';
import type { EvalSettings, RowLines, TreeLineStep } from '../src/types';


interface Cell { i: number; j: number; visits: number; child?: Node }

const tops = (p1: string, p2: string, ...more: string[]): { p1: string[]; p2: string[] } => ({ p1: [p1], p2: [p2, ...more] });

const rowLines = (root: Node, tops: { p1: readonly string[]; p2: readonly string[] }): RowLines => rowLinesAt(root, tops, 8);

const options = (labels: string[]) => labels.map((label, index) => ({ choice: `move ${index + 1}`, label }));

interface Means { p1?: Record<number, number>; p2?: Record<number, number> }

function node(p1: string[], p2: string[], cells: Cell[], extra: Partial<Node> = {}, means: Means = {}): Node {
  const children = new Map<number, Node>();
  const p1N = p1.map(() => 0);
  const p2N = p2.map(() => 0);
  for (const cell of cells) {
    const child = cell.child ?? node([], [], []);
    child.visits = cell.visits;
    children.set(cellKey(cell.i, cell.j), child);
    p1N[cell.i] += cell.visits;
    p2N[cell.j] += cell.visits;
  }
  return {
    kind: 'decision', ended: false, boundary: true, p1Options: options(p1), p2Options: options(p2), children, visits: 0,
    p1N, p2N, p1W: p1N.map((n, i) => n * (means.p1?.[i] ?? 0.5)), p2W: p2N.map((n, j) => n * (means.p2?.[j] ?? 0.5)),
    p1Order: p1.map((_, i) => i), p2Order: p2.map((_, j) => j), ...extra,
  } as unknown as Node;
}

function referenceVariation(start: Node): { p1: string; p2: string }[] {
  const steps: { p1: string; p2: string }[] = [];
  let current = start;
  for (let step = 0; step < 3; step++) {
    if (current.ended || current.p1Options.length === 0 || current.p2Options.length === 0) break;
    let best: Node | undefined;
    let bestVisits = 0;
    let bestI = 0;
    let bestJ = 0;
    for (const [key, child] of current.children) {
      if (child.visits > bestVisits) {
        bestVisits = child.visits;
        best = child;
        bestI = Math.floor(key / 10_000);
        bestJ = key % 10_000;
      }
    }
    if (!best || bestVisits < 8) break;
    steps.push({ p1: current.p1Options[bestI].label, p2: current.p2Options[bestJ].label });
    current = best;
  }
  return steps;
}

describe('the line of a root row', () => {
  const deep = (): Node => node(['Surf', 'Ice Beam'], ['Draining Kiss', '→ Mew'], [
    { i: 0, j: 0, visits: 40, child: node(['Surf', '→ Gyarados'], ['Moonblast', 'Draining Kiss'], [
      { i: 1, j: 1, visits: 20, child: node(['Surf'], ['Moonblast'], [{ i: 0, j: 0, visits: 9, child: node(['x'], ['y'], [{ i: 0, j: 0, visits: 9 }]) }]) },
      { i: 0, j: 0, visits: 3 },
    ]) },
    { i: 0, j: 1, visits: 12 },
    { i: 1, j: 0, visits: 25 },
    { i: 1, j: 1, visits: 5 },
  ]);

  test('the first cell is the one against the opponent\'s top row, then the best-mean pair of each node, three steps at most', () => {
    const lines = rowLines(deep(), tops('Surf', 'Draining Kiss'));
    expect(lines.p1.Surf[0].map(step => [step.p1, step.p2, step.visits])).toEqual([
      ['Surf', 'Draining Kiss', 40], ['→ Gyarados', 'Draining Kiss', 20], ['Surf', 'Moonblast', 9],
    ]);
    expect(lines.p1['Ice Beam'][0].map(step => step.p2)[0]).toBe('Draining Kiss');
  });

  test('a row whose cell against the top row is thin takes its heaviest cell', () => {
    const lines = rowLines(deep(), tops('Surf', '→ Mew'));
    expect(lines.p1.Surf[0].map(step => step.p2)).toEqual(['→ Mew']);
    expect(lines.p1['Ice Beam'][0].map(step => step.p2)).toEqual(['Draining Kiss']);
  });

  test('the opponent\'s rows read the same cells from their side', () => {
    const lines = rowLines(deep(), tops('Surf', 'Draining Kiss'));
    expect(lines.p2['Draining Kiss'][0][0]).toEqual({ p1: 'Surf', p2: 'Draining Kiss', visits: 40 });
    expect(lines.p2['→ Mew'][0][0]).toEqual({ p1: 'Surf', p2: '→ Mew', visits: 12 });
  });

  test('a row under the visits a line needs holds none, and a dead root holds no rows', () => {
    const thin = node(['A', 'B'], ['C'], [{ i: 0, j: 0, visits: 30 }, { i: 1, j: 0, visits: 7 }]);
    const lines = rowLines(thin, tops('A', 'C'));
    expect(Object.keys(lines.p1)).toEqual(['A']);
    expect(Object.keys(lines.p2)).toEqual(['C']);
    expect(rowLines(node(['A'], ['B'], [{ i: 0, j: 0, visits: 30 }], { ended: true }), { p1: [], p2: [] })).toEqual({ p1: {}, p2: {} });
  });

  test('a replacement step keeps the waiting label of the side that does not pick', () => {
    const root = node(['Surf'], ['Moonblast'], [{
      i: 0, j: 0, visits: 30,
      child: Object.assign(node(['(waiting)'], ['→ Mew', '→ Gyarados'], [{ i: 0, j: 1, visits: 14 }]), { boundary: false }),
    }]);
    expect(lineFrom(root, 0, 8).map(step => [step.p1, step.p2])).toEqual([['Surf', 'Moonblast'], ['(waiting)', '→ Gyarados']]);
  });

  test('singles: the principal variation marks the step of a forced-switch node by the side that picks', () => {
    const forced = Object.assign(node(['(waiting)'], ['→ Mew', '→ Gyarados'], [{ i: 0, j: 1, visits: 14 }]), { boundary: false });
    forced.p1Options = [{ choice: 'wait', label: '(waiting)' }];
    const root = node(['Surf'], ['Moonblast'], [{ i: 0, j: 0, visits: 30, child: forced }]);
    expect(principalVariation(root)).toEqual([{ p1: 'Surf', p2: 'Moonblast' }, { p1: '(waiting)', p2: '→ Gyarados', replacement: 'p2' }]);
    expect(formatLine(principalVariation(root), ['Alpha', 'Beta'])).toBe('Surf · Moonblast, then Beta replaces: → Gyarados');
  });

  test('doubles: a forced-switch node where both sides pick is marked both, one that waits names the other side', () => {
    const both = Object.assign(node(['→ Rillaboom + pass'], ['→ Amoonguss + → Incineroar'], [{ i: 0, j: 0, visits: 12 }]), { boundary: false });
    const alone = Object.assign(node(['(waiting)'], ['pass + → Zamazenta-Crowned'], [{ i: 0, j: 0, visits: 9 }]), { boundary: false });
    alone.p1Options = [{ choice: 'wait', label: '(waiting)' }];
    const root = node(['Fake Out + Flare Blitz'], ['Spore + Protect'], [{ i: 0, j: 0, visits: 30, child: both }]);
    expect(principalVariation(root).map(step => step.replacement)).toEqual([undefined, 'both']);
    both.children.set(cellKey(0, 0), Object.assign(alone, { visits: 12 }));
    expect(principalVariation(root).map(step => step.replacement)).toEqual([undefined, 'both', 'p2']);
    expect(formatLine(principalVariation(root), ['Alpha', 'Beta'])).toBe('Fake Out + Flare Blitz · Spore + Protect, then Alpha replaces: → Rillaboom and Beta replaces: → Amoonguss + → Incineroar, then Beta replaces: → Zamazenta-Crowned');
  });

  test('a boundary node reads no mark, so the visits walk keeps its steps as they were', () => {
    const root = node(['A'], ['B'], [{ i: 0, j: 0, visits: 30, child: node(['E'], ['F'], [{ i: 0, j: 0, visits: 8 }]) }]);
    expect(principalVariation(root).every(step => !('replacement' in step))).toBe(true);
  });

  test('principalVariation is the walk it was: the same steps on the same nodes', () => {
    for (const root of [deep(), node(['A'], ['B'], [{ i: 0, j: 0, visits: 7 }]), node(['A', 'B'], ['C', 'D'], [
      { i: 0, j: 1, visits: 11, child: node(['E'], ['F'], [{ i: 0, j: 0, visits: 8 }]) }, { i: 1, j: 0, visits: 11 },
    ])]) {
      expect(principalVariation(root)).toEqual(referenceVariation(root));
    }
  });
});

const sets = (names: [string, string[]][]): PokemonSet[] => names.map(([species, moves]) => ({
  name: species, species, item: '', ability: 'No Ability', moves, nature: 'Hardy',
  evs: { hp: 252, atk: 252, def: 0, spa: 0, spd: 4, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, level: 100, gender: '',
}));

function board(format: string, p1: [string, string[]][], p2: [string, string[]][]): string {
  const battle = new Battle({ formatid: toID(format), seed: '1,2,3,4', p1: { name: 'Alpha', team: Teams.pack(sets(p1)) }, p2: { name: 'Beta', team: Teams.pack(sets(p2)) } });
  if (battle.sides.some(side => side.requestState === 'teampreview')) {
    battle.choose('p1', 'team 123456');
    battle.choose('p2', 'team 123456');
  }
  return JSON.stringify(State.serializeBattle(battle));
}

const SETTINGS: EvalSettings = { depth: 1, samples: 1, mode: 'mcts', tera: false };

describe('a tree ships its rows\' lines by label', () => {
  const singles = (order: number[]): string => {
    const bench: [string, string[]][] = [['Gyarados', ['Waterfall', 'Earthquake']], ['Mew', ['Psychic', 'Ice Beam']], ['Tyranitar', ['Crunch', 'Rock Slide']]];
    return board('gen9customgame', [['Machamp', ['Seismic Toss', 'Bulk Up']], ...order.map(index => bench[index])], [['Pikachu', ['Thunderbolt', 'Surf']], ['Eevee', ['Tackle', 'Quick Attack']]]);
  };

  test('singles: the labels of a reordered bench match, the line of a row keeps its labels', () => {
    const one = mctsTreeSearch(singles([0, 1, 2]), SETTINGS, 0);
    const other = mctsTreeSearch(singles([2, 0, 1]), SETTINGS, 0);
    expect(one.rowLines).toBeDefined();
    const labelsOf = (stats: typeof one): string[] => Object.keys(stats.rowLines!.p1).sort();
    expect(labelsOf(one)).toEqual(labelsOf(other));
    expect(labelsOf(one).length).toBeGreaterThan(0);
    for (const label of labelsOf(one)) {
      expect(one.rowLines!.p1[label][0].map(step => step.p1)).toEqual(other.rowLines!.p1[label][0].map(step => step.p1));
    }
  });

  test('doubles: every row of a line is a combined label of the tree\'s own options', () => {
    const team: [string, string[]][] = [['Incineroar', ['Fake Out', 'Flare Blitz']], ['Rillaboom', ['Grassy Glide', 'Wood Hammer']], ['Amoonguss', ['Spore', 'Rage Powder']], ['Urshifu', ['Close Combat', 'Sucker Punch']]];
    const stats = mctsTreeSearch(board('gen9doublescustomgame', team, team.slice().reverse()), { ...SETTINGS }, 0);
    const own = (side: 'p1' | 'p2') => new Set((side === 'p1' ? stats.p1Options : stats.p2Options).map(option => option.label));
    const lines = stats.rowLines!;
    expect(Object.keys(lines.p1).length).toBeGreaterThan(0);
    for (const side of ['p1', 'p2'] as const) {
      for (const label of Object.keys(lines[side])) expect(own(side).has(label), `${side} row ${label}`).toBe(true);
    }
    const top = stats.result.perSide.p1[0]?.label;
    if (top && lines.p1[top]) expect(lines.p1[top][0][0].p2).toBe(stats.result.perSide.p2[0].label);
    for (const side of ['p1', 'p2'] as const) {
      for (const [label, list] of Object.entries(lines[side])) {
        expect(list.length, `${side} ${label}`).toBeLessThanOrEqual(3);
        const answers = list.map(line => (side === 'p1' ? line[0].p2 : line[0].p1));
        expect(new Set(answers).size, `${side} ${label}: distinct answers`).toBe(answers.length);
      }
    }
  });
});

function referenceRowLines(root: Node, tops: { p1?: string; p2?: string }): Record<'p1' | 'p2', Record<string, TreeLineStep[]>> {
  const out: Record<'p1' | 'p2', Record<string, TreeLineStep[]>> = { p1: {}, p2: {} };
  if (root.ended || root.p1Options.length === 0 || root.p2Options.length === 0) return out;
  const against = { p1: root.p2Options.findIndex(option => option.label === tops.p2), p2: root.p1Options.findIndex(option => option.label === tops.p1) };
  interface Held { key: number; visits: number; top: boolean }
  const held = { p1: new Map<number, Held>(), p2: new Map<number, Held>() };
  for (const [key, child] of root.children) {
    const i = Math.floor(key / 10_000);
    const j = key % 10_000;
    for (const [side, row, column] of [['p1', i, j], ['p2', j, i]] as const) {
      const cell: Held = { key, visits: child.visits, top: column === against[side] && child.visits >= 8 };
      const was = held[side].get(row);
      if (!was || (cell.top && !was.top) || (cell.top === was.top && cell.visits > was.visits)) held[side].set(row, cell);
    }
  }
  for (const side of ['p1', 'p2'] as const) {
    const options = side === 'p1' ? root.p1Options : root.p2Options;
    for (const [row, { key }] of held[side]) {
      const line = lineFrom(root, key, 8);
      if (line.length > 0 && !(options[row].label in out[side])) out[side][options[row].label] = line;
    }
  }
  return out;
}

const firsts = (lines: RowLines): Record<'p1' | 'p2', Record<string, TreeLineStep[]>> => ({
  p1: Object.fromEntries(Object.entries(lines.p1).map(([label, list]) => [label, list[0]])),
  p2: Object.fromEntries(Object.entries(lines.p2).map(([label, list]) => [label, list[0]])),
});

describe('lines against the tree\'s top three answers', () => {
  const wide = (): Node => node(['A', 'B'], ['X', 'Y', 'Z', 'W'], [
    { i: 0, j: 0, visits: 20, child: node(['A'], ['Y'], [{ i: 0, j: 0, visits: 9 }]) },
    { i: 0, j: 1, visits: 9 },
    { i: 0, j: 2, visits: 3 },
    { i: 0, j: 3, visits: 11 },
    { i: 1, j: 0, visits: 4 },
    { i: 1, j: 1, visits: 5 },
    { i: 1, j: 2, visits: 30 },
  ]);

  test('a row with cells at 20, 9 and 3 visits against the top three answers keeps two lines, today\'s first', () => {
    const lines = rowLines(wide(), { p1: ['A', 'B'], p2: ['X', 'Y', 'Z'] });
    expect(lines.p1.A).toHaveLength(2);
    expect(lines.p1.A.map(line => [line[0].p2, line[0].visits])).toEqual([['X', 20], ['Y', 9]]);
    expect(lines.p1.A[0].map(step => step.p2)).toEqual(['X', 'Y']);
    expect(lines.p1.A.some(line => line[0].p2 === 'W' || line[0].p2 === 'Z')).toBe(false);
  });

  test('a row\'s answers are distinct: a heaviest-cell fallback that is also the second answer is kept once', () => {
    const lines = rowLines(wide(), { p1: ['A', 'B'], p2: ['X', 'Y', 'Z'] });
    expect(lines.p1.B.map(line => line[0].p2)).toEqual(['Z']);
    expect(lines.p1.B[0][0].visits).toBe(30);
  });

  test('the opponent\'s rows read the same cells against the answers of the first side\'s top three', () => {
    const lines = rowLines(wide(), { p1: ['A', 'B'], p2: ['X', 'Y', 'Z'] });
    expect(lines.p2.X.map(line => line[0].p1)).toEqual(['A']);
    expect(lines.p2.Y.map(line => [line[0].p1, line[0].visits])).toEqual([['A', 9]]);
  });

  test('at most three lines a row, and none against an answer that is not among the tops', () => {
    const lines = rowLines(wide(), { p1: ['A'], p2: ['X'] });
    expect(lines.p1.A).toHaveLength(1);
    const many = rowLines(wide(), { p1: ['A', 'B'], p2: ['X', 'Y', 'Z', 'W'] });
    expect(many.p1.A.length).toBeLessThanOrEqual(3);
  });

  test('the first entry of every row equals what the walk returned before the step, on every fixture', () => {
    const fixtures: [Node, { p1: string[]; p2: string[] }][] = [
      [wide(), { p1: ['A', 'B'], p2: ['X', 'Y', 'Z'] }],
      [wide(), { p1: ['B'], p2: ['Y'] }],
      [wide(), { p1: [], p2: [] }],
      [node(['Surf', 'Ice Beam'], ['Draining Kiss', '→ Mew'], [
        { i: 0, j: 0, visits: 40, child: node(['Surf'], ['Moonblast'], [{ i: 0, j: 0, visits: 9 }]) }, { i: 0, j: 1, visits: 12 }, { i: 1, j: 0, visits: 25 }, { i: 1, j: 1, visits: 5 },
      ]), { p1: ['Surf', 'Ice Beam'], p2: ['→ Mew', 'Draining Kiss'] }],
      [node(['A', 'B'], ['C'], [{ i: 0, j: 0, visits: 30 }, { i: 1, j: 0, visits: 7 }]), { p1: ['A'], p2: ['C'] }],
    ];
    for (const [root, top] of fixtures) {
      expect(firsts(rowLines(root, top))).toEqual(referenceRowLines(root, { p1: top.p1[0], p2: top.p2[0] }));
    }
  });

  test('the walk reads the tree and changes nothing in it', () => {
    const root = wide();
    const before = JSON.stringify([...root.children].map(([key, child]) => [key, child.visits]));
    rowLines(root, { p1: ['A', 'B'], p2: ['X', 'Y', 'Z'] });
    expect(JSON.stringify([...root.children].map(([key, child]) => [key, child.visits]))).toBe(before);
  });
});

describe('the line threshold of the rows is 4 visits, the principal variation keeps 8', () => {
  const thin = (): Node => node(['Surf', 'Ice Beam'], ['Draining Kiss', '→ Mew'], [
    { i: 0, j: 0, visits: 30, child: node(['Surf'], ['Moonblast'], [
      { i: 0, j: 0, visits: 5, child: node(['x'], ['y'], [{ i: 0, j: 0, visits: 4 }, { i: 0, j: 1, visits: 3 }]) },
    ]) },
    { i: 1, j: 0, visits: 4 },
    { i: 1, j: 1, visits: 3 },
  ]);

  test('the constant is 4 and the default of rowLines reads it', () => {
    expect(LINE_MIN_VISITS).toBe(4);
    const lines = rowLinesAt(thin(), tops('Surf', 'Draining Kiss'));
    expect(lines.p1.Surf[0].map(step => [step.p1, step.p2, step.visits])).toEqual([
      ['Surf', 'Draining Kiss', 30], ['Surf', 'Moonblast', 5], ['x', 'y', 4],
    ]);
  });

  test('a row\'s only cell with 4 visits is a line, one with 3 is none', () => {
    const lines = rowLinesAt(thin(), tops('Surf', 'Draining Kiss'));
    expect(lines.p1['Ice Beam'][0].map(step => step.visits)).toEqual([4]);
    expect(Object.keys(lines.p2)).toEqual(['Draining Kiss']);
  });

  test('the same fixture at the old threshold holds a shorter line, and the walk of the rows is the principal variation\'s at 8', () => {
    const old = rowLinesAt(thin(), tops('Surf', 'Draining Kiss'), 8);
    expect(old.p1.Surf[0].map(step => step.visits)).toEqual([30]);
    expect(old.p1['Ice Beam']).toBeUndefined();
    expect(principalVariation(thin())).toEqual(referenceVariation(thin()));
    expect(principalVariation(thin())).toHaveLength(1);
  });
});

describe('the line through a row\'s floor cell', () => {
  const deep = (): Node => node(['Surf', 'Ice Beam'], ['Draining Kiss', '→ Mew'], [
    { i: 0, j: 0, visits: 40 }, { i: 0, j: 1, visits: 12 }, { i: 1, j: 0, visits: 25 }, { i: 1, j: 1, visits: 5 },
  ]);

  test('a floor cell with the visits is kept as the row\'s floor line, on both sides, the rows\' own lists unchanged', () => {
    const plain = rowLinesAt(deep(), tops('Surf', 'Draining Kiss'), 8);
    const lines = rowLinesAt(deep(), tops('Surf', 'Draining Kiss'), 8, { p1: { Surf: '→ Mew' }, p2: { 'Draining Kiss': 'Ice Beam' } });
    expect(lines.floor?.p1.Surf.map(step => [step.p1, step.p2, step.visits])).toEqual([['Surf', '→ Mew', 12]]);
    expect(lines.floor?.p2['Draining Kiss'].map(step => [step.p1, step.p2, step.visits])).toEqual([['Ice Beam', 'Draining Kiss', 25]]);
    expect({ p1: lines.p1, p2: lines.p2 }).toEqual(plain);
  });

  test('a floor cell under the visits, an unknown answer and no floors keep nothing: the result has no floor key', () => {
    const thinFloor = rowLinesAt(deep(), tops('Surf', 'Draining Kiss'), 8, { p1: { 'Ice Beam': '→ Mew' } });
    expect(thinFloor.floor).toBeUndefined();
    expect(rowLinesAt(deep(), tops('Surf', 'Draining Kiss'), 8, { p1: { Surf: 'Moonblast' } }).floor).toBeUndefined();
    expect(Object.keys(rowLinesAt(deep(), tops('Surf', 'Draining Kiss'), 8))).toEqual(['p1', 'p2']);
  });
});

describe('the later steps of a row\'s line read each node by value', () => {
  const turn25 = (): Node => node(['Dragon Claw', 'Roost'], ['Encore', 'Return 102'], [
    { i: 0, j: 0, visits: 31 }, { i: 0, j: 1, visits: 10 }, { i: 1, j: 0, visits: 22 }, { i: 1, j: 1, visits: 40 },
  ], {}, { p1: { 0: 0.55, 1: 0.43 }, p2: { 0: 0.42, 1: 0.5 } });
  const rootOf = (child: Node): Node => node(['Dragon Dance'], ['High Jump Kick'], [{ i: 0, j: 0, visits: 90, child }]);
  const second = (root: Node, min = 4): string[] => {
    const line = rowLinesAt(root, tops('Dragon Dance', 'High Jump Kick'), min).p1['Dragon Dance'][0];
    return [line[1].p1, line[1].p2];
  };

  test('singles: the step is the best-mean pair, not the heaviest cell', () => {
    expect(second(rootOf(turn25()))).toEqual(['Dragon Claw', 'Encore']);
    expect(principalVariation(rootOf(turn25())).map(step => [step.p1, step.p2])).toEqual([['Dragon Dance', 'High Jump Kick'], ['Roost', 'Return 102']]);
  });

  test('doubles: the same rule on combined labels', () => {
    const own = ['Fake Out + Flare Blitz', 'Protect + Wood Hammer', 'Fake Out + Wood Hammer'];
    const other = ['Spore + Rage Powder', 'Close Combat + Sucker Punch'];
    const below = node(own, other, [
      { i: 0, j: 0, visits: 12 }, { i: 0, j: 1, visits: 9 }, { i: 1, j: 0, visits: 6 }, { i: 1, j: 1, visits: 30 }, { i: 2, j: 0, visits: 5 },
    ], {}, { p1: { 0: 0.6, 1: 0.4, 2: 0.7 }, p2: { 0: 0.45, 1: 0.5 } });
    const line = rowLinesAt(rootOf(below), tops('Dragon Dance', 'High Jump Kick'), 4).p1['Dragon Dance'][0];
    expect([line[1].p1, line[1].p2]).toEqual(['Fake Out + Flare Blitz', 'Spore + Rage Powder']);
  });

  test('p2 takes its lowest mean, ties go to the more visited option, then to the hint order', () => {
    const tied = node(['A', 'B'], ['X', 'Y', 'Z'], [
      { i: 0, j: 0, visits: 10 }, { i: 0, j: 1, visits: 12 }, { i: 0, j: 2, visits: 12 }, { i: 1, j: 0, visits: 10 }, { i: 1, j: 1, visits: 12 }, { i: 1, j: 2, visits: 12 },
    ], {}, { p1: { 0: 0.5, 1: 0.5 }, p2: { 0: 0.3, 1: 0.3, 2: 0.3 } });
    expect(second(rootOf(tied))).toEqual(['A', 'Y']);
    tied.p2Order = [2, 1, 0];
    expect(second(rootOf(tied))).toEqual(['A', 'Z']);
  });

  test('an option under the visits a line needs, or under a quarter of the heaviest option, is not read', () => {
    const thinBest = node(['A', 'B', 'C'], ['X'], [{ i: 0, j: 0, visits: 3 }, { i: 1, j: 0, visits: 40 }, { i: 2, j: 0, visits: 12 }], {}, { p1: { 0: 0.9, 1: 0.5, 2: 0.6 } });
    expect(second(rootOf(thinBest))).toEqual(['C', 'X']);
    const light = node(['A', 'B'], ['X'], [{ i: 0, j: 0, visits: 9 }, { i: 1, j: 0, visits: 40 }], {}, { p1: { 0: 0.9, 1: 0.5 } });
    expect(second(rootOf(light))).toEqual(['B', 'X']);
  });

  test('a pair whose cell is thin or absent falls back to the node\'s heaviest cell', () => {
    const thinCell = node(['A', 'B'], ['X', 'Y'], [
      { i: 0, j: 0, visits: 3 }, { i: 0, j: 1, visits: 10 }, { i: 1, j: 0, visits: 10 }, { i: 1, j: 1, visits: 20 },
    ], {}, { p1: { 0: 0.6, 1: 0.4 }, p2: { 0: 0.3, 1: 0.5 } });
    expect(second(rootOf(thinCell))).toEqual(['B', 'Y']);
  });

  test('the first step stays the row\'s cell, the floor lines read the same rule, and the tree is left as it was', () => {
    const root = rootOf(turn25());
    const lines = rowLinesAt(root, tops('Dragon Dance', 'High Jump Kick'), 4, { p1: { 'Dragon Dance': 'High Jump Kick' } });
    expect(lines.floor?.p1['Dragon Dance'].map(step => [step.p1, step.p2])).toEqual([['Dragon Dance', 'High Jump Kick'], ['Dragon Claw', 'Encore']]);
    const before = JSON.stringify([...root.children].map(([key, child]) => [key, child.visits, child.p1N, child.p1W]));
    rowLinesAt(root, tops('Dragon Dance', 'High Jump Kick'));
    expect(JSON.stringify([...root.children].map(([key, child]) => [key, child.visits, child.p1N, child.p1W]))).toBe(before);
  });

  test('lineFrom without the flag is the walk of visits: the line pass and the principal variation read it', () => {
    const line = lineFrom(rootOf(turn25()), 0, 4);
    expect(line.map(step => [step.p1, step.p2])).toEqual([['Dragon Dance', 'High Jump Kick'], ['Roost', 'Return 102']]);
  });
});

describe('real trees: the later steps follow the rule, the principal variation stays the walk of visits', () => {
  function expectedStep(node: Node, min: number): [string, string] | null {
    const eligible = (n: number[]): number[] => n.map((visits, index) => (visits >= min && visits * 4 >= Math.max(...n) ? index : -1)).filter(index => index >= 0);
    const best = (n: number[], w: number[], order: number[], sign: 1 | -1): number => eligible(n).sort((a, b) =>
      sign * (w[b] / n[b] - w[a] / n[a]) || n[b] - n[a] || order.indexOf(a) - order.indexOf(b))[0];
    const i = best(node.p1N, node.p1W, node.p1Order, 1);
    const j = best(node.p2N, node.p2W, node.p2Order, -1);
    const cell = i === undefined || j === undefined ? undefined : node.children.get(cellKey(i, j));
    if (cell && cell.visits >= min) return [node.p1Options[i].label, node.p2Options[j].label];
    let heavy: [number, number] | null = null;
    let most = 0;
    for (const [key, child] of node.children) if (child.visits > most) { most = child.visits; heavy = [Math.floor(key / 10_000), key % 10_000]; }
    return heavy && most >= min ? [node.p1Options[heavy[0]].label, node.p2Options[heavy[1]].label] : null;
  }

  const SINGLES: [string, string[]][] = [['Machamp', ['Seismic Toss', 'Bulk Up']], ['Gyarados', ['Waterfall', 'Earthquake']], ['Mew', ['Psychic', 'Ice Beam']]];
  const FOES: [string, string[]][] = [['Pikachu', ['Thunderbolt', 'Surf']], ['Eevee', ['Tackle', 'Quick Attack']]];
  const DOUBLES: [string, string[]][] = [['Incineroar', ['Fake Out', 'Flare Blitz']], ['Rillaboom', ['Grassy Glide', 'Wood Hammer']], ['Amoonguss', ['Spore', 'Rage Powder']], ['Urshifu', ['Close Combat', 'Sucker Punch']]];
  const cases: [string, string, [string, string[]][], [string, string[]][]][] = [
    ['singles', 'gen9customgame', SINGLES, FOES], ['doubles', 'gen9doublescustomgame', DOUBLES, DOUBLES.slice().reverse()],
  ];

  test('singles: a tree that sends in a replacement marks that step, and only that step', () => {
    const lowFoes: [string, string[]][] = [['Pikachu', ['Thunderbolt', 'Surf']], ['Eevee', ['Tackle', 'Quick Attack']]];
    const battle = new Battle({
      formatid: toID('gen9customgame'), seed: '1,2,3,4',
      p1: { name: 'Alpha', team: Teams.pack(sets([['Machamp', ['Seismic Toss', 'Bulk Up']], ['Mew', ['Psychic']]])) },
      p2: { name: 'Beta', team: Teams.pack(sets(lowFoes).map((set, index) => ({ ...set, level: index === 0 ? 5 : 50 }))) },
    });
    battle.choose('p1', 'team 12');
    battle.choose('p2', 'team 12');
    const line = principalVariation(mctsRoot(JSON.stringify(State.serializeBattle(battle)), { ...SETTINGS }, 0));
    const replaced = line.filter(step => step.replacement);
    expect(replaced.length).toBeGreaterThan(0);
    for (const step of replaced) expect(step.replacement === 'p2' ? step.p1 : step.p2).toBe('(waiting)');
    expect(line.filter(step => !step.replacement).every(step => step.p1 !== '(waiting)' && step.p2 !== '(waiting)')).toBe(true);
  });

  for (const [name, format, p1, p2] of cases) {
    test(`${name}: every second step of every row's line is the rule's pair, and principalVariation equals the walk of visits`, () => {
      const root = mctsRoot(board(format, p1, p2), { ...SETTINGS }, 0);
      expect(principalVariation(root)).toEqual(referenceVariation(root));
      const tops3 = { p1: [root.p1Options[0].label], p2: [root.p2Options[0].label] };
      let checked = 0;
      for (const side of ['p1', 'p2'] as const) {
        for (const lines of Object.values(rowLinesAt(root, tops3)[side])) {
          for (const line of lines) {
            const first = [...root.children].find(([key]) => root.p1Options[Math.floor(key / 10_000)].label === line[0].p1 && root.p2Options[key % 10_000].label === line[0].p2);
            const below = first?.[1];
            if (!below || line.length < 2) continue;
            expect([line[1].p1, line[1].p2], `${side} ${line[0].p1} / ${line[0].p2}`).toEqual(expectedStep(below, LINE_MIN_VISITS));
            checked += 1;
          }
        }
      }
      expect(checked).toBeGreaterThan(0);
    });
  }
});
