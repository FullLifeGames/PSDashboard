import { describe, expect, test, vi } from 'vitest';
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { inferOpponentTeam, parsePastedTeam, applyPastedTeam, type ReplayData } from '@fulllifegames/replay-core';
import { useTeamKnowledge, type TeamKnowledgeInputs } from '../../../src/hooks/useTeamKnowledge';
import { missingMovesReader } from '../../../src/lib/logged-moves';
import { TeamEditor } from '../../../src/components/TeamEditor';
import { replayData as fixtureReplay } from '../fixtures/replay';
import { fakeReplayWorkerClient } from '../fixtures/worker';

const replayOf = (lines: string[]): ReplayData => ({ ...fixtureReplay('singles'), id: 'logged-moves', log: lines.join('\n') });

const singles = replayOf([
  '|gametype|singles', '|gen|9', '|tier|[Gen 9] OU',
  '|switch|p1a: Noivern|Noivern, M|100/100', '|switch|p2a: Gholdengo|Gholdengo|100/100', '|turn|1',
  '|move|p1a: Noivern|Air Slash|p2a: Gholdengo', '|move|p2a: Gholdengo|Recover|p2a: Gholdengo', '|turn|2',
  '|move|p1a: Noivern|Roost|p1a: Noivern',
]);
const vgc = replayOf([
  '|gametype|doubles', '|gen|9', '|tier|[Gen 9] VGC 2025 Reg I',
  '|switch|p1a: Noivern|Noivern, L50, M|100/100', '|switch|p1b: Amoonguss|Amoonguss, L50, F|100/100',
  '|switch|p2a: Gholdengo|Gholdengo, L50|100/100', '|switch|p2b: Ditto|Ditto, L50|100/100', '|turn|1',
  '|move|p1a: Noivern|Air Slash|p2a: Gholdengo', '|move|p1b: Amoonguss|Spore|p2b: Ditto', '|move|p2a: Gholdengo|Recover|p2a: Gholdengo',
]);

const NOIVERN = 'Noivern\n- Hurricane\n- Protect';
const NOIVERN_FULL = 'Noivern\n- Air Slash\n- Roost\n- Protect';
const NOIVERN_VGC = 'Noivern\n- Air Slash\n- Protect';

function inputs(replay: ReplayData, overrides: Partial<TeamKnowledgeInputs> = {}): TeamKnowledgeInputs {
  return {
    replayData: replay, p1Info: inferOpponentTeam(replay.log, 'p1'), opponentInfo: inferOpponentTeam(replay.log, 'p2'),
    observations: [], speedOrders: [], hpEvidence: [],
    usageStats: { stats: null, loading: false, error: null }, setAssumptions: { assumptions: null, loading: false, error: null },
    onTeamsEdited: vi.fn(), replayWorker: fakeReplayWorkerClient(() => []).client,
    ...overrides,
  };
}

async function pasted(replay: ReplayData, paste: string) {
  localStorage.clear();
  const wired = inputs(replay);
  const hook = renderHook(() => useTeamKnowledge(wired));
  await waitFor(() => expect(hook.result.current.missingMoves).not.toBeNull(), { timeout: 30_000 });
  act(() => hook.result.current.handleTeamLoad(paste));
  return hook;
}

const loaded = (count: number) => `Team loaded (${count} Pokémon, ${count} match this replay)`;

describe('the paste status names a logged move the set lacks', () => {
  test.each([
    { label: 'singles, two moves of one Pokémon', replay: singles, paste: NOIVERN, hint: 'Noivern (Air Slash, Roost)' },
    { label: 'VGC, one move each of two Pokémon', replay: vgc, paste: `${NOIVERN}\n\nAmoonguss\n- Protect`, hint: 'Noivern (Air Slash), Amoonguss (Spore)' },
  ])('$label', async ({ replay, paste, hint }) => {
    const { result } = await pasted(replay, paste);
    expect(result.current.teamPasteStatus).toBe(`${loaded(parsePastedTeam(paste).length)}. Used in this replay, not in the set: ${hint}`);
    expect(result.current.effectiveP1Info!.pokemon[0].moves.map(move => move.name)).toEqual(['Hurricane', 'Protect']);
  });

  test.each([
    { label: 'singles', replay: singles, paste: NOIVERN_FULL },
    { label: 'VGC', replay: vgc, paste: NOIVERN_VGC },
  ])('$label: a set with the logged moves reads as before, and a new paste drops the hint', async ({ replay, paste }) => {
    const { result } = await pasted(replay, NOIVERN);
    expect(result.current.teamPasteStatus).toContain('Used in this replay');
    act(() => result.current.handleTeamLoad(paste));
    expect(result.current.teamPasteStatus).toBe(loaded(1));
    act(() => result.current.handleTeamLoad(''));
    expect(result.current.teamPasteStatus).toBeNull();
  });

  test('a saved edit of the opponent is named as the opponent\'s, without a paste', async () => {
    const { result } = await pasted(singles, '');
    const edited = applyPastedTeam(result.current.effectiveP2Info!, parsePastedTeam('Gholdengo\n- Shadow Ball')).info;
    act(() => result.current.saveTeam('p2', edited));
    expect(result.current.teamPasteStatus).toBe('Used in this replay, not in the set: opponent\'s Gholdengo (Recover)');
  });

  test.each([
    { species: 'Zacian', item: 'Rusted Sword', own: 'Behemoth Blade' },
    { species: 'Zamazenta', item: 'Rusted Shield', own: 'Behemoth Bash' },
  ])('$species-Crowned: the pasted Iron Head is the logged $own', async ({ species, item, own }) => {
    const replay = replayOf([
      '|gametype|doubles', '|gen|9', '|tier|[Gen 9] VGC 2025 Reg I', `|poke|p1|${species}-*|`,
      `|switch|p1a: Dog|${species}-Crowned, L50|100/100`, '|turn|1', `|move|p1a: Dog|${own}|p2a: X`,
    ]);
    const { result } = await pasted(replay, `${species}-Crowned @ ${item}\n- Iron Head\n- Protect`);
    expect(result.current.teamPasteStatus).toBe(loaded(1));
    act(() => result.current.handleTeamLoad(`${species}-Crowned @ ${item}\n- Protect`));
    expect(result.current.teamPasteStatus).toBe(`${loaded(1)}. Used in this replay, not in the set: ${species}-Crowned (${own})`);
  });

  test('a typed Hidden Power holds the logged one', async () => {
    const replay = replayOf(['|gametype|singles', '|gen|7', '|switch|p1a: Noivern|Noivern|100/100', '|turn|1', '|move|p1a: Noivern|Hidden Power|p2a: X']);
    const { result } = await pasted(replay, 'Noivern\n- Hidden Power [Fire]');
    expect(result.current.teamPasteStatus).toBe(loaded(1));
    act(() => result.current.handleTeamLoad('Noivern\n- Protect'));
    expect(result.current.teamPasteStatus).toBe(`${loaded(1)}. Used in this replay, not in the set: Noivern (Hidden Power)`);
  });

  test('a move only the posted team sheet lists was not used', async () => {
    const sheet = 'Noivern||||AirSlash,Roost,Taunt,Protect|||M|||50|';
    const replay = replayOf([...vgc.log.split('\n'), `|showteam|p1|${sheet}`]);
    const { result } = await pasted(replay, NOIVERN_VGC);
    expect(result.current.teamPasteStatus).toBe(loaded(1));
    act(() => result.current.handleTeamLoad('Noivern\n- Protect'));
    expect(result.current.teamPasteStatus).toBe(`${loaded(1)}. Used in this replay, not in the set: Noivern (Air Slash)`);
  });

  test.fails.each([
    { label: 'singles', tier: '[Gen 9] OU', gametype: 'singles', level: '' },
    { label: 'VGC', tier: '[Gen 9] VGC 2025 Reg I', gametype: 'doubles', level: ', L50' },
  ])('$label: a move used under a broken disguise is the Zoroark\'s, not the shown Pokémon\'s', async ({ tier, gametype, level }) => {
    const replay = replayOf([
      `|gametype|${gametype}`, '|gen|9', `|tier|${tier}`, `|poke|p1|Zoroark${level}|`, `|poke|p1|Latios${level}|`,
      `|switch|p1a: Latios|Latios${level}|100/100`, '|turn|1', '|move|p1a: Latios|Night Daze|p2a: X',
      `|replace|p1a: Zoroark|Zoroark${level}`, '|-end|p1a: Zoroark|Illusion',
    ]);
    const { result } = await pasted(replay, 'Latios\n- Psyshock\n\nZoroark\n- Protect');
    expect(result.current.teamPasteStatus).toBe(`${loaded(2)}. Used in this replay, not in the set: Zoroark (Night Daze)`);
  });
});

describe('the set editor\'s chip for a logged move the set lacks', () => {
  test.each([
    { label: 'singles', replay: singles, format: 'gen9ou' },
    { label: 'VGC', replay: vgc, format: 'gen9vgc2025regi' },
  ])('$label: it stands beside the set\'s moves and goes once the move is added', async ({ replay, format }) => {
    const read = missingMovesReader(replay.log);
    const info = applyPastedTeam(inferOpponentTeam(replay.log, 'p1'), parsePastedTeam(NOIVERN)).info;
    render(<TeamEditor title="Edit Player" teamInfo={info} gen={9} format={format} onSave={vi.fn()} onClose={vi.fn()}
      missingMoves={entry => read('p1', entry)} />);
    const chip = screen.getByText('Air Slash').closest('span')!;
    expect(within(chip).getByText('used in replay, not in set')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove Air Slash from Noivern' })).toBeNull();

    const field = screen.getAllByPlaceholderText('Add move...')[0];
    await userEvent.type(field, 'Air Slash{Enter}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove Air Slash from Noivern' })).toBeInTheDocument());
    expect(screen.getByText('Air Slash').closest('span')).not.toHaveTextContent('not in set');
  }, 60_000);
});
