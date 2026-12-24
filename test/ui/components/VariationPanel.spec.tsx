import { describe, expect, test, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { VariationPanel } from '../../../src/components/VariationPanel';
import type { PlayOutBarProps } from '../../../src/components/PlayOutBar';

type Props = Parameters<typeof VariationPanel>[0];

function playOut(overrides: Partial<PlayOutBarProps> = {}): PlayOutBarProps {
  return {
    playOut: null, playOutNotice: null, hasVariation: true, viewTurn: 5, startDisabled: false, fastPlayOut: false,
    onStartPlayOut: vi.fn(), onStopPlayOut: vi.fn(), onWatchFrom: vi.fn(), onFastPlayOutChange: vi.fn(), ...overrides,
  };
}

function props(overrides: Partial<Props> = {}): Props {
  return {
    branchStartTurn: 4, history: [], snapshots: [], span: { startTurn: 4, length: 3 }, viewTurn: 5, maxTurn: 10,
    viewingVariation: true, onNavigate: vi.fn(), playOut: playOut(), onDiscard: vi.fn(),
    slots: {
      actions: <><button type="button">Save Branch</button><button type="button">Copy Share Link</button></>,
      status: () => null, saved: null,
    },
    ...overrides,
  };
}

const finished = { text: 'Play-out finished: the battle ended after 3 turns.', watchTurn: 4 };
const names = () => screen.getAllByRole('button').map(button => button.textContent!.replace(/^[►▸▾] ?/, ''));

describe('VariationPanel', () => {
  test('the controls stand in one order: the line, Discard, Watch, the play-out, Save and Share, then the move list', async () => {
    const wired = props({ playOut: playOut({ playOutNotice: finished }) });
    render(<VariationPanel {...wired} />);
    expect(screen.getByText('Variation from turn 4')).toBeInTheDocument();
    expect(names()).toEqual([
      'Main line', 'Variation', 'Discard variation', 'Watch from turn 4', 'Let it play out', 'Save Branch', 'Copy Share Link', 'Variation moves',
    ]);
    expect(screen.getByRole('checkbox', { name: 'Fast play-out' })).toBeInTheDocument();
    expect(screen.queryByText(/engine finishes the game/)).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(finished.text);
    await userEvent.click(screen.getByRole('button', { name: /Watch from turn 4/ }));
    expect(wired.playOut!.onWatchFrom).toHaveBeenCalledWith(4);
    await userEvent.click(screen.getByRole('button', { name: 'Discard variation' }));
    expect(wired.onDiscard).toHaveBeenCalledTimes(1);
  });

  test('the line selector reports the line and keeps the turn inside the covered turns', async () => {
    const wired = props();
    const { rerender } = render(<VariationPanel {...wired} />);
    const chips = screen.getByRole('group', { name: 'Line selector' });
    expect(chips.querySelector('.on-vari')).toHaveTextContent('Variation');
    await userEvent.click(screen.getByRole('button', { name: 'Main line' }));
    expect(wired.onNavigate).toHaveBeenLastCalledWith({ turn: 5, line: 'main' });
    rerender(<VariationPanel {...wired} viewTurn={2} viewingVariation={false} span={{ startTurn: 9, length: 4 }} />);
    expect(chips.querySelector('.on-main')).toHaveTextContent('Main line');
    await userEvent.click(screen.getByRole('button', { name: 'Variation' }));
    expect(wired.onNavigate).toHaveBeenLastCalledWith({ turn: 10, line: 'variation' });
  });

  test('a running play-out offers Stop in place of the start, and hides the last notice', async () => {
    const wired = props({ playOut: playOut({ playOut: { active: true }, playOutNotice: finished }) });
    render(<VariationPanel {...wired} />);
    expect(screen.queryByRole('button', { name: /Let it play out|Watch from/ })).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(wired.playOut!.onStopPlayOut).toHaveBeenCalledTimes(1);
  });

  test('a branch with no span yet has no line selector; without the evaluation there is no play-out', () => {
    render(<VariationPanel {...props({ span: null, playOut: null })} />);
    expect(screen.queryByRole('group', { name: 'Line selector' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Let it play out/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Discard variation' })).toBeInTheDocument();
  });
});
