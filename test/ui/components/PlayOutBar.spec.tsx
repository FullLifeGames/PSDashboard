import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PlayOutBar } from '../../../src/components/PlayOutBar';

type Props = Parameters<typeof PlayOutBar>[0];

function props(overrides: Partial<Props> = {}): Props {
  return {
    playOut: null, playOutNotice: null, hasVariation: false, viewTurn: 4, leadsPicked: true, startDisabled: false, fastPlayOut: false,
    onStartPlayOut: vi.fn(), onStopPlayOut: vi.fn(), onWatchFrom: vi.fn(), onFastPlayOutChange: vi.fn(), ...overrides,
  };
}

describe('PlayOutBar', () => {
  test('offers the start button with the viewed turn, disabled when the position cannot play', async () => {
    const wired = props();
    const { rerender } = render(<PlayOutBar {...wired} />);
    expect(screen.getByText(/engine finishes the game from turn 4/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Let it play out/ }));
    expect(wired.onStartPlayOut).toHaveBeenCalledTimes(1);

    rerender(<PlayOutBar {...wired} startDisabled />);
    expect(screen.getByRole('button', { name: /Let it play out/ })).toBeDisabled();
  });

  test('in the turn 0 view the hint names turn 0 and the picked leads, not the turn the pointer left behind', () => {
    render(<PlayOutBar {...props({ viewTurn: 3, atTurnZero: true })} />);
    expect(screen.getByText('engine plays the game from turn 0 with the leads picked above')).toBeInTheDocument();
    expect(screen.queryByText(/from turn 3/)).toBeNull();
  });

  test('in the turn 0 view an unfinished picker disables the start button, and the bar says what is missing', () => {
    render(<PlayOutBar {...props({ atTurnZero: true, leadsPicked: false })} />);
    expect(screen.getByRole('button', { name: /Let it play out/ })).toBeDisabled();
    expect(screen.getByText('Finish the lead picks before the engine plays from turn 0.')).toBeInTheDocument();
    expect(screen.queryByText(/with the leads picked above/)).toBeNull();
  });

  test('the title says what exists after the run: a variation to watch, or turns that joined a new game', () => {
    const title = () => screen.getByRole('button', { name: /Let it play out/ }).getAttribute('title');
    const { rerender } = render(<PlayOutBar {...props()} />);
    expect(title()).toContain('The view stays on this turn');
    expect(title()).toContain('press Watch');
    rerender(<PlayOutBar {...props({ joinsGame: true })} />);
    expect(title()).toContain('The view stays on this turn');
    expect(title()).toContain('join the game');
    expect(title()).not.toContain('Watch');
  });

  test('at an ended position no play-out is offered', () => {
    render(<PlayOutBar {...props({ ended: true })} />);
    expect(screen.queryByRole('button', { name: /Let it play out/ })).toBeNull();
    expect(screen.queryByText(/engine finishes the game/)).toBeNull();
    expect(screen.getByText('The game ended at this position: nothing left to play out.')).toBeInTheDocument();
  });

  test('while the engine plays, the bar shows the running state and a stop button', async () => {
    const wired = props({ playOut: { active: true } });
    render(<PlayOutBar {...wired} />);
    expect(screen.getByText('Engine play-out running')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Let it play out/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(wired.onStopPlayOut).toHaveBeenCalledTimes(1);
  });

  test.each([[/^Stop$/, { playOut: { active: true } }, 'onStopPlayOut'], [/Let it play out/, {}, 'onStartPlayOut'], [/Watch from turn 4/, { hasVariation: true, playOutNotice: { text: 'done', watchTurn: 4 } }, 'onWatchFrom']] as const)(
    'the second click of a double click answers nothing on %s', (name, state, handler) => {
      const wired = props(state);
      render(<PlayOutBar {...wired} />);
      const button = screen.getByRole('button', { name });
      fireEvent.click(button, { detail: 2 });
      expect(wired[handler]).not.toHaveBeenCalled();
      fireEvent.click(button, { detail: 1 });
      expect(wired[handler]).toHaveBeenCalledTimes(1);
    });

  test('after Stop with a turn in flight the bar says the engine ends the run after that turn and offers no second Stop', () => {
    const wired = props({ playOut: { active: true, stopping: { text: 'Play-out stopped' } }, fastPlayOut: true });
    render(<PlayOutBar {...wired} />);
    expect(screen.getByText('Stopping: the engine finishes the turn in flight, then stops.')).toBeInTheDocument();
    expect(screen.queryByText(/Engine play-out running/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Let it play out/ })).toBeNull();
  });

  test('a finished run shows its notice and, with a variation, the watch button seeks to its start', async () => {
    const notice = { text: 'Play-out finished: the battle ended after 3 turns.', watchTurn: 4 };
    const wired = props({ playOutNotice: notice, hasVariation: true });
    render(<PlayOutBar {...wired} />);
    expect(screen.getByRole('status')).toHaveTextContent(notice.text);
    await userEvent.click(screen.getByRole('button', { name: /Watch from turn 4/ }));
    expect(wired.onWatchFrom).toHaveBeenCalledWith(4);

    const without = props({ playOutNotice: notice, hasVariation: false });
    render(<PlayOutBar {...without} />);
    expect(screen.getAllByRole('button', { name: /Watch from turn/ })).toHaveLength(1);
  });

  test('a run that played nothing offers no watch button, also inside an open variation', () => {
    render(<PlayOutBar {...props({ playOutNotice: { text: 'Play-out stopped before its first turn.', watchTurn: null }, hasVariation: true })} />);
    expect(screen.getByRole('status')).toHaveTextContent('Play-out stopped before its first turn.');
    expect(screen.queryByRole('button', { name: /Watch from turn/ })).toBeNull();
  });

  test('the fast option is a checkbox beside the start button; a running fast play-out says so', async () => {
    const wired = props();
    const { rerender } = render(<PlayOutBar {...wired} />);
    const fast = screen.getByRole('checkbox', { name: /Fast play-out/ });
    expect(fast).not.toBeChecked();
    await userEvent.click(fast);
    expect(wired.onFastPlayOutChange).toHaveBeenCalledWith(true);

    rerender(<PlayOutBar {...wired} fastPlayOut playOut={{ active: true }} />);
    expect(screen.getByText(/Engine play-out running/)).toHaveTextContent('fast');
    expect(screen.queryByRole('checkbox', { name: /Fast play-out/ })).toBeNull();

    rerender(<PlayOutBar {...wired} playOut={{ active: true }} />);
    expect(screen.getByText(/Engine play-out running/)).not.toHaveTextContent('fast');
  });

  test('the fast option names where it saves time, per game type', () => {
    const { rerender } = render(<PlayOutBar {...props()} />);
    const title = () => screen.getByRole('checkbox', { name: /Fast play-out/ }).closest('label')?.getAttribute('title');
    expect(title()).toBe('The depth-1 matrix search evaluates every turn of the run instead of the Auto line. It runs much faster where Auto would run the tree search (doubles: every turn; singles: once 25% of all Pokémon have fainted) and reads weaker there: the tree looks several turns ahead, the matrix one turn.');
    localStorage.setItem('ps-replay-interceptor:search-budget', 'doubles-tree-from=0.25');
    onTestFinished(() => localStorage.removeItem('ps-replay-interceptor:search-budget'));
    rerender(<PlayOutBar {...props()} />);
    expect(title()).toContain('(doubles: once 25% of all Pokémon have fainted; singles: once 25% of all Pokémon have fainted)');
  });

  test('the notice hides while a new run is active', () => {
    render(<PlayOutBar {...props({ playOut: { active: true }, playOutNotice: { text: 'old', watchTurn: 2 } })} />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
