import { describe, expect, test } from 'vitest';
import type { Battle, PokemonSet } from '@pkmn/sim';
import { parseReplayLogWithObservations, rulesDex, undisguisedLog } from '@fulllifegames/replay-core';
import { buildForcedSwitchChoice } from '../src/branch/corrections';
import { forcedAnswersOf } from '../src/branch/forced-request';
import { revivingSlots } from '../src/forward/request-reviving';
import { collectForcedSwitchSpecies, parseTurnBlocks } from '../src/branch/protocol-choices';
import { forceSwitches } from '../src/branch/forced-slots';
import { branchLogForPosition } from '../src/branch/log-sync';
import { reconstructBranchRuntime } from '../src/branch/runtime';
import { buildChoiceLockContext } from '../src/choice-lock';
import type { SimBattle } from '../src/branch/types';
import { parseLeadSpecies } from '../src/played';
import { replacementRounds } from '../src/replacement-rounds';
import { loadSimMods } from '../src/forward/sim-mods';
import { mon, RULES, type Mode, type Rules } from './dice-fixtures';
import { dexOfRules, SWEEP_CASES, sweepMoves, type DexMove } from './dice-sweep-support';
import { battleOf } from './power-oracle';
import { sweepSelection } from './dice-fixtures';

// The simulator's `default` revives the first fainted body; the log's `-heal ... [from] move:` line names the one.
await loadSimMods('gen9championsou');

const DEX = rulesDex(9);
const simOf = (battle: Battle): SimBattle => battle as unknown as SimBattle;

describe('the forced list: slots and revives', () => {
  const heal = (side: string, name: string, from = 'Revival Blessing') => `|-heal|${side}: ${name}|49/100|[from] move: ${from}`;

  test('a revive line is an entry of its own, with no slot; the log orders the entries', () => {
    const lines = [
      '|move|p1a: Pawmot|Revival Blessing|p1a: Pawmot', heal('p1', 'Samurott'),
      '|move|p2a: Gliscor|U-turn|p1a: Pawmot', '|switch|p2a: Tinkaton|Tinkaton, F|100/100',
    ];
    const list = collectForcedSwitchSpecies(lines, [], 'p1', DEX);
    expect(list).toEqual(['Samurott']);
    expect(forcedAnswersOf(list)).toEqual([{ slot: null, revive: true, request: 0 }]);
    expect(collectForcedSwitchSpecies(lines, [], 'p2', DEX)).toEqual(['Tinkaton']);
  });

  test('a heal of an active body, or by an item, is no revive', () => {
    const lines = [
      '|-heal|p1a: Pawmot|49/100|[from] move: Wish|[wisher] Pawmot', '|-heal|p1: Pawmot|100/100|[from] item: Leftovers',
      '|-heal|p1b: Blissey|60/100|[from] move: Recover',
    ];
    expect(collectForcedSwitchSpecies(lines, [], 'p1', DEX)).toEqual([]);
  });

  test('doubles: the replacements after the upkeep come in slot order, each entry with its slot', () => {
    const post = ['|switch|p2b: Miraidon|Miraidon, L50|100/100', '|switch|p2a: Ditto|Ditto, L50|100/100'];
    const list = collectForcedSwitchSpecies([], post, 'p2', DEX);
    expect(list).toEqual(['Ditto', 'Miraidon']);
    expect(forcedAnswersOf(list)?.map(answer => answer.slot)).toEqual([0, 1]);
  });

  test('a slot that repeats starts the next request; the requests keep their order', () => {
    const post = ['|switch|p1b: Rotom|Rotom', '|switch|p1a: Heatran|Heatran', '|switch|p1a: Gengar|Gengar'];
    const list = collectForcedSwitchSpecies([], post, 'p1', DEX);
    expect(list).toEqual(['Heatran', 'Rotom', 'Gengar']);
    expect(forcedAnswersOf(list)?.map(answer => answer.slot)).toEqual([0, 1, 0]);
  });

  test('before the upkeep each request is one entry, in the log order', () => {
    const pre = [
      '|move|p1a: Scizor|U-turn|p2a: Snorlax', '|switch|p1a: Heatran|Heatran|100/100[from] U-turn',
    ];
    expect(forcedAnswersOf(collectForcedSwitchSpecies(pre, [], 'p1', DEX))?.map(answer => answer.slot)).toEqual([0]);
  });

  test('an array another module made has no record and reads as before', () => {
    expect(forcedAnswersOf(['Ditto'])).toBeUndefined();
  });
});

function publicLog(battle: Battle): string[] {
  const out: string[] = [];
  for (let index = 0; index < battle.log.length; index++) {
    if (battle.log[index].startsWith('|split|')) { out.push(battle.log[index + 2]); index += 2; } else out.push(battle.log[index]);
  }
  return out;
}

const blocksOf = (battle: Battle) => {
  const lines = publicLog(battle);
  if (!/^\|turn\|/.test(lines[lines.length - 1])) lines.push(`|turn|${battle.turn + 1}`);
  return parseTurnBlocks(lines.join('\n')).turns;
};

const AIMED = new Set(['normal', 'any', 'adjacentFoe']);
const ALLY = new Set(['adjacentAlly', 'adjacentAllyOrSelf']);

interface ReviveBoard { battle: Battle; party: string[]; click: string }

function reviveBoard(rules: Rules, mode: Mode, move: DexMove): ReviveBoard {
  const body = (species: string, moves: string[]) => mon(rules, { species, moves, gender: 'M' });
  const user = body('Snorlax', [move.id, 'splash']);
  const rest = mode === 'singles'
    ? ['Blissey', 'Chansey', 'Pikachu'] : ['Blissey', 'Chansey', 'Pikachu', 'Raichu'];
  const p1 = [user, ...rest.map(species => body(species, ['splash']))];
  const foes = mode === 'singles' ? [body('Vaporeon', ['splash'])] : [body('Vaporeon', ['splash']), body('Vaporeon', ['splash'])];
  const battle = battleOf(mode === 'singles' ? rules.singles : rules.doubles!, p1, foes);
  const side = battle.sides[0];
  const bench = side.pokemon.slice(side.active.length);
  const fainted = [bench[0], bench[bench.length - 1]];
  for (const pokemon of fainted) { pokemon.hp = 0; pokemon.faint(); }
  battle.resolveFaints();
  const aim = AIMED.has(move.target) ? ' 1' : ALLY.has(move.target) ? ' -2' : '';
  return { battle, party: side.pokemon.map(pokemon => pokemon.name), click: mode === 'singles' ? 'move 1' : `move 1${aim}, move 1` };
}

const foeClick = (mode: Mode) => (mode === 'singles' ? 'move 1' : 'move 1, move 1');

function playTurn(board: ReviveBoard, mode: Mode, target?: number): { revived: boolean; answer: string | null } {
  const { battle } = board;
  expect(battle.choose('p1', board.click)).toBe(true);
  expect(battle.choose('p2', foeClick(mode))).toBe(true);
  let revived = false;
  let answer: string | null = null;
  for (let guard = 0; guard < 4 && !battle.ended; guard++) {
    const pending = battle.sides.filter(side => side.requestState === 'switch' && !side.isChoiceDone());
    if (pending.length === 0) break;
    for (const side of pending) {
      const reviving = revivingSlots(simOf(battle).sides[side.n]);
      if (side.n === 0 && reviving.some(Boolean) && target !== undefined) {
        revived = true;
        const needs = forceSwitches(simOf(battle), 0);
        answer = needs.map((need) => (need ? `switch ${target}` : 'pass')).join(', ');
        expect(battle.choose('p1', answer), `${answer}: ${side.choice.error}`).toBe(true);
      } else {
        revived ||= reviving.some(Boolean);
        battle.choose(side.id, 'default');
      }
    }
  }
  return { revived, answer };
}

function stopAtPrompt(board: ReviveBoard, mode: Mode): boolean {
  const { battle } = board;
  battle.choose('p1', board.click);
  battle.choose('p2', foeClick(mode));
  return revivingSlots(simOf(battle).sides[0]).some(Boolean);
}

describe('the revive answer, every Dex move with a slot condition', () => {
  for (const { rules, mode, name } of SWEEP_CASES) {
    test(name, () => {
      const { moves } = sweepMoves(rules, move => !!move.slotCondition, false);
      if (rules.generation >= 3) expect(moves.length, 'the rule set has moves with a slot condition').toBeGreaterThan(0);
      let revivers = 0;
      for (const move of moves) {
        const board = reviveBoard(rules, mode, move);
        const lastSlot = board.party.length;
        const { revived, answer } = playTurn(board, mode, lastSlot);
        const dex = dexOfRules(rules);
        const lists = blocksOf(board.battle).map(block => collectForcedSwitchSpecies(block.preUpkeep, block.postUpkeep, 'p1', dex));
        const entries = lists.flatMap(list => forcedAnswersOf(list)?.filter(entry => entry.revive) ?? []);
        const benchHeals = publicLog(board.battle).filter(line => /^\|-heal\|p1: [^|]+\|[^|]*\|\[from\] move: /.test(line));
        expect(entries.length > 0, `${name} ${move.id}: a revive entry iff the request carried reviving`).toBe(revived);
        expect(benchHeals.length > 0, `${name} ${move.id}: a heal line on a bench body iff the request carried reviving`).toBe(revived);
        if (!revived) continue;
        revivers++;
        expect(benchHeals[0]).toContain(`p1: ${board.party[lastSlot - 1]}|`);
        const list = lists.find(entry => forcedAnswersOf(entry)?.some(item => item.revive))!;
        expect(list).toEqual([board.party[lastSlot - 1]]);
        const fresh = reviveBoard(rules, mode, move);
        expect(stopAtPrompt(fresh, mode)).toBe(true);
        expect(buildForcedSwitchChoice(simOf(fresh.battle), 0, list, { current: 0 })).toBe(answer);
        const blind = reviveBoard(rules, mode, move);
        stopAtPrompt(blind, mode);
        const first = blind.battle.sides[0].active.length + 1;
        const shape = forceSwitches(simOf(blind.battle), 0).map(need => (need ? `switch ${first}` : 'pass')).join(', ');
        expect(buildForcedSwitchChoice(simOf(blind.battle), 0, [], { current: 0 })).toBe(shape);
      }
      expect(revivers > 0).toBe(rules.generation === 9);
    }, 120_000);
  }
});

describe('a replacement request is not a revive request', () => {
  test('singles: a revive line in the list is dropped by a replacement request, which takes the next switch', () => {
    const rules = RULES[8];
    const body = (species: string, moves: string[]) => mon(rules, { species, moves, gender: 'M' });
    const battle = battleOf(rules.singles, [body('Snorlax', ['splash']), body('Chansey', ['splash']), body('Pikachu', ['splash'])], [body('Vaporeon', ['surf'])]);
    battle.sides[0].active[0].hp = 1;
    battle.choose('p1', 'move 1');
    battle.choose('p2', 'move 1');
    expect(battle.sides[0].requestState).toBe('switch');
    expect(revivingSlots(simOf(battle).sides[0])).toEqual([false]);
    const list = collectForcedSwitchSpecies(['|-heal|p1: Pikachu|49/100|[from] move: Revival Blessing'], ['|switch|p1a: Chansey|Chansey, F|100/100'], 'p1', DEX);
    expect(list).toEqual(['Pikachu', 'Chansey']);
    const cursor = { current: 0 };
    expect(buildForcedSwitchChoice(simOf(battle), 0, list, cursor)).toBe('switch 2');
    expect(cursor.current).toBe(2);
  });
});

interface SlotBoard { battle: Battle; holder: string }

function slotBoard(rules: Rules, ability: string): SlotBoard {
  const body = (species: string, moves: string[], extra: Record<string, string> = {}) => ({ ...mon(rules, { species, moves, gender: 'M' }), ...extra });
  const p1 = [body('Snorlax', ['earthquake', 'swift']), body('Blissey', ['splash'])];
  const p2 = [
    body('Snorlax', ['splash']), body('Pikachu', ['splash']),
    body('Dragonite', ['splash'], { ability }), body('Vaporeon', ['splash']), body('Raichu', ['splash']),
  ];
  const battle = battleOf(rules.doubles!, p1, p2);
  for (const pokemon of battle.sides[1].active) pokemon.hp = 1;
  battle.choose('p1', 'move 1, move 1');
  battle.choose('p2', 'move 1, move 1');
  return { battle, holder: 'Dragonite' };
}

const ORDERS = { 'holder in a': 'switch 3, switch 4', 'holder in b': 'switch 4, switch 3' } as const;

// The window starts at the first `|switch|p2` line after the last faint of p2, so a disguise line is compared too.
const enteringLines = (battle: Battle): string[] => {
  const lines = publicLog(battle);
  const lastFaint = lines.reduce((last, line, index) => (line.startsWith('|faint|p2') ? index : last), -1);
  const from = lines.findIndex((line, index) => index > lastFaint && line.startsWith('|switch|p2'));
  return lines.slice(from).filter(line => line !== '|' && !/^\|(t:|turn|upkeep)(\||$)/.test(line)).map(line => line.replace(/\|(p[12])[ab]:/g, '|$1:'));
};

function forcedAnswer(rules: Rules, ability: string, order: keyof typeof ORDERS) {
  const ref = slotBoard(rules, ability);
  expect(ref.battle.sides[1].requestState).toBe('switch');
  expect(forceSwitches(simOf(ref.battle), 1)).toEqual([true, true]);
  expect(ref.battle.choose('p2', ORDERS[order]), `${ORDERS[order]}: ${ref.battle.sides[1].choice.error}`).toBe(true);
  const entered = enteringLines(ref.battle);
  // The log proves a disguise only where a hit breaks it.
  expect(ref.battle.choose('p1', 'move 2, move 1') && ref.battle.choose('p2', 'default')).toBe(true);
  const block = blocksOf(ref.battle).find(entry => entry.postUpkeep.some(line => line.startsWith('|switch|p2')))!;
  const switches = [...block.preUpkeep, ...block.postUpkeep].filter(line => line.startsWith('|switch|p2'));
  expect(switches.length).toBe(2);
  const list = collectForcedSwitchSpecies(block.preUpkeep, block.postUpkeep, 'p2', dexOfRules(rules));
  expect(list.length).toBe(2);
  const fresh = slotBoard(rules, ability);
  const choice = buildForcedSwitchChoice(simOf(fresh.battle), 1, list, { current: 0 })!;
  return { entered, fresh, choice };
}

function slotCase(rules: Rules, ability: string, order: keyof typeof ORDERS): void {
  const { entered, fresh, choice } = forcedAnswer(rules, ability, order);
  expect(choice, `${rules.name} ${ability} ${order}: the answer names each body's slot`).toBe(ORDERS[order]);
  expect(fresh.battle.choose('p2', choice)).toBe(true);
  expect(enteringLines(fresh.battle)).toEqual(entered);
}

describe('a forced replacement enters the slot the log names', () => {
  // Gens 3 and 4 ask one slot per request (the simulator replaces a fainted body first): no pair to order.
  for (const rules of RULES.filter(entry => entry.doubles && entry.generation >= 5)) {
    test(`${rules.name}: both orders of the two bodies`, () => {
      for (const order of Object.keys(ORDERS) as (keyof typeof ORDERS)[]) slotCase(rules, 'noability', order);
    });
  }

  test('the log writes the faster body first, and the list puts the slots in order', () => {
    const ref = slotBoard(RULES[8], 'noability');
    ref.battle.choose('p2', ORDERS['holder in a']);
    const switches = publicLog(ref.battle).filter(line => line.startsWith('|switch|p2'));
    expect(switches.map(line => line.split('|')[2].slice(0, 3)).slice(2)).toEqual(['p2b', 'p2a']);
    const block = blocksOf(ref.battle).find(entry => entry.postUpkeep.length > 0)!;
    const list = collectForcedSwitchSpecies(block.preUpkeep, block.postUpkeep, 'p2', DEX);
    expect(list).toEqual(['Dragonite', 'Vaporeon']);
  });

  test('the log leaves one slot empty: the other slot takes a different body', () => {
    for (const rules of RULES.filter(entry => entry.doubles && entry.generation >= 5)) {
      for (const slot of [0, 1]) {
        const fresh = slotBoard(rules, 'noability');
        const line = `|switch|p2${'ab'[slot]}: Vaporeon|Vaporeon, M|100/100`;
        const choice = buildForcedSwitchChoice(simOf(fresh.battle), 1, collectForcedSwitchSpecies([], [line], 'p2', DEX), { current: 0 })!;
        const slots = choice.split(', ').map(part => part.replace('switch ', ''));
        expect(slots[slot], `${rules.name}: the logged body goes to its slot`).toBe('4');
        expect(new Set(slots).size, `${rules.name}: ${choice}`).toBe(2);
        expect(fresh.battle.choose('p2', choice), `${rules.name}: ${choice}`).toBe(true);
      }
    }
  });

  test('a plain list reads in log order, and the fallback skips the body another slot took', () => {
    const fresh = slotBoard(RULES[8], 'noability');
    expect(buildForcedSwitchChoice(simOf(fresh.battle), 1, ['Vaporeon', 'Dragonite'], { current: 0 })).toBe('switch 4, switch 3');
    expect(buildForcedSwitchChoice(simOf(fresh.battle), 1, ['Dragonite'], { current: 0 })).toBe('switch 3, switch 4');
    expect(buildForcedSwitchChoice(simOf(fresh.battle), 1, [], { current: 0 })).toBe('switch 3, switch 4');
  });
});

// The abilities whose Dex entry disguises the holder on entry: a BeforeSwitchIn handler.
const disguisesOf = (abilities: readonly { id: string }[]): string[] =>
  abilities.filter(ability => typeof (ability as { onBeforeSwitchIn?: unknown }).onBeforeSwitchIn === 'function').map(ability => ability.id);

const slotAbilities = (rules: Rules) => {
  const dex = dexOfRules(rules);
  const abilities = dex.abilities.all().filter(ability => ability.exists && ability.gen <= dex.gen && (ability.isNonstandard === null || ability.isNonstandard === undefined));
  return { dex, abilities, disguises: disguisesOf(abilities) };
};
const SLOT_RULES = RULES.filter(entry => entry.doubles && entry.generation >= 5).map(entry => [entry.name, entry] as const);

describe('the abilities whose switch-in depends on the slot', () => {
  test.each(SLOT_RULES)('%s', (_, rules) => {
    const { dex, abilities, disguises } = slotAbilities(rules);
    const rest = abilities.filter(ability => !disguises.includes(ability.id));
    const sample = new Set(sweepSelection(rest, 'moves').map(ability => ability.id));
    if (dex.abilities.get('imposter').exists) sample.add('imposter');
    const dependent: string[] = [];
    for (const id of sample) {
      const [inA, inB] = (Object.keys(ORDERS) as (keyof typeof ORDERS)[]).map(order => {
        const board = slotBoard(rules, id);
        board.battle.choose('p2', ORDERS[order]);
        return enteringLines(board.battle).filter(line => !/^\|switch\|/.test(line)).join('\n');
      });
      if (inA !== inB) dependent.push(id);
      for (const order of Object.keys(ORDERS) as (keyof typeof ORDERS)[]) slotCase(rules, id, order);
    }
    expect(dependent).toContain('imposter');
  }, 300_000);
});

describe('a disguised holder takes its slot', () => {
  test.each(SLOT_RULES)('%s: the holder takes the slot where the log shows its disguise', (_, rules) => {
    const { disguises } = slotAbilities(rules);
    expect(disguises.length).toBeGreaterThan(0);
    for (const id of disguises) for (const order of Object.keys(ORDERS) as (keyof typeof ORDERS)[]) slotCase(rules, id, order);
  }, 60_000);
});

const DISGUISE_RULES = RULES.filter(rules => rules.generation >= 5).flatMap(rules => (['singles', 'doubles'] as const).filter(mode => rules[mode]).map(mode => ({ rules, mode, name: `${rules.name} ${mode}` })));
const WAYS = ['lead', 'switch', 'replacement', 'drag'] as const;

// `wore`: the disguise the holder wears at the start of each turn it stands in.
interface Stage { battle: Battle; p1: PokemonSet[]; p2: PokemonSet[]; wore: Map<number, string | undefined> }

function playDisguise(rules: Rules, mode: Mode, way: typeof WAYS[number], ability: string): Stage {
  const doubles = mode === 'doubles';
  const body = (species: string, moves: string[], extra: Partial<PokemonSet> = {}) => ({ ...mon(rules, { species, moves, gender: 'M' }), name: `The ${species}`, ...extra });
  const holder = body('Dragonite', ['harden', 'withdraw'], { ability });
  const front = body('Snorlax', ['splash']);
  const mate = body('Pikachu', ['splash', 'growl']);
  const last = body('Raichu', ['growl', 'splash']);
  const p1 = [body('Snorlax', ['splash', 'swift', 'roar', 'seismictoss']), ...(doubles ? [body('Blissey', ['splash'])] : [])];
  const p2 = [...(way === 'lead' ? [holder] : [front]), ...(doubles ? [mate] : []), ...(way === 'lead' ? [] : [holder]), last];
  const battle = battleOf(rules[mode]!, p1, p2);
  const side = battle.sides[1];
  const stage: Stage = { battle, p1, p2, wore: new Map() };
  const note = () => {
    const at = side.active.find(active => active.name === holder.name);
    if (at) stage.wore.set(battle.turn, at.illusion?.name);
  };
  const turn = (foe: string, own: string) => {
    expect(battle.choose('p1', doubles ? `${foe}, move 1` : foe), battle.sides[0].choice.error).toBe(true);
    expect(battle.choose('p2', doubles ? `${own}, move 1` : own), side.choice.error).toBe(true);
    if (side.requestState === 'switch') expect(battle.choose('p2', doubles ? 'switch 3, pass' : 'switch 2')).toBe(true);
    note();
  };
  note();
  const aim = doubles ? ' 1' : '';
  if (way === 'switch') turn('move 1', `switch ${doubles ? 3 : 2}`);
  if (way === 'replacement') for (let guard = 0; guard < 12 && !side.active[0].illusion; guard++) turn(`move 4${aim}`, 'move 1');
  if (way === 'drag') for (let guard = 0; guard < 12 && !side.active[0].illusion; guard++) turn(`move 3${aim}`, 'move 1');
  turn('move 1', 'move 1');
  turn('move 1', 'move 2');
  turn('move 2', 'move 1');
  turn('move 1', 'move 2');
  turn('move 1', `switch ${side.pokemon.findIndex(pokemon => pokemon.name === last.name) + 1}`);
  turn('move 1', 'move 1');
  return stage;
}

async function rebuilt(rules: Rules, mode: Mode, log: string, p1: PokemonSet[], p2: PokemonSet[], target?: number) {
  const { snapshots, observations } = parseReplayLogWithObservations(log);
  const snapshotFor = (turn: number) => snapshots[turn - 1] ?? null;
  const last = target ?? parseTurnBlocks(log).turns.at(-1)!.turn;
  const seen: Stage['wore'] = new Map();
  const runtime = await reconstructBranchRuntime({
    format: rules[mode]!, p1Team: p1, p2Team: p2, replayLog: log, targetTurn: last, snapshot: snapshotFor(last),
    choiceLocks: buildChoiceLockContext(log, { p1Team: p1, p2Team: p2 }, observations),
    capturePositions: { snapshotFor, onPosition: (turn, board) => {
      const body = board.sides[1].active.find(active => active.name === 'The Dragonite');
      if (body) seen.set(turn, body.illusion?.name);
    } },
  });
  return { runtime, seen };
}

const entriesOf = (lines: string[]) => lines.filter(line => /^\|(switch|drag|replace)\|/.test(line));

describe('the rebuild seats the holder of a disguise and the simulator dresses it', () => {
  test.each(DISGUISE_RULES)('$name: every way in, at every turn of the disguise and after it', async ({ rules, mode }) => {
    const { disguises } = slotAbilities(rules);
    expect(disguises.length).toBeGreaterThan(0);
    for (const id of disguises) for (const way of WAYS) {
      const { battle, p1, p2, wore } = playDisguise(rules, mode, way, id);
      const where = `${id} ${way}`;
      const dressed = [...wore.values()].filter(Boolean).length;
      expect([dressed >= 3, wore.size - dressed >= 2], `${where}: the scene holds the disguise, then breaks it`).toEqual([true, true]);
      const log = publicLog(battle).join('\n');
      if (way === 'lead') expect(parseLeadSpecies(log).p2[0]).toBe('Dragonite');
      if (way === 'replacement') expect(replacementRounds(log)[0].species.p2).toEqual(['Dragonite']);
      const { runtime, seen } = await rebuilt(rules, mode, log, p1, p2);
      expect(runtime.choiceErrors.count, `${where}: ${runtime.choiceErrors.last}`).toBe(0);
      expect([...seen], where).toEqual([...wore].filter(([turn]) => turn < battle.turn));
      const played = (lines: string[]) => lines.filter(line => /^\|(switch|drag|move|replace|faint)\|/.test(line));
      const upTo = log.slice(0, log.indexOf(`|turn|${battle.turn}`)).split('\n');
      expect(played(publicLog(runtime.battleStream.battle as Battle)), where).toEqual(played(upTo));
      expect(played(runtime.log), `${where}: the branch log`).toEqual(played(upTo));
    }
  }, 300_000);

  test.each(DISGUISE_RULES)('$name: a team in another party order gets the order the disguise proves', async ({ rules, mode }) => {
    const { battle, p1, p2, wore } = playDisguise(rules, mode, 'lead', slotAbilities(rules).disguises[0]);
    const party = [...p2, { ...p2[p2.length - 1], name: 'The Chansey', species: 'Chansey' }];
    const log = publicLog(battle).join('\n');
    const { seen } = await rebuilt(rules, mode, log, p1, party);
    expect([...seen]).toEqual([...wore].filter(([turn]) => turn < battle.turn));
    const { runtime } = await rebuilt(rules, mode, log, p1, party, 2);
    expect(entriesOf(runtime.log)).toEqual(entriesOf(log.slice(0, log.indexOf('|turn|2')).split('\n')));
    const board = runtime.battleStream.battle!;
    const holder = board.sides[1].active[0];
    holder.illusion = board.sides[1].pokemon.find(body => body.name === 'The Chansey')!;
    expect(branchLogForPosition(log, 2, board).filter(line => line.startsWith('|switch|p2a')).map(line => line.split('|')[2]), 'a disguise the log does not show gets its line').toEqual(['p2a: The Raichu', 'p2a: The Chansey']);
  }, 60_000);

  test.each(DISGUISE_RULES)('$name: a holder the log shows openly wears nothing', async ({ rules, mode }) => {
    const { battle, p1, p2, wore } = playDisguise(rules, mode, 'lead', slotAbilities(rules).disguises[0]);
    const log = undisguisedLog(publicLog(battle).join('\n'));
    const { runtime, seen } = await rebuilt(rules, mode, log, p1, p2);
    expect([...seen]).toEqual([...wore.keys()].filter(turn => turn < battle.turn).map(turn => [turn, undefined]));
    expect(entriesOf(runtime.log)).toEqual(entriesOf(log.split('\n')));
  }, 60_000);
});
