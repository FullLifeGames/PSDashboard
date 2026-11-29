import { describe, expect, test } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  getBranchSimulatorFormat, inferOpponentTeam, parseReplayLog, replayBringList, replayRules, speciesBaseId, type ReplayData,
} from '@fulllifegames/replay-core';
import type { PokemonSet } from '@pkmn/sim';
import { BRING_WORLD_CAP, bringWorlds, type BringWorld } from '../src/branch/bring-worlds';
import { serializePreviewPosition } from '../src/branch-engine';
import { loadSimMods } from '../src/forward/sim-mods';
import { bringLimitedGames, CORPUS_FULL, corpusSample } from '../../../test/regression/corpus-sample';

// A plain run plays the sample of `corpus-sample.ts` and every game with over three worlds; `CORPUS_SWEEP=full` all.
const HAVE_CORPUS = existsSync(join(process.cwd(), '.fit-corpus'));

type Family = 'VGC SV' | 'Champions VGC bo1' | 'Champions VGC bo3' | 'BSS';
const familyOf = (formatid: string): Family =>
  /battlestadium/.test(formatid) ? 'BSS' : /championsvgc.*bo3/.test(formatid) ? 'Champions VGC bo3' : /champions/.test(formatid) ? 'Champions VGC bo1' : 'VGC SV';

const SIDES = ['p1', 'p2'] as const;
const previewOf = (log: string, side: string) => [...log.matchAll(new RegExp(`^\\|poke\\|${side}\\|([^|,]+)`, 'gm'))].map(match => match[1]);

type Counts = { games: number; pinned: number; short: number; worlds: number; capped: number };

const blankTeam = (source: ReplayData, side: 'p1' | 'p2') => inferOpponentTeam(source.log, side).pokemon.map(entry => ({
  name: entry.name ?? entry.species, species: entry.species, item: '', ability: '', moves: ['Protect'], nature: 'Serious',
  evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, level: 50,
}));

function worldProblems(id: string, source: ReplayData, count: number, world: BringWorld, teams: { p1: PokemonSet[]; p2: PokemonSet[] }): string[] {
  const rules = replayRules(source);
  const problems: string[] = [];
  for (const side of SIDES) {
    const preview = new Set(previewOf(source.log, side).map(species => speciesBaseId(species, rules)));
    if (world[side].length !== count) problems.push(`${id} ${side}: a list of ${world[side].length} for ${count}`);
    for (const species of world[side]) if (!preview.has(speciesBaseId(species, rules))) problems.push(`${id} ${side}: ${species} is no preview body`);
  }
  const serialized = serializePreviewPosition(getBranchSimulatorFormat(source), teams.p1, teams.p2, { p1: world.p1, p2: world.p2, guessed: world.guessed });
  if (!serialized) return [...problems, `${id}: no preview position`];
  const sides = (JSON.parse(serialized) as { sides: { pokemon: unknown[] }[] }).sides;
  sides.forEach((side, index) => {
    if (side.pokemon.length !== count) problems.push(`p${index + 1} of ${id}: ${side.pokemon.length} of ${count} (team of ${(index === 0 ? teams.p1 : teams.p2).length})`);
  });
  return problems;
}

describe.skipIf(!HAVE_CORPUS)('the worlds of the corpus', () => {
  test('every world of every bring-limited game names preview bodies, holds the count on both sides and trims both teams to it', async () => {
    await loadSimMods('gen9championsvgc2026regmbbo3');
    const counts: Record<string, Counts> = {};
    const wrong: string[] = [];
    const sampled = corpusSample();
    for (const { id, source, count } of bringLimitedGames()) {
      const inSample = sampled(source.log);
      const list = replayBringList(source, parseReplayLog(source.log));
      const capped = !!list && bringWorlds(list, 1000)!.length > BRING_WORLD_CAP;
      if (!inSample && !capped) continue;
      const family = (counts[familyOf(source.formatid)] ??= { games: 0, pinned: 0, short: 0, worlds: 0, capped: 0 });
      family.games++;
      const worlds = bringWorlds(list, BRING_WORLD_CAP);
      if (!list || !worlds) { wrong.push(`${id}: no list`); continue; }
      if (list.p1.open > 0 || list.p2.open > 0) family.short++; else family.pinned++;
      family.worlds += worlds.length;
      if (capped) family.capped++;
      const total = worlds.reduce((sum, world) => sum + world.weight, 0);
      if (Math.abs(total - 1) > 1e-9) wrong.push(`${id}: weights sum to ${total}`);
      const teams = { p1: blankTeam(source, 'p1'), p2: blankTeam(source, 'p2') };
      for (const world of worlds) wrong.push(...worldProblems(id, source, count, world, teams));
    }
    const all = Object.values(counts);
    expect(all.length).toBeGreaterThanOrEqual(3);
    // 550 short games (161 in the sample) once a body that entered and fainted within one turn counts as fielded.
    expect(all.reduce((sum, family) => sum + family.short, 0)).toBeGreaterThan(CORPUS_FULL ? 500 : 128);
    // 80 games hold more than three worlds, all of them in the sample.
    expect(all.reduce((sum, family) => sum + family.capped, 0)).toBeGreaterThan(CORPUS_FULL ? 50 : 64);
    expect(wrong, JSON.stringify(counts)).toEqual([]);
  }, 600_000);
});
