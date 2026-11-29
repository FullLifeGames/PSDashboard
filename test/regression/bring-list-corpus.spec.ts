import { describe, expect, test } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  broughtSpeciesFor, getBranchSimulatorFormat, inferOpponentTeam, parseReplayLog, replayBringOnly, replayRules, speciesBaseId,
} from '@fulllifegames/replay-core';
import { loadSimMods, serializePreviewPosition } from '@fulllifegames/eval-engine';
import { bringLimitedGames, CORPUS_FULL, corpusSample } from './corpus-sample';

// Skipped without `.fit-corpus`; a plain run plays the sample of `corpus-sample.ts`, `CORPUS_SWEEP=full` all.
// A Ditto that copied a foe stands in the snapshot as the foe's species: the list must not name the copy.
const HAVE_CORPUS = existsSync(join(process.cwd(), '.fit-corpus'));

const sampledGames = () => {
  const keep = corpusSample();
  return [...bringLimitedGames()].filter(game => keep(game.source.log));
};
// Sample floors: 80 % of the 549 sampled games (460 pin); the whole corpus holds 4,033 (3,483 pin).
const MIN_GAMES = CORPUS_FULL ? 3000 : 439;
const MIN_PINNED = CORPUS_FULL ? 3000 : 368;

describe('the corpus sample', () => {
  const log = (transform: boolean) => `|gen|9\n${transform ? '|-transform|p1a: Ditto|p2a: Dragonite\n' : ''}|turn|1`;
  const played = (full: boolean, logs: boolean[]) => {
    const keep = corpusSample(full);
    return logs.flatMap((transform, index) => keep(log(transform)) ? [index] : []);
  };
  test('a plain run keeps every game with Transform and every 8th of the others, counted without the Transform games', () => {
    const logs = Array.from({ length: 20 }, (_, index) => index === 3 || index === 9);
    expect(played(false, logs)).toEqual([0, 3, 9, 10, 18]);
  });
  test('CORPUS_SWEEP=full keeps every game', () => {
    expect(played(true, [false, false, true, false])).toEqual([0, 1, 2, 3]);
  });
});

const SIDES = ['p1', 'p2'] as const;
const previewOf = (log: string, side: string) => [...log.matchAll(new RegExp(`^\\|poke\\|${side}\\|([^|,]+)`, 'gm'))].map(match => match[1]);

describe.skipIf(!HAVE_CORPUS)('the bring lists of the corpus', () => {
  test('no list holds a base species outside its side\'s preview', async () => {
    await loadSimMods('gen9championsvgc2026regmbbo3');
    const games = sampledGames();
    expect(games.length).toBeGreaterThan(MIN_GAMES);
    const strangers: string[] = [];
    for (const { id, source } of games) {
      const rules = replayRules(source);
      const snapshots = parseReplayLog(source.log);
      for (const side of SIDES) {
        const preview = new Set(previewOf(source.log, side).map(name => speciesBaseId(name, rules)));
        for (const species of broughtSpeciesFor(snapshots, side, rules)) if (!preview.has(speciesBaseId(species, rules))) strangers.push(`${id} ${side}: ${species}`);
      }
    }
    expect(strangers).toEqual([]);
  }, 1_200_000);

  test('every game that pins trims both sides to the bring count', async () => {
    await loadSimMods('gen9championsvgc2026regmbbo3');
    const games = sampledGames();
    let pinned = 0;
    const wrong: string[] = [];
    for (const { id, source, count } of games) {
      const brought = replayBringOnly(source, parseReplayLog(source.log));
      if (!brought) continue;
      pinned++;
      const team = (side: 'p1' | 'p2') => inferOpponentTeam(source.log, side).pokemon.map(entry => ({
        name: entry.name ?? entry.species, species: entry.species, item: '', ability: '', moves: ['Protect'], nature: 'Serious',
        evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, level: 50,
      }));
      const p1Team = team('p1');
      const p2Team = team('p2');
      const serialized = serializePreviewPosition(getBranchSimulatorFormat(source), p1Team, p2Team, brought);
      if (!serialized) { wrong.push(`${id}: no preview position`); continue; }
      const sides = (JSON.parse(serialized) as { sides: { pokemon: unknown[] }[] }).sides;
      sides.forEach((side, index) => {
        if (side.pokemon.length !== count) wrong.push(`p${index + 1} of ${id}: ${side.pokemon.length} of ${count} (team of ${(index === 0 ? p1Team : p2Team).length})`);
      });
    }
    expect(pinned).toBeGreaterThan(MIN_PINNED);
    expect(wrong).toEqual([]);
  }, 1_200_000);
});
