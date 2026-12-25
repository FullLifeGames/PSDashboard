import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Battle } from '@pkmn/sim';
import { loadSimMods } from '../src/forward/sim-mods';
import { configureSimFast, resetSimFastForTests, SIM_FAST_LEVERS } from '../src/forward/sim-fast/state';
import { serializeBattleStable } from '../src/forward/serialize';
import { battleFaintedFraction, subSearchDepth1 } from '../src/search';
import { autoTurnSettings } from '../src/search/budget';
import { replacementPicker, type ReplacementPicker, type TurnScore } from '../src/search/line-replacement';
import type { StaticRuleset } from '../src/eval-function';
import { set } from './move-oracle';
import { battleOf, fingerprint } from './power-oracle';

await loadSimMods('gen9championsou');

type Slots = [side: 0 | 1, slot: 0 | 1][];
interface Format { name: string; format: string; ruleset: StaticRuleset; bodies: number; fallen?: number; mode: 'matrix' | 'mcts' }

const FORMATS: Format[] = [
  { name: 'singles', format: 'gen9customgame', ruleset: 'standard', bodies: 6, mode: 'matrix' },
  { name: 'singles, a quarter of the bodies fainted', format: 'gen9customgame', ruleset: 'standard', bodies: 4, fallen: 1, mode: 'mcts' },
  { name: 'Doubles OU', format: 'gen9doublescustomgame', ruleset: 'standard', bodies: 6, mode: 'mcts' },
  { name: 'VGC', format: 'gen9doublescustomgame', ruleset: 'vgc', bodies: 4, mode: 'mcts' },
  { name: 'Champions OU', format: 'gen9championscustomgame', ruleset: 'champions', bodies: 6, mode: 'matrix' },
  { name: 'Champions VGC', format: 'gen9championsdoublescustomgame', ruleset: 'champions', bodies: 4, mode: 'mcts' },
];
const DOUBLES = FORMATS.filter(entry => /doubles/.test(entry.format));

const BODIES = [
  ['Garchomp', 'Earthquake', 'Dragon Claw'], ['Snorlax', 'Body Slam', 'Rest'], ['Corviknight', 'Body Press', 'Roost'],
  ['Hippowdon', 'Earthquake', 'Slack Off'], ['Dragonite', 'Extreme Speed', 'Roost'], ['Tyranitar', 'Crunch', 'Rock Slide'],
].map(([species, ...moves]) => set(species, ['Splash', ...moves], { level: 50 }));

// Poison takes the last hit point at the turn's end, after both sides' Splash.
function openRequest({ format, bodies, fallen = 0 }: Pick<Format, 'format' | 'bodies' | 'fallen'>, fall: Slots): Battle {
  const battle = battleOf(format, BODIES.slice(0, bodies), BODIES.slice(0, bodies));
  for (const body of battle.sides.flatMap(side => side.pokemon.slice(bodies - fallen))) {
    body.hp = 0;
    body.fainted = true;
  }
  for (const [side, slot] of fall) {
    const body = battle.sides[side].active[slot];
    body.setStatus('psn');
    body.hp = 1;
  }
  const splash = battle.gameType === 'doubles' ? 'move 1, move 1' : 'move 1';
  battle.choose('p1', splash);
  battle.choose('p2', splash);
  return battle;
}

const light: TurnScore = (serialized, settings, cache) => subSearchDepth1(serialized, settings, cache, true).score;
const pickerOf = (ruleset: StaticRuleset, score = light): ReplacementPicker => replacementPicker(ruleset, score);
const choicesOf = (pick: ReturnType<ReplacementPicker>): (string | undefined)[] => [pick?.p1.choice, pick?.p2.choice];
const stateOf = (battle: Battle): string =>
  `${serializeBattleStable(battle)}|${fingerprint(battle, battle.sides.flatMap(side => side.pokemon), 'splash')}`;

const spyOnChoices = (battle: Battle) => vi.spyOn(Object.getPrototypeOf(battle) as Battle, 'choose');

afterEach(() => {
  resetSimFastForTests();
  vi.restoreAllMocks();
});

describe.each(FORMATS)('the replacement at the end of a line: $name', entry => {
  test.each([
    { asked: 'player 1', fall: [[0, 0]] as Slots },
    { asked: 'player 2', fall: [[1, 0]] as Slots },
    { asked: 'both sides', fall: [[0, 0], [1, 0]] as Slots },
  ])('$asked: the side that is asked sends in a body of its bench and the other waits', ({ fall }) => {
    const battle = openRequest(entry, fall);
    expect(autoTurnSettings(battleFaintedFraction(battle), battle.gameType === 'doubles').mode).toBe(entry.mode);
    const before = stateOf(battle);
    const pick = pickerOf(entry.ruleset)(battle, { tera: false });
    expect(stateOf(battle)).toBe(before);
    for (const [index, side] of (['p1', 'p2'] as const).entries()) {
      const { choice, label } = pick![side];
      if (!fall.some(([at]) => at === index)) expect(choice).toBe('wait');
      else expect(label).toMatch(/^→ /);
      if (choice !== 'wait') expect(battle.choose(side, choice), choice).toBe(true);
    }
    expect(battle.requestState).toBe('move');
  }, 60_000);
});

describe.each([FORMATS[0], FORMATS[2]])('one answer per board: $name', entry => {
  test('the pick is the same with the speed layer off and on', () => {
    const [off, on] = [[], SIM_FAST_LEVERS].map(levers => {
      configureSimFast(levers);
      return choicesOf(pickerOf(entry.ruleset)(openRequest(entry, [[0, 0], [1, 0]]), { tera: false }));
    });
    expect(off).toEqual(on);
    expect(off).not.toContain(undefined);
  }, 60_000);

  test('a board that a second line reaches is answered without a second search', () => {
    const pick = pickerOf(entry.ruleset);
    const first = pick(openRequest(entry, [[1, 0]]), { tera: false });
    const again = openRequest(entry, [[1, 0]]);
    const played = spyOnChoices(again);
    expect(choicesOf(pick(again, { tera: false }))).toEqual(choicesOf(first));
    expect(played).not.toHaveBeenCalled();
  }, 60_000);
});

describe('a request with one answer', () => {
  test.each([
    { type: 'singles', format: 'gen9customgame', bodies: 2, fall: [[0, 0], [1, 0]] as Slots, answer: 'switch 2' },
    { type: 'doubles', format: 'gen9doublescustomgame', bodies: 3, fall: [[0, 0], [1, 0]] as Slots, answer: 'switch 3' },
    { type: 'doubles, both slots empty', format: 'gen9doublescustomgame', bodies: 3, fall: [[0, 0], [0, 1], [1, 0], [1, 1]] as Slots, answer: 'switch 3, pass' },
  ])('$type: the last body on the bench comes in without a search', ({ format, bodies, fall, answer }) => {
    const battle = openRequest({ format, bodies }, fall);
    const played = spyOnChoices(battle);
    expect(choicesOf(pickerOf('standard')(battle, { tera: false }))).toEqual([answer, answer]);
    expect(played).not.toHaveBeenCalled();
  });

  test('doubles: the last body fills the first empty slot when only the other side has a choice', () => {
    const battle = openRequest({ format: 'gen9doublescustomgame', bodies: 4 }, [[0, 0], [1, 0], [1, 1]]);
    battle.sides[1].pokemon[3].hp = 0;
    battle.sides[1].pokemon[3].fainted = true;
    const [own, other] = choicesOf(pickerOf('standard')(battle, { tera: false }));
    expect(own).toMatch(/^switch [34]$/);
    expect(other).toBe('switch 3, pass');
  });
});

test.each(DOUBLES)('$name: a side that lost both bodies names two different ones', entry => {
  const battle = openRequest(entry, [[1, 0], [1, 1]]);
  const pick = pickerOf(entry.ruleset)(battle, { tera: false })!;
  const slots = pick.p2.choice.split(', ');
  expect(new Set(slots).size).toBe(2);
  expect(slots.every(slot => /^switch \d$/.test(slot))).toBe(true);
}, 60_000);

test('the matrix board weighs each switch-in by the turn that follows it', () => {
  const battle = openRequest(FORMATS[0], [[0, 0]]);
  const wanted = 'Dragonite';
  const pick = pickerOf('standard', serialized => {
    const [side] = (JSON.parse(serialized) as { sides: { pokemon: { set: { species: string } }[] }[] }).sides;
    return side.pokemon[0].set.species === wanted ? 0.5 : -0.5;
  })(battle, { tera: false });
  expect(pick!.p1.label).toBe(`→ ${wanted}`);
});
