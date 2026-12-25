import { afterEach, describe, expect, test, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { VariationPanel } from '../../../src/components/VariationPanel';
import { useBranchSaveShare } from '../../../src/components/useBranchSaveShare';
import { decodeBranchShare, readShare, savedBranchKey } from '../../../src/lib/branch-share';
import type { GameSharePayload } from '../../../src/lib/new-game/share';
import { savedRecord } from '../fixtures/saved-game';
import type { BranchHistoryEntry } from '../../../src/hooks/useBranch';
import { replayFixture, singlesReplay } from '../fixtures/replay';

const replayData = singlesReplay();
const { snapshots } = replayFixture('singles');

function Panel({ branchHistory = history, finalLog = '|turn|3', data = replayData, game }: {
  branchHistory?: BranchHistoryEntry[]; finalLog?: string; data?: typeof replayData; game?: Parameters<typeof useBranchSaveShare>[0]['game'];
}) {
  const slots = useBranchSaveShare({ replayData: data, branchTurn: 2, history: branchHistory, finalLog, game });
  return (
    <VariationPanel
      branchStartTurn={2} history={branchHistory} snapshots={snapshots} slots={slots}
      span={null} viewTurn={2} maxTurn={10} viewingVariation={false} playOut={null} onDiscard={() => {}}
    />
  );
}
const toggle = () => screen.getByRole('button', { name: /Variation moves/ });
const openPanel = () => userEvent.click(toggle());
const history: BranchHistoryEntry[] = [{
  turnNumber: 2, p1Choice: 'move earthquake', p2Choice: 'move leechseed',
  p1Active: null, p1ActiveSlots: [], p2Active: null, p2ActiveSlots: [], p1Pokemon: [], p2Pokemon: [],
}];

afterEach(() => {
  vi.restoreAllMocks();
});

const SAVED_NOTICE = 'Saved. The saved branches are listed under Variation moves.';

describe('the save and share buttons of the variation panel', () => {
  test('both buttons stand in the control row above the move list, with their explanation in the tooltip, and no Save / Share panel remains', () => {
    render(<Panel />);
    const row = toggle().parentElement!.previousElementSibling!;
    const save = screen.getByRole('button', { name: 'Save Branch' });
    const share = screen.getByRole('button', { name: 'Copy Share Link' });
    expect(row).toContainElement(save);
    expect(row).toContainElement(share);
    expect(toggle()).not.toContainElement(save);
    expect(save).toHaveAttribute('title', 'Stores the replay id, branch turn, choices and final branch log in this browser.');
    expect(share).toHaveAttribute('title', 'Copies a link that opens this branch read-only.');
    expect(screen.queryByText('Save / Share Branch')).toBeNull();
  });

  test('a share link encodes the branch and lands in the clipboard; the field shows under the line while the history is closed', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<Panel />);
    expect(screen.queryByLabelText('Branch share link')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Copy Share Link' }));
    const link = screen.getByLabelText('Branch share link') as HTMLInputElement;
    expect(toggle()).toHaveAttribute('aria-expanded', 'false');
    expect(link).toBeVisible();
    expect(link.value).toMatch(/#branch=/);
    const payload = decodeBranchShare(link.value.split('#branch=')[1]);
    expect(payload).toMatchObject({ version: 1, replayId: replayData.id, branchTurn: 2, finalLog: '|turn|3', choices: [{ turnNumber: 2, p1Choice: 'move earthquake', p2Choice: 'move leechseed' }] });
    await waitFor(() => expect(screen.getByText('Copied to clipboard.')).toBeVisible());
    expect(writeText).toHaveBeenCalledWith(link.value);
  });

  test('a field that was filled follows the variation when it changes: the new link, and no "Copied" for the one the clipboard holds', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const { rerender } = render(<Panel />);
    await userEvent.click(screen.getByRole('button', { name: 'Copy Share Link' }));
    await waitFor(() => expect(screen.getByText('Copied to clipboard.')).toBeVisible());
    const first = (screen.getByLabelText('Branch share link') as HTMLInputElement).value;

    const replaced: BranchHistoryEntry[] = [{ ...history[0], p1Choice: 'move stealthrock', p2Choice: 'move shadowball' }];
    rerender(<Panel branchHistory={replaced} />);
    const link = (screen.getByLabelText('Branch share link') as HTMLInputElement).value;
    expect(link).not.toBe(first);
    expect(decodeBranchShare(link.split('#branch=')[1])).toMatchObject({ choices: [{ p1Choice: 'move stealthrock', p2Choice: 'move shadowball' }] });
    expect(screen.queryByText('Copied to clipboard.')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Copy Share Link' }));
    await waitFor(() => expect(screen.getByText('Copied to clipboard.')).toBeVisible());
    const copied = (screen.getByLabelText('Branch share link') as HTMLInputElement).value;
    expect(writeText).toHaveBeenLastCalledWith(copied);
    expect(decodeBranchShare(copied.split('#branch=')[1])).toMatchObject({ choices: [{ p1Choice: 'move stealthrock', p2Choice: 'move shadowball' }] });
  });

  test('saving stores the branch per replay; a save while the history is closed says so in one line, and the list sits in the open body', async () => {
    render(<Panel />);
    await userEvent.click(screen.getByRole('button', { name: 'Save Branch' }));
    const stored = JSON.parse(localStorage.getItem(savedBranchKey(replayData.id))!) as unknown[];
    expect(stored).toHaveLength(1);
    expect(screen.getByText(SAVED_NOTICE)).toBeVisible();
    expect(screen.getByText(/Turn 2 branch, 1 choice\b/)).not.toBeVisible();

    await openPanel();
    expect(screen.queryByText(SAVED_NOTICE)).toBeNull();
    expect(screen.getByText(/Turn 2 branch, 1 choice\b/)).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(window.location.hash).toMatch(/^#branch=/);
    window.history.replaceState(null, '', '/');

    await userEvent.click(screen.getByRole('button', { name: 'Delete saved branch from turn 2' }));
    expect(screen.queryByText(/Turn 2 branch/)).toBeNull();
    expect(JSON.parse(localStorage.getItem(savedBranchKey(replayData.id)) ?? '[]')).toHaveLength(0);
  });

  test('a browser that refuses the write says the branch is not saved and lists no row', async () => {
    const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    render(<Panel />);
    await userEvent.click(screen.getByRole('button', { name: 'Save Branch' }));
    expect(screen.getByText('Not saved: this browser refused to store the branch.')).toBeVisible();
    expect(screen.queryByText(SAVED_NOTICE)).toBeNull();
    await openPanel();
    expect(screen.queryByText(/Turn 2 branch/)).toBeNull();
    refuse.mockRestore();
  });

  test('a save while the history is open shows the row and no notice', async () => {
    render(<Panel />);
    await openPanel();
    await userEvent.click(screen.getByRole('button', { name: 'Save Branch' }));
    expect(screen.getByText(/Turn 2 branch, 1 choice\b/)).toBeVisible();
    expect(screen.queryByText(SAVED_NOTICE)).toBeNull();
  });

  test('saving twice lists two rows, and one Delete removes one of them', async () => {
    render(<Panel />);
    await userEvent.click(screen.getByRole('button', { name: 'Save Branch' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save Branch' }));
    await openPanel();
    expect(screen.getAllByText(/Turn 2 branch, 1 choice\b/)).toHaveLength(2);
    expect(JSON.parse(localStorage.getItem(savedBranchKey(replayData.id))!)).toHaveLength(2);

    await userEvent.click(screen.getAllByRole('button', { name: 'Delete saved branch from turn 2' })[0]);
    expect(screen.getAllByText(/Turn 2 branch, 1 choice\b/)).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem(savedBranchKey(replayData.id))!)).toHaveLength(1);
  });

  test('saved branches of the replay show up on mount, in the body, and with no notice', async () => {
    localStorage.setItem(savedBranchKey(replayData.id), JSON.stringify([{
      version: 1, replayId: replayData.id, format: replayData.format, formatid: replayData.formatid, players: replayData.players,
      branchTurn: 4, createdAt: new Date(2026, 8, 5, 20, 3).toISOString(), choices: [], finalLog: '|turn|4',
    }]));
    render(<Panel branchHistory={[]} finalLog="" />);
    expect(screen.getByText(/Turn 4 branch, 0 choices/)).not.toBeVisible();
    expect(screen.queryByText(SAVED_NOTICE)).toBeNull();
    await openPanel();
    expect(screen.getByText(/Turn 4 branch, 0 choices/)).toBeVisible();
    expect(screen.getByText(/Turn 4 branch, 0 choices/)).toHaveTextContent('Turn 4 branch, 0 choices 5 Sep 2026, 20:03');
  });
});

describe('a new game in the history panel', () => {
  const choice = (name: string) => [{ kind: 'move' as const, moveId: name.toLowerCase().replace(/\W/g, ''), moveName: name }];
  const turn: BranchHistoryEntry = { ...history[0], kind: 'turn', p1SlotChoices: choice('Earthquake'), p2SlotChoices: choice('Protect') };
  const stand = { turn: 3, line: 'variation' as const };

  async function gamePanel() {
    const record = await savedRecord(['Alice', 'Bob'], 2);
    const data = { ...replayData, id: record.id, formatid: record.format, format: record.formatName };
    render(<Panel data={data} branchHistory={[turn]} game={{ record, view: stand }} />);
    return record;
  }

  test('Copy Share Link is there: the link is version 2 with the game, the open branch and the turn the sharer stands on, the clipboard gets it', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const record = await gamePanel();
    const share = screen.getByRole('button', { name: 'Copy Share Link' });
    expect(share).toHaveAttribute('title', 'Copies a link that opens this game and its open branch at this turn.');
    expect(screen.getByRole('button', { name: 'Save Branch' })).toHaveAttribute('title', "Stores this game's branch in this browser.");
    await userEvent.click(share);
    const link = (screen.getByLabelText('Branch share link') as HTMLInputElement).value;
    const read = readShare(link.split('#branch=')[1]);
    expect(read.kind).toBe('game');
    const payload = (read as { payload: GameSharePayload }).payload;
    expect(payload).toMatchObject({ gameId: record.id, format: record.format, seed: record.seed, view: stand, branchTurn: 2, variation: { startTurn: 2, entries: [[['Earthquake'], ['Protect']]] } });
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(link));
  });

  test('a saved branch is a row of the game: its words match a replay branch, Open goes through the version 2 link, Delete removes it', async () => {
    const record = await gamePanel();
    await userEvent.click(screen.getByRole('button', { name: 'Save Branch' }));
    const stored = JSON.parse(localStorage.getItem(savedBranchKey(record.id))!) as GameSharePayload[];
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ version: 2, gameId: record.id });
    await openPanel();
    expect(screen.getByText(/Turn 2 branch, 1 choice\b/)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const hash = window.location.hash;
    expect(hash).toMatch(/^#branch=/);
    expect(readShare(hash.slice('#branch='.length)).kind).toBe('game');
    window.history.replaceState(null, '', '/');
    await userEvent.click(screen.getByRole('button', { name: 'Delete saved branch from turn 2' }));
    expect(JSON.parse(localStorage.getItem(savedBranchKey(record.id)) ?? '[]')).toHaveLength(0);
  });
});
