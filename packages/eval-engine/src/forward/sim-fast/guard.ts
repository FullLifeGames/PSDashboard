// Under Node the layer hashes the source of the sim functions it relies on (FNV-1a over toString) at first use;
// a change steps it back (forced mode throws). A browser bundle prints minified source: there the pin and CI guard.
import { Battle, Pokemon, Side, State, toID } from '@pkmn/sim';
import { simFormats } from '@fulllifegames/replay-core';
import { breakSimFast, onNode, type SimFastLever } from './state.ts';

type HashTable = Readonly<Record<string, string>>;
export interface SimProtos {
  battle: object; pokemon: object; side: object; field: object; queue: object; actions: object; state: object; formats: object;
}

const FUNCTIONS: readonly [SimFastLever, keyof SimProtos, string, readonly string[]][] = [
  ['dispatch', 'battle', 'Battle', ['runEvent', 'findEventHandlers', 'findPokemonEventHandlers', 'findSideEventHandlers',
    'findFieldEventHandlers', 'findBattleEventHandlers', 'getCallback', 'modify', 'speedSort']],
  ['dispatch', 'pokemon', 'Pokemon', ['getStatus', 'getAbility', 'getItem', 'alliesAndSelf', 'allies', 'foes']],
  ['dispatch', 'side', 'Side', ['allies', 'foes', 'activeTeam']],
  ['dispatch', 'field', 'Field', ['getWeather', 'getTerrain']],
  ['rules', 'formats', 'DexFormats', ['getRuleTable']],
  ['clone', 'battle', 'Battle', ['constructor']], ['clone', 'side', 'Side', ['constructor']],
  ['clone', 'pokemon', 'Pokemon', ['constructor']], ['clone', 'field', 'Field', ['constructor']],
  ['clone', 'queue', 'BattleQueue', ['constructor']], ['clone', 'actions', 'BattleActions', ['constructor']],
  ['clone', 'state', 'State', ['constructor']],
];

/** FNV-1a hashes of the sim functions the layer relies on, per build of the pinned @pkmn/sim (ESM and CJS differ). */
export const PINNED_SIM_HASHES: Readonly<Record<'esm' | 'cjs', HashTable>> = {
  esm: {
    'Battle.runEvent': '95ef43d6', 'Battle.findEventHandlers': 'a7e357a8', 'Battle.findPokemonEventHandlers': 'e6d2de11',
    'Battle.findSideEventHandlers': 'a46b9cf0', 'Battle.findFieldEventHandlers': 'a8542bd1',
    'Battle.findBattleEventHandlers': '12e97530', 'Battle.getCallback': '0c352070', 'Battle.modify': 'db4b25ab',
    'Pokemon.getStatus': '63d4338d', 'Pokemon.getAbility': '48320f6f', 'Pokemon.getItem': '969bd06d',
    'Field.getWeather': '6cdee693', 'Field.getTerrain': '7c6d1d5d', 'DexFormats.getRuleTable': '111039e5',
    'Battle.speedSort': '1794453d', 'Pokemon.alliesAndSelf': '2fea5fb8', 'Pokemon.allies': '2a9de446', 'Pokemon.foes': 'd5b8bae5',
    'Side.allies': '04c50ea5', 'Side.foes': '2bbe4589', 'Side.activeTeam': 'a1d3432b',
    'Battle.constructor': '434e4612', 'Side.constructor': '6274fd31', 'Pokemon.constructor': 'bc92355e', 'Field.constructor': 'd01b82cb',
    'BattleQueue.constructor': '66069de6', 'BattleActions.constructor': '23f94719', 'State.constructor': 'cc6cbcca',
  },
  cjs: {
    'Battle.runEvent': '0a7cfc07', 'Battle.findEventHandlers': '791d0893', 'Battle.findPokemonEventHandlers': 'e6d2de11',
    'Battle.findSideEventHandlers': 'a46b9cf0', 'Battle.findFieldEventHandlers': 'a8542bd1',
    'Battle.findBattleEventHandlers': '12e97530', 'Battle.getCallback': '0c21f4d7', 'Battle.modify': 'db4b25ab',
    'Pokemon.getStatus': '63d4338d', 'Pokemon.getAbility': '48320f6f', 'Pokemon.getItem': '969bd06d',
    'Field.getWeather': '6cdee693', 'Field.getTerrain': '7c6d1d5d', 'DexFormats.getRuleTable': '111039e5',
    'Battle.speedSort': '1794453d', 'Pokemon.alliesAndSelf': '2fea5fb8', 'Pokemon.allies': '2a9de446', 'Pokemon.foes': 'd5b8bae5',
    'Side.allies': '04c50ea5', 'Side.foes': '2bbe4589', 'Side.activeTeam': 'a1d3432b',
    'Battle.constructor': '3d64acde', 'Side.constructor': '35f3a931', 'Pokemon.constructor': 'eec1e993', 'Field.constructor': '67155194',
    'BattleQueue.constructor': '66069de6', 'BattleActions.constructor': 'ba8bef3c', 'State.constructor': 'c87ab8d3',
  },
};

export function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function hashSources(protos: SimProtos): Record<string, string> {
  const table: Record<string, string> = {};
  for (const [, key, owner, names] of FUNCTIONS) {
    const proto = protos[key] as Record<string, unknown>;
    for (const name of names) table[`${owner}.${name}`] = fnv1a(String(proto[name]));
  }
  return table;
}

let pinned: Readonly<Record<string, HashTable>> = PINNED_SIM_HASHES;
const verdicts = new Map<SimFastLever, boolean>();

export function setPinnedHashes(table: Readonly<Record<string, HashTable>> | null): void {
  pinned = table ?? PINNED_SIM_HASHES;
  verdicts.clear();
}

function liveHashes(): Record<string, string> {
  const probe = new Battle({ formatid: toID('gen9customgame') });
  return hashSources({
    battle: Battle.prototype, pokemon: Pokemon.prototype, side: Side.prototype, field: Object.getPrototypeOf(probe.field) as object,
    queue: Object.getPrototypeOf(probe.queue) as object, actions: Object.getPrototypeOf(probe.actions) as object,
    state: Object.getPrototypeOf(State) as object, formats: Object.getPrototypeOf(simFormats()) as object,
  });
}

function check(lever: SimFastLever): boolean {
  const keys = FUNCTIONS.filter(([owner]) => owner === lever).flatMap(([, , name, names]) => names.map(fn => `${name}.${fn}`));
  if (keys.length === 0) return true;
  let actual: Record<string, string>;
  try {
    actual = liveHashes();
  } catch (error) {
    breakSimFast('hash-mismatch', `probe battle: ${error instanceof Error ? error.message : String(error)}`, [lever]);
    return false;
  }
  const tables = Object.values(pinned);
  if (tables.some(table => keys.every(key => table[key] === actual[key]))) return true;
  const changed = keys.filter(key => tables.every(table => table[key] !== actual[key]));
  // No cached verdict before the break: forced mode throws there, and must throw again on the next use.
  breakSimFast('hash-mismatch', `changed: ${changed.join(', ')}`, [lever]);
  return false;
}

export function guardPasses(lever: SimFastLever): boolean {
  let verdict = verdicts.get(lever);
  if (verdict === undefined) {
    verdict = onNode() ? check(lever) : true;
    verdicts.set(lever, verdict);
  }
  return verdict;
}
