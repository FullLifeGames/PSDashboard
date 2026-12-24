import { beforeAll, describe, expect, test } from 'vitest';
import type { PokemonSet } from '@pkmn/sim';
import {
  analyzeLeads, bringRanking, createLocalExecutor, loadSimMods, readBringSets, searchLeads, serializePreviewPosition,
  type BringRankingRequest, type EvalResult, type EvalSettings, type StaticRuleset,
} from '../src/index';
import { LEADS_PLAYED } from '../src/lead-search';
import { leadSpeciesOf } from '../src/leads';

type Spread = 'fast attacker' | 'fast caster' | 'bulky';
type Body = [species: string, item: string, ability: string, moves: string[], spread: Spread, teraType?: string];
interface Scene { format: string; ruleset: StaticRuleset; level: number; tera: boolean; p1: Body[]; p2: Body[]; led: { p1: string[]; p2: string[] } }

const NATURE: Record<Spread, string> = { 'fast attacker': 'Jolly', 'fast caster': 'Timid', bulky: 'Careful' };
const EVS: Record<Spread, number[]> = { 'fast attacker': [4, 252, 0, 0, 0, 252], 'fast caster': [4, 0, 0, 252, 0, 252], bulky: [252, 0, 128, 0, 128, 0] };
const CHAMPIONS_POINTS: Record<Spread, number[]> = { 'fast attacker': [2, 32, 0, 0, 0, 32], 'fast caster': [2, 0, 0, 32, 0, 32], bulky: [32, 0, 16, 0, 18, 0] };

function setOf({ level, ruleset }: Scene, [species, item, ability, moves, spread, teraType]: Body): PokemonSet {
  const [hp, atk, def, spa, spd, spe] = (ruleset === 'champions' ? CHAMPIONS_POINTS : EVS)[spread];
  return {
    name: species, species, item, ability, moves, nature: NATURE[spread], gender: '', level, evs: { hp, atk, def, spa, spd, spe },
    ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, ...(teraType ? { teraType } : {}),
  };
}

const CHAMPIONS_VGC: Scene = {
  format: 'gen9championsvgc2026regmc', ruleset: 'champions', level: 50, tera: false,
  p1: [
    ['Charizard', 'Charizardite Y', 'Blaze', ['Heat Wave', 'Solar Beam', 'Protect'], 'fast caster'],
    ['Whimsicott', 'Focus Sash', 'Prankster', ['Tailwind', 'Moonblast', 'Protect'], 'fast caster'],
    ['Garchomp', 'Lum Berry', 'Rough Skin', ['Earthquake', 'Dragon Claw', 'Protect'], 'fast attacker'],
  ],
  p2: [
    ['Kingambit', 'Black Glasses', 'Defiant', ['Sucker Punch', 'Kowtow Cleave', 'Iron Head', 'Protect'], 'fast attacker'],
    ['Sinistcha', 'Leftovers', 'Hospitality', ['Matcha Gotcha', 'Rage Powder', 'Protect'], 'bulky'],
    ['Milotic', 'Sitrus Berry', 'Competitive', ['Muddy Water', 'Ice Beam', 'Protect'], 'fast caster'],
  ],
  led: { p1: ['Charizard', 'Whimsicott'], p2: ['Kingambit', 'Milotic'] },
};

const VGC: Scene = {
  format: 'gen9vgc2025regi', ruleset: 'vgc', level: 50, tera: true,
  p1: [
    ['Dragonite', 'Choice Band', 'Inner Focus', ['Extreme Speed', 'Outrage', 'Low Kick'], 'fast attacker', 'Normal'],
    ['Flutter Mane', 'Booster Energy', 'Protosynthesis', ['Moonblast', 'Shadow Ball', 'Protect'], 'fast caster', 'Fairy'],
    ['Incineroar', 'Sitrus Berry', 'Intimidate', ['Fake Out', 'Flare Blitz', 'Knock Off'], 'bulky', 'Ghost'],
  ],
  p2: [
    ['Chien-Pao', 'Focus Sash', 'Sword of Ruin', ['Icicle Crash', 'Sucker Punch', 'Protect'], 'fast attacker', 'Ghost'],
    ['Urshifu-Rapid-Strike', 'Mystic Water', 'Unseen Fist', ['Surging Strikes', 'Close Combat', 'Aqua Jet'], 'fast attacker', 'Water'],
    ['Tornadus', 'Covert Cloak', 'Prankster', ['Bleakwind Storm', 'Tailwind', 'Protect'], 'fast caster', 'Ghost'],
  ],
  led: { p1: ['Dragonite', 'Incineroar'], p2: ['Chien-Pao', 'Tornadus'] },
};

const SINGLES: Scene = {
  format: 'gen9ou', ruleset: 'standard', level: 100, tera: false,
  p1: [
    ['Dragonite', 'Heavy-Duty Boots', 'Multiscale', ['Dragon Dance', 'Extreme Speed', 'Earthquake'], 'fast attacker'],
    ['Kingambit', 'Leftovers', 'Supreme Overlord', ['Swords Dance', 'Kowtow Cleave', 'Sucker Punch'], 'fast attacker'],
    ['Great Tusk', 'Booster Energy', 'Protosynthesis', ['Headlong Rush', 'Rapid Spin', 'Ice Spinner'], 'fast attacker'],
    ['Gholdengo', 'Air Balloon', 'Good as Gold', ['Make It Rain', 'Shadow Ball', 'Recover'], 'fast caster'],
    ['Primarina', 'Leftovers', 'Torrent', ['Moonblast', 'Surf', 'Flip Turn'], 'fast caster'],
    ['Ting-Lu', 'Leftovers', 'Vessel of Ruin', ['Earthquake', 'Ruination', 'Stealth Rock'], 'bulky'],
  ],
  p2: [
    ['Iron Valiant', 'Booster Energy', 'Quark Drive', ['Moonblast', 'Close Combat', 'Encore'], 'fast caster'],
    ['Landorus-Therian', 'Rocky Helmet', 'Intimidate', ['Earthquake', 'U-turn', 'Stealth Rock'], 'bulky'],
    ['Slowking-Galar', 'Heavy-Duty Boots', 'Regenerator', ['Sludge Bomb', 'Future Sight', 'Chilly Reception'], 'bulky'],
    ['Zamazenta', 'Leftovers', 'Dauntless Shield', ['Close Combat', 'Crunch', 'Iron Defense'], 'fast attacker'],
    ['Dragapult', 'Choice Specs', 'Infiltrator', ['Shadow Ball', 'Draco Meteor', 'U-turn'], 'fast caster'],
    ['Corviknight', 'Rocky Helmet', 'Pressure', ['Body Press', 'Roost', 'U-turn'], 'bulky'],
  ],
  led: { p1: ['Great Tusk'], p2: ['Iron Valiant'] },
};

const DOUBLES_OU: Scene = {
  format: 'gen9doublesou', ruleset: 'standard', level: 100, tera: true,
  p1: [
    ['Dragonite', 'Choice Band', 'Inner Focus', ['Extreme Speed', 'Outrage'], 'fast attacker', 'Normal'],
    ['Great Tusk', 'Booster Energy', 'Protosynthesis', ['Headlong Rush', 'Protect'], 'fast attacker', 'Water'],
    ['Incineroar', 'Sitrus Berry', 'Intimidate', ['Fake Out', 'Flare Blitz'], 'bulky', 'Ghost'],
    ['Rillaboom', 'Assault Vest', 'Grassy Surge', ['Grassy Glide', 'Fake Out'], 'fast attacker', 'Fire'],
    ['Whimsicott', 'Covert Cloak', 'Prankster', ['Tailwind', 'Moonblast'], 'fast caster', 'Ghost'],
  ],
  p2: [
    ['Kingambit', 'Black Glasses', 'Defiant', ['Sucker Punch', 'Kowtow Cleave'], 'fast attacker', 'Dark'],
    ['Gholdengo', 'Leftovers', 'Good as Gold', ['Make It Rain', 'Shadow Ball'], 'fast caster', 'Water'],
    ['Diancie', 'Leftovers', 'Clear Body', ['Diamond Storm', 'Body Press'], 'bulky', 'Fire'],
  ],
  led: { p1: ['Incineroar', 'Whimsicott'], p2: ['Diancie', 'Gholdengo'] },
};

beforeAll(() => loadSimMods(CHAMPIONS_VGC.format), 60_000);

const boardOf = (scene: Scene) => serializePreviewPosition(scene.format, scene.p1.map(body => setOf(scene, body)), scene.p2.map(body => setOf(scene, body)))!;

function searchOf(scene: Scene): Promise<EvalResult> {
  const settings: EvalSettings = { depth: 1, samples: 1, mode: 'matrix', tera: scene.tera, sleepClause: false, ruleset: scene.ruleset };
  return searchLeads(createLocalExecutor(boardOf(scene), scene.ruleset), settings, scene.led);
}

const names = (result: EvalResult, side: 'p1' | 'p2') => result.perSide[side].map(row => leadSpeciesOf(row.label).sort().join(' + '));

describe('the leads are ranked by turn 1 played out', () => {
  test.each([
    ['Champions VGC: Tailwind beside Charizard, which Mega Evolves on turn 1,', CHAMPIONS_VGC],
    ['VGC: Dragonite, which Terastallizes for its Extreme Speed,', VGC],
  ] as const)('%s leads the table and the pair that led carries no grade', async (_title, scene) => {
    const result = await searchOf(scene);
    const grade = analyzeLeads(result, scene.led);
    expect(names(result, 'p1')[0]).toBe(scene.led.p1.join(' + '));
    expect(grade.p1).toMatchObject({ regret: 0 });
    expect(grade.p1.tier).toBeUndefined();
    expect(grade.leadsPlayed).toBe(true);
    expect(result.perSide.p1).toHaveLength(3);
    expect(result.perSide.p1.some(row => row.quickLook)).toBe(false);
  }, 300_000);

  test('singles: every one of six leads is played, and Great Tusk, second by the board alone, falls behind', async () => {
    const result = await searchOf(SINGLES);
    expect(names(result, 'p1')).toHaveLength(6);
    expect(result.matrix!.values.map(row => row.length)).toEqual(Array(6).fill(6));
    expect(names(result, 'p1').indexOf('Great Tusk')).toBeGreaterThan(2);
    expect(analyzeLeads(result, SINGLES.led).p1.regret).toBeGreaterThan(0.08);
  }, 300_000);
});

describe('Doubles OU, where a side brings its whole team', () => {
  test('ten pairs play the best six and the pair that led, the rest follow with their quick look; three pairs all play', async () => {
    const result = await searchOf(DOUBLES_OU);
    const { p1, p2 } = result.perSide;
    const played = p1.filter(row => !row.quickLook);
    expect(new Set(p1.map(row => row.choice)).size).toBe(10);
    expect(played).toHaveLength(LEADS_PLAYED + 1);
    expect(p1.slice(0, played.length)).toEqual(played);
    expect(played.map(row => row.ev)).toEqual(played.map(row => row.ev).sort((a, b) => b - a));
    expect([...result.matrix!.p1Labels].sort()).toEqual(played.map(row => row.label).sort());
    expect(p2.map(row => row.quickLook)).toEqual([undefined, undefined, undefined]);
    expect(result.matrix!.p2Labels).toHaveLength(3);
    expect(analyzeLeads(result, DOUBLES_OU.led).p1.played!.quickLook).toBeUndefined();
  }, 600_000);
});

describe('the bring list takes the brought set from the Turn 0 result', () => {
  test.each([['Champions VGC, player 2', CHAMPIONS_VGC, ['p2']], ['Battle Stadium Singles, both sides', { ...SINGLES, format: 'gen9bssregi', level: 50, p1: SINGLES.p1.slice(0, 3), p2: SINGLES.p2.slice(0, 3) }, ['p1', 'p2']]] as const)(
    '%s: the row is the one the list would play itself', async (_title, scene, sides) => {
      const result = await searchOf(scene);
      const teams = { p1: scene.p1.map(body => setOf(scene, body)), p2: scene.p2.map(body => setOf(scene, body)) };
      for (const side of sides) {
        const list = scene[side === 'p1' ? 'p2' : 'p1'].map(([species]) => species);
        const request: BringRankingRequest = { side, count: 3, format: scene.format, teams, foe: [{ list, guessed: 0, weight: 1 }], always: [0], tera: scene.tera, sleepClause: false };
        const asked: string[] = [];
        const read = (share: Parameters<typeof readBringSets>[2]) => {
          asked.push(...share.sets.map(set => `${share.pass}:${set}`));
          return readBringSets(request, scene.ruleset, share);
        };
        const own = await bringRanking(request, read);
        expect(asked.splice(0)).toEqual(['first:0', 'played:0']);
        expect(await bringRanking(request, read, undefined, result), side).toEqual(own);
        expect(asked.splice(0)).toEqual(['first:0']);
        await bringRanking(request, read, undefined, { ...result, leadsPlayed: undefined });
        expect(asked).toEqual(['first:0', 'played:0']);
      }
    }, 300_000);
});
