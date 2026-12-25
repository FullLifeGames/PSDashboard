import { describe, expect, test, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PokemonSet } from '@pkmn/sim';
import type { BringRanking, BringRankingRequest } from '@fulllifegames/eval-engine';
import { EvalLeadAnalysis } from '../../../../src/components/EvalTurnAnalysis';
import { BringListEntry } from '../../../../src/components/eval/BringListEntry';
import { BRING_FAILED } from '../../../../src/lib/bring-list-view';
import type { BringListHost, BringListRun } from '../../../../src/lib/bring-list-host';
import { leadAnalysis } from '../../fixtures/analysis';

const names: [string, string] = ['Ava', 'Ben'];
const team = (size: number) => Array.from({ length: size }, (_, index) => ({ species: `Mon${index}` }) as unknown as PokemonSet);
const value = (percent: number): number => percent / 50 - 1;

function request(side: 'p1' | 'p2', count: number, size: number, always: number[]): BringRankingRequest {
  return { side, count, format: 'gen9vgc2025regg', teams: { p1: team(size), p2: team(size) }, foe: [{ list: ['W', 'X', 'Y', 'Z'].slice(0, count), guessed: 0, weight: 1 }], always, tera: true, sleepClause: false } as unknown as BringRankingRequest;
}

function finished(side: 'p1' | 'p2', count: number, size: number): BringListRun {
  const bodies = ['A', 'B', 'C', 'D'].slice(0, count);
  const lead = count === 3 ? ['A'] : ['A', 'B'];
  const ranking: BringRanking = { side, count, sets: [
    { set: 3, bodies, first: 0, value: value(72), lead, close: [] },
    { set: 1, bodies: ['E', 'F', 'G', 'H'].slice(0, count), first: 0, value: value(60), lead: ['E'], close: [] },
    { set: 2, bodies: ['I', 'J', 'K', 'L'].slice(0, count), first: 0.1 },
  ] };
  return { status: 'done', request: request(side, count, size, [1]), meter: null, ranking };
}

function host(over: Partial<BringListHost> = {}): BringListHost {
  return {
    count: 4, offered: { p1: true, p2: true }, unavailable: null, runs: { p1: null, p2: null }, start: vi.fn(), stop: vi.fn(), ...over,
  };
}

describe('BringListEntry', () => {
  test('a closed fold per player names its question; nothing runs and the lead rows stay as they are', () => {
    const bare = render(<EvalLeadAnalysis leads={leadAnalysis()} playerNames={names} />);
    const rowsOf = (box: HTMLElement) => [...box.querySelectorAll('.ps-eval-analysis-side')].map(row => row.outerHTML);
    const before = rowsOf(bare.container);
    bare.unmount();
    const { container } = render(<EvalLeadAnalysis leads={leadAnalysis()} playerNames={names}><BringListEntry host={host()} playerNames={names} /></EvalLeadAnalysis>);
    const toggles = screen.getAllByRole('button', { name: /^Which four should/ });
    expect(toggles.map(button => button.textContent)).toEqual(['▸ Which four should Ava have brought?', '▸ Which four should Ben have brought?']);
    for (const toggle of toggles) expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(rowsOf(container)).toEqual(before);
  });

  test.each([
    ['no bring count', { offered: { p1: false, p2: false }, count: null }],
    ['a team no larger than the count or lists that do not resolve', { offered: { p1: false, p2: false } }],
    ['Turn 0 without a lead result, a variation or an external engine', { offered: { p1: false, p2: false } }],
  ] as const)('the fold is absent for %s', (_why, over) => {
    render(<BringListEntry host={host(over)} playerNames={names} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('only the side that is offered gets a fold; three of a team in Battle Stadium Singles reads "three"', () => {
    render(<BringListEntry host={host({ count: 3, offered: { p1: false, p2: true } })} playerNames={names} />);
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['▸ Which three should Ben have brought?']);
  });

  test('a click starts that player\'s list, a second click on the running list stops it; the keyboard does the same', async () => {
    const start = vi.fn();
    const stop = vi.fn();
    const { rerender } = render(<BringListEntry host={host({ start, stop })} playerNames={names} />);
    const toggle = screen.getByRole('button', { name: /Which four should Ben/ });
    toggle.focus();
    await userEvent.keyboard('{Enter}');
    expect(start).toHaveBeenCalledWith('p2');
    const run: BringListRun = { status: 'running', request: request('p2', 4, 6, [1]), meter: null, ranking: null };
    rerender(<BringListEntry host={host({ start, stop, runs: { p1: null, p2: run } })} playerNames={names} />);
    const open = screen.getByRole('button', { name: /Which four should Ben/ });
    expect(open).toHaveAttribute('aria-expanded', 'true');
    await userEvent.keyboard(' ');
    expect(stop).toHaveBeenCalledWith('p2');
  });

  test('while it runs the first pass reads all sets with a bar, then the played pass names the cut', () => {
    const base = { status: 'running', request: request('p1', 4, 6, [1]), ranking: null } as const;
    const first = { ...base, meter: { pass: 'first', done: 30, total: 60 } } as BringListRun;
    const { rerender } = render(<BringListEntry host={host({ runs: { p1: first, p2: null } })} playerNames={names} />);
    expect(screen.getByText('Reading all 15 sets…')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
    const full = { ...base, meter: { pass: 'first', done: 60, total: 60 } } as BringListRun;
    rerender(<BringListEntry host={host({ runs: { p1: full, p2: null } })} playerNames={names} />);
    expect(screen.getByText(/^Read all 15 sets\. Playing turn 1/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
    const second = { ...base, meter: { pass: 'played', done: 9, total: 36 } } as BringListRun;
    rerender(<BringListEntry host={host({ runs: { p1: second, p2: null } })} playerNames={names} />);
    expect(screen.getByText(/^Read all 15 sets\. Playing turn 1 for the best \d+ and the brought one…$/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
  });

  test('after the first pass the rows show under the bar; a waiting row says "quick look" and loses it when its turn 1 is played', () => {
    const sets = (done: boolean): BringRanking['sets'] => [
      { set: 3, bodies: ['A', 'B', 'C', 'D'], first: value(64), ...(done ? { value: value(70), lead: ['A', 'B'], close: [] } : {}) },
      { set: 1, bodies: ['E', 'F', 'G', 'H'], first: value(60) },
      { set: 2, bodies: ['I', 'J', 'K', 'L'], first: value(50) },
    ];
    const run = (done: boolean): BringListRun => ({
      status: 'running', request: request('p1', 4, 6, [1]), meter: { pass: 'played', done: 9, total: 72 }, ranking: { side: 'p1', count: 4, playing: 2, sets: sets(done) },
    });
    const { container, rerender } = render(<BringListEntry host={host({ runs: { p1: run(false), p2: null } })} playerNames={names} />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '13');
    const rows = () => [...container.querySelectorAll('.bring-list > li')].map(row => row.textContent);
    expect(rows()).toEqual(['•A, B, C, D64%quick look\u00a0', '•E, F, G, H brought60%quick lookthe lead rows at the top of the card rank this set\'s leads']);
    const lineCounts = () => [...container.querySelectorAll('.bring-list > li')].map(row => row.querySelectorAll('.ps-eval-line').length);
    expect(lineCounts()).toEqual([1, 1]);
    rerender(<BringListEntry host={host({ runs: { p1: run(true), p2: null } })} playerNames={names} />);
    expect(rows()).toEqual(['•Lead A + B70%back: C, D', '•E, F, G, H brought60%quick lookthe lead rows at the top of the card rank this set\'s leads']);
    expect(lineCounts()).toEqual([1, 1]);
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  test('the bars of one list stand in one column: every row ends in the same slot, filled only on a waiting row', () => {
    const ranking: BringRanking = { side: 'p1', count: 4, playing: 2, sets: [
      { set: 3, bodies: ['A', 'B', 'C', 'D'], first: value(64), value: value(70), lead: ['A', 'B'], close: [] },
      { set: 1, bodies: ['E', 'F', 'G', 'H'], first: value(60) },
    ] };
    const run: BringListRun = { status: 'running', request: request('p1', 4, 6, [1]), meter: { pass: 'played', done: 9, total: 72 }, ranking };
    const { container, rerender } = render(<BringListEntry host={host({ runs: { p1: run, p2: null } })} playerNames={names} />);
    const slots = () => [...container.querySelectorAll('.bring-list > li')].map(row => [...row.querySelectorAll('.bring-slot')].map(slot => slot.textContent));
    expect(slots()).toEqual([[''], ['quick look']]);
    rerender(<BringListEntry host={host({ runs: { p1: finished('p1', 4, 6), p2: null } })} playerNames={names} />);
    expect(slots()).toEqual([[''], ['(−12%)']]);
  });

  test('before the first meter the bar shows work without a number', () => {
    const run = { status: 'running', request: request('p1', 4, 6, [1]), ranking: null, meter: null } as BringListRun;
    render(<BringListEntry host={host({ runs: { p1: run, p2: null } })} playerNames={names} />);
    const bar = screen.getByRole('progressbar');
    expect(bar).not.toHaveAttribute('aria-valuenow');
    expect(bar).toHaveClass('ps-eval-progress-wait');
  });

  test('the badge stays on the line of the last word of the label', () => {
    render(<BringListEntry host={host({ runs: { p1: finished('p1', 4, 6), p2: null } })} playerNames={names} />);
    const badge = within(screen.getAllByRole('listitem')[1]).getByText('brought');
    expect(badge.parentElement).toHaveStyle({ whiteSpace: 'nowrap' });
    expect(badge.parentElement).toHaveTextContent('H brought');
  });

  test('a pair the Turn 0 card names keeps the card\'s order in the list, on the own side only', () => {
    const named = { played: { label: 'Lead B + A' }, best: { label: 'Lead C + D' } };
    const leads = { p1: named, p2: named } as unknown as ComponentProps<typeof BringListEntry>['leads'];
    render(<BringListEntry host={host({ runs: { p1: finished('p1', 4, 6), p2: null } })} playerNames={names} leads={leads} />);
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('Lead B + A');
  });

  test('a finished VGC list shows the intro, ranked rows with bars, the brought badge, the rest fold and the foot', async () => {
    render(<BringListEntry host={host({ runs: { p1: finished('p1', 4, 6), p2: null } })} playerNames={names} />);
    expect(screen.getByText('Ranked against the four Ben brought. Ava could not see them at Team Preview.')).toBeInTheDocument();
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('1.Lead A + B72%');
    expect(rows[0]).toHaveTextContent('back: C, D');
    expect(rows[1]).toHaveTextContent('2.E, F, G, H brought60%(−12%)');
    expect(within(rows[1]).getByText('brought')).toHaveClass('ps-played-badge');
    expect(screen.getByText(/The list plays turn 1 before it reads a set\./)).toBeInTheDocument();
    const more = screen.getByRole('button', { name: '1 more sets' });
    expect(screen.queryByText('I, J, K, L')).toBeNull();
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(more);
    expect(screen.getByText('I, J, K, L')).toBeVisible();
  });

  test('a finished Battle Stadium Singles list names one lead and its two in the back', () => {
    render(<BringListEntry host={host({ count: 3, runs: { p1: finished('p1', 3, 6), p2: null } })} playerNames={names} />);
    expect(screen.getByText('Ranked against the three Ben brought. Ava could not see them at Team Preview.')).toBeInTheDocument();
    const rows = screen.getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Lead A');
    expect(rows[0]).toHaveTextContent('back: B, C');
  });

  test.each([[4, 'four', ['A', 'B'], ['C', 'D']], [3, 'three', ['A'], ['B', 'C']]] as const)('a click on a ranked row of %i hands over the side and its names; a "quick look" row and the fold hold no button', async (count, word, lead, back) => {
    const onTake = vi.fn();
    render(<BringListEntry host={host({ count, onTake, runs: { p1: null, p2: finished('p2', count, 6) } })} playerNames={names} />);
    await userEvent.click(screen.getByRole('button', { name: '1 more sets' }));
    const rows = screen.getAllByRole('listitem');
    const button = within(rows[0]).getByRole('button');
    expect(button).toHaveAttribute('title', `Pick this ${word} for Ben`);
    await userEvent.click(button);
    expect(onTake).toHaveBeenCalledWith('p2', { lead, back });
    expect(within(screen.getByText('I, J, K, L'.slice(0, count * 3 - 2)).parentElement!).queryByRole('button')).toBeNull();
  });

  test('a row still at "quick look" is text', () => {
    const run: BringListRun = {
      status: 'running', request: request('p1', 4, 6, [1]), meter: null,
      ranking: { side: 'p1', count: 4, playing: 1, sets: [{ set: 0, bodies: ['A', 'B', 'C', 'D'], first: 0 }] },
    };
    render(<BringListEntry host={host({ onTake: vi.fn(), runs: { p1: run, p2: null } })} playerNames={names} />);
    expect(within(screen.getByRole('listitem')).queryByRole('button')).toBeNull();
  });

  test('a failed list says so and a click starts it again', async () => {
    const start = vi.fn();
    const failed: BringListRun = { status: 'failed', request: request('p1', 4, 6, [1]), meter: null, ranking: null };
    render(<BringListEntry host={host({ start, runs: { p1: failed, p2: null } })} playerNames={names} />);
    expect(screen.getByText(BRING_FAILED)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Which four should Ava/ }));
    expect(start).toHaveBeenCalledWith('p1');
  });

  test('waiting for Smogon data disables a closed fold and says why', () => {
    render(<BringListEntry host={host({ unavailable: 'Waiting for Smogon data: the sets are still loading.' })} playerNames={names} />);
    const toggle = screen.getByRole('button', { name: /Which four should Ava/ });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute('title', 'Waiting for Smogon data: the sets are still loading.');
  });
});
