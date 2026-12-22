import { describe, expect, test } from 'vitest';
import { Battle, Dex, Teams, toID, type Pokemon, type PokemonSet } from '@pkmn/sim';
import * as championsMod from '@pkmn/mods/champions';
import { CHAMPIONS_MOD, dexOf, inferOpponentTeam, parseReplayLogWithObservations } from '../src/index';
import type { GameRules } from '../src/index';
import { standingLog } from '../src/inference/standing-body';

Dex.mod(CHAMPIONS_MOD, championsMod as unknown as NonNullable<Parameters<typeof Dex.mod>[1]>);
Dex.formats.extend(championsMod.Formats);

type Kind = 'singles' | 'doubles';
interface Scene { label: string; gen: number; champions: boolean; rules: GameRules }

const SCENES: Scene[] = [
  ...Array.from({ length: 9 }, (_, index) => ({ label: `Generation ${index + 1}`, gen: index + 1, champions: false, rules: { gen: index + 1, mod: undefined } as GameRules })),
  { label: 'Champions', gen: 9, champions: true, rules: { gen: 9, mod: CHAMPIONS_MOD } as GameRules },
];
const formatOf = (scene: Scene, kind: Kind) => `gen${scene.gen}${scene.champions ? 'champions' : ''}${kind === 'doubles' ? 'doubles' : ''}customgame`;

const body = (name: string, species: string, ability: string, moves: string[], item = ''): PokemonSet => ({
  name, species, item, ability, moves, nature: 'Hardy', level: 100, gender: '',
  evs: { hp: 252, atk: 0, def: 252, spa: 0, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
});

function plainSpecies(scene: Scene): string[] {
  return dexOf(scene.rules).species.all()
    .filter(species => species.exists && species.gen <= scene.gen && !species.isNonstandard && species.num > 0 && species.types[0] === 'Normal' && species.types.length === 1 &&
      species.baseSpecies === species.name && !species.otherFormes && species.bst > 250)
    .slice(0, 6).map(species => species.name);
}

interface Line { text: string; bodies: Map<number, Pokemon> }

function recorded(battle: Battle): { lines: () => Line[] } {
  const seen = new Map<number, Map<number, Pokemon>>();
  const target = battle as unknown as Record<'add' | 'addMove', (...parts: unknown[]) => void>;
  for (const writer of ['add', 'addMove'] as const) {
    const write = target[writer].bind(battle);
    target[writer] = (...parts) => {
      const from = battle.log.length;
      write(...parts);
      const bodies = new Map(parts.flatMap((part, index) => (part && typeof part === 'object' && 'baseSpecies' in part && 'side' in part ? [[index + 1, part as Pokemon] as const] : [])));
      for (let line = from; line < battle.log.length; line++) seen.set(line, bodies);
    };
  }
  return {
    lines: () => battle.log.map((text, index) => ({ text, bodies: seen.get(index) ?? new Map<number, Pokemon>() }))
      .filter((line, index) => !line.text.startsWith('|split|') && !battle.log[index - 1]?.startsWith('|split|')),
  };
}

interface Game { battle: Battle; lines: () => Line[]; choose: (p1: string | null, p2: string | null) => void }

function start(scene: Scene, kind: Kind, p1: PokemonSet[], p2: PokemonSet[]): Game {
  const battle = new Battle({ formatid: toID(formatOf(scene, kind)) as never, seed: [3, 1, 4, 1] });
  const { lines } = recorded(battle);
  battle.setPlayer('p1', { name: 'Alpha', team: Teams.pack(p1) });
  battle.setPlayer('p2', { name: 'Beta', team: Teams.pack(p2) });
  const choose = (first: string | null, second: string | null) => {
    for (const [side, choice] of [['p1', first], ['p2', second]] as const) {
      if (choice !== null && !battle.choose(side, choice)) throw new Error(`${side} refused ${choice}: ${battle.sides[side === 'p1' ? 0 : 1].choice.error}`);
    }
  };
  if (battle.requestState === 'teampreview') choose(`team ${p1.map((_, at) => at + 1).join('')}`, `team ${p2.map((_, at) => at + 1).join('')}`);
  return { battle, lines, choose };
}

const publicLog = (game: Game) => game.lines().map(line => line.text).join('\n');

function misnamed(game: Game, nameOf: (pokemon: Pokemon) => string): string[] {
  const kept = game.lines().filter(line => !line.text.startsWith('|replace|'));
  const own = standingLog(publicLog(game)).split('\n');
  if (own.length !== kept.length) return [`${own.length} lines for ${kept.length}`];
  return kept.flatMap(({ text, bodies }, index) => [...bodies].flatMap(([at, pokemon]) => {
    const ident = own[index].split('|')[at];
    return ident.replace(/^p[12][a-d]?: /, '') === nameOf(pokemon) ? [] : [`${text} -> ${ident}, stood ${nameOf(pokemon)}`];
  }));
}

const movesOf = (log: string) => Object.fromEntries(inferOpponentTeam(log, 'p2').pokemon.map(info => [info.species, info.moves.map(move => toID(move.name)).sort()]));

function disguisers(scene: Scene, species: string[]): string[] {
  const dex = dexOf(scene.rules);
  return dex.abilities.all().filter(ability => {
    const handled = Object.keys(ability).some(key => /SwitchIn|^onStart$/.test(key));
    if (!ability.exists || ability.gen > scene.gen || !handled) return false;
    const { battle } = start(scene, 'singles', [body(species[0], species[0], 'No Ability', ['splash'])],
      [body(species[1], species[1], ability.name, ['splash']), body(species[2], species[2], 'No Ability', ['splash'])]);
    return !!battle.sides[1].active[0].illusion;
  }).map(ability => ability.name);
}

const UNDER_DISGUISE = ['harden', 'withdraw', 'tackle'];
const AFTER = 'defensecurl';
const OWN = 'growl';

type Stand = 'bench' | 'partner' | 'traded places';

function playDisguise(scene: Scene, kind: Kind, stand: Stand, holderSpecies: string, ability: string, [foe, other, partner, shown]: string[]): Game {
  const doubles = kind === 'doubles';
  const holder = body('Actor', holderSpecies, ability, [...UNDER_DISGUISE, AFTER, 'allyswitch'], 'Life Orb');
  const role = body('Role', shown, 'No Ability', [OWN, 'splash']);
  const p2 = !doubles ? [holder, role] : stand === 'partner' ? [holder, role] : [holder, body('Partner', partner, 'No Ability', [OWN, 'splash']), role];
  const foes = [body('Foe', foe, 'No Ability', ['splash', 'gust']), body('Other', other, 'No Ability', ['splash', 'gust'])].slice(0, doubles ? 2 : 1);
  const game = start(scene, kind, foes, p2);
  const slotOf = () => (game.battle.sides[1].active[0].name === 'Actor' ? 0 : 1);
  const turn = (hit: boolean, move: string) => {
    const at = slotOf();
    const foeChoice = hit ? `move gust${doubles ? ` ${at + 1}` : ''}` : 'move splash';
    const own = `move ${move}${doubles && move === 'tackle' ? ' 1' : ''}`;
    const picks = doubles ? [own, 'move growl'] : [own];
    game.choose(doubles ? `${foeChoice}, move splash` : foeChoice, (at === 0 ? picks : picks.reverse()).join(', '));
  };
  turn(false, 'harden');
  if (stand === 'traded places') turn(false, 'allyswitch');
  turn(false, 'withdraw');
  turn(false, 'tackle');
  if (!game.battle.sides[1].active[slotOf()].illusion) throw new Error('the disguise broke early');
  turn(true, 'tackle');
  if (game.battle.sides[1].active[slotOf()].illusion) throw new Error('the disguise held');
  turn(false, AFTER);
  if (stand === 'partner') return game;
  const leave = ['switch 2', 'move growl'];
  if (doubles) game.choose('move splash, move splash', (slotOf() === 0 ? ['switch 3', leave[1]] : [leave[1], 'switch 3']).join(', '));
  else game.choose('move splash', 'switch 2');
  game.choose(doubles ? 'move splash, move splash' : 'move splash', doubles ? 'move growl, move growl' : 'move growl');
  return game;
}

describe.each(SCENES)('$label: what a body does under a disguise is its own', scene => {
  const species = plainSpecies(scene);
  const found = disguisers(scene, species);
  const dex = dexOf(scene.rules);

  test('the simulator disguises the holder of these abilities', () => {
    expect(found).toEqual(scene.gen >= 5 ? ['Illusion'] : []);
  });

  for (const ability of found) {
    const holders = dex.species.all().filter(entry => entry.exists && entry.gen <= scene.gen && !entry.battleOnly && !entry.isMega && entry.isNonstandard !== 'CAP' && Object.values(entry.abilities).includes(ability)).map(entry => entry.name);
    const rows = holders.flatMap(holder => ([['singles', 'bench'], ['doubles', 'bench'], ['doubles', 'partner'], ['doubles', 'traded places']] as [Kind, Stand][]).map(([kind, stand]) => ({ holder, kind, stand })));

    test.each(rows)(`${ability}, $holder, $kind, shown from the $stand`, ({ holder, kind, stand }) => {
      const game = playDisguise(scene, kind, stand, holder, ability, species);
      const log = publicLog(game);
      expect(log).toMatch(/\|replace\|p2[ab]: Actor\|/);
      expect(misnamed(game, pokemon => pokemon.name)).toEqual([]);
      const moves = movesOf(log);
      expect(moves[holder]).toEqual([...UNDER_DISGUISE, AFTER, ...(stand === 'traded places' ? ['allyswitch'] : [])].sort());
      expect(moves[species[3]]).toEqual([OWN]);
      const team = inferOpponentTeam(log, 'p2').pokemon;
      expect(team.find(info => info.species === holder)?.item.value).toBe('Life Orb');
      expect(team.find(info => info.species === species[3])?.item.value).toBeFalsy();
      const { observations: hits, snapshots: [first, ...later] } = parseReplayLogWithObservations(log);
      const standsIn = (side: typeof first.p2, name: string) => side.pokemon.some(pokemon => pokemon.name === name && pokemon.isActive);
      expect([standsIn(first.p2, 'Actor'), standsIn(first.p2, 'Role')], 'the log shows the disguise').toEqual([false, true]);
      expect([standsIn(first.standing!.p2, 'Actor'), standsIn(first.standing!.p2, 'Role')]).toEqual([true, stand === 'partner']);
      expect(later[0].log.find(line => line.startsWith('|move|p2a'))).toContain('p2a: Actor|');
      expect(later.at(-1)!.standing!.p2.pokemon.find(pokemon => pokemon.name === 'Role')?.moves.map(toID)).toEqual([OWN]);
      expect(hits.map(hit => [hit.attackerSpecies, hit.defenderSpecies]).filter(pair => pair.includes(species[3]))).toEqual([]);
      expect(hits.filter(hit => hit.attackerSpecies === holder).length).toBeGreaterThan(0);
    });
  }
});

function playUnbroken(scene: Scene, kind: Kind, holderSpecies: string, ability: string, [foe, other, partner, shown]: string[]): Game {
  const doubles = kind === 'doubles';
  const holder = body('Actor', holderSpecies, ability, ['harden', 'withdraw']);
  const role = body('Role', shown, 'No Ability', [OWN]);
  const foes = [body('Foe', foe, 'No Ability', ['splash', 'gust']), body('Other', other, 'No Ability', ['splash'])].slice(0, doubles ? 2 : 1);
  const mate = body('Partner', partner, 'No Ability', [OWN]);
  const spare = body('Spare', partner, 'No Ability', [OWN]);
  const game = start(scene, kind, foes, doubles ? [holder, mate, spare, role] : [holder, spare, role]);
  const turn = (hit: boolean, choice: string) =>
    game.choose(`move ${hit ? 'gust' : 'splash'}${doubles ? `${hit ? ' 1' : ''}, move splash` : ''}`, doubles ? `${choice}, move ${OWN}` : choice);
  const at = (name: string) => `switch ${game.battle.sides[1].pokemon.findIndex(pokemon => pokemon.name === name) + 1}`;
  turn(true, 'move harden');
  turn(false, at('Spare'));
  turn(false, at('Actor'));
  if (!game.battle.sides[1].active[0].illusion) throw new Error('the second entry wears no disguise');
  turn(false, 'move withdraw');
  turn(false, at('Role'));
  turn(false, `move ${OWN}`);
  return game;
}

describe.each(SCENES.filter(scene => scene.gen >= 5))('$label: a disguise that never breaks, on a side whose log broke one', scene => {
  const species = plainSpecies(scene);
  const [ability] = disguisers(scene, species);
  test.each(['singles', 'doubles'] as Kind[])('%s: an entry with less HP than the shown body left with is the holder\'s', kind => {
    const [holder] = dexOf(scene.rules).species.all().filter(entry => entry.gen <= scene.gen && !entry.evos.length && Object.values(entry.abilities).includes(ability)).map(entry => entry.name);
    const game = playUnbroken(scene, kind, holder, ability, species);
    expect(publicLog(game).match(/\|replace\|/g)).toHaveLength(1);
    expect(misnamed(game, pokemon => pokemon.name)).toEqual([]);
    expect(movesOf(publicLog(game))).toMatchObject({ [holder]: ['harden', 'withdraw'], [species[3]]: [OWN] });
  });
});

describe.each(SCENES)('$label: bodies that share a nickname', scene => {
  const [foe, other, first, second, third] = plainSpecies(scene);
  const name = 'Twin';
  const entered = [first, second, third];
  const nameOf = (pokemon: Pokemon) => (pokemon.name !== name || pokemon.set.species === first ? pokemon.name : `${name} (${toID(pokemon.set.species)})`);
  const moves = ['harden', 'withdraw', 'defensecurl'];

  test.each((scene.gen >= 3 ? ['singles', 'doubles'] : ['singles']) as Kind[])('%s: each line and move belongs to the body in the slot', kind => {
    const doubles = kind === 'doubles';
    const foes = [body('Foe', foe, 'No Ability', ['splash']), body('Other', other, 'No Ability', ['splash'])].slice(0, doubles ? 2 : 1);
    const game = start(scene, kind, foes, entered.map((species, at) => body(name, species, 'No Ability', [moves[at], 'splash'])));
    const foeTurn = doubles ? 'move splash, move splash' : 'move splash';
    const turns = doubles
      ? ['move harden, move withdraw', 'switch 3, move withdraw', 'move defensecurl, switch 3', 'move defensecurl, move harden']
      : ['move harden', 'switch 2', 'move withdraw', 'switch 3', 'move defensecurl', 'switch 2', 'move harden'];
    for (const choice of turns) game.choose(foeTurn, choice);
    expect(misnamed(game, nameOf)).toEqual([]);
    expect(movesOf(publicLog(game))).toEqual(Object.fromEntries(entered.map((species, at) => [species, [moves[at]]])));
  });
});
