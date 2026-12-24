import './champions-mod';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { Battle, Dex } from '@pkmn/sim';
import { describe, expect, test } from 'vitest';
import { getBranchSimulatorFormat } from '../src/replay-format';
import { customGameOf, type RulesDex } from '../src/rules-dex';

// Every rule of every Dex, played: one that acts while a battle runs, declared by a log, holds in the branch format.

const require = createRequire(import.meta.url);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.isDirectory()) return sources(join(dir, entry.name));
    // The validators and the rule-table builder run before a battle does.
    return entry.name.endsWith('.js') && !/^(rulesets|team-validator|dex-formats)\.js$/.test(entry.name) ? [join(dir, entry.name)] : [];
  });
}

const sim = dirname(dirname(require.resolve('@pkmn/sim')));
const readInBattle = new Set(['sim', 'data'].flatMap(part => sources(join(sim, part)))
  .flatMap(file => [...readFileSync(file, 'utf8').matchAll(/ruleTable\??\.has\(["'`]([a-z0-9]+)["'`]\)/g)].map(match => match[1])));

const set = (species: string, item: string, moves: string[]) => ({
  name: species, species, item, ability: 'No Ability', moves, nature: 'Hardy', gender: '', level: 50,
  evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, teraType: 'Steel',
});
// Rayquaza and a Mega Stone holder, so a rule that takes a Mega, a Dynamax or a Tera away shows in the request.
const team = [set('Rayquaza', '', ['dragonascent']), set('Charizard', 'Charizardite X', ['tackle'])];

function start(format: string): Battle {
  const battle = new Battle({ formatid: format as never, seed: '1,2,3,4', p1: { name: 'A', team }, p2: { name: 'B', team } });
  if (battle.requestState === 'teampreview') battle.makeChoices();
  return battle;
}

const offers = (battle: Battle): string => JSON.stringify(battle.sides.map(side => (side.activeRequest as { active?: unknown } | null)?.active));
const declared = (battle: Battle): string[] => battle.log.filter(line => line.startsWith('|rule|'));

// A handler beyond validation and the start of a battle runs on every event of its name.
const hasHandler = (rule: object): boolean => Object.entries(rule).some(([key, value]) =>
  typeof value === 'function' && /^on/.test(key) && !/^on(Validate|ChangeSet|ModifySpeciesPriority|Begin|TeamPreview|BattleStart|ChooseTeam)/.test(key));

interface Row { realm: string; id: string; name: string; lines: string[]; dex: RulesDex; why: string }

const realms: [string, RulesDex][] = [
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((gen): [string, RulesDex] => [`gen ${gen}`, Dex.forGen(gen)]),
  ...['champions', 'championsregmb'].map((mod): [string, RulesDex] => [mod, Dex.dexes[mod] as RulesDex]),
];

function effectfulRules([realm, dex]: [string, RulesDex]): Row[] {
  const base = customGameOf(dex);
  const plain = start(base);
  const plainOffers = offers(plain);
  const own = new Set(declared(plain));
  return Object.keys(dex.data.Rulesets).flatMap(key => {
    const rule = dex.formats.get(key);
    // A bundle (Standard NatDex) declares the lines of its members, which are rows of their own.
    if ((rule.effectType !== 'Rule' && rule.effectType !== 'ValidatorRule') || rule.ruleset.length) return [];
    let battle: Battle;
    try {
      battle = start(`${base}@@@${rule.name}`);
    } catch {
      return [];
    }
    const why = hasHandler(rule) ? 'handler' : offers(battle) !== plainOffers ? 'offers' : readInBattle.has(rule.id) ? 'read' : '';
    const lines = declared(battle).filter(line => !own.has(line));
    return why && lines.length ? [{ realm, id: rule.id, name: rule.name, lines, dex, why }] : [];
  });
}

const rows = realms.flatMap(effectfulRules);

// The format families a replay comes from: the id the branch reads and the game type of its log.
function families(realm: string, dex: RulesDex): [string, string][] {
  if (realm.startsWith('champions')) {
    // Champions singles play the mod's OU as it stands (replay-format.spec.ts holds it): no family here.
    return [[`gen9championsvgc2026${realm === 'championsregmb' ? 'regmb' : 'regmc'}`, 'doubles']];
  }
  const gen = dex.gen;
  return [
    [`gen${gen}ou`, 'singles'], [`gen${gen}uu`, 'singles'], [`gen${gen}customgame`, 'singles'], [`gen${gen}draft`, 'singles'],
    ...(gen >= 3 ? [[`gen${gen}doublesou`, 'doubles'], [`gen${gen}vgc2099`, 'doubles'], [`gen${gen}draft`, 'doubles']] as [string, string][] : []),
  ];
}

const table = (format: string) => Dex.formats.getRuleTable(Dex.formats.get(format));

describe('a rule the log declares holds in the branch', () => {
  test('the sweep finds each way a rule acts', () => {
    const found = (why: string) => new Set(rows.filter(row => row.why === why).map(row => row.id));
    expect(found('handler')).toContain('sleepclausemod');
    expect(found('offers')).toContain('terastalclause');
    expect(found('read')).toContain('endlessbattleclause');
    expect(rows.map(row => row.id)).not.toContain('speciesclause');
  });

  test.each(rows.map(row => [`${row.realm}: ${row.name}`, row] as const))('%s', (_title, row) => {
    const missing = families(row.realm, row.dex).filter(([id, gameType]) => {
      const gen = row.dex.gen;
      const log = [`|gametype|${gameType}`, `|gen|${gen}`, ...row.lines, '|start'].join('\n');
      return !table(getBranchSimulatorFormat({ id: `${id}-1`, log })).has(row.id);
    });
    expect(missing.map(([id, gameType]) => `${id} (${gameType})`)).toEqual([]);
  });
});
