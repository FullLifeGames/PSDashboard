import './champions-mod';
import { describe, expect, test } from 'vitest';
import { Dex, type Battle, type PokemonSet } from '@pkmn/sim';
import {
  buildTeamsFromReplay, choiceItems, customGameOf, enrichTeamInfo, inferOpponentTeam, rulesDex, toId, type RevealedPokemonInfo, type RulesDex, type SmogonUsageStats,
} from '../src/index';
import { blockedMoves } from '../src/sim-ask/blocked-moves';
import { fitsStruggles } from '../src/team/struggle-fills';
import { battleIn, mon } from './sim-views';

interface View { name: string; format: string; doubles: boolean; dex: RulesDex }

const REALMS: [string, RulesDex][] = [
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((gen): [string, RulesDex] => [`Generation ${gen}`, rulesDex(gen)]),
  ['Champions', rulesDex(9, 'champions')], ['Champions Regulation M-B', rulesDex(9, 'championsregmb')],
];
const VIEWS: View[] = REALMS.flatMap(([name, dex]) => [false, true].map(doubles => ({ name: `${name} ${doubles ? 'doubles' : 'singles'}`, dex, doubles, format: customGameOf(dex, doubles) })))
  .filter(view => Dex.formats.get(view.format).exists);

const BLOCK = /DisableMove$/;
const has = (entry: object | undefined) => !!entry && Object.keys(entry).some(key => BLOCK.test(key));
const known = (dex: RulesDex) => dex.moves.all().filter(move => move.exists && move.gen <= dex.gen && !move.isZ && !move.isMax);
const blockingMoves = (dex: RulesDex) => known(dex).filter(move => has(move.condition)).map(move => move.id as string);
const lockAbilities = (dex: RulesDex) => dex.abilities.all().filter(ability => ability.exists && ability.gen <= dex.gen && has(ability)).map(ability => ability.name);
const lockItems = (dex: RulesDex) => [...choiceItems(dex)].filter(id => dex.items.get(id).gen <= dex.gen).map(id => dex.items.get(id).name);
const names = (dex: RulesDex, moves: string[]) => moves.filter(name => dex.moves.get(name).exists && dex.moves.get(name).gen <= dex.gen);

const FREE = ['Tackle', 'Swift', 'Body Slam'];
const CLASS_SETS: Record<string, string[]> = {
  taunt: ['Harden', 'Growth', 'Agility', 'Amnesia'], throatchop: ['Growl', 'Supersonic', 'Screech', 'Sing'],
  healblock: ['Recover', 'Roost', 'Synthesis', 'Moonlight'], gravity: ['Splash', 'Magnet Rise', 'Bounce', 'Fly'],
};
const playedMove = (effect: string) => CLASS_SETS[effect]?.[0] ?? 'Harden';

interface Scene { set: PokemonSet; foe: PokemonSet; script: string[]; turns?: number }

const waits = (doubles: boolean) => (doubles ? [mon('Chansey', ['Splash'], { name: 'Filler' })] : []);

function choose(battle: Battle, side: 'p1' | 'p2', move: string, doubles: boolean) {
  // A hidden block (Imprison on the last body) refuses the first click and shows the move disabled.
  for (let tries = 0; tries < 5; tries++) {
    const entries = battle[side].active[0].getMoveRequestData().moves;
    const open = entries.filter(entry => !entry.disabled);
    const entry = open.find(option => option.id === toId(move)) ?? open[0];
    const target = entry.target ?? '';
    const aim = doubles && battle.actions.targetTypeChoices(target) && !target.startsWith('adjacentAlly') ? ' 1' : '';
    const choice = `move ${entries.indexOf(entry) + 1}${aim}`;
    if (battle.choose(side, doubles ? `${choice}, move 1` : choice)) return;
  }
  throw new Error(`${side} ${move}: ${battle[side].choice.error}`);
}

function struggle(view: View, scene: Scene): string | null {
  for (const seed of ['1,2,3,4', '5,6,7,8', '9,10,11,12', '13,14,15,16', '17,18,19,20']) {
    const log = playUntilStruggle(view, scene, seed);
    if (log) return log;
  }
  return null;
}

function playUntilStruggle(view: View, { set, foe, script, turns = 14 }: Scene, seed: string): string | null {
  const battle = battleIn({ ...view, dex: view.dex as never }, [foe, ...waits(view.doubles)], [set, ...waits(view.doubles)], seed);
  const shown = () => battle.log.filter((line, index) => !line.startsWith('|split|') && !battle.log[index - 1]?.startsWith('|split|'));
  const lands = (line: string) => (script[1] ? line.includes(`|p1a: ${foe.name}|${script[0]}`) : false);
  for (let turn = 0; turn < turns && !battle.ended; turn++) {
    const step = battle.log.some(lands) ? script[1] : script[0];
    // Only the subject's PP count: Splash holds 20 in Champions.
    for (const body of [battle.p1.active[0], battle.p1.active[1], battle.p2.active[1]]) for (const slot of body?.moveSlots ?? []) slot.pp = slot.maxpp;
    choose(battle, 'p1', step, view.doubles);
    choose(battle, 'p2', set.moves[0], view.doubles);
    if (battle.log.some(line => line.startsWith(`|move|p2a: ${set.name}|Struggle`))) return shown().join('\n');
    if (battle.sides.some(side => side.requestState !== 'move' || side.active.some(body => body.fainted))) return null;
  }
  return null;
}

const subject = (moves: string[], extra: Partial<PokemonSet> = {}) => mon('Mew', moves, { name: 'Subject', ...extra });
const foeWith = (moves: string[], extra: Partial<PokemonSet> = {}) => mon('Slowpoke', moves, { name: 'Blocker', level: 1, ...extra });
const read = (log: string): RevealedPokemonInfo => inferOpponentTeam(log, 'p2').pokemon.find(entry => entry.nickname === 'Subject')!;

function keepsTruth(view: View, info: RevealedPokemonInfo, set: PokemonSet, handed = ''): string[] {
  const fits = fitsStruggles(view.dex, info, toId(set.item));
  return [
    ...(!handed && info.ruledOut?.items.includes(toId(set.item)) ? [`item ${set.item} ruled out`] : []),
    ...(info.ruledOut?.abilities.includes(toId(set.ability)) ? [`ability ${set.ability} ruled out`] : []),
    ...set.moves.filter(move => !fits(move)).map(move => `move ${move} struck`),
  ];
}

describe.each(VIEWS.map(view => [view.name, view] as const))('a logged Struggle against the simulator, %s', (_name, view) => {
  const { dex } = view;
  const effects = blockingMoves(dex);
  const locks = [...lockItems(dex).map(item => ({ item })), ...lockAbilities(dex).map(ability => ({ ability, species: 'Darmanitan-Galar' }))];

  test('a body locked into the blocked move: the reading names the lock and never disproves it', () => {
    const wrong: string[] = [];
    const struggled = new Set<string>();
    for (const effect of effects) {
      for (const lock of locks) {
        const set = subject([playedMove(effect), ...FREE], lock);
        const foe = foeWith([dex.moves.get(effect).name, playedMove(effect)]);
        const log = struggle(view, { set, foe, script: [foe.moves[0]] });
        if (!log) continue;
        struggled.add(effect);
        const label = `${effect} on ${set.item || set.ability}`;
        const info = read(log);
        wrong.push(...keepsTruth(view, info, set).map(what => `${label}: ${what}`));
        if (!('item' in lock)) continue;
        const reading = info.struggles?.[0];
        if (!reading?.locks.includes(toId(set.item))) wrong.push(`${label}: no lock read`);
        if (!!reading?.lockOnly === effect in CLASS_SETS) wrong.push(`${label}: lockOnly ${reading?.lockOnly}`);
        if (reading?.lockOnly && !info.ruledOut?.items.includes('leftovers')) wrong.push(`${label}: another item stays`);
      }
    }
    expect(wrong).toEqual([]);
    // Encore holds the body in the very move of the lock, which stays open.
    expect([...struggled].sort()).toEqual(locks.length > 0 ? effects.filter(effect => effect !== 'encore').sort() : []);
  });

  test('a set the effect blocks whole: no lock is proven and every move of the set stays possible', () => {
    const wrong: string[] = [];
    const struggled: string[] = [];
    for (const effect of effects.filter(id => id in CLASS_SETS)) {
      const set = subject(names(dex, CLASS_SETS[effect]), { item: 'Leftovers' });
      const log = struggle(view, { set, foe: foeWith([dex.moves.get(effect).name]), script: [dex.moves.get(effect).name] });
      if (!log) continue;
      struggled.push(effect);
      const info = read(log);
      wrong.push(...keepsTruth(view, info, set).map(what => `${effect}: ${what}`));
      if (info.struggles?.[0]?.lockOnly) wrong.push(`${effect}: a lock taken as proven`);
      if (set.moves.length === 4 && fitsStruggles(dex, info, 'leftovers')('Tackle')) wrong.push(`${effect}: Tackle stays possible without a lock`);
    }
    expect(wrong).toEqual([]);
    expect(struggled).toEqual(effects.filter(id => id in CLASS_SETS));
  });

  test('Encore on a move Disable or Taunt blocks explains any set: nothing is read', () => {
    for (const second of ['disable', 'taunt'].filter(id => effects.includes('encore') && effects.includes(id))) {
      const set = subject(['Harden', ...FREE], { item: 'Leftovers' });
      const foe = foeWith(['Encore', dex.moves.get(second).name]);
      const log = struggle(view, { set, foe, script: ['Encore', foe.moves[1]] });
      expect(log, second).not.toBeNull();
      const info = read(log!);
      expect(info.struggles, second).toBeUndefined();
      expect(keepsTruth(view, info, set), second).toEqual([]);
    }
  });

  test('0 PP: the one move of a lock names it, four empty moves name nothing', () => {
    const short = known(dex).filter(move => move.category === 'Status' && move.target === 'self' && !move.selfdestruct && !move.stallingMove && !move.volatileStatus && !move.selfSwitch && move.id !== 'rest')
      .sort((a, b) => a.pp - b.pp).slice(0, 4);
    for (const item of short[0].pp === 5 ? lockItems(dex) : []) {
      const set = subject([short[0].name, ...FREE], { item });
      const info = read(struggle(view, { set, foe: foeWith(['Splash']), script: ['Splash'] })!);
      expect(info.struggles?.[0], `${item} ${short[0].name}`).toMatchObject({ lockOnly: true, locks: expect.arrayContaining([toId(item)]) });
      expect(keepsTruth(view, info, set), item).toEqual([]);
    }
    if (short.some(move => move.pp > 5)) return;
    const set = subject(short.map(move => move.name), { item: 'Leftovers' });
    const info = read(struggle(view, { set, foe: foeWith(['Splash']), script: ['Splash'], turns: 34 })!);
    expect(info.struggles, 'four empty moves').toBeUndefined();
    expect(keepsTruth(view, info, set)).toEqual([]);
  });

  test('an item handed over explains the Struggle: the own item of the body stays open', () => {
    const cases = [
      ...lockItems(dex).map(item => ({ item, moves: ['Harden', ...FREE], script: ['Trick', 'Disable'] })),
      ...(dex.items.get('Assault Vest').gen <= dex.gen ? [{ item: 'Assault Vest', moves: ['Trick', ...CLASS_SETS.taunt.slice(1)], script: ['Tackle'] }] : []),
    ];
    for (const { item, moves, script } of cases) {
      const set = subject(moves, { item: 'Leftovers' });
      const log = struggle(view, { set, foe: foeWith(script, { item, level: 50 }), script });
      expect(log, item).not.toBeNull();
      const info = read(log!);
      expect(info.struggles?.some(reading => reading.lockOnly), item).toBeFalsy();
      expect(keepsTruth(view, info, set), item).toEqual([]);
    }
  });

  test('every condition of the Dex that disables moves is played above or blocks nothing', () => {
    // Generation 1: sleep, freeze and partial trapping only tell the player that the body is locked.
    const silent = ['slp', 'frz', 'partiallytrapped', 'fakepartiallytrapped', 'partialtrappinglock'];
    const conditions = Object.keys(dex.data.Conditions).filter(id => has(dex.conditions.get(id)));
    expect(conditions.filter(id => id !== 'choicelock')).toEqual(dex.gen === 1 ? expect.arrayContaining(silent) : []);
    if (dex.gen === 1) expect([...blockedMoves(dex, { effects: [{ id: 'bide' }] })!]).toEqual([]);
  });
});

interface Game { title: string; format: string; tier: string; gen: number; doubles: boolean; species: string; lines: string[]; items: string[]; moves: string[]; item: string; set: string[] }

const usageOf = ({ format, species, items, moves }: Game): SmogonUsageStats => {
  const listed = (names: string[]) => names.map((value, index) => ({ value, probability: 0.9 - index / 10, sourceDetail: 'usage' }));
  return { format, month: 'm', source: 's', pokemon: { [toId(species)]: { species, rawCount: 1000, abilities: [], spreads: [], items: listed(items), moves: listed(moves) } } };
};
const logOf = ({ gen, tier, doubles, species, lines }: Game): string => [
  `|gametype|${doubles ? 'doubles' : 'singles'}`, '|player|p1|Alice|', '|player|p2|Bob|', `|gen|${gen}`, `|tier|${tier}`,
  '|poke|p1|Gengar|', '|poke|p1|Chansey|', `|poke|p2|${species}|`, '|poke|p2|Incineroar|', '|start',
  '|switch|p1a: Gengar|Gengar|100/100', ...(doubles ? ['|switch|p1b: Chansey|Chansey|100/100', '|switch|p2b: Incineroar|Incineroar|100/100'] : []),
  `|switch|p2a: Mon|${species}|100/100`, ...lines,
].join('\n');
const struggles = (turn: number) => [`|turn|${turn}`, '|-activate|p2a: Mon|move: Struggle', '|move|p2a: Mon|Struggle|p1a: Gengar'];
const uses = (turn: number, move: string) => [`|turn|${turn}`, `|move|p2a: Mon|${move}|p1a: Gengar`];
const VGC = { format: 'gen9vgc2025regg', tier: '[Gen 9] VGC 2025 Reg G', gen: 9, doubles: true };
const disabled = (move: string) => `|-start|p2a: Mon|Disable|${move}`;

const DRAGONITE: Game = {
  ...VGC, title: 'VGC 2318522075: Dragonite\'s Extreme Speed is disabled, its Outrage of turn 1 is not', species: 'Dragonite',
  lines: [
    ...uses(1, 'Outrage'), '|switch|p2a: Cat|Incineroar|100/100', '|turn|2', '|switch|p2a: Mon|Dragonite|100/100', ...uses(3, 'Extreme Speed'),
    disabled('Extreme Speed'), ...struggles(4),
  ],
  items: ['Loaded Dice', 'Choice Band'], moves: ['Extreme Speed', 'Protect', 'Outrage', 'Earthquake', 'Ice Spinner'], item: 'Choice Band', set: ['Outrage', 'Extreme Speed', 'Earthquake', 'Ice Spinner'],
};
const GAMES: Game[] = [
  DRAGONITE,
  { ...DRAGONITE, title: 'the same game without a Choice item in the usage: the boost of the locked move', items: ['Loaded Dice'], item: 'Choice Band' },
  {
    ...VGC, title: 'VGC 2161810450: Smeargle under Taunt after two different clicks holds four status moves', species: 'Smeargle',
    lines: [...uses(1, 'Follow Me'), '|turn|2', '|-start|p2a: Mon|move: Taunt', '|cant|p2a: Mon|move: Taunt|Spore', ...struggles(3)],
    items: ['Focus Sash'], moves: ['Spore', 'Fake Out', 'Follow Me', 'Decorate', 'Wide Guard'], item: 'Focus Sash', set: ['Follow Me', 'Spore', 'Decorate', 'Wide Guard'],
  },
  {
    format: 'gen7ubers', tier: '[Gen 7] Ubers', gen: 7, doubles: false, title: 'singles 900049: Xerneas\'s Moonblast is disabled', species: 'Xerneas',
    lines: [...uses(1, 'Moonblast'), ...uses(2, 'Moonblast'), disabled('Moonblast'), ...struggles(3)],
    items: ['Power Herb', 'Choice Scarf'], moves: ['Moonblast', 'Geomancy', 'Thunder', 'Focus Blast', 'Grass Knot'], item: 'Choice Scarf', set: ['Moonblast', 'Thunder', 'Focus Blast', 'Grass Knot'],
  },
  {
    format: 'gen9championsvgc2026regma', tier: '[Gen 9 Champions] VGC 2026 Reg M-A', gen: 9, doubles: true, species: 'Basculegion',
    title: 'Champions VGC 2620448442: Cursed Body disables Basculegion\'s Last Respects',
    lines: [
      ...uses(1, 'Flip Turn'), '|switch|p2a: Cat|Incineroar|100/100', '|turn|2', '|switch|p2a: Mon|Basculegion|100/100', ...uses(3, 'Last Respects'),
      `${disabled('Last Respects')}|[from] ability: Cursed Body|[of] p1a: Gengar`, ...struggles(4),
    ],
    items: ['Sitrus Berry', 'Choice Scarf'], moves: ['Last Respects', 'Protect', 'Flip Turn', 'Aqua Jet', 'Ice Fang'], item: 'Choice Scarf', set: ['Flip Turn', 'Last Respects', 'Aqua Jet', 'Ice Fang'],
  },
  {
    format: 'gen9doublesou', tier: '[Gen 9] Doubles OU', gen: 9, doubles: true, title: 'Doubles OU 2694114058: the foe\'s Imprison holds Hyper Voice', species: 'Ursaluna-Bloodmoon',
    lines: [...uses(1, 'Hyper Voice'), '|turn|2', '|move|p1b: Chansey|Imprison|p1b: Chansey', '|-start|p1b: Chansey|move: Imprison', '|cant|p2a: Mon|move: Imprison|Hyper Voice', ...struggles(3)],
    items: ['Life Orb', 'Choice Specs'], moves: ['Earth Power', 'Hyper Voice', 'Protect', 'Vacuum Wave', 'Moonblast'], item: 'Choice Specs', set: ['Hyper Voice', 'Earth Power', 'Vacuum Wave', 'Moonblast'],
  },
  {
    ...VGC, title: 'VGC 2548090121: Clefairy under Taunt; without a lock item its guesses are status moves', species: 'Clefairy',
    lines: [...uses(1, 'Helping Hand'), '|-start|p2a: Mon|move: Taunt', ...struggles(2)],
    items: ['Eviolite'], moves: ['Follow Me', 'Moonblast', 'Protect', 'Helping Hand', 'Life Dew'], item: 'Eviolite', set: ['Helping Hand', 'Follow Me', 'Protect', 'Life Dew'],
  },
];

describe('the built set can struggle as the game did', () => {
  test.each(GAMES.map(game => [game.title, game] as const))('%s', (_title, game) => {
    const log = logOf(game);
    const usageStats = usageOf(game);
    const raw = inferOpponentTeam(log, 'p2');
    const p2Info = enrichTeamInfo(raw, usageStats);
    for (const infos of [{}, { p2Info }]) {
      const set = buildTeamsFromReplay(log, { usageStats, ...infos }).p2Team.find(entry => entry.species === game.species)!;
      expect(set.item).toBe(game.item);
      expect(set.moves).toEqual(game.set);
    }
    const shown = p2Info.pokemon.find(entry => entry.species === game.species)!;
    expect(shown.item.value, 'the panel shows the item of the build').toBe(game.item);
    expect(shown.moves.map(move => move.name).sort(), 'the panel shows the moves of the build').toEqual([...game.set].sort());
  });
});
