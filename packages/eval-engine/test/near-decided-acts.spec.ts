import { describe, expect, test } from 'vitest';
import type { Battle, PokemonSet } from '@pkmn/sim';
import { loadSimMods } from '../src/forward/sim-mods';
import { unansweredMons } from '../src/eval-function';
import { koOddsForOptions } from '../src/cell-blend';
import { detectRolls } from '../src/dice-events';
import { foeActsBefore } from '../src/score/unanswered';
import { forcedWinSides } from '../src/search/forced-win';
import { rolledSides } from '../src/turn-analysis/luck';
import { PAIR_BOARDS, pairBoard } from './damage-board';
import { set } from './move-oracle';
import { battleOf } from './power-oracle';

// A click's order against the foe's kill: priority first, then effective speed (inverted under Trick Room);
// an exact speed tie may go to the foe.

await loadSimMods('gen9championsou');

const SLOW = { nature: 'Brave', evs: { hp: 252, atk: 252, def: 0, spa: 0, spd: 4, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 0 } };
const FAST = { nature: 'Jolly', evs: { hp: 4, atk: 252, def: 0, spa: 0, spd: 0, spe: 252 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 } };

// Gens 3 to 9 and the Champions mod: boundaryEvent returns nothing for Gens 1 and 2.
const RULES = [
  { name: 'Generation 3', singles: 'gen3customgame', doubles: 'gen3doublescustomgame' },
  { name: 'Generation 4', singles: 'gen4customgame', doubles: 'gen4doublescustomgame' },
  { name: 'Generation 5', singles: 'gen5customgame', doubles: 'gen5doublescustomgame' },
  { name: 'Generation 6', singles: 'gen6customgame', doubles: 'gen6doublescustomgame' },
  { name: 'Generation 7', singles: 'gen7customgame', doubles: 'gen7doublescustomgame' },
  { name: 'Generation 8', singles: 'gen8customgame', doubles: 'gen8doublescustomgame' },
  { name: 'Scarlet/Violet', singles: 'gen9customgame', doubles: 'gen9doublescustomgame' },
  { name: 'Pokémon Champions', singles: 'gen9championscustomgame', doubles: 'gen9championsdoublescustomgame' },
];

describe('the near stage weighs the click by the chance its user acts', () => {
  const attackerSet = (): PokemonSet => set('Tauros', ['doubleedge'], { level: 50, item: 'choiceband' });
  const foeSets = (): PokemonSet[] => [
    set('Alakazam', ['psychic'], { level: 50 }),
    set('Machamp', ['bulkup'], { level: 50 }),
  ];

  function clickScene(format: string, attacker: PokemonSet, partner: PokemonSet, foes: PokemonSet[], speed: -6 | 6): Battle {
    const battle = battleOf(format, [attacker, partner], foes);
    const mine = battle.sides[0].pokemon[0];
    mine.sethp(Math.floor(mine.maxhp / 5));
    mine.setStatus('psn');
    mine.boosts.spe = speed;
    for (const foe of battle.sides[1].pokemon) foe.sethp(1);
    return battle;
  }

  const singlesScene = (speed: -6 | 6): Battle => clickScene('gen9customgame', set('Tauros', ['crushclaw'], { level: 50 }),
    set('Umbreon', ['splash'], { level: 50 }), foeSets(), speed);

  test('singles: a slower click that the foe kills first is no near-decided; the same click going first is', () => {
    const slow = unansweredMons(singlesScene(-6));
    expect(slow.nearDecided).toBeUndefined();
    const fast = unansweredMons(singlesScene(6));
    expect(fast.nearDecided?.side).toBe('p1');
    expect(fast.nearDecided?.species).toBe('Tauros');
    expect(fast.nearDecided?.removes).toBe('Alakazam');
    expect(fast.nearDecided?.odds ?? 0).toBeGreaterThanOrEqual(0.9);
  });

  test('singles: a click with priority acts before a faster foe, the same click without it does not', () => {
    const scene = (move: string): Battle => clickScene('gen9customgame', set('Mamoswine', [move], { level: 50 }),
      set('Skarmory', ['splash'], { level: 50 }),
      [set('Landorus-Therian', ['earthpower'], { level: 50 }), set('Machamp', ['bulkup'], { level: 50 })], -6);
    const iceShard = unansweredMons(scene('iceshard')).nearDecided;
    expect(iceShard?.side).toBe('p1');
    expect(iceShard?.removes).toBe('Landorus-Therian');
    expect(unansweredMons(scene('iciclecrash')).nearDecided).toBeUndefined();
  });

  test('singles: a foe that cannot kill first leaves the click as sure as before', () => {
    const battle = battleOf('gen9customgame', [attackerSet(), attackerSet()],
      [set('Alakazam', ['splash'], { level: 50 }), set('Machamp', ['dynamicpunch'], { level: 50 })]);
    battle.sides[0].active[0]!.boosts.spe = -6;
    const profile = unansweredMons(battle);
    expect((profile.nearDecided ?? profile.decided)?.side).toBe('p1');
  });

  test('doubles: the stage reads slot 0 as the code does, and the same order decides', () => {
    const scene = (speed: -6 | 6): Battle => clickScene('gen9doublescustomgame', set('Tauros', ['crushclaw'], { level: 50 }),
      set('Umbreon', ['splash'], { level: 50 }), foeSets(), speed);
    expect(unansweredMons(scene(-6)).nearDecided).toBeUndefined();
    expect(unansweredMons(scene(6)).nearDecided?.side).toBe('p1');
  });
});

describe.each([['singles', 'gen9customgame'], ['doubles', 'gen9doublescustomgame'], ['Champions singles', 'gen9championscustomgame'], ['Champions doubles', 'gen9championsdoublescustomgame']])('%s: a knockout that a guard at full HP stops', (_name, format) => {
  const doubles = format.includes('doubles');
  const mon = (species: string, moves: string[], extra: Partial<PokemonSet> = {}) => set(species, moves, { evs: { hp: 0, atk: 252, def: 0, spa: 252, spd: 0, spe: 0 }, ...extra });
  interface Board { move: string; user: PokemonSet; holder: PokemonSet; hp?: number; odds: boolean }
  const SASH = mon('Garchomp', ['brickbreak'], { item: 'Focus Sash', ability: 'Rough Skin' });
  const boards: [name: string, board: Board][] = [
    ['Icicle Crash of Weavile into a Focus Sash Garchomp', { move: 'iciclecrash', user: mon('Weavile', ['iciclecrash'], { ability: 'Pressure' }), holder: SASH, odds: true }],
    ['Ice Punch of Weavile into a Focus Sash Garchomp', { move: 'icepunch', user: mon('Weavile', ['icepunch'], { ability: 'Pressure' }), holder: SASH, odds: false }],
    ['Stone Edge of Tyranitar into a Sturdy Crustle', { move: 'stoneedge', user: mon('Tyranitar', ['stoneedge'], { ability: 'Sand Stream' }), holder: mon('Crustle', ['xscissor'], { ability: 'Sturdy', level: 40 }), odds: true }],
    ['High Horsepower of Dugtrio into a Sturdy Magnezone', { move: 'highhorsepower', user: mon('Dugtrio', ['highhorsepower'], { ability: 'Arena Trap' }), holder: mon('Magnezone', ['flashcannon'], { ability: 'Sturdy' }), hp: 0.3, odds: true }],
  ];

  function boardOf({ user, holder, hp = 1 }: Board, hurt: boolean, seed = '1,2,3,4'): Battle {
    const battle = battleOf(format, [user, mon('Corviknight', ['roost'])], doubles ? [holder, mon('Blissey', ['softboiled'])] : [holder], seed);
    const [mine, foe] = battle.sides.map(side => side.active[0]!);
    mine.sethp(Math.floor(mine.maxhp * hp));
    if (hurt) foe.sethp(foe.maxhp - 1);
    return battle;
  }
  const clicks = doubles ? ['move 1 1, move 1', 'move 1 1, move 1'] : ['move 1', 'move 1'];
  const kills = (board: Board, hurt: boolean): number => Array.from({ length: 12 }, (_, seed) => boardOf(board, hurt, `${seed + 1},7,11,13`)).filter(battle => {
    battle.makeChoices(...clicks as [string, string]);
    return battle.sides[1].active[0]!.fainted;
  }).length;
  const oddsOf = (battle: Battle, move: string) => koOddsForOptions(battle, 'p1', [doubles ? `move ${move} 1, move roost` : `move ${move}`])[0];

  test.each(boards)('%s: neither the odds nor the near-decided line promise it, one HP lower the board is open again', (_scene, board) => {
    const guarded = boardOf(board, false);
    expect([kills(board, false), oddsOf(guarded, board.move), unansweredMons(guarded).nearDecided]).toEqual([0, null, undefined]);
    const open = boardOf(board, true);
    expect(kills(board, true)).toBeGreaterThan(5);
    const { nearDecided, decided } = unansweredMons(open);
    expect([oddsOf(open, board.move) !== null, (nearDecided ?? decided)?.side]).toEqual([board.odds, 'p1']);
  });

  test('a Focus Sash on the user lets it act after the foe that would have finished it', () => {
    const near = (item: string) => {
      const battle = battleOf(format, [mon('Snorlax', ['earthquake'], { item }), mon('Corviknight', ['roost'])], doubles ? [mon('Lucario', ['closecombat']), mon('Shedinja', ['splash'])] : [mon('Lucario', ['closecombat'])]);
      battle.sides[1].active[0]!.sethp(20);
      battle.sides[1].active[0]!.boosts.atk = 6;
      return unansweredMons(battle);
    };
    const [bare, sash] = ['', 'Focus Sash'].map(near);
    expect([bare.nearDecided, (sash.nearDecided ?? sash.decided)?.species]).toEqual([undefined, 'Snorlax']);
  });

  test('the hit a Focus Sash survives is no roll of the turn, and names no side to the prover', () => {
    const [, board] = boards[0];
    const battle = boardOf(board, false, '2,7,11,13');
    const [koOdds, { nearDecided }] = [oddsOf(battle, board.move), unansweredMons(battle)];
    expect(forcedWinSides(battle, { score: -0.5, rootOrder: { p1: [], p2: [] }, unanswered: { p1: [], p2: [], ...(nearDecided ? { nearDecided } : {}) } })).toEqual(doubles ? [] : ['p2', 'p1']);
    battle.makeChoices(...clicks as [string, string]);
    const rolls = detectRolls(battle.log, null, 9);
    expect(rolls.hits.find(hit => hit.side === 'p1')).toMatchObject({ target: 'Garchomp', ko: false });
    const played = { played: { choice: `move ${board.move}`, ...(koOdds ? { koOdds } : {}) } } as Parameters<typeof rolledSides>[1];
    expect(rolledSides({ ...rolls, favored: { p1: false, p2: false } }, played, { played: null }, undefined)).toEqual({ p1: false, p2: false });
  });
});

describe.each(RULES)('$name: who acts first, the reading against the simulator', rules => {
  const mon = (moves: string[], extra: Partial<PokemonSet>): PokemonSet => set('Snorlax', moves, { level: 100, ...extra });

  function simFoeFirst(battle: Battle, foeMove: string, myMove: string): boolean {
    const foe = battle.sides[1].active[0]!;
    const mine = battle.sides[0].active[0]!;
    const action = (pokemon: typeof mine, moveid: string) =>
      battle.queue.resolveAction({ choice: 'move', pokemon, moveid, targetLoc: 1 } as never).find(candidate => candidate.choice === 'move')!;
    return battle.comparePriority(action(foe, foeMove) as never, action(mine, myMove) as never) <= 0;
  }

  const dex = battleOf(rules.singles, [mon(['splash'], SLOW)], [mon(['splash'], SLOW)]).dex;
  const priorityMoves = dex.moves.all().filter(move => move.exists && move.gen <= dex.gen && !move.isMax && !move.isZ &&
    move.id !== 'struggle' && move.priority !== 0);

  test('the sweep covers the priority moves of the rule set', () => {
    expect(priorityMoves.length).toBeGreaterThan(15);
    // A move with its own priority handler is not read from the Dex priority: the list stays named so a new one shows.
    const handlers = dex.moves.all().filter(move => move.exists && move.gen <= dex.gen && typeof (move as { onModifyPriority?: unknown }).onModifyPriority === 'function')
      .map(move => move.id).sort();
    expect(handlers).toEqual(dex.gen >= 8 ? ['grassyglide'] : []);
  });

  test.each([
    ['singles', rules.singles],
    ['doubles', rules.doubles],
  ])('%s: every priority move in both seats, at both speeds, at a speed tie and under Trick Room', (_label, format) => {
    const rows: string[] = [];
    for (const trickRoom of dex.gen >= 4 ? [false, true] : [false]) {
      for (const [mineSet, foeSet] of [[SLOW, FAST], [FAST, SLOW], [SLOW, SLOW]] as const) {
        for (const move of priorityMoves) {
          for (const seat of ['mine', 'foe'] as const) {
            const myMove = seat === 'mine' ? move.id : 'tackle';
            const foeMove = seat === 'foe' ? move.id : 'tackle';
            const doubles = format === rules.doubles;
            const battle = battleOf(format,
              [mon([myMove, 'splash'], mineSet), ...(doubles ? [mon(['splash'], SLOW)] : [])],
              [mon([foeMove, 'splash'], foeSet), ...(doubles ? [mon(['splash'], SLOW)] : [])]);
            const mine = battle.sides[0].active[0]!;
            const foe = battle.sides[1].active[0]!;
            if (trickRoom) battle.field.addPseudoWeather('trickroom', mine);
            const sim = simFoeFirst(battle, foeMove, myMove);
            const ours = foeActsBefore(battle, foe, foeMove, mine, myMove);
            if (sim !== ours) rows.push(`${move.id} ${seat} mine=${mineSet === SLOW ? 'slow' : 'fast'} foe=${foeSet === SLOW ? 'slow' : 'fast'} trickroom=${trickRoom}: sim ${sim}, ours ${ours}`);
          }
        }
      }
    }
    expect(rows).toEqual([]);
  });
});

describe('a sweep is not decided on a knockout that 2 of 16 rolls bring', () => {
  test.each(PAIR_BOARDS)('$name', ({ format, few, most }) => {
    expect(unansweredMons(pairBoard(format, few.hp).battle).decided?.species).toBe('Snorlax');
    expect(unansweredMons(pairBoard(format, most.hp).battle).decided?.species).toBe('Garchomp');
  });
});
