import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { inferOpponentTeam } from '../src/opponent-inferrer';
import { play, type PlayBody } from './blocked-effects-play';

const SINGLES = 'gen9customgame';
const DOUBLES = 'gen9doublescustomgame';
const CHAMPIONS = 'gen9championsdoublescustomgame';

const ruledOut = (log: string, side: 'p1' | 'p2', species: string, kind: 'abilities' | 'items' = 'abilities'): string[] =>
  inferOpponentTeam(log, side).pokemon.find(mon => mon.species === species)?.ruledOut?.[kind] ?? [];
const GUARDS = ['clearamulet', 'covertcloak', 'safetygoggles'];
const guardsOut = (log: string, species: string, side: 'p1' | 'p2' = 'p2'): string[] => ruledOut(log, side, species, 'items').filter(id => GUARDS.includes(id));

const mon = (species: string, ability: string, moves: string[] = ['Splash'], extra: Partial<PlayBody> = {}): PlayBody => ({ species, ability, moves, ...extra });
const FILLER = mon('Chansey', 'Natural Cure');

const singles = (source: PlayBody, target: PlayBody) => play({ format: SINGLES, p1: [source, FILLER], p2: [target, FILLER], turns: [{ p1: 'move 1', p2: 'move 1' }] });
const doubles = (source: PlayBody, target: PlayBody, partner: PlayBody = FILLER, aim = ' 1', format = DOUBLES) =>
  play({ format, p1: [source, FILLER, FILLER, FILLER], p2: [target, partner, FILLER, FILLER], turns: [{ p1: `move 1${aim}, move 1`, p2: 'move 1, move 1' }] });

describe('Doubles OU 2663093831: the Intimidate and the Rock Slide flinch rule out Dragonite\'s Inner Focus', () => {
  const fixture = JSON.parse(readFileSync(new URL('../../../test/e2e-feedback/fixtures/gen9doublesou-2663093831.json', import.meta.url), 'utf8')) as { log: string };
  const lines = fixture.log.split('\n');
  const upTo = (stop: (line: string) => boolean) => lines.slice(0, lines.findIndex(stop)).join('\n');
  const intimidate = lines.findIndex(line => line.startsWith('|-ability|p2a: terrorist|Intimidate'));

  test('turn 8: the Intimidate drop lands on Dragonite (the ability of the top usage stats blocks it)', () => {
    const log = upTo(line => line.startsWith('|turn|9'));
    expect(ruledOut(log, 'p1', 'Dragonite')).toEqual(['innerfocus']);
  });

  test('turn 9: the flinch alone says the same, with the Intimidate line cut away', () => {
    const log = [...lines.slice(0, intimidate - 1), ...lines.slice(intimidate + 3)].join('\n');
    expect(ruledOut(log, 'p1', 'Dragonite')).toEqual(['innerfocus']);
  });

  test('before the Intimidate nothing is ruled out', () => {
    expect(ruledOut(lines.slice(0, intimidate - 1).join('\n'), 'p1', 'Dragonite')).toEqual([]);
  });

  test('Sinistcha took the same drop and flinch and holds no ability they refuse: it keeps the rule-out of indirect damage (Levitate is no ability of Sinistcha)', () => {
    expect(ruledOut(fixture.log, 'p1', 'Sinistcha')).toEqual(['magicguard']);
  });
});

describe('an Intimidate that a Transform copied: the log names the ability, so the drop still rules out the guards', () => {
  const copied = (target: PlayBody, format = DOUBLES) => play({
    format, p1: [mon('Mew', 'Synchronize', ['Transform']), FILLER, FILLER, FILLER], p2: [mon('Incineroar', 'Intimidate'), target, FILLER, FILLER],
    turns: [{ p1: 'move 1 1, move 1', p2: 'move 1, move 1' }],
  });

  test('Mew copies Intimidate and lowers Dragonite: Inner Focus is out (Doubles OU, VGC SV)', () => {
    const log = copied(mon('Dragonite', 'Multiscale'));
    expect(log).toContain('|-ability|p1a: Mew|Intimidate|boost');
    expect(log).toContain('|-unboost|p2b: Dragonite|atk|1');
    expect(ruledOut(log, 'p2', 'Dragonite')).toEqual(['innerfocus']);
  });

  test('the same copy under the Champions mod (Champions VGC)', () => {
    expect(ruledOut(copied(mon('Dragonite', 'Multiscale'), CHAMPIONS), 'p2', 'Dragonite')).toEqual(['innerfocus']);
  });

  test('Trace copies Intimidate from a foe: the same drop on the foe\'s partner (the source is no Intimidate species)', () => {
    const log = play({
      format: DOUBLES, p1: [mon('Gardevoir', 'Trace'), FILLER, FILLER, FILLER], p2: [mon('Incineroar', 'Intimidate'), mon('Dragonite', 'Multiscale'), FILLER, FILLER],
      turns: [{ p1: 'move 1, move 1', p2: 'move 1, move 1' }],
    });
    expect(log).toContain('|-unboost|p2b: Dragonite|atk|1');
    expect(ruledOut(log, 'p2', 'Dragonite')).toEqual(['innerfocus']);
  });

  // Singles has no row: the copier's foe is the body it copied from, and that body's Intimidate is on the log already.
});

describe('a landed flinch rules out the ability that refuses it', () => {
  test('singles: Mienshao keeps Regenerator and Reckless, loses Inner Focus', () => {
    expect(ruledOut(singles(mon('Smeargle', '', ['Fake Out']), mon('Mienshao', 'Regenerator')), 'p1', 'Mienshao')).toEqual([]);
    expect(ruledOut(singles(mon('Smeargle', '', ['Fake Out']), mon('Mienshao', 'Regenerator')), 'p2', 'Mienshao')).toEqual(['innerfocus']);
  });

  test('doubles (Doubles OU, VGC SV): Dragonite loses Inner Focus', () => {
    expect(ruledOut(doubles(mon('Smeargle', '', ['Fake Out']), mon('Dragonite', 'Multiscale')), 'p2', 'Dragonite')).toEqual(['innerfocus']);
  });

  test('doubles under the Champions mod (Champions VGC): Dragonite loses Inner Focus', () => {
    expect(ruledOut(doubles(mon('Smeargle', '', ['Fake Out']), mon('Dragonite', 'Multiscale'), FILLER, ' 1', CHAMPIONS), 'p2', 'Dragonite')).toEqual(['innerfocus']);
  });

  test('a spread flinch (Rock Slide) hits both bodies and rules out each one\'s own guard', () => {
    const log = doubles(mon('Smeargle', '', ['Fake Out']), mon('Dragonite', 'Multiscale'), mon('Hypno', 'Forewarn'));
    expect(ruledOut(log, 'p2', 'Dragonite')).toEqual(['innerfocus']);
  });
});

describe('a landed stat drop, status, confusion or Taunt rules out the guard against it', () => {
  test('Intimidate lowers Metagross: Clear Body is out, Light Metal stays (singles)', () => {
    expect(ruledOut(singles(mon('Gyarados', 'Intimidate'), mon('Metagross', 'Light Metal')), 'p2', 'Metagross')).toEqual(['clearbody']);
  });

  test('a primary drop (Growl) lowers Metagross in doubles: Clear Body is out; Scrappy refuses Intimidate only, so Kangaskhan keeps all three', () => {
    expect(ruledOut(doubles(mon('Smeargle', '', ['Growl']), mon('Metagross', 'Light Metal'), FILLER, ''), 'p2', 'Metagross')).toEqual(['clearbody']);
    expect(ruledOut(doubles(mon('Smeargle', '', ['Growl']), mon('Kangaskhan', 'Early Bird'), FILLER, ''), 'p2', 'Kangaskhan')).toEqual([]);
  });

  test('Intimidate lowers Kangaskhan: Scrappy and Inner Focus refuse Intimidate, so they are out (Champions)', () => {
    const log = play({ format: CHAMPIONS, p1: [mon('Gyarados', 'Intimidate'), FILLER], p2: [mon('Kangaskhan', 'Early Bird'), FILLER], turns: [{ p1: 'move 1, move 1', p2: 'move 1, move 1' }] });
    expect(ruledOut(log, 'p2', 'Kangaskhan').sort()).toEqual(['innerfocus', 'scrappy']);
  });

  test('a secondary drop (Mud-Slap, accuracy) rules out Keen Eye (Sneasel cannot hold Levitate, so the Ground hit rules out nothing else)', () => {
    expect(ruledOut(singles(mon('Smeargle', '', ['Mud-Slap']), mon('Sneasel', 'Pickpocket')), 'p2', 'Sneasel').sort()).toEqual(['keeneye']);
  });

  test('sleep lands on Hypno: Insomnia is out (singles)', () => {
    expect(ruledOut(singles(mon('Smeargle', '', ['Spore']), mon('Hypno', 'Forewarn')), 'p2', 'Hypno')).toEqual(['insomnia']);
  });

  test('confusion lands on Slowbro: Own Tempo is out', () => {
    expect(ruledOut(singles(mon('Smeargle', '', ['Confuse Ray']), mon('Slowbro', 'Regenerator')), 'p2', 'Slowbro')).toEqual(['owntempo']);
  });

  test('Taunt lands on Slowbro: Oblivious is out', () => {
    expect(ruledOut(singles(mon('Smeargle', '', ['Taunt']), mon('Slowbro', 'Regenerator')), 'p2', 'Slowbro')).toEqual(['oblivious']);
  });
});

describe('the ally\'s guard is ruled out in doubles', () => {
  test('Charm lowers a Grass ally of Florges: Flower Veil is out, Symbiosis stays', () => {
    const log = doubles(mon('Smeargle', '', ['Charm']), mon('Sceptile', 'Overgrow'), mon('Florges', 'Symbiosis'));
    expect(ruledOut(log, 'p2', 'Florges')).toEqual(['flowerveil']);
    expect(ruledOut(log, 'p2', 'Sceptile')).toEqual([]);
  });

  test('Spore puts a body to sleep next to a Slurpuff: Sweet Veil is out', () => {
    const log = doubles(mon('Smeargle', '', ['Spore']), mon('Pikachu', 'Static'), mon('Slurpuff', 'Unburden'));
    expect(ruledOut(log, 'p2', 'Slurpuff')).toEqual(['sweetveil']);
  });

  test('Flower Veil guards Grass allies only: a non-Grass target proves nothing about the partner', () => {
    const log = doubles(mon('Smeargle', '', ['Charm']), mon('Pikachu', 'Static'), mon('Florges', 'Symbiosis'));
    expect(ruledOut(log, 'p2', 'Florges')).toEqual([]);
  });

  test('singles has no ally: the same drop rules out nothing for a body on the bench', () => {
    const log = play({ format: SINGLES, p1: [mon('Smeargle', '', ['Charm']), FILLER], p2: [mon('Sceptile', 'Overgrow'), mon('Florges', 'Symbiosis')], turns: [{ p1: 'move 1', p2: 'move 1' }] });
    expect(ruledOut(log, 'p2', 'Florges')).toEqual([]);
  });
});

describe('the log proves nothing', () => {
  test('a Mold Breaker kin ignores Inner Focus: the flinch rules nothing out', () => {
    expect(ruledOut(singles(mon('Excadrill', 'Mold Breaker', ['Fake Out']), mon('Dragonite', 'Inner Focus')), 'p2', 'Dragonite')).toEqual([]);
  });

  test('an attacker of a species that may hold Mold Breaker ignores nothing for certain, and the flinch rules nothing out', () => {
    expect(ruledOut(singles(mon('Excadrill', 'Sand Rush', ['Fake Out']), mon('Dragonite', 'Multiscale')), 'p2', 'Dragonite')).toEqual([]);
  });

  test('doubles: the same Mold Breaker attacker, the same silence', () => {
    expect(ruledOut(doubles(mon('Excadrill', 'Mold Breaker', ['Fake Out']), mon('Dragonite', 'Inner Focus')), 'p2', 'Dragonite')).toEqual([]);
    expect(ruledOut(doubles(mon('Excadrill', 'Sand Rush', ['Fake Out']), mon('Dragonite', 'Multiscale')), 'p2', 'Dragonite')).toEqual([]);
  });

  test('Neutralizing Gas on the field turns every ability off', () => {
    const log = play({ format: SINGLES, p1: [mon('Weezing-Galar', 'Neutralizing Gas', ['Fake Out']), FILLER], p2: [mon('Dragonite', 'Inner Focus'), FILLER], turns: [{ p1: 'move 1', p2: 'move 1' }] });
    expect(log).toContain('Neutralizing Gas');
    expect(ruledOut(log, 'p2', 'Dragonite')).toEqual([]);
  });

  test('an Illusion user on the team makes every line suspect', () => {
    const log = play({ format: SINGLES, p1: [mon('Smeargle', '', ['Fake Out']), FILLER], p2: [mon('Dragonite', 'Multiscale'), mon('Zoroark', 'Illusion')], turns: [{ p1: 'move 1', p2: 'move 1' }] });
    expect(ruledOut(log, 'p2', 'Dragonite')).toEqual([]);
  });

  test('a drop the body dealt itself (Close Combat) says nothing about Clear Body', () => {
    const log = play({ format: SINGLES, p1: [FILLER, FILLER], p2: [mon('Metagross', 'Clear Body', ['Close Combat']), FILLER], turns: [{ p1: 'move 1', p2: 'move 1' }] });
    expect(log).toContain('|-unboost|p2a: Metagross|def|1');
    expect(ruledOut(log, 'p2', 'Metagross')).toEqual([]);
  });

  test('a Growl that Mirror Armor reflects drops the user\'s own Attack: Clear Body stays possible', () => {
    const log = play({ format: SINGLES, p1: [mon('Corviknight', 'Mirror Armor'), FILLER], p2: [mon('Metagross', 'Light Metal', ['Growl']), FILLER], turns: [{ p1: 'move 1', p2: 'move 1' }] });
    expect(log).toContain('|-unboost|p2a: Metagross|atk|1');
    expect(ruledOut(log, 'p2', 'Metagross')).toEqual([]);
  });

  test('a Skill Swap before the drop: the body holds another ability now, and the log shows it', () => {
    const log = play({
      format: SINGLES, p1: [mon('Smeargle', 'Technician', ['Skill Swap', 'Charm']), FILLER], p2: [mon('Metagross', 'Clear Body'), FILLER],
      turns: [{ p1: 'move 1', p2: 'move 1' }, { p1: 'move 2', p2: 'move 1' }],
    });
    expect(ruledOut(log, 'p2', 'Metagross')).toEqual([]);
  });

  test('the same flinch next to a body that is no longer the one on the log (the ability suppressed by Gastro Acid)', () => {
    const log = play({
      format: SINGLES, p1: [mon('Smeargle', '', ['Gastro Acid', 'Fake Out']), FILLER], p2: [mon('Dragonite', 'Inner Focus'), FILLER],
      turns: [{ p1: 'move 1', p2: 'move 1' }, { p1: 'move 2', p2: 'move 1' }],
    });
    expect(ruledOut(log, 'p2', 'Dragonite')).toEqual([]);
  });

  test('a body that is transformed holds the target\'s ability: nothing is ruled out', () => {
    const log = play({ format: SINGLES, p1: [mon('Smeargle', '', ['Fake Out']), FILLER], p2: [mon('Ditto', 'Imposter', ['Transform']), FILLER], turns: [{ p1: 'move 1', p2: 'move 1' }] });
    expect(ruledOut(log, 'p2', 'Ditto')).toEqual([]);
  });
});

describe('a landed effect rules out the item that refuses it', () => {
  const formats = [['singles', singles], ['Doubles OU and VGC SV', doubles]] as const;

  test.each(formats)('%s: a Fake Out flinch takes the Covert Cloak, an Intimidate the Clear Amulet, a Spore the Safety Goggles', (_name, meet) => {
    expect(guardsOut(meet(mon('Smeargle', '', ['Fake Out']), mon('Sylveon', 'Pixilate')), 'Sylveon')).toEqual(['covertcloak']);
    expect(guardsOut(meet(mon('Gyarados', 'Intimidate', ['Charm']), mon('Sylveon', 'Pixilate')), 'Sylveon')).toEqual(['clearamulet']);
    expect(guardsOut(meet(mon('Smeargle', '', ['Spore']), mon('Sylveon', 'Pixilate')), 'Sylveon')).toEqual(['safetygoggles']);
  });

  test.each(formats)('%s: Lopunny may have Klutz, which leaves the item idle', (_name, meet) => {
    expect(guardsOut(meet(mon('Smeargle', '', ['Spore']), mon('Lopunny', 'Limber')), 'Lopunny')).toEqual([]);
  });

  test('Champions VGC allows none of the three items, so no line rules them out', () => {
    expect(guardsOut(doubles(mon('Smeargle', '', ['Spore']), mon('Sylveon', 'Pixilate'), FILLER, ' 1', CHAMPIONS), 'Sylveon')).toEqual([]);
  });

  test('a sandstorm hurts Mandibuzz: no Safety Goggles and no Overcoat (singles and doubles)', () => {
    for (const log of [singles(mon('Smeargle', '', ['Sandstorm']), mon('Mandibuzz', 'Big Pecks')), doubles(mon('Smeargle', '', ['Sandstorm']), mon('Mandibuzz', 'Big Pecks'), FILLER, '')]) {
      expect(guardsOut(log, 'Mandibuzz')).toEqual(['safetygoggles']);
      expect(ruledOut(log, 'p2', 'Mandibuzz')).toContain('overcoat');
    }
  });

  const turns = (target: PlayBody, moves: string[], choices = moves.map((_, index) => ({ p1: `move ${index + 1}`, p2: 'move 1' }))) =>
    play({ format: SINGLES, p1: [mon('Smeargle', '', moves), FILLER], p2: [target, FILLER], turns: choices });

  test('Magic Room and Embargo leave the item idle', () => {
    expect(guardsOut(turns(mon('Sylveon', 'Pixilate', ['Splash'], { item: 'Safety Goggles' }), ['Magic Room', 'Spore']), 'Sylveon')).toEqual([]);
    expect(guardsOut(turns(mon('Sylveon', 'Pixilate', ['Splash'], { item: 'Clear Amulet' }), ['Embargo', 'Charm']), 'Sylveon')).toEqual([]);
  });

  test('an item the log named stays, and so does the one a Knock Off or a Trick took away', () => {
    expect(guardsOut(turns(mon('Sylveon', 'Pixilate', ['Splash'], { item: 'Covert Cloak' }), ['Knock Off', 'Fake Out']), 'Sylveon')).toEqual([]);
    const tricked = play({
      format: SINGLES, p1: [mon('Smeargle', '', ['Trick', 'Charm'], { item: 'Leftovers' }), FILLER], p2: [mon('Sylveon', 'Pixilate', ['Splash'], { item: 'Clear Amulet' }), FILLER],
      turns: [{ p1: 'move 1', p2: 'move 1' }, { p1: 'move 2', p2: 'move 1' }],
    });
    expect(tricked).toContain('|-unboost|p2a: Sylveon|atk|2');
    expect(guardsOut(tricked, 'Sylveon')).toEqual([]);
  });

  test('a drop the holder dealt itself (Close Combat) and a team with an Illusion user prove nothing', () => {
    const own = play({ format: SINGLES, p1: [FILLER, FILLER], p2: [mon('Metagross', 'Clear Body', ['Close Combat']), FILLER], turns: [{ p1: 'move 1', p2: 'move 1' }] });
    expect(guardsOut(own, 'Metagross')).toEqual([]);
    const masked = play({ format: SINGLES, p1: [mon('Smeargle', '', ['Spore']), FILLER], p2: [mon('Sylveon', 'Pixilate'), mon('Zoroark', 'Illusion')], turns: [{ p1: 'move 1', p2: 'move 1' }] });
    expect(guardsOut(masked, 'Sylveon')).toEqual([]);
  });
});

describe('a status move that reached its aim', () => {
  const beside = (move: string, partner: PlayBody, source: Partial<PlayBody> = {}, format = DOUBLES, target = mon('Sylveon', 'Pixilate')) =>
    doubles({ ...mon('Smeargle', '', [move]), ...source }, target, partner, ' 1', format);

  test.each([['Doubles OU and VGC SV', DOUBLES], ['Champions VGC', CHAMPIONS]])('%s: Thunder Wave and Eerie Impulse take Lightning Rod from the partner, Soak takes Storm Drain', (_name, format) => {
    expect(ruledOut(beside('Thunder Wave', mon('Raichu', 'Static'), {}, format), 'p2', 'Raichu')).toEqual(['lightningrod']);
    expect(ruledOut(beside('Eerie Impulse', mon('Raichu', 'Static'), {}, format), 'p2', 'Raichu')).toEqual(['lightningrod']);
    expect(ruledOut(beside('Soak', mon('Gastrodon', 'Sticky Hold'), {}, format), 'p2', 'Gastrodon')).toEqual(['stormdrain']);
  });

  test('singles has no partner: the same Thunder Wave says nothing about a Raichu on the bench', () => {
    const log = play({ format: SINGLES, p1: [mon('Smeargle', '', ['Thunder Wave']), FILLER], p2: [mon('Sylveon', 'Pixilate'), mon('Raichu', 'Static')], turns: [{ p1: 'move 1', p2: 'move 1' }] });
    expect(ruledOut(log, 'p2', 'Raichu')).toEqual([]);
  });

  test('a source that may have Stalwart ignores the redirect, and a move of another type is not drawn', () => {
    expect(ruledOut(beside('Thunder Wave', mon('Raichu', 'Static'), { species: 'Duraludon', ability: 'Light Metal' }), 'p2', 'Raichu')).toEqual([]);
    expect(ruledOut(beside('Charm', mon('Raichu', 'Static')), 'p2', 'Raichu')).toEqual([]);
  });

  test('Follow Me draws the Thunder Wave before Lightning Rod does', () => {
    const log = doubles(mon('Smeargle', '', ['Thunder Wave']), mon('Clefable', 'Magic Guard', ['Follow Me']), mon('Raichu', 'Lightning Rod'));
    expect(log).toContain('|-status|p2a: Clefable|par');
    expect(ruledOut(log, 'p2', 'Raichu')).toEqual([]);
  });

  test('a partner that paralyses its own ally keeps Lightning Rod: it draws no move of its own', () => {
    const log = play({
      format: DOUBLES, p1: [FILLER, FILLER], p2: [mon('Sylveon', 'Pixilate'), mon('Raichu', 'Lightning Rod', ['Thunder Wave'])],
      turns: [{ p1: 'move 1, move 1', p2: 'move 1, move 1 -1' }],
    });
    expect(log).toContain('|-status|p2a: Sylveon|par');
    expect(ruledOut(log, 'p2', 'Raichu')).toEqual([]);
  });

  test('Baby-Doll Eyes goes first and takes Armor Tail, on its aim and beside it (singles, doubles)', () => {
    expect(ruledOut(singles(mon('Smeargle', '', ['Baby-Doll Eyes']), mon('Farigiraf', 'Cud Chew')), 'p2', 'Farigiraf')).toEqual(['armortail']);
    expect(ruledOut(beside('Baby-Doll Eyes', mon('Farigiraf', 'Cud Chew')), 'p2', 'Farigiraf')).toEqual(['armortail']);
  });

  test('the ally\'s own Baby-Doll Eyes is no foe\'s move: Armor Tail stays', () => {
    const log = play({
      format: DOUBLES, p1: [FILLER, FILLER], p2: [mon('Farigiraf', 'Armor Tail'), mon('Sylveon', 'Pixilate', ['Baby-Doll Eyes'])],
      turns: [{ p1: 'move 1, move 1', p2: 'move 1, move 1 -1' }],
    });
    expect(log).toContain('|-unboost|p2a: Farigiraf|atk|1');
    expect(ruledOut(log, 'p2', 'Farigiraf')).toEqual([]);
  });

  test('Baby-Doll Eyes that Copycat called runs at Copycat\'s priority: Armor Tail stays', () => {
    const log = play({
      format: SINGLES, p1: [mon('Smeargle', '', ['Baby-Doll Eyes', 'Copycat']), FILLER], p2: [FILLER, FILLER, mon('Farigiraf', 'Armor Tail')],
      turns: [{ p1: 'move 1', p2: 'switch 2' }, { p1: 'move 2', p2: 'switch 3' }],
    });
    expect(log).toContain('|-unboost|p2a: Farigiraf|atk|1');
    expect(ruledOut(log, 'p2', 'Farigiraf')).toEqual([]);
  });

  test('Flower Veil guards by the type the ally has now: a Grass ally that Soak turned to Water keeps no veil', () => {
    const log = play({
      format: DOUBLES, p1: [mon('Smeargle', '', ['Soak', 'Charm']), FILLER], p2: [mon('Sceptile', 'Overgrow'), mon('Florges', 'Flower Veil')],
      turns: [{ p1: 'move 1 1, move 1', p2: 'move 1, move 1' }, { p1: 'move 2 1, move 1', p2: 'move 1, move 1' }],
    });
    expect(log).toContain('|-unboost|p2a: Sceptile|atk|2');
    expect(ruledOut(log, 'p2', 'Florges')).toEqual([]);
  });
});

describe('the damage of a sandstorm rules out Cloud Nine and Air Lock on every body of the field', () => {
  const GOLDUCK = mon('Golduck', 'Damp');
  const SMEARGLE = mon('Smeargle', 'Own Tempo', ['Sandstorm', 'Gastro Acid']);
  const cloudNine = (log: string, side: 'p1' | 'p2') => {
    expect(log).toMatch(/\|-damage\|p2a: [^\n]*\[from\] Sandstorm/);
    return ruledOut(log, side, 'Golduck').includes('cloudnine');
  };
  const pair = (p1: PlayBody[], p2: PlayBody[], turns: { p1: string; p2: string }[], format = SINGLES) => play({ format, p1, p2, turns });

  test('singles: on the damaged body and on its foe', () => {
    expect(cloudNine(pair([SMEARGLE, FILLER], [GOLDUCK, FILLER], [{ p1: 'move 1', p2: 'move 1' }]), 'p2')).toBe(true);
    expect(cloudNine(pair([{ ...GOLDUCK, moves: ['Sandstorm'] }, FILLER], [FILLER, FILLER], [{ p1: 'move 1', p2: 'move 1' }]), 'p1')).toBe(true);
  });

  test.each([['Doubles OU and VGC SV', DOUBLES], ['Champions VGC', CHAMPIONS]])('%s: on the partner and on a foe', (_name, format) => {
    const turn = [{ p1: 'move 1, move 1', p2: 'move 1, move 1' }];
    expect(cloudNine(pair([SMEARGLE, FILLER], [FILLER, GOLDUCK], turn, format), 'p2')).toBe(true);
    expect(cloudNine(pair([SMEARGLE, GOLDUCK], [FILLER, mon('Sylveon', 'Pixilate')], turn, format), 'p1')).toBe(true);
  });

  test('a body that left before the damage, or came in after it, keeps the ability', () => {
    const left = pair([SMEARGLE, FILLER], [GOLDUCK, FILLER], [{ p1: 'move 1', p2: 'switch 2' }]);
    expect(cloudNine(left, 'p2')).toBe(false);
    const later = pair([mon('Smeargle', 'Own Tempo', ['Sandstorm', 'Rain Dance']), FILLER], [FILLER, GOLDUCK], [{ p1: 'move 1', p2: 'move 1' }, { p1: 'move 2', p2: 'switch 2' }]);
    expect(cloudNine(later, 'p2')).toBe(false);
  });

  test('a body whose ability Gastro Acid suppresses keeps it (singles, doubles)', () => {
    expect(cloudNine(pair([SMEARGLE, FILLER], [GOLDUCK, FILLER], [{ p1: 'move 2', p2: 'move 1' }, { p1: 'move 1', p2: 'move 1' }]), 'p2')).toBe(false);
    const turns = [{ p1: 'move 2 2, move 1', p2: 'move 1, move 1' }, { p1: 'move 1, move 1', p2: 'move 1, move 1' }];
    expect(cloudNine(pair([SMEARGLE, FILLER], [FILLER, GOLDUCK], turns, DOUBLES), 'p2')).toBe(false);
  });

  test('Neutralizing Gas on the field: the sandstorm hurts beside a Cloud Nine it turned off', () => {
    const log = pair([mon('Weezing-Galar', 'Neutralizing Gas', ['Sandstorm']), FILLER], [mon('Golduck', 'Cloud Nine'), FILLER], [{ p1: 'move 1', p2: 'move 1' }]);
    expect(cloudNine(log, 'p2')).toBe(false);
  });

  test('the damaged foe shares its nickname with a body of the other side: only the body that stands loses the ability', () => {
    const log = pair([{ ...FILLER, moves: ['Sandstorm'] }, { ...GOLDUCK, name: 'Twin' }], [mon('Sylveon', 'Pixilate', ['Splash'], { name: 'Twin' }), FILLER], [{ p1: 'move 1', p2: 'move 1' }]);
    expect(cloudNine(log, 'p1')).toBe(false);
  });
});
