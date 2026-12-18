import { describe, expect, test } from 'vitest';
import { Battle, Dex, type PokemonSet } from '@pkmn/sim';
import * as championsMod from '@pkmn/mods/champions';
import { registerChampionsDex, type RulesDex } from '../src/rules-dex';
import { inferOpponentTeam } from '../src/opponent-inferrer';
import { contactBreakers, guardOf, mayHideGuard } from '../src/inference/contact-tell';
import { newGuardWatch, watchGuards } from '../src/inference/guard-evidence';
import { createInferrerState } from '../src/inference/inferrer-state';
import { readLine } from '../src/inference/log-line';
import { toId } from '../src/ids';

if (!Dex.formats.get('gen9championscustomgame').exists) registerChampionsDex(championsMod as never, championsMod.Formats as never);

interface RuleSet { name: string; prefix: string; gen: number; champions?: boolean }
const RULESETS: RuleSet[] = [5, 6, 7, 8, 9].map(gen => ({ name: `Generation ${gen}`, prefix: `gen${gen}`, gen }))
  .concat([{ name: 'Champions mod', prefix: 'gen9champions', gen: 9, champions: true }]);
const dexOfRules = (rules: RuleSet): RulesDex => (rules.champions ? Dex.dexes.champions : Dex.forGen(rules.gen)) as RulesDex;

const mk = (species: string, o: Partial<PokemonSet> = {}): PokemonSet =>
  ({ name: species, species, ability: 'No Ability', item: '', moves: ['splash'], level: 100, evs: { hp: 252 }, ...o }) as PokemonSet;

const INERT = 'Light Ball';
const PADS = 'Protective Pads';
const HELMET = 'Rocky Helmet';

interface Scene {
  label: string;
  p1: PokemonSet[];
  p2: (item: string) => PokemonSet[];
  turns: [string, string][];
  judged: string;
  rules?: string;
  conservative?: string;
  ifHolderFaints?: boolean;
}

interface Setup {
  holder?: PokemonSet;
  reveal?: PokemonSet;
  judged?: Partial<PokemonSet>;
  bench?: PokemonSet[];
  teammate?: boolean;
  rules?: string;
  middle?: (ctx: Context) => [string, string][];
  strike?: (ctx: Context) => [string, string][];
  conservative?: string;
  ifHolderFaints?: boolean;
}

interface Context {
  pick: (first: string, second?: string) => string;
  aimed: (move: number, target: number) => string;
  swap: (singles: number, doubles: number) => string;
  hits: (move?: number) => [string, string];
}

const HOLDER_MOVES = ['splash', 'knockoff', 'embargo', 'magicroom', 'substitute'];

function scene(doubles: boolean, exists: boolean, label: string, setup: Setup = {}): Scene {
  const pick = (first: string, second = 'move 1') => (doubles ? `${first}, ${second}` : first);
  const aimed = (move: number, target: number) => `move ${move}${doubles ? ` ${target}` : ''}`;
  const swap = (singles: number, other: number) => pick(`switch ${doubles ? other : singles}`);
  const hits = (move = 1): [string, string] => [pick('move 1'), pick(aimed(move, 1))];
  const ctx: Context = { pick, aimed, swap, hits };
  const holder = setup.holder ?? mk('Snorlax', { item: HELMET, ability: 'Immunity', moves: HOLDER_MOVES });
  const reveal = setup.reveal ?? mk('Rattata', { ability: 'Guts', moves: ['tackle', 'knockoff'] });
  const filler = () => mk('Chansey', { moves: ['splash'] });
  const judgedSet = (item: string) => mk(setup.judged?.species ?? 'Raticate', { item, ability: 'Guts', moves: ['tackle', 'embargo'], ...setup.judged });
  const teammate = mk('Persian', { item: exists ? PADS : INERT, ability: 'Limber', moves: ['tackle'] });
  const turns: [string, string][] = [hits(), ...(setup.middle?.(ctx) ?? [[pick('move 1'), swap(2, 3)]]), ...(setup.strike?.(ctx) ?? [hits()])];
  return {
    label, judged: setup.judged?.species ?? 'Raticate', turns, rules: setup.rules, conservative: setup.conservative, ifHolderFaints: setup.ifHolderFaints,
    p1: doubles ? [holder, filler()] : [holder],
    p2: item => [...(doubles ? [reveal, filler(), judgedSet(item)] : [reveal, judgedSet(item)]), ...(setup.teammate ? [teammate] : []), ...(setup.bench ?? [])],
  };
}

function scenesOf(doubles: boolean, rules: RuleSet, exists: boolean): Scene[] {
  const make = (label: string, setup?: Setup) => scene(doubles, exists, label, setup);
  const scenes: Scene[] = [make('a contact hit')];
  scenes.push(make('a punch', {
    judged: { moves: ['machpunch'] },
    ...(rules.gen >= 9 ? { conservative: 'Punching Glove stops a punch too: two items explain it' } : {}),
  }));
  if (rules.gen >= 7) scenes.push(make('a Long Reach attacker', { judged: { species: 'Decidueye', ability: 'Long Reach', moves: ['leafblade'] } }));
  scenes.push(make('a Magic Guard attacker', { judged: { species: 'Clefable', ability: 'Magic Guard', moves: ['playrough'] } }));
  scenes.push(make('a Klutz holder whose helmet Frisk showed', {
    holder: mk('Lopunny', { item: HELMET, ability: 'Klutz', moves: HOLDER_MOVES }), reveal: mk('Banette', { ability: 'Frisk', moves: ['tackle'] }),
  }));
  scenes.push(make('Embargo on the holder', { strike: ({ pick, aimed, hits }) => [[pick('move 1'), pick(aimed(2, 1))], hits()] }));
  scenes.push(make('Magic Room before the hit', { middle: ({ pick, swap }) => [[pick('move 4'), swap(2, 3)]] }));
  scenes.push(make('the holder behind a Substitute', { middle: ({ pick, swap }) => [[pick('move 5'), swap(2, 3)]] }));
  scenes.push(make('the helmet knocked off after the reveal', {
    middle: ({ pick, aimed, swap }) => [[pick('move 1'), pick(aimed(2, 1))], [pick('move 1'), swap(2, 3)]],
  }));
  scenes.push(make('the holder faints in the hit', {
    holder: mk('Skarmory', { level: 1, item: HELMET, ability: 'Sturdy', moves: HOLDER_MOVES }), ifHolderFaints: true,
    conservative: 'a fainted holder gets no verdict',
  }));
  scenes.push(make('a party that may hold an Illusion user', { bench: [mk('Zoroark', { ability: 'Illusion' })], conservative: 'Illusion may hide who attacks' }));
  scenes.push(make('Sky Drop into a holder that does not fly', {
    judged: { moves: ['skydrop'] }, strike: ({ hits, pick, aimed }) => [hits(), [pick('move 1'), pick(rules.gen === 5 ? 'move 1' : aimed(1, 1))]],
  }));
  if (rules.gen >= 8) {
    scenes.push(make('a physical Shell Side Arm', {
      judged: { moves: ['shellsidearm'], evs: { atk: 252 }, nature: 'Adamant' },
      conservative: 'the move has no contact flag until the simulator turns it physical; a missed tell is no harm',
    }));
  }
  scenes.push(make('a later Knock Off that shows the attacker\'s item', {
    strike: ({ hits, pick, aimed }) => [hits(), [pick(aimed(2, 1)), pick(aimed(1, 1))]],
    conservative: 'the Knock Off names the item: it is revealed, never guessed',
  }));
  const shown = ({ pick, aimed, swap }: Context): [string, string][] => [[pick(aimed(2, 1)), swap(3, 4)], [pick('move 1'), swap(2, 3)]];
  scenes.push(make('a teammate showed Protective Pads, no Item Clause', { teammate: true, middle: shown }));
  scenes.push(make('a teammate showed Protective Pads under the Item Clause', {
    teammate: true, middle: shown, rules: 'Item Clause = 1', conservative: 'the Item Clause allows one Protective Pads and a teammate showed it',
  }));
  return scenes;
}

const orderOf = (team: PokemonSet[]) => team.map((_, index) => index + 1).join('');

function play(rules: RuleSet, doubles: boolean, found: Scene, item: string): string {
  const format = `${rules.prefix}${doubles ? 'doubles' : ''}customgame${found.rules ? `@@@${found.rules}` : ''}`;
  const p1 = found.p1;
  const p2 = found.p2(item);
  const battle = new Battle({ formatid: format as never, seed: [1, 2, 3, 4], p1: { name: 'Alpha', team: p1 as never }, p2: { name: 'Beta', team: p2 as never } });
  if (battle.requestState === 'teampreview') battle.makeChoices(`team ${orderOf(p1)}`, `team ${orderOf(p2)}`);
  for (const [first, second] of found.turns) {
    const before = battle.turn;
    battle.makeChoices(first, second);
    if (!battle.ended && battle.turn === before) throw new Error(`choice not taken in ${format}: "${first}" / "${second}"`);
  }
  const lines = battle.log;
  return lines.filter((line, index) => !line.startsWith('|split|') && !lines[index - 1]?.startsWith('|split|')).join('\n');
}

const toldPads = (log: string, species: string) => {
  const info = inferOpponentTeam(log, 'p2').pokemon.find(mon => mon.species === species);
  return info?.item.source === 'guessed' && info.item.value === PADS;
};
const chipped = (log: string, species: string) => new RegExp(`^\\|-damage\\|p2[ab]: ${species}\\|[^|]*\\|\\[from\\] item: ${HELMET}`, 'm').test(log);

describe('a contact hit into a shown Rocky Helmet that leaves the attacker unhurt tells the one item that stops contact', () => {
  for (const rules of RULESETS) {
    for (const doubles of [false, true]) {
      test(`${rules.name}, ${doubles ? 'doubles' : 'singles'}: the tell matches the simulator in every scene`, () => {
        const dex = dexOfRules(rules);
        const padsEntry = dex.items.get(PADS);
        const exists = padsEntry.exists && padsEntry.gen <= rules.gen;
        const problems: string[] = [];
        let told = 0;
        const scenes = scenesOf(doubles, rules, exists);
        for (const found of scenes) {
          let seeded: string;
          let inert: string;
          try {
            seeded = play(rules, doubles, found, exists ? PADS : '');
            inert = play(rules, doubles, found, INERT);
          } catch (error) {
            problems.push(`${found.label}: ${(error as Error).message}`);
            continue;
          }
          const padsTold = toldPads(seeded, found.judged);
          if (padsTold) told++;
          if (toldPads(inert, found.judged)) problems.push(`${found.label}: tells Protective Pads for an attacker that chipped the helmet`);
          const faints = !found.ifHolderFaints || /^\|faint\|p1[ab]: /m.test(seeded);
          const unjudged = rules.champions || (found.conservative && faints);
          const expected = exists && !unjudged && !chipped(seeded, found.judged) && chipped(inert, found.judged);
          if (padsTold !== expected) problems.push(`${found.label}: ${padsTold ? 'tells' : 'does not tell'} Protective Pads, the simulator says ${expected ? 'yes' : 'no'}`);
        }
        expect(problems).toEqual([]);
        if (exists && !rules.champions) expect(told).toBeGreaterThan(0);
      });
    }
  }
});

function silent(rules: RuleSet, attacker: PokemonSet, holder: PokemonSet): boolean {
  const format = `${rules.prefix}customgame`;
  const battle = new Battle({ formatid: format as never, seed: [1, 2, 3, 4], p1: { name: 'Alpha', team: [holder] as never }, p2: { name: 'Beta', team: [attacker] as never } });
  if (battle.requestState === 'teampreview') battle.makeChoices('team 1', 'team 1');
  battle.makeChoices('move 1', 'move 1');
  const hit = battle.log.some(line => line.startsWith('|-damage|p1a: ') && !line.includes('[from]'));
  return hit && !battle.log.some(line => line.includes(`[from] item: ${HELMET}`));
}

const holderOf = (ability = 'Immunity') => mk('Snorlax', { item: HELMET, ability, moves: ['splash'] });
const legal = (rules: RuleSet) => (entry: { exists: boolean; gen: number }) => entry.exists && entry.gen <= rules.gen;

describe('the Dex lists the items that take contact away', () => {
  test.each(RULESETS)('$name: every item of the Dex plays Tackle, and every item that modifies a move plays Mach Punch, against a Rocky Helmet', rules => {
    const dex = dexOfRules(rules);
    const items = dex.items.all().filter(legal(rules));
    const silentFor = (move: string, pool: typeof items) => pool.filter(item => !item.isNonstandard
      && silent(rules, mk('Rattata', { item: item.name, ability: 'Guts', moves: [move] }), holderOf())).map(item => item.id);
    const pads = rules.gen >= 7 && !rules.champions ? ['protectivepads'] : [];
    expect(contactBreakers(dex, 'Tackle')).toEqual(pads);
    expect([...contactBreakers(dex, 'Mach Punch')].sort()).toEqual([...pads, ...(rules.gen >= 9 && !rules.champions ? ['punchingglove'] : [])]);
    expect(contactBreakers(dex, 'Tackle')).toEqual(silentFor('Tackle', items));
    expect(contactBreakers(dex, 'Mach Punch')).toEqual(silentFor('Mach Punch', items.filter(item => 'onModifyMove' in item || contactBreakers(dex, 'Tackle').includes(item.id))));
  });

  test.each(RULESETS)('$name: the abilities that keep the helmet damage off the attacker and off the holder', rules => {
    const dex = dexOfRules(rules);
    const abilities = dex.abilities.all().filter(legal(rules));
    const attackers = abilities.filter(ability => silent(rules, mk('Rattata', { ability: ability.name, moves: ['tackle'] }), holderOf())).map(ability => ability.id);
    const holders = abilities.filter(ability => silent(rules, mk('Rattata', { ability: 'Guts', moves: ['tackle'] }), holderOf(ability.name))).map(ability => ability.id);
    expect({ attackers, holders }).toEqual({ attackers: [...(rules.gen >= 7 ? ['longreach'] : []), 'magicguard'].sort(), holders: ['klutz'] });
  });
});

const guardHandlers = (move: { condition?: unknown }) => {
  const condition = (move.condition ?? {}) as Record<string, unknown>;
  return { protects: String(condition.onTryHit).includes('checkMoveMakesContact'), charges: String(condition.onHit).includes('checkMoveMakesContact') };
};
const guardMovesOf = (rules: RuleSet) => dexOfRules(rules).moves.all().filter(legal(rules))
  .filter(move => { const found = guardHandlers(move); return found.protects || found.charges; });

interface GuardScene {
  label: string;
  attacker: PokemonSet;
  before?: [holder: number, attacker: number];
  conservative?: string;
  statusOnly?: boolean;
  when?: RegExp;
}

const GUARD_MOVES: Record<string, string[]> = {
  gen5: [],
  gen6: ['kingsshield', 'spikyshield'],
  gen7: ['banefulbunker', 'beakblast', 'kingsshield', 'spikyshield'],
  gen8: ['banefulbunker', 'beakblast', 'kingsshield', 'obstruct', 'spikyshield'],
  gen9: ['banefulbunker', 'beakblast', 'burningbulwark', 'kingsshield', 'obstruct', 'silktrap', 'spikyshield'],
  gen9champions: ['banefulbunker', 'beakblast', 'burningbulwark', 'kingsshield', 'obstruct', 'silktrap', 'spikyshield'],
};

const attackerOf = (species: string, moves = ['tackle', 'safeguard', 'mist'], ability = 'No Ability', item = '') => mk(species, { ability, moves, item });
const GUARD_SCENES: GuardScene[] = [
  { label: 'a contact hit', attacker: attackerOf('Raticate', undefined, 'Guts') },
  { label: 'a Poison-type attacker', attacker: attackerOf('Nidoking', undefined, 'Rivalry') },
  { label: 'a Steel-type attacker', attacker: attackerOf('Aron', undefined, 'Rock Head') },
  { label: 'a Fire-type attacker', attacker: attackerOf('Charmander', undefined, 'Blaze') },
  { label: 'an attacker poisoned the turn before', attacker: attackerOf('Raticate', undefined, 'Guts'), before: [2, 1] },
  { label: 'an attacker behind Misty Terrain', attacker: attackerOf('Raticate', undefined, 'Guts'), before: [4, 1] },
  { label: 'an attacker behind Safeguard', attacker: attackerOf('Raticate', undefined, 'Guts'), before: [3, 2], statusOnly: true, conservative: 'Safeguard stands in the reading, the simulator lets the status through' },
  { label: 'an attacker behind Mist', attacker: attackerOf('Raticate', undefined, 'Guts'), before: [3, 3] },
  { label: 'an attacker that Traced Immunity', attacker: attackerOf('Ralts', undefined, 'Trace'), conservative: 'a copied ability is not read', when: /\[from\] ability: Trace/ },
  { label: 'a Magic Guard attacker', attacker: attackerOf('Clefable', ['playrough'], 'Magic Guard'), conservative: 'Magic Guard keeps its reading' },
  { label: 'an attacker whose ability a Skill Swap changed', attacker: attackerOf('Raticate', undefined, 'Guts'), before: [5, 1], conservative: 'a swapped ability is not read' },
];

function playGuard(rules: RuleSet, doubles: boolean, move: string, aimed: boolean, scene: GuardScene, item: string): string {
  const holder = mk('Snorlax', { ability: 'Immunity', moves: [move, 'toxic', 'splash', 'mistyterrain', 'skillswap'] });
  const attacker = { ...scene.attacker, item };
  const filler = () => mk('Chansey', { moves: ['splash'] });
  const format = `${rules.prefix}${doubles ? 'doubles' : ''}customgame`;
  const battle = new Battle({
    formatid: format as never, seed: [1, 2, 3, 4],
    p1: { name: 'Alpha', team: (doubles ? [holder, filler()] : [holder]) as never }, p2: { name: 'Beta', team: (doubles ? [attacker, filler()] : [attacker]) as never },
  });
  if (battle.requestState === 'teampreview') battle.makeChoices(`team ${doubles ? '12' : '1'}`, `team ${doubles ? '12' : '1'}`);
  const pick = (first: string) => (doubles ? `${first}, move 1` : first);
  const turns: [string, string][] = [];
  if (scene.before) {
    const [first, second] = scene.before;
    turns.push([pick(`move ${first}${doubles && (first === 2 || first === 5) ? ' 1' : ''}`), pick(`move ${second}${doubles && second === 1 ? ' 1' : ''}`)]);
  }
  turns.push([pick(`move 1${doubles && aimed ? ' 1' : ''}`), pick(`move 1${doubles ? ' 1' : ''}`)]);
  for (const [first, second] of turns) {
    const before = battle.turn;
    battle.makeChoices(first, second);
    if (!battle.ended && battle.turn === before) throw new Error(`choice not taken in ${format}: "${first}" / "${second}"`);
  }
  const lines = battle.log;
  return lines.filter((line, index) => !line.startsWith('|split|') && !lines[index - 1]?.startsWith('|split|')).join('\n');
}

function afterStrike(log: string, species: string): string[] {
  const lines = log.split('\n');
  const from = lines.map(line => line.startsWith(`|move|p2a: ${species}|`)).lastIndexOf(true);
  const rest = lines.slice(from + 1);
  const end = rest.indexOf('|');
  return end < 0 ? rest : rest.slice(0, end);
}
const untouched = (log: string, species: string) => !afterStrike(log, species)
  .some(line => new RegExp(`^\\|-(status|unboost|boost|fail|immune|activate|curestatus)\\|p2a: ${species}\\||^\\|-damage\\|p2a: ${species}\\|[^|]*\\|\\[from\\]`).test(line));
const reached = (log: string, species: string, charges: boolean) => (charges
  ? afterStrike(log, species).some(line => /^\|-damage\|p1a: Snorlax\|[^|]*$/.test(line))
  : afterStrike(log, species).some(line => line.startsWith('|-activate|p1a: Snorlax|move: Protect')));

const keepsReading = (scene: GuardScene, seeded: string, dex: RulesDex, moveName: string) => !!scene.conservative && (scene.when?.test(seeded) ?? true) &&
  (!scene.statusOnly || guardOf(dex, moveName)?.effect.kind === 'status');

function guardProblems(rules: RuleSet, doubles: boolean, move: { id: string; name: string }, exists: boolean): { problems: string[]; told: number } {
  const dex = dexOfRules(rules);
  const charges = !guardHandlers(move as never).protects;
  const problems: string[] = [];
  let told = 0;
  for (const scene of GUARD_SCENES) {
    const species = scene.attacker.species;
    let seeded: string;
    let inert: string;
    try {
      seeded = playGuard(rules, doubles, move.name, charges, scene, exists ? PADS : '');
      inert = playGuard(rules, doubles, move.name, charges, scene, INERT);
    } catch (error) {
      problems.push(`${move.name}, ${scene.label}: ${(error as Error).message}`);
      continue;
    }
    const padsTold = toldPads(seeded, species);
    if (padsTold) told++;
    if (toldPads(inert, species)) problems.push(`${move.name}, ${scene.label}: tells Protective Pads for an attacker the move punished`);
    const expected = exists && !rules.champions && !keepsReading(scene, seeded, dex, move.name) && reached(seeded, species, charges) &&
      !untouched(inert, species) && untouched(seeded, species);
    if (padsTold !== expected) problems.push(`${move.name}, ${scene.label}: ${padsTold ? 'tells' : 'does not tell'} Protective Pads, the simulator says ${expected ? 'yes' : 'no'}`);
  }
  return { problems, told };
}

describe('a contact hit into a protection move that punishes contact and leaves the attacker untouched tells Protective Pads', () => {
  for (const rules of RULESETS) {
    for (const doubles of [false, true]) {
      test(`${rules.name}, ${doubles ? 'doubles' : 'singles'}: the tell matches the simulator for every punishing move of the Dex`, () => {
        const padsEntry = dexOfRules(rules).items.get(PADS);
        const exists = padsEntry.exists && padsEntry.gen <= rules.gen;
        const found = guardMovesOf(rules);
        const results = found.map(move => guardProblems(rules, doubles, move, exists));
        expect(results.flatMap(result => result.problems)).toEqual([]);
        expect(found.map(move => move.id).sort()).toEqual(GUARD_MOVES[rules.prefix]);
        if (exists && !rules.champions) expect(results.reduce((sum, result) => sum + result.told, 0)).toBeGreaterThan(0);
      });
    }
  }
});

const ANNOUNCED = new Set(['mistysurge', 'trace', 'imposter']);

describe('the Dex lists what leaves an attacker untouched by a punishing move', () => {
  const silentWith = (rules: RuleSet, move: { name: string; id: string }, attacker: PokemonSet) => {
    const found = { label: move.id, attacker };
    const log = playGuard(rules, false, move.name, !guardHandlers(move as never).protects, found, attacker.item);
    return reached(log, attacker.species, !guardHandlers(move as never).protects) && untouched(log, attacker.species);
  };

  test.each(RULESETS)('$name: every ability that hides the effect is one the reading skips', rules => {
    const dex = dexOfRules(rules);
    const abilities = dex.abilities.all().filter(legal(rules)).filter(ability => !ability.isNonstandard || ability.isNonstandard === 'Past');
    const unread: string[] = [];
    for (const move of guardMovesOf(rules)) {
      const guard = guardOf(dex, move.name);
      if (!guard) { unread.push(`${move.name}: not found`); continue; }
      for (const ability of abilities) {
        const hides = silentWith(rules, move, attackerOf('Rattata', undefined, ability.name));
        const skipped = ['magicguard', 'longreach'].includes(ability.id) || ANNOUNCED.has(ability.id) || mayHideGuard(ability, guard);
        if (hides && !skipped) unread.push(`${move.name}: ${ability.name}`);
      }
    }
    expect(unread).toEqual([]);
  });

  test.each(RULESETS)('$name: Protective Pads is the one item that leaves the attacker untouched', rules => {
    const dex = dexOfRules(rules);
    const items = dex.items.all().filter(legal(rules)).filter(item => !item.isNonstandard);
    const silentItems = (move: { name: string; id: string }) => items.filter(item => silentWith(rules, move, attackerOf('Rattata', undefined, 'Guts', item.name))).map(item => item.id);
    for (const move of guardMovesOf(rules)) expect(silentItems(move)).toEqual(contactBreakers(dex, 'Tackle'));
  });
});

const handlerSource = (entry: object): string => Object.values(entry).map(value => {
  if (typeof value === 'function') return value.toString();
  return value && typeof value === 'object' && !Array.isArray(value) ? handlerSource(value) : '';
}).join('\n');
const swapsAbilities = (entry: object) => /\b(setAbility|skillSwap)\(/.test(handlerSource(entry));

const TARGETED = ['normal', 'any', 'adjacentFoe', 'adjacentAlly', 'adjacentAllyOrSelf'];
const PLAIN = 'Early Bird';
const OTHER = 'Swift Swim';

interface SwapScene { label: string; p1: PokemonSet[]; p2: PokemonSet[]; turn: [string, string] }

function missedChanges(rules: RuleSet, doubles: boolean, scene: SwapScene): { missed: string[]; changed: number } {
  const format = `${rules.prefix}${doubles ? 'doubles' : ''}customgame`;
  const battle = new Battle({ formatid: format as never, seed: [1, 2, 3, 4], p1: { name: 'Alpha', team: scene.p1 as never }, p2: { name: 'Beta', team: scene.p2 as never } });
  if (battle.requestState === 'teampreview') battle.makeChoices(`team ${orderOf(scene.p1)}`, `team ${orderOf(scene.p2)}`);
  battle.makeChoices(...scene.turn);
  const log = battle.log.filter((line, index) => !line.startsWith('|split|') && !battle.log[index - 1]?.startsWith('|split|'));
  const state = createInferrerState(log.map(readLine), 'p2');
  const watch = newGuardWatch();
  for (const line of state.lines) watchGuards(state, watch, line);
  const changed = (['p1', 'p2'] as const).flatMap(side => (side === 'p1' ? scene.p1 : scene.p2)
    .filter(set => battle[side].pokemon.some(mon => mon.name === set.name && mon.ability !== toId(set.ability))).map(set => `${side}: ${set.name}`));
  return { missed: changed.filter(key => !watch.changed.has(key)), changed: changed.length };
}

function swapScenes(doubles: boolean, kind: 'moves' | 'abilities', entry: { id: string; name: string; target?: string }): SwapScene[] {
  const pick = (first: string, second = 'move 1') => (doubles ? `${first}, ${second}` : first);
  const filler = (ability = PLAIN, moves = ['splash']) => mk('Chansey', { ability, moves });
  const side = (lead: PokemonSet, ally?: PokemonSet) => (doubles ? [lead, ally ?? filler()] : [lead]);
  const foe = () => mk('Snorlax', { ability: OTHER, moves: ['splash'] });
  if (kind === 'moves') {
    const aimed = TARGETED.includes(entry.target ?? '') && doubles ? 'move 1 1' : 'move 1';
    return [{ label: `${entry.name} at the foe`, p1: side(mk('Rattata', { ability: PLAIN, moves: [entry.name] })), p2: side(foe()), turn: [pick(aimed), pick('move 1')] }];
  }
  const holder = mk('Raticate', { ability: entry.name, moves: ['splash'] });
  const scenes: SwapScene[] = [
    { label: `${entry.name} hit by a contact move`, p1: side(mk('Rattata', { ability: PLAIN, moves: ['bite'] })), p2: side(holder), turn: [pick(doubles ? 'move 1 1' : 'move 1'), pick('move 1')] },
    { label: `${entry.name} leading into a foe`, p1: side(holder), p2: side(foe()), turn: [pick('move 1'), pick('move 1')] },
  ];
  if (doubles) {
    const exploder = filler(OTHER, ['explosion']);
    scenes.push({ label: `${entry.name} beside an ally that faints`, p1: side(holder, exploder), p2: side(foe()), turn: ['move 1, move 1', 'move 1, move 1'] });
  }
  return scenes;
}

describe('a move or ability that changes an ability is a changed ability for the contact tell', () => {
  for (const rules of RULESETS) {
    for (const doubles of [false, true]) {
      test(`${rules.name}, ${doubles ? 'doubles' : 'singles'}: every body the simulator gave another ability is in the tell's changed set`, () => {
        const dex = dexOfRules(rules);
        const problems: string[] = [];
        let found = 0;
        let swapped = 0;
        for (const kind of ['moves', 'abilities'] as const) {
          for (const entry of dex[kind].all().filter(legal(rules)).filter(swapsAbilities)) {
            found++;
            let exercised = 0;
            for (const scene of swapScenes(doubles, kind, entry as never)) {
              try {
                const { missed, changed } = missedChanges(rules, doubles, scene);
                exercised += changed;
                for (const key of missed) problems.push(`${scene.label}: the simulator changed ${key} and the tell does not know`);
              } catch (error) {
                problems.push(`${scene.label}: ${(error as Error).message}`);
              }
            }
            if (exercised === 0 && doubles) problems.push(`${entry.name}: no scene changed an ability`);
            if (exercised > 0) swapped++;
          }
        }
        expect(problems).toEqual([]);
        expect(found).toBeGreaterThan(0);
        expect(swapped).toBeGreaterThan(found / 2);
      });
    }
  }
});
