import { describe, expect, test } from 'vitest';
import { State, toID, type Battle, type Pokemon, type PokemonSet } from '@pkmn/sim';
import { koOddsForOptions } from '../src/cell-blend';
import { calcSingleDamageRange } from '../src/damage-calc';
import { moveScore } from '../src/endgame/prover-order';
import { sureStrike } from '../src/endgame/prover-strike';
import { createRootPosition, legalChoices } from '../src/forward-model';
import { loadSimMods } from '../src/forward/sim-mods';
import { boundaryEvent } from '../src/ko-odds';
import { DamageContext } from '../src/score/damage-context';
import { fieldPairCells } from '../src/score/field-pair';
import { firstBlow, firstHit, standingGuard } from '../src/score/first-hit';
import { lastPairRace } from '../src/score/last-pair';
import { matchupTerms } from '../src/score/matchup';
import { singleMoveFraction, threatGetter } from '../src/score/threat';
import { unansweredMons } from '../src/score/unanswered';
import { copyOf, FixedDice } from '../src/sim-ask';
import { inGame } from './dice-sweep-support';
import { createBranchStateFromBattle } from '../src/branch/state';
import { set } from './move-oracle';
import { battleOf, fingerprint } from './power-oracle';

await loadSimMods('gen9championscustomgame');
await loadSimMods('gen9championsvgc2026regmb');

const SP = { hp: 32, atk: 32, def: 0, spa: 2, spd: 0, spe: 0 };
const body = (species: string, moves: string[], extra: Partial<PokemonSet> = {}): PokemonSet => set(species, moves, { evs: SP, level: 50, ...extra });

function plainDice(battle: Battle): void {
  battle.randomizer = damage => damage;
  battle.prng = new FixedDice({ quantile: 0.9999, chance: false });
  (battle as { debugMode: boolean }).debugMode = false;
}

const FORMATS = [
  { name: 'singles', format: 'gen9customgame' }, { name: 'Doubles OU', format: 'gen9doublesou' }, { name: 'VGC', format: 'gen9vgc2025regi' },
  { name: 'Champions OU', format: 'gen9championscustomgame' }, { name: 'Champions VGC', format: 'gen9championsvgc2026regmb' },
];

interface Scene { title: string; holder: PokemonSet; foe: PokemonSet; deals: number; answers: boolean; hp?: number; only?: string }
const regieleki = (move = 'thunderbolt') => body('Regieleki', [move], { item: 'Choice Specs' });
const SCENES: Scene[] = [
  { title: 'Whimsicott keeps its Focus Sash against Specs Regieleki', holder: body('Whimsicott', ['moonblast'], { item: 'Focus Sash' }), foe: regieleki(), deals: 1.1, answers: true },
  { title: 'Whimsicott without a Sash falls', holder: body('Whimsicott', ['moonblast']), foe: regieleki(), deals: 1.1, answers: false },
  { title: 'a scratched Whimsicott has no Sash left', holder: body('Whimsicott', ['moonblast'], { item: 'Focus Sash' }), foe: regieleki(), deals: 1.1, answers: false, hp: 0.95 },
  { title: 'two hits go through a Focus Sash', holder: body('Whimsicott', ['moonblast'], { item: 'Focus Sash' }), foe: body('Dragonite', ['dualwingbeat']), deals: 1.6, answers: false },
  { title: 'Forretress stands on Sturdy', holder: body('Forretress', ['gyroball'], { ability: 'Sturdy' }), foe: body('Volcarona', ['flamethrower']), deals: 2.5, answers: true },
  { title: 'Mold Breaker goes through Sturdy', holder: body('Forretress', ['gyroball'], { ability: 'Sturdy' }), foe: body('Excadrill', ['earthquake'], { ability: 'Mold Breaker' }), deals: 1.2, answers: false },
  { title: 'Dragonite takes half through Multiscale', holder: body('Dragonite', ['dragonclaw'], { ability: 'Multiscale' }), foe: body('Weavile', ['icepunch']), deals: 1.5, answers: true },
  { title: 'half of a hit of 2.4 bars still finishes a Multiscale Dragonite', holder: body('Dragonite', ['dragonclaw'], { ability: 'Multiscale' }), foe: body('Weavile', ['icepunch']), deals: 2.4, answers: false },
  { title: 'Mimikyu hides behind its Disguise', holder: body('Mimikyu', ['playrough'], { ability: 'Disguise' }), foe: body('Kingambit', ['ironhead']), deals: 1.8, answers: true, hp: 0.5 },
  { title: 'a Yache Berry halves one Ice Punch', holder: body('Garchomp', ['earthquake'], { item: 'Yache Berry' }), foe: body('Weavile', ['icepunch']), deals: 1.5, answers: true },
  { title: 'an Air Balloon holds Heatran above one Earthquake', holder: body('Heatran', ['flashcannon'], { item: 'Air Balloon', ability: 'Flame Body' }), foe: body('Garchomp', ['earthquake']), deals: 1.4, answers: true },
  { title: 'False Swipe leaves Gardevoir standing', holder: body('Gardevoir', ['moonblast']), foe: body('Scizor', ['falseswipe']), deals: 1.5, answers: true },
  { title: 'Unnerve holds the Yache Berry back', holder: body('Garchomp', ['earthquake'], { item: 'Yache Berry' }), foe: body('Weavile', ['icepunch'], { ability: 'Unnerve' }), deals: 1.5, answers: false },
];

const lead = (battle: Battle, side: 0 | 1): Pokemon => battle.sides[side].active[0];

function clear(battle: Battle, keep: number): void {
  for (const side of battle.sides) {
    for (const mon of side.pokemon.slice(keep)) Object.assign(mon, { hp: 0, fainted: true });
    side.pokemonLeft = keep;
  }
}

function tune(battle: Battle, holder: Pokemon, foe: Pokemon, deals: number): void {
  const [answer, hit] = [holder, foe].map(mon => mon.moveSlots[0].id);
  holder.storedStats.spe = 100;
  foe.storedStats.spe = 400;
  const now = singleMoveFraction(foe, holder, hit, battle);
  for (const stat of ['atk', 'spa'] as const) foe.storedStats[stat] = Math.round(foe.storedStats[stat] * deals / now);
  foe.hp = Math.max(1, Math.min(foe.maxhp, Math.floor(0.8 * singleMoveFraction(holder, foe, answer, battle) * foe.maxhp)));
}

function lastPair(format: string, { holder, foe, deals, hp = 1 }: Scene): Battle {
  const spare = [1, 2, 3].map(() => body('Blissey', ['softboiled']));
  const battle = battleOf(format, [holder, ...spare], [foe, ...spare]);
  clear(battle, 1);
  plainDice(battle);
  tune(battle, lead(battle, 0), lead(battle, 1), deals);
  lead(battle, 0).hp = Math.floor(hp * lead(battle, 0).maxhp);
  return battle;
}

describe.each(FORMATS)('the last pair, $name', ({ format }) => {
  test.each(SCENES)('$title', scene => {
    const battle = lastPair(format, scene);
    const race = lastPairRace(battle);
    battle.prng = new FixedDice({ quantile: 0.5, likely: true });
    for (let turn = 0; turn < 6 && !battle.ended; turn++) battle.makeChoices();
    expect(lead(battle, 0).hp > 0, 'the duel').toBe(scene.answers);
    expect(race?.winner, 'the race').toBe(scene.answers ? 0 : 1);
  });
});

describe.each(FORMATS)('the matchup of a benched holder, $name', ({ format }) => {
  const boardWith = (holder: PokemonSet, hazard: string): Battle => {
    const spare = [1, 2].map(() => body('Blissey', ['softboiled']));
    const battle = battleOf(format, [...spare, holder, ...spare.slice(1)], [regieleki(), ...spare, ...spare.slice(1)]);
    const bench = battle.sides[0].pokemon[2];
    tune(battle, bench, lead(battle, 1), 1.1);
    battle.sides.forEach((side, index) => side.pokemon.forEach((mon, at) => { if (at !== (index ? 0 : 2)) Object.assign(mon, { hp: 0, fainted: true }); }));
    if (hazard) battle.sides[0].addSideCondition(hazard, lead(battle, 1));
    return battle;
  };
  const matchup = (holder: PokemonSet, hazard: string): number => matchupTerms(boardWith(holder, hazard)).matchup;

  test('Stealth Rock breaks a Focus Sash on entry, and only then the foe wins the pair', () => {
    const holder = body('Whimsicott', ['moonblast'], { item: 'Focus Sash' });
    expect(matchup(holder, '')).toBe(1);
    expect(matchup(holder, 'stealthrock')).toBeLessThan(0);
  });

  test.each(['stickyweb', 'toxicspikes'])('%s costs no HP on entry, so the Focus Sash stands: the holder wins the pair and goes unanswered', hazard => {
    const holder = body('Whimsicott', ['moonblast'], { item: 'Focus Sash' });
    expect(matchup(holder, hazard)).toBeGreaterThan(0.9);
    expect(unansweredMons(boardWith(holder, hazard)).p1).toEqual(['Whimsicott']);
  });

  test('a Disguise stands after Stealth Rock', () => {
    const holder = body('Mimikyu', ['playrough'], { ability: 'Disguise' });
    expect(matchup(holder, 'stealthrock')).toBeGreaterThan(0.8);
  });
});

const VIEWS = [
  ...[9, 8, 7, 6, 5, 4, 3, 2].map(gen => ({ name: `gen ${gen} singles`, format: `gen${gen}customgame` })),
  { name: 'Champions singles', format: 'gen9championscustomgame' },
  { name: 'Doubles OU', format: 'gen9doublesou' }, { name: 'VGC', format: 'gen9vgc2025regi' },
  { name: 'Champions VGC', format: 'gen9championsvgc2026regmb' },
];

type Seat = 'user' | 'foe';
interface Entry { kind: 'ability' | 'item'; id: string; seat: Seat; species: string }
interface Way { name: string; move?: string; user?: string; userItem?: string; foe?(mon: Pokemon, battle: Battle): void; hp?: number }

const PLAIN = 'Snorlax';
const BAR = 48_000;

interface Board { battle: Battle; user: Pokemon; foe: Pokemon }

function boardOf(format: string): Board {
  const team = Array.from({ length: 4 }, () => body(PLAIN, ['splash']));
  const battle = battleOf(format, team, team);
  const [user, foe] = [lead(battle, 0), lead(battle, 1)];
  for (const mon of [user, foe]) mon.formeChange = forme => { mon.species = battle.dex.species.get(forme as string); return true; };
  return { battle, user, foe };
}

const giveAbility = (battle: Battle, mon: Pokemon, id: string): void => void Object.assign(mon, { ability: id, baseAbility: id, abilityState: battle.initEffectState({ id, target: mon }) });
const giveItem = (battle: Battle, mon: Pokemon, id: string): void => void Object.assign(mon, { item: id, itemState: battle.initEffectState({ id, target: mon }), usedItemThisTurn: false });

type DexMove = ReturnType<Battle['dex']['moves']['get']>;

const typeOf = (battle: Battle, move: DexMove): string => {
  const { dex } = battle;
  return dex.types.names().find(type => dex.getImmunity(move.type, [type]) && dex.getEffectiveness(move.type, [type]) > 0) ?? 'Normal';
};

function bare({ battle, user, foe }: Board, entry: Entry, move: DexMove, maxhp: number): void {
  const { dex } = battle;
  const stats = battle.gen < 3 ? { atk: 240, def: 60, spa: 240, spd: 60, spe: 100 } : { atk: 800, def: 200, spa: 800, spd: 200, spe: 100 };
  for (const [seat, mon] of [['user', user], ['foe', foe]] as const) {
    const species = dex.species.get(seat === entry.seat ? entry.species : PLAIN);
    Object.assign(mon, {
      species, baseSpecies: species, types: seat === 'foe' ? [typeOf(battle, move)] : ['Bird'], maxhp, baseMaxhp: maxhp, hp: maxhp, status: '', fainted: false, faintQueued: false, isActive: true, transformed: false,
      volatiles: {}, storedStats: { ...stats }, boosts: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0, accuracy: 0, evasion: 0 }, formeRegression: false,
    });
    giveAbility(battle, mon, 'noability');
    giveItem(battle, mon, '');
  }
  Object.assign(battle.field, { weather: '', terrain: '', pseudoWeather: {} });
  battle.faintQueue.length = 0;
  for (const side of battle.sides) side.pokemonLeft = side.pokemon.length;
}

function setUp(board: Board, entry: Entry, way: Way, move: DexMove, maxhp: number): void {
  bare(board, entry, move, maxhp);
  const { battle, user, foe } = board;
  const holder = entry.seat === 'user' ? user : foe;
  if (entry.kind === 'ability') giveAbility(battle, holder, entry.id);
  else giveItem(battle, holder, entry.id);
  if (way.user) giveAbility(battle, user, way.user);
  if (way.user) battle.singleEvent('Start', user.getAbility(), user.abilityState, user);
  way.foe?.(foe, battle);
  if (way.hp) foe.hp = Math.floor(way.hp * maxhp);
}

function strike({ battle, user, foe }: Board, moveId: string): number {
  const move = battle.dex.getActiveMove(moveId);
  Object.assign(move, { accuracy: true, multiaccuracy: false, willCrit: false, secondaries: null, secondary: null, hit: 0 });
  const before = foe.hp;
  plainDice(battle);
  battle.actions.useMove(move, user, { target: foe });
  battle.eachEvent('Update');
  battle.clearActiveMove();
  battle.log.length = 0;
  battle.sentLogPos = 0;
  return before - foe.hp;
}

function strikeAgain(board: Board, way: Way, moveId: string): number {
  for (const mon of [board.user, board.foe]) {
    Object.assign(mon, { volatiles: {}, status: '', boosts: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0, accuracy: 0, evasion: 0 } });
    mon.hp = Math.floor(0.9 * mon.maxhp);
  }
  Object.assign(board.battle.field, { weather: '', terrain: '', pseudoWeather: {} });
  way.foe?.(board.foe, board.battle);
  return strike(board, moveId);
}

const SPECIAL_RULES = ['basePowerCallback', 'damageCallback', 'damage', 'ohko', 'smartTarget', 'self', 'recoil', 'drain', 'selfSwitch', 'forceSwitch', 'priority', 'breaksProtect', 'volatileStatus',
  'stallingMove', 'condition', 'realMove', 'isZ', 'isMax'] as const;
const SPECIAL_FLAGS = ['charge', 'recharge', 'futuremove'] as const;

const isPlain = (move: DexMove): boolean => move.category !== 'Status' && move.basePower >= 30 && (move.target === 'normal' || move.target === 'any') && move.id !== 'hiddenpower' &&
  !SPECIAL_RULES.some(rule => move[rule]) && !SPECIAL_FLAGS.some(flag => move.flags[flag]) && !Object.keys(move).some(key => key.startsWith('on'));

function movesOf({ dex }: Battle): Map<string, string> {
  const plain = dex.moves.all().filter(move => inGame(dex, move) && isPlain(move)).sort((a, b) => Object.keys(a.flags).length - Object.keys(b.flags).length);
  const kept = new Map<string, string>();
  for (const move of plain) {
    const several = move.multihit ? (move.multihit === 2 ? 'twice ' : null) : '';
    if (several === null) continue;
    for (const key of [`${several}${move.type}`, `${several}${move.category}`]) if (!kept.has(key)) kept.set(key, move.id);
  }
  return kept;
}

const sourceOf = ({ dex }: Battle, { kind, id }: Entry): string =>
  Object.values(kind === 'ability' ? dex.abilities.get(id) : dex.items.get(id)).filter(value => typeof value === 'function').map(String).join();

function entriesOf(battle: Battle): Entry[] {
  const { dex } = battle;
  const owner = (id: string) => dex.species.all().find(species => species.exists && species.gen <= dex.gen && !/Totem$/.test(species.forme) && Object.values(species.abilities).some(name => toID(name) === id))?.name ?? PLAIN;
  const abilities = battle.gen > 2 ? dex.abilities.all().filter(entry => inGame(dex, entry)).map(({ id }) => ({ kind: 'ability' as const, id: id as string, species: owner(id) })) : [];
  const items = dex.items.all().filter(entry => inGame(dex, entry)).map(({ id }) => ({ kind: 'item' as const, id: id as string, species: PLAIN }));
  return [...abilities, ...items].flatMap(entry => (['user', 'foe'] as const).map(seat => ({ ...entry, seat })));
}

interface Found { wrong: string[]; spoke: Set<string>; plays: number }

function compare(board: Board, entry: Entry, way: Way, moveId: string, found: Found): void {
  const { battle, user, foe } = board;
  const move = battle.dex.moves.get(moveId);
  const name = `${entry.kind} ${entry.id} | ${entry.seat} | ${way.name} | ${moveId}`;
  setUp(board, entry, way, move, BAR);
  const [taken, steady] = [strike(board, moveId), strikeAgain(board, way, moveId)];
  setUp(board, entry, way, move, BAR);
  const live = fingerprint(battle, [user, foe], moveId);
  const first = firstHit(new DamageContext(battle), user, foe, moveId, way.hp ?? 1);
  expect(fingerprint(battle, [user, foe], moveId), name).toBe(live);
  if (steady <= 0) return;
  const blow = firstBlow(steady / BAR, 1, first) * BAR;
  found.plays += 1;
  if (Math.abs(taken / steady - 1) > 0.02) found.spoke.add(entry.id);
  if (Math.abs(blow - taken) > 0.03 * Math.max(taken, steady)) found.wrong.push(`${name} | first over steady: game ${(taken / steady).toFixed(3)}, clocks ${(blow / steady).toFixed(3)}`);
  const small = Math.floor(steady / 6);
  setUp(board, entry, way, move, small);
  strike(board, moveId);
  const stood = foe.hp > 0;
  const left = way.hp ?? 1;
  const stands = firstBlow(6, left, first) < left;
  if (stood) found.spoke.add(entry.id);
  if (stood !== stands) found.wrong.push(`${name} | a lethal hit: game ${stood ? 'stands' : 'falls'}, clocks ${stands ? 'stands' : 'falls'}`);
}

const WAYS: Way[] = [
  { name: 'below full HP', hp: 0.75 }, { name: 'a Mold Breaker', user: 'moldbreaker' }, { name: 'Unnerve', user: 'unnerve' }, { name: 'Parental Bond', user: 'parentalbond' },
  { name: 'under Gastro Acid', foe: (mon, battle) => { mon.volatiles['gastroacid'] = battle.initEffectState({ id: 'gastroacid', target: mon }); } },
  { name: 'under Embargo', foe: (mon, battle) => { mon.volatiles['embargo'] = battle.initEffectState({ id: 'embargo', target: mon }); } },
  { name: 'transformed', foe: mon => { mon.transformed = true; } },
  { name: 'with Ripen', foe: (mon, battle) => { if (mon.ability === 'noability') giveAbility(battle, mon, 'ripen'); } },
];

const UNREAD: Record<string, string> = {
  colorchange: 'the hit changes the type every later one meets', enigmaberry: 'a heal, which the clocks take from moves alone',
};
const SINCE: Record<string, number> = { colorchange: 3, disguise: 7, enigmaberry: 4, focussash: 4, iceface: 8, multiscale: 5, shadowshield: 7, sturdy: 5, terashell: 9 };

function onceIn({ dex }: Battle): string[] {
  const spent = dex.items.all().filter(item => inGame(dex, item) && (item.isGem || item.isBerry && 'onSourceModifyDamage' in item)).map(item => item.id as string);
  const named = Object.keys(SINCE).filter(id => SINCE[id] <= dex.gen && [dex.abilities, dex.items].some(table => inGame(dex, table.get(id))));
  return [...spent, ...named].sort();
}

describe('the first hit of the Dex, against the simulator', { timeout: 600_000 }, () => {
  test.each(VIEWS)('$name: every ability and item on both seats', ({ format }) => {
    const board = boardOf(format);
    const { battle } = board;
    const { dex } = battle;
    const moves = movesOf(battle);
    const kinds = (entry: Entry, more: string[] = []): string[] => {
      const types = [...sourceOf(battle, entry).matchAll(/['"](\w+)['"]/g)].map(([, word]) => word).filter(word => dex.types.names().includes(word));
      return [...new Set([...types.slice(0, 1), 'Physical', 'Special', ...more])].map(key => moves.get(key)!).filter(Boolean);
    };
    const found: Found = { wrong: [], spoke: new Set(), plays: 0 };
    const known = battle.gameType === 'doubles' ? onceIn(battle) : null;
    const entries = entriesOf(battle).filter(({ id }) => !known || known.includes(id));
    for (const entry of entries) for (const move of kinds(entry)) compare(board, entry, { name: 'plain' }, move, found);
    for (const entry of entries.filter(({ id }) => found.spoke.has(id))) {
      const ways = WAYS.filter(({ user, name }) => (!user || inGame(dex, dex.abilities.get(user))) && (name !== 'with Ripen' || inGame(dex, dex.abilities.get('ripen'))) && (name !== 'under Embargo' || battle.gen > 3));
      for (const way of ways) for (const move of kinds(entry)) compare(board, entry, way, move, found);
      const twice = [...kinds(entry).map(id => `twice ${dex.moves.get(id).type}`), 'twice Physical', 'twice Special'].map(key => moves.get(key)).filter(move => move !== undefined);
      for (const move of new Set(twice)) compare(board, entry, { name: 'two hits' }, move, found);
    }
    const unread = (line: string) => line.split(' ')[1] in UNREAD;
    expect(found.wrong.filter(line => !unread(line))).toEqual([]);
    expect([...found.spoke].sort()).toEqual(onceIn(battle));
    expect(found.plays).toBeGreaterThan(200);
  });

  test.each(FORMATS)('an Air Balloon stops every Ground move until another hit takes it, $name', ({ format }) => {
    const board = () => battleOf(format, [body('Garchomp', ['earthquake', 'dragonclaw']), body('Blissey', ['splash'])], [body('Heatran', ['splash'], { item: 'Air Balloon' }), body('Blissey', ['splash'])]);
    const battle = board();
    const [user, foe] = [lead(battle, 0), lead(battle, 1)];
    const doubles = battle.gameType === 'doubles';
    const read = (id: string) => { const first = firstHit(new DamageContext(battle), user, foe, id, 1); return [firstBlow(1, 1, first), singleMoveFraction(user, foe, id, battle) > 0]; };
    expect([read('earthquake'), read('dragonclaw')]).toEqual([[0, true], [1, true]]);
    const taken = ['move 1', doubles ? 'move 2 1' : 'move 2', 'move 1'].map(click => {
      battle.prng = new FixedDice({ likely: true });
      const before = foe.hp;
      battle.choose('p1', doubles ? `${click}, move 1` : click);
      battle.choose('p2', doubles ? 'move 1, move 1' : 'move 1');
      return before > foe.hp;
    });
    expect([taken, foe.item, read('earthquake')]).toEqual([[false, true, true], '', [1, true]]);
  });

  test.each(FORMATS)('a foe opens with another move against an Air Balloon: it takes a hurt Heatran first and a healthy one a turn later, $name', ({ format }) => {
    const spare = [1, 2, 3].map(() => body('Blissey', ['softboiled']));
    const duel = (hp: number) => {
      const battle = battleOf(format, [body('Heatran', ['flashcannon'], { item: 'Air Balloon', ability: 'Flame Body' }), ...spare], [body('Garchomp', ['earthquake', 'dragonclaw'], { evs: { ...SP, spe: 32 } }), ...spare]);
      clear(battle, 1);
      const [holder, foe] = [lead(battle, 0), lead(battle, 1)];
      holder.hp = Math.floor(holder.maxhp * hp);
      foe.hp = Math.floor(foe.maxhp * 0.7 * singleMoveFraction(holder, foe, 'flashcannon', battle));
      const won = [['move 2'], ['move 2', 'move 1']].some(clicks => {
        const copy = copyOf(battle);
        copy.prng = new FixedDice({ likely: true });
        for (const click of clicks) if (!copy.ended) copy.makeChoices('default', battle.gameType === 'doubles' ? `${click} 1`.replace('move 1 1', 'move 1') + ', pass' : click);
        return copy.sides[0].active[0].hp <= 0;
      });
      return [lastPairRace(battle)?.winner, won];
    };
    expect([duel(0.1), duel(1)]).toEqual([[1, true], [0, false]]);
  });

  test.each(['gen9customgame', 'gen9doublesou'])('Tera Shell keeps its cut where Tar Shot adds a weakness, %s', format => {
    const board = boardOf(format);
    const found: Found = { wrong: [], spoke: new Set(), plays: 0 };
    const tarred: Way = { name: 'with Tar Shot', foe: (mon, battle) => { mon.volatiles['tarshot'] = battle.initEffectState({ id: 'tarshot', target: mon }); } };
    compare(board, { kind: 'ability', id: 'terashell', seat: 'foe', species: 'Terapagos-Terastal' }, tarred, movesOf(board.battle).get('Fire')!, found);
    expect([found.wrong, [...found.spoke], found.plays]).toEqual([[], ['terashell'], 1]);
  });
});

function swipeBoard(format: string, moves = ['falseswipe'], foeMoves = ['calmmind']): Battle {
  const spare = [1, 2, 3].map(() => body('Blissey', ['softboiled']));
  const battle = battleOf(format, [body('Scizor', moves), ...spare], [body('Gardevoir', foeMoves), ...spare]);
  clear(battle, 1);
  plainDice(battle);
  lead(battle, 1).hp = Math.floor(0.37 * lead(battle, 1).maxhp);
  lead(battle, 0).storedStats.atk = 900;
  return battle;
}

describe.each(FORMATS)('a move that never takes the last HP, $name', ({ format }) => {
  const doubles = () => swipeBoard(format).gameType === 'doubles';
  const click = () => (doubles() ? 'move falseswipe 1, pass' : 'move falseswipe');

  test('no knockout is read: no odds, no race won, no bench swept', () => {
    const battle = swipeBoard(format);
    const [user, foe] = [lead(battle, 0), lead(battle, 1)];
    expect(koOddsForOptions(battle, 'p1', [click()])).toEqual([null]);
    expect(boundaryEvent(battle, user, foe, 'falseswipe')).toMatchObject({ killFraction: 0, pKill: 0, normalKillRolls: 0, critKillRolls: 0 });
    expect(lastPairRace(battle)).toBeNull();
    expect(unansweredMons(battle).p1).toEqual([]);
    expect(matchupTerms(battle).matchup).toBe(0);
  });

  test('a weaker move that finishes wins the race in one turn', () => {
    const battle = swipeBoard(format, ['falseswipe', 'peck'], ['moonblast']);
    const [user, foe] = [lead(battle, 0), lead(battle, 1)];
    foe.storedStats.spe = 999;
    user.storedStats.atk = 2000;
    foe.storedStats.spa = Math.round(foe.storedStats.spa * 0.7 / singleMoveFraction(foe, user, 'moonblast', battle));
    expect(singleMoveFraction(user, foe, 'peck', battle)).toBeGreaterThan(foe.hp / foe.maxhp);
    expect(singleMoveFraction(user, foe, 'peck', battle)).toBeLessThan(singleMoveFraction(user, foe, 'falseswipe', battle));
    expect(lastPairRace(battle)?.winner).toBe(0);
  });

  test('a burn takes the last HP, so the race is still won', () => {
    const battle = swipeBoard(format);
    lead(battle, 1).status = 'brn' as never;
    expect(lastPairRace(battle)?.winner).toBe(0);
  });

  test('the damage preview names no knockout and no roll reaches the HP left', () => {
    const battle = swipeBoard(format);
    lead(battle, 1).hp = 9;
    const state = createBranchStateFromBattle(battle, [], {});
    const [mine, theirs] = [state.p1ActiveSlots[0]!, state.p2ActiveSlots[0]!];
    const move = { name: 'False Swipe', id: 'falseswipe', type: 'Normal', category: 'Physical', basePower: 40, targetType: 'normal' };
    const result = calcSingleDamageRange(mine, theirs, move as never, { gen: battle.gen, gameType: doubles() ? 'Doubles' : 'Singles', rolls: true });
    expect([result.koChance, Math.max(...result.rolls!.damage)]).toEqual(['', theirs.hp - 1]);
  });

  test('the prover ranks it below a move that kills and takes it for no sure strike', () => {
    const battle = swipeBoard(format, ['falseswipe', 'xscissor']);
    const [user, foe] = [lead(battle, 0), lead(battle, 1)];
    const moves = ['falseswipe', 'xscissor'];
    expect(moveScore(battle, user, foe, 'falseswipe', moves)).toBeLessThan(moveScore(battle, user, foe, 'xscissor', moves));
    const position = createRootPosition(JSON.stringify(State.serializeBattle(swipeBoard(format))));
    expect(sureStrike(position, 'p1', legalChoices(position, 'p1', { tera: false }), false)).toBeNull();
  });
});

test.each(['gen9doublesou', 'gen9vgc2025regi', 'gen9championsvgc2026regmb'])('two such hits on one body do not add up to a knockout, %s', format => {
  const team = [body('Scizor', ['falseswipe']), body('Gallade', ['falseswipe'])];
  const battle = battleOf(format, team, [body('Gardevoir', ['calmmind']), body('Blissey', ['softboiled'])]);
  const foe = battle.sides[1].active[0];
  foe.hp = Math.floor(0.05 * foe.maxhp);
  expect(fieldPairCells(0, battle, threatGetter(battle)).focus).toBe(0);
});

describe('every move that holds back, against the simulator', () => {
  const TARGETS: { name: string; entry: Entry; user?: string; since: number; takes: 'all but one' | 'the shield' }[] = [
    { name: 'a plain target', entry: { kind: 'item', id: '', seat: 'foe', species: PLAIN }, since: 1, takes: 'all but one' },
    { name: 'a Focus Sash', entry: { kind: 'item', id: 'focussash', seat: 'foe', species: PLAIN }, since: 4, takes: 'all but one' },
    { name: 'Sturdy', entry: { kind: 'ability', id: 'sturdy', seat: 'foe', species: PLAIN }, since: 5, takes: 'all but one' },
    { name: 'a Disguise', entry: { kind: 'ability', id: 'disguise', seat: 'foe', species: 'Mimikyu' }, since: 7, takes: 'the shield' },
    { name: 'Parental Bond', entry: { kind: 'ability', id: 'parentalbond', seat: 'user', species: PLAIN }, since: 6, takes: 'all but one' },
    { name: 'a Mold Breaker', entry: { kind: 'item', id: '', seat: 'foe', species: PLAIN }, user: 'moldbreaker', since: 4, takes: 'all but one' },
  ];
  const HP = 40;

  test.each(VIEWS)('$name', ({ format }) => {
    const board = boardOf(format);
    const { battle, user, foe } = board;
    const { dex } = battle;
    const moves = dex.moves.all().filter(move => inGame(dex, move) && 'onDamage' in move);
    const wrong: string[] = [];
    for (const move of moves) {
      for (const target of TARGETS.filter(({ since }) => battle.gen >= since)) {
        for (const hp of [HP, HP / 2, 1]) {
          const name = `${move.id} | ${target.name} | ${hp} HP`;
          const way: Way = { name: target.name, user: target.user };
          const ready = () => {
            setUp(board, target.entry, way, move, HP);
            foe.hp = hp;
          };
          ready();
          const taken = strike(board, move.id);
          ready();
          const blow = firstBlow(6, hp / HP, firstHit(new DamageContext(battle), user, foe, move.id, hp / HP)) * HP;
          const odds = boundaryEvent(battle, user, foe, move.id);
          const want = target.takes === 'the shield' ? Math.min(hp, Math.round(blow)) : hp - 1;
          if (taken !== want || Math.min(hp, Math.round(blow)) !== want) wrong.push(`${name}: game ${taken}, clocks ${blow}, want ${want}`);
          if (!standingGuard(battle, user, foe, move)) wrong.push(`${name}: no guard`);
          if (odds && (odds.killFraction || odds.pKill)) wrong.push(`${name}: kill odds ${odds.killFraction}`);
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(moves.map(move => move.id)).toEqual(expect.arrayContaining(['falseswipe']));
  });
});
