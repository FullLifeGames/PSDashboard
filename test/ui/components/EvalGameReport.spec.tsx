import { describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { winDeltaText } from '@fulllifegames/eval-engine';
import { EvalGameReport } from '../../../src/components/EvalGameReport';
import type { TurnEvalSettings } from '../../../src/hooks/useEvaluation';
import { gameReport, rankedChoice } from '../fixtures/eval-result';
import { chanceGap, leadAnalysis, misplayedSide, turnAnalysis } from '../fixtures/analysis';

const names: [string, string] = ['Alice', 'Bob'];

const chip = (turn: number) => screen.getByRole('button', { name: new RegExp(`^T${turn}(?!\\d)`) });

describe('EvalGameReport', () => {
  test('the summary and the accuracy line; without chips there is nothing to click', () => {
    render(<EvalGameReport report={gameReport()} playerNames={names} />);
    expect(screen.getByText('Game report')).toBeInTheDocument();
    expect(screen.getByText('Alice converted the turn-7 swing into a clean endgame.')).toBeInTheDocument();
    expect(screen.getByText(/^accuracy:/)).toHaveTextContent('accuracy: Alice 92% · Bob 81%');
    expect(screen.queryByText(/no clear misplays/)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('a misplay of a body that fell before it moved prints the card\'s sentence, not the engine\'s label; an acted one keeps its move', () => {
    const report = gameReport({
      misplays: [
        { turn: 4, side: 'p2', regret: 0.3, played: 'stayed in (KO’d before acting)', better: '→ Landorus-Therian', tier: 'mistake', neverActed: { ev: -0.8, faintedFraction: 0.25 } },
        { turn: 6, side: 'p1', regret: 0.3, played: 'Stone Edge', better: 'Earthquake', tier: 'mistake' },
      ],
    });
    render(<EvalGameReport report={report} playerNames={names} />);
    const idle = within(chip(4));
    expect(idle.getByText(/^knocked out before it moved, so the log shows no choice · staying in \d+%$/)).toBeInTheDocument();
    cleanup();
    render(<EvalGameReport report={report} playerNames={names} slotNamesAt={(turn, key) => (turn === 4 && key === 'p2' ? ['Medicham'] : undefined)} />);
    expect(within(chip(4)).getByText(/^Medicham was knocked out before it moved, so the log shows no choice · staying in \d+%$/)).toBeInTheDocument();
    expect(chip(4)).not.toHaveTextContent('stayed in');
    expect(chip(4)).not.toHaveTextContent('KO’d before acting');
    expect(within(chip(6)).getByText('Stone Edge')).toBeInTheDocument();
  });

  test.each([
    ['fell', 'Slot A was knocked out before it moved, so the log shows no choice'],
    ['ended', 'Slot A was cut off by the end of the game, so the log shows no choice'],
  ] as const)('a doubles misplay with a slot that showed no choice (%s) prints the move that was played and the reason in the card\'s words', (reason, words) => {
    const report = gameReport({
      misplays: [{ turn: 9, side: 'p1', regret: 0.3, played: 'High Horsepower', better: 'Protect + Tera Starstorm', tier: 'mistake', noChoice: [{ slot: 0, reason }] }],
    });
    render(<EvalGameReport report={report} playerNames={names} />);
    expect(within(chip(9)).getByText(`High Horsepower · ${words}`)).toBeInTheDocument();
  });

  test.each([
    ['p1', 'fell', 0, 'Orthworm was knocked out before it moved, so the log shows no choice'],
    ['p2', 'ended', 1, 'Zamazenta was cut off by the end of the game, so the log shows no choice'],
  ] as const)('a misplay chip names the Pokémon of the slot that showed no choice (%s, %s)', (side, reason, slot, words) => {
    const report = gameReport({
      misplays: [{ turn: 9, side, regret: 0.3, played: 'High Horsepower', better: 'Protect + Tera Starstorm', tier: 'mistake', noChoice: [{ slot, reason }] }],
    });
    const namesAt = (turn: number, key: 'p1' | 'p2') => (turn === 9 ? { p1: ['Orthworm', 'Hatterene'], p2: ['Calyrex-Ice', 'Zamazenta'] }[key] : undefined);
    render(<EvalGameReport report={report} playerNames={names} slotNamesAt={namesAt} />);
    expect(within(chip(9)).getByText(`High Horsepower · ${words}`)).toBeInTheDocument();
  });

  test('misplay, read, denied-end, and key-moment chips jump to their turn and carry the settings badge', async () => {
    const onSelectTurn = vi.fn();
    const report = gameReport({
      misplays: [
        { turn: 3, side: 'p1', regret: 0.3, played: 'Stone Edge', better: 'Earthquake', tier: 'mistake', span: { from: 0.4, to: 0.1 } },
        { turn: 5, side: 'p1', regret: 0.5, played: 'Swords Dance', better: 'Earthquake', tier: 'blunder', riskUnpunished: true },
        { turn: 6, side: 'p1', regret: 0.2, played: '→ Toxapex', better: 'Earthquake', sacrifice: true },
      ],
      reads: [{ turn: 8, side: 'p2', played: 'Body Press', payoff: 0.14 }],
      deniedEnd: { turn: 9, side: 'p2', species: 'Kingambit', move: 'Knock Off', odds: 0.9, removes: 'Garchomp', turnsRemaining: 3 },
      keyMoments: [turnAnalysis(7, { attribution: 'chance', swing: -0.35, chanceDelta: -0.4 })],
    });
    const settings: Record<number, TurnEvalSettings> = { 3: { depth: 2, samples: 3, mode: 'matrix' }, 5: { depth: 1, samples: 1, mode: 'mcts' } };
    render(<EvalGameReport report={report} playerNames={names} onSelectTurn={onSelectTurn} settingsFor={turn => settings[turn] ?? null} />);

    const mistake = within(chip(3));
    expect(mistake.getByText('Alice')).toBeInTheDocument();
    expect(mistake.getByText('Stone Edge')).toBeInTheDocument();
    expect(mistake.getByText('better: Earthquake')).toBeInTheDocument();
    expect(mistake.getByText(chanceGap(0.4, 0.1))).toBeInTheDocument();
    expect(mistake.getByText('d2')).toHaveAttribute('title', 'Evaluated at depth 2 · 3 samples · deepen from the turn view');
    await userEvent.click(chip(3));
    expect(onSelectTurn).toHaveBeenCalledWith(3);

    expect(within(chip(5)).getByText('risk (unpunished)')).toBeInTheDocument();
    expect(within(chip(5)).getByText('MCTS')).toHaveAttribute('title', 'Evaluated with the MCTS engine');
    expect(within(chip(6)).getByText('sack')).toBeInTheDocument();
    expect(screen.getByText('Bob: no clear misplays')).toBeInTheDocument();
    expect(within(chip(8)).getByText(`read paid off ${winDeltaText(0.14)}`)).toBeInTheDocument();
    expect(within(chip(9)).getByText('one 90% roll from ending it, missed')).toBeInTheDocument();
    expect(within(chip(9)).getByText('Knock Off')).toBeInTheDocument();
    expect(within(chip(7)).getByText('chance swing (rolls, crits, reveals)')).toBeInTheDocument();
    expect(within(chip(7)).getByText(`${winDeltaText(-0.4)} (net ${winDeltaText(-0.35)})`)).toBeInTheDocument();
    await userEvent.click(chip(7));
    expect(onSelectTurn).toHaveBeenLastCalledWith(7);
  });

  test('a lead misplay gets a T0 chip that opens the team preview', async () => {
    const onSelectTurn = vi.fn();
    render(<EvalGameReport report={gameReport()} playerNames={names} leads={leadAnalysis()} onSelectTurn={onSelectTurn} />);
    const lead = within(chip(0));
    expect(lead.getByText('Bob')).toBeInTheDocument();
    expect(lead.getByText('led Ferrothorn')).toBeInTheDocument();
    expect(lead.getByText('better: Rotom-Wash')).toBeInTheDocument();
    expect(lead.getByText(chanceGap(-0.1, -0.4))).toBeInTheDocument();
    await userEvent.click(chip(0));
    expect(onSelectTurn).toHaveBeenCalledWith(0);
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  test('doubles: a lead pair graded a mistake gets no chip, because the lead reading there is close to a coin flip', () => {
    const played = rankedChoice('team 34', 'Lead Ogerpon-Cornerstone + Rillaboom', -0.35);
    const best = rankedChoice('team 12', 'Lead Chi-Yu + Okidogi', -0.1);
    const leads = leadAnalysis({ p2: { played, best, regret: 0.25, tier: 'mistake' } });
    render(<EvalGameReport report={gameReport()} playerNames={names} leads={leads} onSelectTurn={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /^T0/ })).toBeNull();
    expect(screen.queryByText(/better: Chi-Yu \+ Okidogi/)).toBeNull();
  });

  test('a misplay whose regret is over 1 shows the two win chances it spans (2630685175 t8)', () => {
    const misplays = [
      { turn: 8, side: 'p2' as const, regret: 1.687, played: 'Taunt→Calyrex-Ice + Body Press→Terapagos-Stellar', better: 'Astral Barrage + Body Press→Calyrex-Ice', tier: 'mistake' as const, span: { from: 0.92, to: -0.767 } },
      { turn: 3, side: 'p1' as const, regret: 0.3, played: 'Stone Edge', better: 'Earthquake', tier: 'mistake' as const },
    ];
    render(<EvalGameReport report={gameReport({ misplays })} playerNames={names} />);
    expect(within(chip(8)).getByText('85% to 19%')).toBeInTheDocument();
    expect(within(chip(8)).queryByText(/−84%/)).toBeNull();
    expect(within(chip(3)).getByText(winDeltaText(-0.3))).toBeInTheDocument();
  });

  test.each([
    ['singles', undefined, 'Stone Edge'],
    ['doubles, three of eight down', 0.5, 'Taunt→Calyrex-Ice + Body Press→Terapagos-Stellar'],
  ] as const)('%s: a misplay under a regret of 1 prints the size its card prints, the difference of the two chances', (_scene, share, played) => {
    const span = { from: 0.4, to: 0.1, ...(share === undefined ? {} : { faintedFraction: share }) };
    const misplays = [{ turn: 5, side: 'p1' as const, regret: 0.3, played, better: 'Earthquake', tier: 'mistake' as const, span }];
    render(<EvalGameReport report={gameReport({ misplays })} playerNames={names} />);
    expect(within(chip(5)).getByText(chanceGap(0.4, 0.1, share))).toBeInTheDocument();
    expect(chanceGap(0.4, 0.1, share)).not.toBe(winDeltaText(-0.3));
  });

  test('a misplay span prints at the turn\'s fainted share, the same map as the graph', () => {
    const span = { from: 0.5, to: -0.5, faintedFraction: 0.5 };
    const misplays = [{ turn: 12, side: 'p1' as const, regret: 1.4, played: 'Stone Edge', better: 'Earthquake', tier: 'mistake' as const, span }];
    render(<EvalGameReport report={gameReport({ misplays })} playerNames={names} />);
    const late = (x: number) => Math.round(100 / (1 + Math.exp(-3.1 * x)));
    expect(within(chip(12)).getByText(`${late(0.5)}% to ${late(-0.5)}%`)).toBeInTheDocument();
  });

  test('a key moment whose read lost ground shows the turn\'s movement, not the praise badge', () => {
    const read = { playedRaw: null, played: rankedChoice('move hypervoice', 'Hyper Voice', 0.3), best: null, safe: null, regret: 0, riskPaidOff: true };
    const moment = turnAnalysis(9, { attribution: 'p1-read', p1: read, swing: -0.544, chanceDelta: -0.687 });
    render(<EvalGameReport report={gameReport({ keyMoments: [moment] })} playerNames={names} />);
    expect(within(chip(9)).queryByText("Alice's read paid off")).toBeNull();
    expect(within(chip(9)).getByText('chance swing (rolls, crits, reveals)')).toBeInTheDocument();
  });

  test.each([
    ['singles', 'Hyper Voice', 'Hyper Voice'],
    ['doubles', 'Breaking Swipe + Make It Rain', 'Breaking Swipe + Make It Rain'],
  ] as const)('%s: a turn that is a read and a key moment shows one chip, the key moment, with the read\'s move and its swing', (_scene, label, shown) => {
    const read = { playedRaw: null, played: rankedChoice('move x', label, 0.3), best: null, safe: null, regret: 0, riskPaidOff: true };
    const moment = turnAnalysis(2, { attribution: 'p1-read', p1: read, swing: 0.2, chanceDelta: 0.05 });
    const reads = [{ turn: 2, side: 'p1' as const, played: label, payoff: 0.14 }, { turn: 4, side: 'p2' as const, played: 'Body Press', payoff: 0.1 }];
    render(<EvalGameReport report={gameReport({ keyMoments: [moment], reads })} playerNames={names} />);
    expect(screen.getAllByRole('button', { name: /^T2(?!\d)/ })).toHaveLength(1);
    expect(within(chip(2)).getByText("Alice's read paid off")).toBeInTheDocument();
    expect(within(chip(2)).getByText(shown)).toBeInTheDocument();
    expect(within(chip(2)).getByText(winDeltaText(0.2))).toBeInTheDocument();
    expect(within(chip(2)).queryByText(/^read paid off/)).toBeNull();
    expect(within(chip(4)).getByText(`read paid off ${winDeltaText(0.1)}`)).toBeInTheDocument();
  });

  test.each([
    ['singles', 'Hyper Voice'],
    ['doubles', 'Breaking Swipe + Make It Rain'],
  ] as const)('%s: a key moment that praises player 2\'s read prints the number from Bob\'s side, player 1\'s keeps its sign', (_scene, label) => {
    const read = { playedRaw: null, played: rankedChoice('move x', label, 0.3), best: null, safe: null, regret: 0, riskPaidOff: true };
    const p2Moment = turnAnalysis(7, { attribution: 'p2-read', p2: read, swing: -0.58, chanceDelta: -0.1 });
    const p1Moment = turnAnalysis(8, { attribution: 'p1-read', p1: read, swing: 0.12, chanceDelta: 0.02 });
    render(<EvalGameReport report={gameReport({ keyMoments: [p2Moment, p1Moment] })} playerNames={names} />);
    expect(within(chip(7)).getByText("Bob's read paid off")).toBeInTheDocument();
    expect(within(chip(7)).getByText(winDeltaText(0.58))).toBeInTheDocument();
    expect(within(chip(7)).queryByText(winDeltaText(-0.58))).toBeNull();
    expect(within(chip(8)).getByText(winDeltaText(0.12))).toBeInTheDocument();
  });

  test.each([
    ['singles', 'Hyper Voice'],
    ['doubles', 'Breaking Swipe + Make It Rain'],
  ] as const)('%s: a key moment where both sides read prints each player\'s own number', (_scene, label) => {
    const read = (payoff: number) => ({ playedRaw: null, played: rankedChoice('move x', label, 0.3), best: null, safe: null, regret: 0, riskPaidOff: true, riskPayoff: payoff });
    const moment = turnAnalysis(5, { attribution: 'both-read', p1: read(0.12), p2: read(0.08), swing: 0.04 });
    render(<EvalGameReport report={gameReport({ keyMoments: [moment] })} playerNames={names} />);
    expect(within(chip(5)).getByText(`Alice ${winDeltaText(0.12)} · Bob ${winDeltaText(0.08)}`)).toBeInTheDocument();
  });

  test.each([
    ['singles, player 1 misplays', 'p1', 'mistake', 'Stone Edge', -0.2],
    ['doubles, player 2 misplays', 'p2', 'mistake', 'Pollen Puff + Body Press', 0.4],
    ['Champions VGC, player 1 blunders', 'p1', 'blunder', 'Throat Chop + Protect', 0.37],
    ['VGC, player 2 blunders', 'p2', 'blunder', 'Fake Out + Protect', -0.3],
  ] as const)('%s: the key moment prints the misplay\'s own cost, the number of the misplay chip, never the turn\'s swing', (_scene, key, tier, label, swing) => {
    const side = misplayedSide(tier, { played: rankedChoice('move x', label, tier === 'blunder' ? -0.15 : 0.1) });
    const moment = turnAnalysis(5, { attribution: `${key}-decision`, [key]: side, swing, decisionDelta: swing });
    render(<EvalGameReport report={gameReport({ keyMoments: [moment] })} playerNames={names} />);
    const cost = chanceGap(0.35, tier === 'blunder' ? -0.15 : 0.1);
    expect(within(chip(5)).getByText(cost)).toBeInTheDocument();
    expect(within(chip(5)).queryByText(winDeltaText(swing))).toBeNull();
  });

  test.each([
    ['singles', 'Wood Hammer', 'Wood Hammer'],
    ['doubles', 'Wood Hammer + Protect', 'Wood Hammer + Protect'],
  ] as const)('%s: a turn that is an unpunished risk and a key moment shows one chip, the key moment, with the risk\'s move and its swing', (_scene, label, shown) => {
    const risk = { playedRaw: null, played: rankedChoice('move x', label, 0.3), best: null, safe: null, regret: 0.12, riskUnpunished: true };
    const moment = turnAnalysis(6, { attribution: 'p1-decision', p1: risk, swing: -0.16, decisionDelta: -0.16 });
    const misplays = [
      { turn: 6, side: 'p1' as const, regret: 0.12, played: label, better: 'Protect', tier: 'mistake' as const, riskUnpunished: true },
      { turn: 9, side: 'p2' as const, regret: 0.1, played: 'Body Press', better: 'Protect', tier: 'mistake' as const, riskUnpunished: true },
    ];
    render(<EvalGameReport report={gameReport({ keyMoments: [moment], misplays })} playerNames={names} />);
    expect(screen.getAllByRole('button', { name: /^T6(?!\d)/ })).toHaveLength(1);
    expect(within(chip(6)).getByText('Alice took a risk (unpunished)')).toBeInTheDocument();
    expect(within(chip(6)).getByText(shown)).toBeInTheDocument();
    expect(within(chip(6)).getByText(winDeltaText(-0.16))).toBeInTheDocument();
    expect(within(chip(6)).queryByText('risk (unpunished)')).toBeNull();
    expect(within(chip(9)).getByText('risk (unpunished)')).toBeInTheDocument();
  });

  test('a key moment that names no risk of the side keeps the side\'s risk chip, and a side whose only risk chip went is not called clean', () => {
    const risk = { playedRaw: null, played: rankedChoice('move x', 'Wood Hammer', 0.3), best: null, safe: null, regret: 0.12, riskUnpunished: true };
    const moment = turnAnalysis(6, { attribution: 'p2-decision', p1: risk, swing: -0.16 });
    const misplays = [{ turn: 6, side: 'p1' as const, regret: 0.12, played: 'Wood Hammer', better: 'Protect', tier: 'mistake' as const, riskUnpunished: true }];
    render(<EvalGameReport report={gameReport({ keyMoments: [moment], misplays })} playerNames={names} />);
    expect(screen.getAllByRole('button', { name: /^T6(?!\d)/ })).toHaveLength(2);
    expect(screen.getByText('risk (unpunished)')).toBeInTheDocument();
    cleanup();
    const same = turnAnalysis(6, { attribution: 'p1-decision', p1: risk, swing: -0.16 });
    render(<EvalGameReport report={gameReport({ keyMoments: [same], misplays })} playerNames={names} />);
    expect(screen.queryByText('risk (unpunished)')).toBeNull();
    expect(screen.queryByText('Alice: no clear misplays')).toBeNull();
    expect(screen.getByText('Bob: no clear misplays')).toBeInTheDocument();
  });

  test('a chance chip prints the chance part and the net, 573756 t73: +13% from the roll (net +5%)', () => {
    const rolled = turnAnalysis(73, { attribution: 'chance', swing: 0.103, chanceDelta: 0.269, rolledFor: { p1: true, p2: false } });
    const reread = turnAnalysis(74, { attribution: 'chance', swing: -0.2, chanceDelta: -0.35, rolledFor: { p1: false, p2: false } });
    const plain = turnAnalysis(75, { attribution: 'shift', swing: 0.4, chanceDelta: 0.1 });
    render(<EvalGameReport report={gameReport({ keyMoments: [rolled, reread, plain] })} playerNames={names} />);
    expect(within(chip(73)).getByText('+13% from the roll (net +5%)')).toBeInTheDocument();
    expect(within(chip(74)).getByText('−18% (net −10%)')).toBeInTheDocument();
    expect(within(chip(75)).getByText(winDeltaText(0.4))).toBeInTheDocument();
  });

  test('a denied end at odds 1 reads as a sure KO that never came, never as a 100% roll or a failed one', () => {
    const deniedEnd = { turn: 9, side: 'p2' as const, species: 'Kingambit', odds: 1, removes: 'Garchomp', turnsRemaining: 12 };
    render(<EvalGameReport report={gameReport({ deniedEnd })} playerNames={names} />);
    expect(within(chip(9)).getByText('one sure KO from ending it, never came')).toBeInTheDocument();
    expect(screen.queryByText(/100% roll/)).toBeNull();
    expect(chip(9).getAttribute('title')).toContain('the knock-out never came');
    expect(chip(9).getAttribute('title')).not.toMatch(/[—–]/);
  });

  test('an untracked report makes no "clean" claims; a missing accuracy shows a dash', () => {
    const misplays = [{ turn: 2, side: 'p2' as const, regret: 0.25, played: 'Protect', better: 'Tailwind', tier: 'mistake' as const }];
    render(<EvalGameReport report={gameReport({ tracked: false, accuracy: { p1: 88, p2: null }, misplays })} playerNames={names} />);
    expect(screen.getByText(/^accuracy:/)).toHaveTextContent('accuracy: Alice 88% · Bob —');
    expect(screen.queryByText(/no clear misplays/)).toBeNull();
    expect(within(chip(2)).getByText('Bob')).toBeInTheDocument();
  });
});
