import { describe, expect, test } from 'vitest';
import type { Battle, PokemonSet } from '@pkmn/sim';
import { formatRules, logRules } from '@fulllifegames/replay-core';
import { analyzeTurn } from '../src/analysis';
import { runsAheadOfSwitch } from '../src/played-marks';
import { detectSacks, parsePlayedActions, parsePlayedActionsDoubles, type HeldMark, type PlayedTurn } from '../src/played';
import { loadSimMods } from '../src/forward/sim-mods';
import type { RankedChoice } from '../src/types';
import { mon, RULES, type Mode, type Rules } from './dice-fixtures';
import { dexOfRules, SWEEP_CASES } from './dice-sweep-support';
import { battleOf } from './power-oracle';

await loadSimMods('gen9championsou');

const rules = logRules('');
const NO_GIMMICK = { tera: false, mega: false, ultra: false };
const held = (mark: Partial<HeldMark> & Pick<HeldMark, 'reason'>): HeldMark => ({
  before: [], after: [], speedMoved: false, activations: [], ...NO_GIMMICK, ...mark,
});

describe('a slot whose own line is a cant chose a move the log never shows', () => {
  test('doubles: the flinched slot is held, with the moves logged before and after its cant line', () => {
    const played = parsePlayedActionsDoubles([
      '|move|p2b: Sneasler|Protect|p2b: Sneasler',
      '|-singleturn|p2b: Sneasler|Protect',
      '|move|p1a: Rillaboom|Fake Out|p2a: Whimsicott',
      '|-damage|p2a: Whimsicott|80/100',
      '|cant|p2a: Whimsicott|flinch',
      '|move|p1b: Basculegion|Flip Turn|p2b: Sneasler',
      '|-activate|p2b: Sneasler|move: Protect',
      '|turn|2',
    ]);
    expect(played.p2Slots).toEqual([null, expect.objectContaining({ name: 'Protect' })]);
    expect(played.held).toEqual({
      p2: [held({
        reason: 'flinch',
        before: [{ slot: 'p2b', move: 'Protect' }, { slot: 'p1a', move: 'Fake Out' }],
        after: [{ slot: 'p1b', move: 'Flip Turn' }],
        activations: ['|-activate|p2b: Sneasler|move: Protect'],
      }), null],
    });
    expect(played.fell).toBeUndefined();
  });

  test('singles: the flinched side is held beside its cant reason', () => {
    const played = parsePlayedActions([
      '|move|p1a: Rillaboom|Fake Out|p2a: Whimsicott',
      '|-damage|p2a: Whimsicott|80/100',
      '|cant|p2a: Whimsicott|flinch',
      '|turn|2',
    ], rules);
    expect(played.p2).toBeNull();
    expect(played.prevented).toEqual({ p2: 'flinch' });
    expect(played.held).toEqual({ p2: [held({ reason: 'flinch', before: [{ slot: 'p1a', move: 'Fake Out' }] })] });
  });

  test('doubles and singles: the cant line that names the clicked move keeps the name, and a gimmick shown before stays with the slot', () => {
    const doubles = parsePlayedActionsDoubles([
      '|-terastallize|p2a: Incineroar|Grass',
      '|move|p1a: Grimmsnarl|Taunt|p2a: Incineroar',
      '|cant|p2a: Incineroar|move: Taunt|Parting Shot',
      '|move|p2b: Rillaboom|Grassy Glide|p1a: Grimmsnarl',
    ]);
    expect(doubles.held?.p2?.[0]).toEqual(held({
      reason: 'move: Taunt', named: 'Parting Shot', tera: true,
      before: [{ slot: 'p1a', move: 'Taunt' }], after: [{ slot: 'p2b', move: 'Grassy Glide' }],
    }));
    const singles = parsePlayedActions([
      '|-mega|p2a: Gardevoir|Gardevoir|Gardevoirite',
      '|move|p1a: Grimmsnarl|Taunt|p2a: Gardevoir',
      '|cant|p2a: Gardevoir|move: Taunt|Calm Mind',
    ], rules);
    expect(singles.held?.p2?.[0]).toEqual(held({
      reason: 'move: Taunt', named: 'Calm Mind', mega: true, speedMoved: true, before: [{ slot: 'p1a', move: 'Taunt' }],
    }));
  });

  test('singles: the move the cant line names is the side\'s click, with its gimmick, and the record keeps that it never ran', () => {
    const played = parsePlayedActions([
      '|-terastallize|p2a: Clefable|Fairy',
      '|move|p1a: Grimmsnarl|Taunt|p2a: Clefable',
      '|cant|p2a: Clefable|move: Taunt|Calm Mind',
      '|turn|2',
    ], rules);
    expect(played.p2).toEqual({ kind: 'move', name: 'Calm Mind', tera: true });
    expect(played.prevented).toEqual({ p2: 'move: Taunt' });
    expect(played.held?.p2?.[0]).toEqual(expect.objectContaining({ reason: 'move: Taunt', named: 'Calm Mind', tera: true }));
    const chopped = parsePlayedActions(['|move|p1a: Kingambit|Throat Chop|p2a: Primarina', '|cant|p2a: Primarina|move: Throat Chop'], rules);
    expect([chopped.p2, chopped.prevented]).toEqual([null, { p2: 'move: Throat Chop' }]);
  });
});

describe('a cant line with an [of] field names the blocker, never the slot that lost its move', () => {
  test('doubles: the Armor Tail holder keeps its own later move, and the Fake Out user keeps Fake Out', () => {
    const played = parsePlayedActionsDoubles([
      '|move|p1a: Rillaboom|Fake Out|p2a: Whimsicott|[still]',
      '|cant|p2b: Farigiraf|ability: Armor Tail|Fake Out|[of] p1a: Rillaboom',
      '|move|p2a: Whimsicott|Tailwind|p2a: Whimsicott',
      '|move|p2b: Farigiraf|Trick Room|p2b: Farigiraf',
    ]);
    expect(played.p1Slots?.[0]).toEqual(expect.objectContaining({ name: 'Fake Out' }));
    expect(played.p2Slots).toEqual([expect.objectContaining({ name: 'Tailwind' }), expect.objectContaining({ name: 'Trick Room' })]);
    expect(played.held).toBeUndefined();
  });

  test('singles: the Queenly Majesty holder keeps its own later move', () => {
    const played = parsePlayedActions([
      '|move|p1a: Rillaboom|Grassy Glide|p2a: Tsareena|[still]',
      '|cant|p2a: Tsareena|ability: Queenly Majesty|Grassy Glide|[of] p1a: Rillaboom',
      '|move|p2a: Tsareena|High Jump Kick|p1a: Rillaboom',
    ], rules);
    expect(played.p1).toEqual(expect.objectContaining({ name: 'Grassy Glide' }));
    expect(played.p2).toEqual(expect.objectContaining({ name: 'High Jump Kick' }));
    expect(played.prevented).toBeUndefined();
    expect(played.held).toBeUndefined();
  });
});

describe('a switch after the turn\'s first move is forced, and a drag is never chosen', () => {
  test('doubles: the Eject Button switch leaves the slot held; the body that came in is no choice either', () => {
    const played = parsePlayedActionsDoubles([
      '|move|p1a: Kingambit|Sucker Punch|p2a: Amoonguss',
      '|-enditem|p2a: Amoonguss|Eject Button',
      '|switch|p2a: Gholdengo|Gholdengo|100/100',
      '|move|p2b: Rillaboom|Wood Hammer|p1a: Kingambit',
    ]);
    expect(played.p2Slots).toEqual([null, expect.objectContaining({ name: 'Wood Hammer' })]);
    expect(played.held?.p2?.[0]).toEqual(held({ reason: 'forced', speedMoved: true, before: [{ slot: 'p1a', move: 'Sucker Punch' }] }));
  });

  test('singles: the Emergency Exit switch is no choice', () => {
    const played = parsePlayedActions([
      '|move|p1a: Kingambit|Kowtow Cleave|p2a: Golisopod',
      '|-activate|p2a: Golisopod|ability: Emergency Exit',
      '|switch|p2a: Corviknight|Corviknight, M|100/100',
    ], rules);
    expect(played.p2).toBeNull();
    expect(played.prevented).toEqual({ p2: 'forced' });
    expect(played.held?.p2?.[0]).toEqual(held({
      reason: 'forced', before: [{ slot: 'p1a', move: 'Kowtow Cleave' }], activations: ['|-activate|p2a: Golisopod|ability: Emergency Exit'],
    }));
  });

  test('doubles and singles: a drag leaves the dragged slot held', () => {
    const doubles = parsePlayedActionsDoubles([
      '|move|p1a: Dragonite|Dragon Tail|p2b: Ursaluna',
      '|drag|p2b: Amoonguss|Amoonguss|100/100',
      '|move|p2a: Rillaboom|Fake Out|p1a: Dragonite',
    ]);
    expect(doubles.p2Slots).toEqual([expect.objectContaining({ name: 'Fake Out' }), null]);
    expect(doubles.held?.p2?.[1]).toEqual(held({ reason: 'drag', before: [{ slot: 'p1a', move: 'Dragon Tail' }] }));
    const singles = parsePlayedActions(['|move|p1a: Skarmory|Whirlwind|p2a: Dragonite', '|drag|p2a: Ferrothorn|Ferrothorn|100/100'], rules);
    expect([singles.p2, singles.prevented, singles.held?.p2?.[0]?.reason]).toEqual([null, { p2: 'drag' }, 'drag']);
  });

  test('doubles and singles: the switch that Pursuit runs ahead of stays the chosen switch', () => {
    const lines = [
      '|-activate|p2a: Alakazam|move: Pursuit',
      '|move|p1a: Tyranitar|Pursuit|p2a: Alakazam',
      '|-damage|p2a: Alakazam|40/100',
      '|switch|p2a: Snorlax|Snorlax, M|100/100',
    ];
    expect(parsePlayedActionsDoubles(lines).p2Slots?.[0]).toEqual({ kind: 'switch', name: 'Snorlax', species: 'Snorlax' });
    const singles = parsePlayedActions(lines, logRules('|gen|4'));
    expect([singles.p2, singles.held]).toEqual([{ kind: 'switch', name: 'Snorlax', species: 'Snorlax' }, undefined]);
  });
});

const publicLines = (battle: Battle): string[] => battle.log.filter((line, index, log) => !line.startsWith('|split|') && !log[index - 1]?.startsWith('|split|'));
const turnOne = (battle: Battle): string[] => publicLines(battle).slice(publicLines(battle).lastIndexOf('|turn|1') + 1);

function switchOut(rules: Rules, mode: Mode, move: string, level = 1, species = 'Gengar'): string[] {
  const body = (species: string, moves: string[]): PokemonSet => mon(rules, { species, moves, gender: 'M' });
  const leaving = { ...body(species, ['splash']), level };
  const p1 = mode === 'singles' ? [leaving, body('Snorlax', ['splash'])] : [leaving, body('Blissey', ['splash']), body('Snorlax', ['splash'])];
  const p2 = mode === 'singles' ? [body('Tyranitar', [move])] : [body('Tyranitar', [move]), body('Chansey', ['splash'])];
  const battle = battleOf(mode === 'singles' ? rules.singles : rules.doubles!, p1, p2);
  const clicks = mode === 'singles' ? ['switch 2', 'move 1'] : ['switch 3, move 1', 'move 1 1, move 1'];
  if (!battle.choose('p1', clicks[0]) || !battle.choose('p2', clicks[1])) throw new Error(`${rules.name} ${mode}: refused`);
  return turnOne(battle);
}

const gameOf = (rules: Rules, mode: Mode) => formatRules(mode === 'singles' ? rules.singles : rules.doubles!);
const parse = (lines: string[], rules: Rules, mode: Mode): PlayedTurn =>
  mode === 'singles' ? parsePlayedActions(lines, gameOf(rules, mode)) : parsePlayedActionsDoubles(lines, gameOf(rules, mode));
const leaver = (played: PlayedTurn) => (played.p1Slots ? played.p1Slots[0] : played.p1);
const aheadMoves = (rules: Rules) => {
  const dex = dexOfRules(rules);
  return dex.moves.all().filter(move => move.exists && move.gen <= dex.gen && runsAheadOfSwitch(dex, move.id));
};

describe('a body knocked out on its way out chose to switch', () => {
  for (const { rules, mode, name } of SWEEP_CASES.filter(entry => entry.rules.generation >= 2)) {
    test(`${name}: every move of the Dex that runs ahead of a switch`, () => {
      const moves = aheadMoves(rules);
      expect(moves.map(move => move.id)).toContain('pursuit');
      for (const move of moves) {
        const lines = switchOut(rules, mode, move.id);
        expect(lines.some(line => line.startsWith('|faint|p1a')), move.id).toBe(true);
        const played = parse(lines, rules, mode);
        expect(leaver(played), move.id).toEqual({ kind: 'switch', name: '', caughtBy: move.name });
        expect([played.prevented, played.fell, played.held], move.id).toEqual([undefined, undefined, undefined]);
        expect(played.p2Slots?.[0] ?? played.p2, move.id).toEqual(expect.objectContaining({ kind: 'move', name: move.name }));
        expect(detectSacks(lines, null, gameOf(rules, mode)).p1, move.id).toBeUndefined();
      }
    });
  }

  test.each(['singles', 'doubles'] as const)('%s: a body that survives the hit keeps the switch it made', mode => {
    const rules = RULES[3];
    const lines = switchOut(rules, mode, 'pursuit', 100, 'Skarmory');
    expect(lines.some(line => line.startsWith('|-activate|p1a: Skarmory|move: Pursuit'))).toBe(true);
    expect(lines.some(line => line.startsWith('|faint|'))).toBe(false);
    expect(leaver(parse(lines, rules, mode))).toEqual({ kind: 'switch', name: 'Snorlax', species: 'Snorlax' });
  });

  test('singles: a body that fell before its own move stays prevented by the faint', () => {
    const played = parsePlayedActions(['|move|p2a: Tyranitar|Pursuit|p1a: Gengar', '|-damage|p1a: Gengar|0 fnt', '|faint|p1a: Gengar'], logRules('|gen|4'));
    expect([played.p1, played.prevented, played.fell?.p1?.[0]?.before.length]).toEqual([null, { p1: 'faint' }, 1]);
  });

  test('doubles: a switch forced after a move is no click', () => {
    const played = parsePlayedActionsDoubles([
      '|move|p2b: Weavile|Ice Punch|p1a: Golisopod',
      '|-damage|p1a: Golisopod|40/100',
      '|-activate|p1a: Golisopod|ability: Emergency Exit',
      '|-activate|p1a: Golisopod|move: Pursuit',
      '|move|p2a: Tyranitar|Pursuit|p1a: Golisopod|[from] Pursuit',
      '|-damage|p1a: Golisopod|0 fnt',
      '|faint|p1a: Golisopod',
    ]);
    expect(played.p1Slots?.[0]).toBeNull();
    expect(played.fell?.p1?.[0]).toBeDefined();
  });
});

describe('the grade of a turn with a caught switch', () => {
  const row = (choice: string, label: string, ev: number): RankedChoice => ({ choice, label, ev, worstCase: ev });
  const grade = (played: PlayedTurn, p1: RankedChoice[]) => analyzeTurn({
    turn: 3, result: { score: 0, interval: 0, depthCompleted: 1, perSide: { p1, p2: [row('move pursuit', 'Pursuit', 0)] } },
    played, playedOutcome: null, scoreBefore: 0, scoreAfter: null,
  });

  test('singles: no stand-in move, no grade', () => {
    const lines = switchOut(RULES[3], 'singles', 'pursuit');
    const side = grade(parsePlayedActions(lines, gameOf(RULES[3], 'singles')), [row('move shadowball', 'Shadow Ball', 0.5), row('switch 2', '→ Snorlax', 0.1)]).p1;
    expect([side.played, side.regret, side.tier, side.neverActed]).toEqual([null, null, undefined, undefined]);
    expect(side.playedRaw?.caughtBy).toBe('Pursuit');
  });

  test('doubles: the slot takes a switch row, and only the partner is graded', () => {
    const played: PlayedTurn = {
      p1: null, p2: null,
      p1Slots: [{ kind: 'switch', name: '', caughtBy: 'Pursuit' }, { kind: 'move', name: 'Splash', tera: false, targetLoc: null }],
      p2Slots: [{ kind: 'move', name: 'Pursuit', tera: false, targetLoc: 1 }, null],
    };
    const side = grade(played, [
      row('move shadowball 1, move splash', 'Shadow Ball + Splash', 0.9),
      row('switch 3, move bodyslam 1', '→ Snorlax + Body Slam', 0.6),
      row('switch 4, move splash', '→ Mew + Splash', 0.5),
      row('switch 3, move splash', '→ Snorlax + Splash', 0.2),
    ]).p1;
    expect(side.played?.choice).toBe('switch 4, move splash');
    expect(side.noChoiceSlots).toEqual([{ slot: 0, reason: 'caught', move: 'Pursuit' }]);
    expect([side.best?.choice, side.regret]).toEqual(['switch 4, move splash', 0]);
    expect(side.playedPartial).toBe(true);
  });
});
