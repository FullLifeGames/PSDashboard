import { test, expect, describe } from 'vitest';
import { Battle, Dex, Teams, toID, type PokemonSet } from '@pkmn/sim';
import * as championsMod from '@pkmn/mods/champions';
import { inferOpponentTeam } from '../src/opponent-inferrer';
import { isSitrusBerry, sitrusEatsAt, sitrusKeptAt } from '../src/inference/item-triggers';
import { rulesDex } from '../src/rules-dex';

function set(species: string, item: string, ability: string, moves: string[], level = 100): PokemonSet {
  return {
    name: species, species, item, ability, moves, nature: 'Hardy', level, gender: '',
    evs: { hp: 252, atk: 0, def: 252, spa: 0, spd: 4, spe: 0 },
    ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
  };
}

type Format = 'singles' | 'doubles';
const FORMATS: Format[] = ['singles', 'doubles'];

interface Scene {
  attacker?: Partial<PokemonSet> & { moves?: string[] };
  partner?: PokemonSet;
  holder?: Partial<PokemonSet>;
  mate?: PokemonSet;
  p1Bench?: number;
  p2Bench?: number;
  turns: string[][];
  p2Turns?: string[];
  gen?: number;
}

const ATTACK_MOVES = ['Earthquake', 'Dragon Claw', 'Toxic', 'Confuse Ray', 'Embargo', 'Magic Room', 'Heal Block', 'Substitute', 'Dragon Tail', 'U-turn', 'Flamethrower', 'Leech Seed', 'Splash'];

function side1(scene: Scene, format: Format): PokemonSet[] {
  const attacker = { ...set('Garchomp', 'Leftovers', 'Rough Skin', ATTACK_MOVES), ...scene.attacker };
  const bench = Array.from({ length: scene.p1Bench ?? 1 }, () => set('Chansey', 'Leftovers', 'Natural Cure', ['Splash']));
  const partner = scene.partner ?? set('Skarmory', 'Leftovers', 'Sturdy', ['Splash', ...ATTACK_MOVES.slice(0, 3)]);
  return format === 'doubles' ? [attacker, partner, ...bench] : [attacker, ...bench];
}

function side2(scene: Scene, format: Format, item: string): PokemonSet[] {
  const holder = { ...set('Blissey', item, 'Natural Cure', ['Splash', 'Substitute']), ...scene.holder, item };
  const mate = scene.mate ?? set('Chansey', 'Leftovers', 'Natural Cure', ['Splash']);
  const bench = Array.from({ length: scene.p2Bench ?? 1 }, () => set('Heatran', 'Leftovers', 'Flash Fire', ['Splash']));
  return format === 'doubles' ? [holder, mate, ...bench] : [holder, ...bench];
}

function playTeams(p1: PokemonSet[], p2: PokemonSet[], options: { doubles: boolean; gen?: number }, turns: [string, string][]): string {
  const { doubles, gen = 9 } = options;
  const battle = new Battle({
    formatid: toID(`gen${gen}${doubles ? 'doubles' : ''}ou`), seed: '1,2,3,4',
    p1: { name: 'Alpha', team: Teams.pack(p1) }, p2: { name: 'Beta', team: Teams.pack(p2) },
  });
  if (battle.requestState === 'teampreview') {
    battle.choose('p1', 'team 1');
    battle.choose('p2', 'team 1');
  }
  for (const [first, second] of turns) {
    battle.choose('p1', first);
    battle.choose('p2', second);
  }
  if (battle.requestState === 'switch') {
    for (const side of [battle.p1, battle.p2]) {
      const forced = (side.activeRequest as { forceSwitch?: boolean[] } | null)?.forceSwitch;
      if (forced?.some(Boolean)) battle.choose(side.id, forced.map(flag => (flag ? `switch ${doubles ? 3 : 2}` : 'pass')).join(', '));
    }
  }
  const lines = battle.log;
  return lines.filter((line, index) => !line.startsWith('|split|') && !lines[index - 1]?.startsWith('|split|')).join('\n');
}

function play(scene: Scene, format: Format, item: string): string {
  const doubles = format === 'doubles';
  const turns = scene.turns.map((turn, index): [string, string] => {
    const holder = scene.p2Turns?.[index] ?? 'move splash';
    return [doubles ? turn.join(', ') : turn[0], doubles ? `${holder}, move splash` : holder];
  });
  return playTeams(side1(scene, format), side2(scene, format, item), { doubles, gen: scene.gen }, turns);
}

const mv = (id: string, target?: number) => `move ${id}${target ? ` ${target}` : ''}`;
const hit = (id: string): string[] => [mv(id, ['normal', 'any', 'adjacentFoe'].includes(Dex.moves.get(id).target) ? 1 : undefined), mv('splash')];
const quiet: string[] = [mv('splash'), mv('splash')];
const NEUTRAL = 'Mystic Water';

const ruledOut = (log: string, species: string) =>
  inferOpponentTeam(log, 'p2').pokemon.find(mon => mon.species === species)?.ruledOut?.items ?? [];

function read(scene: Scene, format: Format, item: string, species = 'Blissey') {
  const withItem = play(scene, format, item);
  const shown = new RegExp(`\\|-enditem\\|p2a: ${species}\\|${item}`).test(withItem);
  return { shown, out: ruledOut(play(scene, format, NEUTRAL), species).includes(toID(item)) };
}

describe('Lum Berry is eaten on a status or a confusion', () => {
  const toxic: Scene = { turns: [hit('toxic')] };
  const confusion: Scene = { turns: [hit('confuseray')] };

  test.each(FORMATS)('%s: a Toxic that leaves no Lum Berry line rules the item out', format => {
    expect(read(toxic, format, 'Lum Berry')).toEqual({ shown: true, out: true });
  });

  test.each(FORMATS)('%s: a confusion without the line rules it out', format => {
    expect(read(confusion, format, 'Lum Berry')).toEqual({ shown: true, out: true });
  });

  test('doubles: the partner\'s Lum Berry line does not stand in for the holder\'s own', () => {
    const scene: Scene = {
      partner: set('Toxapex', 'Leftovers', 'Regenerator', ['Toxic', 'Splash']), mate: set('Chansey', 'Leftovers', 'Natural Cure', ['Splash']),
      turns: [[mv('toxic', 1), mv('toxic', 2)]],
    };
    const real = play({ ...scene, mate: set('Chansey', 'Lum Berry', 'Natural Cure', ['Splash']) }, 'doubles', 'Lum Berry');
    expect(real).toMatch(/\|-enditem\|p2a: Blissey\|Lum Berry/);
    expect(real).toMatch(/\|-enditem\|p2b: Chansey\|Lum Berry/);
    const mixed = play({ ...scene, mate: set('Chansey', 'Lum Berry', 'Natural Cure', ['Splash']) }, 'doubles', NEUTRAL);
    expect(ruledOut(mixed, 'Blissey')).toContain('lumberry');
    expect(ruledOut(mixed, 'Chansey')).not.toContain('lumberry');
  });

  const guards: [string, Scene, string?][] = [
    ['Embargo', { turns: [hit('embargo'), hit('toxic')] }],
    ['Magic Room', { turns: [hit('magicroom'), hit('toxic')] }],
    ['a holder that may have Klutz', { holder: set('Lopunny', 'Leftovers', 'Klutz', ['Splash']), turns: [hit('toxic')] }, 'Lopunny'],
    ['a foe with Unnerve', { attacker: set('Tyranitar', 'Leftovers', 'Unnerve', ATTACK_MOVES), turns: [hit('toxic')] }],
  ];
  test.each(FORMATS.flatMap(format => guards.map(guard => [format, ...guard] as const)))('%s guard: %s shows nothing, so nothing is ruled out', (format, _name, scene, species) => {
    expect(read(scene, format, 'Lum Berry', species)).toEqual({ shown: false, out: false });
  });
});

describe('Sitrus Berry is eaten at half HP', () => {
  const low = { level: 70 };
  const strike: Scene = { holder: low, turns: [hit('earthquake')] };

  test.each(FORMATS)('%s: a hit that leaves less than half without the line rules the item out', format => {
    expect(read(strike, format, 'Sitrus Berry')).toEqual({ shown: true, out: true });
  });

  test.each(FORMATS)('%s: a hit that leaves more than half judges nothing', format => {
    expect(read({ turns: [hit('earthquake')] }, format, 'Sitrus Berry')).toEqual({ shown: false, out: false });
  });

  test('doubles: one spread move, one holder ate and one did not', () => {
    const scene: Scene = { holder: low, mate: set('Chansey', 'Sitrus Berry', 'Natural Cure', ['Splash'], 60), turns: [[mv('earthquake'), mv('splash')]] };
    const real = play(scene, 'doubles', 'Sitrus Berry');
    expect(real).toMatch(/\|-enditem\|p2a: Blissey\|Sitrus Berry/);
    expect(real).toMatch(/\|-enditem\|p2b: Chansey\|Sitrus Berry/);
    const mixed = play(scene, 'doubles', NEUTRAL);
    expect(ruledOut(mixed, 'Blissey')).toContain('sitrusberry');
    expect(ruledOut(mixed, 'Chansey')).not.toContain('sitrusberry');
  });

  // Leech Seed's drain is residual: the simulator eats the berry in its last update, after the upkeep line.
  test.each(FORMATS)('%s: a berry eaten after the upkeep line is no miss, and a drain below half without it rules the item out', format => {
    const scene: Scene = { holder: { level: 90 }, turns: [hit('earthquake'), hit('leechseed')] };
    const real = play(scene, format, 'Sitrus Berry');
    expect(real).toMatch(/\|upkeep\n\|-enditem\|p2a: Blissey\|Sitrus Berry/);
    expect(ruledOut(real, 'Blissey')).not.toContain('sitrusberry');
    expect(ruledOut(play(scene, format, NEUTRAL), 'Blissey')).toContain('sitrusberry');
  });

  const guards: [string, Scene, string?][] = [
    ['a hit that faints the holder', { holder: { level: 40 }, turns: [hit('earthquake')] }],
    ['Heal Block', { holder: low, turns: [hit('healblock'), hit('earthquake')] }],
    ['Embargo', { holder: low, turns: [hit('embargo'), hit('earthquake')] }],
    ['Magic Room', { holder: low, turns: [hit('magicroom'), hit('earthquake')] }],
    ['a holder that may have Klutz', { holder: set('Lopunny', 'Leftovers', 'Klutz', ['Splash'], 70), turns: [hit('earthquake')] }, 'Lopunny'],
    ['a foe with Unnerve', { holder: low, attacker: set('Tyranitar', 'Leftovers', 'Unnerve', ATTACK_MOVES), turns: [hit('earthquake')] }],
  ];
  test.each(FORMATS.flatMap(format => guards.map(guard => [format, ...guard] as const)))('%s guard: %s shows nothing, so nothing is ruled out', (format, _name, scene, species) => {
    expect(read(scene, format, 'Sitrus Berry', species)).toEqual({ shown: false, out: false });
  });
});

describe('Weakness Policy is spent by a super-effective hit', () => {
  const fighter = { moves: ['Close Combat', 'Dragon Claw', 'Splash'] };

  test.each(FORMATS)('%s: a super-effective hit without the item\'s line rules it out', format => {
    expect(read({ attacker: fighter, turns: [hit('closecombat')] }, format, 'Weakness Policy')).toEqual({ shown: true, out: true });
  });

  test.each(FORMATS)('%s: a neutral hit judges nothing', format => {
    expect(read({ attacker: fighter, turns: [hit('dragonclaw')] }, format, 'Weakness Policy')).toEqual({ shown: false, out: false });
  });

  test('doubles: a spread move super-effective on one of two holders rules out the item of that one only', () => {
    const scene: Scene = {
      attacker: { moves: ['Rock Slide', 'Splash'], level: 30 }, holder: set('Charizard', 'Leftovers', 'Blaze', ['Splash']),
      mate: set('Chansey', 'Weakness Policy', 'Natural Cure', ['Splash']), turns: [[mv('rockslide'), mv('splash')]],
    };
    const real = play(scene, 'doubles', 'Weakness Policy');
    expect(real).toMatch(/\|-enditem\|p2a: Charizard\|Weakness Policy/);
    expect(real).not.toMatch(/\|-enditem\|p2b: Chansey\|Weakness Policy/);
    const mixed = play({ ...scene, mate: set('Chansey', 'Weakness Policy', 'Natural Cure', ['Splash']) }, 'doubles', NEUTRAL);
    expect(ruledOut(mixed, 'Charizard')).toContain('weaknesspolicy');
    expect(ruledOut(mixed, 'Chansey')).not.toContain('weaknesspolicy');
  });
});

describe('the shown HP bounds the real HP: Sitrus Berry is judged eaten and kept exactly where the display settles it', () => {
  const mod = championsMod as unknown as NonNullable<Parameters<typeof Dex.mod>[1]>;
  Dex.mod('champions', mod);

  test.each([
    'gen3ou', 'gen4ou', 'gen5ou', 'gen6ou', 'gen7ou', 'gen8ou', 'gen9ou', 'gen9championsou', 'gen9championsregmbdoublescustomgame',
  ])('%s: eaten when every body showing the text is at half or under, kept when every one is above', formatid => {
    const team = Teams.pack([set('Blissey', 'Leftovers', 'Natural Cure', ['Splash'])]);
    const battle = new Battle({ formatid: toID(formatid), seed: '1,2,3,4', p1: { name: 'A', team }, p2: { name: 'B', team } });
    if (battle.requestState === 'teampreview') { battle.choose('p1', 'team 1'); battle.choose('p2', 'team 1'); }
    const mon = battle.p1.active[0];
    const dex = battle.dex as unknown as Parameters<typeof sitrusEatsAt>[0];
    const sitrus = dex.items.get('sitrusberry') as unknown as { onUpdate?: unknown };
    const read = !!sitrus.onUpdate;
    const bars = battle.gen < 7 ? (['shared', 'pixels', 'secret'] as const) : (['shared', 'secret'] as const);
    for (const form of bars) {
      if (form === 'pixels') battle.reportPercentages = false;
      const seen = new Map<string, { under: boolean; over: boolean }>();
      for (let maxhp = 150; maxhp <= 450; maxhp++) {
        for (let hp = 1; hp <= maxhp; hp++) {
          mon.maxhp = maxhp;
          mon.hp = hp;
          const text = mon.getHealth()[form === 'secret' ? 'secret' : 'shared'];
          const entry = seen.get(text) ?? { under: false, over: false };
          if (hp <= maxhp / 2) entry.under = true; else entry.over = true;
          seen.set(text, entry);
        }
      }
      const wrong = [...seen].filter(([text, { under, over }]) =>
        sitrusEatsAt(dex, text) !== (read && under && !over) || sitrusKeptAt(dex, text) !== (read && over && !under));
      expect(wrong.map(([text]) => text).slice(0, 8), `${formatid} ${form}`).toEqual([]);
    }
    expect(sitrusEatsAt(dex, '0 fnt')).toBe(false);
  });

  test.each(FORMATS)('%s: a holder left at a shown 50 of 100 without the line has no Sitrus Berry', format => {
    const scene: Scene = { attacker: { moves: ['Super Fang', 'Splash'] }, turns: [hit('superfang')] };
    expect(play(scene, format, NEUTRAL)).toMatch(/\|-damage\|p2a: Blissey\|50\/100/);
    expect(read(scene, format, 'Sitrus Berry')).toEqual({ shown: true, out: true });
  });
});

describe('the shown HP bounds the real HP, so the kept Sitrus Berry is judged only where rounding cannot hide an eating', () => {
  test.each(['gen9ou', 'gen6ou', 'gen5ou', 'gen9championsou'])('%s: a berry judged kept is uneaten at every real HP that shows the text', formatid => {
    const battle = new Battle({ formatid: toID(formatid), seed: '1,2,3,4', p1: { name: 'A', team: Teams.pack([set('Blissey', 'Sitrus Berry', 'Natural Cure', ['Splash'])]) }, p2: { name: 'B', team: Teams.pack([set('Chansey', 'Leftovers', 'Natural Cure', ['Splash'])]) } });
    if (battle.requestState === 'teampreview') { battle.choose('p1', 'team 1'); battle.choose('p2', 'team 1'); }
    const mon = battle.p1.active[0];
    let judged = 0;
    for (let hp = 1; hp <= mon.maxhp; hp++) {
      mon.hp = hp;
      if (sitrusKeptAt(rulesDex(battle.gen), mon.getHealth().shared)) {
        judged++;
        expect(hp > mon.maxhp / 2, `${formatid} hp ${hp}/${mon.maxhp}`).toBe(true);
      }
    }
    expect(judged).toBeGreaterThan(0);
  });

  test('the rows: above half is kept, at half or under is not, an exact text reads as it stands, a faint and a generation before the berry are not', () => {
    expect(sitrusKeptAt(rulesDex(9), '55/100')).toBe(true);
    expect(sitrusKeptAt(rulesDex(9), '51/100')).toBe(true);
    expect(sitrusKeptAt(rulesDex(9), '50/100')).toBe(false);
    expect(sitrusKeptAt(rulesDex(9), '49/100')).toBe(false);
    expect(sitrusKeptAt(rulesDex(9), '174/346')).toBe(true);
    expect(sitrusKeptAt(rulesDex(9), '173/346')).toBe(false);
    expect(sitrusKeptAt(rulesDex(9), '0 fnt')).toBe(false);
    expect(sitrusKeptAt(rulesDex(2), '90/100')).toBe(false);
    expect(isSitrusBerry('sitrusberry')).toBe(true);
    expect(isSitrusBerry('lumberry')).toBe(false);
  });
});

describe('Eject Button switches its holder out after a damaging hit', () => {
  const attack = (id: string): Scene => ({ turns: [hit(id)] });
  test.each(FORMATS)('%s: a hit that leaves no Eject Button line rules the item out (Hatterene 2663112821 t4 shape)', format => {
    expect(read(attack('earthquake'), format, 'Eject Button')).toEqual({ shown: true, out: true });
    expect(read(attack('uturn'), format, 'Eject Button')).toEqual({ shown: true, out: true });
  });

  test('doubles: one spread move ejects one holder and the other holds', () => {
    const scene: Scene = { mate: set('Chansey', 'Eject Button', 'Natural Cure', ['Splash']), turns: [[mv('earthquake'), mv('splash')]] };
    const real = play(scene, 'doubles', 'Eject Button');
    expect(real).toMatch(/\|-enditem\|p2a: Blissey\|Eject Button/);
    expect(real).not.toMatch(/\|-enditem\|p2b: Chansey\|Eject Button/);
    expect(ruledOut(real, 'Chansey')).not.toContain('ejectbutton');
    expect(ruledOut(play(scene, 'doubles', NEUTRAL), 'Blissey')).not.toContain('ejectbutton');
  });

  test('doubles: the same spread move on two neutral items rules both out', () => {
    const log = play({ turns: [[mv('earthquake'), mv('splash')]] }, 'doubles', NEUTRAL);
    expect(ruledOut(log, 'Blissey')).toContain('ejectbutton');
    expect(ruledOut(log, 'Chansey')).toContain('ejectbutton');
  });

  const guards: [string, Scene, string?][] = [
    ['no Pokémon to come in', { p2Bench: 0, turns: [hit('earthquake')] }],
    ['Sheer Force on a move with a secondary effect', { attacker: set('Nidoking', 'Leftovers', 'Sheer Force', ATTACK_MOVES), turns: [hit('flamethrower')] }],
    ['a Substitute that took the hit', { turns: [quiet, hit('earthquake')], p2Turns: ['move substitute', 'move splash'] }],
    ['a hit that faints the holder', { holder: { level: 40 }, turns: [hit('earthquake')] }],
    ['Dragon Tail, which drags the holder out itself', { turns: [hit('dragontail')] }],
    ['Embargo', { turns: [hit('embargo'), hit('earthquake')] }],
    ['Magic Room', { turns: [hit('magicroom'), hit('earthquake')] }],
    ['a holder that may have Klutz', { holder: set('Lopunny', 'Leftovers', 'Klutz', ['Splash']), turns: [hit('earthquake')] }, 'Lopunny'],
  ];
  test.each(FORMATS.flatMap(format => guards.map(guard => [format, ...guard] as const)))('%s guard: %s shows nothing, so nothing is ruled out', (format, _name, scene, species) => {
    expect(read(scene, format, 'Eject Button', species)).toEqual({ shown: false, out: false });
  });
});

describe('Commander and a fainting attacker', () => {
  const p1 = (lead: PokemonSet) => [lead, set('Skarmory', 'Leftovers', 'Sturdy', ['Splash']), set('Chansey', 'Leftovers', 'Natural Cure', ['Splash'])];
  const bench = set('Heatran', 'Leftovers', 'Flash Fire', ['Splash']);

  test('doubles: a Dondozo that Tatsugiri commands does not eject, so nothing is ruled out (Commander does not exist in singles)', () => {
    const team = (item: string) => [set('Tatsugiri', 'Leftovers', 'Commander', ['Splash']), set('Dondozo', item, 'Unaware', ['Splash']), bench];
    const turns: [string, string][] = [['move dragonclaw 2, move splash', 'pass, move splash']];
    const lead = set('Garchomp', 'Leftovers', 'Rough Skin', ATTACK_MOVES);
    const real = playTeams(p1(lead), team('Eject Button'), { doubles: true }, turns);
    expect(real).toMatch(/Commander\|\[of\] p2b: Dondozo/);
    expect(real).not.toMatch(/\|-enditem\|p2b: Dondozo\|Eject Button/);
    expect(ruledOut(playTeams(p1(lead), team(NEUTRAL), { doubles: true }, turns), 'Dondozo')).not.toContain('ejectbutton');
  });

  test('doubles: an attacker that faints on the holder Rough Skin is no longer there to send away (Red Card)', () => {
    const team = (item: string) => [set('Garchomp', item, 'Rough Skin', ['Splash']), set('Chansey', 'Leftovers', 'Natural Cure', ['Splash']), bench];
    const turns: [string, string][] = [['move shadowsneak 1, move splash', 'move splash, move splash']];
    const lead = set('Shedinja', 'Leftovers', 'Wonder Guard', ['Shadow Sneak', 'Splash']);
    const real = playTeams(p1(lead), team('Red Card'), { doubles: true }, turns);
    expect(real).toMatch(/\|faint\|p1a: Shedinja/);
    expect(real).not.toMatch(/\|-enditem\|p2a: Garchomp\|Red Card/);
    expect(ruledOut(playTeams(p1(lead), team(NEUTRAL), { doubles: true }, turns), 'Garchomp')).not.toContain('redcard');
  });
});

describe('Red Card sends the attacker away after a damaging hit', () => {
  const attack = (id: string): Scene => ({ turns: [hit(id)] });
  test.each(FORMATS)('%s: a hit that leaves no Red Card line rules the item out (Glimmora 751443 t10 shape)', format => {
    expect(read(attack('earthquake'), format, 'Red Card')).toEqual({ shown: true, out: true });
    expect(read(attack('uturn'), format, 'Red Card')).toEqual({ shown: true, out: true });
  });

  test('doubles: one spread move sends the attacker away once, the second holder holds', () => {
    const scene: Scene = { mate: set('Chansey', 'Red Card', 'Natural Cure', ['Splash']), turns: [[mv('earthquake'), mv('splash')]] };
    const real = play(scene, 'doubles', 'Red Card');
    expect(real).toMatch(/\|-enditem\|p2a: Blissey\|Red Card/);
    expect(real).not.toMatch(/\|-enditem\|p2b: Chansey\|Red Card/);
    expect(ruledOut(real, 'Chansey')).not.toContain('redcard');
    expect(ruledOut(play(scene, 'doubles', NEUTRAL), 'Blissey')).not.toContain('redcard');
  });

  const guards: [string, Scene, string?][] = [
    ['an attacker whose side has no Pokémon to come in', { p1Bench: 0, turns: [hit('earthquake')] }],
    ['Sheer Force on a move with a secondary effect', { attacker: set('Nidoking', 'Leftovers', 'Sheer Force', ATTACK_MOVES), turns: [hit('flamethrower')] }],
    ['a Substitute that took the hit', { turns: [quiet, hit('earthquake')], p2Turns: ['move substitute', 'move splash'] }],
    ['a hit that faints the holder', { holder: { level: 40 }, turns: [hit('earthquake')] }],
    ['Embargo', { turns: [hit('embargo'), hit('earthquake')] }],
    ['Magic Room', { turns: [hit('magicroom'), hit('earthquake')] }],
    ['a holder that may have Klutz', { holder: set('Lopunny', 'Leftovers', 'Klutz', ['Splash']), turns: [hit('earthquake')] }, 'Lopunny'],
  ];
  test.each(FORMATS.flatMap(format => guards.map(guard => [format, ...guard] as const)))('%s guard: %s shows nothing, so nothing is ruled out', (format, name, scene, species) => {
    const adjusted: Scene = format === 'doubles' && name.startsWith('an attacker') ? { ...scene, p1Bench: 0, partner: set('Skarmory', 'Leftovers', 'Sturdy', ['Splash']) } : scene;
    expect(read(adjusted, format, 'Red Card', species)).toEqual({ shown: false, out: false });
  });
});
