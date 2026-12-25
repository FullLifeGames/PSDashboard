import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { analyzeLeads, type EvalResult, type LeadAnalysis, type RankedChoice } from '@fulllifegames/eval-engine';
import { Dex } from '@pkmn/sim';
import * as championsMod from '@pkmn/mods/champions';
import { parseReplayLog, registerChampionsDex, replayBringOnly, replayRules, type ReplayData } from '@fulllifegames/replay-core';
import { engineLeadPicks, levelLeads, picksFor } from '../../../src/lib/engine-leads';
import { buildLeadOptions, type LeadOption } from '../../../src/lib/lead-options';

if (!Dex.formats.get('gen9championscustomgame').exists) registerChampionsDex(championsMod as never, championsMod.Formats as never);

const rules = { gen: 9, mod: undefined };
const champions = { gen: 9, mod: 'champions' };
const tiles = (...species: string[]): LeadOption[] => species.map(name => ({ name, species: name, wasLead: false, wasBrought: false }));
const choice = (label: string, ev: number, quickLook?: true): RankedChoice =>
  ({ choice: label, label, ev, expected: ev, worstCase: ev, punishedBy: null, ...(quickLook ? { quickLook } : {}) });
const result = (p1: RankedChoice[], p2: RankedChoice[]): EvalResult => ({ score: 0, interval: 0, depthCompleted: 1, perSide: { p1, p2 } });
const leads = (p1: string, p2: string): LeadAnalysis => analyzeLeads(result([choice(p1, 0.2)], [choice(p2, -0.2)]), { p1: null, p2: null });

describe('the engine leads as picks', () => {
  test('singles: one lead a side replaces the pick', () => {
    const picks = engineLeadPicks({
      options: { p1: tiles('Garchomp', 'Heatran'), p2: tiles('Weavile', 'Clefable') }, leads: leads('Lead Heatran', 'Lead Clefable'),
      bringOnlyLists: null, current: { p1: ['Garchomp'], p2: ['Weavile'] }, maxPicks: 1, rules,
    });
    expect(picks).toEqual({ p1: ['Heatran'], p2: ['Clefable'] });
  });

  test('Doubles OU: two leads a side in the label order', () => {
    const picks = engineLeadPicks({
      options: { p1: tiles('Incineroar', 'Amoonguss', 'Urshifu'), p2: tiles('Tornadus', 'Kingambit', 'Pelipper') },
      leads: leads('Lead Urshifu + Amoonguss', 'Lead Pelipper + Tornadus'), bringOnlyLists: null, current: null, maxPicks: 2, rules,
    });
    expect(picks).toEqual({ p1: ['Urshifu', 'Amoonguss'], p2: ['Pelipper', 'Tornadus'] });
  });

  test('VGC: the lead first, then the brought rest, and a tile that hides its forme takes the engine forme', () => {
    const options = tiles('Zamazenta-*', 'Urshifu-*', 'Calyrex-Shadow', 'Rillaboom', 'Incineroar', 'Tornadus');
    const picks = engineLeadPicks({
      options: { p1: options, p2: options }, leads: leads('Lead Urshifu-Rapid-Strike + Rillaboom', 'Lead Zamazenta-Crowned + Incineroar'),
      bringOnlyLists: { p1: ['Zamazenta', 'Rillaboom', 'Calyrex-Shadow', 'Urshifu-Rapid-Strike'], p2: ['Zamazenta', 'Incineroar', 'Tornadus', 'Rillaboom'] },
      current: { p1: ['Tornadus'], p2: [] }, maxPicks: 4, rules,
    });
    expect(picks).toEqual({
      p1: ['Urshifu-*', 'Rillaboom', 'Zamazenta-*', 'Calyrex-Shadow'], p2: ['Zamazenta-*', 'Incineroar', 'Tornadus', 'Rillaboom'],
    });
  });

  test('Champions VGC: a Mega holder leads by its base name', () => {
    const options = tiles('Lopunny', 'Farigiraf', 'Basculegion', 'Ceruledge', 'Kingambit');
    expect(picksFor(options, ['Lopunny-Mega', 'Farigiraf'], ['Farigiraf', 'Lopunny', 'Ceruledge'], ['Kingambit'], 4, champions))
      .toEqual(['Lopunny', 'Farigiraf', 'Ceruledge', 'Kingambit']);
  });

  test('a short side fills up with the guess, and a new game without a four keeps the other picks behind the leads', () => {
    const options = tiles('A', 'B', 'C', 'D', 'E', 'F').map((option, index) => ({ ...option, species: ['Pikachu', 'Raichu', 'Snorlax', 'Ditto', 'Mew', 'Muk'][index] }));
    expect(picksFor(options, ['Mew', 'Muk'], ['Pikachu', 'Muk', 'Mew', 'Ditto'], [], 4, rules)).toEqual(['Mew', 'Muk', 'Pikachu', 'Ditto']);
    expect(picksFor(options, ['Mew', 'Muk'], [], ['Raichu', 'Muk'], 4, rules)).toEqual(['Mew', 'Muk', 'Raichu']);
  });

  test('a lead without a tile leaves that side alone', () => {
    const picks = engineLeadPicks({
      options: { p1: tiles('Garchomp'), p2: tiles('Urshifu', 'Urshifu-Rapid-Strike') }, leads: leads('Lead Heatran', 'Lead Urshifu-*'),
      bringOnlyLists: null, current: null, maxPicks: 1, rules,
    });
    expect(picks).toEqual({});
  });

  test('a side is level when its second played lead is within the tie margin', () => {
    expect(levelLeads(result([choice('Lead A', 0.3), choice('Lead B', 0.29)], [choice('Lead C', 0.3), choice('Lead D', 0.2)]))).toEqual(['p1']);
    expect(levelLeads(result([choice('Lead A', 0.3), choice('Lead B', 0.3, true)], [choice('Lead C', 0.1), choice('Lead D', 0.09)]))).toEqual(['p2']);
    expect(levelLeads(result([choice('Lead A', 0.3)], []))).toEqual([]);
  });

  test('saved VGC results: the best lead and the brought four become the tiles the brought row of the bring ranking names', () => {
    const root = join(import.meta.dirname, '../../..');
    const read = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf-8'));
    const replay = read('packages/eval-engine/test/fixtures/gen9vgc2026regi-2630452654.json') as ReplayData;
    const stored = read('test/e2e/fixtures/eval-store/gen9vgc2026regi-2630452654--auto-d1s1.json') as {
      records: { key: string; kind?: string; result?: EvalResult; ranking?: { side: 'p1' | 'p2'; sets: { bodies: string[]; lead?: string[] }[] } }[];
    };
    const snapshots = parseReplayLog(replay.log);
    const options = buildLeadOptions(snapshots, replayRules(replay));
    const bringOnlyLists = replayBringOnly(replay, snapshots)!;
    const picks = engineLeadPicks({
      options, leads: analyzeLeads(stored.records.find(record => !record.kind && record.key.includes(':0:'))!.result!, { p1: null, p2: null }),
      bringOnlyLists, current: null, maxPicks: 4, rules: replayRules(replay),
    });
    for (const record of stored.records.filter(entry => entry.kind === 'bringRanking')) {
      const side = record.ranking!.side;
      const four = picksFor(options[side], [], bringOnlyLists[side], [], 4, replayRules(replay))!;
      const brought = record.ranking!.sets.find(set => picksFor(options[side], [], set.bodies, [], 4, replayRules(replay))!.every(tile => four.includes(tile)))!;
      const taken = picksFor(options[side], brought.lead!, brought.bodies, [], 4, replayRules(replay))!;
      expect([...picks[side]!].sort(), side).toEqual([...taken].sort());
      expect(picks[side]!.slice(0, 2).sort(), side).toEqual(taken.slice(0, 2).sort());
    }
    expect(picks.p1).toHaveLength(4);
  });
});
