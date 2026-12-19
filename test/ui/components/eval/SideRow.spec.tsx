import { describe, expect, test, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { winDeltaText, winPctText, winPercent, type SideAnalysis } from '@fulllifegames/eval-engine';
import { registerChampionsDex, rulesDex, toId as toID, type GameRules } from '@fulllifegames/replay-core';
import { Battle, Dex, Teams } from '@pkmn/sim';
import * as championsMod from '@pkmn/mods/champions';
import { playedSlotsLabel } from '../../../../src/components/eval/turn-copy';
import { SideRow } from '../../../../src/components/eval/SideRow';
import { evalResult, rankedChoice } from '../../fixtures/eval-result';
import { chanceGap, misplayedSide, sideAnalysis } from '../../fixtures/analysis';

describe('SideRow', () => {
  test('a side on the engine\'s line: the played move with its win chance and floor, the agreement tick, no comparison', async () => {
    const onExplore = vi.fn();
    const side = sideAnalysis();
    render(<SideRow name="Alice" side={side} onExplore={onExplore} />);
    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(screen.getByText(/^played /)).toHaveTextContent(`played Earthquake (${winPctText(0.35)})`);
    expect(screen.getByText(/· risked/)).toHaveTextContent(`· risked ${winPctText(0.15)}`);
    await userEvent.click(screen.getByRole('button', { name: '✓ the engine\'s move ↗' }));
    expect(onExplore).toHaveBeenCalledWith(side.best);
    expect(screen.queryByText('difference:')).toBeNull();
  });

  test.each([[false, 'Play this turn in a variation; the opponent plays its top choice.'],
    [true, 'Play this turn in a variation; the opponent reads your move and plays the reply the search rates lowest for it.']])(
    'the engine-move titles follow the setting (opponentReads %s)', (opponentReads, title) => {
      const { rerender } = render(<SideRow name="Alice" side={sideAnalysis()} onExplore={vi.fn()} opponentReads={opponentReads} />);
      expect(screen.getByRole('button', { name: '✓ the engine\'s move ↗' })).toHaveAttribute('title', title);
      rerender(<SideRow name="Alice" side={misplayedSide()} onExplore={vi.fn()} opponentReads={opponentReads} />);
      expect(screen.getByRole('button', { name: 'Earthquake ↗' })).toHaveAttribute('title', title);
    });

  test('a mistake: the regret chip, the played line against the engine line, and their difference', async () => {
    const onExplore = vi.fn();
    const side = misplayedSide();
    const { rerender } = render(<SideRow name="Alice" side={side} onExplore={onExplore} />);
    expect(screen.getByText(`mistake · ${chanceGap(0.35, 0.1)}`)).toHaveAttribute('title', 'Alice gave up this much win probability vs the engine\'s best.');
    expect(screen.queryByText(/engine:/)).toBeNull();
    expect(screen.getByText(`${winPctText(0.1)} played`)).toBeInTheDocument();
    expect(screen.getByText('· worst vs Leech Seed')).toBeInTheDocument();
    expect(screen.getByText(`${winPctText(0.35)} better:`)).toBeInTheDocument();
    expect(screen.getByText('· worst vs Protect')).toBeInTheDocument();
    expect(screen.queryByText('difference:')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Earthquake ↗' }));
    expect(onExplore).toHaveBeenCalledWith(side.best);

    const teraBest = rankedChoice('move earthquake terastallize', 'Tera + Earthquake', 0.35);
    rerender(<SideRow name="Alice" side={misplayedSide('mistake', { best: teraBest, played: rankedChoice('move earthquake', 'Earthquake', 0.1) })} />);
    expect(screen.getByText('difference:').nextElementSibling).toHaveTextContent(/^only the/);
  });

  test('the better line through a forced switch shows the switch alone, never the waiting placeholder', () => {
    const best = rankedChoice('switch 2', '→ Tyranitar', 0.35, {
      punishedBy: 'Ice Punch', line: [{ p1: '→ Keldeo', p2: '(waiting)' }, { p1: 'Hydro Pump', p2: 'High Jump Kick' }],
    });
    render(<SideRow name="Alice" side={misplayedSide('mistake', { best, safe: best })} />);
    expect(screen.getByText('then → Keldeo → Hydro Pump · High Jump Kick')).toBeInTheDocument();
    expect(screen.queryByText(/\(waiting\)/)).toBeNull();
  });

  test.each([['singles', 'Earthquake'], ['doubles', 'Fake Out → Rillaboom + Spore → Tornadus']])('the better line (%s) reads its later steps from the result\'s usual line, with the opponent-reads setting on too', (kind, label) => {
    const pick = (name: string) => ({ choice: name.toLowerCase(), label: name, slots: [null] });
    const line = (steps: [string, string][], extra = {}) => ({
      side: 'p1' as const, label, choice: 'move earthquake', for: ['engine' as const], end: 0.1, endFainted: 0, visits: 50, ...extra,
      steps: [{ p1: pick(label), p2: pick('Leech Seed'), dice: [] }, ...steps.map(([a, b]) => ({ p1: pick(a), p2: pick(b), dice: [] }))],
    });
    const best = rankedChoice('move earthquake', label, 0.35, { punishedBy: 'Protect', line: [{ p1: 'Stone Edge', p2: 'Protect' }] });
    const result = evalResult(kind === 'singles' ? 'singles' : 'doubles', {
      lines: [line([['Swords Dance', 'Fake Out']]), line([['Rock Slide', 'Taunt']], { versus: 'worst' })],
    });
    const side = misplayedSide('mistake', { best, safe: best });
    const { rerender } = render(<SideRow name="Alice" side={side} rowLines={{ result, side: 'p1' }} />);
    expect(screen.getByText('then Swords Dance · Fake Out')).toBeInTheDocument();
    expect(screen.queryByText('then Stone Edge · Protect')).toBeNull();
    rerender(<SideRow name="Alice" side={side} rowLines={{ result, side: 'p1' }} opponentReads />);
    expect(screen.getByText('then Swords Dance · Fake Out')).toBeInTheDocument();
    expect(screen.queryByText('then Rock Slide · Taunt')).toBeNull();
    rerender(<SideRow name="Alice" side={side} rowLines={{ result: evalResult('singles'), side: 'p1' }} />);
    expect(screen.getByText('then Stone Edge · Protect')).toBeInTheDocument();
  });

  test('the sack note says which sack it was: a switch-in the hazards took, or a body left in to take the priced hit', () => {
    const { rerender } = render(<SideRow name="Alice" side={sideAnalysis({ sacrifice: { name: 'Weavile', hpFraction: 0.22, healthy: true, hazard: true, verified: true } })} />);
    expect(screen.getByText('· sacked Weavile (22% HP)')).toHaveAttribute('title', expect.stringContaining('entry hazards'));
    rerender(<SideRow name="Alice" side={sideAnalysis({ sacrifice: { name: 'Weavile', hpFraction: 0.6, stayed: true, verified: true } })} />);
    expect(screen.getByText('· sacked Weavile (60% HP)')).toHaveAttribute('title', expect.stringContaining('left in'));
  });

  test('a stayed sack the window did not verify claims no payback (the 573756 t68 shape without verified)', () => {
    // A tiered stayed feed clears the payoff margin but not regret plus margin: demoted (grading.ts sackVerdict).
    const { rerender } = render(<SideRow name="Alice" side={misplayedSide('mistake', { tier: 'inaccuracy', sacrifice: { name: 'Weavile', hpFraction: 0.77, stayed: true } })} />);
    const note = screen.getByText('· sacked Weavile (77% HP)');
    expect(note).toHaveAttribute('title', expect.stringContaining('payoff window'));
    expect(note.getAttribute('title')).not.toContain('paid it back');
    rerender(<SideRow name="Alice" side={sideAnalysis({ sacrifice: { name: 'Weavile', hpFraction: 0.77, stayed: true, verified: true } })} />);
    expect(screen.getByText('· sacked Weavile (77% HP)')).toHaveAttribute('title', expect.stringContaining('paid it back'));
  });

  test('a regret over 1 shows the two win chances it spans, the real regret in the title (2630685175 t8 shape)', () => {
    const played = rankedChoice('move taunt 1, move bodypress 2', 'Taunt→Calyrex-Ice + Body Press→Terapagos-Stellar', -0.767);
    const best = rankedChoice('move astralbarrage, move bodypress 1', 'Astral Barrage + Body Press→Calyrex-Ice', 0.92);
    const { rerender } = render(<SideRow name="Alice" side={misplayedSide('mistake', { played, best, safe: best, regret: 1.687 })} />);
    const chipText = `mistake · ${winPctText(0.92)} to ${winPctText(-0.767)}`;
    expect(chipText).toBe('mistake · 85% to 19%');
    expect(screen.getByText(chipText)).toHaveAttribute('title', expect.stringContaining('regret 1.69 on the score scale from −1 to 1'));
    expect(screen.queryByText(/−84%/)).toBeNull();
    rerender(<SideRow name="Alice" side={misplayedSide()} />);
    expect(screen.getByText(`mistake · ${chanceGap(0.35, 0.1)}`)).toBeInTheDocument();
  });

  test('a sack note names the other bodies the side lost on the turn (912045 t1 shape)', () => {
    const { rerender } = render(<SideRow name="Alice" side={sideAnalysis({ sacrifice: { name: 'Ogerpon', hpFraction: 0.09, alsoFell: ['Rillaboom'] } })} />);
    expect(screen.getByText('· sacked Ogerpon (9% HP), also lost Rillaboom')).toBeInTheDocument();
    rerender(<SideRow name="Alice" side={sideAnalysis({ sacrifice: { name: 'Ogerpon', hpFraction: 0.09 } })} />);
    expect(screen.getByText('· sacked Ogerpon (9% HP)')).toBeInTheDocument();
  });

  test('a blunder reads as a blunder; a setup move softens the chip into a caveat', () => {
    const { rerender } = render(<SideRow name="Alice" side={misplayedSide('blunder')} />);
    expect(screen.getByText(`blunder · ${chanceGap(0.35, -0.15)}`)).toBeInTheDocument();
    rerender(<SideRow name="Alice" side={misplayedSide('mistake', { playedRaw: { kind: 'move', name: 'Swords Dance' }, setupMove: 'Swords Dance' })} />);
    expect(screen.getByText(`${chanceGap(0.35, 0.1)} regret · setup caveat`)).toBeInTheDocument();
  });

  test('singles: a flinched Pokémon reads its own words, and a turn stopped by Taunt keeps its grade with the named move', () => {
    const { rerender } = render(<SideRow name="Alice" side={sideAnalysis({ played: null, playedRaw: null, prevented: 'flinch', heldSlots: [{ slot: 0, reason: 'flinch' }] })} names={['Whimsicott']} />);
    expect(screen.getByText('Whimsicott flinched')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/played|never surfaced/);
    const played = rankedChoice('move thunderwave', 'Thunder Wave', 0.2);
    rerender(<SideRow name="Alice" side={sideAnalysis({ played, playedRaw: { kind: 'move', name: 'Thunder Wave' }, prevented: 'move: Taunt', heldSlots: [{ slot: 0, reason: 'move: Taunt', named: 'Thunder Wave' }] })} names={['Whimsicott']} />);
    expect(document.body.textContent).toContain(`played Thunder Wave (${winPctText(0.2)})`);
    expect(screen.getByText('· Taunt stopped Thunder Wave')).toBeInTheDocument();
  });

  test.each([
    ['flinch', 'Charizard flinched'],
    ['forced', 'Charizard was forced out'],
    ['drag', 'Charizard was dragged out'],
  ])('doubles: the slot that held (%s) reads its words beside the slot that moved, and no fill (VGC and Champions VGC share the row)', (reason, words) => {
    const pair = rankedChoice('move tailwind, move protect', 'Tailwind + Protect', 0.28);
    render(<SideRow name="Alice" side={sideAnalysis({ playedRaw: null, playedSlots: [{ kind: 'move', name: 'Tailwind' }, null], played: pair, best: pair, safe: pair, playedPartial: true, heldSlots: [{ slot: 1, reason }] })} names={['Whimsicott', 'Charizard']} />);
    expect(document.body.textContent).toContain(`played Tailwind (${winPctText(0.28)})`);
    expect(screen.getByText(`· ${words}`)).toBeInTheDocument();
    expect(screen.queryByText('· partner unseen')).toBeNull();
    expect(document.body.textContent).not.toMatch(/Protect/);
  });

  test('an unpunished risk, a paid-off read, a sack, and a deeper verification each get their note', () => {
    const { rerender } = render(<SideRow name="Alice" side={misplayedSide('mistake', { riskUnpunished: true })} />);
    expect(screen.getByText(`${chanceGap(0.35, 0.1)} regret · risk unpunished`)).toBeInTheDocument();
    expect(screen.getByText(`at worst ${winPctText(0.15)} · safe:`)).toBeInTheDocument();

    rerender(<SideRow name="Alice" side={sideAnalysis({ riskPaidOff: true, riskPayoff: 0.12, safe: rankedChoice('move protect', 'Protect', 0.05) })} />);
    expect(screen.getByText(`read paid off · ${winDeltaText(0.12)}`)).toBeInTheDocument();

    rerender(<SideRow name="Alice" side={misplayedSide('mistake', { sacrifice: { name: 'Toxapex', hpFraction: 0.12 } })} />);
    expect(screen.getByText('· sacked Toxapex (12% HP)')).toBeInTheDocument();
    expect(screen.queryByText(/^mistake ·/)).toBeNull();

    rerender(<SideRow name="Alice" side={sideAnalysis({ verifiedAtDepth: true, tier: 'inaccuracy', regret: 0.12, played: rankedChoice('move stoneedge', 'Stone Edge', 0.23) })} />);
    expect(screen.getByText('· verified deeper')).toBeInTheDocument();
    expect(screen.getByText(`· inaccuracy (${winDeltaText(-0.12)})`)).toBeInTheDocument();
  });

  test('a paid-off read on a turn its side lost shows no praise chip (912045 t9 shape)', () => {
    const read = sideAnalysis({ riskPaidOff: true, riskPayoff: 0.12, safe: rankedChoice('move protect', 'Protect', 0.05) });
    const { rerender } = render(<SideRow name="Alice" side={read} lostGround />);
    expect(screen.queryByText(/read paid off/)).toBeNull();
    expect(screen.queryByText(/regret/)).toBeNull();
    rerender(<SideRow name="Alice" side={read} />);
    expect(screen.getByText(`read paid off · ${winDeltaText(0.12)}`)).toBeInTheDocument();
  });

  test('a prevented action and an unseen partner are spelled out; the sensitivity note names the guessed item', () => {
    const { rerender } = render(<SideRow name="Alice" side={sideAnalysis({ played: null, playedRaw: null, prevented: 'flinch' })} />);
    expect(screen.getByText('Slot A flinched')).toBeInTheDocument();
    expect(screen.getByText(/engine:/)).toHaveTextContent(`engine: Earthquake (${winPctText(0.35)})`);

    const sensitivity = { species: 'Kingambit', alternatives: [{ item: 'Leftovers', tier: 'none' as const }, { item: 'Air Balloon', tier: 'mistake' as const }] };
    rerender(<SideRow name="Alice" side={sideAnalysis({ playedPartial: true, sensitivity })} />);
    expect(screen.getByText('· partner unseen')).toBeInTheDocument();
    expect(screen.getByText('± hinges on Kingambit')).toHaveAttribute('title', 'The verdict depends on a guessed item: Leftovers: fine · Air Balloon: mistake');
  });
  test('the hindsight line shows only for a read that cleared the gate, on a clean row and a mistaken one', () => {
    const line = 'Against Iron Head, switching to Heatran was worth +28% more.';
    const read = { response: '→ Heatran', against: 'Iron Head', gain: 0.56 };
    const { rerender } = render(<SideRow name="Alice" side={sideAnalysis({ hindsightRead: { ...read, shown: true, line } })} />);
    expect(screen.getByText(line)).toBeInTheDocument();
    rerender(<SideRow name="Alice" side={sideAnalysis({ hindsightRead: read })} />);
    expect(screen.queryByText(line)).toBeNull();
    expect(screen.queryByText(/was worth/)).toBeNull();
    rerender(<SideRow name="Alice" side={misplayedSide('mistake', { hindsightRead: { ...read, shown: true, line } })} />);
    expect(screen.getByText(line)).toBeInTheDocument();
  });

  test('an unpunished risk whose safe line did as well against the reply that came says so in the chip title, never "the read came true"', () => {
    const held = { against: 'Toxic', playedValue: 0.189, safeValue: 0.19 };
    const side = misplayedSide('mistake', { riskUnpunished: true, safeAgainstClick: held });
    const { rerender } = render(<SideRow name="Alice" side={side} />);
    const chip = screen.getByText(`${chanceGap(0.35, 0.1)} regret · risk unpunished`);
    expect(chip).toHaveAttribute(
      'title',
      'The floor assumes Leech Seed; the opponent chose Toxic instead, and against that the safe line did as well or better.',
    );
    expect(screen.queryByText(/read paid off/)).toBeNull();
    rerender(<SideRow name="Alice" side={misplayedSide('mistake', { riskUnpunished: true })} />);
    expect(screen.getByText(`${chanceGap(0.35, 0.1)} regret · risk unpunished`).getAttribute('title')).toContain('so the read came true');
  });

  test('an inaccuracy whose read paid off shows the read alone; the review and the report list it the same way', () => {
    const paid = sideAnalysis({ tier: 'inaccuracy', regret: 0.09, riskPaidOff: true, riskPayoff: 0.09, played: rankedChoice('move stoneedge', 'Stone Edge', 0.26) });
    const { rerender } = render(<SideRow name="Alice" side={paid} />);
    expect(screen.getByText(`read paid off · ${winDeltaText(0.09)}`)).toBeInTheDocument();
    expect(screen.queryByText(/· inaccuracy/)).toBeNull();
    rerender(<SideRow name="Alice" side={paid} lostGround />);
    expect(screen.queryByText(/read paid off/)).toBeNull();
    expect(screen.getByText('· inaccuracy (−4%)')).toBeInTheDocument();
  });

  test.each([
    ['singles, opening', 'Earthquake', 'Stone Edge', 0.35, 0.24, undefined, '66%', '61%', '−5%'],
    ['doubles, three of eight down', 'Fake Out → Rillaboom + Spore → Tornadus', 'Protect → Rillaboom + Spore → Tornadus', 0.3, 0.18, 0.5, '72%', '64%', '−8%'],
  ])('an inaccuracy chip (%s) is the gap of the two chances beside it, the title keeps the regret', (_scene, bestLabel, playedLabel, best, played, share, bestPct, playedPct, size) => {
    const side = sideAnalysis({
      tier: 'inaccuracy', regret: best - played, faintedFraction: share,
      best: rankedChoice('move 1', bestLabel, best), played: rankedChoice('move 2', playedLabel, played),
    });
    render(<SideRow name="Alice" side={side} />);
    expect(screen.getByText(/^played /)).toHaveTextContent(`played ${playedLabel} (${playedPct})`);
    expect(screen.getByText(/^engine:/)).toHaveTextContent(`engine: ${bestLabel} (${bestPct})`);
    const chip = screen.getByText(`· inaccuracy (${size})`);
    expect(chip.getAttribute('title')).toContain(`regret of ${(best - played).toFixed(2)} on the score scale`);
  });

  test.each([
    ['singles, opening, mistake', 'mistake', 0.35, 0.1, undefined],
    ['singles, opening, blunder', 'blunder', 0.35, -0.15, undefined],
    ['doubles, three of eight down, mistake', 'mistake', 0.3, 0.02, 0.5],
    ['doubles, three of eight down, blunder', 'blunder', 0.42, -0.1, 0.5],
    ['doubles, three of four down, high chances', 'mistake', 0.8, 0.5, 0.75],
  ] as const)('%s: the chip is the gap of the two chances on its rows, the title keeps saying what was given up', (_scene, tier, best, played, share) => {
    const side = misplayedSide(tier, { best: rankedChoice('move 1', 'Earthquake', best), played: rankedChoice('move 2', 'Stone Edge', played), regret: best - played, faintedFraction: share });
    render(<SideRow name="Alice" side={side} />);
    expect(screen.getByText(`${winPercent(played, share)}% played`)).toBeInTheDocument();
    expect(screen.getByText(`${winPercent(best, share)}% better:`)).toBeInTheDocument();
    const chip = screen.getByText(`${tier} · ${chanceGap(best, played, share)}`);
    expect(chip).toHaveAttribute('title', "Alice gave up this much win probability vs the engine's best.");
    expect(chip.textContent).not.toContain(winDeltaText(-(best - played)));
  });

  test('a null-move alternative as the better row, and a safe line, are the pair the chip reads', () => {
    const alternative = rankedChoice('move 3', 'Stone Edge', 0.3);
    const { rerender } = render(<SideRow name="Alice" side={misplayedSide('mistake', { bestNull: { alternative } as SideAnalysis['bestNull'] })} />);
    expect(screen.getByText(`${winPercent(0.3)}% better:`)).toBeInTheDocument();
    expect(screen.getByText(`mistake · ${chanceGap(0.3, 0.1)}`)).toBeInTheDocument();
    rerender(<SideRow name="Alice" side={misplayedSide('mistake', { riskUnpunished: true, safe: rankedChoice('move 4', 'Protect', 0.2, { worstCase: 0.18 }) })} />);
    expect(screen.getByText(`at worst ${winPercent(0.18)}% · safe:`)).toBeInTheDocument();
    expect(screen.getByText(`${chanceGap(0.35, 0.1)} regret · risk unpunished`)).toBeInTheDocument();
  });

  test('doubles: a blunder beside an unpunished read prints the best pair\'s size and the safe row as a floor', () => {
    const share = 0.25;
    const best = rankedChoice('move weatherball 1, move protect', 'Weather Ball → Incineroar + Protect', 0.15, { worstCase: -0.28 });
    const played = rankedChoice('move heatwave, move suckerpunch 1', 'Heat Wave + Sucker Punch → Incineroar', -0.3);
    const side = misplayedSide('blunder', { riskUnpunished: true, safe: best, best, played, faintedFraction: share, regret: 0.45 });
    expect(chanceGap(0.15, -0.3, share)).not.toBe(chanceGap(-0.28, -0.3, share));
    render(<SideRow name="juacox300" side={side} />);
    expect(screen.getByText(`${chanceGap(0.15, -0.3, share)} regret · risk unpunished`)).toBeInTheDocument();
    expect(screen.getByText(`at worst ${winPercent(-0.28, share)}% · safe:`)).toBeInTheDocument();
  });

  test('singles: a body knocked out before it moved says so, names the stand-in\'s chance and the engine\'s move, and earns no tick', () => {
    const standIn = rankedChoice('move painsplit', 'stayed in (KO’d before acting)', 0.11);
    const best = rankedChoice('move painsplit', 'Pain Split', 0.11);
    render(<SideRow name="Alice" side={sideAnalysis({ playedRaw: null, played: standIn, best, safe: best, neverActed: true, prevented: 'faint' })} />);
    expect(document.body.textContent).not.toMatch(/stayed in|KO’d|played /);
    expect(screen.getByText(/knocked out before it moved/)).toHaveTextContent(`knocked out before it moved, so the log shows no choice · staying in ${winPctText(0.11)}`);
    expect(screen.queryByText(/the engine's move/)).toBeNull();
    expect(screen.getByText(/engine:/)).toHaveTextContent(`engine: Pain Split (${winPctText(0.11)})`);
    expect(screen.queryByText(/risked/)).toBeNull();
  });

  test('singles: a stand-in that is not the engine\'s move still reads as no choice, with the engine\'s move beside it', () => {
    const standIn = rankedChoice('move splash', 'stayed in (KO’d before acting)', -0.1);
    const best = rankedChoice('move painsplit', 'Pain Split', 0.11);
    render(<SideRow name="Alice" side={sideAnalysis({ playedRaw: null, played: standIn, best, safe: best, regret: null, neverActed: true, prevented: 'faint' })} />);
    expect(screen.getByText(/knocked out before it moved/)).toHaveTextContent(`staying in ${winPctText(-0.1)}`);
    expect(screen.getByText(/engine:/)).toHaveTextContent(`engine: Pain Split (${winPctText(0.11)})`);
  });

  describe.each([
    ['Doubles OU 2663093831 t7', 'fell', 'Orthworm', 'Protect', 'Iron Defense + Protect', 'Orthworm was knocked out before it moved, so the log shows no choice'],
    ['Champions VGC 2682637901 t6', 'ended', 'Volcarona', 'Aqua Jet', 'Quiver Dance + Aqua Jet', 'Volcarona was cut off by the end of the game, so the log shows no choice'],
  ] as const)('%s: a slot with no logged action (%s)', (_scene, reason, name, moved, filled, words) => {
    const pair = rankedChoice('move 1, move 2', filled, 0.47, 0.2);
    const other = rankedChoice('move 3, move 4', 'Fake Out → Rillaboom + Spore → Tornadus', 0.47);
    const sideOf = (extra: Partial<SideAnalysis> = {}) => sideAnalysis({
      playedRaw: null, playedSlots: [null, { kind: 'move', name: moved }], played: pair, best: pair, safe: pair, playedPartial: true,
      noChoiceSlots: [{ slot: 0, reason }], ...extra,
    });

    test('the card names the move that was played, says why the other slot shows none, and never names the stand-in', () => {
      render(<SideRow name="Alice" side={sideOf({ best: other, safe: other })} names={[name, 'Partner']} />);
      expect(screen.getByText(/^played /)).toHaveTextContent(`played ${moved} (${winPctText(0.47)})`);
      expect(screen.getByText(`· ${words}`)).toBeInTheDocument();
      expect(screen.queryByText('· partner unseen')).toBeNull();
      expect(document.body.textContent).not.toContain(filled);
    });

    test('the stand-in earns no tick and no floor note: its row is the engine\'s pricing', () => {
      render(<SideRow name="Alice" side={sideOf()} names={[name, 'Partner']} />);
      expect(screen.queryByText(/the engine's move/)).toBeNull();
      expect(screen.getByText(/engine:/)).toHaveTextContent(`engine: ${moved} (${winPctText(0.47)})`);
      expect(document.body.textContent).not.toContain(filled);
      expect(screen.queryByText(/risked/)).toBeNull();
    });

    test('the engine column of a better row names the slot that moved, not the stand-in beside it', () => {
      const better = rankedChoice('move 5, move 2', `${filled.split(' + ')[0]} + Spore → Tornadus`, 0.6);
      render(<SideRow name="Alice" side={sideOf({ best: better, safe: better, regret: 0.13, tier: 'inaccuracy' })} names={[name, 'Partner']} />);
      expect(screen.getByText(/engine:/)).toHaveTextContent('engine: Spore → Tornadus');
      expect(document.body.textContent).not.toContain(filled.split(' + ')[0]);
    });

    test('without the names of the bodies the slot reads by its place', () => {
      render(<SideRow name="Alice" side={sideOf()} />);
      expect(screen.getByText(`· ${words.replace(name, 'Slot A')}`)).toBeInTheDocument();
    });
  });

  test('a slot the log shows nothing for and gives no reason stays "partner unseen"; a side with no played slot prints the reasons alone', () => {
    const pair = rankedChoice('move 1, move 2', 'Quiver Dance + Aqua Jet', 0.47);
    const { rerender } = render(<SideRow name="Alice" side={sideAnalysis({ playedRaw: null, playedSlots: [null, { kind: 'move', name: 'Aqua Jet' }], played: pair, best: pair, playedPartial: true })} />);
    expect(screen.getByText('· partner unseen')).toBeInTheDocument();
    rerender(<SideRow name="Alice" side={sideAnalysis({ playedRaw: null, playedSlots: [null, null], played: null, best: pair, safe: pair, regret: null, noChoiceSlots: [{ slot: 0, reason: 'fell' }] })} names={['Raichu']} />);
    expect(screen.getByText('Raichu was knocked out before it moved, so the log shows no choice')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/played |unseen|never surfaced/);
  });

  test('doubles: the stand-in is a singles reading (a slot choice never makes one), so a side with slots keeps its card', () => {
    const slot = { kind: 'move' as const, name: 'Fake Out' };
    const pair = rankedChoice('move 1, move 2', 'Fake Out → Rillaboom + Protect', 0.2);
    render(<SideRow name="Alice" side={sideAnalysis({ playedRaw: null, playedSlots: [slot, null], played: pair, best: pair, safe: pair })} />);
    expect(screen.getByText(/^played /)).toHaveTextContent(`played Fake Out → Rillaboom + Protect (${winPctText(0.2)})`);
    expect(screen.getByText("✓ the engine's move")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/knocked out before it moved/);
  });
});

if (!Dex.formats.get('gen9championscustomgame').exists) registerChampionsDex(championsMod as never, championsMod.Formats as never);

describe('SideRow: the target of a played move', () => {
  test.each([[1, undefined], [3, undefined], [5, undefined], [9, undefined], [9, 'champions']] as const)(
    'the played target follows the simulator for every move of generation %s, mod %s', (gen, mod) => {
      const team = Teams.pack([{ name: 'Pikachu', species: 'Pikachu', item: '', ability: 'Static', moves: ['splash'], nature: 'Hardy', evs: {}, ivs: {}, level: 100, gender: '' } as never]);
      const battle = new Battle({ formatid: toID('gen9customgame'), seed: '1,2,3,4', p1: { name: 'A', team }, p2: { name: 'B', team } });
      const moves = rulesDex(gen, mod).moves.all();
      expect(moves.length).toBeGreaterThan(100);
      const aimed = (name: string) => playedSlotsLabel(sideAnalysis({ playedSlots: [{ kind: 'move', name, targetLoc: -1 }] }), ['Ally'], ['Foe'], { rules: { gen, mod } })?.includes('→');
      for (const move of moves) expect(aimed(move.name), move.name).toBe(battle.actions.targetTypeChoices(move.target));
    });

  const pair = rankedChoice('move 1, move 2', 'Protect + Pollen Puff', -0.2);
  const played = (name: string, targetLoc: number | null | undefined) => {
    const action = { kind: 'move' as const, name, ...(targetLoc === undefined ? {} : { targetLoc }) };
    return sideAnalysis({ playedRaw: null, playedSlots: [null, action], played: pair, best: pair, safe: pair, playedPartial: true, noChoiceSlots: [{ slot: 0, reason: 'fell' }] });
  };
  const text = (move: string, targetLoc: number | null | undefined, rules: GameRules) => {
    render(<SideRow name="Alice" playerNames={['Alice', 'Bob']} side={played(move, targetLoc)} names={['Orthworm', 'Dragonite']} foeNames={['Ting-Lu', 'Incineroar']} host={{ rules }} />);
    return screen.getByText(/^played /).textContent;
  };

  test.each([
    ['Doubles OU, a self move logs its user as the target', 'Protect', -2, { gen: 9, mod: undefined }, 'Protect'],
    ['Doubles OU, a side move names no target', 'Wide Guard', -2, { gen: 9, mod: undefined }, 'Wide Guard'],
    ['Doubles OU, a spread move names no target', 'Earthquake', 1, { gen: 9, mod: undefined }, 'Earthquake'],
    ['Doubles OU, a move at one foe keeps its target', 'Drain Punch', 2, { gen: 9, mod: undefined }, 'Drain Punch→Incineroar'],
    ['VGC, a move at the partner keeps its target', 'Pollen Puff', -1, { gen: 9, mod: undefined }, 'Pollen Puff→Orthworm'],
    ['Champions VGC, a self move names no target', 'Protect', -2, { gen: 9, mod: 'champions' }, 'Protect'],
    ['singles has no target to name', 'Earthquake', undefined, { gen: 9, mod: undefined }, 'Earthquake'],
  ] as const)('%s', (_scene, move, loc, rules, shown) => {
    expect(text(move, loc, rules)).toBe(`played ${shown} (${winPctText(-0.2)})`);
  });
});

describe('SideRow: the reply the click meets', () => {
  test.each([
    ['singles', 'Earthquake', '→ Rotom-Wash'],
    ['doubles', 'Fake Out → Rillaboom + Spore → Tornadus', 'Taunt → Amoonguss + Wood Hammer → Incineroar'],
  ] as const)('%s: with the result in hand the click titles name the reply the setting plays, and only while it is on', (kind, label, reply) => {
    const result = evalResult(kind);
    const best = result.perSide.p1[0];
    const rowLines = { result, side: 'p1' as const };
    const named = `Play this turn in a variation; the opponent reads your move and answers with ${reply}.`;
    const general = 'Play this turn in a variation; the opponent plays its top choice.';
    const { rerender } = render(<SideRow name="Alice" side={sideAnalysis({ best, played: best })} onExplore={vi.fn()} opponentReads rowLines={rowLines} />);
    expect(screen.getByRole('button', { name: '✓ the engine\'s move ↗' })).toHaveAttribute('title', named);
    const played = rankedChoice('move stoneedge', 'Stone Edge', 0.1);
    rerender(<SideRow name="Alice" side={misplayedSide('mistake', { best, safe: best, played })} onExplore={vi.fn()} opponentReads rowLines={rowLines} />);
    expect(screen.getByRole('button', { name: `${label} ↗` })).toHaveAttribute('title', named);
    rerender(<SideRow name="Alice" side={misplayedSide('mistake', { best, safe: best, played })} onExplore={vi.fn()} rowLines={rowLines} />);
    expect(screen.getByRole('button', { name: `${label} ↗` })).toHaveAttribute('title', general);
  });

  const worstVs = (kind: 'singles' | 'doubles', thinLast: boolean) => {
    const base = evalResult(kind);
    const matrix = base.matrix!;
    const last = matrix.p2Labels.length - 1;
    const cells = matrix.p1Labels.map((_, i) => matrix.p2Labels.map((__, j) => (thinLast && i === 0 && j === last ? { visits: 3, verified: false } : { visits: 20, verified: true })));
    const best = { ...base.perSide.p1[0], punishedBy: matrix.p2Labels[last] };
    const played = rankedChoice('move stoneedge', 'Stone Edge', 0.1, { punishedBy: 'Leech Seed' });
    return { name: 'Alice', side: misplayedSide('mistake', { best, safe: best, played }), rowLines: { result: { ...base, matrix: { ...matrix, cells } }, side: 'p1' as const }, floor: best.punishedBy };
  };

  test('doubles: on, "worst vs" beside the better line names the reply the click plays where the row\'s floor rests on a thin cell', () => {
    const { floor, ...props } = worstVs('doubles', true);
    const { rerender } = render(<SideRow {...props} />);
    expect(screen.getByText(`· worst vs ${floor}`)).not.toHaveAttribute('title');
    rerender(<SideRow {...props} opponentReads />);
    expect(screen.getByText('· worst vs Tailwind + Grassy Glide → Incineroar')).toHaveAttribute('title',
      `The reply the opponent plays when it reads this move. The lowest cell of the row, ${floor}, rests on a thinly searched cell.`);
    expect(screen.queryByText(`· worst vs ${floor}`)).toBeNull();
    expect(screen.getByText('· worst vs Leech Seed')).not.toHaveAttribute('title');
  });

  test.each(['singles', 'doubles'] as const)('%s: on, a floor no ranked reply holds gives way to the opponent\'s best row, and the title says so, not that a cell is thin', kind => {
    const base = evalResult(kind);
    const matrix = base.matrix!;
    const cells = matrix.p1Labels.map(() => matrix.p2Labels.map(() => ({ visits: 3, verified: false })));
    const floor = 'Struggle';
    const best = { ...base.perSide.p1[0], punishedBy: floor };
    const played = rankedChoice('move stoneedge', 'Stone Edge', 0.1, { punishedBy: 'Gone Away' });
    const props = { name: 'Alice', side: misplayedSide('mistake', { best, safe: best, played }), rowLines: { result: { ...base, matrix: { ...matrix, cells } }, side: 'p1' as const } };
    const reply = base.perSide.p2.find(row => row.choice !== 'wait')!.label;
    const { rerender } = render(<SideRow {...props} />);
    expect(screen.getByText(`· worst vs ${floor}`)).not.toHaveAttribute('title');
    rerender(<SideRow {...props} opponentReads />);
    const title = screen.getByText(`· worst vs ${reply}`).getAttribute('title');
    expect(title).toBe(`The reply the opponent plays when it reads this move: its best choice, because the row's lowest cell, ${floor}, matches no ranked reply.`);
    expect(title).not.toMatch(/thinly/);
  });

  test('singles: on, when the floor is the reply the click plays, "worst vs" reads as off and carries no title', () => {
    const { floor, ...props } = worstVs('singles', false);
    const { rerender } = render(<SideRow {...props} opponentReads />);
    expect(screen.getByText(`· worst vs ${floor}`)).not.toHaveAttribute('title');
    rerender(<SideRow {...props} />);
    expect(screen.getByText(`· worst vs ${floor}`)).not.toHaveAttribute('title');
    expect(screen.getByText('· worst vs Leech Seed')).toBeInTheDocument();
  });
});
