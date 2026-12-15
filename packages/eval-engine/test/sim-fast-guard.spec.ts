import * as esm from '@pkmn/sim';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { advancePositionWithLog, createRootPosition, legalChoices, positionBattle } from '../src/forward-model';
import { deserializeFromParsed, parseSearchState } from '../src/forward/parsed-state';
import { forkBattle } from '../src/forward/position';
import { restoreSideInvariants, serializeBattleStable } from '../src/forward/serialize';
import { resetClosuresForTests, sharedClasses } from '../src/forward/sim-fast/clone';
import { compileClosures } from '../src/forward/sim-fast/clone-plan';
import { guardPasses, hashSources, PINNED_SIM_HASHES, setPinnedHashes } from '../src/forward/sim-fast/guard';
import { adoptTemplate, copyBattle, setTemplateHook } from '../src/forward/sim-fast/index';
import {
  configureSimFast, resetSimFastForTests, SIM_FAST_LEVERS, simFastStatus, takeSimFastReport, type SimFastLever,
} from '../src/forward/sim-fast/state';
import { deepKeyLists, loadPositions, ownKeyLists, SEEDS, stableLog, withSimFast } from './sim-fast-helpers';

const require = createRequire(import.meta.url);
const cjs = require('@pkmn/sim') as typeof esm;
const SIM_BUILD = join(dirname(require.resolve('@pkmn/sim')), '..', '..');
const positions = loadPositions();

afterEach(() => {
  setPinnedHashes(null);
  resetClosuresForTests();
  resetSimFastForTests();
});

const protosOf = (sim: typeof esm) => {
  const probe = new sim.Battle({ formatid: sim.toID('gen9customgame') });
  return {
    battle: sim.Battle.prototype, pokemon: sim.Pokemon.prototype, side: sim.Side.prototype, field: Object.getPrototypeOf(probe.field) as object,
    queue: Object.getPrototypeOf(probe.queue) as object, actions: Object.getPrototypeOf(probe.actions) as object,
    state: Object.getPrototypeOf(sim.State) as object, formats: Object.getPrototypeOf(sim.Dex.formats) as object,
  };
};

const TEAM = esm.Teams.pack([
  { name: 'A', species: 'Pikachu', item: '', ability: 'Static', moves: ['thunderbolt'], nature: 'Hardy', evs: {}, ivs: {}, level: 50, gender: '' },
  { name: 'B', species: 'Eevee', item: '', ability: 'Run Away', moves: ['tackle'], nature: 'Hardy', evs: {}, ivs: {}, level: 50, gender: '' },
] as unknown as esm.PokemonSet[]);

function twoBattles(formatid: string): [esm.Battle, esm.Battle] {
  const make = () => new esm.Battle({ formatid: esm.toID(formatid), seed: '1,2,3,4', p1: { name: 'x', team: TEAM }, p2: { name: 'y', team: TEAM } });
  return [make(), make()];
}

const NOT_BATTLE_STATE = new Set([
  'sim/side.mjs req', // an entry of side.activeRequest, which the standard fork rebuilds (state.mjs:112-126)
  'sim/team-validator.mjs this',
]);

function closures(a: object, b: object): string[] {
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  return Object.keys(left).filter(key => typeof left[key] === 'function' && left[key] !== right[key]).sort();
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : path.endsWith('.mjs') ? [path] : [];
  });
}

const CENSUS_FORMATS = ['gen1customgame', 'gen2customgame', 'gen3customgame', 'gen4customgame', 'gen5customgame', 'gen6customgame',
  'gen7customgame', 'gen8customgame', 'gen9customgame', 'gen9doublescustomgame'];

type Member = [species: string, item: string, moves: string[]];
const CENSUS_SIDES: [Member[], Member[]] = [
  [['Mew', '', ['Thief', 'Trick', 'Mirror Move', 'Metronome']], ['Clefable', 'Sitrus Berry', ['Metronome', 'Trick', 'Body Slam', 'Thief']],
    ['Chansey', 'Leftovers', ['Soft-Boiled', 'Seismic Toss', 'Mirror Move', 'Thief']]],
  [['Snorlax', 'Leftovers', ['Rollout', 'Body Slam', 'Thief', 'Rest']], ['Golem', 'Sitrus Berry', ['Rollout', 'Explosion', 'Earthquake', 'Trick']],
    ['Pidgeot', 'Choice Scarf', ['Mirror Move', 'Double-Edge', 'Thief', 'Quick Attack']]],
];

function censusRoot(formatid: string): string {
  const dex = esm.Dex.forFormat(esm.Dex.formats.get(formatid));
  const has = (effect: { exists: boolean; gen: number }) => effect.exists && effect.gen <= dex.gen;
  const team = (members: Member[]) => esm.Teams.pack(members.map(([species, item, moves]) => ({
    name: species, species, item: has(dex.items.get(item)) ? item : '', ability: 'No Ability', moves: moves.filter(move => has(dex.moves.get(move))),
    nature: 'Hardy', gender: '', evs: { hp: 84, atk: 84, def: 84, spa: 84, spd: 84, spe: 84 },
    ivs: { hp: 30, atk: 30, def: 30, spa: 30, spd: 30, spe: 30 }, level: 100,
  })) as unknown as esm.PokemonSet[]);
  const battle = new esm.Battle({
    formatid: esm.toID(formatid), seed: '1,2,3,4', p1: { name: 'Alpha', team: team(CENSUS_SIDES[0]) }, p2: { name: 'Beta', team: team(CENSUS_SIDES[1]) },
  });
  expect(battle.format.exists, formatid).toBe(true);
  if (battle.sides.some(side => side.requestState === 'teampreview')) {
    battle.choose('p1', 'team 123');
    battle.choose('p2', 'team 123');
  }
  return JSON.stringify(esm.State.serializeBattle(battle));
}

const CENSUS_DRIFT: readonly string[] = [
  'battle.lastMove +ignoreAbility=undefined', 'battle.lastMove +isExternal=undefined',
  'battle.lastMove +pranksterBoosted=undefined', 'battle.lastMove +totalDamage=undefined', 'battle.lastMove -ignoreAbility',
  'battle.lastMove.secondaries.# +category', 'battle.lastMove.secondaries.# +flags', 'battle.lastMove.secondaries.# +type',
  'battle.lastMove.secondaries.#.flags +object', 'battle.queue.list.# +maxMove=undefined',
  'battle.queue.list.# +terastallize=undefined', 'battle.queue.list.# +zmove=undefined',
  'side#.lastEnemyMove.secondaries.# +category', 'side#.lastEnemyMove.secondaries.# +type',
  'side#.lastMove.secondaries.# +category', 'side#.lastMove.secondaries.# +type',
  'side#.pokemon#.attackedBy.# +damageValue=undefined', 'side#.pokemon#.lastMove +ignoreAbility=undefined',
  'side#.pokemon#.lastMove +isExternal=undefined', 'side#.pokemon#.lastMove +pranksterBoosted=undefined',
  'side#.pokemon#.lastMove +totalDamage=undefined', 'side#.pokemon#.lastMove -ignoreAbility',
  'side#.pokemon#.lastMove.secondaries.# +category', 'side#.pokemon#.lastMove.secondaries.# +type',
  'side#.pokemon#.lastMoveEncore +totalDamage=undefined', 'side#.pokemon#.lastMoveEncore.secondaries.# +category',
  'side#.pokemon#.lastMoveEncore.secondaries.# +type', 'side#.pokemon#.lastMoveUsed +ignoreAbility=undefined',
  'side#.pokemon#.lastMoveUsed +isExternal=undefined', 'side#.pokemon#.lastMoveUsed +pranksterBoosted=undefined',
  'side#.pokemon#.lastMoveUsed +totalDamage=undefined', 'side#.pokemon#.lastMoveUsed -ignoreAbility',
  'side#.pokemon#.lastMoveUsed.secondaries.# +category', 'side#.pokemon#.lastMoveUsed.secondaries.# +flags',
  'side#.pokemon#.lastMoveUsed.secondaries.# +type', 'side#.pokemon#.lastMoveUsed.secondaries.#.flags +object',
  'side#.pokemon#.lastMoveUsed.self +flags', 'side#.pokemon#.lastMoveUsed.self.flags +object',
  'side#.pokemon#.volatiles.confusion.sourceEffect +pranksterBoosted=undefined',
  'side#.pokemon#.volatiles.grudge.sourceEffect +pranksterBoosted=undefined',
  'side#.pokemon#.volatiles.partiallytrapped.sourceEffect +pranksterBoosted=undefined',
  'side#.pokemon#.volatiles.rollout.sourceEffect +isExternal=undefined',
  'side#.pokemon#.volatiles.rollout.sourceEffect +pranksterBoosted=undefined',
  'side#.pokemon#.volatiles.trapped.sourceEffect +pranksterBoosted=undefined',
  'side#.pokemon#.volatiles.trapped.sourceEffect +totalDamage=undefined',
  'side#.pokemon#.volatiles.trapper.sourceEffect +pranksterBoosted=undefined',
  'side#.pokemon#.volatiles.trapper.sourceEffect +totalDamage=undefined',
];

interface CensusTally { forks: number; templates: number; snapshots: number; mismatches: string[]; drift: Set<string> }

function firstDifference(today: readonly string[], copied: readonly string[]): string {
  let index = 0;
  while (index < Math.max(today.length, copied.length) && today[index] === copied[index]) index++;
  const [a, b] = [today[index] ?? '<none>', copied[index] ?? '<none>'];
  let at = 0;
  while (at < a.length && a[at] === b[at]) at++;
  return `#${index}: today ...${a.slice(Math.max(0, at - 60), at + 60)} | copy ...${b.slice(Math.max(0, at - 60), at + 60)}`;
}

// Below the top classes a copy keeps keys the round trip drops; each kind (path, key) is pinned, a new one fails.
function compareKeys(label: string, today: esm.Battle, copied: esm.Battle, tally: CensusTally): void {
  const [top, copiedTop] = [ownKeyLists(today), ownKeyLists(copied)];
  if (copiedTop.join('\n') !== top.join('\n')) tally.mismatches.push(`${label}: ${firstDifference(top, copiedTop)}`);
  const byPath = (battle: esm.Battle) => {
    const lines = new Map<string, string>();
    for (const line of deepKeyLists(battle, sharedClasses(battle))) {
      const path = line.slice(0, line.indexOf(' '));
      let n = 0;
      while (lines.has(`${path}@${n}`)) n++;
      lines.set(`${path}@${n}`, line.slice(path.length + 1));
    }
    return lines;
  };
  const [deep, copiedDeep] = [byPath(today), byPath(copied)];
  for (const key of new Set([...deep.keys(), ...copiedDeep.keys()])) {
    const [theirs, mine] = [deep.get(key), copiedDeep.get(key)];
    if (theirs === mine) continue;
    const kind = key.slice(0, key.indexOf('@')).replace(/\d+/g, '#');
    if (theirs === undefined || mine === undefined) {
      tally.drift.add(`${kind} ${theirs === undefined ? '+' : '-'}object`);
      continue;
    }
    const [mineTokens, theirTokens] = [new Set(mine.split(',')), new Set(theirs.split(','))];
    for (const token of mineTokens) if (!theirTokens.has(token)) tally.drift.add(`${kind} +${token}`);
    for (const token of theirTokens) if (!mineTokens.has(token)) tally.drift.add(`${kind} -${token}`);
  }
}

function censusTemplate(template: esm.Battle, tally: CensusTally): void {
  tally.templates++;
  if (template.sides.some(side => side.requestState === 'switch')) tally.snapshots++;
  const copy = copyBattle(template)!;
  copy.prng = new esm.PRNG('1,2,3,4');
  const fresh = deserializeFromParsed(parseSearchState(serializeBattleStable(copy)));
  restoreSideInvariants(copy);
  compareKeys(`${template.format.id} template`, fresh, copy, tally);
}

function censusPlayout(label: string, root: string, seed: (typeof SEEDS)[number], pick: number, tally: CensusTally): void {
  let copied = createRootPosition(root);
  let today = createRootPosition(root);
  for (let ply = 0; ply < 5; ply++) {
    const forked = withSimFast(['clone'], () => forkBattle(copied, seed));
    const expected = withSimFast([], () => forkBattle(today, seed));
    tally.forks++;
    compareKeys(`${label} ply ${ply} fork`, expected, forked, tally);
    if (positionBattle(today).ended) return;
    const [a, b] = (['p1', 'p2'] as const).map((side, index) => {
      const options = legalChoices(today, side);
      return options.length > 0 ? options[(pick * 7 + ply * 3 + index) % options.length].choice : 'wait';
    });
    const next = withSimFast(['clone'], () => advancePositionWithLog(copied, a, b, seed));
    const standard = withSimFast([], () => advancePositionWithLog(today, a, b, seed));
    if (next.child.serialized !== standard.child.serialized || stableLog(next.log) !== stableLog(standard.log)) {
      tally.mismatches.push(`${label} ply ${ply} child: ${firstDifference([standard.child.serialized], [next.child.serialized])}`);
    }
    [copied, today] = [next.child, standard.child];
  }
}

describe('the pins the layer relies on', () => {
  test('the pinned hashes match both builds of the installed @pkmn/sim', () => {
    expect(hashSources(protosOf(esm))).toEqual(PINNED_SIM_HASHES.esm);
    expect(hashSources(protosOf(cjs))).toEqual(PINNED_SIM_HASHES.cjs);
  });

  test('the positive list holds the dex classes, read off a live battle', () => {
    for (const formatid of ['gen9customgame', 'gen3customgame']) {
      const [battle] = twoBattles(formatid);
      const names = [...sharedClasses(battle)].map(proto => (proto as { constructor: { name: string } }).constructor.name).sort();
      expect(names, formatid).toEqual(['Ability', 'Condition', 'DataMove', 'Format', 'Item', 'ModdedDex', 'RuleTable', 'Species']);
    }
  });

  test('per-instance closures are exactly Battle.send and the two Pokemon closures, in every gen', () => {
    for (const formatid of ['gen9customgame', 'gen9doublescustomgame', 'gen1customgame', 'gen2customgame', 'gen3customgame',
      'gen4customgame', 'gen8customgame']) {
      const [a, b] = twoBattles(formatid);
      expect(a.format.exists, formatid).toBe(true); // an unknown id would silently fall back to a gen9 format
      expect(closures(a, b), `${formatid} battle`).toEqual(['send']);
      expect(String(a.send), formatid).toMatch(/^\(\)\s*=>\s*\{\s*\}$/);
      expect(closures(a.field, b.field), `${formatid} field`).toEqual([]);
      expect(closures(a.sides[0], b.sides[0]), `${formatid} side`).toEqual([]);
      expect(closures(a.queue, b.queue), `${formatid} queue`).toEqual([]);
      expect(closures(a.actions, b.actions), `${formatid} actions`).toEqual([]);
      expect(closures(a.sides[0].pokemon[0], b.sides[0].pokemon[0]), `${formatid} pokemon`).toEqual(['getFullDetails', 'getHealth']);
    }
  });

  test('no mod replaces a method the pre-check or the rule table relies on', () => {
    const watched = ['runEvent', 'findEventHandlers', 'findPokemonEventHandlers', 'findSideEventHandlers', 'findFieldEventHandlers',
      'findBattleEventHandlers', 'getCallback', 'modify', 'getStatus', 'getAbility', 'getItem', 'getWeather', 'getTerrain', 'getRuleTable'];
    const dexes = (esm.Dex as unknown as { dexes: Record<string, { includeData(): { data: { Scripts: Record<string, unknown> } } }> }).dexes;
    const found: string[] = [];
    for (const [mod, dex] of Object.entries(dexes)) {
      const scripts = dex.includeData().data.Scripts;
      const groups: [string, Record<string, unknown>][] = [['', scripts]];
      for (const group of ['pokemon', 'field', 'side', 'actions', 'queue']) {
        if (scripts[group]) groups.push([`${group}.`, scripts[group] as Record<string, unknown>]);
      }
      for (const [prefix, entries] of groups) {
        for (const key of Object.keys(entries)) if (watched.includes(key)) found.push(`${mod}: ${prefix}${key}`);
      }
    }
    expect(found).toEqual([]);
  });

  test('runtime handler writes stay where 0.10.11 has them (Fling, plus constructor fields)', () => {
    const counts: Record<string, number> = {};
    for (const file of walk(join(SIM_BUILD, 'esm'))) {
      const hits = readFileSync(file, 'utf-8').match(/\.on[A-Z][A-Za-z]*\s*=[^=>]/g);
      if (hits) counts[relative(join(SIM_BUILD, 'esm'), file).replaceAll('\\', '/')] = hits.length;
    }
    expect(counts).toEqual({
      'data/mods/gen4/moves.mjs': 2, 'data/moves.mjs': 2, 'sim/dex-formats.mjs': 4, 'sim/dex-items.mjs': 3,
    });
  });

  test('every constructor key the sim empties by name holds undefined on a fresh object, in every gen', () => {
    // The JSON round trip drops a key holding undefined and leaves the constructor's value; a copy keeps undefined.
    // adoptTemplate (sim-fast/index.ts) relies on the two agreeing for constructor keys.
    const esmDir = join(SIM_BUILD, 'esm');
    const sources = [...readdirSync(join(esmDir, 'sim')).filter(name => name.endsWith('.mjs')).map(name => join(esmDir, 'sim', name)),
      ...walk(join(esmDir, 'data'))];
    // The scan sees literal writes only (`lastMoveTargetLoc = targetLoc` can be undefined); the census plays the rest.
    const emptied = new Set<string>();
    for (const file of sources) {
      const where = relative(esmDir, file).replaceAll('\\', '/');
      for (const [, receiver, key] of readFileSync(file, 'utf-8').matchAll(/([\w$]+|\])\.([\w$]+)\s*=\s*(?:undefined|void 0)\b/g)) {
        if (!NOT_BATTLE_STATE.has(`${where} ${receiver}`)) emptied.add(key);
      }
    }
    const kept: string[] = [];
    for (const formatid of CENSUS_FORMATS) {
      const fresh = new esm.Battle({
        formatid: esm.toID(formatid), seed: '1,2,3,4', deserialized: true, p1: { name: 'x', team: TEAM }, p2: { name: 'y', team: TEAM },
      });
      expect(fresh.format.exists, formatid).toBe(true);
      for (const object of [fresh, fresh.field, ...fresh.sides.flatMap(side => [side, ...side.pokemon])]) {
        const record = object as unknown as Record<string, unknown>;
        for (const key of emptied) if (Object.hasOwn(record, key) && record[key] !== undefined) kept.push(`${formatid} ${key}`);
      }
    }
    expect(kept).toEqual([]);
    expect([...emptied].sort()).toContain('moveThisTurnResult');
  });

  test('census: in every gen a copy source forks with today\'s keys, below the top classes too, and plays as today (singles and doubles)', () => {
    const tally: CensusTally = { forks: 0, templates: 0, snapshots: 0, mismatches: [], drift: new Set() };
    setTemplateHook(template => censusTemplate(template, tally));
    try {
      for (const formatid of CENSUS_FORMATS) {
        const root = censusRoot(formatid);
        for (const seed of SEEDS) {
          for (let pick = 0; pick < 3; pick++) censusPlayout(`${formatid} ${seed} pick ${pick}`, root, seed, pick, tally);
        }
      }
    } finally {
      setTemplateHook(null);
    }
    expect(tally.mismatches).toEqual([]);
    expect([...tally.drift].sort()).toEqual(CENSUS_DRIFT);
    expect(tally.forks).toBeGreaterThan(CENSUS_FORMATS.length * 2 * 3);
    expect(tally.snapshots).toBeGreaterThan(0);
  }, 120_000);
});

describe('the rebuilt closures', () => {
  test('the minified form compiles and binds to its target', () => {
    const make = new Function(
      'return function () { return [()=>this.getHealth(), ()=>{return{side:this.side.id,secret:this.hp+"/1",shared:"x"}}]; };',
    )() as (this: object) => [() => unknown, () => unknown];
    const source = { side: { id: 'p1' }, hp: 7 };
    const [details, health] = make.call(source);
    const factory = compileClosures({ getFullDetails: details, getHealth: health });
    const target = { side: { id: 'p2' }, hp: 3, getHealth: () => 'target health' };
    const [rebuiltDetails, rebuiltHealth] = factory.call(target) as [() => unknown, () => unknown];
    expect(rebuiltHealth()).toEqual({ side: 'p2', secret: '3/1', shared: 'x' });
    expect(rebuiltDetails.call(null)).toBe('target health'); // arrow: call(null) cannot rebind, `this` stays the target
  });

  test('a closure over a foreign variable fails the self-test and falls back', () => {
    const battle = deserializeFromParsed(parseSearchState(positions[0].serialized));
    const hidden = 'secret';
    for (const side of battle.sides) {
      for (const pokemon of side.pokemon) {
        (pokemon as unknown as Record<string, unknown>).getHealth = () => ({ side: hidden, secret: hidden, shared: hidden });
      }
    }
    resetClosuresForTests();
    configureSimFast(['clone']);
    expect(copyBattle(battle)).toBeNull();
    expect(simFastStatus()).toBe('fallback');
  });
});

describe('the hash gate', () => {
  const HASHED_BY_LEVER: Record<SimFastLever, readonly string[]> = {
    rules: ['DexFormats.getRuleTable'],
    clone: ['Battle.constructor', 'Side.constructor', 'Pokemon.constructor', 'Field.constructor', 'BattleQueue.constructor',
      'BattleActions.constructor', 'State.constructor'],
    dispatch: ['Battle.runEvent', 'Battle.findEventHandlers', 'Battle.findPokemonEventHandlers', 'Battle.findSideEventHandlers',
      'Battle.findFieldEventHandlers', 'Battle.findBattleEventHandlers', 'Battle.getCallback', 'Battle.modify',
      'Pokemon.getStatus', 'Pokemon.getAbility', 'Pokemon.getItem', 'Field.getWeather', 'Field.getTerrain',
      'Battle.speedSort', 'Pokemon.alliesAndSelf', 'Pokemon.allies', 'Pokemon.foes', 'Side.allies', 'Side.foes', 'Side.activeTeam'],
  };
  const COUNTER = { rules: 'ruleTables', clone: 'clones', dispatch: 'dispatchCalls' } as const;
  const falsified = (key: string) => ({
    esm: { ...PINNED_SIM_HASHES.esm, [key]: '00000000' },
    cjs: { ...PINNED_SIM_HASHES.cjs, [key]: '00000000' },
  });
  const play = () => {
    const root = createRootPosition(positions[0].serialized);
    const { child, log } = advancePositionWithLog(root, legalChoices(root, 'p1')[0].choice, legalChoices(root, 'p2')[0].choice, SEEDS[0]);
    return `${child.serialized}\n${stableLog(log)}`;
  };

  test('every pinned source belongs to exactly one lever, in both builds', () => {
    const owned = Object.values(HASHED_BY_LEVER).flat().sort();
    expect(new Set(owned).size).toBe(owned.length);
    expect(Object.keys(PINNED_SIM_HASHES.esm).sort()).toEqual(owned);
    expect(Object.keys(PINNED_SIM_HASHES.cjs).sort()).toEqual(owned);
  });

  test('a changed pin switches off exactly its lever: hash-mismatch, the others run, same results; forced, it throws', () => {
    const today = withSimFast([], play);
    for (const lever of SIM_FAST_LEVERS) {
      for (const key of HASHED_BY_LEVER[lever]) {
        resetSimFastForTests();
        setPinnedHashes(falsified(key));
        configureSimFast(SIM_FAST_LEVERS);
        expect(play(), key).toBe(today);
        expect(simFastStatus(), key).toBe('hash-mismatch');
        const counters = takeSimFastReport().counters;
        for (const other of SIM_FAST_LEVERS) expect(counters[COUNTER[other]] > 0, `${key}: ${other}`).toBe(other !== lever);
      }
    }
    for (const lever of SIM_FAST_LEVERS) {
      const [key] = HASHED_BY_LEVER[lever];
      if (!key) continue;
      resetSimFastForTests();
      setPinnedHashes(falsified(key));
      configureSimFast([lever], { forced: true });
      expect(play, key).toThrow(/sim-fast hash-mismatch/);
      expect(play, key).toThrow(/sim-fast hash-mismatch/);
    }
  });

  test('a probe battle that throws: hash-mismatch and the standard path; forced, it throws', () => {
    const probe = vi.spyOn(esm.Battle.prototype, 'initEffectState').mockImplementation(() => { throw new Error('no probe battle'); });
    try {
      setPinnedHashes(null);
      configureSimFast(['rules']);
      expect(guardPasses('rules')).toBe(false);
      expect(simFastStatus()).toBe('hash-mismatch');
      resetSimFastForTests();
      setPinnedHashes(null);
      configureSimFast(['rules'], { forced: true });
      expect(() => guardPasses('rules')).toThrow(/sim-fast hash-mismatch: .*no probe battle/);
    } finally {
      probe.mockRestore();
    }
  });
});

describe('templates', () => {
  test('a template keeps an emptied key its own teams\' constructor creates, and drops it for other teams', () => {
    class TeamKeyed extends esm.Battle {
      constructor(options: ConstructorParameters<typeof esm.Battle>[0]) {
        super(options);
        if (JSON.stringify(options.p1?.team).includes('Mew')) (this as unknown as Record<string, unknown>).teamKey = undefined;
      }
    }
    const template = (species: string) => {
      const team = esm.Teams.pack([{ name: species, species, item: '', ability: 'No Ability', moves: ['tackle'], nature: 'Hardy',
        evs: {}, ivs: {}, level: 50, gender: '' }] as unknown as esm.PokemonSet[]);
      const battle = new esm.Battle({ formatid: esm.toID('gen9customgame'), seed: '1,2,3,4', p1: { name: 'x', team }, p2: { name: 'y', team: TEAM } });
      Object.setPrototypeOf(battle, TeamKeyed.prototype);
      (battle as unknown as Record<string, unknown>).teamKey = undefined;
      return adoptTemplate(battle);
    };
    configureSimFast(['clone']);
    expect(Object.hasOwn(template('Pikachu'), 'teamKey')).toBe(false);
    expect(Object.hasOwn(template('Mew'), 'teamKey')).toBe(true);
    expect(Object.hasOwn(template('Pikachu'), 'teamKey')).toBe(false);
  });
});
