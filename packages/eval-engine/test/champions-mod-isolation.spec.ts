import { describe, expect, test } from 'vitest';
import { Battle, Dex, TeamValidator, type PokemonSet } from '@pkmn/sim';
import { deserializeBattleExact, serializeBattleStable } from '../src/forward/serialize';
import { loadSimMods, simModsReady } from '../src/forward/sim-mods';

// Own module graph (vitest isolates files): before the Champions mod loads, a Champions position must fail loudly,
const set = (species: string, moves: string[]): PokemonSet => ({
  name: species, species, item: 'Leftovers', ability: '', moves, nature: 'Jolly', gender: '', level: 100,
  evs: { hp: 4, atk: 252, def: 0, spa: 0, spd: 0, spe: 252 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
});

function playGen9Ou(): string {
  const team = [set('Garchomp', ['Earthquake', 'Dragon Claw', 'Swords Dance', 'Thunder Wave']), set('Great Tusk', ['Headlong Rush', 'Close Combat', 'Rapid Spin', 'Bulk Up'])];
  const battle = new Battle({ formatid: 'gen9ou' as never, seed: '1,2,3,4', p1: { name: 'A', team }, p2: { name: 'B', team } });
  for (let turn = 0; turn < 6 && !battle.ended; turn++) battle.makeChoices('default', 'default');
  return serializeBattleStable(battle);
}

describe('the Champions mod is loaded before a Champions battle', () => {
  test('a Champions position without the mod fails loudly', () => {
    expect(() => deserializeBattleExact(JSON.stringify({ formatid: 'gen9championsou' }))).toThrow(/needs the Champions mod/);
    expect(() => deserializeBattleExact(JSON.stringify({ formatid: 'gen9championsdoublescustomgame' }))).toThrow(/needs the Champions mod/);
  });

  test('the team validator of a Champions format throws before the mod loads', () => {
    expect(() => new TeamValidator('gen9championsvgc2026regmd')).toThrow(/should be a 'Format'/);
  });

  test('a Reg M-B position needs the mod too, and loading it registers every Champions regulation at once', async () => {
    expect(simModsReady('gen9championsvgc2026regmb')).toBe(false);
    expect(() => deserializeBattleExact(JSON.stringify({ formatid: 'gen9championsvgc2026regmb' }))).toThrow(/needs the Champions mod/);
    await loadSimMods('gen9championsvgc2026regmb');
    expect(simModsReady('gen9championsvgc2026regmb')).toBe(true);
    expect([Dex.dexes.champions?.currentMod, Dex.dexes.championsregmb?.currentMod]).toEqual(['champions', 'championsregmb']);
  });

  test('the team validator of a Champions format reads a team once the mod loads', () => {
    const validator = new TeamValidator('gen9championsvgc2026regmd');
    expect(validator.format.id).toBe('gen9championsvgc2026regmd');
    expect(validator.validateTeam([set('Garchomp', ['Earthquake', 'Dragon Claw', 'Protect', 'Rock Slide'])])).toContain('You must bring at least 6 Pokémon (your team has 1).');
  });

  test('registering the Champions mod leaves a gen9ou battle as it was', async () => {
    const before = playGen9Ou();
    await loadSimMods('gen9championsou');
    expect(playGen9Ou()).toBe(before);
  });
});
