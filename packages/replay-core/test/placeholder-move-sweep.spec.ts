import './champions-mod';
import { describe, expect, test } from 'vitest';
import { buildTeamsFromReplay, logRules, dexOf, toId, type RulesDex } from '../src/index';

const logOf = (gen: number, tier: string, kind: 'singles' | 'doubles', species: string[]) => [
  `|gametype|${kind}`, '|player|p1|A|1|', '|player|p2|B|2|', `|gen|${gen}`, `|tier|${tier}`, '|clearpoke',
  ...species.map(name => `|poke|p1|${name}|`), '|poke|p2|Snorlax|', '|teampreview', '|start',
].join('\n');

const GAMES: [string, number, string][] = [
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((gen): [string, number, string] => [`Gen ${gen}`, gen, `[Gen ${gen}] Custom Game`]),
  ['Champions', 9, '[Gen 9 Champions] OU'],
  ['Champions Reg M-B', 9, '[Gen 9 Champions] VGC 2026 Reg M-B'],
];

function listed(dex: RulesDex, species: string): Set<string> {
  const sources = dex.species.getFullLearnset(dex.species.get(species).id).flatMap(entry => Object.entries(entry.learnset ?? {}));
  return new Set(sources.filter(([, codes]) => codes.some(code => Number(code[0]) <= dex.gen)).map(([move]) => move));
}

function editorPool(dex: RulesDex, species: string): Set<string> {
  const current = dex.species.getMovePool(dex.species.get(species).id);
  return current.size > 0 ? current : dex.species.getMovePool(dex.species.get(species).id, true);
}

function faults(dex: RulesDex, species: string, moves: string[]): string[] {
  const pool = editorPool(dex, species);
  if (pool.size === 0) return moves.length === 0 ? [] : [`${species}: no pool, ${moves.join()}`];
  const [name, ...rest] = moves;
  if (!name || rest.length > 0 || !pool.has(toId(name))) return [`${species}: ${moves.join() || 'no move'}`];
  if (!listed(dex, species).has(toId(name)) && !pool.has('sketch')) return [`${species}: ${name} is in no learnset`];
  const move = dex.moves.get(name);
  const attacks = [...pool].map(id => dex.moves.get(id)).filter(entry => entry.category !== 'Status' && !entry.ohko);
  const types = dex.species.get(species).types;
  if (attacks.some(entry => types.includes(entry.type))) return types.includes(move.type) && move.category !== 'Status' ? [] : [`${species}: ${name}, not an attack of its type`];
  return attacks.length === 0 || attacks.some(entry => entry.name === name) ? [] : [`${species}: ${name}, not an attack`];
}

describe('a Pokémon without any data gets a move its species can learn', () => {
  test.each(GAMES.flatMap(([name, gen, tier]) => (['singles', 'doubles'] as const).map(kind => [name, kind, gen, tier] as const)))(
    '%s %s: every species of the Dex', (_name, kind, gen, tier) => {
      const dex = dexOf(logRules(`|gen|${gen}\n|tier|${tier}`));
      const species = dex.species.all().filter(entry => entry.exists && entry.gen <= dex.gen && entry.num > 0).map(entry => entry.name);
      expect(species.length).toBeGreaterThan(150);
      const built = buildTeamsFromReplay(logOf(gen, tier, kind, species)).p1Team;
      expect(built.length).toBeGreaterThan(species.length / 2);
      expect(built.flatMap(set => faults(dex, set.species, set.moves))).toEqual([]);
    }, 120_000);
});
