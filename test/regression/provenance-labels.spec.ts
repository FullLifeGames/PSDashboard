import { test, expect, describe } from 'vitest';
import {
  buildTeamsFromReplay,
  solveReplaySpreads,
  inferOpponentTeam,
  parseReplayLogWithObservations,
  applyInferredSpreads,
  INFERRED_ITEM_DETAIL,
  RULED_OUT_ITEM_DETAIL,
  INFERRED_SPREAD_DETAIL,
  MEASURED_HP_SPREAD_DETAIL,
  ORDER_SPREAD_DETAIL,
  logRules,
} from '@fulllifegames/replay-core';
import type { SmogonUsageStats, OpponentTeamInfo, RevealedPokemonInfo } from '@fulllifegames/replay-core';
import { sourceLabel } from '../../src/lib/provenance-labels';
import { buildSensitivityTargets } from '../../src/lib/team-knowledge';
import { spriteUrl } from '../../src/lib/sprite-url';

describe('Choice Scarf inference reaches the build and the panel', () => {
  const log = (extra: string[] = []) => [
    '|player|p1|Alice|', '|player|p2|Bob|', '|gen|8', '|tier|[Gen 8] OU',
    '|poke|p1|Magnezone|', '|poke|p1|Garchomp, M|', '|poke|p2|Corviknight, M|',
    '|start', '|switch|p1a: Magnezone|Magnezone|100/100', '|switch|p2a: Corviknight|Corviknight, M|100/100', '|turn|1',
    ...extra,
  ].join('\n');
  const scarfIn = new Map([
    ['p1:magnezone', { evs: { hp: 4, atk: 0, def: 0, spa: 252, spd: 0, spe: 252 }, nature: 'Timid', item: 'Choice Scarf', itemReason: 'moved-first' as const }],
  ]);
  const scarfOut = new Map([
    ['p1:garchomp', { evs: { hp: 0, atk: 252, def: 0, spa: 0, spd: 4, spe: 252 }, nature: 'Jolly', item: 'Leftovers', itemReason: 'moved-second' as const }],
  ]);
  const item = (species: string, info: OpponentTeamInfo) => info.pokemon.find(mon => mon.species === species)!.item;

  test.each([
    ['moved-first', 'moved-second', 'moved first, Choice Scarf inferred', 'moved second, Choice Scarf ruled out'],
    ['moved-second-room', 'moved-first-room', 'moved second under Trick Room, Choice Scarf inferred', 'moved first under Trick Room, Choice Scarf ruled out'],
  ] as const)('the reasons %s and %s read as "%s" and "%s", and the first marks the item', (inferredReason, ruledOutReason, inferredText, ruledOutText) => {
    const inferred = new Map([['p1:magnezone', { ...scarfIn.get('p1:magnezone')!, itemReason: inferredReason }]]);
    const ruledOut = new Map([['p1:garchomp', { ...scarfOut.get('p1:garchomp')!, itemReason: ruledOutReason }]]);
    const magnezone = item('Magnezone', applyInferredSpreads(inferOpponentTeam(log(), 'p1'), 'p1', inferred));
    const garchomp = item('Garchomp', applyInferredSpreads(inferOpponentTeam(log(), 'p1'), 'p1', ruledOut));
    expect(magnezone.sourceDetail).toBe(inferredText);
    expect(garchomp.sourceDetail).toBe(ruledOutText);
    expect(sourceLabel(magnezone.source, magnezone.probability, magnezone.sourceDetail)).toBe('inferred');
    expect(sourceLabel(garchomp.source, garchomp.probability, garchomp.sourceDetail)).toBe('guessed');
  });

  test('an inferred Choice Scarf reaches the built set and the panel overlay as "inferred"', () => {
    const { p1Team } = buildTeamsFromReplay(log(), { inferredSpreads: scarfIn });
    expect(p1Team.find(set => set.species === 'Magnezone')?.item).toBe('Choice Scarf');
    const magnezone = item('Magnezone', applyInferredSpreads(inferOpponentTeam(log(), 'p1'), 'p1', scarfIn));
    expect(magnezone.value).toBe('Choice Scarf');
    expect(magnezone.sourceDetail).toBe(INFERRED_ITEM_DETAIL);
    expect(sourceLabel(magnezone.source, magnezone.probability, magnezone.sourceDetail)).toBe('inferred');
  });

  test('a revealed item beats an inferred one in the set and the overlay', () => {
    const revealed = log(['|-enditem|p1a: Magnezone|Air Balloon', '|turn|2']);
    const { p1Team } = buildTeamsFromReplay(revealed, { inferredSpreads: scarfIn });
    expect(p1Team.find(set => set.species === 'Magnezone')?.item).toBe('Air Balloon');
    const magnezone = item('Magnezone', applyInferredSpreads(inferOpponentTeam(revealed, 'p1'), 'p1', scarfIn));
    expect(magnezone.source).toBe('revealed');
    expect(magnezone.sourceDetail).not.toBe(INFERRED_ITEM_DETAIL);
  });

  test('a dropped Scarf is replaced by the same item in set and overlay', () => {
    const { p1Team } = buildTeamsFromReplay(log(), { inferredSpreads: scarfOut });
    expect(p1Team.find(set => set.species === 'Garchomp')?.item).toBe('Leftovers');
    const garchomp = item('Garchomp', applyInferredSpreads(inferOpponentTeam(log(), 'p1'), 'p1', scarfOut));
    expect(garchomp.value).toBe('Leftovers');
    expect(garchomp.sourceDetail).toBe(RULED_OUT_ITEM_DETAIL);
    expect(sourceLabel(garchomp.source, garchomp.probability, garchomp.sourceDetail)).toBe('guessed');
  });

  test('an unresolved drop never lets the usage Scarf back into the set', () => {
    const usage: SmogonUsageStats = {
      format: 'gen8ou', month: '2026-08', source: 'test',
      pokemon: {
        garchomp: {
          species: 'Garchomp', rawCount: 100, abilities: [], moves: [], spreads: [],
          items: [
            { value: 'Choice Scarf', probability: 0.5, sourceDetail: 'test' },
            { value: 'Rocky Helmet', probability: 0.3, sourceDetail: 'test' },
          ],
        },
      },
    };
    const raw = new Map([['p1:garchomp', { ...scarfOut.get('p1:garchomp')!, item: '' }]]);
    const { p1Team } = buildTeamsFromReplay(log(), { inferredSpreads: raw, usageStats: usage });
    expect(p1Team.find(set => set.species === 'Garchomp')?.item).toBe('Rocky Helmet');
  });

  test('the app path carries a Scarf decision the full solve forfeited on misfit damage', () => {
    const raceLog = [
      '|player|p1|Alice|', '|player|p2|Bob|', '|gen|9', '|tier|[Gen 9] OU',
      '|poke|p1|Deoxys-Speed|', '|poke|p2|Darkrai|',
      '|start', '|switch|p1a: Deoxys|Deoxys-Speed|100/100', '|switch|p2a: Darkrai|Darkrai|100/100', '|turn|1',
      '|move|p2a: Darkrai|Dark Pulse|p1a: Deoxys', '|-damage|p1a: Deoxys|0 fnt', '|faint|p1a: Deoxys', '|turn|2',
    ].join('\n');
    const { speedOrders } = parseReplayLogWithObservations(raceLog);
    expect(speedOrders).toHaveLength(1);
    const contradictory = ['0.10', '0.60'].map(fraction => ({
      attackerSpecies: 'Darkrai', defenderSpecies: 'Deoxys-Speed', attackerSide: 'p2' as const, moveId: 'darkpulse',
      observedFraction: Number(fraction), lethal: false, attackerBoosts: {}, defenderBoosts: {}, attackerStatus: '', screens: [], weather: '',
    }));
    const solved = solveReplaySpreads(raceLog, contradictory, { speedOrders });
    expect(solved.get('p2:darkrai')?.item).toBe('Choice Scarf');
    const { p2Team } = buildTeamsFromReplay(raceLog, { inferredSpreads: solved });
    expect(p2Team.find(set => set.species === 'Darkrai')?.item).toBe('Choice Scarf');
  });

  test.each([
    [INFERRED_ITEM_DETAIL, RULED_OUT_ITEM_DETAIL],
    ['moved second under Trick Room, Choice Scarf inferred', 'moved first under Trick Room, Choice Scarf ruled out'],
  ])('sensitivity probes skip an inferred Scarf and keep a dropped one out of the alternatives ("%s")', (inferredText, ruledOutText) => {
    const usage: SmogonUsageStats = {
      format: 'gen8ou', month: '2026-08', source: 'test',
      pokemon: {
        magnezone: {
          species: 'Magnezone', rawCount: 100, abilities: [], moves: [], spreads: [],
          items: [
            { value: 'Choice Specs', probability: 0.5, sourceDetail: 'test' },
            { value: 'Leftovers', probability: 0.3, sourceDetail: 'test' },
            { value: 'Choice Scarf', probability: 0.1, sourceDetail: 'test' },
          ],
        },
        garchomp: {
          species: 'Garchomp', rawCount: 100, abilities: [], moves: [], spreads: [],
          items: [
            { value: 'Choice Scarf', probability: 0.5, sourceDetail: 'test' },
            { value: 'Leftovers', probability: 0.3, sourceDetail: 'test' },
            { value: 'Rocky Helmet', probability: 0.1, sourceDetail: 'test' },
          ],
        },
      },
    };
    const mon = (species: string, value: string, sourceDetail: string): RevealedPokemonInfo => ({
      species, moves: [], ability: { value: '', source: 'unknown' },
      item: { value, source: 'guessed', sourceDetail },
      teraType: { value: '', source: 'unknown' },
      evs: { value: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, source: 'unknown' }, level: 100, gender: '',
    });
    const info: OpponentTeamInfo = { pokemon: [
      mon('Magnezone', 'Choice Scarf', inferredText),
      mon('Garchomp', 'Leftovers', ruledOutText),
    ] };
    expect(buildSensitivityTargets(info, usage)).toEqual([{ species: 'Garchomp', items: ['Rocky Helmet'] }]);
  });

  test.each(['singles', 'doubles'])('%s: sensitivity probes skip a boost item a knockout decided', gametype => {
    const slot = gametype === 'singles' ? 'p2a' : 'p2b';
    const log = [
      '|player|p1|Alice|', '|player|p2|Bob|', `|gametype|${gametype}`, '|gen|9', '|tier|[Gen 9] OU',
      '|poke|p1|Magnezone|', '|poke|p2|Iron Bundle|', '|start', '|switch|p1a: Magnezone|Magnezone|100/100',
      `|switch|${slot}: Iron Bundle|Iron Bundle|100/100`, '|turn|1',
    ].join('\n');
    const solved = new Map([['p2:ironbundle', { evs: { hp: 4, atk: 0, def: 0, spa: 252, spd: 0, spe: 252 }, nature: 'Timid', item: 'Choice Specs', itemReason: 'boost' as const }]]);
    const info = applyInferredSpreads(inferOpponentTeam(log, 'p2'), 'p2', solved);
    const usage: SmogonUsageStats = {
      format: 'gen9ou', month: '2026-08', source: 'test',
      pokemon: {
        ironbundle: {
          species: 'Iron Bundle', rawCount: 100, abilities: [], moves: [], spreads: [],
          items: ['Booster Energy', 'Choice Specs', 'Focus Sash'].map((value, index) => ({ value, probability: 0.5 - index * 0.1, sourceDetail: 'test' })),
        },
      },
    };
    expect(info.pokemon[0].item.value).toBe('Choice Specs');
    expect(buildSensitivityTargets(info, usage)).toEqual([]);
  });
});

describe('stats panel display helpers', () => {
  test('sprite URLs drop base-name hyphens but keep forme hyphens (Ting-Lu)', () => {
    expect(spriteUrl('Ting-Lu', logRules(''))).toBe('https://play.pokemonshowdown.com/sprites/gen5/tinglu.png');
    expect(spriteUrl('Chien-Pao', logRules(''))).toBe('https://play.pokemonshowdown.com/sprites/gen5/chienpao.png');
    expect(spriteUrl('Kommo-o', logRules(''))).toBe('https://play.pokemonshowdown.com/sprites/gen5/kommoo.png');
    expect(spriteUrl('Rotom-Wash', logRules(''))).toBe('https://play.pokemonshowdown.com/sprites/gen5/rotom-wash.png');
    expect(spriteUrl('Ninetales-Alola', logRules(''))).toBe('https://play.pokemonshowdown.com/sprites/gen5/ninetales-alola.png');
    expect(spriteUrl('Greninja-*', logRules(''))).toBe('https://play.pokemonshowdown.com/sprites/gen5/greninja.png');
    expect(spriteUrl('Mr. Mime', logRules(''))).toBe('https://play.pokemonshowdown.com/sprites/gen5/mrmime.png');
  });
});

describe('provenance labels', () => {
  test('a damage-fitted spread reads fitted, a usage guess reads guessed with its share', () => {
    expect(sourceLabel('guessed', undefined, INFERRED_SPREAD_DETAIL)).toBe('fitted');
    expect(sourceLabel('guessed', 0.318)).toBe('guessed 31.8%');
    expect(sourceLabel('guessed')).toBe('guessed');
    expect(sourceLabel('revealed', undefined, INFERRED_SPREAD_DETAIL)).toBe('revealed');
  });
  test('a spread the move order or the HP of the log checked says so, and fitted stays with damage', () => {
    expect(sourceLabel('guessed', undefined, ORDER_SPREAD_DETAIL)).toBe('from move order');
    expect(sourceLabel('guessed', undefined, MEASURED_HP_SPREAD_DETAIL)).toBe('HP from log');
    expect(sourceLabel('guessed', undefined, INFERRED_SPREAD_DETAIL)).toBe('fitted');
    expect(sourceLabel('manual', undefined, ORDER_SPREAD_DETAIL)).toBe('manual');
  });
});
