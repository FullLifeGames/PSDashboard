import { describe, expect, test, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ExecuteButton } from '../../../../src/components/dock/ExecuteButton';
import { loadSimMods } from '../../../../src/lib/lazy/branch-engine';
import { RawLogToggle } from '../../../../src/components/dock/RawLogToggle';
import { diceBattle, setOf } from '../../fixtures/dice-battle';

describe('ExecuteButton', () => {
  test('waits for every slot and names what is missing, runs the turn, and shows the running turn', async () => {
    const onClick = vi.fn();
    const { rerender } = render(<ExecuteButton ready={false} executing={false} label="Select P2 choice" onClick={onClick} />);
    expect(screen.getByRole('button', { name: 'Select P2 choice' })).toBeDisabled();
    expect(screen.getByRole('button')).not.toHaveClass('ps-execute-btn-ready');

    rerender(<ExecuteButton ready executing={false} label="Execute Turn" onClick={onClick} />);
    expect(screen.getByRole('button', { name: 'Execute Turn' })).toHaveClass('ps-execute-btn-ready');
    await userEvent.click(screen.getByRole('button', { name: 'Execute Turn' }));
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(<ExecuteButton ready executing label="Execute Turn" onClick={onClick} />);
    expect(screen.getByRole('button', { name: 'Executing…' })).toBeDisabled();
    expect(screen.getByRole('button')).not.toHaveClass('ps-execute-btn-ready');
  });
});

describe('ExecuteButton, waiting for the engine', () => {
  test('a pending fill keeps Execute pressable; a queued Execute reads "Waits for engine…" and cannot be pressed again', async () => {
    const onClick = vi.fn();
    const { rerender } = render(<ExecuteButton ready executing={false} label="Execute Turn" onClick={onClick} />);
    rerender(<ExecuteButton ready executing={false} waits label="Execute Turn" onClick={onClick} />);
    expect(screen.getByRole('button', { name: 'Waits for engine…' })).toBeDisabled();
    expect(screen.getByRole('button')).not.toHaveClass('ps-execute-btn-ready');
    expect(screen.getByRole('button')).toHaveAttribute('aria-busy', 'true');
    await userEvent.click(screen.getByRole('button'));
    expect(onClick).not.toHaveBeenCalled();
    rerender(<ExecuteButton ready executing waits label="Execute Turn" onClick={onClick} />);
    expect(screen.getByRole('button', { name: 'Executing…' })).toBeDisabled();
  });
});

describe('RawLogToggle', () => {
  test('opens the protocol log without chat, split, and timestamp lines', async () => {
    render(<RawLogToggle log={['|turn|1', '|c|☆Alice|gl', '|split|p1', '|t:|1700000000', '|move|p1a: Garchomp|Earthquake|p2a: Ferrothorn']} />);
    expect(screen.queryByText(/\|turn\|1/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Show Raw Protocol Log' }));
    const log = screen.getByText(/\|turn\|1/);
    expect(log).toHaveTextContent('|move|p1a: Garchomp|Earthquake|p2a: Ferrothorn');
    expect(log.textContent).not.toMatch(/\|c\||\|split\||\|t:\|/);
    await userEvent.click(screen.getByRole('button', { name: 'Hide Raw Protocol Log' }));
    expect(screen.queryByText(/\|turn\|1/)).toBeNull();
  });

  test.each([
    ['singles', 'gen9championscustomgame', 1],
    ['doubles', 'gen9championsdoublescustomgame', 2],
  ] as const)('leaves out the |debug| lines a %s Champions game writes', async (_, format, slots) => {
    await loadSimMods(format);
    const team = ['Snorlax', 'Blissey'].slice(0, slots).map(species => setOf(species, ['protect']));
    const battle = diceBattle({ p1: team, p2: team, format });
    for (let turn = 0; turn < 2; turn++) for (const side of ['p1', 'p2'] as const) battle.choose(side, team.map(() => 'move protect').join(', '));
    expect(battle.log.some(line => line.startsWith('|debug|'))).toBe(true);
    render(<RawLogToggle log={battle.log} />);
    await userEvent.click(screen.getByRole('button', { name: 'Show Raw Protocol Log' }));
    expect(screen.getByText(/\|turn\|3/).textContent).not.toContain('|debug|');
  });
});
