import { describe, expect, test } from 'vitest';
import { Dex } from '@pkmn/sim';
import { buildSmogonStatsUrls, getSmogonStatsFormat } from '../../src/lib/smogon-stats';

// A Gen 4 Doubles OU game must not read Gen 9 usage (`ouFallbackFormat`), or its unshown bodies would be Gen 9 species.
const genOf = (id: string) => id.match(/^gen\d+/)?.[0];

describe('the stats file of a doubles format', () => {
  test('every format of the Dex reads a stats file of its own generation', () => {
    const formats = Dex.formats.all().filter(format => format.effectType === 'Format');
    expect(formats.length).toBeGreaterThan(150);
    expect(formats.filter(format => /doubles|vgc/.test(format.id) && genOf(format.id) !== 'gen9').length).toBeGreaterThan(10);
    const wrong = formats.filter(format => genOf(format.id) && genOf(getSmogonStatsFormat(format.id)) !== genOf(format.id))
      .map(format => `${format.id} -> ${getSmogonStatsFormat(format.id)}`);
    expect(wrong).toEqual([]);
  });

  test('Gen 4 and Gen 3 Doubles OU read their own generation, then its OU and Ubers files', () => {
    expect(getSmogonStatsFormat('gen4doublesou')).toBe('gen4doublesou');
    expect(buildSmogonStatsUrls('gen4doublesou').map(candidate => candidate.format)).toEqual(['gen4doublesou', 'gen4ou', 'gen4ubers']);
    expect(buildSmogonStatsUrls('gen3doublesou').map(candidate => candidate.format)).toEqual(['gen3doublesou', 'gen3ou', 'gen3ubers']);
    expect(buildSmogonStatsUrls('smogtours-gen4doublesou-12')[0].url).toBe('https://data.pkmn.cc/stats/gen4doublesou.json');
  });

  test('the Generation 9 answers stay: Doubles OU, its variants and the year files of VGC', () => {
    for (const id of ['gen9doublesou', 'gen9doublesubers', 'gen9doublescustomgame', 'gen9doubleslc', 'doublesou']) {
      expect(getSmogonStatsFormat(id)).toBe('gen9doublesou');
    }
    expect(getSmogonStatsFormat('gen9nationaldexdoubles')).toBe('gen9nationaldexdoubles');
    expect(getSmogonStatsFormat('gen9vgc2026regi')).toBe('gen9vgc2026');
    expect(getSmogonStatsFormat('gen9championsvgc2026regmb')).toBe('gen9championsvgc2026');
  });
});

const walk = (id: string) => buildSmogonStatsUrls(id).map(candidate => candidate.format);
const natDex = (gen: string) => [`${gen}nationaldex`, `${gen}nationaldexubers`, `${gen}ou`, `${gen}ubers`];

describe('the stats files of a National Dex format', () => {
  test.each([
    ['gen9natdexdraft', ['gen9natdexdraft', ...natDex('gen9')]],
    ['gen9nationaldexdraft', ['gen9nationaldexdraft', ...natDex('gen9')]],
    ['gen8natdexdraft', ['gen8natdexdraft', ...natDex('gen8')]],
    ['gen9nationaldex', natDex('gen9')],
    ['gen7nationaldex', natDex('gen7')],
    ['gen9nationaldexubers', ['gen9nationaldexubers', 'gen9nationaldex', 'gen9ou', 'gen9ubers']],
    ['gen9nationaldexdoubles', ['gen9nationaldexdoubles', ...natDex('gen9')]],
    ['gen9natdexdoublesdraft', ['gen9nationaldexdoubles', ...natDex('gen9')]],
  ])('%s reads the National Dex files of its generation before OU and Ubers', (id, files) => {
    expect(walk(id)).toEqual(files);
  });
});
