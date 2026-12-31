import './champions-mod';
import { describe, expect, test } from 'vitest';
import { TeamValidator, type PokemonSet } from '@pkmn/sim';
import {
  battleOrigins, dexOf, formatRules, getItemUsageStats, getSpeciesUsageSet, getSpeciesUsageStats, simFormats, toId, usageForGame, withStandIns,
} from '../src/index';
import { inferOpponentTeam } from '../src/opponent-inferrer';
import type { PokemonUsageStats, SmogonUsageStats } from '../src/smogon/stats-types';

type Shares = Record<string, number>;
interface Row { count: number; items?: Shares; moves?: Shares; ability?: string; mates?: Shares }
const listed = (shares: Shares = {}) => Object.entries(shares).map(([value, probability]) => ({ value, probability, sourceDetail: 'u' }));
const fileOf = (rows: Record<string, Row>): SmogonUsageStats => ({
  format: 'file', month: 'latest', source: 's',
  pokemon: Object.fromEntries(Object.entries(rows).map(([species, { count, items, moves, ability, mates }]) => [toId(species), {
    species, rawCount: count, abilities: listed(ability ? { [ability]: 1 } : {}), items: listed(items), moves: listed(moves), spreads: [],
    ...(mates ? { teammates: listed(mates) } : {}),
  }])),
});
const shares = (rows: PokemonUsageStats['items'] | undefined) => Object.fromEntries((rows ?? []).map(row => [row.value, Number(row.probability.toFixed(4))]));
const itemsOf = (stats: SmogonUsageStats | null, species: string) => shares(getSpeciesUsageStats(species, stats)?.items);

const FORMATS = [
  'gen6ubers', 'gen6ou', 'gen6doublesou', 'gen7ubers', 'gen7ou', 'gen7doublesou', 'gen8ubers', 'gen8doublesubers', 'gen9ubers', 'gen9vgc2025regi',
  'gen9nationaldex', 'gen9nationaldexubers', 'gen9championsou', 'gen9championsvgc2026regmb', 'gen9championsvgc2026regmc', 'gen9championsvgc2026regmd',
];

describe('a species counts with the formes its item makes of it', () => {
  test.each(FORMATS)('%s: every forme of the Dex adds its item where the validator lets the species hold it, and nowhere else', formatId => {
    const dex = dexOf(formatRules(formatId));
    const validator = new TeamValidator(simFormats().get(formatId));
    const problems = (species: string, item: string) => validator.validateSet({
      name: species, species, item, ability: dex.species.get(species).abilities[0], moves: [], nature: 'Hardy', level: 50,
      evs: { hp: 1, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
    } as unknown as PokemonSet, {}) ?? [];
    const pairs = dex.species.all().filter(forme => forme.requiredItem).flatMap(forme => battleOrigins(dex, forme).map(origin => ({ forme, origin, item: forme.requiredItem! })));
    const playable = pairs.filter(({ origin }) => {
      const species = validator.dex.species.get(origin);
      return !validator.checkSpecies({ species: origin, name: origin } as PokemonSet, species, species, {});
    });
    expect(playable.length).toBeGreaterThan(0);
    const read = playable.map(({ forme, origin, item }) => {
      const stats = usageForGame([fileOf({ [origin]: { count: 1, items: { Leftovers: 1 }, ability: 'Own' }, [forme.name]: { count: 3, items: { [item]: 1 }, ability: 'Forme' } })], formatId);
      const seen = dex.items.get(item).isPrimalOrb || dex.items.get(item).megaStone || dex.items.get(item).zMove ? origin : `${origin}-*`;
      expect(shares(getSpeciesUsageStats(seen, stats)?.abilities)).toEqual({ Own: 1 });
      return [`${origin} @ ${item}`, itemsOf(stats, seen)];
    });
    const told = playable.map(({ origin, item }) => [`${origin} @ ${item}`,
      problems(origin, item).length <= problems(origin, '').length ? { [item]: 0.75, Leftovers: 0.25 } : { Leftovers: 1 }]);
    expect(read).toEqual(told);
  });

  const TWO_STONES = fileOf({
    Salamence: { count: 100, items: { 'Life Orb': 1 }, moves: { Tailwind: 0.6 }, ability: 'Intimidate', mates: { 'Garchomp-Mega-Z': 0.2, Garchomp: 0.3, Incineroar: 0.4 } },
    'Salamence-Mega': { count: 300, items: { Salamencite: 1 }, moves: { 'Hyper Voice': 0.8, Tailwind: 0.2 }, ability: 'Aerilate', mates: { Incineroar: 0.8 } },
    Garchomp: { count: 100, mates: { 'Salamence-Mega': 0.5, Salamence: 0.1 } }, 'Garchomp-Mega-Z': { count: 60 },
  });
  const read = (formatId: string) => usageForGame([TWO_STONES], formatId)!.pokemon;

  test('one file, weighted by how often each entry is played: items, moves, spreads, the count, the teammates by the base name', () => {
    const current = read('gen9championsvgc2026regmc');
    expect(Object.keys(current)).toEqual(['salamence', 'garchomp']);
    expect(current.salamence).toMatchObject({ species: 'Salamence', rawCount: 400 });
    expect(shares(current.salamence.items)).toEqual({ Salamencite: 0.75, 'Life Orb': 0.25 });
    expect(shares(current.salamence.moves)).toEqual({ 'Hyper Voice': 0.6, Tailwind: 0.3 });
    expect(shares(current.salamence.teammates)).toEqual({ Incineroar: 0.7, Garchomp: 0.125 });
    expect(shares(current.garchomp.teammates)).toMatchObject({ Salamence: 0.375 });
  });

  test('a regulation the simulator dropped (M-A) reads the next one it has (M-B), which bars both stones', () => {
    for (const dropped of ['gen9championsvgc2026regma', 'gen9championsvgc2026regmabo3', 'gen9championsvgc2026regmb']) {
      expect(shares(read(dropped).salamence.items)).toEqual({ 'Life Orb': 1 });
      expect(shares(read(dropped).garchomp.teammates)).toEqual({ Salamence: 0.1 });
    }
  });

  test('a stone two species hold: each takes the part its own count has, and a forme its own species', () => {
    const file = fileOf({ Greninja: { count: 100, items: { 'Life Orb': 1 } }, 'Greninja-Bond': { count: 300, items: { Leftovers: 1 } }, 'Greninja-Mega': { count: 400, items: { Greninjite: 1 } } });
    const read = usageForGame([file], 'gen9championsou')!;
    expect([read.pokemon.greninja.rawCount, read.pokemon.greninjabond.rawCount]).toEqual([200, 600]);
    expect(itemsOf(read, 'Greninja')).toEqual({ 'Life Orb': 0.5, Greninjite: 0.5 });
  });

  test('the file tells whether its teams carry one Mega Stone, barred ones counted, in singles and doubles', () => {
    const teams = (others: number) => fileOf({
      'Charizard-Mega-Y': { count: 300, items: { 'Charizardite Y': 1 }, mates: { 'Salamence-Mega': others, Salamence: 0.4 } },
      'Salamence-Mega': { count: 100, items: { Salamencite: 1 }, mates: { 'Charizard-Mega-Y': others } }, Salamence: { count: 100 },
    });
    const limit = (others: number, formatId: string) => usageForGame([teams(others)], formatId)!.stoneLimit;
    expect(['gen9championsvgc2026regmb', 'gen9championsvgc2026regmc'].map(id => limit(0.7, id))).toEqual([undefined, undefined]);
    expect(['gen9championsou', 'gen6ubers', 'gen6doublesou'].map(id => limit(0.05, id))).toEqual([1, 1, 1]);
    expect(usageForGame([fileOf({ 'Groudon-Primal': { count: 5, mates: { Xerneas: 1 } } })], 'gen6ubers')!.stoneLimit).toBeUndefined();
  });

  test('a species the file lists under a barred forme alone keeps the moves and holds no stone', () => {
    const file = fileOf({ 'Absol-Mega-Z': { count: 10, items: { 'Absolite Z': 1 }, moves: { 'Sucker Punch': 0.9 }, ability: 'Sharpness' } });
    const read = usageForGame([file], 'gen9championsvgc2026regmb')!.pokemon;
    expect(Object.keys(read)).toEqual(['absol']);
    expect([shares(read.absol.moves), read.absol.items, read.absol.abilities]).toEqual([{ 'Sucker Punch': 0.9 }, [], []]);
    expect(itemsOf(usageForGame([file], 'gen9championsvgc2026regmc'), 'Absol')).toEqual({ 'Absolite Z': 1 });
  });

  test('a known item reads its own entry: a stone the forme, any other item the species without it', () => {
    const stats = usageForGame([fileOf({
      Charizard: { count: 100, items: { 'Life Orb': 1 }, moves: { 'Air Slash': 1 }, ability: 'Blaze' },
      'Charizard-Mega-X': { count: 100, items: { 'Charizardite X': 1 }, moves: { 'Dragon Dance': 1 } },
      'Charizard-Mega-Y': { count: 200, items: { 'Charizardite Y': 1 }, moves: { 'Weather Ball': 1 } },
    })], 'gen9championsou');
    const moves = (item: string, ruledOut: string[] = []) => shares(getItemUsageStats('Charizard', stats, item, { items: ruledOut })?.moves);
    expect(moves('Charizardite X')).toEqual({ 'Dragon Dance': 1 });
    expect(moves('Leftovers')).toEqual({ 'Air Slash': 1 });
    expect(moves('')).toEqual({ 'Weather Ball': 0.5, 'Air Slash': 0.25, 'Dragon Dance': 0.25 });
    expect(moves('', ['charizarditey'])).toEqual({ 'Air Slash': 0.5, 'Dragon Dance': 0.5 });
    expect(shares(getItemUsageStats('Charizard', stats, 'Charizardite X')?.abilities)).toEqual({ Blaze: 1 });
  });

  test.each(['gen9championsou', 'gen9championsvgc2026regmc'])('%s: a nature the forme\'s list lacks comes from the species\' own list, behind the forme\'s spreads', formatId => {
    const spread = (nature: string, atk: number, probability: number) => ({ value: `${nature}:0/${atk}/0/0/0/0`, nature, evs: { hp: 0, atk, def: 0, spa: 0, spd: 0, spe: 0 }, probability, sourceDetail: 'u' });
    const file = fileOf({ Dragonite: { count: 100, items: { Leftovers: 1 } }, 'Dragonite-Mega': { count: 300, items: { Dragoninite: 1 } } });
    file.pokemon.dragonite.spreads = [spread('Adamant', 1, 0.6), spread('Jolly', 2, 0.4)];
    file.pokemon.dragonitemega.spreads = [spread('Modest', 3, 0.7), spread('Adamant', 4, 0.3)];
    const set = getSpeciesUsageSet(usageForGame([file], formatId), 'Dragonite', undefined, 4, 'Dragoninite')!;
    expect([set.spread!.evs.atk, set.spreads.map(({ nature, evs }) => [nature, evs.atk])]).toEqual([3, [['Modest', 3], ['Adamant', 4], ['Jolly', 2]]]);
  });

  test('the next file gives a species its ability, its missing entries and what it plays without the stone, not another share', () => {
    const files = [
      fileOf({ 'Gyarados-Mega': { count: 10, items: { Gyaradosite: 1 }, ability: 'Mold Breaker' } }),
      fileOf({ Gyarados: { count: 500, items: { Leftovers: 1 }, moves: { Rest: 1 }, ability: 'Moxie' }, Kangaskhan: { count: 5 }, 'Kangaskhan-Mega': { count: 90, items: { Kangaskhanite: 1 } } }),
    ];
    const read = usageForGame(files, 'gen6ubers')!;
    expect([itemsOf(read, 'Gyarados'), shares(read.pokemon.gyarados.abilities)]).toEqual([{ Gyaradosite: 1 }, { Moxie: 1 }]);
    expect(shares(getItemUsageStats('Gyarados', read, 'Leftovers')?.moves)).toEqual({ Rest: 1 });
    expect(shares(getItemUsageStats('Gyarados', read, '', { items: ['gyaradosite'] })?.items)).toEqual({ Leftovers: 1 });
    expect(itemsOf(read, 'Kangaskhan')).toEqual({ Kangaskhanite: 0.9474 });
    expect(itemsOf(usageForGame(files, 'gen6ou'), 'Kangaskhan')).toEqual({});
    expect(usageForGame([], 'gen6ou')).toBeNull();
  });

  test.each(['gen9ou', 'gen9vgc2025regi', 'gen9doublesou', 'gen4ou'])('%s: a file without such a forme comes back as it is', formatId => {
    const file = fileOf({ 'Ogerpon-Wellspring': { count: 3, items: { 'Wellspring Mask': 1 } }, Ogerpon: { count: 1 }, 'Landorus-Therian': { count: 2 } });
    expect(usageForGame([file], formatId)).toBe(file);
  });

  test('a forme taken before the first turn counts for the open preview entry alone (singles and doubles)', () => {
    const file = fileOf({ Zacian: { count: 1, items: { 'Life Orb': 1 } }, 'Zacian-Crowned': { count: 99, items: { 'Rusted Sword': 1 } } });
    for (const formatId of ['gen9ubers', 'gen9vgc2025regi']) {
      const read = usageForGame([file], formatId)!;
      expect([read.pokemon.zacian, read.pokemon.zaciancrowned]).toEqual([file.pokemon.zacian, file.pokemon.zaciancrowned]);
      expect(itemsOf(read, 'Zacian-*')).toEqual({ 'Rusted Sword': 0.99, 'Life Orb': 0.01 });
    }
  });

  test('a stand-in for a game without Team Preview is the species a team carries, picked by its teammates under either name', () => {
    const log = ['|gametype|singles', '|player|p1|A|', '|player|p2|B|', '|teamsize|p1|2', '|teamsize|p2|1', '|gen|6', '|tier|[Gen 6] Ubers', '|start',
      '|switch|p1a: Xerneas|Xerneas|100/100', '|switch|p2a: Xerneas|Xerneas|100/100', '|turn|1'].join('\n');
    const usage = usageForGame([fileOf({
      Xerneas: { count: 100, mates: { 'Groudon-Primal': 0.9, Arceus: 0.3 } }, Arceus: { count: 200 },
      Groudon: { count: 1, mates: {} }, 'Groudon-Primal': { count: 90, items: { 'Red Orb': 1 }, mates: { Xerneas: 0.9 } },
    })], 'gen6ubers');
    const filled = withStandIns({ p1: inferOpponentTeam(log, 'p1'), p2: inferOpponentTeam(log, 'p2') }, log, usage);
    expect(filled.p1.pokemon.map(mon => mon.species)).toEqual(['Xerneas', 'Groudon']);
  });
});
