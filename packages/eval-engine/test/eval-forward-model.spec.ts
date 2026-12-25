import { test, expect, describe } from 'vitest';
import { Battle, State, Teams, toID } from '@pkmn/sim';
import type { PokemonSet } from '@pkmn/sim';
import {
  advancePosition, createRootPosition, legalChoices, positionBattle,
} from '../src/forward-model';
import { evaluatePosition } from '../src/eval-function';

function makeSet(name: string, species: string, moves: string[], level = 50): PokemonSet {
  return {
    name, species, item: '', ability: 'No Ability', moves,
    nature: 'Hardy',
    evs: { hp: 252, atk: 252, def: 0, spa: 0, spd: 4, spe: 0 },
    ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
    level, gender: '',
  };
}

function makeBattle(p1Sets: PokemonSet[], p2Sets: PokemonSet[]): Battle {
  const battle = new Battle({
    formatid: toID('gen9customgame'),
    seed: '1,2,3,4',
    p1: { name: 'Alpha', team: Teams.pack(p1Sets) },
    p2: { name: 'Beta', team: Teams.pack(p2Sets) },
  });
  if (battle.sides.some(side => side.requestState === 'teampreview')) {
    battle.choose('p1', 'team 1');
    battle.choose('p2', 'team 1');
  }
  return battle;
}

const serialize = (battle: Battle) => JSON.stringify(State.serializeBattle(battle));

function makeDoublesBattle(p1Sets: PokemonSet[], p2Sets: PokemonSet[]): Battle {
  const battle = new Battle({
    formatid: toID('gen9doublescustomgame'),
    seed: '1,2,3,4',
    p1: { name: 'Alpha', team: Teams.pack(p1Sets) },
    p2: { name: 'Beta', team: Teams.pack(p2Sets) },
  });
  if (battle.sides.some(side => side.requestState === 'teampreview')) {
    battle.choose('p1', `team ${p1Sets.map((_, index) => index + 1).join('')}`);
    battle.choose('p2', `team ${p2Sets.map((_, index) => index + 1).join('')}`);
  }
  return battle;
}

function makePreviewBattle(formatid: string, p1Sets: PokemonSet[], p2Sets: PokemonSet[]): Battle {
  return new Battle({
    formatid: toID(formatid),
    seed: '1,2,3,4',
    p1: { name: 'Alpha', team: Teams.pack(p1Sets) },
    p2: { name: 'Beta', team: Teams.pack(p2Sets) },
  });
}

describe('sim forward model', () => {
  test('legal choices mirror the request: moves, tera variants, switches', () => {
    const root = createRootPosition(serialize(makeBattle(
      [makeSet('Snorlax', 'Snorlax', ['Protect', 'Substitute']), makeSet('Chansey', 'Chansey', ['Protect'])],
      [makeSet('Pikachu', 'Pikachu', ['Protect'])],
    )));
    const p1 = legalChoices(root, 'p1');
    const p1Choices = p1.map(option => option.choice);
    expect(p1Choices).toContain('move protect');
    expect(p1Choices).toContain('move substitute');
    expect(p1Choices).toContain('switch 2');
    expect(p1Choices).toContain('move protect terastallize');
    expect(p1.find(option => option.choice === 'switch 2')?.label).toBe('→ Chansey');
  });

  test('switch labels use the species, not the nickname', () => {
    const root = createRootPosition(serialize(makeBattle(
      [makeSet('Snorlax', 'Snorlax', ['Protect']), makeSet('Fluffy', 'Chansey', ['Protect'])],
      [makeSet('Pikachu', 'Pikachu', ['Protect'])],
    )));
    expect(legalChoices(root, 'p1').find(option => option.choice === 'switch 2')?.label).toBe('→ Chansey');
  });

  test('a tera allowance limits variants to listed species per side', () => {
    const root = createRootPosition(serialize(makeBattle(
      [makeSet('Machamp', 'Machamp', ['Karate Chop'], 100), makeSet('Chansey', 'Chansey', ['Protect'], 100)],
      [makeSet('Snorlax', 'Snorlax', ['Tackle'], 100)],
    )));
    const allowance = { p1: ['Chansey'], p2: ['Snorlax'] };
    const p1 = legalChoices(root, 'p1', { tera: allowance }).map(option => option.choice);
    expect(p1).toContain('move karatechop');
    expect(p1.some(choice => choice.includes('terastallize'))).toBe(false);
    const p2 = legalChoices(root, 'p2', { tera: allowance }).map(option => option.choice);
    expect(p2).toContain('move tackle terastallize');
  });

  test('tera variants can be disabled', () => {
    const root = createRootPosition(serialize(makeBattle(
      [makeSet('Snorlax', 'Snorlax', ['Protect'])],
      [makeSet('Pikachu', 'Pikachu', ['Protect'])],
    )));
    const withTera = legalChoices(root, 'p1').map(option => option.choice);
    expect(withTera).toContain('move protect terastallize');
    const withoutTera = legalChoices(root, 'p1', { tera: false }).map(option => option.choice);
    expect(withoutTera).toContain('move protect');
    expect(withoutTera.some(choice => choice.includes('terastallize'))).toBe(false);
  });

  test('a fainted bench Pokémon never appears as a switch', () => {
    const battle = makeBattle(
      [makeSet('Snorlax', 'Snorlax', ['Protect']), makeSet('Chansey', 'Chansey', ['Protect'])],
      [makeSet('Pikachu', 'Pikachu', ['Protect'])],
    );
    const bench = battle.sides[0].pokemon[1];
    bench.hp = 0;
    bench.fainted = true;
    const root = createRootPosition(serialize(battle));
    expect(legalChoices(root, 'p1').map(option => option.choice)).not.toContain('switch 2');
  });

  test('advance resolves one full turn and leaves the parent untouched', () => {
    const root = createRootPosition(serialize(makeBattle(
      [makeSet('Snorlax', 'Snorlax', ['Protect', 'Substitute'])],
      [makeSet('Pikachu', 'Pikachu', ['Protect', 'Substitute'])],
    )));
    const child = advancePosition(root, 'move substitute', 'move substitute', '1,2,3,4');
    expect(positionBattle(child).turn).toBe(positionBattle(root).turn + 1);
    expect(positionBattle(root).turn).toBe(1);
    expect(positionBattle(child).sides[0].active[0]!.volatiles['substitute']).toBeTruthy();
  });

  test('same seed ⇒ identical child, advancePosition is deterministic', () => {
    const root = createRootPosition(serialize(makeBattle(
      [makeSet('Kyurem', 'Kyurem', ['Draco Meteor'])],
      [makeSet('Snorlax', 'Snorlax', ['Protect', 'Substitute'])],
    )));
    const a = advancePosition(root, 'move dracometeor', 'move substitute', '1,2,3,4');
    const b = advancePosition(root, 'move dracometeor', 'move substitute', '1,2,3,4');
    expect(a.serialized).toBe(b.serialized);
    // A wall-clock timestamp line would break identity across second boundaries.
    expect(a.serialized).not.toContain('|t:|');
  });

  test('a mid-turn KO auto-resolves the forced switch, avoiding a replacement that dies on entry', () => {
    const battle = makeBattle(
      [
        makeSet('Electrode', 'Electrode', ['Explosion']),
        makeSet('Pichu', 'Pichu', ['Protect']),
        makeSet('Blissey', 'Blissey', ['Protect']),
      ],
      [makeSet('Snorlax', 'Snorlax', ['Protect', 'Substitute'])],
    );
    battle.sides[0].addSideCondition('stealthrock', battle.sides[1].active[0]!);
    const pichu = battle.sides[0].pokemon[1];
    pichu.hp = Math.max(1, Math.floor(pichu.maxhp / 25));
    const root = createRootPosition(serialize(battle));

    const child = advancePosition(root, 'move explosion', 'move substitute', '1,2,3,4');
    const childBattle = positionBattle(child);
    expect(childBattle.turn).toBe(2);
    expect(childBattle.sides[0].active[0]!.name).toBe('Blissey');
    expect(childBattle.sides[0].pokemon.filter(pokemon => pokemon.fainted).map(pokemon => pokemon.name))
      .toEqual(['Electrode']);
  });

  test('a game-ending turn returns a terminal position', () => {
    const root = createRootPosition(serialize(makeBattle(
      [makeSet('Electrode', 'Electrode', ['Explosion'])],
      [makeSet('Snorlax', 'Snorlax', ['Protect', 'Substitute']), makeSet('Chansey', 'Chansey', ['Protect'])],
    )));
    const child = advancePosition(root, 'move explosion', 'move substitute', '1,2,3,4');
    expect(positionBattle(child).ended).toBe(true);
    expect(evaluatePosition(positionBattle(child))).toBe(-1);
  });

  test('a rejected choice throws with the sim error text', () => {
    const root = createRootPosition(serialize(makeBattle(
      [makeSet('Snorlax', 'Snorlax', ['Protect'])],
      [makeSet('Pikachu', 'Pikachu', ['Protect'])],
    )));
    expect(() => advancePosition(root, 'move dracometeor', 'move protect', '1,2,3,4'))
      .toThrow(/dracometeor|doesn't have/i);
  });

  test('leaf children are not serialized until the string is needed', () => {
    const root = createRootPosition(serialize(makeBattle(
      [makeSet('Snorlax', 'Snorlax', ['Protect', 'Substitute'])],
      [makeSet('Pikachu', 'Pikachu', ['Protect', 'Substitute'])],
    )));
    const original = State.serializeBattle;
    let calls = 0;
    State.serializeBattle = (battle: Parameters<typeof State.serializeBattle>[0]) => {
      calls += 1;
      return original.call(State, battle);
    };
    try {
      const child = advancePosition(root, 'move protect', 'move protect', '1,2,3,4');
      expect(calls).toBe(0);
      void child.serialized;
      expect(calls).toBe(1);
      void child.serialized;
      expect(calls).toBe(1);
    } finally {
      State.serializeBattle = original;
    }
  });

  test('a fainted active under a stale move request is repaired by auto-replacement', () => {
    // The sim auto-passes the dead slot of a fainted active and rejects every choice ("more choices than unfainted").
    const battle = makeBattle(
      [makeSet('Snorlax', 'Snorlax', ['Protect'])],
      [makeSet('Pikachu', 'Pikachu', ['Protect']), makeSet('Eevee', 'Eevee', ['Protect'])],
    );
    const active = battle.sides[1].active[0]!;
    active.hp = 0;
    active.fainted = true;
    const root = createRootPosition(serialize(battle));

    expect(positionBattle(root).sides[1].active[0]!.name).toBe('Eevee');
    expect(legalChoices(root, 'p2').map(option => option.choice)).toContain('move protect');
    const child = advancePosition(root, 'move protect', 'move protect', '1,2,3,4');
    expect(positionBattle(child).turn).toBe(positionBattle(root).turn + 1);
  });

  test('doubles: combined two-slot options with targets, spreads, tera, and switches', () => {
    const root = createRootPosition(serialize(makeDoublesBattle(
      [
        makeSet('Machamp', 'Machamp', ['Rock Slide', 'Karate Chop']),
        makeSet('Snorlax', 'Snorlax', ['Tackle']),
        makeSet('Chansey', 'Chansey', ['Protect']),
      ],
      [makeSet('Pikachu', 'Pikachu', ['Protect']), makeSet('Eevee', 'Eevee', ['Protect'])],
    )));
    const p1 = legalChoices(root, 'p1');
    const choices = p1.map(option => option.choice);
    expect(choices).toContain('move karatechop 1, move tackle 1');
    expect(choices).toContain('move karatechop 1, move tackle 2');
    expect(choices).toContain('move rockslide, move tackle 1');
    expect(choices).toContain('move karatechop 1, switch 3');
    expect(choices).toContain('switch 3, move tackle 1');
    expect(choices.some(choice => /switch 3.*switch 3/.test(choice))).toBe(false);
    expect(choices).toContain('move karatechop 1 terastallize, move tackle 1');
    expect(choices).toContain('move karatechop 1, move tackle 1 terastallize');
    expect(choices.some(choice => (choice.match(/terastallize/g) ?? []).length > 1)).toBe(false);
    expect(p1.find(option => option.choice === 'move karatechop 2, move tackle 1')?.label)
      .toBe('Karate Chop→Eevee + Tackle→Pikachu');
  });

  test('doubles: a dead foe slot is never targeted; the shorthanded side chooses one slot', () => {
    const battle = makeDoublesBattle(
      [
        makeSet('Machamp', 'Machamp', ['Karate Chop']),
        makeSet('Snorlax', 'Snorlax', ['Tackle']),
      ],
      [makeSet('Pikachu', 'Pikachu', ['Protect']), makeSet('Eevee', 'Eevee', ['Protect'])],
    );
    const eevee = battle.sides[1].active[1]!;
    eevee.hp = 0;
    eevee.faint();
    battle.resolveFaints();
    const root = createRootPosition(serialize(battle));
    const p1Choices = legalChoices(root, 'p1').map(option => option.choice);
    expect(p1Choices).toContain('move karatechop 1, move tackle 1');
    expect(p1Choices.some(choice => choice.includes('karatechop 2'))).toBe(false);
    expect(legalChoices(root, 'p2').map(option => option.choice)).toContain('move protect');
  });

  test('a Tera click writes its gimmick before the move, and only the two Pokemon of a pair join with a plus', () => {
    const tera = (name: string, moves: string[]) => ({ ...makeSet(name, name, moves), teraType: 'Fire' });
    const singles = legalChoices(createRootPosition(serialize(makeBattle([tera('Machamp', ['Tera Blast'])], [tera('Snorlax', ['Protect'])]))), 'p1');
    expect(singles.map(option => option.label)).toContain('Tera Tera Blast');
    const doubles = makeDoublesBattle(
      [tera('Machamp', ['Karate Chop']), tera('Snorlax', ['Protect'])],
      [tera('Pikachu', ['Protect']), tera('Eevee', ['Protect'])],
    );
    expect(legalChoices(createRootPosition(serialize(doubles)), 'p1').map(option => option.label)).toContain('Tera Karate Chop→Pikachu + Protect');
  });

  test('mega evolution variants appear when the stone allows it', () => {
    const battle = new Battle({
      formatid: toID('gen7customgame'),
      seed: '1,2,3,4',
      p1: { name: 'Alpha', team: Teams.pack([{ ...makeSet('Charizard', 'Charizard', ['Flamethrower']), item: 'Charizardite X' }]) },
      p2: { name: 'Beta', team: Teams.pack([makeSet('Snorlax', 'Snorlax', ['Protect'])]) },
    });
    if (battle.sides.some(side => side.requestState === 'teampreview')) {
      battle.choose('p1', 'team 1');
      battle.choose('p2', 'team 1');
    }
    const p1 = legalChoices(createRootPosition(serialize(battle)), 'p1');
    const mega = p1.find(option => option.choice === 'move flamethrower mega');
    expect(mega?.label).toBe('Mega Flamethrower');
  });

  test('doubles: only one slot may Mega Evolve in the same turn', () => {
    const battle = new Battle({
      formatid: toID('gen7doublescustomgame'),
      seed: '1,2,3,4',
      p1: {
        name: 'Alpha',
        team: Teams.pack([
          { ...makeSet('Charizard', 'Charizard', ['Flamethrower']), item: 'Charizardite X' },
          { ...makeSet('Gyarados', 'Gyarados', ['Waterfall']), item: 'Gyaradosite' },
        ]),
      },
      p2: {
        name: 'Beta',
        team: Teams.pack([makeSet('Snorlax', 'Snorlax', ['Protect']), makeSet('Chansey', 'Chansey', ['Protect'])]),
      },
    });
    if (battle.sides.some(side => side.requestState === 'teampreview')) {
      battle.choose('p1', 'team 12');
      battle.choose('p2', 'team 12');
    }
    const choices = legalChoices(createRootPosition(serialize(battle)), 'p1').map(option => option.choice);
    expect(choices.some(choice => /move flamethrower(?: \d)? mega/.test(choice))).toBe(true);
    expect(choices.some(choice => /move waterfall(?: \d)? mega/.test(choice))).toBe(true);
    expect(choices.some(choice => (choice.match(/ mega\b/g) ?? []).length > 1)).toBe(false);
  });

  test('doubles: advance accepts combined choices and resolves the turn', () => {
    const root = createRootPosition(serialize(makeDoublesBattle(
      [
        makeSet('Machamp', 'Machamp', ['Rock Slide', 'Karate Chop']),
        makeSet('Snorlax', 'Snorlax', ['Tackle']),
      ],
      [makeSet('Pikachu', 'Pikachu', ['Protect']), makeSet('Eevee', 'Eevee', ['Protect'])],
    )));
    const child = advancePosition(root, 'move rockslide, move tackle 1', 'move protect, move protect', '1,2,3,4');
    expect(positionBattle(child).turn).toBe(positionBattle(root).turn + 1);
  });

  test('doubles: a double KO resolves both forced switches with distinct replacements', () => {
    const root = createRootPosition(serialize(makeDoublesBattle(
      [
        makeSet('Electrode', 'Electrode', ['Explosion']),
        makeSet('Voltorb', 'Voltorb', ['Explosion']),
        makeSet('Chansey', 'Chansey', ['Protect']),
        makeSet('Blissey', 'Blissey', ['Protect']),
      ],
      [
        makeSet('Registeel', 'Registeel', ['Protect']),
        makeSet('Regirock', 'Regirock', ['Protect']),
      ],
    )));
    const child = advancePosition(root, 'move explosion, move explosion', 'move protect, move protect', '1,2,3,4');
    const childBattle = positionBattle(child);
    expect(childBattle.turn).toBe(2);
    const names = childBattle.sides[0].active.map(active => active?.name).sort();
    expect(names).toEqual(['Blissey', 'Chansey']);
  });

  test('doubles: a fainted slot under a stale move request is repaired', () => {
    const battle = makeDoublesBattle(
      [
        makeSet('Machamp', 'Machamp', ['Karate Chop']),
        makeSet('Snorlax', 'Snorlax', ['Tackle']),
        makeSet('Chansey', 'Chansey', ['Protect']),
      ],
      [makeSet('Registeel', 'Registeel', ['Protect']), makeSet('Regirock', 'Regirock', ['Protect'])],
    );
    const snorlax = battle.sides[0].active[1]!;
    snorlax.hp = 0;
    snorlax.fainted = true;
    const root = createRootPosition(serialize(battle));
    expect(positionBattle(root).sides[0].active[1]!.name).toBe('Chansey');
    const child = advancePosition(root, 'move karatechop 1, move protect', 'move protect, move protect', '1,2,3,4');
    expect(positionBattle(child).turn).toBe(positionBattle(root).turn + 1);
  });

  test('round-trip: a serialized mid-request battle keeps its open request', () => {
    const root = createRootPosition(serialize(makeBattle(
      [makeSet('Snorlax', 'Snorlax', ['Protect'])],
      [makeSet('Pikachu', 'Pikachu', ['Protect'])],
    )));
    const battle = positionBattle(root);
    expect(battle.sides[0].activeRequest).toBeTruthy();
    expect(legalChoices(root, 'p1').length).toBeGreaterThan(0);
    expect(legalChoices(root, 'p2').length).toBeGreaterThan(0);
  });
});

describe('one-sided forced switch (waiting side)', () => {
  const midSwitchBattle = () => {
    const battle = makeBattle(
      [makeSet('Machamp', 'Machamp', ['Seismic Toss', 'Protect'], 100)],
      [
        makeSet('Pikachu', 'Pikachu', ['Tackle', 'Growl'], 30),
        makeSet('Eevee', 'Eevee', ['Tackle', 'Growl'], 30),
      ],
    );
    battle.choose('p1', 'move 1');
    battle.choose('p2', 'move 1');
    return battle;
  };

  test('the waiting side gets the sentinel, never bench switches', async () => {
    const battle = midSwitchBattle();
    expect(battle.sides[1].requestState).toBe('switch');
    const root = createRootPosition(serialize(battle));
    expect(legalChoices(root, 'p1')).toEqual([{ choice: 'wait', label: '(waiting)' }]);
    expect(legalChoices(root, 'p2').map(option => option.choice)).toEqual(['switch 2']);

    const next = advancePosition(root, 'wait', 'switch 2', '5,6,7,8');
    const nextBattle = positionBattle(next);
    expect(nextBattle.sides[1].active[0]?.species.name).toBe('Eevee');
    expect(nextBattle.sides.every(side => side.requestState === 'move')).toBe(true);
  });

  test('a full search on a mid-switch position completes without sim rejections', async () => {
    const { searchPosition } = await import('../src/search');
    const result = searchPosition(serialize(midSwitchBattle()), { depth: 1, samples: 1, tera: false });
    expect(result.perSide.p1).toEqual([
      expect.objectContaining({ choice: 'wait', label: '(waiting)' }),
    ]);
    expect(result.perSide.p2[0].choice).toBe('switch 2');
  });
});

describe('team preview (turn 0)', () => {
  const quad = [
    makeSet('Machamp', 'Machamp', ['Karate Chop'], 100),
    makeSet('Snorlax', 'Snorlax', ['Tackle'], 100),
    makeSet('Chansey', 'Chansey', ['Tackle'], 100),
    makeSet('Blissey', 'Blissey', ['Tackle'], 100),
  ];

  test('doubles preview offers every unordered lead pair', () => {
    const root = createRootPosition(serialize(makePreviewBattle('gen9doublescustomgame', quad, quad)));
    const options = legalChoices(root, 'p1');
    expect(options).toHaveLength(6); // C(4,2)
    expect(options.map(option => option.choice)).toContain('team 12');
    expect(options.map(option => option.choice)).toContain('team 34');
    expect(options[0].label).toMatch(/^Lead .+ \+ .+$/);
    const labels = options.map(option => option.label);
    expect(labels).toContain('Lead Machamp + Snorlax');
  });

  test('singles preview offers one option per lead', () => {
    const root = createRootPosition(serialize(makePreviewBattle('gen9customgame', quad, quad)));
    const options = legalChoices(root, 'p1');
    expect(options).toHaveLength(4);
    expect(options.map(option => option.choice)).toContain('team 3');
    expect(options.map(option => option.label)).toContain('Lead Chansey');
  });

  test('advancing team choices reaches turn 1 with the chosen leads', () => {
    const root = createRootPosition(serialize(makePreviewBattle('gen9doublescustomgame', quad, quad)));
    const child = advancePosition(root, 'team 23', 'team 14', '1,2,3,4');
    const battle = positionBattle(child);
    expect(battle.turn).toBe(1);
    expect(battle.sides[0].active.map(pokemon => pokemon?.species.name)).toEqual(['Snorlax', 'Chansey']);
    expect(battle.sides[1].active.map(pokemon => pokemon?.species.name)).toEqual(['Machamp', 'Blissey']);
  });
});

describe('happiness-move choice tokens (return102 family)', () => {
  // Gen 6 requests show `Return 102` while the entry's id stays `return`; a token from the display name is rejected.
  const makeGen6Battle = (p1Sets: PokemonSet[], p2Sets: PokemonSet[], doubles = false): Battle => {
    const battle = new Battle({
      formatid: toID(doubles ? 'gen6doublescustomgame' : 'gen6customgame'),
      seed: '1,2,3,4',
      p1: { name: 'Alpha', team: Teams.pack(p1Sets) },
      p2: { name: 'Beta', team: Teams.pack(p2Sets) },
    });
    if (battle.sides.some(side => side.requestState === 'teampreview')) {
      battle.choose('p1', `team ${p1Sets.map((_, index) => index + 1).join('')}`);
      battle.choose('p2', `team ${p2Sets.map((_, index) => index + 1).join('')}`);
    }
    return battle;
  };

  test('singles: legalChoices emits id tokens the sim accepts, labels keep the display name', () => {
    const root = createRootPosition(serialize(makeGen6Battle(
      [makeSet('Lopunny', 'Lopunny', ['Return', 'Frustration', 'Protect'])],
      [makeSet('Chansey', 'Chansey', ['Protect'])],
    )));
    const p1 = legalChoices(root, 'p1');
    const choices = p1.map(option => option.choice);
    expect(choices).toContain('move return');
    expect(choices).toContain('move frustration');
    expect(choices).not.toContain('move return102');
    expect(p1.find(option => option.choice === 'move return')!.label).toContain('Return');
    const child = advancePosition(root, 'move return', 'move protect', '1,2,3,4');
    expect(positionBattle(child).turn).toBe(positionBattle(root).turn + 1);
  });

  test('doubles: the per-slot path emits id tokens with target suffixes', () => {
    const root = createRootPosition(serialize(makeGen6Battle(
      [makeSet('Lopunny', 'Lopunny', ['Return', 'Protect']), makeSet('Chansey', 'Chansey', ['Protect'])],
      [makeSet('Snorlax', 'Snorlax', ['Protect']), makeSet('Blissey', 'Blissey', ['Protect'])],
      true,
    )));
    const p1 = legalChoices(root, 'p1');
    const returnChoices = p1.map(option => option.choice).filter(choice => choice.includes('return'));
    expect(returnChoices.length).toBeGreaterThan(0);
    for (const choice of returnChoices) {
      expect(choice).not.toContain('return102');
      expect(choice).toMatch(/move return \d/);
    }
  });
});

describe('concealed trapping (Magnet Pull family)', () => {
  // The sim marks a Magnet-Pull-trapped Steel type `trapped: 'hidden'`; switch validation still rejects.
  const makeTrapBattle = (): Battle => {
    const battle = new Battle({
      formatid: toID('gen8customgame'),
      seed: '1,2,3,4',
      p1: { name: 'Alpha', team: Teams.pack([
        { ...makeSet('Magnezone', 'Magnezone', ['Thunderbolt', 'Protect']), ability: 'Magnet Pull' },
        makeSet('Chansey', 'Chansey', ['Protect']),
      ]) },
      p2: { name: 'Beta', team: Teams.pack([
        { ...makeSet('Melmetal', 'Melmetal', ['Thunder Punch', 'Protect']), ability: 'Iron Fist' },
        makeSet('Weavile', 'Weavile', ['Protect']),
      ]) },
    });
    if (battle.sides.some(side => side.requestState === 'teampreview')) {
      battle.choose('p1', 'team 12');
      battle.choose('p2', 'team 12');
    }
    return battle;
  };

  test('a hidden-trapped active offers no bench switches; the search completes', async () => {
    const battle = makeTrapBattle();
    const melmetal = battle.sides[1].active[0]!;
    expect(melmetal.trapped).toBeTruthy();
    expect((battle.sides[1].activeRequest?.active?.[0] as { trapped?: boolean } | undefined)?.trapped).toBeFalsy();

    const root = createRootPosition(serialize(battle));
    const p2Choices = legalChoices(root, 'p2').map(option => option.choice);
    expect(p2Choices.some(choice => choice.startsWith('switch'))).toBe(false);
    expect(p2Choices).toContain('move thunderpunch');
    const p1Choices = legalChoices(root, 'p1').map(option => option.choice);
    expect(p1Choices.some(choice => choice.startsWith('switch'))).toBe(true);

    const { searchPosition } = await import('../src/search');
    const result = searchPosition(root.serialized, { depth: 1, samples: 1, tera: false });
    expect(result.perSide.p2.some(option => option.choice.startsWith('switch'))).toBe(false);
  });
});

describe('the child names the replacements the static pick made', () => {
  const rockedBench = (names: string[]): Battle => {
    const battle = makeBattle(
      [makeSet('Electrode', 'Electrode', ['Explosion']), ...names.map(name => makeSet(name, name, ['Protect']))],
      [makeSet('Snorlax', 'Snorlax', ['Protect', 'Substitute'])],
    );
    battle.sides[0].addSideCondition('stealthrock', battle.sides[1].active[0]!);
    return battle;
  };

  test('a knock-out answered by the static pick names the body that came in', () => {
    const battle = rockedBench(['Pichu', 'Blissey']);
    battle.sides[0].pokemon[1].hp = 1;
    const child = advancePosition(createRootPosition(serialize(battle)), 'move explosion', 'move substitute', '1,2,3,4');
    expect(child.staticPicks).toEqual([{ p1: '→ Blissey' }]);
  });

  test('a replacement that dies on entry names it and the one after it', () => {
    const battle = rockedBench(['Pichu', 'Magikarp']);
    for (const bench of battle.sides[0].pokemon.slice(1)) bench.hp = 1;
    const child = advancePosition(createRootPosition(serialize(battle)), 'move explosion', 'move substitute', '1,2,3,4');
    expect(child.staticPicks).toHaveLength(2);
    expect(child.staticPicks!.map(round => round.p1).sort()).toEqual(['→ Magikarp', '→ Pichu']);
  });

  test('a double knock-out in singles is one entry with both sides', () => {
    const battle = makeBattle(
      [makeSet('Electrode', 'Electrode', ['Explosion']), makeSet('Blissey', 'Blissey', ['Protect'])],
      [makeSet('Pichu', 'Pichu', ['Splash'], 1), makeSet('Chansey', 'Chansey', ['Protect'])],
    );
    const child = advancePosition(createRootPosition(serialize(battle)), 'move explosion', 'move splash', '1,2,3,4');
    expect(child.staticPicks).toEqual([{ p1: '→ Blissey', p2: '→ Chansey' }]);
  });

  test('a pivot names its replacement unless the row chose it', () => {
    const battle = makeBattle(
      [makeSet('Scizor', 'Scizor', ['U-turn']), makeSet('Pichu', 'Pichu', ['Protect']), makeSet('Blissey', 'Blissey', ['Protect'])],
      [makeSet('Snorlax', 'Snorlax', ['Splash'])],
    );
    const root = createRootPosition(serialize(battle));
    expect(advancePosition(root, 'move uturn', 'move splash', '1,2,3,4').staticPicks).toHaveLength(1);
    expect(advancePosition(root, 'move uturn > switch 3', 'move splash', '1,2,3,4').staticPicks).toBeUndefined();
  });

  test('a turn without a replacement carries none', () => {
    const root = createRootPosition(serialize(rockedBench(['Pichu'])));
    expect(advancePosition(root, 'move explosion', 'move substitute', '1,2,3,4').staticPicks).toBeDefined();
    const quiet = makeBattle([makeSet('Snorlax', 'Snorlax', ['Protect'])], [makeSet('Pikachu', 'Pikachu', ['Protect'])]);
    expect(advancePosition(createRootPosition(serialize(quiet)), 'move protect', 'move protect', '1,2,3,4').staticPicks).toBeUndefined();
  });
});
