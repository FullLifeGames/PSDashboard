import { describe, expect, test } from 'vitest';
import type { Battle, Pokemon, PokemonSet } from '@pkmn/sim';
import { loadSimMods } from '../src/forward/sim-mods';
import { damageHooks } from '../src/score/damage-hooks';
import { axisFraction, boostedFraction, createMatchupCache, pairThreat, singleMoveFraction, threatGetter, type MatchupCache } from '../src/score/threat';
import {
  abilitiesOf, allOf, BEST_STATS, boardOf, entriesOf, holding, movesFor, place, offTheMean, sampleMoves, simDamage, slotsOf, sourceOf, averageRolls, typedMoves, VIEWS, waysPast,
  type Board, type Entry, type Seat, type Way,
} from './damage-board';
import { categoryAtUse, FixedDice, picksItsCategory } from '../src/sim-ask';
import { inGame } from './dice-sweep-support';
import { set } from './move-oracle';
import { battleOf, fingerprint } from './power-oracle';

await loadSimMods('gen9championscustomgame');

interface Scene { name: string; set(board: Board): void; field?: boolean }

function scenesOf(board: Board): Scene[] {
  const { battle } = board;
  const { dex } = battle;
  const both = (change: (body: Pokemon) => void) => ({ seats }: Board) => { for (const body of [seats.user!, seats.foe!]) change(body); };
  const weathers = ['sunnyday', 'raindance', 'sandstorm', 'hail', 'snowscape', 'desolateland', 'primordialsea', 'deltastream'];
  const terrains = ['electricterrain', 'grassyterrain', 'mistyterrain', 'psychicterrain'];
  return [
    { name: 'plain', set: () => undefined },
    { name: 'a third of the HP', set: both(body => { body.hp = 33333; }) },
    { name: 'half of the HP', set: both(body => { body.hp = 49999; }) },
    { name: 'full HP', set: both(body => { body.hp = body.maxhp; }) },
    { name: 'a foe that just came in', set: ({ seats }) => { seats.foe!.activeTurns = 0; } },
    { name: 'burned', set: ({ seats }) => { seats.user!.status = 'brn' as never; } },
    { name: 'poisoned', set: both(body => { body.status = 'psn' as never; }) },
    { name: 'badly poisoned', set: both(body => { body.status = 'tox' as never; }) },
    { name: 'the foe burned', set: ({ seats }) => { seats.foe!.status = 'brn' as never; } },
    { name: 'opposite genders', set: ({ seats }) => { Object.assign(seats.foe!, { gender: 'F' }); } },
    { name: 'transformed', set: both(body => { body.transformed = true; }) },
    ...weathers.filter(id => dex.conditions.get(id).exists && battle.gen > 1).map((id): Scene => ({ name: id, field: true, set: at => place(at, { kind: 'weather', id, users: [] }, 'user') })),
    ...terrains.filter(id => dex.moves.get(id).gen <= battle.gen).map((id): Scene => ({ name: id, field: true, set: at => place(at, { kind: 'terrain', id, users: [] }, 'user') })),
    ...(battle.gen > 2 ? ['plus', 'minus', 'aurabreak', 'cloudnine', 'neutralizinggas'].filter(id => inGame(dex, dex.abilities.get(id))).map((id): Scene => ({
      name: `${id} beside`, set: at => place(at, { kind: 'ability', id, users: [] }, at.seats.userAlly ? 'userAlly' : 'foe'),
    })) : []),
    ...(battle.gen > 4 ? [{ name: 'a Mold Breaker', set: (at: Board) => place(at, { kind: 'ability', id: 'moldbreaker', users: [] }, 'user') }] : []),
  ];
}

// Rounding: a power of 1352/4096 of 60 floors to 19 in the simulator.
const TOLERANCE = 0.03;

const BODY_TYPES = [['???'], ['Grass', 'Psychic'], ['Fighting', 'Dragon'], ['Rock', 'Ice'], ['Flying', 'Steel'], ['Fire', 'Dragon']];

interface Found { wrong: string[]; reached: Set<string>; reads: number }
interface Sweep { board: Board; scenes: readonly Scene[]; every: readonly string[]; samples: ReadonlyMap<string, string>; bare: Map<string, [number, number]>; found: Found }

const read = ({ board: { battle, seats } }: Sweep, id: string): [number, number] =>
  [simDamage(battle, seats.user!, seats.foe!, id), singleMoveFraction(seats.user!, seats.foe!, id, battle) * seats.foe!.maxhp];

interface Case { entry: Entry; seat: Seat; scene: Scene; types: string[]; species: string | null; state?: object }

function sweepCase(sweep: Sweep, { entry, seat, scene, types, species, state }: Case, moves: readonly string[]): void {
  const { board, bare, found } = sweep;
  const setUp = () => {
    board.reset();
    board.seats.foe!.types = types;
    if (species) Object.assign(board.seats[seat]!, { species: board.battle.dex.species.get(species), baseSpecies: board.battle.dex.species.get(species) });
    scene.set(board);
  };
  const name = `${species ? `${seat} ${species}` : ''} ${types.join('/')} | ${scene.name}`;
  const [user, foe] = [board.seats.user!, board.seats.foe!];
  setUp();
  for (const id of moves) if (!bare.has(`${name} | ${id}`)) bare.set(`${name} | ${id}`, read(sweep, id));
  place(board, entry, seat, state);
  const live = moves[0] ? fingerprint(board.battle, [user, foe], moves[0]) : '';
  for (const id of moves) singleMoveFraction(user, foe, id, board.battle);
  if (moves[0]) expect(fingerprint(board.battle, [user, foe], moves[0]), `${entry.kind} ${entry.id} | ${name}`).toBe(live);
  for (const id of moves) {
    const [simBare, ownBare] = bare.get(`${name} | ${id}`)!;
    const [sim, own] = read(sweep, id);
    if (!simBare || !ownBare || !sim || !own) continue;
    found.reads += 1;
    const [truth, answer] = [sim / simBare, own / ownBare];
    if (Math.abs(truth - 1) > 0.02) found.reached.add(`${entry.kind} ${entry.id}`);
    if (Math.abs(truth - answer) > TOLERANCE * truth) found.wrong.push(`${entry.kind} ${entry.id} | ${seat} | ${name} | ${id} | game ${truth.toFixed(3)}, static ${answer.toFixed(3)}`);
  }
}

const played = new Set<string>();

function firstOfItsSource(battle: Battle, entry: Entry): boolean {
  const key = `${battle.gameType} ${battle.gen < 5 ? battle.gen : ''} ${entry.kind} ${entry.id} ${sourceOf(battle, entry).replace(/\s+/g, '').replaceAll('"', "'")}`;
  if (played.has(key)) return false;
  played.add(key);
  return true;
}

function sweepEntry(sweep: Sweep, entry: Entry, seats: readonly Seat[]): boolean {
  const whole = firstOfItsSource(sweep.board.battle, entry);
  const scenes = whole ? sweep.scenes : sweep.scenes.slice(0, 1);
  const picked = movesFor(sweep.board.battle, entry, sweep.samples);
  const states = entry.id === 'protosynthesis' || entry.id === 'quarkdrive' ? BEST_STATS.map(bestStat => ({ bestStat })) : [undefined];
  const bodies = [null, ...entry.users.slice(0, 1), ...(entry.kind === 'item' ? ['Chansey'] : [])];
  for (const seat of seats) for (const state of states) for (const scene of scenes) {
    if (seat.endsWith('Ally') && !scene.field && scene.name !== 'plain') continue;
    if (scene.name === 'plain') {
      for (const species of bodies) for (const types of whole ? BODY_TYPES : BODY_TYPES.slice(0, 1)) sweepCase(sweep, { entry, seat, scene, types, species, state }, species || types !== BODY_TYPES[0] ? picked : [...new Set([...sweep.every, ...picked])]);
    } else if (entry.kind === 'ability' || scene.name === 'transformed') {
      sweepCase(sweep, { entry, seat, scene, types: BODY_TYPES[0], species: bodies[1] ?? null, state }, picked);
    }
  }
  return whole;
}

const FIRST_HIT = 'spent by, or read only on, the first hit';
const RETYPED = 'retyped by move-use.ts under Neutralizing Gas, which is in the game from Generation 8 on';
const SILENT: Record<string, string> = {
  analytic: 'reads the queue', stakeout: 'reads the turns on the field', multiscale: FIRST_HIT, shadowshield: FIRST_HIT, ripen: FIRST_HIT,
  aerilate: RETYPED, galvanize: RETYPED, normalize: RETYPED, pixilate: RETYPED, refrigerate: RETYPED,
};
const READ_BY_GET_STAT: Record<number, string[]> = { 2: ['lightball', 'metalpowder', 'thickclub'] };
const UNREAD: Record<string, string> = { sniper: 'speaks on a crit', rolloutstorage: 'spent inside the move that reads it' };

describe('the damage handlers of the Dex, asked by the static as the simulator runs them', { timeout: 600_000 }, () => {
  test.each(VIEWS)('$name', view => {
    const board = boardOf(view);
    const { battle } = board;
    const { dex } = battle;
    const entries = entriesOf(battle);
    const samples = sampleMoves(battle);
    const every = battle.gen < 9 || view.doubles ? [] : [...samples].filter(([key, id]) => key !== id).map(([, id]) => id);
    const scenes = scenesOf(board).filter(scene => view.doubles || scene.name === 'plain');
    const found: Found = { wrong: [], reached: new Set(), reads: 0 };
    const sweep: Sweep = { board, scenes, every, samples, bare: new Map(), found };
    const full = new Set<string>();
    for (const entry of entries) {
      const alone = entry.kind === 'weather' || entry.kind === 'terrain' || entry.kind === 'pseudoWeather';
      if (sweepEntry(sweep, entry, alone ? ['user'] : view.doubles ? ['user', 'foe', 'userAlly', 'foeAlly'] : ['user', 'foe'])) full.add(entry.id);
    }
    const spent = (id: string) => dex.items.get(id).isBerry || dex.items.get(id).isGem;
    const left = (id: string) => (id in SILENT && (battle.gen > 7 || SILENT[id] !== RETYPED)) || spent(id) || (READ_BY_GET_STAT[battle.gen] ?? []).includes(id);
    const idOf = (line: string) => line.split(' ')[1];
    expect(found.wrong.filter(line => !left(idOf(line)))).toEqual([]);
    const silent = new Set(found.wrong.map(idOf));
    const told = (id: string) => view.doubles && full.has(id);
    expect(entries.filter(({ id }) => told(id) && left(id) && !silent.has(id)).map(({ id }) => id)).toEqual([]);
    expect(entries.filter(({ kind, id }) => told(id) && !found.reached.has(`${kind} ${id}`)).map(({ id }) => id).sort())
      .toEqual(Object.keys(UNREAD).filter(told).sort());
    expect(found.reads).toBeGreaterThan(500);
  });
});

interface Row { title: string; format: string; mine: PokemonSet[]; foes: PokemonSet[]; move: string; factor: number; set?(battle: Battle): void; against(battle: Battle): void }

const splash = (species: string, extra: Partial<PokemonSet> = {}): PokemonSet => set(species, ['splash'], { level: 50, evs: { hp: 32, atk: 32, def: 0, spa: 2, spd: 0, spe: 0 }, ...extra });
const mega = (species: string, item: string, ability: string): PokemonSet => splash(species, { item, ability });
const clear = (battle: Battle): void => void battle.field.clearWeather();
const noAbility = (battle: Battle): void => { for (const side of battle.sides) for (const body of side.active) body.setAbility('noability'); };
const CHAMPIONS_VGC = 'gen9championsdoublescustomgame';
const SUNNY = [mega('Charizard-Mega-Y', '', 'Drought'), splash('Blissey')];

const burn = (battle: Battle): void => { battle.sides[0].active[0].status = 'brn' as never; };
const cure = (battle: Battle): void => { battle.sides[0].active[0].status = ''; };
const BURNED: Row[] = [
  ...[['singles', 'gen9customgame'], ['Doubles OU', 'gen9doublesou'], ['VGC', 'gen9vgc2025regi'], ['Champions OU', 'gen9championscustomgame'], ['Champions VGC', CHAMPIONS_VGC]].flatMap(([name, format]) => [
    { title: `${name}: Earthquake of a burned Garchomp`, format, mine: [splash('Garchomp'), splash('Blissey')], foes: [splash('Tyranitar'), splash('Blissey')], move: 'earthquake', factor: 0.5, set: burn, against: cure },
    { title: `${name}: Moonblast of a burned Gardevoir`, format, mine: [splash('Gardevoir'), splash('Blissey')], foes: [splash('Garchomp'), splash('Blissey')], move: 'moonblast', factor: 1, set: burn, against: cure },
    { title: `${name}: Close Combat of a burned Guts Heracross`, format, mine: [splash('Heracross', { ability: 'Guts' }), splash('Blissey')], foes: [splash('Tyranitar'), splash('Blissey')], move: 'closecombat', factor: 1.5, set: burn, against: cure },
  ]),
  ...([[5, 1], [6, 2]] as const).map(([gen, factor]) => (
    { title: `Gen ${gen} singles: Facade of a burned Garchomp`, format: `gen${gen}customgame`, mine: [splash('Garchomp')], foes: [splash('Blissey')], move: 'facade', factor, set: burn, against: cure })),
];

const ROWS: Row[] = [
  ...BURNED,
  { title: 'Champions VGC: Heat Wave of Charizard-Mega-Y under its Sun into Venusaur', format: CHAMPIONS_VGC, mine: SUNNY, foes: [splash('Venusaur'), splash('Blissey')], move: 'heatwave', factor: 1.5, against: clear },
  { title: 'Champions VGC: Heat Wave of Charizard-Mega-Y into Tyranitar-Mega under Sand', format: CHAMPIONS_VGC, mine: SUNNY, foes: [mega('Tyranitar-Mega', '', 'Sand Stream'), splash('Blissey')], move: 'heatwave', factor: 1 / 1.5, against: clear },
  { title: 'VGC: Icicle Crash beside a Sword of Ruin partner', format: 'gen9doublescustomgame', mine: [splash('Baxcalibur'), splash('Chien-Pao', { ability: 'Sword of Ruin' })], foes: [splash('Garchomp'), splash('Blissey')], move: 'iciclecrash', factor: 4 / 3, against: noAbility },
  { title: 'Doubles OU: Psychic of a grounded user under Psychic Terrain', format: 'gen9doublescustomgame', mine: [splash('Indeedee-F', { ability: 'Psychic Surge' }), splash('Blissey')], foes: [splash('Garchomp'), splash('Blissey')], move: 'psychic', factor: 1.3, against: battle => void battle.field.clearTerrain() },
  { title: 'Gen 7 singles: Tough Claws of Metagross-Mega', format: 'gen7customgame', mine: [mega('Metagross-Mega', '', 'Tough Claws')], foes: [splash('Garchomp')], move: 'zenheadbutt', factor: 1.3, against: noAbility },
  { title: "Gen 9 singles: Dragon's Maw of Regidrago", format: 'gen9customgame', mine: [splash('Regidrago', { ability: "Dragon's Maw" })], foes: [splash('Garchomp')], move: 'dracometeor', factor: 1.5, against: noAbility },
  { title: 'Champions singles: Tough Claws of Metagross-Mega', format: 'gen9championscustomgame', mine: [mega('Metagross-Mega', '', 'Tough Claws')], foes: [splash('Garchomp')], move: 'zenheadbutt', factor: 1.3, against: noAbility },
];

describe('reported scenes, against the simulator\'s own damage', () => {
  test.each(ROWS)('$title', ({ format, mine, foes, move, factor, set: setUp, against }) => {
    const battle = battleOf(format, mine, foes);
    averageRolls(battle);
    const [user, foe] = [battle.sides[0].active[0], battle.sides[1].active[0]];
    setUp?.(battle);
    const hits = () => [singleMoveFraction(user, foe, move, battle) * foe.maxhp, simDamage(battle, user, foe, move)];
    const [own, game] = hits();
    expect(Math.abs(own - game) / game, `static ${own.toFixed(1)}, game ${game}`).toBeLessThan(0.05);
    against(battle);
    expect(own / hits()[0] / factor).toBeCloseTo(1, 1);
  });

  test('a benched attacker takes the place, and the aura, of the body it comes in for', () => {
    const battle = battleOf('gen9customgame', [splash('Chien-Pao', { ability: 'Sword of Ruin' }), splash('Baxcalibur')], [splash('Garchomp')]);
    const [ruin, bench] = battle.sides[0].pokemon;
    const foe = battle.sides[1].active[0];
    const behind = singleMoveFraction(bench, foe, 'iciclecrash', battle);
    ruin.setAbility('noability');
    expect(singleMoveFraction(bench, foe, 'iciclecrash', battle)).toBe(behind);
  });
});

function readsOf(board: Board, moves: readonly string[], shared: MatchupCache): { id: string; game: number; own: number; kept: number }[] {
  const { battle, seats } = board;
  const [user, foe] = [seats.user!, seats.foe!];
  user.moveSlots = slotsOf(moves);
  const { hits = [] } = threatGetter(battle, shared)(user, foe);
  const before = fingerprint(battle, [user, foe], moves[0]);
  const own = moves.map(id => singleMoveFraction(user, foe, id, battle) * foe.maxhp);
  expect(fingerprint(battle, [user, foe], moves[0])).toBe(before);
  return moves.map((id, index) => ({ id, own: own[index], game: simDamage(battle, user, foe, id), kept: (hits.find(hit => hit.id === id)?.fraction ?? 0) * foe.maxhp }));
}

const agree = (game: number, own: number): boolean => (game && own ? Math.abs(own - game) <= TOLERANCE * game + 1 : !game && !own);

function sweepReads(board: Board, name: string, setUp: () => void, moves: readonly string[], shared: MatchupCache, wrong: string[]): Map<string, number> {
  board.reset();
  setUp();
  const reads = readsOf(board, moves, shared);
  for (const { id, game, own, kept } of reads) {
    if (!agree(game, own)) wrong.push(`${name} | ${id} | game ${game}, static ${own.toFixed(1)}`);
    if (Math.abs(kept - own) > 1e-6) wrong.push(`${name} | ${id} | over a shared memo ${kept.toFixed(1)}, alone ${own.toFixed(1)}`);
  }
  return new Map(reads.map(({ id, game }) => [id, game]));
}

const IMMUNE = [
  'bulletproof', 'dryskin', 'eartheater', 'flashfire', 'levitate', 'lightningrod', 'motordrive', 'sapsipper', 'soundproof', 'stormdrain',
  'voltabsorb', 'waterabsorb', 'wellbakedbody', 'windrider', 'wonderguard',
];

describe('a hit the target is immune to', { timeout: 600_000 }, () => {
  const LATER = VIEWS.filter(({ name }) => !/gen 2/.test(name));

  test.each(LATER)('$name: every ability that makes its holder immune, against every way the simulator ignores or suppresses it', view => {
    const board = boardOf(view);
    const moves = typedMoves(board.battle);
    const shared = createMatchupCache('standard');
    const wrong: string[] = [];
    const immune = new Set<string>();
    const ways = waysPast(board, view.doubles);
    for (const types of [['???'], ['Grass', 'Ice'], ['Flying'], ['Ghost', 'Steel']]) {
      const setUp = (id: string, way: Way) => () => { board.seats.foe!.types = types; holding('ability', id, 'foe')(board); way.set(board); };
      const landing = (id: string): string[] => {
        board.reset();
        setUp(id, ways[0])();
        return moves.filter(move => simDamage(board.battle, board.seats.user!, board.seats.foe!, move));
      };
      const bare = landing('noability');
      for (const { id } of abilitiesOf(board)) {
        const landed = new Set(landing(id));
        if (bare.every(move => landed.has(move))) continue;
        immune.add(id);
        for (const way of ways) sweepReads(board, `${id}, ${types.join('/')}, ${way.name}`, setUp(id, way), moves, shared, wrong);
      }
    }
    expect(wrong).toEqual([]);
    if (view.name.startsWith('gen 9')) expect([...immune].sort()).toEqual(IMMUNE);
    expect([...immune]).toEqual(expect.arrayContaining(['levitate', 'waterabsorb', 'wonderguard'].filter(id => inGame(board.battle.dex, board.battle.dex.abilities.get(id)))));
  });

  test.each(LATER)('$name: a type the target is immune to, under every item, condition and ability that lifts or adds an immunity', view => {
    const board = boardOf(view);
    const { battle: { dex } } = board;
    const moves = typedMoves(board.battle);
    const shared = createMatchupCache('standard');
    const wrong: string[] = [];
    const at = (kind: Entry['kind'], id: string, seat: Seat): Way => ({ name: `${id} on the ${seat}`, set: holding(kind, id, seat) });
    const ways: Way[] = [
      { name: 'nothing', set: () => undefined },
      ...['ironball', 'ringtarget'].filter(id => inGame(dex, dex.items.get(id))).flatMap(id => [
        at('item', id, 'foe'), { name: `${id} under Embargo`, set: allOf(holding('item', id, 'foe'), holding('volatile', 'embargo', 'foe')) },
        { name: `${id} on Levitate`, set: allOf(holding('item', id, 'foe'), holding('ability', 'levitate', 'foe')) },
      ]),
      ...['foresight', 'miracleeye', 'magnetrise', 'telekinesis', 'smackdown', 'ingrain'].filter(id => dex.moves.get(id).exists && dex.moves.get(id).gen <= dex.gen).map(id => at('volatile', id, 'foe')),
      ...['gravity', 'magicroom'].filter(id => dex.moves.get(id).gen <= dex.gen).map(id => at('pseudoWeather', id, 'user')),
      ...['scrappy', 'mindseye'].filter(id => inGame(dex, dex.abilities.get(id))).flatMap(id => [at('ability', id, 'user'), { name: `a muted ${id}`, set: allOf(holding('ability', id, 'user'), holding('volatile', 'gastroacid', 'user')) }]),
    ];
    const lifted = new Set<string>();
    for (const types of [['Flying', 'Water'], ['Ghost', 'Water'], ['Dark', 'Fire'], ['Ground', 'Grass'], ['Normal', 'Fairy'], ['Steel']]) {
      const immune = [...sweepReads(board, `nothing, ${types.join('/')}`, () => { board.seats.foe!.types = types; }, moves, shared, wrong)].filter(([, game]) => !game).map(([id]) => id);
      for (const way of ways) {
        const reads = sweepReads(board, `${way.name}, ${types.join('/')}`, () => { board.seats.foe!.types = types; way.set(board); }, moves, shared, wrong);
        if (immune.some(id => reads.get(id))) lifted.add(way.name);
      }
    }
    expect(wrong).toEqual([]);
    if (dex.gen > 6) expect(lifted.size).toBeGreaterThan(3);
  });
});

const isShield = (entry: object): boolean => 'onDamage' in entry;

describe('the type and the defence a hit meets', { timeout: 600_000 }, () => {
  test.each(VIEWS)('$name: every effectiveness handler of the Dex and every room, against every type and a Tera', view => {
    const board = boardOf(view);
    const { battle: { dex }, seats } = board;
    const speaks = (entry: object): boolean => Object.keys(entry).some(key => key.endsWith('Effectiveness')) && !isShield(entry);
    const at = (kind: Entry['kind'], id: string, seat: Seat = 'foe'): Way => ({ name: id, set: holding(kind, id, seat) });
    const moves = typedMoves(board.battle);
    const items = dex.items.all().filter(item => inGame(dex, item) && speaks(item)).map(({ id }) => id as string);
    const conditions = [...new Set([...Object.keys(dex.data.Conditions), ...dex.moves.all().filter(move => move.condition && inGame(dex, move)).map(({ id }) => id as string)])].filter(id => speaks(dex.conditions.get(id)));
    const rooms = [...new Set(dex.moves.all().filter(move => move.pseudoWeather && inGame(dex, move)).map(move => move.pseudoWeather as string))].filter(id => dex.conditions.get(id).duration !== 1);
    const grounding = ['smackdown', 'ingrain'].filter(id => inGame(dex, dex.moves.get(id))).map(id => at('volatile', id));
    const ways: Way[] = [
      { name: 'nothing', set: () => undefined }, ...rooms.map(id => at('pseudoWeather', id)),
      ...conditions.map(id => at(dex.conditions.get(id).effectType === 'Weather' ? 'weather' : 'volatile', id)),
      ...items.flatMap(id => [at('item', id), ...[...rooms.map(room => at('pseudoWeather', room)), ...grounding].map(way => ({ name: `${id}, ${way.name}`, set: allOf(holding('item', id, 'foe'), way.set) }))]),
      ...(rooms.length > 1 ? [{ name: rooms.join(), set: allOf(...rooms.map(room => holding('pseudoWeather', room, 'user'))) }] : []),
    ];
    const names = dex.types.names().filter(type => type !== 'Stellar');
    const typings = [...names.map(type => [type]), ...['Flying', 'Water'].flatMap(type => names.filter(other => other !== type).map(other => [type, other]))];
    const teras = dex.gen > 8 && !view.name.startsWith('Champions') ? ['', 'Flying', 'Water', 'Stellar'] : [''];
    const shared = createMatchupCache('standard');
    const wrong: string[] = [];
    const reached = new Set<string>();
    for (const tera of teras) for (const types of tera ? [['Water', 'Flying'], ['Steel']] : typings) {
      const setUp = (way: Way) => () => {
        Object.assign(seats.foe!, { types, terastallized: tera || undefined });
        Object.assign(seats.foe!.storedStats, { def: board.battle.gen > 2 ? 150 : 60, spd: board.battle.gen > 2 ? 400 : 90 });
        way.set(board);
      };
      const bare = sweepReads(board, `nothing, ${types.join('/')}${tera && ` Tera ${tera}`}`, setUp(ways[0]), moves, shared, wrong);
      for (const way of ways.slice(1)) {
        const reads = sweepReads(board, `${way.name}, ${types.join('/')}${tera && ` Tera ${tera}`}`, setUp(way), moves, shared, wrong);
        if (moves.some(id => reads.get(id) !== bare.get(id))) reached.add(way.name);
      }
    }
    board.reset();
    seats.foe!.terastallized = undefined;
    expect(wrong).toEqual([]);
    if (dex.gen > 6) expect([...reached]).toEqual(expect.arrayContaining([...items, ...conditions, 'wonderroom'].filter(id => ways.some(way => way.name === id))));
    if (dex.gen === 9) expect([items, conditions, moves.filter(id => dex.moves.get(id).onEffectiveness)]).toEqual([['ironball'], ['deltastream', 'tarshot'], expect.arrayContaining(['freezedry', 'flyingpress'])]);
  });
});

const fractionNow = (battle: Battle, user: Pokemon, foe: Pokemon, id: string): number => {
  user.moveSlots = slotsOf([id]);
  return boostedFraction(pairThreat(user, foe, battle), user, foe);
};

const STAGED: [mine: number, theirs: number][] = [[2, 0], [-2, 0], [0, 2], [0, -2], [3, 1], [-1, -4], [4, 4]];

describe('the stages a hit reads', { timeout: 600_000 }, () => {
  test.each(VIEWS.filter(({ name }) => !/gen [23]/.test(name)))('$name: every ability with a stage handler on both seats, against raised and lowered stages', view => {
    const board = boardOf(view);
    const { battle, battle: { dex }, seats } = board;
    const speakers = abilitiesOf(board).filter(ability => Object.keys(ability).some(key => key.endsWith('ModifyBoost'))).map(ability => ability.id as string);
    const own = ['storedpower', 'powertrip', 'punishment'].filter(id => inGame(dex, dex.moves.get(id)));
    const moves = [...new Set([...typedMoves(battle).slice(0, 2), ...typedMoves(battle).filter(id => {
      const move = dex.moves.get(id);
      return move.ignoreAbility || move.overrideOffensiveStat || move.overrideDefensiveStat || move.overrideOffensivePokemon;
    }), sampleMoves(battle).get('Psychic Special')!, ...own])];
    const ways = waysPast(board, view.doubles);
    const [shared, wrong, silent] = [createMatchupCache('standard'), [] as string[], new Set(speakers)];
    for (const id of speakers) for (const seat of ['user', 'foe'] as const) for (const way of ways) for (const [mine, theirs] of STAGED) {
      if (seat === 'user' && way.name.endsWith('on the user') && !way.name.startsWith('Gastro')) continue;
      board.reset();
      const [user, foe] = [seats.user!, seats.foe!];
      for (const [body, stage] of [[user, mine], [foe, theirs]] as const) Object.assign(body.boosts, { atk: stage, def: stage, spa: stage, spd: stage });
      holding('ability', id, seat)(board);
      way.set(board);
      user.moveSlots = slotsOf(moves);
      const before = fingerprint(battle, [user, foe], moves[0]);
      const [{ hits = [] }, { hits: alone = [] }] = [threatGetter(battle, shared)(user, foe), pairThreat(user, foe, battle)];
      expect(fingerprint(battle, [user, foe], moves[0])).toBe(before);
      for (const move of moves) {
        const game = simDamage(battle, user, foe, move);
        const [kept, fresh] = [hits, alone].map(all => all.find(hit => hit.id === move)).map(hit => (hit ? axisFraction(hit, user, foe) * foe.maxhp : 0));
        if (!agree(game, fresh)) wrong.push(`${id} on the ${seat}, ${way.name}, ${mine}/${theirs} | ${move} | game ${game}, static ${fresh.toFixed(1)}`);
        if (kept !== fresh) wrong.push(`${id} on the ${seat}, ${way.name}, ${mine}/${theirs} | ${move} | over a shared memo ${kept.toFixed(1)}, alone ${fresh.toFixed(1)}`);
        if (way.name === 'nothing' && game && Math.abs(fractionNow(battle, user, foe, move) / singleMoveFraction(user, foe, move, battle) - 1) < 0.01) silent.delete(id);
      }
    }
    for (const body of Object.values(seats)) if (body) Object.assign(body.boosts, { atk: 0, def: 0, spa: 0, spd: 0 });
    expect(wrong).toEqual([]);
    expect(speakers).toEqual(dex.gen === 4 ? ['simple', 'unaware'] : ['unaware']);
    expect(silent.has('unaware')).toBe(false);
  });
});

describe('the category a move picks and the second strike of Parental Bond', { timeout: 600_000 }, () => {
  test.each(VIEWS.filter(({ name }) => /[789]|Champions/.test(name)))('$name: every move that picks its category, of users that lean both ways, into foes that lean both ways', view => {
    const board = boardOf(view);
    const { battle, battle: { dex }, seats } = board;
    const pickers = dex.moves.all().filter(move => inGame(dex, move) && !move.isZ && !move.isMax && move.category !== 'Status' && picksItsCategory(dex, move.id)).map(move => move.id as string);
    const [shared, wrong, seen] = [createMatchupCache('standard'), [] as string[], new Set<string>()];
    const teras = dex.gen > 8 && !view.name.startsWith('Champions') ? [undefined, 'Steel', 'Stellar'] : [undefined];
    const spreads = [800, 300].flatMap(atk => [200, 400].map(def => ({ user: { atk, spa: 1100 - atk }, foe: { def, spd: 600 - def } })));
    for (const terastallized of teras) for (const stats of spreads) for (const [atk, spa] of [[0, 0], [4, 0], [0, 4], [-4, 0]]) for (const status of ['', 'brn']) {
      board.reset();
      const [user, foe] = [seats.user!, seats.foe!];
      Object.assign(user.storedStats, stats.user);
      Object.assign(foe.storedStats, stats.foe);
      Object.assign(user.boosts, { atk, spa });
      Object.assign(user, { terastallized, teraType: terastallized, status, moveSlots: slotsOf(pickers) });
      const { hits = [] } = threatGetter(battle, shared)(user, foe);
      for (const id of pickers) {
        const [game, kept] = [simDamage(battle, user, foe, id), axisFraction(hits.find(hit => hit.id === id)!, user, foe) * foe.maxhp];
        seen.add(`${id} ${categoryAtUse(battle, user, foe, id)}`);
        if (!agree(game, kept)) wrong.push(`${id}, ${terastallized ?? 'no Tera'}, ${JSON.stringify(stats)}, ${atk}/${spa} ${status} | game ${game}, static ${kept.toFixed(1)}`);
      }
      Object.assign(user, { terastallized: undefined, stellarBoostedTypes: [] });
      Object.assign(user.boosts, { atk: 0, spa: 0 });
    }
    expect(wrong).toEqual([]);
    expect([...seen].sort()).toEqual(pickers.flatMap(id => (id === 'terastarstorm' || !teras[1] && id === 'terablast' ? [`${id} Special`] : [`${id} Physical`, `${id} Special`])).sort());
  });

  test.each(VIEWS.filter(({ name }) => /[6789]|Champions/.test(name)))('$name: every damaging move strikes a second time under Parental Bond where the simulator lets it', view => {
    const board = boardOf(view);
    const { battle, battle: { dex }, seats } = board;
    const moves = dex.moves.all().filter(move => inGame(dex, move) && !move.isZ && !move.isMax && move.category !== 'Status' && !move.multihit).map(move => move.id as string);
    const read = (id: string, ability: string, fallen: Fallen) => {
      board.reset();
      place(board, { kind: 'ability', id: ability, users: [] }, 'user');
      leave(fallen, seats.userAlly, seats.foeAlly);
      return [simDamage(battle, seats.user!, seats.foe!, id), singleMoveFraction(seats.user!, seats.foe!, id, battle) * seats.foe!.maxhp];
    };
    const wrong: string[] = [];
    const strikes = new Map<number, number>();
    for (const id of moves) for (const fallen of view.doubles ? ['nobody', 'a foe and the ally'] as const : ['nobody'] as const) {
      const [bare, bond] = [read(id, 'noability', fallen), read(id, 'parentalbond', fallen)];
      if (!bare[0] || !bare[1]) continue;
      const [game, own] = [bond[0] / bare[0], bond[1] / bare[1]];
      const share = Math.round(game * 4) / 4;
      strikes.set(share, (strikes.get(share) ?? 0) + 1);
      if (!agree(bond[0], own * bare[0])) wrong.push(`${id}, ${fallen} fell | game ${game.toFixed(3)}, static ${own.toFixed(3)}`);
    }
    expect(wrong).toEqual([]);
    expect([...strikes.keys()].sort()).toEqual(dex.gen === 6 ? [1, 1.5, 2] : [1, 1.25, 1.5, 2]);
  });
});

const TWO: [game: string, format: string][] = [['singles', 'gen9customgame'], ['doubles', 'gen9doublescustomgame']];
const spread = (species: string, extra: Partial<PokemonSet> = {}): PokemonSet => set(species, ['splash'], { evs: { hp: 0, atk: 252, def: 0, spa: 252, spd: 0, spe: 0 }, ...extra });

interface Scene9 { title: string; user: PokemonSet; foe: PokemonSet; partner?: PokemonSet; move: string; set?(battle: Battle): void; formats?: [string, string][] }
const acid = ({ sides }: Battle): void => { sides[1].active[0].addVolatile('gastroacid', sides[0].active[0]); };
const PAST_IMMUNITY: Scene9[] = [
  { title: 'Earthquake of a Mold Breaker Excadrill into Rotom-Wash', user: spread('Excadrill', { ability: 'Mold Breaker' }), foe: spread('Rotom-Wash', { ability: 'Levitate' }), move: 'earthquake' },
  { title: 'Earth Power of a Teravolt Kyurem-Black into Hydreigon', user: spread('Kyurem-Black', { ability: 'Teravolt' }), foe: spread('Hydreigon', { ability: 'Levitate' }), move: 'earthpower' },
  { title: 'Fire Punch of a Mold Breaker Haxorus into a Flash Fire Heatran', user: spread('Haxorus', { ability: 'Mold Breaker' }), foe: spread('Heatran', { ability: 'Flash Fire' }), move: 'firepunch' },
  { title: 'Earthquake into Rotom-Wash under Gastro Acid', user: spread('Garchomp', { ability: 'Rough Skin' }), foe: spread('Rotom-Wash', { ability: 'Levitate' }), move: 'earthquake', set: acid },
  { title: 'High Horsepower beside a Neutralizing Gas partner into Rotom-Wash', user: spread('Garchomp', { ability: 'Rough Skin' }), partner: spread('Weezing-Galar', { ability: 'Neutralizing Gas' }), foe: spread('Rotom-Wash', { ability: 'Levitate' }), move: 'highhorsepower', formats: TWO.slice(1) },
];

const windy = ({ field, sides }: Battle): void => { field.setWeather('deltastream', sides[1].active[0]); };
const wonder = ({ field, sides }: Battle): void => { field.addPseudoWeather('wonderroom', sides[0].active[0]); };
const TYPE_AND_ROOM: Scene9[] = [
  { title: 'Freeze-Dry into Gastrodon', user: spread('Glaceon', { ability: 'Snow Cloak' }), foe: spread('Gastrodon', { ability: 'Sticky Hold' }), move: 'freezedry' },
  { title: 'Freeze-Dry into Milotic', user: spread('Glaceon', { ability: 'Snow Cloak' }), foe: spread('Milotic', { ability: 'Marvel Scale' }), move: 'freezedry' },
  ...([['thunderbolt', 'Raikou'], ['icebeam', 'Glaceon'], ['stoneedge', 'Terrakion']] as const).map(([move, species]): Scene9 => (
    { title: `${move} into Salamence under Strong Winds`, user: spread(species, { ability: 'Pressure' }), foe: spread('Salamence', { ability: 'Moxie' }), move, set: windy })),
  { title: 'Thousand Arrows into Salamence', user: spread('Zygarde', { ability: 'Aura Break' }), foe: spread('Salamence', { ability: 'Moxie' }), move: 'thousandarrows' },
  { title: 'Flying Press into Breloom', user: spread('Hawlucha', { ability: 'Limber' }), foe: spread('Breloom', { ability: 'Effect Spore' }), move: 'flyingpress' },
  { title: 'Earthquake into Corviknight with an Iron Ball', user: spread('Garchomp', { ability: 'Rough Skin' }), foe: spread('Corviknight', { ability: 'Pressure', item: 'Iron Ball' }), move: 'earthquake' },
  { title: 'Earthquake into Blissey in Wonder Room', user: spread('Garchomp', { ability: 'Rough Skin' }), foe: spread('Blissey', { ability: 'Natural Cure' }), move: 'earthquake', set: wonder },
  { title: 'Surf into Blissey in Wonder Room', user: spread('Milotic', { ability: 'Marvel Scale' }), foe: spread('Blissey', { ability: 'Natural Cure' }), move: 'surf', set: wonder },
];

const raise = (seat: 0 | 1, stat: 'atk' | 'def') => ({ sides }: Battle): void => { sides[seat].active[0].boosts[stat] = 2; };
const STAGES: Scene9[] = [
  { title: 'Earthquake of Great Tusk at +2 into an Unaware Dondozo', user: spread('Great Tusk', { ability: 'Protosynthesis' }), foe: spread('Dondozo', { ability: 'Unaware' }), move: 'earthquake', set: raise(0, 'atk') },
  { title: 'the same into a Dondozo without Unaware', user: spread('Great Tusk', { ability: 'Protosynthesis' }), foe: spread('Dondozo', { ability: 'Oblivious' }), move: 'earthquake', set: raise(0, 'atk') },
  { title: 'the same of a Mold Breaker Excadrill', user: spread('Excadrill', { ability: 'Mold Breaker' }), foe: spread('Dondozo', { ability: 'Unaware' }), move: 'earthquake', set: raise(0, 'atk') },
  { title: 'Liquidation of an Unaware Quagsire into Arcanine at +2 Defense', user: spread('Quagsire', { ability: 'Unaware' }), foe: spread('Arcanine', { ability: 'Intimidate' }), move: 'liquidation', set: raise(1, 'def') },
];

const CATEGORY_AND_BOND: Scene9[] = [
  { title: 'Photon Geyser of Necrozma-Dusk-Mane into Blissey', user: spread('Necrozma-Dusk-Mane', { ability: 'Prism Armor' }), foe: spread('Blissey', { ability: 'Natural Cure' }), move: 'photongeyser' },
  { title: 'Photon Geyser of Necrozma-Dawn-Wings into Blissey', user: spread('Necrozma-Dawn-Wings', { ability: 'Prism Armor' }), foe: spread('Blissey', { ability: 'Natural Cure' }), move: 'photongeyser' },
  { title: 'Shell Side Arm of Slowbro-Galar into Blissey', user: spread('Slowbro-Galar', { ability: 'Own Tempo' }), foe: spread('Blissey', { ability: 'Natural Cure' }), move: 'shellsidearm' },
  { title: 'Body Slam of Kangaskhan-Mega into Dondozo', user: spread('Kangaskhan-Mega', { ability: 'Parental Bond' }), foe: spread('Dondozo', { ability: 'Oblivious' }), move: 'bodyslam' },
  { title: 'Seismic Toss of Kangaskhan-Mega into Dondozo', user: spread('Kangaskhan-Mega', { ability: 'Parental Bond' }), foe: spread('Dondozo', { ability: 'Oblivious' }), move: 'seismictoss' },
];

function sceneOf({ user, foe, partner, set: setUp }: Scene9, format: string): Battle {
  const battle = battleOf(format, [user, partner ?? splash('Blissey')], [foe, splash('Blissey')]);
  averageRolls(battle);
  setUp?.(battle);
  return battle;
}

const inBoth = (scenes: Scene9[]) => scenes.flatMap(scene => (scene.formats ?? TWO).map(([game, format]) => ({ ...scene, title: `${game}: ${scene.title}`, format })));

describe.each(TWO)('Future Sight, %s', (_game, format) => {
  test.each([['Kingambit', false], ['Blissey', true]])('into %s: the types stop the hit that lands two turns later: %s', (species, lands) => {
    const battle = sceneOf({ title: '', user: spread('Slowking-Galar', { moves: ['futuresight', 'splash'] }), foe: spread(species), move: 'futuresight' }, format);
    battle.prng = new FixedDice({ likely: true });
    const [user, foe] = [battle.sides[0].active[0], battle.sides[1].active[0]];
    const read = singleMoveFraction(user, foe, 'futuresight', battle);
    const [idle, aim] = format.includes('doubles') ? [', move 1', ' 1'] : ['', ''];
    for (const click of [`move 1${aim}`, 'move 2', 'move 2']) expect([battle.choose('p1', click + idle), battle.choose('p2', `move 1${idle}`)]).toEqual([true, true]);
    expect([foe.hp < foe.maxhp, read > 0]).toEqual([lands, lands]);
  });
});

describe('scenes of a single hit, against the simulator\'s own damage', () => {
  test.each(inBoth([...PAST_IMMUNITY, ...TYPE_AND_ROOM, ...STAGES, ...CATEGORY_AND_BOND]))('$title', scene => {
    const battle = sceneOf(scene, scene.format);
    const [user, foe] = [battle.sides[0].active[0], battle.sides[1].active[0]];
    const [own, game] = [fractionNow(battle, user, foe, scene.move) * foe.maxhp, simDamage(battle, user, foe, scene.move)];
    expect(game).toBeGreaterThan(0);
    expect(Math.abs(own - game) / game, `static ${(own / foe.maxhp).toFixed(3)}, game ${(game / foe.maxhp).toFixed(3)}`).toBeLessThan(0.05);
  });
});

describe('the memo of the damage handlers', () => {
  test.each(VIEWS.filter(view => /9|Champions/.test(view.name)))('$name: one cache over every scene answers like a fresh reading', view => {
    const board = boardOf(view);
    const { battle, seats } = board;
    const samples = sampleMoves(battle);
    const slots = ['Fire Special', 'Normal Physical', 'weak Physical', 'Psychic Special'].map(key => ({ id: samples.get(key)!, pp: 5 }));
    const shared = createMatchupCache('standard');
    const wrong: string[] = [];
    for (const entry of entriesOf(battle)) for (const scene of scenesOf(board)) for (const seat of ['user', 'foe'] as const) {
      board.reset();
      seats.user!.moveSlots = slots as Pokemon['moveSlots'];
      scene.set(board);
      place(board, entry, seat);
      const kept = threatGetter(battle, shared)(seats.user!, seats.foe!);
      damageHooks(battle.dex).answers.clear();
      const fresh = pairThreat(seats.user!, seats.foe!, battle);
      if (JSON.stringify(kept) !== JSON.stringify(fresh)) wrong.push(`${entry.kind} ${entry.id} | ${seat} | ${scene.name}`);
    }
    expect(wrong).toEqual([]);
  });
});

type Fallen = 'nobody' | 'a foe' | 'the ally' | 'a foe and the ally';
const FALLEN: Fallen[] = ['nobody', 'a foe', 'the ally', 'a foe and the ally'];

function fell(body: Pokemon | undefined): void {
  if (body) Object.assign(body, { hp: 0, fainted: true });
}

function leave(fallen: Fallen, ally: Pokemon | undefined, foeAlly: Pokemon | undefined): void {
  if (fallen.startsWith('a foe')) fell(foeAlly);
  if (fallen.endsWith('the ally')) fell(ally);
}

const spreads = (battle: Battle, user: Pokemon, id: string): boolean => {
  const move = battle.dex.getActiveMove(id);
  battle.singleEvent('ModifyMove', move, null, user, null, move, move);
  return move.target === 'allAdjacent' || move.target === 'allAdjacentFoes';
};

describe('a move that hits several Pokémon', () => {
  const SHIFTS = [
    { name: 'plain', terrain: '', species: null },
    { name: 'Psychic Terrain', terrain: 'psychicterrain', species: null },
    { name: 'Terapagos-Stellar', terrain: '', species: 'Terapagos-Stellar' },
  ];

  test.each(VIEWS.filter(view => view.doubles))('$name: every damaging move of the Dex loses what the simulator takes off, by who stands', { timeout: 600_000 }, view => {
    const board = boardOf(view);
    const { battle, seats } = board;
    const { dex } = battle;
    const moves = dex.moves.all().filter(move => inGame(dex, move) && move.category !== 'Status' && !move.isZ && !move.isMax && !move.smartTarget && !move.multihit).map(move => move.id as string);
    const [wrong, seen] = [[] as string[], new Set<string>()];
    let shared = 0;
    for (const { name, terrain, species } of SHIFTS) {
      if (terrain && dex.gen < 7 || species && dex.gen < 9) continue;
      for (const id of moves) {
        const reads = FALLEN.map(fallen => {
          board.reset();
          battle.field.terrain = terrain as never;
          if (species) seats.user!.species = dex.species.get(species);
          leave(fallen, seats.userAlly, seats.foeAlly);
          const spread = spreads(battle, seats.user!, id);
          return { fallen, spread, sim: simDamage(battle, seats.user!, seats.foe!, id), own: singleMoveFraction(seats.user!, seats.foe!, id, battle) * seats.foe!.maxhp };
        });
        const alone = reads.at(-1)!;
        if (!alone.sim || !alone.own) continue;
        for (const { fallen, spread, sim, own } of reads) {
          const [game, engine] = [sim / alone.sim, own / alone.own];
          if (spread) seen.add(id);
          if (spread && game < 0.9) shared += 1;
          if (Math.abs(game - engine) > TOLERANCE * game) wrong.push(`${id} | ${name} | ${fallen} fell | game ${game.toFixed(3)}, static ${engine.toFixed(3)}`);
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(shared).toBeGreaterThan(seen.size);
    expect([...seen]).toEqual(expect.arrayContaining(['earthquake', 'rockslide', ...(dex.gen > 7 && moves.includes('expandingforce') ? ['expandingforce'] : []), ...(moves.includes('terastarstorm') ? ['terastarstorm'] : [])]));
  });

  const BOARDS = [
    { name: 'Doubles OU', format: 'gen9doublesou' }, { name: 'VGC', format: 'gen9vgc2025regi' }, { name: 'Champions VGC', format: 'gen9championsvgc2026regmb' },
  ];
  const doublesBoard = (format: string) => battleOf(format, [splash('Charizard'), splash('Garchomp'), splash('Blissey')], [splash('Venusaur'), splash('Garchomp'), splash('Blissey')]);

  test.each(BOARDS.flatMap(board => [
    { ...board, move: 'heatwave', fallen: 'nobody' as const, share: 0.75 }, { ...board, move: 'heatwave', fallen: 'a foe' as const, share: 1 },
    { ...board, move: 'earthquake', fallen: 'a foe' as const, share: 0.75 }, { ...board, move: 'earthquake', fallen: 'a foe and the ally' as const, share: 1 },
  ]))('$name: $move with $fallen fallen reads $share of the full hit, as the simulator deals it', ({ format, move, fallen, share }) => {
    const battle = doublesBoard(format);
    averageRolls(battle);
    const [[user, ally], [foe, foeAlly]] = battle.sides.map(side => side.active);
    const cache = createMatchupCache('standard');
    user.moveSlots = [{ id: move, pp: 5 }] as Pokemon['moveSlots'];
    const memo = () => { const { physical, special } = threatGetter(battle, cache)(user, foe); return Math.max(physical, special); };
    const before = memo();
    leave(fallen, ally, foeAlly);
    const [own, game] = [singleMoveFraction(user, foe, move, battle), simDamage(battle, user, foe, move) / foe.maxhp];
    expect(Math.abs(own - game) / game, `static ${own.toFixed(3)}, game ${game.toFixed(3)}`).toBeLessThan(0.05);
    expect(memo()).toBe(own);
    leave('a foe and the ally', ally, foeAlly);
    expect(own / singleMoveFraction(user, foe, move, battle)).toBeCloseTo(share, 10);
    expect(before / own).toBeCloseTo(0.75 / share, 10);
  });

  test.each(BOARDS)('$name: a benched body counts the Pokémon that stand once it is in', ({ format }) => {
    const battle = doublesBoard(format);
    const [mine, theirs] = battle.sides;
    const hit = (user: Pokemon, foe: Pokemon) => singleMoveFraction(user, foe, 'earthquake', battle);
    const [bench, foeBench] = [mine.pokemon[2], theirs.pokemon[2]];
    const [shared, sharedIn] = [hit(bench, foeBench), hit(mine.active[0], foeBench)];
    fell(theirs.active[1]);
    expect(hit(bench, foeBench) / shared).toBeCloseTo(1, 10);
    fell(theirs.active[0]);
    expect(hit(mine.active[0], foeBench) / sharedIn).toBeCloseTo(1, 10);
    fell(mine.active[1]);
    expect(hit(mine.active[0], foeBench) / sharedIn).toBeCloseTo(4 / 3, 10);
  });

  test.each([['Scarlet/Violet', 'gen9customgame'], ['Champions', 'gen9championscustomgame']])('singles, %s: Heat Wave and Earthquake read the whole hit', (_name, format) => {
    const battle = battleOf(format, [splash('Charizard'), splash('Garchomp')], [splash('Venusaur'), splash('Garchomp')]);
    averageRolls(battle);
    const [user, foe] = [battle.sides[0].active[0], battle.sides[1].active[0]];
    for (const move of ['heatwave', 'earthquake']) {
      const [own, game] = [singleMoveFraction(user, foe, move, battle) * foe.maxhp, simDamage(battle, user, foe, move)];
      expect(Math.abs(own - game) / game).toBeLessThan(0.05);
    }
  });
});

describe('the static hit is the average of the simulator\'s own damage rolls', () => {
  test.each([{ name: 'gen 1 singles', format: 'gen1customgame', doubles: false }, ...VIEWS])('$name', ({ format, doubles }) => {
    expect(offTheMean(format, doubles)).toEqual([]);
  });
});
