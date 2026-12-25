import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SharedBranchView } from '../../../src/components/SharedBranchView';
import type { BranchSharePayload } from '../../../src/lib/branch-share';

const branch: BranchSharePayload = {
  version: 1, replayId: 'gen9ou-1', format: '[Gen 9] OU', formatid: 'gen9ou', players: ['Alice', 'Bob'], branchTurn: 3,
  createdAt: new Date(2026, 8, 5, 20, 3).toISOString(),
  choices: [{ turnNumber: 3, p1Choice: 'move earthquake', p2Choice: 'move leechseed' }],
  finalLog: '|player|p1|Alice|\n|player|p2|Bob|\n|turn|1\n|turn|2\n|turn|3',
};

beforeEach(() => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:test/shared'), revokeObjectURL: vi.fn() }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SharedBranchView', () => {
  test('shows the match, the replayed branch, its choices, and the source; the two buttons route', async () => {
    const onLoadOriginal = vi.fn();
    const onClear = vi.fn();
    render(<SharedBranchView branch={branch} onLoadOriginal={onLoadOriginal} onClear={onClear} />);
    expect(screen.getByText('[Gen 9] OU')).toBeInTheDocument();
    expect(screen.getByText('Shared Branch')).toBeInTheDocument();
    expect(screen.getByTitle('Shared Branch Replay')).toHaveAttribute('src', 'blob:test/shared');
    expect(screen.getByText('Branch started from turn 3. This read-only view replays the shared alternate line.')).toBeInTheDocument();
    expect(screen.getByText('Turn 3: P1 move earthquake / P2 move leechseed')).toBeInTheDocument();
    expect(screen.getByText('gen9ou-1')).toBeInTheDocument();
    expect(screen.getByText(/^Replay id:/)).toHaveTextContent('Created: 5 Sep 2026, 20:03');

    await userEvent.click(screen.getByRole('button', { name: 'Load Original Replay' }));
    expect(onLoadOriginal).toHaveBeenCalledWith('gen9ou-1');
    await userEvent.click(screen.getByRole('button', { name: 'New Replay' }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  test('Load Original Replay of a private replay hands over the full id with its password', async () => {
    const onLoadOriginal = vi.fn();
    render(<SharedBranchView branch={{ ...branch, replayPassword: 'abc123' }} onLoadOriginal={onLoadOriginal} onClear={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Load Original Replay' }));
    expect(onLoadOriginal).toHaveBeenCalledWith('gen9ou-1-abc123pw');
  });

  test('a version 1 branch of a new game offers no Load Original Replay (its id is no Showdown replay)', () => {
    render(<SharedBranchView branch={{ ...branch, replayId: 'newgame-m7nj3hx23e' }} onLoadOriginal={vi.fn()} onClear={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Load Original Replay' })).toBeNull();
    expect(screen.getByRole('button', { name: 'New Replay' })).toBeInTheDocument();
  });

  test('keeps the two-column layout of the workspace, with its source panel in the right column', () => {
    const { container } = render(<SharedBranchView branch={branch} onLoadOriginal={vi.fn()} onClear={vi.fn()} />);
    const layout = container.querySelector('.ps-main-layout') as HTMLElement;
    expect([...layout.children].map(child => child.className)).toEqual(['ps-main-left', 'ps-main-right']);
    expect(layout.querySelector('.ps-main-right')).toHaveTextContent('Replay Source');
  });

  test.each([
    ['singles', 'Earthquake', '→ Rotom-Wash'],
    ['doubles', 'Close Combat +1 + Protect', '→ Rotom-Wash + Fake Out'],
  ])('%s: lists the move and Pokemon names, and the forced replacement as its own line', (_kind, p1Label, p2Label) => {
    const named = { ...branch, choices: [
      { turnNumber: 3, p1Choice: 'move 2', p2Choice: 'switch 3', p1Label, p2Label },
      { turnNumber: 4, p1Choice: '—', p2Choice: 'switch 2', p2Label: '→ Kyurem', forcedSide: 'p2' as const },
    ] };
    render(<SharedBranchView branch={named} onLoadOriginal={vi.fn()} onClear={vi.fn()} />);
    expect(screen.getByText(`Turn 3: P1 ${p1Label} / P2 ${p2Label}`)).toBeInTheDocument();
    expect(screen.getByText('Turn 4, replacement (P2): → Kyurem')).toBeInTheDocument();
    expect(screen.queryByText(/move 2|switch 3/)).toBeNull();
  });

  test('a turn with forced dice lists them by side under its line', () => {
    const withDice = { ...branch, choices: [
      { turnNumber: 3, p1Choice: 'move 2', p2Choice: 'move 1', p1Label: 'Air Slash', p2Label: 'Scald', p1DiceLabels: ['Air Slash: Flinch (no effect)', 'Air Slash: Hits'], p2DiceLabels: ['Scald: Burn'] },
      { turnNumber: 4, p1Choice: 'move 2', p2Choice: 'move 1' },
    ] };
    render(<SharedBranchView branch={withDice} onLoadOriginal={vi.fn()} onClear={vi.fn()} />);
    expect(screen.getByText('Turn 3: P1 Air Slash / P2 Scald')).toBeInTheDocument();
    const dice = screen.getByRole('group', { name: 'Forced dice, turn 3' });
    expect(dice).toHaveTextContent('Forced dice P1 Air Slash: Flinch (no effect) · P1 Air Slash: Hits · P2 Scald: Burn');
    expect(within(dice).getByText('P1 Air Slash: Flinch (no effect)')).toBeInTheDocument();
    expect(within(dice).getByText('P1 Air Slash: Hits')).toBeInTheDocument();
    expect(within(dice).getByText('P2 Scald: Burn')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Forced dice, turn 4' })).toBeNull();
  });

  test('a link from before the dice has no dice line', () => {
    render(<SharedBranchView branch={branch} onLoadOriginal={vi.fn()} onClear={vi.fn()} />);
    expect(screen.queryByRole('group', { name: /Forced dice/ })).toBeNull();
  });

  test('a branch without stored choices says so', () => {
    render(<SharedBranchView branch={{ ...branch, choices: [] }} onLoadOriginal={vi.fn()} onClear={vi.fn()} />);
    expect(screen.getByText('No executed branch choices were stored.')).toBeInTheDocument();
  });
});
