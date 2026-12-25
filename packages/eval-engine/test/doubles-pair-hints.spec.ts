import { test, expect, describe } from 'vitest';
import { Dex, State } from '@pkmn/sim';
import type { Battle, PokemonSet } from '@pkmn/sim';
import { createRootPosition } from '../src/forward-model';
import { loadSimMods } from '../src/forward/sim-mods';
import { coreOf } from '../src/rank';
import { combinedOptionHints, redirectsFoes, shieldsFromHits, singlesOptionHints } from '../src/search/hints';
import { searchOptions } from '../src/search/options';
import { lightOptions } from '../src/search/verify-cell';
import { DamageContext } from '../src/score/damage-context';
import { boostedFraction, moveFractionNow, pairThreat, singleMoveFraction } from '../src/score/threat';
import { set } from './move-oracle';
import { battleOf } from './power-oracle';

await loadSimMods('gen9championsou');

const FORMAT = 'gen9doublescustomgame';
const splash = (species: string, extra: Partial<PokemonSet> = {}) => set(species, ['splash'], extra);
const rootOf = (battle: Battle) => createRootPosition(JSON.stringify(State.serializeBattle(battle)));
const option = (choice: string) => ({ choice, label: choice });
const hintOf = (battle: Battle, side: 'p1' | 'p2', choice: string) => combinedOptionHints(rootOf(battle), side, [option(choice)])[0];
const SUPPORT_FLOOR = 0.25;
const playable = (move: { exists: boolean; gen: number; isMax?: unknown; isZ?: unknown }) => move.exists && move.gen <= 9 && !move.isMax && !move.isZ;

function damageOf(build: () => Battle, p1Choice: string, foe = 0): number {
  const battle = build();
  const mon = battle.sides[1].active[foe]!;
  const before = mon.hp;
  battle.choose('p1', p1Choice);
  battle.choose('p2', 'move 1, move 1');
  return before - mon.hp;
}

describe('pair focus: two slots on one foe', () => {
  const PIKACHU = () => set('Pikachu', ['splash', 'thunderbolt'], { ability: 'Static' });
  const foes = () => [splash('Snorlax'), splash('Snorlax')];
  const base = (foeHp?: number) => () => {
    const battle = battleOf(FORMAT, [PIKACHU(), PIKACHU()], foes());
    if (foeHp !== undefined) battle.sides[1].active[0]!.sethp(foeHp);
    return battle;
  };

  test('the premise, from the simulator: at the chosen HP only the pair KOs foe 1', () => {
    const hit = damageOf(base(), 'move 2 1, move 1');
    const hp = Math.floor(hit * 1.35);
    const faints = (choice: string) => {
      const battle = base(hp)();
      battle.choose('p1', choice);
      battle.choose('p2', 'move 1, move 1');
      return battle.sides[1].active[0]!.fainted;
    };
    expect(faints('move 2 1, move 1')).toBe(false);
    expect(faints('move 1, move 2 1')).toBe(false);
    expect(faints('move 2 1, move 2 1')).toBe(true);
    expect(faints('move 2 1, move 2 2')).toBe(false);
  });

  test('both aimed at foe 1 rank above the same two moves aimed at the two foes when only the pair KOs', () => {
    const hit = damageOf(base(), 'move 2 1, move 1');
    const hp = Math.floor(hit * 1.35);
    const battle = base(hp)();
    const same = hintOf(battle, 'p1', 'move thunderbolt 1, move thunderbolt 1');
    const split = hintOf(battle, 'p1', 'move thunderbolt 1, move thunderbolt 2');
    expect(same).toBeGreaterThan(split);
    const mon = battle.sides[0].active[0]!;
    const fraction = singleMoveFraction(mon, battle.sides[1].active[0]!, 'thunderbolt', battle);
    expect(split).toBeCloseTo(2 * fraction, 10);
  });

  test('no bonus at full HP (the pair does not KO) and none when one attack already KOs', () => {
    const full = base()();
    expect(hintOf(full, 'p1', 'move thunderbolt 1, move thunderbolt 1'))
      .toBeCloseTo(hintOf(full, 'p1', 'move thunderbolt 1, move thunderbolt 2'), 10);
    const low = base(1)();
    expect(hintOf(low, 'p1', 'move thunderbolt 1, move thunderbolt 1'))
      .toBeCloseTo(hintOf(low, 'p1', 'move thunderbolt 1, move thunderbolt 2'), 10);
  });

  test('the bonus is the same for either side (p2 aims two attacks at p1 slot 1)', () => {
    const hit = damageOf(base(), 'move 2 1, move 1');
    const battle = battleOf(FORMAT, [splash('Snorlax'), splash('Snorlax')], [PIKACHU(), PIKACHU()]);
    battle.sides[0].active[0]!.sethp(Math.floor(hit * 1.35));
    const same = hintOf(battle, 'p2', 'move thunderbolt 1, move thunderbolt 1');
    const split = hintOf(battle, 'p2', 'move thunderbolt 1, move thunderbolt 2');
    expect(same).toBeGreaterThan(split);
  });
});

function redirectedInSim(moveId: string): boolean {
  const build = () => battleOf(FORMAT,
    [set('Blissey', [moveId, 'splash'], { ability: 'No Ability' }), set('Blissey', ['splash'])],
    [set('Pikachu', ['tackle', 'splash']), set('Pikachu', ['splash'])]);
  const run = (foeChoice: string) => {
    const battle = build();
    battle.choose('p1', 'move 1, move 1');
    battle.choose('p2', `${foeChoice}, move 1`);
    const [user, partner] = battle.sides[0].active as [import('@pkmn/sim').Pokemon, import('@pkmn/sim').Pokemon];
    return { user: user.hp, partner: partner.hp, partnerMax: partner.maxhp };
  };
  const control = run('move 2');
  const aimed = run('move 1 2');
  return aimed.partner === aimed.partnerMax && aimed.user < control.user;
}

describe('redirection', () => {
  const CLEFAIRY = (move: string) => set('Clefairy', [move, 'splash'], { ability: 'Magic Guard' });
  const GARCHOMP = () => set('Garchomp', ['splash', 'dragonclaw'], { ability: 'Sand Veil' });
  const board = (move: string) => battleOf(FORMAT, [CLEFAIRY(move), GARCHOMP()], [splash('Pikachu'), splash('Pikachu')]);

  test.each(['followme', 'ragepowder'])('%s: the hint is the damage of the partner it covers, above the support floor', move => {
    const battle = board(move);
    const partner = hintOf(battle, 'p1', 'move splash, move dragonclaw 1') - SUPPORT_FLOOR;
    expect(partner).toBeGreaterThan(SUPPORT_FLOOR);
    const covered = hintOf(battle, 'p1', `move ${move}, move dragonclaw 1`) - partner;
    expect(covered).toBeCloseTo(partner, 10);
    expect(covered).toBeGreaterThan(SUPPORT_FLOOR);
    expect(hintOf(battle, 'p1', `move ${move}, move splash`)).toBeCloseTo(2 * SUPPORT_FLOOR, 10);
  });

  test('the simulator redirects exactly where the move says so (Dex sweep of the self-targeted moves)', () => {
    const dex = battleOf(FORMAT, [splash('Pikachu'), splash('Pikachu')], [splash('Pikachu'), splash('Pikachu')]).dex;
    const moves = dex.moves.all().filter(move => playable(move) && move.target === 'self' && !!move.volatileStatus);
    expect(moves.length).toBeGreaterThan(20);
    const claimed = moves.filter(move => redirectsFoes(dex, move));
    expect(claimed.map(move => move.id).sort()).toEqual(['followme', 'ragepowder']);
    for (const move of moves) {
      const seen = redirectedInSim(move.id);
      // Ally Switch lands the user in the partner's slot, a swap the same probe sees as a hit on the user.
      if (move.id === 'allyswitch') continue;
      expect(`${move.id} ${seen}`).toBe(`${move.id} ${redirectsFoes(dex, move)}`);
    }
  });
});

function stopsHitInSim(moveId: string): boolean {
  const battle = battleOf(FORMAT,
    [set('Blissey', [moveId, 'splash']), set('Blissey', ['splash'])],
    [set('Pikachu', ['tackle', 'splash']), set('Pikachu', ['splash'])]);
  battle.choose('p1', 'move 1, move 1');
  battle.choose('p2', 'move 1 1, move 1');
  return battle.log.some(line => /^\|-activate\|p1a: .*\|move: /.test(line));
}

describe('Protect tempo and Fake Out', () => {
  test('the Dex sweep: the moves the code calls shields stop a Tackle in the simulator', () => {
    const dex = battleOf(FORMAT, [splash('Pikachu'), splash('Pikachu')], [splash('Pikachu'), splash('Pikachu')]).dex;
    const moves = dex.moves.all().filter(move => playable(move) && move.stallingMove && move.target === 'self');
    expect(moves.length).toBeGreaterThan(5);
    for (const move of moves) {
      expect(`${move.id} ${stopsHitInSim(move.id)}`).toBe(`${move.id} ${shieldsFromHits(dex, move)}`);
    }
  });

  const GARCHOMP = () => set('Garchomp', ['splash', 'dragonclaw'], { ability: 'Sand Veil' });
  const build = (hp?: number) => () => {
    const battle = battleOf(FORMAT, [splash('Snorlax'), splash('Blissey')], [GARCHOMP(), GARCHOMP()]);
    if (hp !== undefined) battle.sides[0].active[0]!.sethp(hp);
    return battle;
  };

  test('a Protect that denies a KO only the pair can make outranks an idle slot; with no damaging foe it stays the floor', () => {
    const hit = (() => {
      const battle = build()();
      const mon = battle.sides[0].active[0]!;
      const before = mon.hp;
      battle.choose('p1', 'move 1, move 1');
      battle.choose('p2', 'move 2 1, move 1');
      return before - mon.hp;
    })();
    const hp = Math.floor(hit * 1.35);
    const turn = (p2: string) => {
      const battle = build(hp)();
      battle.choose('p1', 'move 1, move 1');
      battle.choose('p2', p2);
      return battle.sides[0].active[0]!.fainted;
    };
    expect(turn('move 2 1, move 2 1')).toBe(true);
    expect(turn('move 2 1, move 1')).toBe(false);
    expect(turn('move 1, move 2 1')).toBe(false);
    const protector = () => battleOf(FORMAT, [set('Snorlax', ['splash', 'protect']), splash('Blissey')], [GARCHOMP(), GARCHOMP()]);
    const threatened = protector();
    threatened.sides[0].active[0]!.sethp(hp);
    expect(hintOf(threatened, 'p1', 'move protect, move splash')).toBeGreaterThan(hintOf(threatened, 'p1', 'move splash, move splash'));
    const idleFoes = battleOf(FORMAT, [set('Snorlax', ['splash', 'protect']), splash('Blissey')], [splash('Garchomp'), splash('Garchomp')]);
    expect(hintOf(idleFoes, 'p1', 'move protect, move splash')).toBeCloseTo(hintOf(idleFoes, 'p1', 'move splash, move splash'), 10);
  });

  test('Fake Out keeps its flinch bonus on the turn it works', () => {
    const battle = battleOf(FORMAT, [set('Incineroar', ['splash', 'fakeout']), splash('Blissey')], [splash('Pikachu'), splash('Pikachu')]);
    const mon = battle.sides[0].active[0]!;
    const fraction = singleMoveFraction(mon, battle.sides[1].active[0]!, 'fakeout', battle);
    const part = hintOf(battle, 'p1', 'move fakeout 1, move splash') - SUPPORT_FLOOR;
    expect(part).toBeCloseTo(fraction + 0.3, 10);
  });
});

describe('singles hints stay what they were', () => {
  test('moves are the damage fraction (status moves 0), switches the threat differential', () => {
    const battle = battleOf('gen9customgame',
      [set('Clefairy', ['followme', 'protect', 'moonblast', 'thunderbolt']), set('Garchomp', ['dragonclaw']), splash('Blissey')],
      [set('Pikachu', ['thunderbolt'])]);
    const position = rootOf(battle);
    const moves = ['followme', 'protect', 'moonblast', 'thunderbolt'].map(id => option(`move ${id}`));
    const switches = [option('switch 2'), option('switch 3')];
    const hints = singlesOptionHints(position, 'p1', [...moves, ...switches]);
    const [mon, foe] = [battle.sides[0].active[0]!, battle.sides[1].active[0]!];
    expect(hints.slice(0, 4)).toEqual(['followme', 'protect', 'moonblast', 'thunderbolt'].map(id => singleMoveFraction(mon, foe, id, battle)));
    expect(hints[0]).toBe(0);
    expect(hints[1]).toBe(0);
    [1, 2].forEach((index, at) => {
      const candidate = battle.sides[0].pokemon[index];
      expect(hints[4 + at]).toBeCloseTo(
        boostedFraction(pairThreat(candidate, foe, battle), candidate, foe) -
        boostedFraction(pairThreat(foe, candidate, battle), foe, candidate), 12);
    });
  });
});

const CHAMPIONS_SINGLES = 'gen9championscustomgame';
const CHAMPIONS_DOUBLES = 'gen9championsdoublescustomgame';
const EVOLVES_WITHOUT_MOVING = 'slp';
const champions = Dex.mod('champions' as never);
const serialized = (battle: Battle) => JSON.stringify(State.serializeBattle(battle));
const mon = (species: string, moves: string[], extra: Partial<PokemonSet> = {}) =>
  set(species, moves, { level: 50, evs: { hp: 32, atk: 0, def: 0, spa: 32, spd: 0, spe: 2 }, ability: champions.species.get(species).abilities[0], ...extra });

const CHARIZARD = () => mon('Charizard', ['Heat Wave', 'Weather Ball', 'Scorching Sands', 'Protect'], { item: 'Charizardite Y' });
const FROSLASS = () => mon('Froslass', ['Blizzard', 'Shadow Ball', 'Aurora Veil', 'Protect'], { item: 'Froslassite' });
const GHOLDENGO = () => mon('Gholdengo', ['Make It Rain', 'Shadow Ball', 'Thunderbolt', 'Trick']);
const SNEASLER = () => mon('Sneasler', ['Close Combat', 'Dire Claw', 'Fake Out', 'Protect']);
const GARCHOMP = () => mon('Garchomp', ['Dragon Claw', 'Earthquake', 'Rock Slide', 'Protect']);
const hits = (battle: Battle, id: string, spread: boolean) => {
  const [body, foes] = [battle.sides[0].active[0]!, battle.sides[1].active];
  return spread
    ? foes.reduce((sum, foe) => sum + moveFractionNow(body, foe!, id, new DamageContext(battle)), 0)
    : moveFractionNow(body, foes[0]!, id, new DamageContext(battle));
};
const board = () => battleOf(CHAMPIONS_DOUBLES,
  [CHARIZARD(), GHOLDENGO(), SNEASLER(), GARCHOMP()],
  [FROSLASS(), GARCHOMP(), SNEASLER(), GHOLDENGO()]);

interface Stone { item: string; species: string; forme: string }

const stones: Stone[] = champions.items.all().flatMap(item => {
  if (!item.megaStone || item.isNonstandard) return [];
  const pairs = typeof item.megaStone === 'string'
    ? [[(item as { megaEvolves?: string }).megaEvolves ?? '', item.megaStone]]
    : Object.entries(item.megaStone);
  return pairs.filter(([species]) => champions.species.get(species).exists).map(([species, forme]) => ({ item: item.name, species, forme }));
});

describe('a Mega option is hinted on the evolved body', () => {
  test('sweep: every Mega Stone of the Champions Dex reads as the simulator plays the click', () => {
    expect(stones.length).toBeGreaterThan(50);
    const wrong: string[] = [];
    let moved = 0;
    for (const { item, species, forme } of stones) {
      for (const move of ['Body Slam', 'Hyper Voice', 'Dark Pulse']) {
        const start = () => battleOf(CHAMPIONS_DOUBLES,
          [mon(species, ['Splash', move], { item }), mon('Blissey', ['Splash'])],
          [mon('Blissey', ['Splash']), mon('Blissey', ['Splash'])]);
        const live = start();
        const before = serialized(live);
        const { id, target } = champions.moves.get(move);
        const spread = target === 'allAdjacentFoes';
        const click = `move ${id}${spread ? '' : ' 1'}`;
        const [plain, mega] = combinedOptionHints(createRootPosition(before), 'p1', [option(`${click}, move splash`), option(`${click} mega, move splash`)]);
        const clicked = start();
        clicked.sides[0].active[0]!.setStatus(EVOLVES_WITHOUT_MOVING);
        clicked.choose('p1', 'move 1 mega, move 1');
        clicked.choose('p2', 'move 1, move 1');
        const body = clicked.sides[0].active[0]!;
        if (body.species.name !== forme) wrong.push(`${item}: the click made ${body.species.name}`);
        const played = hits(clicked, id, spread) - hits(live, id, spread);
        if (Math.abs(mega - plain - played) > 1e-9) wrong.push(`${item} ${move}: the click adds ${mega - plain}, played ${played}`);
        if (Math.abs(played) > 1e-9) moved++;
        if (serialized(live) !== before) wrong.push(`${item}: the live battle changed`);
      }
    }
    expect(wrong).toEqual([]);
    expect(moved).toBeGreaterThan(stones.length);
  });

  test('doubles: the Mega version of a spread move reads the evolved body, and the board it came from keeps its hints', () => {
    const root = rootOf(board());
    const options = [option('move heatwave, move trick 1'), option('move heatwave mega, move trick 1')];
    const [plain, mega] = combinedOptionHints(root, 'p1', options);
    const clicked = board();
    clicked.choose('p1', 'move 4 mega, move 4 1');
    clicked.choose('p2', 'move 4, move 4');
    const body = clicked.sides[0].active[0]!;
    expect(body.species.name).toBe('Charizard-Mega-Y');
    expect(mega - SUPPORT_FLOOR).toBeCloseTo(hits(clicked, 'heatwave', true), 10);
    expect(mega).toBeGreaterThan(plain);
    expect(combinedOptionHints(rootOf(board()), 'p1', options)[0]).toBeCloseTo(plain, 10);
  });

  test.each([
    ['doubles: a side with one body left reads the evolved body', CHAMPIONS_DOUBLES, true],
    ['singles: the body before the click stays, its list never drops a Mega move', CHAMPIONS_SINGLES, false],
  ] as const)('%s', (_, format, evolved) => {
    const start = () => battleOf(format, [CHARIZARD(), GHOLDENGO()], [GARCHOMP(), GHOLDENGO()]);
    const options = [option('move weatherball'), option('move weatherball mega')];
    const [plain, mega] = singlesOptionHints(rootOf(start()), 'p1', options);
    const clicked = start();
    const body = clicked.sides[0].active[0]!;
    clicked.actions.runMegaEvo(body);
    const played = singleMoveFraction(body, clicked.sides[1].active[0]!, 'weatherball', clicked);
    expect(played).toBeGreaterThan(plain);
    expect(mega).toBeCloseTo(evolved ? played : plain, 10);
  });
});

const isMega = (choice: string) => choice.split(/[ ,]+/).includes('mega');
const listOf = (side: 'p1' | 'p2', root: boolean) =>
  searchOptions(rootOf(board()), side, { tera: false, root }).map(entry => entry.choice);

describe('a doubles list holds each pair in its Mega version', () => {
  test.each([['p1', false], ['p2', false], ['p1', true], ['p2', true]] as const)('%s, root %s: every pair whose first slot moves stands evolved, and the best pairs without the click too', (side, root) => {
    const kept = listOf(side, root);
    const evolved = new Set(kept.filter(isMega).map(coreOf));
    const lone = kept.filter(choice => !isMega(choice) && choice.startsWith('move ') && !evolved.has(coreOf(choice)));
    expect(lone).toEqual([]);
    expect(kept.some(choice => !isMega(choice))).toBe(true);
  });

  test('turn 1 lists Aurora Veil on the Froslass that evolves', () => {
    expect(listOf('p2', true).some(choice => /^move auroraveil mega,/.test(choice))).toBe(true);
  });

  test('two active bodies with a Mega Stone: Aurora Veil stands with the Froslass that evolves', () => {
    const two = battleOf(CHAMPIONS_DOUBLES, [FROSLASS(), CHARIZARD(), SNEASLER()], [GHOLDENGO(), GARCHOMP(), SNEASLER()]);
    const kept = searchOptions(rootOf(two), 'p1', { tera: false, root: true }).map(entry => entry.choice);
    expect(kept.some(choice => /^move auroraveil mega,/.test(choice))).toBe(true);
    expect(kept.some(choice => /, move heatwave mega$/.test(choice))).toBe(true);
  });

  test('one or two active bodies with a Mega Stone keep a list of 16 rows behind the root', () => {
    const two = battleOf(CHAMPIONS_DOUBLES, [FROSLASS(), CHARIZARD(), SNEASLER()], [GHOLDENGO(), GARCHOMP(), SNEASLER()]);
    const lists = [listOf('p1', false), listOf('p2', false), searchOptions(rootOf(two), 'p1', { tera: false }).map(entry => entry.choice)];
    expect(lists.map(kept => kept.length)).toEqual([16, 16, 16]);
  });

  test('the light list of the verify round holds five pairs, each evolved where it can evolve', () => {
    const two = battleOf(CHAMPIONS_DOUBLES, [FROSLASS(), CHARIZARD(), SNEASLER()], [GHOLDENGO(), GARCHOMP(), SNEASLER()]);
    for (const [root, side] of [[rootOf(board()), 'p1'], [rootOf(board()), 'p2'], [rootOf(two), 'p1']] as const) {
      const full = searchOptions(root, side, { tera: false });
      const evolved = new Set(full.map(entry => entry.choice).filter(isMega).map(coreOf));
      const light = lightOptions(root, side, full).map(entry => entry.choice);
      expect(new Set(light.map(coreOf)).size).toBe(5);
      expect(light.filter(choice => evolved.has(coreOf(choice)) && !isMega(choice))).toEqual([]);
      expect(light.some(isMega)).toBe(true);
    }
  });

  test('a side without a Mega Stone keeps the list it had', () => {
    const plain = battleOf(CHAMPIONS_DOUBLES, [GHOLDENGO(), SNEASLER(), GARCHOMP()], [FROSLASS(), GARCHOMP(), SNEASLER()]);
    expect(searchOptions(rootOf(plain), 'p1', { tera: false }).length).toBeLessThanOrEqual(16);
  });
});
