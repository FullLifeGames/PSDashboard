import { describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { winPctText, type EvalLine, type EvalResult } from '@fulllifegames/eval-engine';
import { LineRows, LinesSection } from '../../../src/components/eval/LinesSection';
import { lineBlocks, type LinesHost } from '../../../src/lib/line-view';
import { EvalTurnAnalysis } from '../../../src/components/EvalTurnAnalysis';
import { evalResult, rankedChoice } from '../fixtures/eval-result';
import { turnAnalysis } from '../fixtures/analysis';
import { bothRolesLine, doublesLine, DOUBLES_NAMES, playedLine, singlesLine, SINGLES_NAMES } from '../fixtures/lines';

const withLines = (lines?: EvalLine[], extra: Partial<EvalResult> = {}): EvalResult => ({ ...evalResult('singles'), ...(lines ? { lines } : {}), ...extra });
const host = (onPlay = vi.fn()): LinesHost => ({ rules: { gen: 9, mod: undefined }, onPlay });

describe('LinesSection', () => {
  test('singles: a block per line with its head, its end value, its play button and one row per step', () => {
    render(<LinesSection turn={20} result={withLines([bothRolesLine, singlesLine, playedLine])} playerNames={SINGLES_NAMES} doubles={false} host={host()} />);
    expect(screen.queryByText('Lines')).toBeNull();
    expect([...document.querySelectorAll('.ps-eval-line-group')].map(group => group.textContent)).toEqual(['Tzon', 'Pepitopalotin']);
    expect([...document.querySelectorAll('.ps-eval-line-head .role')].map(role => role.textContent)).toEqual(["played · engine's move", 'engine line', 'played line']);
    expect(screen.getAllByRole('button', { name: '▶ Play' })).toHaveLength(3);
    expect(screen.getAllByText(/^line ends \d+%$/)).toHaveLength(3);
    const turns = screen.getAllByText(/^T2\d$/).map(node => node.textContent);
    expect(turns).toEqual(['T20', 'T20', 'T21', 'T22', 'T20']);
    expect(screen.getByText('Hydro Pump: hits (80%)')).toBeInTheDocument();
    expect(screen.getByText('Brave Bird: KO (10 of 16 rolls)')).toBeInTheDocument();
    expect(screen.queryByText(/no crit/)).toBeNull();
  });

  test('a click on ▶ Play hands the line and the graded turn to the host; the tooltip lists every forced die', async () => {
    const onPlay = vi.fn();
    render(<LinesSection turn={20} result={withLines([singlesLine])} playerNames={SINGLES_NAMES} doubles={false} host={host(onPlay)} />);
    const button = screen.getByRole('button', { name: '▶ Play' });
    expect(button).toHaveAttribute('title', expect.stringContaining('Hydro Pump: no crit (96%)'));
    await userEvent.click(button);
    expect(onPlay).toHaveBeenCalledWith(singlesLine, 20, 'lines');
  });

  test('doubles: one row per player and step, a replacement as its own row', () => {
    const { container } = render(<LinesSection turn={4} result={withLines([doublesLine])} playerNames={DOUBLES_NAMES} doubles host={host()} />);
    const rows = [...container.querySelectorAll('.ps-eval-line-turn')].map(row => row.textContent);
    expect(rows).toHaveLength(5);
    expect(rows[2]).toContain('Mstr_Hawk replaces: → Zamazenta-Crowned');
    expect(within(container as HTMLElement).getByText('Behemoth Bash: KO (12 of 16 rolls)')).toBeInTheDocument();
  });

  test('doubles: the side name and the start of a joint label share one group, the other parts follow, split at " + "', () => {
    const { container } = render(<LinesSection turn={4} result={withLines([doublesLine])} playerNames={DOUBLES_NAMES} doubles host={host()} />);
    const [first, second] = [...container.querySelectorAll('.ps-eval-line-turn')];
    const lead = first.querySelector('.ps-eval-line-lead');
    expect(lead?.querySelector('.side')?.textContent).toBe('pixelfrost');
    expect(lead?.textContent).toBe('pixelfrost Fake Out → Rillaboom');
    expect([...first.querySelectorAll('.ps-eval-line-part')].map(part => part.textContent)).toEqual([' + Spore → Zamazenta']);
    expect(second.querySelector('.ps-eval-line-lead')?.textContent).toBe('Mstr_Hawk Sucker Punch → Terapagos');
    expect(first.textContent).toContain('pixelfrost Fake Out → Rillaboom + Spore → Zamazenta');
  });

  test('singles: a lone move is the lead of its side with no further part, and both sides share the row', () => {
    const { container } = render(<LinesSection turn={20} result={withLines([singlesLine])} playerNames={SINGLES_NAMES} doubles={false} host={host()} />);
    const row = container.querySelector('.ps-eval-line-turn')!;
    const leads = [...row.querySelectorAll('.ps-eval-line-lead')];
    expect(leads).toHaveLength(2);
    expect(leads.every(lead => lead.querySelector('.side') !== null)).toBe(true);
    expect(row.querySelector('.ps-eval-line-part')).toBeNull();
  });

  test.each([['singles', singlesLine, SINGLES_NAMES, false], ['doubles', doublesLine, DOUBLES_NAMES, true]] as const)('%s: a line that leaves a draw to the seed gets a short row, with the sentence as its title', (_kind, line, names, doubles) => {
    render(<LinesSection turn={20} result={withLines([{ ...line, unforced: ['unnamed draw'] }])} playerNames={names} doubles={doubles} host={host()} />);
    const row = screen.getByText('seed decides: draws that no die names');
    expect(row).toHaveAttribute('title', 'The click cannot force draws that no die names. The seed decides them.');
    expect(row.closest('.ps-eval-line-turn')).toHaveClass('stop');
  });

  test('without a play handler the line shows and has no button', () => {
    render(<LinesSection turn={20} result={withLines([singlesLine])} playerNames={SINGLES_NAMES} doubles={false} host={{ rules: { gen: 9, mod: undefined } }} />);
    expect(screen.queryByRole('button', { name: '▶ Play' })).toBeNull();
    expect(screen.getByText('engine line')).toBeInTheDocument();
  });

  test('a turn whose result holds no line says so, and an external engine says that it sends none', () => {
    const { unmount } = render(<LinesSection turn={3} result={withLines()} playerNames={SINGLES_NAMES} doubles={false} host={host()} />);
    expect(screen.getByText('No line on this turn: the matrix pass keeps none. Analyze the position with MCTS to get lines.')).toBeInTheDocument();
    unmount();
    const tree = withLines();
    render(<LinesSection turn={3} result={{ ...tree, matrix: { ...tree.matrix!, cells: [[{ visits: 9, verified: false }]] } }} playerNames={SINGLES_NAMES} doubles={false} host={host()} />);
    expect(screen.getByText('No line on this turn: the search kept none for these choices.')).toBeInTheDocument();
    cleanup();
    render(<LinesSection turn={3} result={withLines(undefined, { engine: { id: 'ext', name: 'Other engine' } })} playerNames={SINGLES_NAMES} doubles={false} host={host()} />);
    expect(screen.getByText('No line: Other engine sends none.')).toBeInTheDocument();
  });

  test.each([['singles', false], ['doubles', true]])('%s: a turn whose lines are coming says when, and a turn that waits for nothing keeps the matrix sentence', (_kind, doubles) => {
    const names = doubles ? DOUBLES_NAMES : SINGLES_NAMES;
    const { unmount } = render(<LinesSection turn={3} result={withLines()} playerNames={names} doubles={doubles} host={{ ...host(), lineComing: () => 'stage' }} />);
    expect(screen.getByText('No line yet: the app searches this turn after the game report (the review shows the progress).')).toBeInTheDocument();
    expect(screen.queryByText(/Analyze the position with MCTS/)).toBeNull();
    unmount();
    const sweep = render(<LinesSection turn={3} result={withLines()} playerNames={names} doubles={doubles} host={{ ...host(), lineComing: () => 'sweep' }} />);
    expect(screen.getByText('No line yet: the game analysis is still running. If the report grades this turn, its lines follow the report.')).toBeInTheDocument();
    sweep.unmount();
    render(<LinesSection turn={3} result={withLines()} playerNames={names} doubles={doubles} host={{ ...host(), lineComing: () => null }} />);
    expect(screen.getByText('No line on this turn: the matrix pass keeps none. Analyze the position with MCTS to get lines.')).toBeInTheDocument();
  });

  test('with the card\'s analysis the engine line is the line of the card\'s engine choice (singles and doubles)', () => {
    const stale: EvalLine = { ...singlesLine, label: 'Surf', choice: 'move 4' };
    const analysis = turnAnalysis(20, { p2: { ...turnAnalysis(20).p2, best: rankedChoice('move 1', 'Hydro Pump', 0.1) } });
    const { unmount } = render(<LinesSection turn={20} result={withLines([stale, playedLine])} playerNames={SINGLES_NAMES} doubles={false} host={host()} analysis={analysis} />);
    expect([...document.querySelectorAll('.ps-eval-line-head .role')].map(role => role.textContent)).toEqual(['played line']);
    expect(screen.queryByText('Surf')).toBeNull();
    unmount();
    const pair = turnAnalysis(4, { p1: { ...turnAnalysis(4).p1, best: rankedChoice('move 1, move 2', doublesLine.label, 0.37) } });
    render(<LinesSection turn={4} result={withLines([doublesLine, { ...doublesLine, label: 'Other pair', for: ['engine'] }])} playerNames={DOUBLES_NAMES} doubles host={host()} analysis={pair} />);
    expect(screen.getAllByText('engine line')).toHaveLength(1);
    expect(screen.queryByText(/Other pair/)).toBeNull();
  });

  test('two chips with the same words do not collide as React keys', () => {
    const [first, ...rest] = doublesLine.steps;
    const slots = first.p1.slots.map((slot, index) => (index === 0 && slot?.kind === 'move' && slot.dice ? { ...slot, dice: [...slot.dice, ...slot.dice] } : slot));
    const twice = { ...doublesLine, steps: [{ ...first, p1: { ...first.p1, slots } }, ...rest] };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<LinesSection turn={4} result={withLines([twice])} playerNames={DOUBLES_NAMES} doubles host={host()} />);
    expect(screen.getAllByText(/^Speed tie: .* first \(50%\)$/)).toHaveLength(2);
    expect(spy.mock.calls.filter(call => String(call[0]).includes('same key'))).toEqual([]);
    spy.mockRestore();
  });

  test('the dice chips carry their own class, not the timeline bar\'s line chip (its padding, margin broke the pill)', () => {
    const { container } = render(<LinesSection turn={4} result={withLines([doublesLine])} playerNames={DOUBLES_NAMES} doubles host={host()} />);
    const chips = screen.getAllByText(/^Speed tie: .* first \(50%\)$/);
    expect(chips.length).toBeGreaterThan(0);
    for (const chip of chips) expect(chip).toHaveClass('ps-lines-chip');
    expect(container.querySelector('.ps-line-chip')).toBeNull();
  });

  test('a turn without a result shows nothing', () => {
    const { container } = render(<LinesSection turn={3} result={null} playerNames={SINGLES_NAMES} doubles={false} host={host()} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('LineRows without the short marks', () => {
  test.each([['singles', singlesLine, SINGLES_NAMES, false], ['doubles', doublesLine, DOUBLES_NAMES, true]] as const)('%s: the win-paths panels pass none and get no tag, stop row, seed row or brighter choice', (_kind, line, names, doubles) => {
    const ranks = { p1: [] as string[], p2: [] as string[] };
    const [block] = lineBlocks([{ ...line, awaits: 'p1', unforced: ['unnamed draw'] }], { turn: 4, playerNames: names, doubles, rules: { gen: 9, mod: undefined }, ranks });
    const { container } = render(<LineRows block={block} />);
    expect(container.querySelector('.ps-eval-line-tag, .own, .stop')).toBeNull();
    expect(container.textContent).not.toMatch(/stops before|seed decides/);
  });
});

describe('a line that stops before a replacement', () => {
  test.each([['singles', singlesLine, SINGLES_NAMES, false], ['doubles', doublesLine, DOUBLES_NAMES, true]] as const)('%s: the block ends in a short row that names the player, the rest of the reason is its title', (kind, line, names, doubles) => {
    render(<LinesSection turn={5} result={{ ...withLines([{ ...line, awaits: 'p1' }]), ...(doubles ? { kind: 'doubles' } : {}) } as EvalResult} playerNames={names} doubles={doubles} host={host()} />);
    const row = screen.getByText(`stops before ${names[0]}'s replacement`);
    expect(row).toHaveAttribute('title', 'Its end is the board before the switch-in.');
    expect(row.closest('.ps-eval-line-turn')).toHaveClass('stop');
    expect(screen.queryByText(/sends in a replacement/)).toBeNull();
  });
});

describe('the Lines section in the turn card', () => {
  test('the card mounts it under its closed Lines toggle when its host hands one over, and not otherwise', async () => {
    const analysis = turnAnalysis(20, { p2: { ...turnAnalysis(20).p2, best: rankedChoice('move 1', 'Hydro Pump', 0.1) } });
    const { rerender } = render(<EvalTurnAnalysis analysis={analysis} playerNames={SINGLES_NAMES} result={withLines([singlesLine])} linesHost={host()} />);
    expect(screen.queryByText('engine line')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Lines' }));
    expect(screen.getByText('engine line')).toBeInTheDocument();
    rerender(<EvalTurnAnalysis analysis={analysis} playerNames={SINGLES_NAMES} result={withLines([singlesLine])} />);
    expect(screen.queryByText('Lines')).toBeNull();
  });
});

describe('both numbers on a line', () => {
  const SENTENCE = "A row's value averages every answer and die the search tried; a line follows one answer with each die at its likeliest result.";
  const p2Rows = (engineEv: number, playedEv: number, faintedFraction?: number) => {
    const base = turnAnalysis(20).p2;
    return { ...base, best: rankedChoice('move 1', 'Hydro Pump', engineEv), played: rankedChoice('move 2', 'Hyper Voice', playedEv), ...(faintedFraction === undefined ? {} : { faintedFraction }) };
  };
  const openHelp = () => userEvent.click(screen.getByRole('button', { name: 'How to read a line' }));

  test('singles: the engine line and the played line each show their row and their end, the sentence is their title and sits once in the closed fold', async () => {
    const analysis = turnAnalysis(20, { p2: p2Rows(0.1, 0.3) });
    render(<LinesSection turn={20} result={withLines([singlesLine, playedLine])} playerNames={SINGLES_NAMES} doubles={false} host={host()} analysis={analysis} />);
    const engineEnd = `row ${winPctText(0.1)} · line ends ${winPctText(singlesLine.end, singlesLine.endFainted)}`;
    const playedEnd = `row ${winPctText(0.3)} · line ends ${winPctText(playedLine.end, playedLine.endFainted)}`;
    expect(screen.getByText(engineEnd)).toHaveAttribute('title', SENTENCE);
    expect(screen.getByText(playedEnd)).toHaveAttribute('title', SENTENCE);
    expect(screen.getByRole('button', { name: 'How to read a line' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(SENTENCE)).toBeNull();
    await openHelp();
    expect(screen.getAllByText(SENTENCE)).toHaveLength(1);
  });

  test('singles: a line that ends where its row stands shows both numbers, and the fold keeps the proven sentence out', async () => {
    const share = 0.1;
    const analysis = turnAnalysis(20, { p2: p2Rows(singlesLine.end, playedLine.end, share) });
    render(<LinesSection turn={20} result={withLines([singlesLine, playedLine])} playerNames={SINGLES_NAMES} doubles={false} host={host()} analysis={analysis} />);
    const same = (line: EvalLine) => `row ${winPctText(line.end, share)} · line ends ${winPctText(line.end, line.endFainted)}`;
    expect(screen.getByText(same(singlesLine))).toBeInTheDocument();
    expect(screen.getByText(same(playedLine))).toBeInTheDocument();
    await openHelp();
    expect(screen.queryByText(/A row at 100%/)).toBeNull();
  });

  test('doubles: the pair line and the played pair line show both numbers, with the sentence once in the fold', async () => {
    const otherPair: EvalLine = { ...doublesLine, label: 'Other pair', choice: 'move 3, move 4', for: ['played'], end: 0.2, endFainted: 0.3 };
    const base = turnAnalysis(4).p1;
    const analysis = turnAnalysis(4, { p1: { ...base, best: rankedChoice('move 1, move 2', doublesLine.label, 0.6), played: rankedChoice('move 3, move 4', 'Other pair', 0.1) } });
    render(<LinesSection turn={4} result={withLines([doublesLine, otherPair])} playerNames={DOUBLES_NAMES} doubles host={host()} analysis={analysis} />);
    expect(screen.getByText(`row ${winPctText(0.6)} · line ends ${winPctText(doublesLine.end, doublesLine.endFainted)}`)).toBeInTheDocument();
    expect(screen.getByText(`row ${winPctText(0.1)} · line ends ${winPctText(0.2, 0.3)}`)).toBeInTheDocument();
    await openHelp();
    expect(screen.getAllByText(SENTENCE)).toHaveLength(1);
  });

  test('without the card\'s analysis the section shows the end alone', () => {
    render(<LinesSection turn={20} result={withLines([singlesLine])} playerNames={SINGLES_NAMES} doubles={false} host={host()} />);
    expect(screen.getByText(/^line ends \d+%$/)).toBeInTheDocument();
  });

  test.each([['singles', singlesLine, SINGLES_NAMES, false], ['doubles', doublesLine, DOUBLES_NAMES, true]] as const)('%s: the fold lists the stop and seed sentences only for a line that has them', async (_kind, line, names, doubles) => {
    const { unmount } = render(<LinesSection turn={5} result={withLines([line])} playerNames={names} doubles={doubles} host={host()} />);
    await openHelp();
    expect(screen.queryByText(/stops before/)).toBeNull();
    expect(screen.queryByText(/seed decides/)).toBeNull();
    unmount();
    render(<LinesSection turn={5} result={withLines([{ ...line, awaits: 'p1', unforced: ['random-target'] }])} playerNames={names} doubles={doubles} host={host()} />);
    await openHelp();
    expect(screen.getByText('A line that stops before a replacement ends on the board before the switch-in.')).toBeInTheDocument();
    expect(screen.getByText('The click cannot force random targets. The seed decides them.')).toBeInTheDocument();
  });
});

describe('the answer a line meets', () => {
  const ranked = (kind: 'singles' | 'doubles', rows: { p1: string[]; p2: string[] }): EvalResult => {
    const base = withLines([], {});
    const labelled = (labels: string[]) => labels.map((label, index) => rankedChoice(`move ${index}`, label, 0.1 - index * 0.05));
    return { ...base, ...(kind === 'doubles' ? { kind: 'doubles' as const } : {}), perSide: { p1: labelled(rows.p1), p2: labelled(rows.p2) } };
  };

  test('singles: the top answer is tagged plain, an answer further down carries the explanation as its title, and the reply itself stays in step one', () => {
    const top = { ...ranked('singles', { p1: ['Draining Kiss', 'Surf'], p2: ['Hydro Pump'] }), lines: [singlesLine] };
    const { unmount } = render(<LinesSection turn={20} result={top} playerNames={SINGLES_NAMES} doubles={false} host={host()} />);
    const plain = screen.getByText('(top choice)');
    expect(plain).toHaveAttribute('title', expect.stringContaining("order of the opponent's choices in this search"));
    expect(plain.getAttribute('title')).not.toContain('another answer');
    expect(plain).toHaveClass('ps-eval-line-tag');
    expect(plain.closest('.ps-eval-line-turn')).toHaveTextContent('Tzon Draining Kiss');
    unmount();
    const second = { ...ranked('singles', { p1: ['Surf', 'Draining Kiss'], p2: ['Hydro Pump'] }), lines: [singlesLine] };
    render(<LinesSection turn={20} result={second} playerNames={SINGLES_NAMES} doubles={false} host={host()} />);
    expect(screen.getByText('(second choice)')).toHaveAttribute('title', expect.stringContaining('another answer'));
  });

  test('doubles: the tag stands on the other player\'s entry in step one, and the line\'s own choice reads brighter', () => {
    const pair = 'Sucker Punch → Terapagos + Protect';
    const result = { ...ranked('doubles', { p1: ['Fake Out → Rillaboom + Spore → Zamazenta'], p2: ['Other pair', pair] }), lines: [doublesLine] };
    const { container } = render(<LinesSection turn={4} result={result} playerNames={DOUBLES_NAMES} doubles host={host()} />);
    expect(screen.getByText('(second choice)').closest('.ps-eval-line-turn')).toHaveTextContent('Mstr_Hawk Sucker Punch → Terapagos');
    expect(container.querySelectorAll('.ps-eval-line-tag')).toHaveLength(1);
    expect(container.querySelector('.ps-eval-line-turn .own')).toHaveTextContent('Fake Out → Rillaboom');
  });
});

describe('the Lines section with Opponent reads my move on', () => {
  const hurtBy = (lines: EvalLine[]): EvalResult => {
    const base = withLines(lines);
    const p1 = [rankedChoice('move 0', 'Draining Kiss', 0.1), rankedChoice('move 1', 'Surf', 0.05)];
    const p2 = [rankedChoice('move 0', 'Hydro Pump', -0.1), rankedChoice('move 1', 'Hyper Voice', -0.15)];
    return {
      ...base, perSide: { p1, p2 },
      matrix: { p1Labels: ['Draining Kiss', 'Surf'], p2Labels: ['Hydro Pump', 'Hyper Voice'], p1Choices: ['move 0', 'move 1'], p2Choices: ['move 0', 'move 1'], values: [[0.1, 0], [0.4, -0.1]], mixes: { p1: [1, 0], p2: [1, 0] } },
    };
  };
  const meetsSurf: EvalLine = {
    ...singlesLine, versus: 'worst', steps: [{ ...singlesLine.steps[0], p1: { choice: 'move 1', label: 'Surf', slots: [] } }, ...singlesLine.steps.slice(1)],
  };
  const hard = (): LinesHost => ({ ...host(), hardMode: true });
  const read = (result: EvalResult, doubles = false, host = hard(), analysis?: Parameters<typeof LinesSection>[0]['analysis']) =>
    render(<LinesSection turn={doubles ? 4 : 20} result={result} playerNames={doubles ? DOUBLES_NAMES : SINGLES_NAMES} doubles={doubles} host={host} analysis={analysis} mode="read" />);
  const SENTENCE = 'Each line meets the reply that hurts its choice most, with each die at its likeliest result.';

  test('singles, usual mode: the setting changes nothing in Lines, the usual line stays and no worst line shows', () => {
    render(<LinesSection turn={20} result={hurtBy([singlesLine, meetsSurf])} playerNames={SINGLES_NAMES} doubles={false} host={hard()} />);
    expect(screen.getByText('(top choice)')).toBeInTheDocument();
    expect(screen.queryByText(/hurts most/)).toBeNull();
    expect(screen.queryByText(/Opponent reads/)).toBeNull();
    expect(screen.getAllByRole('button', { name: '▶ Play' })).toHaveLength(1);
  });

  test('doubles, usual mode: the same, nothing of the setting', () => {
    render(<LinesSection turn={4} result={withLines([doublesLine])} playerNames={DOUBLES_NAMES} doubles host={hard()} />);
    expect(screen.queryByText(/hurts most/)).toBeNull();
    expect(screen.queryByText(/Opponent reads/)).toBeNull();
  });

  test('singles, read mode: the sentence once on top, the worst line with "at worst" first and the tag "(hurts most)"', () => {
    const { container } = read(hurtBy([singlesLine, meetsSurf]));
    expect(container.querySelector('.ps-eval-lines-body')!.firstElementChild).toHaveTextContent(SENTENCE);
    expect(screen.getAllByText(SENTENCE)).toHaveLength(1);
    expect(screen.getByText(new RegExp(`^at worst 32% · line ends ${winPctText(singlesLine.end, singlesLine.endFainted)}$`))).toBeInTheDocument();
    expect(screen.getByText('(hurts most)')).toHaveClass('read');
    expect(screen.getByText('(hurts most)').closest('.ps-eval-line-turn')).toHaveTextContent('Tzon Surf');
    expect(screen.getAllByRole('button', { name: '▶ Play' })).toHaveLength(1);
    expect(screen.queryByText(/No line against/)).toBeNull();
  });

  test('the cell is printed with the card\'s fainted share', () => {
    const analysis = turnAnalysis(20, { p2: { ...turnAnalysis(20).p2, faintedFraction: 0.5, best: rankedChoice('move 1', 'Hydro Pump', 0.1) } });
    read(hurtBy([singlesLine, meetsSurf]), false, hard(), analysis);
    expect(screen.getByText(new RegExp(`^at worst ${winPctText(-0.4, 0.5)} · `))).toBeInTheDocument();
  });

  test('singles, read mode, and no tree holds a line against the reply: one row, no copy of the steps and no play button', () => {
    const { container } = read(hurtBy([singlesLine]));
    expect(screen.getByText('no line against Surf, the reply that hurts most (at worst 32%)')).toHaveClass('ps-eval-line-same');
    expect(screen.getByText(/^no line against Surf/)).toHaveAttribute('title', expect.stringMatching(/^At worst: /));
    expect(screen.getByText('engine line')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '▶ Play' })).toBeNull();
    expect(container.querySelector('.ps-eval-line-turn')).toBeNull();
  });

  test('a usual line that already meets the reply is one "same line as above" row, with the cell, or without it for a thin cell', () => {
    const asTop = hurtBy([{ ...singlesLine, steps: meetsSurf.steps }]);
    const { container, unmount } = read(asTop);
    expect(screen.getByText('same line as above: its reply hurts most (at worst 32%)')).toHaveClass('ps-eval-line-same');
    expect(screen.getByText('same line as above: its reply hurts most (at worst 32%)')).toHaveAttribute('title', expect.stringMatching(/^At worst: .*averaged over every die the search tried/));
    expect(container.querySelector('.ps-eval-line-turn')).toBeNull();
    unmount();
    const thinCells = hurtBy([{ ...singlesLine, steps: meetsSurf.steps }]);
    thinCells.matrix = { ...thinCells.matrix!, cells: [[{ visits: 2, verified: false }, { visits: 2, verified: false }], [{ visits: 2, verified: false }, { visits: 2, verified: false }]] };
    thinCells.perSide.p2[0] = { ...thinCells.perSide.p2[0], punishedBy: 'Surf' };
    read(thinCells);
    expect(screen.getByText('same line as above: its reply hurts most')).not.toHaveAttribute('title');
  });

  test('doubles, read mode: the joint answer is tagged like a single one, "at worst" leads', () => {
    const pair = 'Sucker Punch → Terapagos + Protect';
    const other = 'Other pair';
    const base = withLines([], {});
    const p1 = [rankedChoice('a', 'Fake Out → Rillaboom + Spore → Zamazenta', 0.3)];
    const p2 = [rankedChoice('b', other, -0.3), rankedChoice('c', pair, -0.35)];
    const result: EvalResult = {
      ...base, perSide: { p1, p2 },
      matrix: { p1Labels: [p1[0].label], p2Labels: [other, pair], p1Choices: ['a'], p2Choices: ['b', 'c'], values: [[0.4, 0.2]], mixes: { p1: [1], p2: [1, 0] } },
      lines: [{ ...doublesLine, versus: 'worst' }, { ...doublesLine, steps: [{ ...doublesLine.steps[0], p2: { choice: 'b', label: other, slots: [] } }, ...doublesLine.steps.slice(1)] }],
    };
    read(result, true);
    expect(screen.getByText(new RegExp(`^at worst ${winPctText(0.2)} · `))).toBeInTheDocument();
    expect(screen.getByText('(hurts most)')).toBeInTheDocument();
    expect(screen.getAllByText(SENTENCE)).toHaveLength(1);
  });

  test('read mode on a turn without lines draws nothing', () => {
    const { container } = read(withLines([]));
    expect(container).toBeEmptyDOMElement();
  });

  test('usual mode on a turn without lines: the no-line sentence alone, with the setting on', () => {
    const { container } = render(<LinesSection turn={20} result={withLines([])} playerNames={SINGLES_NAMES} doubles={false} host={hard()} />);
    expect(container.querySelector('.ps-eval-lines-body')?.children).toHaveLength(1);
  });
});
