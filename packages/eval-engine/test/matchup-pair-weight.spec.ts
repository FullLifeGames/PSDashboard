import { describe, expect, test } from 'vitest';
import type { Battle, Pokemon, PokemonSet } from '@pkmn/sim';
import { createMatchupCache, evaluatePosition } from '../src/eval-function';
import { matchupTerms } from '../src/score/matchup';
import { loadSimMods } from '../src/forward/sim-mods';
import { advancePosition, createRootPosition, type SimPosition } from '../src/forward-model';
import { boundaryEvent } from '../src/ko-odds';
import { lastPairRace, lastPairValue } from '../src/score/last-pair';
import { unansweredMons } from '../src/score/unanswered';
import { PAIR_BOARDS, pairBoard } from './damage-board';
import { set } from './move-oracle';
import { battleOf } from './power-oracle';
import { readManifest, readSerialized, reviveBattle, SWEEP_SEED } from './relation-checks';

await loadSimMods('gen9championscustomgame');

interface Mode { name: string; format: string; doubles: boolean; ruleset: 'standard' | 'vgc' | 'champions' }
const MODES: Mode[] = [
  { name: 'Gen 9 singles', format: 'gen9customgame', doubles: false, ruleset: 'standard' },
  { name: 'Champions singles', format: 'gen9championscustomgame', doubles: false, ruleset: 'champions' },
  { name: 'VGC doubles', format: 'gen9doublescustomgame', doubles: true, ruleset: 'vgc' },
  { name: 'Champions doubles', format: 'gen9championsdoublescustomgame', doubles: true, ruleset: 'champions' },
];

const splash = (species: string) => set(species, ['splash']);
const striker = (): PokemonSet => set('Garchomp', ['crunch', 'splash'], { item: 'Choice Scarf' });
const bulky = (): PokemonSet => set('Snorlax', ['bodyslam', 'splash']);

interface Duel { battle: Battle; mine: Pokemon; theirs: Pokemon }

function duel(mode: Mode, mine: PokemonSet, theirs: PokemonSet): Duel {
  const battle = battleOf(mode.format, [mine, ...(mode.doubles ? [mine] : [])], [theirs, ...(mode.doubles ? [theirs] : [])]);
  return { battle, mine: battle.sides[0].active[0]!, theirs: battle.sides[1].active[0]! };
}

function worstStep(mode: Mode, battle: Battle, body: Pokemon, own: boolean): number {
  const termAt = (hp: number): number => {
    body.sethp(hp);
    return matchupTerms(battle, createMatchupCache(mode.ruleset)).matchup;
  };
  let previous = termAt(body.maxhp);
  let worst = 0;
  for (let hp = body.maxhp - 1; hp >= 1; hp--) {
    const term = termAt(hp);
    worst = Math.max(worst, own ? term - previous : previous - term);
    previous = term;
  }
  return worst;
}

const TOLERANCE = 1e-12;

describe.each(MODES)('$name', mode => {
  const pairs = [
    { kind: 'a pair the body can only lose', mine: () => splash('Clefable'), theirs: striker },
    { kind: 'a pair the body can only win', mine: striker, theirs: () => splash('Clefable') },
    { kind: 'a pair that turns with the HP of the body', mine: bulky, theirs: striker },
  ];
  describe.each(pairs)('$kind', ({ mine, theirs }) => {
    test('own HP down never raises the matchup term, one HP point at a time', () => {
      const { battle, mine: body } = duel(mode, mine(), theirs());
      expect(worstStep(mode, battle, body, true)).toBeLessThanOrEqual(TOLERANCE);
    });

    test('foe HP down never lowers the matchup term, one HP point at a time', () => {
      const { battle, theirs: body } = duel(mode, mine(), theirs());
      expect(worstStep(mode, battle, body, false)).toBeLessThanOrEqual(TOLERANCE);
    });
  });
});

const boardOf = (file: string): SimPosition => {
  const entry = readManifest().find(each => each.file === `positions/${file}.json`)!;
  return createRootPosition(readSerialized(entry), entry.ruleset);
};

const FALLEN_HEALERS = [
  {
    scene: 'singles 2658658993 turn 2: Dazzling Gleam knocks Dondozo out before it rests',
    board: () => boardOf('gen9ou-2658658993-t2'), side: 1, healer: 'Dondozo', heals: 201, falls: 151,
  },
  {
    scene: 'Doubles OU 912045 after turn 8: Gunk Shot knocks Sinistcha out before it heals',
    board: () => advancePosition(boardOf('smogtours-gen9doublesou-912045-t8'), 'move earthpower 1, move trickroom', 'move earthpower 1, move gunkshot 1', [...SWEEP_SEED]),
    side: 0, healer: 'Sinistcha', heals: 242, falls: 208,
  },
] as const;

describe('a healer that falls before it heals answers no more than one that lives to heal', () => {
  test.each(FALLEN_HEALERS)('$scene', ({ board, side, healer, heals, falls }) => {
    const position = board();
    const battle = reviveBattle(position.serialized, 'standard');
    const body = battle.sides[side].pokemon.find(mon => mon.species.name === healer)!;
    const coverageAt = (hp: number): number => {
      body.hp = hp;
      return (side === 0 ? 1 : -1) * matchupTerms(battle, createMatchupCache('standard')).coverage;
    };
    expect(coverageAt(falls)).toBeLessThanOrEqual(coverageAt(heals) + TOLERANCE);
  });
});

describe('a weaker Great Tusk never stands better against a Dondozo that rests', () => {
  const WEAKENED: [string, (body: Pokemon, battle: Battle) => void][] = [
    ['Attack -2', body => { body.boosts.atk = -2; }],
    ['burned', (body, battle) => { body.setStatus('brn', battle.sides[1].active[0]!, null, true); }],
  ];
  const board = (mode: Mode): Battle => {
    const tusk = set('Great Tusk', ['headlongrush', 'closecombat', 'knockoff', 'rapidspin'], { ability: 'Protosynthesis' });
    const dozo = set('Dondozo', ['wavecrash', 'rest', 'sleeptalk', 'curse'], { ability: 'Water Veil' });
    const battle = battleOf(mode.format, [tusk, ...(mode.doubles ? [splash('Blissey')] : [])], [dozo, ...(mode.doubles ? [splash('Blissey')] : [])]);
    if (mode.doubles) for (const side of battle.sides) side.active[1]!.sethp(1);
    return battle;
  };

  test.each(MODES.filter(mode => !mode.name.startsWith('Champions')).flatMap(mode => WEAKENED.map(([state, weaken]) => ({ mode, name: mode.name, state, weaken }))))('$name, $state', ({ mode, weaken }) => {
    const read = (battle: Battle) => {
      const cache = createMatchupCache(mode.ruleset);
      return { coverage: matchupTerms(battle, cache).coverage, value: evaluatePosition(battle, cache) };
    };
    const [healthy, weak] = [board(mode), board(mode)];
    weaken(weak.sides[0].active[0]!, weak);
    const [before, after] = [read(healthy), read(weak)];
    expect(after.coverage).toBeLessThanOrEqual(before.coverage + TOLERANCE);
    expect(after.value).toBeLessThanOrEqual(before.value + TOLERANCE);
  });
});

describe.each(PAIR_BOARDS)('a knockout counts in the race when at least half the damage rolls bring it: $name', ({ format, ruleset, few, most }) => {
  const read = ({ hp, rolls }: { hp: number; rolls: number }) => {
    const { battle, mine, theirs } = pairBoard(format, hp);
    expect(boundaryEvent(battle, mine, theirs, 'dragonclaw')?.normalKillRolls).toBe(rolls);
    const cache = createMatchupCache(ruleset);
    const race = lastPairRace(battle, cache)!;
    return { matchup: matchupTerms(battle, cache).matchup, lastPair: lastPairValue(race), unanswered: unansweredMons(battle, cache) };
  };

  test('the pair is Snorlax\'s where 2 of 16 rolls take it', () => {
    const { matchup, lastPair, unanswered } = read(few);
    expect(matchup).toBeLessThan(0);
    expect(lastPair).toBeLessThan(0);
    expect([unanswered.p1, unanswered.p2]).toEqual([[], ['Snorlax']]);
  });

  test(`the pair is Garchomp's where ${most.rolls} of 16 rolls take Snorlax`, () => {
    const { matchup, lastPair, unanswered } = read(most);
    expect(matchup).toBeGreaterThan(0);
    expect(lastPair).toBeGreaterThan(0);
    expect([unanswered.p1, unanswered.p2]).toEqual([['Garchomp'], []]);
  });
});

describe('a tracked pair alone on the board reads the winner the dice give', () => {
  test.each([
    ['VGC 2629783504 turn 3, Flutter Mane takes Lunala with 4 of 16 rolls', 'gen9vgc2026regi-2629783504-t3', 'Flutter Mane', 'Lunala', -1],
    ['Doubles OU 2660802611 turn 2, Landorus beats Ogerpon-Hearthflame', 'gen9doublesou-2660802611-t2', 'Landorus', 'Ogerpon-Hearthflame', 1],
    ['Champions VGC 2634199230 turn 5, Grimmsnarl falls to Maushold', 'gen9championsvgc2026regmbbo3-2634199230-t5', 'Grimmsnarl', 'Maushold-Four', -1],
  ] as const)('%s', (_scene, file, mine, theirs, winner) => {
    const entry = readManifest().find(each => each.file === `positions/${file}.json`)!;
    const battle = reviveBattle(readSerialized(entry), entry.ruleset);
    [mine, theirs].forEach((species, index) => {
      const side = battle.sides[index]!;
      for (const body of side.pokemon) if (body.species.name !== species) Object.assign(body, { hp: 0, fainted: true });
      side.pokemonLeft = 1;
      expect(side.pokemon.filter(body => !body.fainted)).toHaveLength(1);
    });
    expect(Math.sign(matchupTerms(battle, createMatchupCache(entry.ruleset)).matchup)).toBe(winner);
  });
});
