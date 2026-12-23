import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Battle, Pokemon, PokemonSet } from '@pkmn/sim';
import { DamageContext } from '../src/score/damage-context';
import { lastPairRace } from '../src/score/last-pair';
import { landingChance } from '../src/score/move-accuracy';
import { createMatchupCache, singleMoveFraction } from '../src/score/threat';
import { setAskCheck } from '../src/sim-ask';
import { fingerprint } from './power-oracle';
import { ALL_VIEWS, battleIn, mon, type SimView } from './sim-views';

type Entry = Record<string, unknown> & { id: string; name: string; exists: boolean; isNonstandard?: string | null; condition?: Record<string, unknown> };

const HOOK = /^on(Any|Ally|Foe|Source)?(Modify)?Accuracy$/;
const real = (entries: readonly unknown[]): Entry[] => (entries as Entry[]).filter(entry => entry.exists && entry.isNonstandard !== 'Future');
const hooked = (entry: Record<string, unknown>): boolean => Object.keys(entry).some(key => HOOK.test(key) && typeof entry[key] === 'function');
const readsWeather = (entry: Record<string, unknown>): boolean => Object.keys(entry).some(key => HOOK.test(key) && /weather/i.test(String(entry[key])));
const writesAccuracy = (entry: Record<string, unknown>): boolean => /\baccuracy\s*=/.test(String(entry.onModifyMove));

const FIXED = ['focusblast', 'stoneedge', 'dynamicpunch', 'zapcannon', 'megakick', 'playrough', 'hydropump', 'thunder', 'blizzard'];
const DECIDED_WITHIN_A_TURN = ['skydrop', 'pursuit'];

interface Scene { name: string; user?: Partial<PokemonSet>; partner?: Partial<PokemonSet>; foe?: Partial<PokemonSet>; ally?: Partial<PokemonSet>; prepare?: (battle: Battle, user: Pokemon, foe: Pokemon) => void }

function boardOf(view: SimView, moveId: string, { user, partner, foe, ally, prepare }: Scene): { battle: Battle; attacker: Pokemon; defender: Pokemon } {
  const second = (extra?: Partial<PokemonSet>) => (view.doubles ? [mon('Chansey', ['splash'], extra)] : []);
  const battle = battleIn(view, [mon('Snorlax', [moveId, 'splash'], user), ...second(partner)], [mon('Mew', ['splash'], foe), ...second(ally)]);
  const [attacker, defender] = [battle.sides[0].active[0]!, battle.sides[1].active[0]!];
  prepare?.(battle, attacker, defender);
  return { battle, attacker, defender };
}

function rolled(view: SimView, moveId: string, scene: Scene): number | null {
  const { battle, attacker, defender } = boardOf(view, moveId, scene);
  [attacker.storedStats.spe, defender.storedStats.spe] = [999, 1];
  const whole = view.dex.gen < 3 ? 256 : 100;
  let chance: number | null = null;
  const roll = battle.randomChance.bind(battle);
  battle.randomChance = (numerator, denominator) => {
    const caller = new Error().stack?.split('\n')[2] ?? '';
    if (denominator === whole && chance === null && battle.activePokemon === attacker && (!view.doubles || battle.activeTarget === defender) && /tryMoveHit|hitStepAccuracy/.test(caller)) {
      chance = numerator / (whole === 256 ? 255 : 100);
      return true;
    }
    return roll(numerator, denominator);
  };
  const clicks = view.doubles ? ['move 1 1, move 1', 'move 1, move 1'] : ['move 1'];
  for (const side of battle.sides) expect(clicks.some(click => battle.choose(side.id, click))).toBe(true);
  const landed = battle.log.some(line => line.startsWith('|-damage|p2a') || line.startsWith('|faint|p2a'));
  return chance === null ? (landed ? 1 : null) : Math.min(1, chance);
}

const setField = (id: string) => (battle: Battle, user: Pokemon): void => { battle.field.addPseudoWeather(id, user); };
const setWeather = (id: string) => (battle: Battle, user: Pokemon): void => { battle.field.setWeather(id, user); };

function scenesOf(view: SimView): Scene[] {
  const abilities = real(view.dex.abilities.all());
  const items = real(view.dex.items.all());
  const speaking = abilities.filter(hooked);
  const weathers = ['', 'raindance', 'sunnyday', 'sandstorm', 'hail', 'snowscape', 'primordialsea', 'desolateland'].filter(id => !id || (view.dex.conditions.get(id).exists && (id !== 'snowscape' || view.dex.gen === 9)));
  const seats: (keyof Pick<Scene, 'user' | 'foe' | 'partner' | 'ally'>)[] = view.doubles ? ['user', 'foe', 'partner', 'ally'] : ['user', 'foe'];
  const breaker = abilities.find(ability => /ignoreAbility\s*=\s*true/.test(String(ability.onModifyMove)) && !hooked(ability))?.name;
  const conditions = real(view.dex.moves.all()).filter(move => move.condition && hooked(move.condition)).map(move => move.id);
  return [
    { name: 'a bare board' },
    ...weathers.flatMap(id => (id ? [{ name: id, prepare: setWeather(id) }] : [])),
    ...weathers.flatMap(id => speaking.filter(ability => !id || readsWeather(ability)).flatMap(({ name }) => seats.map(seat => ({ name: `${name} on the ${seat}${id && ` in ${id}`}`, [seat]: { ability: name }, prepare: id ? setWeather(id) : undefined })))),
    ...speaking.flatMap(({ name }) => (['user', 'foe'] as const).map(seat => ({
      name: `${name} on the ${seat}, muted`, [seat]: { ability: name },
      prepare: (battle: Battle, user: Pokemon, foe: Pokemon) => { battle.field.setWeather('sandstorm', user); (seat === 'user' ? user : foe).addVolatile('gastroacid'); },
    }))),
    ...(breaker ? speaking.map(({ name }) => ({ name: `${name} against ${breaker}`, foe: { ability: name }, user: { ability: breaker }, prepare: setWeather('sandstorm') })) : []),
    ...items.filter(hooked).flatMap(({ name }) => (['user', 'foe'] as const).map(seat => ({ name: `${name} on the ${seat}`, [seat]: { item: name } }))),
    ...(['raindance', 'sunnyday'] as const).filter(() => items.some(({ id }) => id === 'utilityumbrella')).map(id => ({ name: `a Utility Umbrella in ${id}`, foe: { item: 'Utility Umbrella' }, ally: { item: 'Utility Umbrella' }, prepare: setWeather(id) })),
    ...conditions.map(id => {
      if (view.dex.moves.get(id).pseudoWeather) return { name: id, prepare: setField(id) };
      return { name: `${id} between the two`, prepare: (_battle: Battle, user: Pokemon, foe: Pokemon) => {
        user.addVolatile(id, foe);
        foe.addVolatile(id, user);
      } };
    }),
    ...speaking.filter(({ id }) => id === 'tangledfeet').map(({ name }) => ({ name: `a confused target with ${name}`, foe: { ability: name }, prepare: (_battle: Battle, _user: Pokemon, foe: Pokemon) => { foe.addVolatile('confusion'); } })),
  ];
}

const ASKS_THE_QUEUE = /^Zoom Lens on the user/;

describe.each(ALL_VIEWS)('the accuracy of a move at use, held to the roll the simulator makes: $name', view => {
  beforeAll(() => setAskCheck(true));
  afterAll(() => setAskCheck(null));

  const moves = [...new Set([
    ...FIXED.filter(id => real([view.dex.moves.get(id)]).length > 0),
    ...real(view.dex.moves.all()).filter(move => writesAccuracy(move) && !DECIDED_WITHIN_A_TURN.includes(move.id)).map(move => move.id),
  ])];

  test('every ability, item, condition and weather with an accuracy handler, on every seat', () => {
    const answers = new Set<number>();
    const unread = new Set<string>();
    const wrong = scenesOf(view).flatMap(scene => moves.flatMap(id => {
      const truth = rolled(view, id, scene);
      if (truth === null) return [];
      const { battle, attacker, defender } = boardOf(view, id, scene);
      const bodies = battle.sides.flatMap(side => side.pokemon);
      const before = fingerprint(battle, bodies, id);
      const got = landingChance(new DamageContext(battle), attacker, defender, view.dex.moves.get(id));
      if (fingerprint(battle, bodies, id) !== before) return [`${id}, ${scene.name}: the live battle changed`];
      answers.add(truth);
      if (Math.abs(got - truth) <= 0.006) return [];
      if (!ASKS_THE_QUEUE.test(scene.name)) return [`${id}, ${scene.name}: ${got}, the simulator ${truth}`];
      unread.add(scene.name);
      return [];
    }));
    expect(wrong).toEqual([]);
    expect(answers.size).toBeGreaterThan(1);
  });
});

describe.each(ALL_VIEWS.filter(view => view.dex.gen >= 7))('the last pair prices the accuracy at use: $name', view => {
  function race(at: 0 | 1, user: PokemonSet, foe: Partial<PokemonSet>, sureMove: string, prepare?: (battle: Battle) => void) {
    const filler = view.doubles ? [mon('Chansey', ['splash'])] : [];
    const teams = [[user, ...filler], [mon('Whimsicott', ['fairywind'], foe), ...filler]];
    const battle = battleIn(view, teams[at], teams[1 - at]);
    if (view.doubles) {
      for (const side of battle.sides) side.active[1]!.faint();
      battle.resolveFaints();
    }
    prepare?.(battle);
    const [mine, other] = [battle.sides[at].active[0]!, battle.sides[1 - at].active[0]!];
    const [dealt, taken] = [singleMoveFraction(mine, other, sureMove, battle), singleMoveFraction(other, mine, 'fairywind', battle)];
    [mine.storedStats.spe, other.storedStats.spe] = [100, 200];
    other.hp = Math.ceil(other.maxhp * Math.min(1, dealt * 0.9));
    mine.hp = Math.ceil(mine.maxhp * Math.min(1, taken * 1.5));
    const { winner, margin } = lastPairRace(battle, createMatchupCache('standard'))!;
    return { wins: winner === at, margin };
  }
  const sides = [0, 1] as const;
  const raichu = (moves: string[], extra: Partial<PokemonSet> = {}): PokemonSet => mon(view.name.startsWith('Champions') ? 'Raichu-Mega-Y' : 'Raichu', moves, extra);

  test('Zap Cannon into Whimsicott: No Guard on either body makes it sure, and the race turns', () => {
    for (const at of sides) {
      expect(race(at, raichu(['zapcannon'], { ability: 'No Guard' }), {}, 'zapcannon')).toEqual({ wins: true, margin: 1 });
      expect(race(at, raichu(['zapcannon']), { ability: 'No Guard' }, 'zapcannon')).toEqual({ wins: true, margin: 1 });
      expect(race(at, raichu(['zapcannon']), {}, 'zapcannon').wins).toBe(false);
    }
  });

  test('Thunder is sure in rain and a coin toss under the sun', () => {
    const thunder = (weather: string) => (at: 0 | 1) => race(at, raichu(['thunder']), {}, 'thunder', battle => { battle.field.setWeather(weather, battle.sides[0].active[0]!); }).wins;
    expect([sides.map(thunder('raindance')), sides.map(thunder('sunnyday'))]).toEqual([[true, true], [false, false]]);
  });

  test('of two moves of a category the one that deals more on average is raced', () => {
    for (const at of sides) expect(race(at, raichu(['zapcannon', 'thunderbolt']), {}, 'thunderbolt')).toEqual({ wins: true, margin: 1 });
  });
});
