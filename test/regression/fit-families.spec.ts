import { describe, expect, test } from 'vitest';
import {
  dumpSamples,
  familyOf,
  familyReports,
  FIT_FEATURE_KEYS,
  FIT_HOLD,
  fitFamilies,
  liftHolds,
  parseKTable,
  parseModelForms,
  parseShrink,
  parseWeightSet,
  phaseKReports,
  rootScaleReports,
  rulesetOfId,
  withModelForms,
  withoutHoldout,
  withoutUnratedLadder,
  type FamilySample,
} from './fit-families';
import { blendReadings } from './bank-build';
import { assignFolds, fitWeightsAtK, layoutOf, mulberry32, scoreAtK, type AtKSample } from './fit-helpers';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { Battle } from '@pkmn/sim';
import { createMatchupCache, EVAL_WEIGHTS, evalFeatures, type StaticRuleset } from '../../packages/eval-engine/src/eval-function';
import { battleFaintedFraction, leafValue } from '../../packages/eval-engine/src/search/leaf';
import { set } from '../../packages/eval-engine/test/move-oracle';
import { battleOf } from '../../packages/eval-engine/test/power-oracle';

const K = { singles: { k0: 2.28, k1: 1.49 }, doubles: { k0: 2.98, k1: 0.88 } };
const leaf = (tanh: number, doubles: boolean, ff: number) => {
  const k = doubles ? K.doubles : K.singles;
  return 2 / (1 + Math.exp(-(k.k0 + k.k1 * ff) * tanh)) - 1;
};

function synthetic(prefix: string, gameType: 'singles' | 'doubles', truth: number[], games: number, seed: number): FamilySample[] {
  const random = mulberry32(seed);
  const out: FamilySample[] = [];
  for (let game = 0; game < games; game++) {
    for (let turn = 0; turn < 4; turn++) {
      const g = [random() - 0.5, random() - 0.5];
      const z = Math.tanh(truth[0] * g[0] + truth[1] * g[1]);
      const p = (leaf(z, gameType === 'doubles', 0) + 1) / 2;
      out.push({
        game: `${prefix}-${game}`, set: `${prefix}-${game}`, gameType, ruleset: rulesetOfId(prefix), g,
        p1Won: random() < p, faintedFraction: 0, score: leaf(Math.tanh(2 * g[0] + 2 * g[1]), gameType === 'doubles', 0), wp: true, lastPair: false,
      });
    }
  }
  return out;
}

describe('fit families', () => {
  test('the rule set comes from the game id, the family from rule set and game type', () => {
    expect(rulesetOfId('gen9championsvgc2026regmabo3-1')).toBe('champions');
    expect(rulesetOfId('gen9championsou-2')).toBe('champions');
    expect(rulesetOfId('smogtours-gen9doublesou-3')).toBe('standard');
    expect(rulesetOfId('gen9vgc2024regh-4')).toBe('vgc');
    expect(familyOf({ ruleset: 'vgc', gameType: 'doubles' })).toBe('vgc-doubles');
    expect(familyOf({ ruleset: 'champions', gameType: 'singles' })).toBe('champions-singles');
    expect(familyOf({ ruleset: 'standard', gameType: 'doubles' })).toBe('standard-doubles');
  });

  test('the holdout leaves the fit whole sets at a time', () => {
    const samples = [{ game: 'a' }, { game: 'b' }, { game: 'c' }, { game: 'b' }];
    const { kept, dropped } = withoutHoldout(samples, new Set(['b']));
    expect(kept.map(sample => sample.game)).toEqual(['a', 'c']);
    expect(dropped).toBe(2);
  });

  test('bank dump rows become samples with their rule set and set key; rows without g stay out', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fit-families-'));
    const dump = join(dir, 'merged.jsonl');
    const row = (id: string, gameType: string, g?: number[]) => JSON.stringify({
      id, turn: 2, tranche: 'fit-ladder', phase: 'early', gameType, score: 0.1, faintedFraction: 0, p1Won: true, lastPair: false, ...(g ? { g } : {}),
    });
    writeFileSync(dump, [row('gen9championsou-1', 'singles', [1, 2]), row('gen9doublesou-2', 'doubles', [3, 4]), row('gen9ou-3', 'singles')].join('\n') + '\n');
    const samples = dumpSamples([dump], id => (id === 'gen9championsou-1' ? ['Alice', 'bob'] : ['carol', 'Dave']));
    expect(samples).toHaveLength(2);
    expect(samples[0]).toMatchObject({ game: 'gen9championsou-1', ruleset: 'champions', gameType: 'singles', set: 'champions-singles|alice|bob', wp: true, source: 'ladder' });
    expect(samples[1]).toMatchObject({ ruleset: 'standard', gameType: 'doubles', set: 'standard-doubles|carol|dave' });
  });

  test('ladder games without a rating leave the fit, tournament games and rated ladder games stay', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fit-families-'));
    const dump = join(dir, 'merged.jsonl');
    const row = (id: string, tranche: string, rating: number | null) => JSON.stringify({
      id, turn: 2, tranche, phase: 'early', gameType: 'doubles', score: 0.1, faintedFraction: 0, p1Won: true, lastPair: false, rating, g: [1, 2],
    });
    writeFileSync(dump, [
      row('gen9championsvgc2026regmbbo3-1', 'fit-ladder', null), row('gen9championsvgc2026regmbbo3-2', 'fit-ladder', 0),
      row('gen9championsvgc2026regmc-3', 'fit-ladder', 1650), row('gen9championsvgc2026regmabo3-4', 'fit-tournament', null),
    ].join('\n') + '\n');
    const samples = dumpSamples([dump], () => ['a', 'b']);
    expect(samples.map(sample => sample.rating)).toEqual([null, 0, 1650, null]);
    const { kept, dropped } = withoutUnratedLadder(samples);
    expect(kept.map(sample => sample.game)).toEqual(['gen9championsvgc2026regmc-3', 'gen9championsvgc2026regmabo3-4']);
    expect(dropped).toBe(2);
  });

  test('each family refits on its own games with the pre-registered holds, and the identity check guards the capture', () => {
    const samples = [
      ...synthetic('gen9ou', 'singles', [3, 1], 220, 1),
      ...synthetic('gen9doublesou', 'doubles', [1, 3], 220, 2),
    ];
    const names = ['bodies', 'matchup'];
    const families = [
      { name: 'standard-singles', singles: [2, 2], doubles: [2, 2] },
      { name: 'standard-doubles', singles: [2, 2], doubles: [2, 2] },
      { name: 'champions-singles', singles: [2, 2], doubles: [2, 2] },
    ];
    const reports = familyReports(samples, names, families, () => K, { seeds: 2, folds: 5, draws: 4, minGames: 20, hold: { shared: ['bodies'] } }, leaf);
    expect(reports.identity.off).toBe(0);
    expect(reports.families['champions-singles']).toMatchObject({ skipped: 'no games' });
    const singles = reports.families['standard-singles'];
    const doubles = reports.families['standard-doubles'];
    if (!('proposed' in singles) || !('proposed' in doubles)) throw new Error('missing reports');
    expect(singles.proposed.singles.bodies).toBe(2);
    expect(doubles.proposed.doubles.bodies).toBe(2);
    expect(singles.proposed.singles.matchup).toBeLessThan(doubles.proposed.doubles.matchup);
    expect(singles.games).toBe(220);
    expect(() => familyReports([{ ...samples[0], score: 0.9 }, ...samples.slice(1)], names, families, () => K,
      { seeds: 2, folds: 5, draws: 4, minGames: 20 }, leaf)).toThrow(/identity/);
  });

  describe('a weight fit on a dump from a search', () => {
    const row = (id: string, extra: Record<string, unknown>, g = [1, 2]) => JSON.stringify({
      id, turn: 2, tranche: 'fit-ladder', phase: 'early', gameType: 'singles', score: 0.1, faintedFraction: 0, p1Won: true, lastPair: false, g, ...extra,
    });
    const dumpOf = (...lines: string[]) => {
      const dump = join(mkdtempSync(join(tmpdir(), 'fit-families-')), 'merged.jsonl');
      writeFileSync(dump, `${lines.join('\n')}\n`);
      return dump;
    };

    test('a dump with any root field of a search marks all its samples; a static dump marks none', () => {
      const staticRow = (id: string) => row(id, { gameValue: null, decided: null, decidedHeld: null, forcedWinMass: null });
      const searched = dumpSamples([dumpOf(staticRow('gen9ou-1'), row('gen9ou-2', { gameValue: 0.2 }))], () => ['a', 'b']);
      expect(searched.map(sample => sample.search)).toEqual([true, true]);
      for (const field of [{ decided: 'p1' }, { decidedHeld: 'p2' }, { forcedWinMass: 0.5 }]) {
        expect(dumpSamples([dumpOf(row('gen9ou-3', field))], () => ['a', 'b'])[0].search, JSON.stringify(field)).toBe(true);
      }
      expect(dumpSamples([dumpOf(staticRow('gen9ou-4'), staticRow('gen9ou-5'))], () => ['a', 'b']).map(sample => sample.search)).toEqual([false, false]);
      expect(dumpSamples([dumpOf(row('gen9ou-6', {}))], () => ['a', 'b'])[0].search).toBe(false);
      const mixed = dumpSamples([dumpOf(staticRow('gen9ou-7')), dumpOf(row('gen9ou-8', { gameValue: -0.1 }))], () => ['a', 'b']);
      expect(mixed.map(sample => sample.search)).toEqual([false, true]);
    });

    const names = ['bodies', 'matchup'];
    const families = [{ name: 'standard-singles', singles: [2, 2], doubles: [2, 2] }];
    const options = { seeds: 2, folds: 5, draws: 4, minGames: 20 };

    test('the identity is skipped for samples of a search dump, and the fit runs on their features and outcomes', () => {
      const samples = synthetic('gen9ou', 'singles', [3, 1], 220, 1).map(sample => ({ ...sample, score: 0.37, search: true }));
      expect(() => familyReports(samples.map(sample => ({ ...sample, search: false })), names, families, () => K, options, leaf)).toThrow(/identity/);
      const reports = familyReports(samples, names, families, () => K, options, leaf);
      expect(reports.identity).toEqual({ samples: 0, off: 0, skipped: samples.length });
      const entry = reports.families['standard-singles'];
      if (!('weights' in entry)) throw new Error('no report');
      expect(entry.games).toBe(220);
    });

    test('a static sample next to a search sample is still checked', () => {
      const samples = synthetic('gen9ou', 'singles', [3, 1], 220, 1).map(sample => ({ ...sample, search: true }));
      samples[0] = { ...samples[0], search: false, score: 0.9 };
      expect(() => familyReports(samples, names, families, () => K, options, leaf)).toThrow(/identity: 1 of 1 /);
    });
  });

  test.each([['singles', 'gen9championsou-1', 'champions-singles'], ['doubles', 'gen9championsvgc2026regmc-1', 'champions-doubles']] as const)(
    'a game read in two versions leaves the identity check and is counted, one version off still stops it (%s)', (gameType, id, family) => {
      const reading = (g: number[]) => ({ weight: 0.5, score: leaf(Math.tanh(2 * g[0] + 2 * g[1]), gameType === 'doubles', 0), gameValue: null, g });
      const rowOf = (...versions: number[][]) => {
        const blended = blendReadings(versions.map(reading));
        return JSON.stringify({
          id, turn: 2, tranche: 'fit-ladder', phase: 'early', gameType, score: blended.score, faintedFraction: 0, p1Won: true, lastPair: false,
          g: blended.g, ...(blended.versions ? { versions: blended.versions } : {}),
        });
      };
      const read = (...lines: string[]) => {
        const dump = join(mkdtempSync(join(tmpdir(), 'fit-families-')), 'merged.jsonl');
        writeFileSync(dump, `${lines.join('\n')}\n`);
        const families = [{ name: family, singles: [2, 2], doubles: [2, 2] }];
        return familyReports(dumpSamples([dump], () => ['a', 'b']), ['bodies', 'matchup'], families, () => K, { seeds: 1, folds: 2, draws: 2, minGames: 20 }, leaf);
      };
      const short = rowOf([0.9, 0.4], [-0.6, -0.1]);
      expect(read(rowOf([0.1, 0.2]), short).identity).toEqual({ samples: 1, off: 0, blended: 1 });
      const off = JSON.stringify({ ...JSON.parse(rowOf([0.1, 0.2])), score: 0.9 });
      expect(() => read(off, short)).toThrow(/identity: 1 of 1 /);
    });

  test('a flagged weight is held in a second pass, which the report gives beside the first', () => {
    const samples = synthetic('gen9ou', 'singles', [3, -1.5], 260, 7);
    const names = ['bodies', 'matchup'];
    const families = [{ name: 'standard-singles', singles: [2, 2], doubles: [2, 2] }];
    const reports = familyReports(samples, names, families, () => K, { seeds: 2, folds: 5, draws: 6, minGames: 20 }, leaf);
    const entry = reports.families['standard-singles'];
    if (!('first' in entry)) throw new Error('no second pass');
    expect(entry.first.verdict.flagged).toContain('shared:matchup');
    expect(entry.weights.find(weight => weight.name === 'matchup')).toMatchObject({ free: false, fit: 2 });
    expect(entry.secondPassHeld).toEqual(['shared:matchup']);
  });

  test('the identity and the refit read the K of each family\'s rule set', () => {
    const championsK = { singles: { k0: 1.6, k1: 4.4 }, doubles: { k0: 1.9, k1: 4.2 } };
    const kOf = (ruleset: string) => (ruleset === 'champions' ? championsK : K);
    const leafOf = (tanh: number, doubles: boolean, ff: number, ruleset: string) => {
      const k = doubles ? kOf(ruleset).doubles : kOf(ruleset).singles;
      return 2 / (1 + Math.exp(-(k.k0 + k.k1 * ff) * tanh)) - 1;
    };
    const captured = (sample: FamilySample) => ({ ...sample, score: leafOf(Math.tanh(2 * sample.g[0] + 2 * sample.g[1]), false, 0, sample.ruleset) });
    const samples = [...synthetic('gen9ou', 'singles', [3, 1], 220, 3), ...synthetic('gen9championsou', 'singles', [3, 1], 220, 4)].map(captured);
    const names = ['bodies', 'matchup'];
    const families = [{ name: 'standard-singles', singles: [2, 2], doubles: [2, 2] }, { name: 'champions-singles', singles: [2, 2], doubles: [2, 2] }];
    const options = { seeds: 2, folds: 5, draws: 4, minGames: 20 };
    expect(familyReports(samples, names, families, kOf, options, leafOf).identity).toEqual({ samples: samples.length, off: 0 });
    expect(() => familyReports(samples, names, families, () => K, options, leaf)).toThrow(/identity/);
  });

  test('the identity starts from the capture-time weights when a table has moved since the capture', () => {
    const samples = synthetic('gen9ou', 'singles', [3, 1], 220, 3);
    const names = ['bodies', 'matchup'];
    const moved = [{ name: 'standard-singles', singles: [3, 2], doubles: [3, 2] }];
    const options = { seeds: 2, folds: 5, draws: 4, minGames: 20 };
    expect(() => familyReports(samples, names, moved, () => K, options, leaf)).toThrow(/identity/);
    expect(() => familyReports(samples, names, moved, () => K, { ...options, captured: { bodies: 2, matchup: 2 } }, leaf)).not.toThrow();
    expect(() => familyReports(samples, names, moved, () => K, { ...options, captured: { bodies: 2, matchup: 5 } }, leaf)).toThrow(/identity/);
    const report = familyReports(samples, names, moved, () => K, { ...options, captured: { bodies: 2, matchup: 2 } }, leaf).families['standard-singles'];
    if (!('weights' in report)) throw new Error('no report');
    expect(report.weights.find(weight => weight.name === 'bodies')?.hand).toBe(3);
  });

  test('the phase K of a family comes back from its own games', () => {
    const random = mulberry32(67);
    const truth = (ff: number) => 1 + 4 * ff;
    const samples: FamilySample[] = [];
    for (let game = 0; game < 700; game++) {
      for (const ff of [0, 1 / 3, 2 / 3]) {
        const g = [random() - 0.5, random() - 0.5];
        const z = Math.tanh(2 * g[0] + 2 * g[1]);
        samples.push({
          game: `gen9championsou-${game}`, set: `champions-singles|${game}`, gameType: 'singles', ruleset: 'champions', g,
          p1Won: random() < 1 / (1 + Math.exp(-truth(ff) * z)), faintedFraction: ff, score: 0, wp: true, lastPair: false,
        });
      }
    }
    const lastPairs = samples.slice(0, 50).map(sample => ({ ...sample, game: `${sample.game}-last`, p1Won: !sample.p1Won, lastPair: true }));
    const families = [{ name: 'champions-singles', singles: [2, 2], doubles: [2, 2] }, { name: 'champions-doubles', singles: [2, 2], doubles: [2, 2] }];
    const reports = phaseKReports([...samples, ...lastPairs], families, () => K, 20);
    expect(reports['champions-doubles']).toMatchObject({ skipped: expect.stringMatching(/^0 samples/) });
    const report = reports['champions-singles'];
    if (!('fitted' in report)) throw new Error('no report');
    expect(report.n).toBe(samples.length);
    expect(report.today).toEqual(K.singles);
    expect(Math.abs(report.fitted.k0 - 1)).toBeLessThan(0.6);
    expect(Math.abs(report.fitted.k1 - 4)).toBeLessThan(1.5);
    expect(report.buckets.late.brierFitted).toBeLessThan(report.buckets.late.brierToday);
    expect(report.spread.k1.lo).toBeLessThan(report.fitted.k1);
  });
  describe('new columns, lifted holds and model-form columns', () => {
    function phased(prefix: string, gameType: 'singles' | 'doubles', w0: number, w0Phase: number, games: number, seed: number, root = false): FamilySample[] {
      const random = mulberry32(seed);
      const out: FamilySample[] = [];
      for (let game = 0; game < games; game++) {
        for (let turn = 0; turn < 4; turn++) {
          const g = [random() - 0.5, random() - 0.5];
          const ff = random();
          const first = root ? Math.sign(g[0]) * Math.sqrt(Math.abs(g[0])) : g[0];
          const z = Math.tanh((w0 + w0Phase * ff) * first + 2 * g[1]);
          const doubles = gameType === 'doubles';
          out.push({
            game: `${prefix}-${game}`, set: `${prefix}-${game}`, gameType, ruleset: rulesetOfId(prefix), g,
            p1Won: random() < (leaf(z, doubles, ff) + 1) / 2, faintedFraction: ff, score: leaf(Math.tanh(2 * g[0] + 2 * g[1]), doubles, ff), wp: true, lastPair: false,
          });
        }
      }
      return out;
    }
    const names = ['bodies', 'matchup'];
    const tables = (name: string) => [{ name, singles: [2, 2], doubles: [2, 2] }];
    const options = { seeds: 3, folds: 5, draws: 6, minGames: 20 };
    const report = (samples: FamilySample[], family: string, columns: string[], tabled: ReturnType<typeof tables>, extra: object) => {
      const entry = familyReports(samples, columns, tabled, () => K, { ...options, ...extra }, leaf).families[family];
      if (!('proposed' in entry)) throw new Error('missing report');
      return entry;
    };

    test.each([['singles', 'gen9ou', 'standard-singles'], ['doubles', 'gen9doublesou', 'standard-doubles']] as const)(
      'a model-form column is held at 0 until its hold is lifted, and then the fit recovers the phase interaction (%s)', (gameType, prefix, family) => {
        const samples = phased(prefix, gameType, 1, 5, 320, 11);
        const forms = parseModelForms('phase:bodies');
        expect(forms).toEqual([{ kind: 'phase', key: 'bodies' }]);
        const formed = withModelForms(samples, names, tables(family), forms);
        expect(formed.names).toEqual(['bodies', 'matchup', 'bodies@phase']);
        expect(formed.families[0]).toMatchObject({ singles: [2, 2, 0], doubles: [2, 2, 0] });
        expect(formed.samples[0].g[2]).toBeCloseTo(samples[0].g[0] * samples[0].faintedFraction, 12);
        const held = report(formed.samples, family, formed.names, formed.families, {});
        expect(held.weights.find(weight => weight.name === 'bodies@phase')).toMatchObject({ free: false, fit: 0 });
        const lifted = report(formed.samples, family, formed.names, formed.families, { only: ['bodies', '*@phase'] });
        const side = gameType === 'doubles' ? lifted.proposed.doubles : lifted.proposed.singles;
        expect(side.matchup).toBe(2);
        expect(Math.abs(side.bodies - 1)).toBeLessThan(0.7);
        expect(Math.abs(side['bodies@phase'] - 5)).toBeLessThan(1.5);
        const plain = report(samples, family, names, tables(family), { only: ['bodies'] });
        expect(lifted.summary.pooled.meanLogLossDelta).toBeLessThan(plain.summary.pooled.meanLogLossDelta);
        expect(lifted.verdict.adopt).toBe(true);
      });

    test.each([['singles', 'gen9ou', 'standard-singles'], ['doubles', 'gen9doublesou', 'standard-doubles']] as const)(
      'a root column comes back with its weight, and the fit reads it better than the linear column alone (%s)', (gameType, prefix, family) => {
        const samples = phased(prefix, gameType, 3, 0, 320, 13, true);
        const formed = withModelForms(samples, names, tables(family), parseModelForms('root:bodies'));
        expect(formed.names).toEqual(['bodies', 'matchup', 'bodies@root']);
        samples.forEach((sample, i) => expect(formed.samples[i].g[2]).toBeCloseTo(Math.sign(sample.g[0]) * Math.sqrt(Math.abs(sample.g[0])), 12));
        const root = report(formed.samples, family, formed.names, formed.families, { only: ['bodies', 'bodies@root'] });
        const linear = report(samples, family, names, tables(family), { only: ['bodies'] });
        const side = gameType === 'doubles' ? root.proposed.doubles : root.proposed.singles;
        expect(side['bodies@root']).toBeGreaterThan(1.5);
        expect(root.inSample.fit.logLoss).toBeLessThan(linear.inSample.fit.logLoss);
      });

    test('a column the report is told to set starts at that weight, and the rest of the table stays at hand', () => {
      const samples = phased('gen9ou', 'singles', 3, 0, 260, 17);
      const entry = report(samples, 'standard-singles', names, tables('standard-singles'), { only: ['matchup'], set: { bodies: 3 } });
      expect(entry.proposed.singles.bodies).toBe(3);
      expect(entry.weights.find(weight => weight.name === 'bodies')).toMatchObject({ hand: 3, free: false });
    });

    test('naming a column the table does not have stops the report', () => {
      const samples = phased('gen9ou', 'singles', 3, 0, 260, 19);
      expect(() => report(samples, 'standard-singles', names, tables('standard-singles'), { only: ['nothing'] })).toThrow(/no weight named nothing/);
      expect(() => parseModelForms('cube:bodies')).toThrow(/model form/);
      expect(() => withModelForms(samples, names, tables('standard-singles'), parseModelForms('phase:nothing'))).toThrow(/no feature named nothing/);
    });

    test('the start weights of a run come from a name=weight list', () => {
      expect(parseWeightSet('boosts=0, boostsBiting=2.25')).toEqual({ boosts: 0, boostsBiting: 2.25 });
      expect(parseWeightSet('')).toEqual({});
      expect(() => parseWeightSet('boosts')).toThrow(/name=weight/);
    });

    test('a lifted hold leaves the pre-registered list, a name the list does not hold changes nothing', () => {
      const hold = { shared: ['trickRoom', 'choiceMismatch', 'boosts'], doubles: ['boosts'] };
      expect(liftHolds(hold, ['boosts'])).toEqual({ shared: ['trickRoom', 'choiceMismatch'], doubles: [] });
      expect(liftHolds(hold, [])).toEqual(hold);
      expect(liftHolds(hold, ['pairFocus'])).toEqual(hold);
    });
  });
});

function capturedRow(format: string, ruleset: StaticRuleset, id: string, faintedPerSide: number): string {
  const mon = (species: string, extra = {}) => set(species, ['splash', 'tackle'], extra);
  const battle: Battle = battleOf(format,
    [mon('Gliscor', { ability: 'Poison Heal', item: 'Toxic Orb' }), mon('Garchomp'), mon('Clefable'), mon('Blissey')],
    [mon('Garchomp'), mon('Snorlax'), mon('Toxapex'), mon('Clefable')]);
  battle.sides[0].pokemon[0].setStatus('tox', null, null, true);
  for (const side of battle.sides) {
    for (const lost of side.pokemon.slice(side.pokemon.length - faintedPerSide)) {
      lost.hp = 0;
      lost.fainted = true;
    }
  }
  const cache = createMatchupCache(ruleset);
  const features = evalFeatures(battle, cache);
  const scale = EVAL_WEIGHTS.scale / (4 * (EVAL_WEIGHTS.alive + EVAL_WEIGHTS.hp));
  return JSON.stringify({
    id, turn: 2 + faintedPerSide, tranche: 'fit-ladder', phase: 'early', gameType: battle.gameType === 'doubles' ? 'doubles' : 'singles',
    score: leafValue(battle, cache), faintedFraction: battleFaintedFraction(battle), p1Won: true, lastPair: false,
    g: FIT_FEATURE_KEYS.map(key => features[key] * scale),
  });
}

function dumpedRows(...lines: string[]): FamilySample[] {
  const dump = join(mkdtempSync(join(tmpdir(), 'fit-families-')), 'merged.jsonl');
  writeFileSync(dump, `${lines.join('\n')}\n`);
  return dumpSamples([dump], () => ['a', 'b']);
}

describe('standard singles starts from the phase form of its static', () => {
  const options = { seeds: 1, folds: 2, draws: 2, minGames: 20 };
  const singles = (faintedPerSide: number) => capturedRow('gen9customgame', 'standard', 'gen9ou-1', faintedPerSide);
  const doubles = (faintedPerSide: number) => capturedRow('gen9doublescustomgame', 'standard', 'gen9doublesou-1', faintedPerSide);

  test('captured rows of both game types pass the identity check at fainted share 0 and 0.5', () => {
    const rows = dumpedRows(singles(0), singles(2), doubles(0), doubles(2));
    expect(rows.map(row => row.faintedFraction)).toEqual([0, 0.5, 0, 0.5]);
    expect(rows[0].g[FIT_FEATURE_KEYS.indexOf('statusFix')]).not.toBe(0);
    const reports = familyReports(rows, FIT_FEATURE_KEYS, fitFamilies(), () => K, options, leaf);
    expect(reports.identity).toEqual({ samples: 4, off: 0 });
  });

  test('the phase K report scores today\'s static of those rows as the engine does', () => {
    const rows = dumpedRows(singles(0), singles(2));
    const many = Array.from({ length: 100 }, (_, i) => ({ ...rows[i % 2], set: `s${i}`, p1Won: i % 4 < 2 }));
    const report = phaseKReports(many, fitFamilies(), () => K, 2)['standard-singles'];
    if (!('buckets' in report)) throw new Error('no report');
    const brier = (row: FamilySample) => (((row.score + 1) / 2 - 1) ** 2 + ((row.score + 1) / 2) ** 2) / 2;
    expect(report.buckets.early.brierToday).toBeCloseTo(brier(rows[0]), 12);
    expect(report.buckets.late.brierToday).toBeCloseTo(brier(rows[1]), 12);
  });

  test('the refit prices both halves of each phase term and gives the form back with statusFix tied to bodies', () => {
    const random = mulberry32(73);
    const rows: FamilySample[] = Array.from({ length: 200 }, (_, i) => ({
      game: `gen9ou-${i >> 1}`, set: `gen9ou-${i >> 1}`, gameType: 'singles', ruleset: 'standard',
      g: Array.from({ length: FIT_FEATURE_KEYS.length }, () => (random() - 0.5) / 100), p1Won: random() < 0.5,
      faintedFraction: random() * 0.8, score: 0, wp: true, lastPair: false, search: true,
    }));
    const entry = familyReports(rows, FIT_FEATURE_KEYS, fitFamilies(), () => K, { ...options, hold: FIT_HOLD }, leaf).families['standard-singles'];
    if (!('weights' in entry)) throw new Error('no report');
    const row = (name: string) => entry.weights.find(weight => weight.table === 'shared' && weight.name === name);
    expect([row('bodies'), row('bodies@phase'), row('matchup'), row('matchup@phase')].map(weight => weight?.hand)).toEqual([148, 232, 137, 327]);
    expect(row('statusFix')).toMatchObject({ hand: 0, free: false });
    const proposed = entry.proposed.singles;
    expect(entry.form).toEqual({
      base: { bodies: proposed.bodies, matchup: proposed.matchup, statusFix: proposed.bodies },
      phase: { bodies: proposed['bodies@phase'], matchup: proposed['matchup@phase'], statusFix: proposed['bodies@phase'] },
    });
  });
});

describe('the harness\'s own five families under its own holds', () => {
  const width = FIT_FEATURE_KEYS.length;

  function searchedRows(prefix: string, gameType: 'singles' | 'doubles'): FamilySample[] {
    const random = mulberry32(71);
    return Array.from({ length: 100 }, (_, i) => ({
      game: `${prefix}-${i >> 1}`, set: `${prefix}-${i >> 1}`, gameType, ruleset: rulesetOfId(prefix),
      g: Array.from({ length: width }, () => (random() - 0.5) / 100), p1Won: random() < 0.5, faintedFraction: random() * 0.8,
      score: 0, wp: true, lastPair: false, search: true,
    }));
  }

  test.each([
    ['standard-singles', 'gen9ou', 'singles'],
    ['standard-doubles', 'gen9doublesou', 'doubles'],
    ['vgc-doubles', 'gen9vgc2026regi', 'doubles'],
    ['champions-singles', 'gen9championsou', 'singles'],
    ['champions-doubles', 'gen9championsvgc2026regmc', 'doubles'],
  ] as const)('%s gives a result and holds its stage weight at today\'s value', (family, prefix, gameType) => {
    const options = { seeds: 1, folds: 2, draws: 2, minGames: 20, hold: FIT_HOLD };
    const entry = familyReports(searchedRows(prefix, gameType), FIT_FEATURE_KEYS, fitFamilies(), () => K, options, leaf).families[family];
    if (!('weights' in entry)) throw new Error('no report');
    const boosts = entry.weights.filter(weight => weight.name === 'boosts');
    expect(boosts.length).toBeGreaterThan(0);
    for (const weight of boosts) expect(weight).toMatchObject({ free: false, fit: weight.hand });
  });
});

describe('a shrunk refit goes part of the way from today\'s weights to the fit', () => {
  const names = ['bodies', 'matchup'];
  const options = { seeds: 2, folds: 5, draws: 4, minGames: 20 };

  test.each([['singles', 'gen9ou', 'standard-singles'], ['doubles', 'gen9doublesou', 'standard-doubles']] as const)(
    'in the proposed table and in every fold (%s)', (gameType, prefix, family) => {
      const samples = synthetic(prefix, gameType, [3, 1], 220, 1);
      const at = (shrink?: number) => {
        const families = [{ name: family, singles: [2, 2], doubles: [2, 2] }];
        const entry = familyReports(samples, names, families, () => K, { ...options, ...(shrink === undefined ? {} : { shrink }) }, leaf).families[family];
        if (!('proposed' in entry)) throw new Error('no report');
        const side = gameType === 'doubles' ? entry.proposed.doubles : entry.proposed.singles;
        return { entry, table: [side.bodies, side.matchup] };
      };
      const full = at();
      expect(at(1)).toEqual({ ...full, entry: { ...full.entry, options: { ...options, shrink: 1 } } });
      const none = at(0);
      expect(none.table).toEqual([2, 2]);
      for (const run of none.entry.cv) expect(run.fit).toEqual(run.hand);
      expect(none.entry.inSample.fit).toEqual(none.entry.inSample.hand);
      expect(none.entry.verdict.adopt).toBe(false);
      const half = at(0.5);
      half.table.forEach((weight, j) => expect(weight).toBeCloseTo((2 + full.table[j]) / 2, 12));
      expect(half.entry.weights.map(weight => weight.fit)).toEqual(full.entry.weights.map(weight => weight.fit));

      const atK: AtKSample[] = samples.map(sample => ({
        g: sample.g, won: sample.p1Won, doubles: gameType === 'doubles', faintedFraction: sample.faintedFraction, game: sample.set,
      }));
      const { layout, start } = layoutOf([2, 2], [2, 2]);
      for (const run of half.entry.cv) {
        const folds = assignFolds([...new Set(atK.map(sample => sample.game))], 5, run.seed);
        let logLoss = 0;
        for (let fold = 0; fold < 5; fold++) {
          const fit = fitWeightsAtK(atK.filter(sample => folds.get(sample.game) !== fold), start, layout, K, [true, true]);
          const scored = scoreAtK(atK.filter(sample => folds.get(sample.game) === fold), fit.map((value, m) => (start[m] + value) / 2), layout, K);
          logLoss += scored.logLoss * scored.n;
        }
        expect(run.fit.logLoss).toBeCloseTo(logLoss / atK.length, 12);
      }
    });

  test('at 0 the standard singles form comes back as it is today', () => {
    const rows = synthetic('gen9ou', 'singles', [3, 1], 220, 1).map(sample => ({
      ...sample, g: FIT_FEATURE_KEYS.map((_, j) => (sample.g[j % 2] * (j + 1)) % 0.01), search: true,
    }));
    const [standard] = fitFamilies();
    const entry = familyReports(rows, FIT_FEATURE_KEYS, [standard], () => K, { ...options, shrink: 0 }, leaf).families['standard-singles'];
    if (!('proposed' in entry)) throw new Error('no report');
    expect(entry.form).toEqual(standard.form);
  });

  test('the lever takes a share from 0 to 1 and stops on anything else', () => {
    expect([parseShrink('0'), parseShrink('0.5'), parseShrink('1')]).toEqual([0, 0.5, 1]);
    for (const text of ['half', '-0.5', '1.5', ' ']) expect(() => parseShrink(text), text).toThrow(/EVAL_FIT_SHRINK/);
  });
});

describe('root scale of search values', () => {
  const SCALE = (ff: number, c0: number, c1: number) => c0 + c1 * ff;

  function searched(prefix: string, gameType: 'singles' | 'doubles', c0: number, c1: number, games: number, seed: number): FamilySample[] {
    const random = mulberry32(seed);
    const out: FamilySample[] = [];
    for (let game = 0; game < games; game++) {
      for (let turn = 0; turn < 4; turn++) {
        const faintedFraction = random() * 0.8;
        const z = (random() - 0.5) * 6;
        const p = 1 / (1 + Math.exp(-SCALE(faintedFraction, c0, c1) * z));
        out.push({
          game: `${prefix}-${game}`, set: `${prefix}-${game}`, gameType, ruleset: rulesetOfId(prefix), g: [], p1Won: random() < p,
          faintedFraction, score: Math.tanh(z / 2), wp: true, lastPair: false,
        });
      }
    }
    return out;
  }

  const kOf = () => K;
  const families = [
    ['singles', 'gen9ou', 'standard-singles', K.singles], ['doubles', 'gen9doublesou', 'standard-doubles', K.doubles],
    ['doubles', 'gen9vgc2026regi', 'vgc-doubles', K.doubles],
  ] as const;

  test.each(families)('a search that reads its odds 40 percent too sure comes back as a scale under 1 (%s %s)', (gameType, prefix, family, k) => {
    const rows = searched(prefix, gameType, 0.7, 0.3, 900, 31);
    const report = rootScaleReports(rows, kOf, kOf, 40)[family];
    if (!('scale' in report)) throw new Error('skipped');
    expect(report.n).toBe(rows.length);
    expect(report.sets).toBe(900);
    expect(report.capturedK).toEqual(k);
    for (const ff of [0.2, 0.4, 0.6]) expect(Math.abs(report.scale.k0 + report.scale.k1 * ff - SCALE(ff, 0.7, 0.3))).toBeLessThan(0.1);
    const at = (ff: number) => (k.k0 + k.k1 * ff) * SCALE(ff, 0.7, 0.3);
    for (const ff of [0.1, 0.4, 0.7]) expect(Math.abs(report.kPrime.k0 + report.kPrime.k1 * ff - at(ff)) / at(ff)).toBeLessThan(0.1);
    for (const bucket of ['early', 'mid', 'late'] as const) {
      expect(report.buckets[bucket].n).toBeGreaterThan(100);
      expect(report.buckets[bucket].logLossFitted).toBeLessThan(report.buckets[bucket].logLossToday);
      expect(report.buckets[bucket].brierFitted).toBeLessThan(report.buckets[bucket].brierToday);
    }
    const third = report.spread.at.find(entry => Math.abs(entry.ff - 1 / 3) < 1e-9)!;
    expect(third.k).toBeCloseTo((k.k0 + k.k1 / 3) * (report.scale.k0 + report.scale.k1 / 3), 10);
    expect(third.lo).toBeLessThan(at(1 / 3));
    expect(third.hi).toBeGreaterThan(at(1 / 3));
  });

  test.each(families)('an honest search reads a scale of 1, and the last pair, which the bank prices by its race, stays out (%s %s)', (gameType, prefix, family) => {
    const honest = searched(prefix, gameType, 1, 0, 400, 37);
    const withLast = [...honest, ...searched(prefix, gameType, -3, 0, 60, 41).map(row => ({ ...row, game: `last-${row.game}`, set: `last-${row.set}`, lastPair: true }))];
    const plain = rootScaleReports(honest, kOf, kOf, 20)[family];
    const mixed = rootScaleReports(withLast, kOf, kOf, 20)[family];
    if (!('scale' in plain) || !('scale' in mixed)) throw new Error('skipped');
    expect(Math.abs(plain.scale.k0 + plain.scale.k1 * 0.4 - 1)).toBeLessThan(0.15);
    expect(mixed.n).toBe(honest.length);
    expect(mixed.scale).toEqual(plain.scale);
  });

  test('a family below 100 positions is skipped, and a certain value (v = 1) is counted and clamped, not infinite', () => {
    const few = searched('gen9ou', 'singles', 1, 0, 20, 43);
    expect(rootScaleReports(few, kOf, kOf, 10)['standard-singles']).toMatchObject({ skipped: expect.stringMatching(/below 100/) });
    const rows = searched('gen9ou', 'singles', 1, 0, 300, 47);
    rows[0] = { ...rows[0], score: 1, p1Won: true };
    rows[1] = { ...rows[1], score: -1, p1Won: true };
    const report = rootScaleReports(rows, kOf, kOf, 10)['standard-singles'];
    if (!('scale' in report)) throw new Error('skipped');
    expect(report.clamped).toBe(2);
    expect(Number.isFinite(report.scale.k0) && Number.isFinite(report.scale.k1)).toBe(true);
  });

  test('the K table of a capture is read from a stamp with one K per rule set and game type', () => {
    const stamp = JSON.stringify({
      standard: K, vgc: K, champions: { singles: K.singles, doubles: { k0: 1.86, k1: 4.17 } },
    });
    const captured = parseKTable(stamp);
    expect(captured('standard')).toEqual(K);
    expect(captured('vgc')).toEqual(K);
    expect(captured('champions').doubles).toEqual({ k0: 1.86, k1: 4.17 });
    expect(() => parseKTable(JSON.stringify({ standard: K }))).toThrow(/vgc/);
    expect(() => parseKTable(JSON.stringify({ standard: K, vgc: K, champions: { singles: K.singles, doubles: { k0: 1 } } }))).toThrow(/champions.*doubles/);
  });

  test('a capture made under another K table is refused', () => {
    const rows = searched('gen9doublesou', 'doubles', 1, 0, 200, 53);
    const other = () => ({ singles: K.singles, doubles: { k0: K.doubles.k0 + 0.5, k1: K.doubles.k1 } });
    expect(() => rootScaleReports(rows, kOf, other, 10)).toThrow(/standard-doubles.*capture/);
    const singles = searched('gen9ou', 'singles', 1, 0, 200, 59);
    expect(() => rootScaleReports(singles, kOf, other, 10)).not.toThrow();
  });
});

describe('scripts/k-stamp.mjs writes the K table the leaf resolves', () => {
  const run = () => spawnSync(process.execPath, ['scripts/k-stamp.mjs'], { cwd: process.cwd(), encoding: 'utf8' });

  test('parseKTable reads the stamp for every rule set and game type', () => {
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    const stamp = parseKTable(result.stdout);
    for (const ruleset of ['standard', 'vgc', 'champions'] as const) {
      for (const gameType of ['singles', 'doubles'] as const) expect(stamp(ruleset)[gameType], `${ruleset} ${gameType}`).toEqual(JSON.parse(result.stdout)[ruleset][gameType]);
    }
  });

  test('the stamp holds today\'s five family values', () => {
    const stamp = JSON.parse(run().stdout);
    expect(stamp).toEqual({
      standard: { singles: { k0: 2.28, k1: 1.49 }, doubles: { k0: 2.98, k1: 0.88 } },
      vgc: { singles: { k0: 2.28, k1: 1.49 }, doubles: { k0: 2.98, k1: 0.88 } },
      champions: { singles: { k0: 2.28, k1: 1.49 }, doubles: { k0: 1.86, k1: 4.17 } },
    });
  });
});
