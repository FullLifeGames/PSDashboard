import { test, expect, describe } from 'vitest';
import { fetchSmogonSetAssumptions } from '../../src/lib/smogon-sets';
import { collectGarbage } from './collect-garbage';
import natDexResponses from './fixtures/smogon-natdex.json';
import { enrichPokemonInfo, unknownEvs, type RevealedPokemonInfo } from '@fulllifegames/replay-core';

const sampleInfo: RevealedPokemonInfo = {
  species: 'Great Tusk',
  moves: [{ name: 'Rapid Spin', source: 'revealed' }],
  ability: { value: '', source: 'unknown' },
  item: { value: '', source: 'unknown' },
  teraType: { value: '', source: 'unknown' },
  evs: unknownEvs(),
  level: 100,
  gender: '',
};

describe('Smogon set assumptions', () => {
  test('normalizes @pkmn/smogon set data into fallback assumptions', async () => {
    const payload = {
      'Great Tusk': {
        'Bulky Spinner': {
          ability: 'Protosynthesis',
          item: 'Booster Energy',
          nature: 'Jolly',
          evs: { hp: 0, atk: 252, def: 4, spa: 0, spd: 0, spe: 252 },
          moves: ['Headlong Rush', 'Rapid Spin', 'Ice Spinner', 'Close Combat'],
        },
      },
    };

    const assumptions = await fetchSmogonSetAssumptions({
      formatId: 'gen9ou',
      species: ['Great Tusk'],
      fetcher: async () => ({
        json: async () => payload,
      }),
    });

    expect(assumptions?.pokemon.greattusk).toMatchObject({
      species: 'Great Tusk',
      ability: { value: 'Protosynthesis' },
      item: { value: 'Booster Energy' },
      moves: [
        { value: 'Headlong Rush' },
        { value: 'Rapid Spin' },
        { value: 'Ice Spinner' },
        { value: 'Close Combat' },
      ],
      spread: {
        nature: 'Jolly',
        evs: { atk: 252, def: 4, spe: 252 },
      },
    });
  });

  test('resolves Custom Game set assumptions from the generation OU', async () => {
    const payload = {
      Metagross: {
        'Choice Band': {
          ability: 'Clear Body',
          item: 'Choice Band',
          nature: 'Adamant',
          evs: { hp: 252, atk: 252, def: 0, spa: 0, spd: 4, spe: 0 },
          moves: ['Meteor Mash', 'Earthquake', 'Explosion', 'Rock Slide'],
        },
      },
    };

    const assumptions = await fetchSmogonSetAssumptions({
      formatId: 'gen3customgame',
      species: ['Metagross'],
      fetcher: async () => ({
        json: async () => payload,
      }),
    });

    expect(assumptions?.format).toBe('gen3ou');
    expect(assumptions?.pokemon.metagross).toMatchObject({
      species: 'Metagross',
      ability: { value: 'Clear Body' },
      item: { value: 'Choice Band' },
    });
  });

  test('a dropped fetcher frees the sets it fetched, the same fetcher asks once', async () => {
    let asks = 0;
    const sets = async () => {
      const fetcher = (async () => {
        asks++;
        return { json: async () => ({ Toxapex: { Wall: { nature: 'Calm', evs: { hp: 248 }, moves: ['Recover'] } } }) };
      }) as never;
      const params = { formatId: 'gen8ou', species: ['Toxapex'], fetcher };
      const first = await fetchSmogonSetAssumptions(params);
      const asksAfterFirst = asks;
      expect(await fetchSmogonSetAssumptions(params)).toBe(first);
      expect(asks).toBe(asksAfterFirst);
      return new WeakRef(first!);
    };
    const ref = await sets();
    await Promise.resolve();

    await collectGarbage();
    expect(ref.deref()).toBeUndefined();
  });

  test('calls fetch as a free function (window.fetch throws on a foreign this)', async () => {
    const strictFetch = function (this: unknown) {
      if (this !== undefined && this !== globalThis) throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ Toxapex: { Wall: { nature: 'Calm', evs: { hp: 248, spd: 252 }, moves: ['Recover'] } } }) } as unknown as Response);
    };
    const assumptions = await fetchSmogonSetAssumptions({ formatId: 'gen8ou', species: ['Toxapex'], fetcher: strictFetch as never });
    expect(assumptions?.pokemon.toxapex?.spread?.evs.spd).toBe(252);
  });

  test('rejects when every species failed, and does not cache the failure', async () => {
    let calls = 0;
    const failing = async () => { calls += 1; throw new TypeError('Failed to fetch'); };
    await expect(fetchSmogonSetAssumptions({ formatId: 'gen8ou', species: ['Toxapex', 'Corviknight'], fetcher: failing })).rejects.toThrow(/Failed to fetch/);
    const before = calls;
    await expect(fetchSmogonSetAssumptions({ formatId: 'gen8ou', species: ['Toxapex', 'Corviknight'], fetcher: failing })).rejects.toThrow();
    expect(calls).toBeGreaterThan(before);
  });

  test('a species without an entry is not an error', async () => {
    const assumptions = await fetchSmogonSetAssumptions({
      formatId: 'gen8ou', species: ['Toxapex', 'Kyurem'],
      fetcher: async () => ({ json: async () => ({ Toxapex: { Wall: { nature: 'Calm', evs: { hp: 248, spd: 252 }, moves: ['Recover'] } } }) }),
    });
    expect(assumptions?.pokemon.toxapex).toBeTruthy();
    expect(assumptions?.pokemon.kyurem).toBeUndefined();
    expect(assumptions?.errors).toBeUndefined();
  });

  const byUrl = (files: Record<string, unknown>) => async (url: string) => {
    const match = url.match(/\/sets\/([a-z0-9]+)\.json$/);
    const file = match ? files[match[1]] : undefined;
    if (!file) return { ok: false, status: 404, json: async () => { throw new Error('404'); } } as unknown as Response;
    return { ok: true, status: 200, json: async () => file } as unknown as Response;
  };
  const kyuremSet = { Kyurem: { 'Dragon Dance': { nature: 'Jolly', evs: { hp: 56, def: 236, spe: 216 }, moves: ['Substitute', 'Roost', 'Icicle Spear', 'Dragon Dance'] } } };
  const toxapexSet = { Toxapex: { Wall: { nature: 'Calm', evs: { hp: 248, spd: 252 }, moves: ['Recover'] } } };

  test('a species missing from the format file takes the generation Ubers set', async () => {
    const assumptions = await fetchSmogonSetAssumptions({
      formatId: 'gen8ou', species: ['Toxapex', 'Kyurem'], fetcher: byUrl({ gen8ou: toxapexSet, gen8ubers: kyuremSet }) as never,
    });
    expect(assumptions?.pokemon.kyurem?.spread?.evs).toMatchObject({ hp: 56, def: 236, spe: 216 });
    expect(assumptions?.pokemon.kyurem?.sourceDetail).toBe('Smogon sets gen8ubers');
    expect(assumptions?.pokemon.toxapex?.sourceDetail).toBe('Smogon sets gen8ou');
    expect(assumptions?.formats).toEqual(['gen8ou', 'gen8ubers']);
  });

  test('a species in both files keeps the format set', async () => {
    const assumptions = await fetchSmogonSetAssumptions({
      formatId: 'gen8ou', species: ['Toxapex'],
      fetcher: byUrl({ gen8ou: toxapexSet, gen8ubers: { Toxapex: { Other: { nature: 'Bold', evs: { def: 252 }, moves: ['Haze'] } } } }) as never,
    });
    expect(assumptions?.pokemon.toxapex?.spread?.nature).toBe('Calm');
    expect(assumptions?.formats).toEqual(['gen8ou']);
  });

  test('doubles formats fall back to Doubles Ubers', async () => {
    const assumptions = await fetchSmogonSetAssumptions({
      formatId: 'gen9doublesou', species: ['Kyurem'], fetcher: byUrl({ gen9doublesou: {}, gen9doublesubers: kyuremSet }) as never,
    });
    expect(assumptions?.pokemon.kyurem?.sourceDetail).toBe('Smogon sets gen9doublesubers');
  });

  test('the species of one request share one fetch per sets file', async () => {
    const asked: string[] = [];
    const counting = (files: Record<string, unknown>) => {
      const answer = byUrl(files);
      return async (url: string) => { asked.push(url); return answer(url); };
    };
    const team = ['Kyurem', 'Toxapex', 'Corviknight', 'Great Tusk', 'Gholdengo', 'Dragonite'];
    const fetchesOf = (file: string) => asked.filter(url => url.endsWith(`/sets/${file}.json`)).length;
    await expect(fetchSmogonSetAssumptions({ formatId: 'gen9vgc2026regi', species: team, fetcher: counting({}) as never })).resolves.toBeNull();
    expect(fetchesOf('gen9vgc2026')).toBe(1);
    asked.length = 0;
    const doubles = await fetchSmogonSetAssumptions({
      formatId: 'gen9doublesou', species: team, fetcher: counting({ gen9doublesou: toxapexSet, gen9doublesubers: kyuremSet }) as never,
    });
    expect(fetchesOf('gen9doublesou')).toBe(1);
    expect(fetchesOf('gen9doublesubers')).toBe(1);
    expect(doubles?.pokemon.toxapex?.sourceDetail).toBe('Smogon sets gen9doublesou');
    expect(doubles?.pokemon.kyurem?.sourceDetail).toBe('Smogon sets gen9doublesubers');
  });

  test('a 404 sets file reads as no sets in every browser', async () => {
    const webkit404 = async () => ({
      ok: false, status: 404, json: async () => { throw new SyntaxError('The string did not match the expected pattern.'); },
    }) as unknown as Response;
    await expect(fetchSmogonSetAssumptions({ formatId: 'gen9vgc2026regi', species: ['Kyurem', 'Toxapex'], fetcher: webkit404 as never })).resolves.toBeNull();
  });

  test('a VGC format reads the VGC set file of its year and never the Doubles OU analyses', async () => {
    const doublesOnly = { gen9doublesou: kyuremSet, gen9doublesubers: kyuremSet };
    const regH = await fetchSmogonSetAssumptions({
      formatId: 'gen9vgc2025regh', species: ['Kyurem', 'Toxapex'], fetcher: byUrl({ ...doublesOnly, gen9vgc2025: toxapexSet }) as never,
    });
    expect(regH?.pokemon.toxapex?.sourceDetail).toBe('Smogon sets gen9vgc2025');
    expect(regH?.pokemon.kyurem).toBeUndefined();
    expect(regH?.formats).toEqual(['gen9vgc2025']);
    const regI = await fetchSmogonSetAssumptions({ formatId: 'gen9vgc2026regi', species: ['Kyurem'], fetcher: byUrl(doublesOnly) as never });
    expect(regI).toBeNull();
    const champions = await fetchSmogonSetAssumptions({
      formatId: 'gen9championsvgc2026regmc', species: ['Kyurem', 'Toxapex'], fetcher: byUrl({ ...doublesOnly, gen9vgc2026: toxapexSet, championsvgc2026: kyuremSet }) as never,
    });
    expect(champions?.pokemon.kyurem?.sourceDetail).toBe('Smogon sets gen9championsvgc2026');
    expect(champions?.pokemon.toxapex).toBeUndefined();
  });

  test('Champions OU reads the Champions OU set file and no Scarlet/Violet file', async () => {
    const corviknightChampions = { Corviknight: { 'Iron Press': { nature: 'Impish', evs: { hp: 32, def: 32, spd: 2 }, moves: ['Iron Defense', 'Body Press', 'Roost', 'Brave Bird'] } } };
    const corviknightUbers = { Corviknight: { Defog: { nature: 'Impish', evs: { hp: 252, def: 160, spd: 96 }, moves: ['Defog', 'Brave Bird', 'Roost', 'U-turn'] } } };
    const files = byUrl({ championsou: corviknightChampions, gen9ubers: { ...corviknightUbers, ...kyuremSet }, gen9ou: corviknightUbers });
    const requested: string[] = [];
    const assumptions = await fetchSmogonSetAssumptions({
      formatId: 'gen9championsou', species: ['Corviknight', 'Kyurem'],
      fetcher: (async (url: string) => { requested.push(url); return files(url); }) as never,
    });
    expect(assumptions?.pokemon.corviknight?.sourceDetail).toBe('Smogon sets championsou');
    expect(assumptions?.pokemon.corviknight?.spread?.evs).toEqual({ hp: 32, atk: 0, def: 32, spa: 0, spd: 2, spe: 0 });
    expect(assumptions?.pokemon.kyurem).toBeUndefined();
    expect(assumptions?.formats).toEqual(['championsou']);
    expect(requested.length).toBeGreaterThan(0);
    expect(requested.filter(url => !/\/sets\/championsou\.json$/.test(url))).toEqual([]);
  });

  test('keeps every option of a published move slot', async () => {
    const pivot = { item: 'Assault Vest', nature: 'Calm', evs: { hp: 248, spd: 252 }, moves: ['Hurricane', ['Heat Wave', 'Hidden Power Ice'], 'Knock Off', 'U-turn'] };
    const assumptions = await fetchSmogonSetAssumptions({
      formatId: 'gen6ou', species: ['Tornadus-Therian'],
      fetcher: byUrl({ gen6ou: { 'Tornadus-Therian': { 'Choice Scarf': { item: 'Choice Scarf', moves: ['Hurricane', 'U-turn', 'Knock Off', ['Superpower', 'Heat Wave']] }, 'Assault Vest Pivot': pivot } } }) as never,
    });
    const entry = assumptions?.pokemon.tornadustherian;
    expect(entry?.moves.map(move => move.value)).toEqual(['Hurricane', 'U-turn', 'Knock Off', 'Superpower']);
    expect(entry?.moves[3].options).toEqual(['Superpower', 'Heat Wave']);
    expect(entry?.moves[0].options).toBeUndefined();
    const vest = entry?.alternatives?.[0];
    expect(vest?.moves.map(move => move.value)).toEqual(['Hurricane', 'Heat Wave', 'Knock Off', 'U-turn']);
    expect(vest?.moves[1].options).toEqual(['Heat Wave', 'Hidden Power Ice']);
    expect(vest?.moves.filter(move => move.options)).toHaveLength(1);
  });

  test('keeps the move slots of a doubles sets file', async () => {
    const assumptions = await fetchSmogonSetAssumptions({
      formatId: 'gen9doublesou', species: ['Tornadus'],
      fetcher: byUrl({ gen9doublesou: { Tornadus: { 'Bulky Tailwind': { item: 'Covert Cloak', moves: ['Bleakwind Storm', 'Tailwind', ['Taunt', 'Rain Dance', 'Sunny Day'], 'Protect'] } } } }) as never,
    });
    expect(assumptions?.pokemon.tornadus?.moves[2]).toMatchObject({ value: 'Taunt', options: ['Taunt', 'Rain Dance', 'Sunny Day'] });
    expect(assumptions?.pokemon.tornadus?.moves[3].options).toBeUndefined();
  });

  test('keeps every option of a published item slot', async () => {
    // The set as published: "Leftovers / Metal Coat" is one item slot, read like a move slot.
    const doubles = await fetchSmogonSetAssumptions({
      formatId: 'gen9doublesou', species: ['Gholdengo'],
      fetcher: byUrl({ gen9doublesou: { Gholdengo: {
        'Nasty Plot': { item: ['Leftovers', 'Metal Coat'], moves: ['Protect', 'Nasty Plot', 'Make It Rain', ['Shadow Ball', 'Dazzling Gleam']] },
        'Choice Specs': { item: 'Choice Specs', moves: ['Make It Rain', 'Shadow Ball', ['Power Gem', 'Focus Blast'], 'Trick'] },
      } } }) as never,
    });
    expect(doubles?.pokemon.gholdengo?.item).toMatchObject({ value: 'Leftovers', options: ['Leftovers', 'Metal Coat'] });
    expect(doubles?.pokemon.gholdengo?.alternatives?.[0].item?.options).toBeUndefined();
    const singles = await fetchSmogonSetAssumptions({
      formatId: 'gen9ou', species: ['Clefable'],
      fetcher: byUrl({ gen9ou: { Clefable: { 'Calm Mind': { item: ['Leftovers', 'Sticky Barb'], moves: ['Calm Mind', 'Moonblast', 'Moonlight', 'Flamethrower'] } } } }) as never,
    });
    expect(singles?.pokemon.clefable?.item).toMatchObject({ value: 'Leftovers', options: ['Leftovers', 'Sticky Barb'] });
  });

  test('keeps the published IVs of a set, the first of a list', async () => {
    const singles = await fetchSmogonSetAssumptions({
      formatId: 'gen9ou', species: ['Alomomola'],
      fetcher: byUrl({ gen9ou: { Alomomola: {
        WishFish: { item: 'Heavy-Duty Boots', nature: 'Relaxed', ivs: { spe: 0 }, moves: ['Flip Turn', 'Wish', 'Protect', 'Scald'] },
        Plain: { item: 'Leftovers', moves: ['Flip Turn', 'Wish', 'Protect', 'Scald'] },
      } } }) as never,
    });
    expect(singles?.pokemon.alomomola?.ivs).toEqual({ spe: 0 });
    expect(singles?.pokemon.alomomola?.alternatives?.[0].ivs).toBeUndefined();
    const doubles = await fetchSmogonSetAssumptions({
      formatId: 'gen9doublesou', species: ['Sinistcha'],
      fetcher: byUrl({ gen9doublesou: { Sinistcha: {
        'Trick Room': { item: 'Sitrus Berry', ivs: [{ atk: 0 }, { atk: 0, spe: 0 }], moves: ['Matcha Gotcha', 'Rage Powder', 'Trick Room', 'Protect'] },
      } } }) as never,
    });
    expect(doubles?.pokemon.sinistcha?.ivs).toEqual({ atk: 0 });
  });

  test('a missing fallback file is absence, not failure', async () => {
    const assumptions = await fetchSmogonSetAssumptions({
      formatId: 'gen8ou', species: ['Toxapex', 'Kyurem'], fetcher: byUrl({ gen8ou: toxapexSet }) as never,
    });
    expect(assumptions?.pokemon.kyurem).toBeUndefined();
    expect(assumptions?.errors).toBeUndefined();
  });

  test('uses set assumptions after revealed data and before unknown defaults', () => {
    const enriched = enrichPokemonInfo(sampleInfo, null, {
      format: 'gen9ou',
      source: 'mock',
      pokemon: {
        greattusk: {
          species: 'Great Tusk',
          sourceDetail: 'Smogon sets gen9ou',
          ability: { value: 'Protosynthesis', sourceDetail: 'Smogon sets gen9ou' },
          item: { value: 'Booster Energy', sourceDetail: 'Smogon sets gen9ou' },
          moves: [
            { value: 'Headlong Rush', sourceDetail: 'Smogon sets gen9ou' },
            { value: 'Rapid Spin', sourceDetail: 'Smogon sets gen9ou' },
            { value: 'Ice Spinner', sourceDetail: 'Smogon sets gen9ou' },
            { value: 'Close Combat', sourceDetail: 'Smogon sets gen9ou' },
          ],
        },
      },
    });

    expect(enriched.ability).toMatchObject({ value: 'Protosynthesis', source: 'guessed' });
    expect(enriched.item).toMatchObject({ value: 'Booster Energy', source: 'guessed' });
    expect(enriched.moves.map(move => move.name)).toEqual([
      'Rapid Spin',
      'Headlong Rush',
      'Ice Spinner',
      'Close Combat',
    ]);
  });

});

describe('the set files of a National Dex format', () => {
  const asked = async (formatId: string) => {
    const files: string[] = [];
    await fetchSmogonSetAssumptions({
      formatId, species: ['Kyurem'],
      fetcher: async (url: string) => {
        files.push(url.replace(/^.*\/sets\/|\.json$/g, ''));
        return { ok: false, status: 404, json: async () => { throw new Error('404'); } } as unknown as Response;
      },
    });
    return files;
  };
  const natDex = (gen: string) => [`${gen}nationaldex`, `${gen}nationaldexubers`, `${gen}ou`, `${gen}ubers`];

  test.each([
    ['gen9natdexdraft', ['gen9natdexdraft', ...natDex('gen9')]],
    ['gen8natdexdraft', ['gen8natdexdraft', ...natDex('gen8')]],
    ['gen9nationaldex', natDex('gen9')],
    ['gen7nationaldex', natDex('gen7')],
    ['gen9nationaldexubers', ['gen9nationaldexubers', 'gen9nationaldex', 'gen9ou', 'gen9ubers']],
    ['gen9nationaldexdoubles', ['gen9nationaldexdoubles', 'gen9nationaldex', 'gen9nationaldexubers', 'gen9doublesubers']],
    ['gen9natdexdoublesdraft', ['gen9nationaldexdoubles', 'gen9nationaldex', 'gen9nationaldexubers', 'gen9doublesubers']],
  ])('%s asks the National Dex sets of its generation before OU and Ubers', async (formatId, files) => {
    expect(await asked(formatId)).toEqual(files);
  });

  test('a National Dex format reads the published set of a species Generation 9 left out', async () => {
    const fetcher = async (url: string) => {
      const file = (natDexResponses as Record<string, unknown>)[url.replace('https://data.pkmn.cc/', '')];
      return { ok: !!file, status: file ? 200 : 404, json: async () => file } as unknown as Response;
    };
    const assumptions = await fetchSmogonSetAssumptions({ formatId: 'gen9natdexdraft', species: ['Zygarde'], fetcher });
    expect(assumptions?.pokemon.zygarde?.sourceDetail).toBe('Smogon sets gen9nationaldexubers');
    expect(assumptions?.pokemon.zygarde?.moves.map(move => move.value)).toEqual(['Coil', 'Glare', 'Thousand Arrows', 'Rest']);
  });
});
