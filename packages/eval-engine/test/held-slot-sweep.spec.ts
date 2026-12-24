import { describe, expect, test } from 'vitest';
import type { Battle, Pokemon, PokemonSet } from '@pkmn/sim';
import { formatRules, rulesDex } from '@fulllifegames/replay-core';
import { playedBoundsOf } from '../src/branch/action-bound';
import type { SimBattle } from '../src/branch/types';
import { loadSimMods } from '../src/forward/sim-mods';
import { createRootPosition } from '../src/forward-model';
import { searchOptions } from '../src/search/options';
import { serializeLiveBattle } from '../src/serialize';
import { copyOf, FixedDice } from '../src/sim-ask/copy';
import { findPlayedOption } from '../src/turn-analysis/played-match';
import { parsePlayedActions, parsePlayedActionsDoubles, type PlayedTurn } from '../src/played';
import { CHAMPIONS, mon, playClicks, RULES, type Mode, type Rules } from './dice-fixtures';
import { battleOf } from './power-oracle';

await loadSimMods('gen9championsou');

const GEN9 = RULES.find(entry => entry.generation === 9 && entry !== CHAMPIONS)!;
const GEN4 = RULES.find(entry => entry.generation === 4)!;
const GAMES: Rules[] = [GEN9, CHAMPIONS];
const MODES: Mode[] = ['singles', 'doubles'];

type Kind = 'Moves' | 'Abilities' | 'Items' | 'Conditions';
const KINDS: Kind[] = ['Moves', 'Abilities', 'Items', 'Conditions'];
const HOLDS = /\badd\(\s*['"]cant['"]/;
const FORCES = /\b(switchFlag|forceSwitchFlag)\s*=\s*true/;

const handlers = (entry: object): string[] => Object.values(entry).flatMap(value =>
  typeof value === 'function' ? [String(value)] : value && typeof value === 'object' && !Array.isArray(value) ? handlers(value) : []);

function census(dex: ReturnType<typeof rulesDex>): string[] {
  const data = dex.data as unknown as Record<Kind, Record<string, object>>;
  return KINDS.flatMap(kind => Object.entries(data[kind] ?? {}).flatMap(([id, entry]) => {
    const text = handlers(entry);
    const forceSwitch = kind === 'Moves' && (entry as { forceSwitch?: boolean }).forceSwitch === true;
    return text.some(code => HOLDS.test(code) || FORCES.test(code)) || forceSwitch ? [`${kind}:${id}`] : [];
  })).sort();
}

const EXCLUDED: Record<string, string> = {
  'Moves:magnetrise': 'its own onTry writes the cant after its own move line, so the slot already settled on that move',
  'Moves:telekinesis': 'its own onTry writes the cant after its own move line, so the slot already settled on that move',
  'Moves:splash': 'its own onTry writes the cant after its own move line, so the slot already settled on that move',
  'Moves:pollenpuff': 'its own onTryMove writes the cant after its own move line, so the slot already settled on that move',
};

type Outcome = 'held' | 'forced' | 'drag' | 'own move' | 'attacker keeps its move';

interface Scene {
  sources: string[];
  foe: { moves: string[]; ability?: string; item?: string };
  body: { moves: string[]; ability?: string; item?: string; species?: string };
  outcome: Outcome;
  blocker?: boolean;
  setup?(battle: Battle, body: Pokemon): void;
  chance?: boolean;
  locked?: boolean;
}

const lastMoveOf = (battle: Battle, body: Pokemon, id: string): void => {
  body.lastMove = battle.dex.getActiveMove(id);
};

const SCENES: Scene[] = [
  { sources: ['Conditions:flinch'], foe: { moves: ['fakeout'] }, body: { moves: ['bodyslam'] }, outcome: 'held' },
  { sources: ['Conditions:slp'], foe: { moves: ['splash'] }, body: { moves: ['bodyslam'] }, outcome: 'held',
    setup: (_, body) => { body.setStatus('slp'); body.statusState.time = 3; body.statusState.startTime = 3; } },
  { sources: ['Conditions:par'], foe: { moves: ['splash'] }, body: { moves: ['bodyslam'] }, outcome: 'held', setup: (_, body) => { body.setStatus('par'); } },
  { sources: ['Conditions:frz'], foe: { moves: ['splash'] }, body: { moves: ['bodyslam'] }, outcome: 'held', chance: false,
    setup: (_, body) => { body.setStatus('frz'); } },
  { sources: ['Conditions:mustrecharge'], foe: { moves: ['splash'] }, body: { moves: ['hyperbeam'] }, outcome: 'held', locked: true,
    setup: (_, body) => { body.addVolatile('mustrecharge'); } },
  { sources: ['Moves:attract'], foe: { moves: ['splash'] }, body: { moves: ['bodyslam'] }, outcome: 'held',
    setup: (battle, body) => { body.addVolatile('attract', battle.sides[0].active[0]!); } },
  { sources: ['Abilities:truant'], foe: { moves: ['splash'] }, body: { moves: ['bodyslam'], ability: 'truant' }, outcome: 'held',
    setup: (_, body) => { body.addVolatile('truant'); } },
  { sources: ['Moves:taunt'], foe: { moves: ['taunt'], ability: 'prankster' }, body: { moves: ['calmmind'] }, outcome: 'held' },
  { sources: ['Moves:disable'], foe: { moves: ['disable'], ability: 'prankster' }, body: { moves: ['bodyslam'] }, outcome: 'held',
    setup: (battle, body) => lastMoveOf(battle, body, 'bodyslam') },
  { sources: ['Moves:imprison'], foe: { moves: ['imprison', 'calmmind'], ability: 'prankster' }, body: { moves: ['calmmind'] }, outcome: 'held' },
  { sources: ['Moves:healblock'], foe: { moves: ['healblock'], ability: 'prankster' }, body: { moves: ['recover'] }, outcome: 'held' },
  { sources: ['Moves:gravity'], foe: { moves: ['gravity'], ability: 'prankster' }, body: { moves: ['magnetrise'] }, outcome: 'held' },
  { sources: ['Moves:throatchop'], foe: { moves: ['throatchop'] }, body: { moves: ['hypervoice'] }, outcome: 'held' },
  { sources: ['Moves:focuspunch'], foe: { moves: ['tackle'] }, body: { moves: ['focuspunch'] }, outcome: 'held' },
  { sources: ['Moves:shelltrap'], foe: { moves: ['splash'] }, body: { moves: ['shelltrap'] }, outcome: 'own move' },
  { sources: ['nopp'], foe: { moves: ['spite'], ability: 'prankster' }, body: { moves: ['bodyslam'] }, outcome: 'held',
    setup: (battle, body) => { lastMoveOf(battle, body, 'bodyslam'); body.moveSlots[0]!.pp = 1; } },
  { sources: ['Abilities:armortail'], foe: { moves: ['quickattack'] }, body: { moves: ['bodyslam'], ability: 'armortail' }, outcome: 'own move', blocker: true },
  { sources: ['Abilities:queenlymajesty'], foe: { moves: ['quickattack'] }, body: { moves: ['bodyslam'], ability: 'queenlymajesty' }, outcome: 'own move', blocker: true },
  { sources: ['Abilities:dazzling'], foe: { moves: ['quickattack'] }, body: { moves: ['bodyslam'], ability: 'dazzling' }, outcome: 'own move', blocker: true },
  { sources: ['Abilities:damp'], foe: { moves: ['explosion'] }, body: { moves: ['bodyslam'], ability: 'damp' }, outcome: 'own move', blocker: true },
  { sources: ['Items:ejectbutton'], foe: { moves: ['tackle'] }, body: { moves: ['bodyslam'], item: 'ejectbutton' }, outcome: 'forced' },
  { sources: ['Items:ejectpack'], foe: { moves: ['growl'] }, body: { moves: ['bodyslam'], item: 'ejectpack' }, outcome: 'forced' },
  ...['emergencyexit', 'wimpout'].map((ability): Scene => ({
    sources: [`Abilities:${ability}`], foe: { moves: ['tackle'] }, body: { moves: ['bodyslam'], ability }, outcome: 'forced',
    setup: (_, body) => { body.hp = Math.floor(body.maxhp / 2) + 1; },
  })),
  { sources: ['Items:redcard'], foe: { moves: ['tackle'] }, body: { moves: ['bodyslam'], item: 'redcard' }, outcome: 'attacker keeps its move' },
  ...['roar', 'whirlwind', 'dragontail', 'circlethrow'].map((move): Scene => ({
    sources: [`Moves:${move}`], foe: { moves: [move] }, body: { moves: ['roar'] }, outcome: 'drag',
  })),
];

const sourcesOf = (scene: Scene) => scene.sources;
const NO_GIMMICK = { tera: false, mega: false, ultra: false };

function boardOf(game: Rules, mode: Mode, scene: Scene): Battle {
  const own = (species: string, extra: { moves: string[]; ability?: string; item?: string }, gender: 'M' | 'F'): PokemonSet => ({
    ...mon(game, { species, moves: extra.moves, gender }), ...(extra.ability ? { ability: extra.ability } : {}), ...(extra.item ? { item: extra.item } : {}),
  });
  const foe = own('Pikachu', scene.foe, 'M');
  const body = own(scene.body.species ?? 'Snorlax', scene.body, 'F');
  const bench = (species: string) => mon(game, { species, moves: ['splash'], gender: 'M' });
  const board = mode === 'doubles'
    ? battleOf(game.doubles!, [foe, bench('Snorlax'), bench('Charizard')], [body, bench('Pikachu'), bench('Charizard')])
    : battleOf(game.singles, [foe, bench('Charizard')], [body, bench('Charizard')]);
  scene.setup?.(board, board.sides[1].active[0]!);
  return board;
}

const aimed = (battle: Battle, id: string, loc: number, mode: Mode): string =>
  mode === 'doubles' && ['normal', 'any', 'adjacentFoe'].includes(battle.dex.moves.get(id).target) ? ` ${loc}` : '';

function turnOf(board: Battle, mode: Mode, scene: Scene, own: string): string[] {
  const copy = copyOf(board);
  copy.prng = new FixedDice({ chance: scene.chance ?? true });
  const mark = copy.log.length;
  const foe = `move 1${aimed(board, scene.foe.moves[0], 1, mode)}`;
  playClicks(copy, mode === 'doubles' ? { p1: `${foe}, move 1`, p2: `${own}, move 1` } : { p1: foe, p2: own });
  for (const side of copy.sides) if (side.requestState === 'switch') copy.choose(side.id, 'default');
  return copy.log.slice(mark);
}

const parse = (game: Rules, mode: Mode, lines: string[]): PlayedTurn =>
  mode === 'doubles' ? parsePlayedActionsDoubles(lines) : parsePlayedActions(lines, formatRules(game.singles));

const ownAction = (played: PlayedTurn, side: 'p1' | 'p2') => (side === 'p1' ? played.p1Slots?.[0] : played.p2Slots?.[0]) ?? played[side];

function expectKept(board: Battle, scene: Scene, lines: string[], played: PlayedTurn): void {
  if (scene.outcome === 'own move') {
    if (scene.blocker) {
      expect(lines.find(line => line.startsWith('|cant|p2a'))).toContain('[of] p1a');
      expect(ownAction(played, 'p1')?.name).toBe(board.dex.moves.get(scene.foe.moves[0]).name);
    }
    expect(ownAction(played, 'p2')?.name).toBe(board.dex.moves.get(scene.body.moves[0]).name);
  } else {
    expect(lines.some(line => line.startsWith('|drag|p1a'))).toBe(true);
    expect(ownAction(played, 'p1')?.name).toBe(board.dex.moves.get(scene.foe.moves[0]).name);
  }
  expect(played.held).toBeUndefined();
}

const graded = (board: Battle, played: PlayedTurn) =>
  findPlayedOption(searchOptions(createRootPosition(serializeLiveBattle(board)), 'p2', { root: true }), [played.p2]);

function expectClick(board: Battle, mode: Mode, played: PlayedTurn, named: string | undefined): void {
  if (mode === 'singles' && named) {
    expect(played.p2).toEqual({ kind: 'move', name: named, tera: false });
    expect(graded(board, played)?.choice).toBe(`move ${board.dex.moves.get(named).id}`);
  } else {
    expect(ownAction(played, 'p2') ?? null).toBeNull();
  }
}

const namedOf = (cant: string[] | undefined): string | undefined => (cant?.[4] && !cant[4].startsWith('[') ? cant[4] : undefined);

function expectHeld(board: Battle, mode: Mode, scene: Scene, lines: string[], played: PlayedTurn): void {
  const cant = lines.find(line => line.startsWith('|cant|p2a'))?.split('|');
  const shown = scene.outcome === 'held' ? cant !== undefined : lines.some(line => line.startsWith(`|${scene.outcome === 'drag' ? 'drag' : 'switch'}|p2a`));
  expect(shown, lines.join('\n')).toBe(true);
  expectClick(board, mode, played, namedOf(cant));
  const mark = played.held?.p2?.[0];
  expect(mark?.reason).toBe(scene.outcome === 'held' ? cant?.[3] : scene.outcome);
  expect(mark?.named).toBe(namedOf(cant));
  const before = JSON.stringify(board.toJSON());
  const bound = playedBoundsOf(board as unknown as SimBattle, played)?.p2?.[0];
  expect(JSON.stringify(board.toJSON())).toBe(before);
  expect(bound?.switchOut).toBe(true);
  if (!scene.locked) expect(bound?.moves).not.toContain(board.dex.moves.get(scene.body.moves[0]).id);
  expect(bound?.gimmick).toEqual(NO_GIMMICK);
}

describe('the census of the Dex entries that hold, force or drag a slot', () => {
  test.each([undefined, 'champions', 'championsregmb'])('Generation 9, mod %s: every source is played below or excluded with a reason', mod => {
    const listed = census(rulesDex(9, mod));
    const played = new Set(SCENES.flatMap(sourcesOf));
    expect(listed.filter(id => !played.has(id) && !(id in EXCLUDED))).toEqual([]);
    expect([...played].filter(id => id in EXCLUDED)).toEqual([]);
  });
});

const CASES = GAMES.flatMap(game => MODES.flatMap(mode => SCENES.map(scene => ({ game, mode, scene, name: `${game.name} ${mode}: ${scene.sources.join(', ')}` }))));

describe('a source played on a slot: the parse and the bound read what the simulator did', () => {
  test.each(CASES)('$name', ({ game, mode, scene }) => {
    const board = boardOf(game, mode, scene);
    const click = `move 1${scene.locked ? '' : aimed(board, scene.body.moves[0], 1, mode)}`;
    const lines = turnOf(board, mode, scene, click);
    const played = parse(game, mode, lines);
    if (scene.outcome === 'own move' || scene.outcome === 'attacker keeps its move') expectKept(board, scene, lines, played);
    else expectHeld(board, mode, scene, lines, played);
  });

  test.each(CASES.filter(({ scene }) => !scene.locked))('$name: a switch click shows its switch ahead of every move and no cant', ({ game, mode, scene }) => {
    const board = boardOf(game, mode, scene);
    const lines = turnOf(board, mode, scene, `switch ${mode === 'doubles' ? 3 : 2}`);
    const switched = lines.findIndex(line => line.startsWith('|switch|p2a'));
    const moved = lines.findIndex(line => line.startsWith('|move|'));
    expect(switched).toBeGreaterThanOrEqual(0);
    expect(moved < 0 || switched < moved).toBe(true);
    expect(lines.some(line => line.startsWith('|cant|p2a'))).toBe(false);
    expect(ownAction(parse(game, mode, lines), 'p2')).toEqual(expect.objectContaining({ kind: 'switch', species: 'Charizard' }));
  });
});

describe('a copy that Taunt stops is no click: the body\'s own cant line holds the slot, and every move of it stays possible', () => {
  test.each(GAMES.flatMap(game => MODES.map(mode => ({ game, mode, name: `${game.name} ${mode}: Dancer under Taunt, then paralysis` }))))('$name', ({ game, mode }) => {
    const scene: Scene = {
      sources: [], foe: { moves: ['swordsdance'] }, body: { moves: ['bodyslam', 'splash'], ability: 'dancer' }, outcome: 'held',
      setup: (_, body) => { body.addVolatile('taunt'); body.setStatus('par'); },
    };
    const board = boardOf(game, mode, scene);
    const lines = turnOf(board, mode, scene, `move 1${aimed(board, 'bodyslam', 1, mode)}`);
    expect(lines).toEqual(expect.arrayContaining(['|cant|p2a: Snorlax|move: Taunt|Swords Dance', '|cant|p2a: Snorlax|par']));
    const played = parse(game, mode, lines);
    expect(played.held?.p2?.[0]).toMatchObject({ reason: 'par' });
    expect(played.held?.p2?.[0]?.named).toBeUndefined();
    expect(playedBoundsOf(board as unknown as SimBattle, played)?.p2?.[0]?.moves).toEqual([]);
    if (mode === 'singles') expect(graded(board, played)).toBeNull();
  });
});

describe('a held slot keeps the gimmick the log shows', () => {
  const GIMMICKS = [
    { game: GEN9, species: 'Snorlax', item: '', click: 'terastallize', flags: { ...NO_GIMMICK, tera: true } },
    { game: CHAMPIONS, species: 'Charizard', item: 'charizarditex', click: 'mega', flags: { ...NO_GIMMICK, mega: true } },
  ];
  test.each(GIMMICKS.flatMap(row => MODES.map(mode => ({ ...row, mode, name: `${row.game.name} ${mode}: ${row.click}` }))))('$name', ({ game, species, item, click, flags, mode }) => {
    const scene: Scene = { sources: [], foe: { moves: ['fakeout'] }, body: { moves: ['tackle'], species, item }, outcome: 'held' };
    const board = boardOf(game, mode, scene);
    const lines = turnOf(board, mode, scene, `move 1${aimed(board, 'tackle', 1, mode)} ${click}`);
    expect(lines.some(line => line.startsWith('|cant|p2a'))).toBe(true);
    const played = parse(game, mode, lines);
    expect(played.held?.p2?.[0]).toEqual(expect.objectContaining(flags));
    expect(playedBoundsOf(board as unknown as SimBattle, played)?.p2?.[0]?.gimmick).toEqual(flags);
  });
});

describe('Pursuit runs ahead of a chosen switch (Generation 4)', () => {
  test.each(MODES)('%s: the switch after the Pursuit line stays the chosen switch', mode => {
    const scene: Scene = { sources: [], foe: { moves: ['pursuit'] }, body: { moves: ['bodyslam'] }, outcome: 'held' };
    const board = boardOf(GEN4, mode, scene);
    const lines = turnOf(board, mode, scene, `switch ${mode === 'doubles' ? 3 : 2}`);
    expect(lines.findIndex(line => line.startsWith('|move|p1a'))).toBeLessThan(lines.findIndex(line => line.startsWith('|switch|p2a')));
    const played = mode === 'doubles' ? parsePlayedActionsDoubles(lines) : parsePlayedActions(lines, formatRules(GEN4.singles));
    expect(ownAction(played, 'p2')).toEqual(expect.objectContaining({ kind: 'switch', species: 'Charizard' }));
    expect(played.held).toBeUndefined();
  });
});
