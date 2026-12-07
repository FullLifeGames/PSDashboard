import { describe, expect, test, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { winPctText, type EvalLine, type EvalResult, type SideAnalysis, type TurnAnalysis } from '@fulllifegames/eval-engine';
import { GameReviewPanel } from '../../../src/components/eval/GameReviewPanel';
import { RANK_TITLE, REPLY_OFF_TOP_TITLE, type LinesHost } from '../../../src/lib/line-view';
import { misplayedSide, turnAnalysis } from '../fixtures/analysis';
import { evalResult, rankedChoice } from '../fixtures/eval-result';
import type { WinPathsHost } from '../../../src/lib/win-paths-host';
import { doublesLine, DOUBLES_NAMES, playedLine, singlesLine, SINGLES_NAMES } from '../fixtures/lines';

const host = (onPlay = vi.fn()): LinesHost => ({ rules: { gen: 9, mod: undefined }, onPlay });
const topped = (labels: string[]) => labels.map((label, index) => rankedChoice(`move ${index + 1}`, label, 0.2 - index * 0.05));
const withLines = (kind: 'singles' | 'doubles', lines: EvalLine[]): EvalResult => ({
  ...evalResult(kind), lines,
  perSide: kind === 'singles'
    ? { p1: topped(['Draining Kiss', 'Surf']), p2: topped(['Hydro Pump', 'Hyper Voice']) }
    : { p1: topped([doublesLine.label]), p2: topped(['Sucker Punch → Terapagos + Protect']) },
});

const gradedP2 = (tier: 'inaccuracy' | 'mistake' | 'blunder'): SideAnalysis => {
  const best = rankedChoice('move 1', 'Hydro Pump', 0.1);
  const played = rankedChoice('move 2', 'Hyper Voice', tier === 'inaccuracy' ? 0.06 : -0.24);
  return { playedRaw: { kind: 'move', name: 'Hyper Voice' }, played, best, safe: best, regret: Math.round((best.ev - played.ev) * 100) / 100, tier };
};

function singlesGame() {
  const analyses: (TurnAnalysis | null)[] = Array.from({ length: 22 }, () => null);
  analyses[8] = turnAnalysis(9, { p1: misplayedSide('mistake') });
  analyses[19] = turnAnalysis(20, { p2: gradedP2('inaccuracy') });
  analyses[20] = turnAnalysis(21, { p2: gradedP2('blunder') });
  const results: (EvalResult | null)[] = analyses.map(() => null);
  results[19] = withLines('singles', [singlesLine, playedLine]);
  return { analyses, results };
}

describe('GameReviewPanel, singles', () => {
  test('the title, one list per player and the graded turns only', () => {
    const { analyses, results } = singlesGame();
    render(<GameReviewPanel open analyses={analyses} results={results} playerNames={SINGLES_NAMES} doubles={false} host={host()} />);
    expect(screen.getByText('Game review · what the engine would have played')).toBeInTheDocument();
    const tzon = screen.getByRole('group', { name: 'Tzon' });
    const pepito = screen.getByRole('group', { name: 'Pepitopalotin' });
    expect(within(tzon).getAllByRole('button', { name: /^T\d+$/ }).map(button => button.textContent)).toEqual(['T9']);
    expect(within(pepito).getAllByRole('button', { name: /^T\d+$/ }).map(button => button.textContent)).toEqual(['T20', 'T21']);
    expect(screen.queryByRole('button', { name: 'T1' })).toBeNull();
    expect(within(pepito).getByText(/inaccuracy/)).toBeInTheDocument();
    expect(within(pepito).getByText(/blunder/)).toBeInTheDocument();
    expect(within(tzon).getByText(/mistake/)).toBeInTheDocument();
  });

  test('a row shows the played and the engine value, and the engine and played line each with its play button', async () => {
    const { analyses, results } = singlesGame();
    const onPlay = vi.fn();
    render(<GameReviewPanel open analyses={analyses} results={results} playerNames={SINGLES_NAMES} doubles={false} host={host(onPlay)} />);
    const pepito = screen.getByRole('group', { name: 'Pepitopalotin' });
    expect(within(pepito).getByText('played Hyper Voice 53%')).toBeInTheDocument();
    expect(within(pepito).getAllByText('engine Hydro Pump 55%')).toHaveLength(2);
    expect(within(pepito).getByText("Hydro Pump vs Draining Kiss (Tzon's top choice), then Moonblast vs → Corviknight, then Moonblast vs Brave Bird")).toBeInTheDocument();
    expect(within(pepito).getByText("Hyper Voice vs Draining Kiss (Tzon's top choice)")).toBeInTheDocument();
    const plays = within(pepito).getAllByRole('button', { name: '▶ Play' });
    expect(plays).toHaveLength(2);
    expect(plays[0]).toHaveAttribute('title', expect.stringContaining('Hydro Pump: no crit (96%)'));
    await userEvent.click(plays[0]);
    expect(onPlay).toHaveBeenCalledWith(singlesLine, 20, 'review');
    await userEvent.click(plays[1]);
    expect(onPlay).toHaveBeenLastCalledWith(playedLine, 20, 'review');
  });

  test('the rank words of an answer further down carry the rank title on their line; the top choice carries the plain one', () => {
    const { analyses, results } = singlesGame();
    const { unmount } = render(<GameReviewPanel open analyses={analyses} results={results} playerNames={SINGLES_NAMES} doubles={false} host={host()} />);
    expect(screen.getByText(/Hyper Voice vs Draining Kiss \(Tzon's top choice\)/)).toHaveAttribute('title', RANK_TITLE);
    unmount();
    const second: EvalResult = { ...withLines('singles', [singlesLine, playedLine]), perSide: { p1: topped(['Surf', 'Draining Kiss']), p2: topped(['Hydro Pump']) } };
    render(<GameReviewPanel open analyses={analyses} results={results.map((result, index) => (index === 19 ? second : result))} playerNames={SINGLES_NAMES} doubles={false} host={host()} />);
    const line = screen.getByText(/Hyper Voice vs Draining Kiss \(Tzon's second choice in this search\)/);
    expect(line).toHaveAttribute('title', `${RANK_TITLE} ${REPLY_OFF_TOP_TITLE}`);
  });

  test('a click on the turn opens it', async () => {
    const { analyses, results } = singlesGame();
    const onSelectTurn = vi.fn();
    render(<GameReviewPanel open analyses={analyses} results={results} playerNames={SINGLES_NAMES} doubles={false} host={host()} onSelectTurn={onSelectTurn} />);
    await userEvent.click(screen.getByRole('button', { name: 'T21' }));
    expect(onSelectTurn).toHaveBeenCalledWith(21);
  });

  test('a graded turn without a line keeps its row and says so; without a play handler the lines show without buttons', () => {
    const { analyses, results } = singlesGame();
    const { rerender } = render(<GameReviewPanel open analyses={analyses} results={results} playerNames={SINGLES_NAMES} doubles={false} host={host()} />);
    const t21 = screen.getByRole('button', { name: 'T21' }).closest('.ps-eval-review-row') as HTMLElement;
    expect(within(t21).getByText('no line')).toBeInTheDocument();
    expect(within(t21).queryByRole('button', { name: '▶ Play' })).toBeNull();
    rerender(<GameReviewPanel open analyses={analyses} results={results} playerNames={SINGLES_NAMES} doubles={false} host={{ rules: { gen: 9, mod: undefined } }} />);
    expect(screen.queryByRole('button', { name: '▶ Play' })).toBeNull();
    expect(screen.getByText("Hyper Voice vs Draining Kiss (Tzon's top choice)")).toBeInTheDocument();
  });

  test('a player with no graded turn says so; a game with none says it once per player', () => {
    const analyses = [turnAnalysis(1), turnAnalysis(2), turnAnalysis(3)];
    render(<GameReviewPanel open analyses={analyses} results={[]} playerNames={SINGLES_NAMES} doubles={false} host={host()} />);
    expect(screen.getByText('Tzon: no inaccuracy, mistake or blunder.')).toBeInTheDocument();
    expect(screen.getByText('Pepitopalotin: no inaccuracy, mistake or blunder.')).toBeInTheDocument();
  });
});

describe('GameReviewPanel, doubles', () => {
  test('the pair\'s labels and the replacement stay in the line text; ▶ Play hands the line over', async () => {
    const analyses: (TurnAnalysis | null)[] = [null, null, null, turnAnalysis(4, { p1: { ...misplayedSide('mistake'), best: rankedChoice('move 1, move 2', doublesLine.label, 0.37) } })];
    const results: (EvalResult | null)[] = [null, null, null, withLines('doubles', [doublesLine])];
    const onPlay = vi.fn();
    render(<GameReviewPanel open analyses={analyses} results={results} playerNames={DOUBLES_NAMES} doubles host={host(onPlay)} />);
    const group = screen.getByRole('group', { name: 'pixelfrost' });
    expect(within(group).getByText(/then Mstr_Hawk replaces: → Zamazenta-Crowned, then pixelfrost: Fake Out → Zamazenta-Crowned \+ Protect/)).toBeInTheDocument();
    await userEvent.click(within(group).getByRole('button', { name: '▶ Play' }));
    expect(onPlay).toHaveBeenCalledWith(doublesLine, 4, 'review');
    expect(screen.getByText('Mstr_Hawk: no inaccuracy, mistake or blunder.')).toBeInTheDocument();
  });

  test('the rank words of an answer further down carry the rank title on their line', () => {
    const analyses: (TurnAnalysis | null)[] = [null, null, null, turnAnalysis(4, { p1: { ...misplayedSide('mistake'), best: rankedChoice('move 1, move 2', doublesLine.label, 0.37) } })];
    const result: EvalResult = { ...withLines('doubles', [doublesLine]), perSide: { p1: topped([doublesLine.label]), p2: topped(['Protect + Protect', 'Sucker Punch → Terapagos + Protect']) } };
    render(<GameReviewPanel open analyses={analyses} results={[null, null, null, result]} playerNames={DOUBLES_NAMES} doubles host={host(vi.fn())} />);
    const line = screen.getByText(/Mstr_Hawk: Sucker Punch → Terapagos \+ Protect \(Mstr_Hawk's second choice in this search\)/);
    expect(line).toHaveAttribute('title', `${RANK_TITLE} ${REPLY_OFF_TOP_TITLE}`);
  });

  test('a line is labelled "engine line:" or "played line:", so the head\'s "engine" is not repeated by its line', () => {
    const analyses: (TurnAnalysis | null)[] = [null, null, null, turnAnalysis(4, { p1: { ...misplayedSide('mistake'), best: rankedChoice('move 1, move 2', doublesLine.label, 0.37) } })];
    render(<GameReviewPanel open analyses={analyses} results={[null, null, null, withLines('doubles', [doublesLine])]} playerNames={DOUBLES_NAMES} doubles host={host(vi.fn())} />);
    expect(screen.getByText('engine line:')).toBeInTheDocument();
  });

  test('a line that stops before a replacement says why under its row', () => {
    const analyses: (TurnAnalysis | null)[] = [null, null, null, turnAnalysis(4, { p1: { ...misplayedSide('mistake'), best: rankedChoice('move 1, move 2', doublesLine.label, 0.37) } })];
    render(<GameReviewPanel open analyses={analyses} results={[null, null, null, withLines('doubles', [{ ...doublesLine, awaits: 'p1' }])]} playerNames={DOUBLES_NAMES} doubles host={host(vi.fn())} />);
    expect(screen.getByText(`The line stops before ${DOUBLES_NAMES[0]} sends in a replacement. Its end is the board before the switch-in.`)).toBeInTheDocument();
  });
});

const endgameHost = (extra: Partial<WinPathsHost> = {}): LinesHost & { winPaths: WinPathsHost } => ({
  rules: { gen: 9, mod: undefined },
  winPaths: { endgame: { loser: 'p2', turns: [23, 24] }, offered: { loser: 'p2', turns: [23, 24] }, run: null, unavailable: null, playedLabel: () => null, proofAt: () => null, show: vi.fn(), hide: vi.fn(), ...extra },
});

describe('GameReviewPanel, the Endgame row', () => {
  test('singles: one row for the player who lost, named by the first turn of the endgame; a click searches that turn', async () => {
    const { analyses, results } = singlesGame();
    const lined = endgameHost();
    render(<GameReviewPanel open analyses={analyses} results={results} playerNames={SINGLES_NAMES} doubles={false} host={lined} />);
    const group = screen.getByRole('group', { name: 'Endgame' });
    const button = within(group).getByRole('button', { name: 'Endgame · T23 · How could Pepitopalotin have won?' });
    await userEvent.click(button);
    expect(lined.winPaths.show).toHaveBeenCalledWith(23, 'review');
    expect(screen.queryByRole('button', { name: /How could Tzon have won/ })).toBeNull();
  });

  test('doubles: the same row for the loser of a doubles game', () => {
    render(<GameReviewPanel open analyses={[null, null, null, null]} results={[null, null, null, null]} playerNames={DOUBLES_NAMES} doubles host={endgameHost({ endgame: { loser: 'p1', turns: [8] } })} />);
    expect(screen.getByRole('button', { name: 'Endgame · T8 · How could pixelfrost have won?' })).toBeInTheDocument();
  });

  test('no row for a game that never reached its endgame, one without a loser or a host without the job', () => {
    const { analyses, results } = singlesGame();
    const { rerender } = render(<GameReviewPanel open analyses={analyses} results={results} playerNames={SINGLES_NAMES} doubles={false} host={endgameHost({ endgame: null })} />);
    expect(screen.queryByRole('group', { name: 'Endgame' })).toBeNull();
    rerender(<GameReviewPanel open analyses={analyses} results={results} playerNames={SINGLES_NAMES} doubles={false} host={host()} />);
    expect(screen.queryByRole('group', { name: 'Endgame' })).toBeNull();
  });

  test('with a search open the row closes it, and the panel stands under the row', async () => {
    const { analyses, results } = singlesGame();
    const lined = endgameHost({ run: { turn: 23, side: 'p2', steps: [], status: 'searching', from: 'review', question: 'lost' } });
    render(<GameReviewPanel open analyses={analyses} results={results} playerNames={SINGLES_NAMES} doubles={false} host={lined} />);
    const group = screen.getByRole('group', { name: 'Endgame' });
    expect(within(group).getByRole('region', { name: 'How could Pepitopalotin have won?' })).toBeInTheDocument();
    const button = within(group).getByRole('button', { name: 'Endgame · T23 · How could Pepitopalotin have won?' });
    expect(button).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(button);
    expect(lined.winPaths.hide).toHaveBeenCalled();
  });

  test('a search the turn card opened shows no panel under the review, and the row stays an open question', () => {
    const { analyses, results } = singlesGame();
    const lined = endgameHost({ run: { turn: 23, side: 'p2', steps: [], status: 'searching', from: 'card', question: 'lost' } });
    render(<GameReviewPanel open analyses={analyses} results={results} playerNames={SINGLES_NAMES} doubles={false} host={lined} />);
    const group = screen.getByRole('group', { name: 'Endgame' });
    expect(within(group).queryByRole('region')).toBeNull();
    expect(within(group).getByRole('button', { name: 'Endgame · T23 · How could Pepitopalotin have won?' })).toHaveAttribute('aria-expanded', 'false');
  });

  test('while the sets load the row is disabled and says why', () => {
    const { analyses, results } = singlesGame();
    render(<GameReviewPanel open analyses={analyses} results={results} playerNames={SINGLES_NAMES} doubles={false} host={endgameHost({ unavailable: 'Waiting for Smogon data.' })} />);
    const button = screen.getByRole('button', { name: /^Endgame/ });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', 'Waiting for Smogon data.');
  });
});

describe('GameReviewPanel, both numbers', () => {
  const SENTENCE = "A row's value averages every answer and die the search tried; a line follows one answer with each die at its likeliest result.";

  test('singles: every line ends at its value, and the sentence stands once under the review', () => {
    const { analyses, results } = singlesGame();
    render(<GameReviewPanel open analyses={analyses} results={results} playerNames={SINGLES_NAMES} doubles={false} host={host()} />);
    const pepito = screen.getByRole('group', { name: 'Pepitopalotin' });
    expect(within(pepito).getByText(`ends at ${winPctText(singlesLine.end, singlesLine.endFainted)}`)).toBeInTheDocument();
    expect(within(pepito).getByText(`ends at ${winPctText(playedLine.end, playedLine.endFainted)}`)).toBeInTheDocument();
    expect(screen.getAllByText(SENTENCE)).toHaveLength(1);
    expect(within(pepito).queryByText(SENTENCE)).toBeNull();
  });

  test('doubles: the pair line ends at its value, with the same sentence once', () => {
    const analyses: (TurnAnalysis | null)[] = [null, null, null, turnAnalysis(4, { p1: { ...misplayedSide('mistake'), best: rankedChoice('move 1, move 2', doublesLine.label, 0.6) } })];
    render(<GameReviewPanel open analyses={analyses} results={[null, null, null, withLines('doubles', [doublesLine])]} playerNames={DOUBLES_NAMES} doubles host={host()} />);
    expect(screen.getByText(`ends at ${winPctText(doublesLine.end, doublesLine.endFainted)}`)).toBeInTheDocument();
    expect(screen.getAllByText(SENTENCE)).toHaveLength(1);
  });

  test('no sentence when no line differs from its row, and none without a line', () => {
    const share = 0.1;
    const side = gradedP2('inaccuracy');
    const same: SideAnalysis = { ...side, faintedFraction: share, best: rankedChoice('move 1', 'Hydro Pump', singlesLine.end), played: rankedChoice('move 2', 'Hyper Voice', playedLine.end) };
    const analyses: (TurnAnalysis | null)[] = Array.from({ length: 20 }, () => null);
    analyses[19] = turnAnalysis(20, { p2: same });
    const results: (EvalResult | null)[] = analyses.map(() => null);
    results[19] = withLines('singles', [singlesLine, playedLine]);
    const { rerender } = render(<GameReviewPanel open analyses={analyses} results={results} playerNames={SINGLES_NAMES} doubles={false} host={host()} />);
    expect(screen.queryByText(SENTENCE)).toBeNull();
    rerender(<GameReviewPanel open analyses={analyses} results={[]} playerNames={SINGLES_NAMES} doubles={false} host={host()} />);
    expect(screen.queryByText(SENTENCE)).toBeNull();
  });
});

// Singles only in practice; the panel draws what the host hands it for either game type.
describe('GameReviewPanel, the early-lines progress line', () => {
  const PROGRESS = 'Finding lines for graded turns: 2 of 6';

  test.each([['singles', false, SINGLES_NAMES], ['doubles', true, DOUBLES_NAMES]] as const)('%s: the line and its Stop stand under the title while the stage runs', async (_kind, doubles, names) => {
    const { analyses, results } = singlesGame();
    const stop = vi.fn();
    render(<GameReviewPanel open analyses={analyses} results={results} playerNames={names} doubles={doubles} host={{ ...host(), earlyLines: { done: 2, total: 6, stop } }} />);
    expect(screen.getByText(PROGRESS)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(stop).toHaveBeenCalledTimes(1);
  });

  test('no line and no button when the stage is not running', () => {
    const { analyses, results } = singlesGame();
    const { rerender } = render(<GameReviewPanel open analyses={analyses} results={results} playerNames={SINGLES_NAMES} doubles={false} host={host()} />);
    expect(screen.queryByText(/Finding lines/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    rerender(<GameReviewPanel open analyses={analyses} results={results} playerNames={SINGLES_NAMES} doubles={false} host={{ ...host(), earlyLines: null }} />);
    expect(screen.queryByText(/Finding lines/)).toBeNull();
  });
});
