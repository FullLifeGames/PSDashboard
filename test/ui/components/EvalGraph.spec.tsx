import { describe, expect, test, vi } from 'vitest';
import { TeamPreviewContext } from '../../../src/lib/replay-rules';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BLUNDER_SWING, winPercent } from '@fulllifegames/eval-engine';
import { EvalGraph } from '../../../src/components/EvalGraph';
import { GRAPH_HEIGHT } from '../../../src/lib/eval-graph-view';
import { leadAnalysis, sideAnalysis, turnAnalysis } from '../fixtures/analysis';

const names: [string, string] = ['Alice', 'Bob'];
const pctPair = (score: number) => `Alice ${winPercent(score)}% · Bob ${100 - winPercent(score)}%`;

const hit = (turn: number, line?: 'variation') =>
  document.querySelector(`rect[data-turn="${turn}"]${line ? '[data-line="variation"]' : ':not([data-line])'}`) as SVGRectElement;

describe('EvalGraph', () => {
  test('one point per evaluated turn, a hit column per turn; a gap keeps its column with the reason', async () => {
    const onSelectTurn = vi.fn();
    const evalErrors = [null, null, 'reconstruction diverged', null, null];
    render(<EvalGraph scores={[0.1, 0.2, null, -0.3, -0.35]} playerNames={names} currentTurn={2} onSelectTurn={onSelectTurn} evalErrors={evalErrors} />);
    const svg = screen.getByRole('img', { name: 'Evaluation over 5 turns for Alice vs Bob' });
    expect(svg.querySelectorAll('circle[r="2"]')).toHaveLength(4);
    expect(svg.querySelectorAll('rect[data-turn]')).toHaveLength(5);
    expect(svg.querySelectorAll('path')).toHaveLength(2);
    expect(svg.querySelectorAll('line[stroke-dasharray="3 2"]')).toHaveLength(1);
    expect(svg.querySelector('circle[r="4.5"]')).not.toBeNull();

    expect(hit(1).querySelector('title')).toHaveTextContent(`Before turn 1: ${pctPair(0.1)}`);
    expect(hit(2).querySelector('title')).toHaveTextContent(`Before turn 2 (what turn 1 produced): ${pctPair(0.2)}`);
    expect(hit(3).querySelector('title')).toHaveTextContent('Turn 3 · could not be evaluated: reconstruction diverged · click to open');
    expect(hit(3)).toHaveStyle({ cursor: 'pointer' });
    await userEvent.click(hit(3));
    expect(onSelectTurn).toHaveBeenCalledWith(3, 'main');
    await userEvent.click(hit(5));
    expect(onSelectTurn).toHaveBeenLastCalledWith(5, 'main');
  });

  test('a lead score before any turn score, and a turn whose next score is not there yet, draw no line with a NaN end', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const unfilled = (turns: number, filled: Record<number, number>) => {
      const scores = new Array(turns) as (number | null)[];
      for (const [index, value] of Object.entries(filled)) scores[Number(index)] = value;
      return scores;
    };
    const { rerender } = render(<EvalGraph scores={[]} maxTurn={5} leadScore={0.1} playerNames={names} currentTurn={0} />);
    const finite = () => [...document.querySelectorAll('svg line')].every(line => ['x1', 'y1', 'x2', 'y2'].every(name => Number.isFinite(Number(line.getAttribute(name)))));
    expect(finite()).toBe(true);
    rerender(<EvalGraph scores={unfilled(3, { 0: 0.2 })} maxTurn={5} leadScore={0.1} playerNames={names} currentTurn={1} />);
    expect(finite()).toBe(true);
    rerender(<EvalGraph scores={unfilled(3, { 1: 0.2 })} maxTurn={5} leadScore={0.1} playerNames={names} currentTurn={0} />);
    expect(finite()).toBe(true);
    expect(error.mock.calls.filter(call => /NaN/.test(String(call[0]) + String(call[1])))).toEqual([]);
    error.mockRestore();
  });

  test.each([['a grade was taken back', undefined, 'big swing'], ['the other side keeps a blunder', 'blunder' as const, 'blunder swing']] as const)(
    'where %s, the ringed node reads %s', (_name, tier, words) => {
      const guess = { tier: 'blunder' as const, regret: 0.4, moves: [{ species: 'Tornadus-Therian', move: 'Hurricane' }] };
      const analysis = turnAnalysis(1, { p1: sideAnalysis({ guess }), p2: sideAnalysis({ tier }) });
      render(<EvalGraph scores={[0.3, 0.3 - BLUNDER_SWING - 0.05]} playerNames={names} currentTurn={1} analyses={[analysis]} />);
      expect(screen.getByRole('img').querySelectorAll('circle[r="3.4"]')).toHaveLength(1);
      expect(hit(1).querySelector('title')).toHaveTextContent(`· ${words}`);
    });

  test('a blunder swing rings the node whose play caused it and names it in the tooltip; without a handler nothing is clickable', () => {
    render(<EvalGraph scores={[0.3, 0.3 - BLUNDER_SWING - 0.05]} playerNames={names} currentTurn={1} />);
    const svg = screen.getByRole('img');
    const ringed = svg.querySelectorAll('circle[r="3.4"]');
    expect(ringed).toHaveLength(1);
    expect(ringed[0]).toHaveAttribute('stroke', '#f3a6a6');
    expect(hit(1).querySelector('title')).toHaveTextContent('· blunder swing');
    expect(hit(2).querySelector('title')).not.toHaveTextContent('blunder');
    expect(hit(2)).not.toHaveStyle({ cursor: 'pointer' });
  });

  test('without Team Preview the lead point speaks of the leads', () => {
    render(<TeamPreviewContext.Provider value={false}><EvalGraph scores={[0.1, 0.2]} playerNames={names} currentTurn={0} leadScore={0.05} /></TeamPreviewContext.Provider>);
    expect(hit(0).querySelector('title')!.textContent).toContain(`The leads: ${pctPair(0.05)}`);
  });

  test('the lead diamond opens turn 0 with the best and played leads in its tooltip', async () => {
    const onSelectTurn = vi.fn();
    render(<EvalGraph scores={[0.1, 0.2]} playerNames={names} currentTurn={0} leadScore={0.05} leadDetail={leadAnalysis()} onSelectTurn={onSelectTurn} />);
    const title = hit(0).querySelector('title')!.textContent;
    expect(title).toContain(`Team preview: ${pctPair(0.05)}`);
    expect(title).toContain('Alice best lead: Garchomp (played)');
    expect(title).toContain('Bob best lead: Rotom-Wash · played: Ferrothorn');
    expect(title).toContain('Click to open the lead analysis.');
    expect(document.querySelector('rect[transform^="rotate(45"]')).not.toBeNull();
    await userEvent.click(hit(0));
    expect(onSelectTurn).toHaveBeenCalledWith(0);
    expect(hit(1).querySelector('title')).toHaveTextContent('(what the lead decision produced)');
  });

  test('the variation overlay draws the gold curve from the branch point; its hits select the variation and the ring follows the pointer', async () => {
    const onSelectTurn = vi.fn();
    const variation = { startTurn: 2, scores: [null, null, 0.4, 0.5] };
    const shared = { scores: [0.1, 0.2, 0.1], playerNames: names, currentTurn: 4, variation, onSelectTurn, maxTurn: 3 };
    const { rerender } = render(<EvalGraph {...shared} currentLine="variation" />);
    const svg = screen.getByRole('img');
    expect(svg.querySelectorAll('path[stroke="#f0c76b"]')).toHaveLength(1);
    expect(svg.querySelectorAll('circle[fill="#f0c76b"]')).toHaveLength(2);
    expect(svg.querySelectorAll('rect[data-line="variation"]')).toHaveLength(2);
    expect(hit(4, 'variation').querySelector('title')).toHaveTextContent(`Variation, before turn 4: ${pctPair(0.5)}`);
    await userEvent.click(hit(4, 'variation'));
    expect(onSelectTurn).toHaveBeenCalledWith(4, 'variation');
    await userEvent.click(hit(3));
    expect(onSelectTurn).toHaveBeenLastCalledWith(3, 'main');
    expect(svg.querySelector('circle[r="4.5"]')).not.toBeNull();

    rerender(<EvalGraph {...shared} currentLine="main" />);
    expect(svg.querySelector('circle[r="4.5"]')).toBeNull();
  });

  describe('a turn where the variation and the main line both have a point', () => {
    const rect = (turn: number, line?: 'variation') => {
      const element = hit(turn, line);
      return { y: Number(element.getAttribute('y')), height: Number(element.getAttribute('height')), x: Number(element.getAttribute('x')), width: Number(element.getAttribute('width')) };
    };
    const cases = [
      { name: 'the gold point above the blue one', main: 0.1, gold: 0.4 },
      { name: 'the gold point below the blue one', main: 0.4, gold: 0.1 },
    ];
    test.each(cases)('$name: the two areas split the column at the middle and cover it whole', ({ main, gold }) => {
      render(<EvalGraph scores={[0.1, 0.2, main]} playerNames={names} currentTurn={3} variation={{ startTurn: 2, scores: [null, null, gold] }} maxTurn={3} onSelectTurn={vi.fn()} />);
      const blue = rect(3);
      const yellow = rect(3, 'variation');
      expect(yellow.x).toBe(blue.x);
      expect(yellow.width).toBe(blue.width);
      const top = main > gold ? blue : yellow;
      const bottom = main > gold ? yellow : blue;
      expect(top.y).toBe(0);
      expect(top.y + top.height).toBeCloseTo(bottom.y, 5);
      expect(bottom.y + bottom.height).toBeCloseTo(GRAPH_HEIGHT, 5);
      const graphY = (score: number) => GRAPH_HEIGHT / 2 - score * (GRAPH_HEIGHT / 2 - 7);
      expect(graphY(Math.max(main, gold))).toBeLessThan(top.y + top.height);
      expect(graphY(Math.min(main, gold))).toBeGreaterThan(top.y + top.height);
    });

    test('a variation point on a turn with no main point keeps the middle half; the main column stays around it', () => {
      render(<EvalGraph scores={[0.1, null, null]} playerNames={names} currentTurn={3} variation={{ startTurn: 2, scores: [null, null, 0.4] }} maxTurn={3} onSelectTurn={vi.fn()} />);
      const column = rect(3);
      const yellow = rect(3, 'variation');
      expect(yellow.width).toBeCloseTo(column.width / 2, 5);
      expect(yellow.y).toBe(0);
      expect(yellow.height).toBe(GRAPH_HEIGHT);
    });
  });

  test('decided sweeps draw a strip along the decided side\'s edge and the node label carries the note', () => {
    const kingambit = { side: 'p1' as const, species: 'Kingambit' };
    const decided = [null, kingambit, kingambit, { side: 'p2' as const, species: 'Dragapult' }];
    render(<EvalGraph scores={[0.1, 0.6, 0.7, -0.6]} playerNames={names} currentTurn={1} decided={decided} />);
    const strips = screen.getByRole('img').querySelectorAll('line[stroke-width="2.5"]');
    expect(strips).toHaveLength(2);
    expect(strips[0].querySelector('title')).toHaveTextContent('practically decided: Kingambit');
    expect(strips[0]).toHaveAttribute('y1', '3');
    expect(strips[1]).toHaveAttribute('y1', String(GRAPH_HEIGHT - 3));
    expect(hit(2).querySelector('title')).toHaveTextContent('· practically decided: Kingambit');
  });

  test('nothing renders without a turn to show', () => {
    const { container } = render(<EvalGraph scores={[]} playerNames={names} currentTurn={1} />);
    expect(container).toBeEmptyDOMElement();
  });
});

const NAMES: [string, string] = ['Alice', 'Bob'];
const SCORES = [0.1, 0.3, -0.2, 0.0, 0.4];

const draw = (marks?: { turn: number; side: 'p1' | 'p2' }[]) => {
  const { container } = render(<EvalGraph scores={SCORES} playerNames={NAMES} currentTurn={2} reviewMarks={marks} />);
  return container.querySelector('svg')!;
};

describe('EvalGraph review marks', () => {
  test('a circle for player 1 and a square for player 2, each at the turn\'s point and in the player\'s colour', () => {
    const svg = draw([{ turn: 3, side: 'p1' }, { turn: 5, side: 'p2' }]);
    const circle = svg.querySelector('circle[data-review-mark="p1"]')!;
    const square = svg.querySelector('rect[data-review-mark="p2"]')!;
    expect(circle).not.toBeNull();
    expect(square).not.toBeNull();
    expect(circle.getAttribute('data-turn-mark')).toBe('3');
    expect(square.getAttribute('data-turn-mark')).toBe('5');
    expect(circle.getAttribute('stroke')).toBe('#8ac');
    expect(square.getAttribute('stroke')).toBe('#c8a');
    expect(circle.getAttribute('fill')).toBe('none');
    expect(svg.querySelectorAll('[data-review-mark]')).toHaveLength(2);
    const points = [...svg.querySelectorAll('circle')].filter(node => !node.hasAttribute('data-review-mark'));
    expect(circle.getAttribute('cx')).toBe(points[2].getAttribute('cx'));
    expect(circle.getAttribute('cy')).toBe(points[2].getAttribute('cy'));
    const side = Number(square.getAttribute('width'));
    expect(Number(square.getAttribute('x')) + side / 2).toBeCloseTo(Number(points[4].getAttribute('cx')), 5);
    expect(Number(square.getAttribute('y')) + side / 2).toBeCloseTo(Number(points[4].getAttribute('cy')), 5);
  });

  test('a turn graded on both sides carries both marks; marks never block the turn\'s hit area', () => {
    const svg = draw([{ turn: 4, side: 'p1' }, { turn: 4, side: 'p2' }]);
    expect(svg.querySelectorAll('[data-review-mark]')).toHaveLength(2);
    for (const mark of svg.querySelectorAll<SVGElement>('[data-review-mark]')) expect(mark.style.pointerEvents).toBe('none');
  });

  test('no marks, none drawn; a mark on a turn without a point is skipped', () => {
    expect(draw().querySelectorAll('[data-review-mark]')).toHaveLength(0);
    expect(draw([{ turn: 9, side: 'p1' }]).querySelectorAll('[data-review-mark]')).toHaveLength(0);
  });
});
