import { describe, expect, test } from 'vitest';
import { toID, type ActiveMove, type Battle, type Pokemon, type PokemonSet } from '@pkmn/sim';
import { loadSimMods } from '../src/forward/sim-mods';
import { damageHooks } from '../src/score/damage-hooks';
import { createMatchupCache, pairThreat, singleMoveFraction, threatGetter } from '../src/score/threat';
import { FixedDice } from '../src/sim-ask';
import { inGame } from './dice-sweep-support';
import { set } from './move-oracle';
import { battleOf, fingerprint } from './power-oracle';

await loadSimMods('gen9championscustomgame');

const HOOK = /^on(Any|Ally|Foe|Source)?(BasePower|Modify(Atk|SpA|Def|SpD|Damage(Phase[12])?)|WeatherModifyDamage)$/;

const SINCE: Record<string, number> = { gem: 5, dynamax: 8, rolloutstorage: 2 };

const VIEWS = [
  ...[9, 8, 7, 6, 5, 4, 3, 2].map(gen => ({ name: `gen ${gen} singles`, format: `gen${gen}customgame`, doubles: false })),
  { name: 'Champions singles', format: 'gen9championscustomgame', doubles: false },
  ...[9, 8, 7, 6, 5, 4, 3].map(gen => ({ name: `gen ${gen} doubles`, format: `gen${gen}doublescustomgame`, doubles: true })),
  { name: 'Champions doubles', format: 'gen9championsdoublescustomgame', doubles: true },
  { name: 'Champions Reg M-B doubles', format: 'gen9championsvgc2026regmb', doubles: true },
];
type View = (typeof VIEWS)[number];

type Kind = 'ability' | 'item' | 'volatile' | 'weather' | 'terrain' | 'pseudoWeather';
interface Entry { kind: Kind; id: string; users: string[] }
type Seat = 'user' | 'foe' | 'userAlly' | 'foeAlly';

const ownersOf = (dex: Battle['dex'], ability: string): string[] =>
  dex.species.all().filter(species => species.exists && Object.values(species.abilities).some(name => toID(name) === ability)).slice(0, 1).map(species => species.name);

function entriesOf(battle: Battle): Entry[] {
  const { dex } = battle;
  const hooked = (effect: object): boolean => Object.entries(effect).some(([key, value]) => HOOK.test(key) && typeof value === 'function');
  const played = (id: string): boolean => [dex.moves, dex.abilities, dex.items].some(table => inGame(dex, table.get(id))) || SINCE[id] <= dex.gen;
  const kindOf = (id: string): Kind | null => {
    const effect = dex.conditions.get(id);
    const move = dex.moves.get(id);
    // Beat Up's condition reads the party its own move carries.
    if (!played(id) || id === 'beatup') return null;
    if (effect.effectType === 'Weather') return 'weather';
    if (effect.effectType === 'Terrain' || move.terrain) return 'terrain';
    if (move.exists && move.pseudoWeather) return 'pseudoWeather';
    return move.exists && move.sideCondition ? null : 'volatile';
  };
  const named = (list: readonly { id: string; condition?: object }[]) => list.filter(entry => entry.condition).map(entry => entry.id);
  const [abilities, items, moves] = [dex.abilities.all(), dex.items.all(), dex.moves.all()].map(list => list.filter(entry => inGame(dex, entry)));
  const conditions = [...new Set([...Object.keys(dex.data.Conditions), ...named(abilities), ...named(items), ...named(moves)])];
  return [
    ...abilities.filter(hooked).map(({ id }): Entry => ({ kind: 'ability', id, users: ownersOf(dex, id) })),
    ...items.filter(item => hooked(item) || (item as { isGem?: boolean }).isGem).map((item): Entry => ({ kind: 'item', id: item.id, users: (item as { itemUser?: string[] }).itemUser ?? [] })),
    ...conditions.filter(id => hooked(dex.conditions.get(id))).flatMap((id): Entry[] => {
      const kind = kindOf(id);
      return kind ? [{ kind, id, users: [] }] : [];
    }),
  ];
}

type DexMove = ReturnType<Battle['dex']['moves']['get']>;

function sampleMoves(battle: Battle): Map<string, string> {
  const { dex } = battle;
  const noise = (move: DexMove) => Object.keys(move.flags).filter(flag => !['protect', 'mirror', 'metronome'].includes(flag)).length + (move.secondaries ? 1 : 0);
  const plain = dex.moves.all().filter(move => inGame(dex, move) && move.category !== 'Status' && !move.isZ && !move.isMax && move.basePower > 0 &&
    !move.basePowerCallback && !move.onBasePower && !move.damageCallback && !move.damage && !move.multihit && !move.willCrit && !move.ohko &&
    !move.onModifyType && !move.onEffectiveness && !move.selfdestruct && !move.condition && move.id !== 'hiddenpower')
    .sort((a, b) => noise(a) - noise(b) || b.basePower - a.basePower);
  const kept = new Map<string, string>();
  const keep = (key: string, id: string) => { if (!kept.has(key)) kept.set(key, id); };
  for (const move of plain) {
    if (move.basePower > 60) keep(`${move.type} ${move.category}`, move.id);
    if (move.basePower <= 60) keep(`weak ${move.category}`, move.id);
    for (const flag of Object.keys(move.flags)) keep(flag, move.id);
    if (move.secondaries) keep('secondaries', move.id);
    if (move.recoil) keep('recoil', move.id);
    if (move.hasCrashDamage) keep('hasCrashDamage', move.id);
    if (move.overrideDefensiveStat) keep('overrideDefensiveStat', move.id);
    keep(move.id, move.id);
  }
  return kept;
}

function sourceOf({ dex }: Battle, { kind, id }: Entry): string {
  const effect = kind === 'ability' ? dex.abilities.get(id) : kind === 'item' ? dex.items.get(id) : dex.conditions.get(id);
  return Object.values(effect).filter(value => typeof value === 'function').map(String).join();
}

function movesFor(battle: Battle, entry: Entry, samples: ReadonlyMap<string, string>): string[] {
  const words = [...sourceOf(battle, entry).matchAll(/['".](\w+)\b/g)].map(([, word]) => word);
  const keys = words.flatMap(word => [word, `${word} Physical`, `${word} Special`]);
  return [...new Set(['Normal Physical', 'Psychic Special', 'weak Physical', 'weak Special', ...keys].map(key => samples.get(key)).filter(move => move !== undefined))];
}

interface Board { battle: Battle; seats: Record<Seat, Pokemon | undefined>; reset(): void }

function topRolls(battle: Battle): void {
  battle.randomizer = damage => damage;
  battle.prng = new FixedDice({ quantile: 0.9999, chance: false });
  (battle as { debugMode: boolean }).debugMode = false;
}

function boardOf(view: View): Board {
  const count = view.doubles ? 2 : 1;
  const team = Array.from({ length: Math.max(count, 4) }, () => set('Snorlax', ['splash'], { evs: { hp: 32, atk: 32, def: 0, spa: 0, spd: 0, spe: 0 } }));
  const battle = battleOf(view.format, team, team);
  const [p1, p2] = battle.sides;
  const seats = { user: p1.active[0], foe: p2.active[0], userAlly: p1.active[1], foeAlly: p2.active[1] };
  const bodies = [...p1.active, ...p2.active];
  const plain = { species: bodies[0].species, baseSpecies: bodies[0].baseSpecies };
  topRolls(battle);
  // Gen 2 rolls a stat over above 1023.
  const stats = battle.gen > 2 ? { atk: 800, def: 200, spa: 800, spd: 200, spe: 100 } : { atk: 240, def: 60, spa: 240, spd: 60, spe: 100 };
  const reset = () => {
    for (const body of bodies) {
      Object.assign(body, plain, {
        ability: 'noability', abilityState: battle.initEffectState({ id: 'noability', target: body }), item: '', itemState: battle.initEffectState({ id: '' }),
        volatiles: {}, status: '', gender: 'M', types: ['???'], level: 100, maxhp: 99999, hp: 90000, storedStats: { ...stats },
        fainted: false, transformed: false, activeTurns: 2,
      });
    }
    Object.assign(battle.field, { weather: '', terrain: '', pseudoWeather: {} });
  };
  reset();
  return { battle, seats, reset };
}

const STATES: Record<string, object> = {
  supremeoverlord: { fallen: 3 }, slowstart: { counter: 3 }, metronome: { numConsecutive: 2 }, helpinghand: { multiplier: 1.5 }, ripen: { berryWeaken: true },
};
const BEST_STATS = ['atk', 'def', 'spa', 'spd'];

function place({ battle, seats }: Board, { kind, id }: Entry, seat: Seat, state: object = STATES[id] ?? {}): void {
  const body = seats[seat]!;
  const { field } = battle;
  if (kind === 'ability') Object.assign(body, { ability: id, abilityState: battle.initEffectState({ id, target: body, ...state }) });
  else if (kind === 'item') Object.assign(body, { item: id, itemState: battle.initEffectState({ id, target: body, ...state }) });
  else if (kind === 'volatile') {
    body.volatiles[id] = battle.initEffectState({ id, target: body, ...state });
    if (battle.dex.abilities.get(id).exists) Object.assign(body, { ability: id, abilityState: battle.initEffectState({ id, target: body }) });
  }
  else if (kind === 'weather') Object.assign(field, { weather: id, weatherState: battle.initEffectState({ id }) });
  else if (kind === 'terrain') Object.assign(field, { terrain: id, terrainState: battle.initEffectState({ id }) });
  else field.pseudoWeather[id] = battle.initEffectState({ id });
}

function simDamage(battle: Battle, user: Pokemon, foe: Pokemon, moveId: string): number {
  const move: ActiveMove = battle.dex.getActiveMove(moveId);
  const kept = [user, foe].map(body => ({ body, item: body.item, itemState: body.itemState, volatiles: { ...body.volatiles }, hp: body.hp, ability: { ...body.abilityState } }));
  battle.setActiveMove(move, user, foe);
  battle.singleEvent('ModifyType', move, null, user, foe, move, move);
  battle.singleEvent('ModifyMove', move, null, user, foe, move, move);
  battle.runEvent('ModifyType', user, foe, move, move);
  battle.runEvent('ModifyMove', user, foe, move, move);
  battle.runEvent('TryPrimaryHit', foe, user, move);
  move.spreadHit = move.target.startsWith('allAdjacent') && user.getMoveTargets(move, foe).targets.length > 1;
  move.willCrit = false;
  const damage = battle.actions.getDamage(user, foe, move, true);
  battle.clearActiveMove();
  for (const { body, ability, ...rest } of kept) {
    Object.assign(body, rest);
    Object.assign(body.abilityState, ability);
  }
  battle.log.length = 0;
  battle.sentLogPos = 0;
  return typeof damage === 'number' ? damage : 0;
}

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
    topRolls(battle);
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
    topRolls(battle);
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
    topRolls(battle);
    const [user, foe] = [battle.sides[0].active[0], battle.sides[1].active[0]];
    for (const move of ['heatwave', 'earthquake']) {
      const [own, game] = [singleMoveFraction(user, foe, move, battle) * foe.maxhp, simDamage(battle, user, foe, move)];
      expect(Math.abs(own - game) / game).toBeLessThan(0.05);
    }
  });
});
