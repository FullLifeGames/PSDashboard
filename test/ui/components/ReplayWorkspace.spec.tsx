import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { toId } from '@fulllifegames/replay-core';
import type { AppController } from '../../../src/hooks/useAppController';
import { replayData, type ReplayKind } from '../fixtures/replay';
import { stubReplayFetch } from '../fixtures/network';
import { realReplayWorkerClient } from '../fixtures/worker';
import { historyOfKept, keepVariation, loadKeptVariation } from '../../../src/lib/kept-variation-store';

const worker = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('../fixtures/worker').realReplayWorkerClient> }));
vi.mock('../../../src/hooks/useReplayWorker', () => ({ useReplayWorker: () => worker.current!.client }));
vi.mock('../../../src/lib/pokemon-options', () => ({ getMovePool: async () => ['Dragon Claw'] }));

const { useAppController } = await import('../../../src/hooks/useAppController');
const { ReplayWorkspace } = await import('../../../src/components/ReplayWorkspace');

function Workspace({ latestRef }: { latestRef: { current: AppController | null } }) {
  const app = useAppController();
  useEffect(() => { latestRef.current = app; });
  const replay = app.ctx.replay.replayData;
  return replay ? <ReplayWorkspace app={app} replayData={replay} /> : <p>No replay loaded</p>;
}

beforeEach(() => {
  worker.current = realReplayWorkerClient();
  window.history.replaceState(null, '', '/');
  let counter = 0;
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => `blob:test/${++counter}`), revokeObjectURL: vi.fn() }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function mountLoaded(kind: ReplayKind, link?: (id: string) => string) {
  const replay = replayData(kind);
  stubReplayFetch([replay]);
  const latest = { current: null as AppController | null };
  render(<Workspace latestRef={latest} />);
  expect(screen.getByText('No replay loaded')).toBeInTheDocument();
  await act(async () => { await latest.current!.ctx.replay.loadReplay(link ? link(replay.id) : replay.id); });
  await waitFor(() => expect(latest.current!.engine.smogonPending).toBe(false));
  return { app: () => latest.current!, replay };
}

const PASSWORD = 'abc123';
const privateFixture = (kind: ReplayKind) => ({ ...replayData(kind), password: PASSWORD });
const fullLink = (replay: { id: string; password?: string }) => `${replay.id}-${replay.password}pw`;

const sideLabels = () => [...document.querySelectorAll('.ps-dock-label')].map(label => label.textContent);
const chip = (label: string) => screen.getByRole('button', { name: new RegExp(`^${label}\\b`) });

const frameWindow = (title = 'PS Replay') => {
  const frame = screen.getByTitle(title) as HTMLIFrameElement;
  if (!(frame as unknown as { fakeWindow?: unknown }).fakeWindow) {
    const fakeWindow = { postMessage: vi.fn() };
    Object.defineProperty(frame, 'contentWindow', { configurable: true, value: fakeWindow });
    (frame as unknown as { fakeWindow: unknown }).fakeWindow = fakeWindow;
  }
  return (frame as unknown as { fakeWindow: object }).fakeWindow;
};
const reportSide = (source: object, side: string) => {
  const event = new MessageEvent('message', { data: { type: 'ps-side', side } });
  Object.defineProperty(event, 'source', { value: source });
  act(() => { window.dispatchEvent(event); });
};

describe('ReplayWorkspace: Turn 0 of a replay without Team Preview', () => {
  test.each(['singles', 'doubles'] as const)('%s: the T0 button, its title and the lead picker name the leads', async kind => {
    const replay = replayData(kind);
    replay.log = replay.log.split('\n').filter(line => !/^\|(poke|clearpoke|teampreview)/.test(line)).join('\n');
    stubReplayFetch([replay]);
    const latest = { current: null as AppController | null };
    render(<Workspace latestRef={latest} />);
    await act(async () => { await latest.current!.ctx.replay.loadReplay(replay.id); });
    const t0 = screen.getByRole('button', { name: 'T0' });
    expect(t0).toHaveAttribute('title', 'Turn 0: the leads. Pick different leads and play the game from the start.');
    await userEvent.click(t0);
    expect(await screen.findByText(/^Turn 0 · this format has no team preview/, {}, { timeout: 60_000 })).toBeInTheDocument();
    expect(screen.queryByText(/^Turn 0 · team preview/)).toBeNull();
  }, 120_000);
});

describe('ReplayWorkspace: the kept variation', () => {
  const move = (moveName: string) => ({ kind: 'move' as const, moveId: toId(moveName), moveName });
  const turn = (turnNumber: number) => ({
    turnNumber, kind: 'turn' as const, p1SlotChoices: [move('Swords Dance')], p2SlotChoices: [move('Sucker Punch')],
  });
  const keep = (turns: number) => keepVariation(replayData('singles').id, {
    version: 1, startTurn: 2, entries: Array.from({ length: turns }, (_, index) => turn(2 + index)), turns,
    updatedAt: new Date(2026, 11, 21, 12).getTime(), logLength: replayData('singles').log.length, tipHp: '',
  });
  const bar = () => screen.queryByRole('status', { name: 'Kept variation' });

  afterEach(() => localStorage.clear());

  test.each([[1, '1 turn'], [2, '2 turns']] as const)('a kept variation of %s is offered; Restore plays it and the bar goes', async (turns, words) => {
    keep(turns);
    const { app } = await mountLoaded('singles');
    expect(bar()).toHaveTextContent(`Your variation from turn 2 (${words}), played on 21 Dec 2026, 12:00, is still here.`);
    expect(app().ctx.branch.history).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Restore variation' }));
    await waitFor(() => expect(app().ctx.branch.history).toHaveLength(turns), { timeout: 60_000 });
    await waitFor(() => expect(bar()).toBeNull());
    expect(app().board.timeline.variationSpan).toMatchObject({ startTurn: 2, length: turns });
  }, 120_000);

  test.each([
    ['singles', 2, ['Swords Dance'], ['Sucker Punch']],
    ['doubles', 1, ['Protect', 'Protect'], ['Protect', 'Protect']],
  ] as const)('%s: Restore over another open variation asks first; Cancel leaves both as they were', async (kind, start, p1, p2) => {
    const replay = replayData(kind);
    const entryAt = (turnNumber: number) => ({ turnNumber, kind: 'turn' as const, p1SlotChoices: p1.map(move), p2SlotChoices: p2.map(move) });
    keepVariation(replay.id, {
      version: 1, startTurn: start, entries: [entryAt(start)], turns: 1, updatedAt: 0, logLength: replay.log.length, tipHp: '',
    });
    const { app } = await mountLoaded(kind);
    const stored = loadKeptVariation(replay.id);
    await act(async () => {
      await app().board.deviation.restoreVariation({
        startTurn: 1, history: historyOfKept([entryAt(1), entryAt(2)]), prefill: { p1Choices: [], p2Choices: [] }, pinnedTeams: null,
      });
    });
    await waitFor(() => expect(app().ctx.branch.history).toHaveLength(2), { timeout: 60_000 });
    const open = app().ctx.branch.history;

    await userEvent.click(screen.getByRole('button', { name: 'Restore variation' }));
    const question = screen.getByRole('alertdialog');
    expect(question).toHaveTextContent('Restore variation: replace the existing variation from turn 1 (2 turns)?');
    await userEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(app().ctx.branch.history).toBe(open);
    expect(loadKeptVariation(replay.id)).toEqual(stored);

    await userEvent.click(screen.getByRole('button', { name: 'Restore variation' }));
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Replace' }));
    await waitFor(() => expect(app().ctx.branch.history).toHaveLength(1), { timeout: 60_000 });
    expect(app().board.timeline.variationSpan).toMatchObject({ startTurn: start, length: 1 });
    await waitFor(() => expect(bar()).toBeNull());
  }, 180_000);

  test.each([['singles', 2], ['doubles', 1]] as const)('%s: a kept variation whose first turn no set can play ends on Restore, and its own bar says so', async (kind, start) => {
    const replay = replayData(kind);
    const unknown = Array.from({ length: kind === 'doubles' ? 2 : 1 }, () => move('Sacred Sword'));
    keepVariation(replay.id, {
      version: 1, startTurn: start, entries: [{ turnNumber: start, kind: 'turn', p1SlotChoices: unknown, p2SlotChoices: unknown }],
      turns: 1, updatedAt: 0, logLength: replay.log.length, tipHp: '',
    });
    await mountLoaded(kind);
    await userEvent.click(screen.getByRole('button', { name: 'Restore variation' }));
    await waitFor(() => expect(bar()).toHaveTextContent(`The variation from turn ${start} (1 turn) ended:`), { timeout: 60_000 });
    expect(bar()).toHaveTextContent('With other sets, Restore variation plays it again.');
    expect(screen.getAllByText(/The variation from turn/)).toHaveLength(1);
    expect(document.body).not.toHaveTextContent('is still here');
    expect(loadKeptVariation(replay.id)).not.toBeNull();
  }, 120_000);

  test('Discard on the bar asks first, then deletes', async () => {
    keep(2);
    const { replay } = await mountLoaded('singles');
    await userEvent.click(screen.getByRole('button', { name: 'Discard variation' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('The variation has 2 played turns. Discarding drops them.');
    expect(loadKeptVariation(replay.id)).not.toBeNull();
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard variation' }));
    expect(loadKeptVariation(replay.id)).toBeNull();
    expect(bar()).toBeNull();
  }, 90_000);

  test('Restore waits while the Smogon data loads', async () => {
    const replay = replayData('vgc');
    keepVariation(replay.id, { version: 1, startTurn: 1, entries: [turn(1)], turns: 1, updatedAt: 0, logLength: replay.log.length, tipHp: '' });
    const fetchMock = stubReplayFetch([replay]);
    const answer = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(input => (String(input).includes('replay.pokemonshowdown.com') ? answer(input) : new Promise<Response>(() => {})));
    const latest = { current: null as AppController | null };
    render(<Workspace latestRef={latest} />);
    await act(async () => { await latest.current!.ctx.replay.loadReplay(replay.id); });
    expect(screen.getByRole('button', { name: 'Restore variation' })).toBeDisabled();
  }, 90_000);
});

describe('ReplayWorkspace', () => {
  test('a loaded singles replay shows the top bar with the Load button, the battle frame, the timeline, the pickers, and the evaluation column', async () => {
    const { app, replay } = await mountLoaded('singles');
    expect(screen.getByRole('button', { name: 'Setup' })).toBeInTheDocument();
    expect(screen.getByTitle('PS Replay')).toHaveAttribute('src', expect.stringMatching(/^blob:/));
    expect(screen.getByRole('slider', { name: 'Timeline turn selector' })).toBeInTheDocument();
    expect(document.querySelector('.ps-main-left .ps-panel input[aria-label="Replay URL or ID"]')).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Replay URL or ID' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Game' }));
    expect((screen.getByRole('textbox', { name: 'Replay URL or ID' }) as HTMLInputElement).value).toContain(replay.id);
    expect(document.querySelector('.ps-topbar-actions .ps-loader-panel')).not.toBeNull();
    await userEvent.keyboard('{Escape}');
    expect(screen.getByText('Evaluation')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Let it play out/ })).toBeInTheDocument();
    expect(screen.getByText('Battle Statistics')).toBeInTheDocument();
    expect(screen.queryByText('Variation moves')).toBeNull();
    expect(screen.queryByTitle('Branch Simulation')).toBeNull();

    act(() => app().board.timeline.navigateTo({ turn: 2, line: 'main' }));
    await waitFor(() => expect(app().engine.pickerSimState).not.toBeNull(), { timeout: 30_000 });
    expect(sideLabels()).toEqual(['P1', 'P2']);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Execute Turn' })).toBeEnabled(), { timeout: 30_000 });
    expect(screen.getByText(/^Choices/)).toBeInTheDocument();
    expect(document.querySelector('.ps-main-left')!.lastElementChild).toHaveClass('ps-dock');
    expect(screen.queryByRole('button', { name: /^Advanced/ })).toBeNull();
    const toggle = await screen.findByRole('button', { name: 'Show Raw Protocol Log' }, { timeout: 30_000 });
    expect(toggle.closest('.ps-dock-log')!.nextElementSibling).toHaveClass('ps-dock');
    await userEvent.click(toggle);
    expect(document.querySelector('.ps-log')).toHaveTextContent('|turn|2');
  }, 90_000);

  test.each([
    ['singles', ['Swords Dance'], ['Sucker Punch']],
    ['doubles', ['Protect', 'Protect'], ['Protect', 'Protect']],
  ] as const)('%s: an open variation keeps its controls in one panel under the timeline, and the header names the viewed turn', async (kind, p1, p2) => {
    const move = (moveName: string) => ({ kind: 'move' as const, moveId: toId(moveName), moveName });
    const entryAt = (turnNumber: number) => ({ turnNumber, kind: 'turn' as const, p1SlotChoices: p1.map(move), p2SlotChoices: p2.map(move) });
    const { app } = await mountLoaded(kind);
    const playOut = () => screen.getByRole('button', { name: /Let it play out/ });
    const panel = () => document.querySelector<HTMLElement>('.ps-variation-panel');
    expect(panel()).toBeNull();
    expect(playOut().closest('.ps-main-right')).not.toBeNull();

    await act(async () => {
      await app().board.deviation.restoreVariation({
        startTurn: 1, history: historyOfKept([entryAt(1), entryAt(2)]), prefill: { p1Choices: [], p2Choices: [] }, pinnedTeams: null,
      });
    });
    await waitFor(() => expect(app().ctx.branch.history).toHaveLength(2), { timeout: 60_000 });
    expect(panel()!.parentElement!.previousElementSibling).toHaveClass('ps-branch-bar');
    const held = within(panel()!);
    expect(held.getByText('Variation from turn 1 · 2 turns')).toBeInTheDocument();
    expect(held.getByRole('group', { name: 'Line selector' })).toBeInTheDocument();
    for (const name of [/Let it play out/, 'Discard variation', 'Save Branch', 'Copy Share Link', /Variation moves/]) {
      expect(screen.getAllByRole('button', { name })).toHaveLength(1);
      expect(held.getByRole('button', { name })).toBeInTheDocument();
    }

    act(() => app().board.timeline.navigateTo({ turn: 2, line: 'variation' }));
    expect(document.querySelector('.ps-topbar')).toHaveTextContent('Turn 2 · Variation');
    await userEvent.click(held.getByRole('button', { name: 'Main line' }));
    expect(document.querySelector('.ps-topbar')).toHaveTextContent(`Turn ${Math.min(2, app().board.timeline.maxTurn)} · Main line`);

    await userEvent.click(held.getByRole('button', { name: 'Discard variation' }));
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard variation' }));
    await waitFor(() => expect(panel()).toBeNull());
    expect(playOut().closest('.ps-main-right')).not.toBeNull();
    expect(document.querySelector('.ps-topbar')).not.toHaveTextContent('· Main line');
  }, 180_000);

  test('a variation opens the branch panels; its first executed turn swaps the frame to the branch simulation; a pending confirm shows its banner', async () => {
    const { app } = await mountLoaded('singles');
    act(() => app().board.timeline.navigateTo({ turn: 2, line: 'main' }));
    act(() => app().board.deviation.requestDeviation(null));
    await waitFor(() => expect(app().analysis.showBranch).toBe(true), { timeout: 60_000 });
    expect(screen.getByRole('button', { name: /Variation moves/ })).toHaveAttribute('aria-expanded', 'false');
    const line = screen.getByRole('button', { name: /Variation moves/ }).parentElement!.previousElementSibling!;
    expect(line).toContainElement(screen.getByRole('button', { name: 'Save Branch' }));
    expect(line).toContainElement(screen.getByRole('button', { name: 'Copy Share Link' }));
    expect(line).toContainElement(screen.getByRole('button', { name: /Let it play out/ }));
    expect(screen.queryByText('Save / Share Branch')).toBeNull();
    // The engine fill starts a run at the variation's tip by itself, so the entry reads Cancel while it goes.
    expect(screen.getByRole('button', { name: /^(Evaluate|Cancel|Re-evaluate)$/ })).toBeInTheDocument();
    expect(screen.queryByText(/^Choices/)).toBeNull();
    expect(screen.getByTitle('PS Replay')).toBeInTheDocument();

    const sim = app().ctx.branch.simState!;
    const firstLegal = (moves: typeof sim.p1MovesBySlot[0]) => {
      const move = moves.find(candidate => !candidate.disabled)!;
      return { kind: 'move' as const, moveId: toId(move.name), moveName: move.name };
    };
    act(() => app().board.deviation.handleSetChoice('p1', firstLegal(sim.p1MovesBySlot[0]), 0));
    act(() => app().board.deviation.handleSetChoice('p2', firstLegal(sim.p2MovesBySlot[0]), 0));
    reportSide(frameWindow(), 'p2');
    expect(sideLabels()[0]).toBe('P2');
    await userEvent.click(screen.getByRole('button', { name: 'Execute Turn' }));
    await waitFor(() => expect(app().ctx.branch.history).toHaveLength(1), { timeout: 30_000 });
    expect(await screen.findByTitle('Branch Simulation', {}, { timeout: 10_000 })).toHaveAttribute('src', expect.stringMatching(/^blob:/));
    expect(screen.queryByTitle('PS Replay')).toBeNull();
    expect(app().board.timeline.viewingVariation).toBe(true);
    await waitFor(() => expect(sideLabels()[0]).toBe('P1'));
    reportSide(frameWindow('Branch Simulation'), 'p2');
    expect(sideLabels()[0]).toBe('P2');
    expect(screen.getByRole('button', { name: /Variation moves · 1 turn/ })).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(screen.getByRole('button', { name: /Variation moves/ }));
    expect(screen.getByRole('button', { name: /Main line \(turn 3\)/ })).toBeInTheDocument();

    const proceed = vi.fn();
    act(() => app().transients.setPendingConfirm({ message: 'Deviating here replaces your variation.', proceed }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Deviating here replaces your variation.');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(proceed).not.toHaveBeenCalled();
  }, 90_000);

  test('an armed Tera toggle falls back when the timeline moves to another position', async () => {
    const { app } = await mountLoaded('singles');
    // The snapshot approximation names no Tera type, so the toggles come with the exact position.
    const exactAt = async (turn: number) => {
      act(() => app().board.timeline.navigateTo({ turn, line: 'main' }));
      await waitFor(() => expect(app().engine.positionPicker?.source).toBe('stored'), { timeout: 60_000 });
      await waitFor(() => expect(app().engine.pickerSimState?.turnNumber).toBe(turn), { timeout: 30_000 });
    };
    const tera = () => screen.getAllByRole('button', { name: /^Tera \(/ })[0];
    const openTray = async () => {
      await userEvent.click(chip('P1'));
      await screen.findAllByRole('button', { name: /^Tera \(/ }, { timeout: 10_000 });
    };
    await exactAt(3);
    await exactAt(2);
    await openTray();
    await userEvent.click(tera());
    expect(tera()).toHaveAttribute('aria-pressed', 'true');
    await exactAt(3);
    expect(document.querySelector('.ps-tray')).toBeNull();
    await openTray();
    expect(sideLabels()).toEqual(['P1', 'P2']);
    expect(tera()).toHaveAttribute('aria-pressed', 'false');
  }, 90_000);

  test.each([['singles', 1], ['doubles', 2]] as const)('%s: the lead picker publishes its selection while the turn 0 view is open', async (kind, leads) => {
    const { app } = await mountLoaded(kind);
    expect(app().transients.leadPicks).toBeNull();
    act(() => app().board.timeline.handleGraphSelect(0));
    const published = () => app().transients.leadPicks;
    await waitFor(() => expect(published()).not.toBeNull());
    expect(published()!.p1).toHaveLength(leads);
    const before = published()!.p1;
    const benched = [...document.querySelectorAll<HTMLButtonElement>('.ps-lead-side button[aria-pressed="false"]')][0];
    await userEvent.click(benched);
    await waitFor(() => expect(published()!.p1).not.toEqual(before));
    act(() => app().board.timeline.navigateTo({ turn: 2, line: 'main' }));
    await waitFor(() => expect(published()).toBeNull());
  }, 90_000);

  test('a doubles replay renders two rows of two chips', async () => {
    const { app } = await mountLoaded('doubles');
    act(() => app().board.timeline.navigateTo({ turn: 2, line: 'main' }));
    await waitFor(() => expect(app().engine.pickerSimState).not.toBeNull(), { timeout: 30_000 });
    expect(sideLabels()).toEqual(['P1A', 'P1B', 'P2A', 'P2B']);
    expect([...document.querySelectorAll('.ps-dock-row')].map(row => row.querySelectorAll('.ps-dock-chip').length)).toEqual([2, 2]);
    expect(document.querySelector('.ps-dock-chip[data-empty="true"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Select all active choices' })).toBeDisabled();
  }, 90_000);
});

describe("ReplayWorkspace: the dock follows the frame's near side", () => {
  const firstRow = () => [...document.querySelector('.ps-dock-row')!.querySelectorAll('.ps-dock-label')].map(label => label.textContent);

  test('doubles at turn 2: a p2 report puts P2A and P2B on top, p1 brings P1 back, another window changes nothing', async () => {
    const { app } = await mountLoaded('doubles');
    act(() => app().board.timeline.navigateTo({ turn: 2, line: 'main' }));
    await waitFor(() => expect(app().engine.pickerSimState).not.toBeNull(), { timeout: 30_000 });
    expect(firstRow()).toEqual(['P1A', 'P1B']);
    const source = frameWindow();
    reportSide({}, 'p2');
    expect(firstRow()).toEqual(['P1A', 'P1B']);
    reportSide(source, 'p2');
    expect(firstRow()).toEqual(['P2A', 'P2B']);
    expect(sideLabels()).toEqual(['P2A', 'P2B', 'P1A', 'P1B']);
    reportSide(source, 'p1');
    expect(firstRow()).toEqual(['P1A', 'P1B']);
  }, 90_000);

  test('singles at turn 2: the first chip follows the report', async () => {
    const { app } = await mountLoaded('singles');
    act(() => app().board.timeline.navigateTo({ turn: 2, line: 'main' }));
    await waitFor(() => expect(app().engine.pickerSimState).not.toBeNull(), { timeout: 30_000 });
    expect(sideLabels()).toEqual(['P1', 'P2']);
    const source = frameWindow();
    reportSide(source, 'p2');
    expect(sideLabels()).toEqual(['P2', 'P1']);
    reportSide(source, 'p1');
    expect(sideLabels()).toEqual(['P1', 'P2']);
  }, 90_000);

  test.each(['singles', 'doubles'] as const)('a %s replay loaded with ?p2 shows P2 on top before any report', async kind => {
    const { app } = await mountLoaded(kind, id => `https://replay.pokemonshowdown.com/${id}?p2`);
    act(() => app().board.timeline.navigateTo({ turn: 2, line: 'main' }));
    await waitFor(() => expect(app().engine.pickerSimState).not.toBeNull(), { timeout: 30_000 });
    expect(app().ctx.replay.replayData?.viewpoint).toBe('p2');
    expect(sideLabels()[0]).toMatch(/^P2/);
    expect(sideLabels().at(-1)).toMatch(/^P1/);
  }, 90_000);

  test.each(['singles', 'doubles'] as const)('%s at turn 0: the lead picker lists the near side first', async kind => {
    const { app } = await mountLoaded(kind);
    act(() => app().board.timeline.handleGraphSelect(0));
    await waitFor(() => expect(document.querySelector('.ps-lead-side')).not.toBeNull());
    const leadLabels = () => [...document.querySelectorAll('.ps-lead-label')].map(label => label.textContent?.slice(0, 2));
    expect(leadLabels()).toEqual(['P1', 'P2']);
    const source = frameWindow();
    reportSide(source, 'p2');
    expect(leadLabels()).toEqual(['P2', 'P1']);
    reportSide(source, 'p1');
    expect(leadLabels()).toEqual(['P1', 'P2']);
  }, 90_000);

  test('the frames report their side and hide the two choosers, and keep the turn buttons', async () => {
    await mountLoaded('singles');
    const html = await (vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob).text();
    expect(html).toContain('trackSide');
    expect(html).toContain('.soundchooser');
    expect(html).not.toContain('[data-action="ffto"]');
  }, 90_000);

  describe('a private replay keeps its password in what points back at it', () => {
    test.each(['singles', 'doubles'] as const)('%s: the address and the loader field carry the full id, the replay keeps its short id', async kind => {
      const replay = privateFixture(kind);
      stubReplayFetch([replay]);
      const latest = { current: null as AppController | null };
      render(<Workspace latestRef={latest} />);
      await act(async () => { await latest.current!.ctx.replay.loadReplay(`https://replay.pokemonshowdown.com/${fullLink(replay)}?p2`); });
      await waitFor(() => expect(latest.current!.ctx.replay.replayData).not.toBeNull());
      expect(latest.current!.ctx.replay.replayData?.id).toBe(replay.id);
      expect(new URLSearchParams(window.location.search).get('replay')).toBe(`${fullLink(replay)}?p2`);
      expect(latest.current!.ctx.replay.loadedReplayUrl).toBe(`https://replay.pokemonshowdown.com/${fullLink(replay)}?p2`);
    }, 90_000);

    test.each(['singles', 'vgc'] as const)('%s: a ?replay=<full id>&turn=2 link lands on its turn', async kind => {
      const replay = privateFixture(kind);
      stubReplayFetch([replay]);
      window.history.replaceState(null, '', `/?replay=${fullLink(replay)}&turn=2`);
      const latest = { current: null as AppController | null };
      render(<Workspace latestRef={latest} />);
      await waitFor(() => expect(latest.current?.board.timeline.viewTurn).toBe(2), { timeout: 60_000 });
      expect(window.location.search).toBe(`?replay=${fullLink(replay)}&turn=2`);
    }, 90_000);

    test('loading the open private link again, with a variation open, asks and then restarts the replay (the compare is by full id; one rule for both game types)', async () => {
      const replay = privateFixture('singles');
      stubReplayFetch([replay]);
      const latest = { current: null as AppController | null };
      render(<Workspace latestRef={latest} />);
      await act(async () => { await latest.current!.ctx.replay.loadReplay(fullLink(replay)); });
      await waitFor(() => expect(latest.current!.engine.smogonPending).toBe(false));
      const app = () => latest.current!;
      act(() => app().board.timeline.navigateTo({ turn: 2, line: 'main' }));
      act(() => app().board.deviation.requestDeviation(null));
      await waitFor(() => expect(app().analysis.showBranch).toBe(true), { timeout: 60_000 });
      const sim = app().ctx.branch.simState!;
      const firstLegal = (moves: typeof sim.p1MovesBySlot[0]) => {
        const move = moves.find(candidate => !candidate.disabled)!;
        return { kind: 'move' as const, moveId: toId(move.name), moveName: move.name };
      };
      act(() => app().board.deviation.handleSetChoice('p1', firstLegal(sim.p1MovesBySlot[0]), 0));
      act(() => app().board.deviation.handleSetChoice('p2', firstLegal(sim.p2MovesBySlot[0]), 0));
      await userEvent.click(screen.getByRole('button', { name: 'Execute Turn' }));
      await waitFor(() => expect(app().ctx.branch.history).toHaveLength(1), { timeout: 30_000 });

      await userEvent.click(screen.getByRole('button', { name: 'Game' }));
      await userEvent.click(screen.getByRole('button', { name: 'Load' }));
      await userEvent.click((await screen.findAllByRole('button', { name: 'Discard variation' }))[0]);
      await waitFor(() => expect(app().ctx.branch.history).toHaveLength(0), { timeout: 30_000 });
      await waitFor(() => expect(app().ctx.replay.replayData?.id).toBe(replay.id));
    }, 120_000);
  });
});
