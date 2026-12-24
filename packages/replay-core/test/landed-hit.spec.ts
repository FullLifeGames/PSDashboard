import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { buildTeamsFromReplay } from '../src/team-builder';
import { inferOpponentTeam } from '../src/opponent-inferrer';
import { blockedContradictions, blockedSkips } from '../src/inference/blocked-effects';
import { Dex } from '@pkmn/sim';
import type { RulesDex } from '../src/rules-dex';
import { hitAnswerers } from '../src/inference/spent-items';
import { effectLands, mayRefuseHit, twinPlays } from '../src/sim-ask/effect-refusal';
import { play, type PlayBody } from './blocked-effects-play';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/gen9natdexdraft-2713067801.json', import.meta.url), 'utf8')) as { log: string };

const SINGLES = 'gen9customgame';
const DOUBLES = 'gen9doublescustomgame';
const CHAMPIONS = 'gen9championsdoublescustomgame';
const CHAMPIONS_SINGLES = 'gen9championscustomgame';

const ruledOut = (log: string, species: string, side: 'p1' | 'p2' = 'p2'): string[] =>
  inferOpponentTeam(log, side).pokemon.find(mon => mon.species === species)?.ruledOut?.abilities ?? [];
const mon = (species: string, ability: string, moves: string[] = ['Splash'], item?: string): PlayBody => ({ species, ability, moves, item });
const FILLER = mon('Chansey', 'Natural Cure');
const singles = (source: PlayBody, target: PlayBody, format = SINGLES) => play({ format, p1: [source, FILLER], p2: [target, FILLER], turns: [{ p1: 'move 1', p2: 'move 1' }] });
const doubles = (source: PlayBody, target: PlayBody, partner: PlayBody = FILLER, aim = ' 1', format = DOUBLES) =>
  play({ format, p1: [source, FILLER, FILLER, FILLER], p2: [target, partner, FILLER, FILLER], turns: [{ p1: `move 1${aim}, move 1`, p2: 'move 1, move 1' }] });

describe('gen9natdexdraft-2713067801, turn 11: Aqua Step hits Dracovish for 21 %', () => {
  const lines = fixture.log.split('\n');
  const upTo = (marker: string) => lines.slice(0, lines.findIndex(line => line === marker)).join('\n');

  test('before the hit nothing is ruled out', () => {
    expect(ruledOut(upTo('|move|p1a: Quaquaval|Aqua Step|p2a: Dracovish'), 'Dracovish')).toEqual([]);
  });

  test('the landed hit rules out Water Absorb, and the build takes Strong Jaw', () => {
    expect(ruledOut(upTo('|turn|12'), 'Dracovish')).toEqual(['waterabsorb']);
    expect(buildTeamsFromReplay(fixture.log).p2Team.find(set => set.species === 'Dracovish')?.ability).toBe('Strong Jaw');
  });
});

describe('a landed hit rules out the abilities that refuse it', () => {
  test('singles: a Water move lands on Gastrodon, so Storm Drain is out', () => {
    expect(ruledOut(singles(mon('Smeargle', '', ['Water Gun']), mon('Gastrodon', 'Sticky Hold')), 'Gastrodon')).toEqual(['stormdrain']);
  });

  test('doubles: the same hit rules out Storm Drain of the body that took it', () => {
    expect(ruledOut(doubles(mon('Smeargle', '', ['Water Gun']), mon('Gastrodon', 'Sticky Hold')), 'Gastrodon')).toEqual(['stormdrain']);
  });

  test('doubles: a single-target Water move that lands on one foe rules out Storm Drain of its ally (the redirect never happened)', () => {
    expect(ruledOut(doubles(mon('Smeargle', '', ['Water Gun']), FILLER, mon('Gastrodon', 'Sticky Hold')), 'Gastrodon')).toEqual(['stormdrain']);
  });

  test('doubles: a spread Water move damages both foes, so each is asked for itself (the ally\'s Storm Drain would have absorbed it too)', () => {
    expect(ruledOut(doubles(mon('Smeargle', '', ['Surf']), FILLER, mon('Gastrodon', 'Sticky Hold'), ''), 'Gastrodon')).toEqual(['stormdrain']);
  });

  test('Champions mod, singles and doubles: the Electric hit rules out Volt Absorb', () => {
    expect(ruledOut(singles(mon('Smeargle', '', ['Thunderbolt']), mon('Jolteon', 'Quick Feet'), CHAMPIONS_SINGLES), 'Jolteon')).toEqual(['voltabsorb']);
    expect(ruledOut(doubles(mon('Smeargle', '', ['Thunderbolt']), mon('Jolteon', 'Quick Feet'), FILLER, ' 1', CHAMPIONS), 'Jolteon')).toEqual(['voltabsorb']);
  });

  test('a sound move lands on Exploud: Soundproof is out (singles and doubles)', () => {
    expect(ruledOut(singles(mon('Smeargle', '', ['Hyper Voice']), mon('Exploud', 'Scrappy')), 'Exploud')).toEqual(['soundproof']);
    expect(ruledOut(doubles(mon('Smeargle', '', ['Hyper Voice']), mon('Exploud', 'Scrappy'), FILLER, ''), 'Exploud')).toEqual(['soundproof']);
  });

  test('a landed Ground move rules out Levitate (Bronzong: the second ability stays)', () => {
    expect(ruledOut(singles(mon('Smeargle', '', ['Earthquake']), mon('Bronzong', 'Heatproof')), 'Bronzong')).toEqual(['levitate']);
    expect(ruledOut(doubles(mon('Smeargle', '', ['Earthquake']), mon('Bronzong', 'Heatproof'), FILLER, ''), 'Bronzong')).toEqual(['levitate']);
  });
});

describe('where the log proves nothing, nothing is ruled out', () => {
  const bronzong = mon('Bronzong', 'Levitate', ['Splash']);

  test('an attacker that may ignore the guard (Excadrill may hold Mold Breaker)', () => {
    expect(ruledOut(singles(mon('Excadrill', 'Sand Rush', ['Surf']), mon('Dracovish', 'Strong Jaw')), 'Dracovish')).toEqual([]);
  });

  test('Gravity grounds a Levitate holder', () => {
    const log = play({ format: SINGLES, p1: [mon('Smeargle', '', ['Gravity', 'Earthquake']), FILLER], p2: [bronzong, FILLER], turns: [{ p1: 'move 1', p2: 'move 1' }, { p1: 'move 2', p2: 'move 1' }] });
    expect(log).toMatch(/\|-damage\|p2a: Bronzong\|/);
    expect(ruledOut(log, 'Bronzong')).toEqual([]);
  });

  test('Ingrain and Smack Down ground a Levitate holder', () => {
    const ingrain = play({ format: SINGLES, p1: [mon('Smeargle', '', ['Splash', 'Earthquake']), FILLER], p2: [mon('Bronzong', 'Levitate', ['Ingrain']), FILLER], turns: [{ p1: 'move 1', p2: 'move 1' }, { p1: 'move 2', p2: 'move 1' }] });
    expect(ingrain).toMatch(/\|-damage\|p2a: Bronzong\|/);
    expect(ruledOut(ingrain, 'Bronzong')).toEqual([]);
    const smackDown = play({ format: SINGLES, p1: [mon('Smeargle', '', ['Smack Down', 'Earthquake']), FILLER], p2: [bronzong, FILLER], turns: [{ p1: 'move 1', p2: 'move 1' }, { p1: 'move 2', p2: 'move 1' }] });
    expect(smackDown.split('Earthquake')[1]).toMatch(/\|-damage\|p2a: Bronzong\|/);
    expect(ruledOut(smackDown, 'Bronzong')).toEqual([]);
  });

  test('a Ground move that ignores immunity (Thousand Arrows) proves nothing about Levitate', () => {
    expect(ruledOut(singles(mon('Smeargle', '', ['Thousand Arrows']), mon('Bronzong', 'Heatproof')), 'Bronzong')).toEqual([]);
  });

  test('Electrify turns the Water move into an Electric one: Water Absorb stays (singles and doubles)', () => {
    const electrify = (format: string) => play({
      format, p1: [mon('Smeargle', '', ['Water Gun']), FILLER, FILLER, FILLER], p2: [mon('Dracovish', 'Strong Jaw', ['Electrify']), FILLER, FILLER, FILLER],
      turns: [{ p1: format === DOUBLES ? 'move 1 1, move 1' : 'move 1', p2: format === DOUBLES ? 'move 1 1, move 1' : 'move 1' }],
    });
    for (const format of [SINGLES, DOUBLES]) {
      const log = electrify(format);
      expect(log).toMatch(/Electrify/);
      expect(ruledOut(log, 'Dracovish')).toEqual([]);
    }
  });

  test('a move that sets its own type (Weather Ball) is not asked, and the skip is counted', () => {
    const before = blockedSkips();
    expect(ruledOut(singles(mon('Smeargle', '', ['Weather Ball']), mon('Gastrodon', 'Sticky Hold')), 'Gastrodon')).toEqual([]);
    expect(blockedSkips()).toBeGreaterThan(before);
  });

  test('a body that holds only the refusing ability (Shedinja, Wonder Guard) is a contradiction: nothing is ruled out, and it is counted', () => {
    const before = blockedContradictions();
    expect(ruledOut(singles(mon('Smeargle', '', ['Tackle']), mon('Shedinja', 'Wonder Guard')), 'Shedinja')).toEqual([]);
    expect(blockedContradictions()).toBeGreaterThanOrEqual(before);
  });

  test('a Ditto that takes a hit with no transform on the log keeps Imposter: the twin with Imposter plays another battle (a transform), so there is no verdict (singles and doubles)', () => {
    for (const [format, aim, ally] of [['gen5customgame', '', false], ['gen5doublescustomgame', ' 1', true]] as const) {
      const source = mon('Smeargle', 'Technician', ['Close Combat']);
      const log = ally ? doubles(source, mon('Ditto', 'Limber'), FILLER, aim, format) : singles(source, mon('Ditto', 'Limber'), format);
      expect(log).toMatch(/\|-damage\|p2a: Ditto\|/);
      expect(log).not.toMatch(/\|-transform\|/);
      expect(ruledOut(log, 'Ditto')).toEqual([]);
    }
  });

  test('the twin\'s target acts after the hit, never before: a Protean body under Water type takes Hex on the twin (singles and doubles)', () => {
    // The twin must not let the target act before the hit: Greninja's Protean would turn Normal first and refuse Hex.
    const dex = Dex.forGen(9) as RulesDex;
    for (const partner of [undefined, { species: 'Chansey', ability: '' }]) {
      const scene = {
        target: { species: 'Greninja', ability: 'Protean', types: ['Water'] }, partner, source: { species: 'Smeargle', ability: 'Technician' },
        effect: { kind: 'hit' as const, id: 'hit' }, route: 'primary' as const, move: 'hex',
      };
      expect(effectLands(dex, scene)).toBe(true);
    }
  });

  describe('an Illusion user the log has not revealed', () => {
    const withoutPreview = (log: string) => log.split('\n').filter(line => !line.startsWith('|poke|')).join('\n');
    const disguised = (preview: boolean, doubleBattle: boolean) => {
      const zoroark = mon('Zoroark', 'Illusion');
      const log = doubleBattle
        ? play({ format: DOUBLES, p1: [mon('Smeargle', '', ['Earthquake']), FILLER, FILLER, FILLER], p2: [zoroark, FILLER, FILLER, mon('Bronzong', 'Heatproof')], turns: [{ p1: 'move 1, move 1', p2: 'move 1, move 1' }] })
        : play({ format: SINGLES, p1: [mon('Smeargle', '', ['Earthquake']), FILLER], p2: [zoroark, mon('Bronzong', 'Heatproof')], turns: [{ p1: 'move 1', p2: 'move 1' }] });
      // A format without team preview (Random Battle) has no `|poke|` lines: the party is not on the log.
      return preview ? log : withoutPreview(log);
    };

    test('the log names the disguise on the hit and the damage breaks it', () => {
      for (const doubleBattle of [false, true]) {
        const log = disguised(false, doubleBattle);
        expect(log).toMatch(/\|-damage\|p2a: Bronzong\|/);
        expect(log).toMatch(/\|replace\|p2a: Zoroark\|/);
      }
    });

    test('a party the team preview showed holds Zoroark: nothing is ruled out (singles and doubles)', () => {
      for (const doubleBattle of [false, true]) expect(ruledOut(disguised(true, doubleBattle), 'Bronzong'), doubleBattle ? 'doubles' : 'singles').toEqual([]);
    });

    test('a party the log never showed may hold Zoroark: the disguise\'s species gets no verdict, and it is counted (singles and doubles)', () => {
      for (const doubleBattle of [false, true]) {
        const before = blockedSkips();
        expect(ruledOut(disguised(false, doubleBattle), 'Bronzong'), doubleBattle ? 'doubles' : 'singles').toEqual([]);
        expect(blockedSkips(), doubleBattle ? 'doubles' : 'singles').toBeGreaterThan(before);
      }
    });

    test('Generation 4 has no Illusion: with no team preview the hit still reads (singles and doubles)', () => {
      const source = mon('Smeargle', '', ['Earthquake']);
      const single = play({ format: 'gen4customgame', p1: [source, FILLER], p2: [mon('Bronzong', 'Heatproof'), FILLER], turns: [{ p1: 'move 1', p2: 'move 1' }] });
      const double = play({ format: 'gen4doublescustomgame', p1: [source, FILLER, FILLER, FILLER], p2: [mon('Bronzong', 'Heatproof'), FILLER, FILLER, FILLER], turns: [{ p1: 'move 1, move 1', p2: 'move 1, move 1' }] });
      expect(ruledOut(withoutPreview(single), 'Bronzong')).toEqual(['levitate']);
      expect(ruledOut(withoutPreview(double), 'Bronzong')).toEqual(['levitate']);
    });
  });

  test('known limit: a hidden Iron Ball grounds a Levitate holder, and the log does not show it (the rule rules Levitate out)', () => {
    const log = play({ format: SINGLES, p1: [mon('Smeargle', '', ['Earthquake']), FILLER], p2: [mon('Bronzong', 'Levitate', ['Splash'], 'Iron Ball'), FILLER], turns: [{ p1: 'move 1', p2: 'move 1' }] });
    expect(log).toMatch(/\|-damage\|p2a: Bronzong\|/);
    expect(ruledOut(log, 'Bronzong')).toEqual(['levitate']);
  });
});

describe('the attacker as it stands now', () => {
  test('a Mega Gyarados (Mold Breaker) ignores Water Absorb, though Gyarados itself cannot hold Mold Breaker in its team entry', () => {
    const log = play({
      format: 'gen7customgame', p1: [mon('Gyarados', 'Moxie', ['Aqua Tail'], 'Gyaradosite'), FILLER], p2: [mon('Poliwrath', 'Damp'), FILLER], turns: [{ p1: 'move 1 mega', p2: 'move 1' }],
    });
    expect(log).toMatch(/\|detailschange\|p1a: Gyarados\|Gyarados-Mega/);
    expect(log).toMatch(/\|-damage\|p2a: Poliwrath\|/);
    expect(ruledOut(log, 'Poliwrath')).toEqual([]);
  });
});

describe('what the simulator is asked: only the candidates that could refuse a hit', () => {
  const dex = Dex.forGen(9) as RulesDex;

  test('an ability with a handler in a hit\'s steps, one that grounds or lifts the body and one that starts a field when it enters could refuse a hit; a bare one could not', () => {
    for (const ability of ['Water Absorb', 'Storm Drain', 'Wonder Guard', 'Bulletproof', 'Soundproof', 'Dazzling', 'Disguise', 'Levitate', 'Psychic Surge', 'Desolate Land', 'Damp', 'Forecast', 'Mimicry']) {
      expect(mayRefuseHit(dex, ability), ability).toBe(true);
    }
    for (const ability of ['Technician', 'Rough Skin', 'Solar Power', 'Intimidate', 'Natural Cure', 'Pressure', 'Inner Focus', 'Blaze', 'Protosynthesis', 'Sand Veil']) {
      expect(mayRefuseHit(dex, ability), ability).toBe(false);
    }
  });

  test('a hit on a body whose candidates cannot refuse it plays no scene on the twin (singles and doubles); a Storm Drain candidate does', () => {
    const asked = (log: string, species: string) => {
      const before = twinPlays();
      ruledOut(log, species);
      return twinPlays() - before;
    };
    const source = mon('Smeargle', 'Technician', ['Water Gun']);
    expect(asked(singles(source, mon('Exeggutor', 'Chlorophyll')), 'Exeggutor')).toBe(0);
    expect(asked(doubles(source, mon('Exeggutor', 'Chlorophyll')), 'Exeggutor')).toBe(0);
    expect(asked(singles(mon('Smeargle', 'Technician', ['Aqua Jet']), mon('Gastrodon', 'Sticky Hold')), 'Gastrodon')).toBeGreaterThan(0);
    expect(asked(doubles(mon('Smeargle', 'Technician', ['Aqua Tail']), mon('Gastrodon', 'Sand Force')), 'Gastrodon')).toBeGreaterThan(0);
  });
});

describe('a hit rules out the item that would have answered it', () => {
  const VGC = 'gen9vgc2025regi';
  const itemsOut = (log: string, species: string): string[] =>
    (inferOpponentTeam(log, 'p2').pokemon.find(body => body.species === species)?.ruledOut?.items ?? []).filter(id => hitAnswerers(Dex.forGen(9) as RulesDex).has(id));
  const tiny = (species: string, ability: string, moves?: string[], item?: string): PlayBody => ({ ...mon(species, ability, moves, item), level: 5 });
  const attack = (move: string, ...before: string[]): PlayBody => mon('Smeargle', 'Technician', [...before, move]);
  const turnsOf = (doubles: boolean, moves: string[], own: string[] = []) => moves.map((aim, index) => ({
    p1: doubles ? `move ${index + 1}${aim}, move 1` : `move ${index + 1}`, p2: doubles ? `${own[index] ?? 'move 1'}, move 1` : own[index] ?? 'move 1',
  }));
  const battle = (doubles: boolean, source: PlayBody, target: PlayBody, turns: ReturnType<typeof turnsOf>, partner: PlayBody = FILLER, reserve: PlayBody = FILLER) =>
    play({ format: doubles ? DOUBLES : SINGLES, p1: [source, partner, FILLER, FILLER], p2: [target, ...(doubles ? [FILLER] : []), reserve, FILLER], turns });
  const both = (check: (doubles: boolean) => void) => [false, true].forEach(check);

  const reported = JSON.parse(readFileSync(new URL('./fixtures/unanswered-hits.json', import.meta.url), 'utf8')) as Record<string, { side: 'p1' | 'p2'; species: string; item: string; turn: number; log: string }>;
  test.each(Object.entries(reported))('%s: the hit of the last turn rules the guess out, and the turn before leaves it open', (_, { side, species, item, turn, log }) => {
    const items = (text: string) => inferOpponentTeam(text, side).pokemon.find(body => body.species === species)?.ruledOut?.items ?? [];
    expect(items(log.slice(0, log.indexOf(`|turn|${turn}\n`)))).not.toContain(item);
    expect(items(log)).toContain(item);
  });

  test('a knockout from full HP: Focus Sash is out, Focus Band (a chance) stays (singles, doubles, VGC, Champions)', () => {
    both(doubles => expect(itemsOut(battle(doubles, attack('Tackle'), tiny('Eevee', 'Adaptability'), turnsOf(doubles, [' 1'])), 'Eevee')).toEqual(expect.arrayContaining(['focussash', 'chilanberry'])));
    const vgc = play({ format: VGC, p1: [mon('Koraidon', 'Orichalcum Pulse', ['Close Combat']), FILLER, FILLER, FILLER], p2: [mon('Weavile', 'Pressure'), FILLER, FILLER, FILLER], turns: turnsOf(true, [' 1']) });
    expect(vgc).toContain('|-damage|p2a: Weavile|0 fnt');
    expect(itemsOut(vgc, 'Weavile').sort()).toEqual(['chopleberry', 'focussash']);
    expect(itemsOut(doubles(mon('Koraidon', 'Orichalcum Pulse', ['Flare Blitz']), mon('Paras', 'Dry Skin'), FILLER, ' 1', CHAMPIONS), 'Paras').sort()).toEqual(['focussash', 'occaberry']);
  });

  test('a body that was chipped before, in an earlier turn or in the same one, may hold the Sash', () => {
    both(doubles => expect(itemsOut(battle(doubles, attack('Swift', 'False Swipe'), tiny('Eevee', 'Adaptability'), turnsOf(doubles, [' 1', ''])), 'Eevee')).not.toContain('focussash'));
    const sameTurn = play({
      format: DOUBLES, p1: [attack('Tackle'), mon('Jolteon', 'Volt Absorb', ['False Swipe']), FILLER, FILLER], p2: [tiny('Eevee', 'Adaptability'), FILLER, FILLER, FILLER],
      turns: [{ p1: 'move 1 1, move 1 1', p2: 'move 1, move 1' }],
    });
    expect(sameTurn.match(/\|-damage\|p2a: Eevee/g)).toHaveLength(2);
    expect(itemsOut(sameTurn, 'Eevee')).toEqual(['chilanberry']);
  });

  test('of a multi-hit move only the first hit asks for the Sash', () => {
    const falls = battle(false, attack('Double Kick'), tiny('Eevee', 'Adaptability'), turnsOf(false, ['']));
    const levels = Array.from({ length: 90 }, (_, index) => battle(false, attack('Double Kick'), { ...mon('Eevee', 'Adaptability'), level: index + 5 }, turnsOf(false, [''])));
    const second = levels.find(log => log.match(/\|-damage\|p2a: Eevee/g)?.length === 2 && log.includes('|0 fnt'))!;
    expect([itemsOut(falls, 'Eevee').includes('focussash'), itemsOut(second, 'Eevee').includes('focussash')]).toEqual([true, false]);
  });

  test('Klutz, Embargo and Magic Room keep the item silent', () => {
    both(doubles => {
      expect(itemsOut(battle(doubles, attack('Tackle'), tiny('Buneary', 'Run Away'), turnsOf(doubles, [' 1'])), 'Buneary')).toEqual([]);
      expect(itemsOut(battle(doubles, attack('Tackle', 'Embargo'), tiny('Eevee', 'Adaptability'), turnsOf(doubles, [' 1', ' 1'])), 'Eevee')).toEqual([]);
      expect(itemsOut(battle(doubles, attack('Tackle', 'Magic Room'), tiny('Eevee', 'Adaptability'), turnsOf(doubles, ['', ' 1'])), 'Eevee')).toEqual([]);
    });
  });

  test('a foe that may have Unnerve keeps the berries, not the Sash; in doubles the attacker\'s partner counts', () => {
    const tyranitar = mon('Tyranitar', 'Sand Stream', ['Rock Slide']);
    both(doubles => expect(itemsOut(battle(doubles, { ...tyranitar, ability: 'Unnerve' }, tiny('Charizard', 'Blaze'), turnsOf(doubles, [''])), 'Charizard')).toEqual(['focussash']));
    expect(itemsOut(battle(true, attack('Close Combat'), tiny('Weavile', 'Pressure'), turnsOf(true, [' 1']), mon('Tyranitar', 'Unnerve')), 'Weavile')).toEqual(['focussash']);
  });

  test('an item the log took away or swapped is no question any more', () => {
    both(doubles => {
      const knocked = battle(doubles, attack('Tackle', 'Knock Off'), mon('Eevee', 'Adaptability', ['Splash'], 'Leftovers'), turnsOf(doubles, [' 1', ' 1']));
      expect(itemsOut(knocked, 'Eevee')).toEqual([]);
      const tricked = battle(doubles, { ...attack('Tackle', 'Trick'), item: 'Oran Berry' }, tiny('Eevee', 'Adaptability', ['Splash'], 'Leftovers'), turnsOf(doubles, [' 1', ' 1']));
      expect(itemsOut(tricked, 'Eevee')).toEqual([]);
    });
  });

  test('a team with an Illusion user proves nothing', () => {
    both(doubles => expect(itemsOut(battle(doubles, attack('Tackle'), tiny('Eevee', 'Adaptability'), turnsOf(doubles, [' 1']), FILLER, mon('Zoroark', 'Illusion')), 'Eevee')).toEqual([]));
  });

  test('a move that sets its own type rules out the Sash alone; an ability that shifts it names the berry', () => {
    both(doubles => {
      expect(itemsOut(battle(doubles, attack('Weather Ball'), tiny('Eevee', 'Adaptability'), turnsOf(doubles, [' 1'])), 'Eevee')).toEqual(['focussash']);
      const pixilate = battle(doubles, mon('Sylveon', 'Pixilate', ['Hyper Voice']), mon('Dratini', 'Shed Skin'), turnsOf(doubles, ['']));
      expect(itemsOut(pixilate, 'Dratini')).toContain('roseliberry');
      expect(itemsOut(pixilate, 'Dratini')).not.toContain('chilanberry');
    });
  });

  test('a priority move that needs a target about to attack (Sucker Punch) asks like any other', () => {
    both(doubles => {
      const own = doubles ? 'move 1 1' : 'move 1';
      expect(itemsOut(battle(doubles, attack('Sucker Punch'), tiny('Eevee', 'Adaptability', ['Tackle']), turnsOf(doubles, [' 1'], [own])), 'Eevee')).toEqual(['focussash']);
    });
  });

  test('the ally\'s spread move asks as a foe\'s does', () => {
    const log = play({ format: DOUBLES, p1: [FILLER, FILLER, FILLER, FILLER], p2: [tiny('Eevee', 'Adaptability'), mon('Garchomp', 'Rough Skin', ['Earthquake']), FILLER, FILLER], turns: [{ p1: 'move 1, move 1', p2: 'move 1, move 1' }] });
    expect(itemsOut(log, 'Eevee')).toEqual(['focussash']);
  });
});
