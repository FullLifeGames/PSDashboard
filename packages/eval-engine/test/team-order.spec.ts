import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';
import {
  buildTeamsFromReplay, customGameOf, dexOf, formatRules, type GameRules,
  getBranchSimulatorFormat,
  parseReplayLog,
  parseReplayLogWithObservations,
  replayBringOnly,
  type ReplayData,
  type TurnSnapshot, inferReplayFormatId,
} from '@fulllifegames/replay-core';
import { buildChoiceLockContext } from '../src/choice-lock';
import { reconstructBranchRuntime } from '../src/branch-engine';
import { wasShownBody, shownIdsOfSnapshot, reorderForLeads, sameBodyName, trimTeamToBring } from '../src/branch/team-order';
import type { SimBattle } from '../src/branch/types';
import { deserializeBattleExact } from '../src/forward-model';
import { loadSimMods } from '../src/forward/sim-mods';
import { serializeLiveBattle } from '../src/serialize';
import { Battle, Teams, type ID } from '@pkmn/sim';
import { extractLeads, findPokemonOnSide } from '../src/branch/protocol-choices';
import { orderTeams } from '../src/branch/runtime-session';
import { set } from './named-games-support';

// The scene needs the six-body team: the bring list names the Ditto's own species, so this describe rebuilds without
// `bringOnly`.

const replayOf = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf-8')) as ReplayData;

interface Rebuilt { positions: Map<number, SimBattle>; snapshots: TurnSnapshot[]; atTarget: SimBattle }

async function rebuild(name: string, through: number, bringLimited = true): Promise<Rebuilt> {
  const replay = replayOf(name);
  await loadSimMods(inferReplayFormatId(replay));
  const { snapshots, observations, speedOrders } = parseReplayLogWithObservations(replay.log);
  const { p1Team, p2Team } = buildTeamsFromReplay(replay.log, { observations, speedOrders });
  const snapshotFor = (turn: number) => snapshots[Math.min(turn - 1, snapshots.length - 1)] ?? null;
  const serialized = new Map<number, string>();
  // The bank captures a turn's position when the replay reaches the next one: a capture through turn N targets N + 1.
  const run = (capture: boolean) => reconstructBranchRuntime({
    format: getBranchSimulatorFormat(replay), p1Team, p2Team, replayLog: replay.log, targetTurn: capture ? through + 1 : through, snapshot: snapshotFor(capture ? through + 1 : through),
    playerNames: [replay.players[0], replay.players[1]],
    choiceLocks: buildChoiceLockContext(replay.log, { p1Team, p2Team }, observations),
    bringOnly: bringLimited ? replayBringOnly(replay, parseReplayLog(replay.log)) ?? undefined : undefined,
    deadlineMs: 120_000,
    capturePositions: capture ? { snapshotFor, onPosition: (turn, battle) => { serialized.set(turn, serializeLiveBattle(battle)); } } : undefined,
  });
  await run(true);
  const atTarget = await run(false);
  return {
    positions: new Map([...serialized].map(([turn, text]) => [turn, deserializeBattleExact(text) as unknown as SimBattle])),
    snapshots, atTarget: atTarget.battleStream.battle as unknown as SimBattle,
  };
}

const living = (battle: SimBattle, sideIdx: number) => battle.sides[sideIdx].pokemon.filter(body => !body.fainted && body.hp > 0).map(body => body.name);
const onField = (battle: SimBattle, sideIdx: number) => battle.sides[sideIdx].active.filter(body => body && !body.fainted).map(body => body.name);

function unshownOnField(battle: SimBattle, snapshot: TurnSnapshot): string[] {
  return [0, 1].flatMap(sideIdx => {
    const seen = (sideIdx === 0 ? snapshot.p1 : snapshot.p2).pokemon.filter(entry => entry.maxhp > 0);
    const shown = shownIdsOfSnapshot(battle, seen);
    return battle.sides[sideIdx].active.filter(body => body && !body.fainted && !wasShownBody(body, shown)).map(body => `p${sideIdx + 1}:${body.name}`);
  });
}

describe('VGC 2565721987 (Regulation I): the position holds the bodies the log has', () => {
  let rebuilt: Rebuilt;
  beforeAll(async () => { rebuilt = await rebuild('gen9vgc2026regi-2565721987', 7, false); }, 240_000);

  test('turn 7: one living body of p1, as the log has it (Miraidon; Iron Bundle fell at turn 6, p1b stays empty)', () => {
    const position = rebuilt.positions.get(7)!;
    expect(living(position, 0)).toEqual(['Miraidon']);
    expect(position.sides[0].pokemonLeft).toBe(1);
    expect(onField(position, 0)).toEqual(['Miraidon']);
    expect(position.sides[0].totalFainted).toBe(3);
    expect(living(position, 1)).toEqual(['Calyrex']);
  });

  test('turn 7: the live battle of the app\'s rebuild to the same turn holds the same bodies', () => {
    expect(living(rebuilt.atTarget, 0)).toEqual(['Miraidon']);
    expect(rebuilt.atTarget.sides[0].pokemonLeft).toBe(1);
  });

  test('turn 6: the field of both sides holds the bodies the log has (Miraidon and Iron Bundle against Calyrex and Landorus)', () => {
    const position = rebuilt.positions.get(6)!;
    expect(onField(position, 0).sort()).toEqual(['Iron Bundle', 'Miraidon']);
    expect(onField(position, 1).sort()).toEqual(['Calyrex', 'Landorus']);
  });

  test.each([1, 2, 3, 4, 5, 6, 7])('turn %i: no living body the log never shows stands on the field', turn => {
    expect(unshownOnField(rebuilt.positions.get(turn)!, rebuilt.snapshots[turn - 1])).toEqual([]);
  });
});

describe.each([
  { name: 'gen9vgc2026regi-2630181744', label: 'VGC (Regulation I 2630181744)', through: 7 },
  { name: 'smogtours-gen9doublesou-912884', label: 'Doubles OU (912884)', through: 7 },
  { name: 'gen9championsvgc2026regmbbo3-2687970740', label: 'Champions VGC (2687970740)', through: 7 },
])('a game without a stranger: $label', ({ name, through }) => {
  test('no living body the log never shows stands on the field, and the shown ones are all there', async () => {
    const { positions, snapshots } = await rebuild(name, through);
    expect(positions.size).toBeGreaterThan(3);
    for (const [turn, position] of positions) {
      expect(unshownOnField(position, snapshots[Math.min(turn - 1, snapshots.length - 1)]), `turn ${turn}`).toEqual([]);
    }
  }, 240_000);
});

const japanese = [set('チョコクロワ', 'Indeedee-F'), set('うみのうた', 'Primarina'), set('ワスレイヌ', 'Houndstone'), set('グレンタウン', 'Armarouge')];
const lead = (name: string, species: string) => ({ name, species });
const rules = formatRules('gen9vgc2025regi');

describe('sameBodyName', () => {
  test('equal names match, equal ids match, an empty id is no key', () => {
    expect(sameBodyName('Rias', 'Rias')).toBe(true);
    expect(sameBodyName('Rias!', 'Rias?')).toBe(true);
    expect(sameBodyName('うみのうた', 'うみのうた')).toBe(true);
    expect(sameBodyName('うみのうた', 'ワスレイヌ')).toBe(false);
    expect(sameBodyName('', '')).toBe(false);
    expect(sameBodyName('うみのうた', undefined)).toBe(false);
  });
});

describe('reorderForLeads', () => {
  test('names without an id: each lead finds its own body (doubles leads in slots three and four, singles one lead)', () => {
    const doubles = reorderForLeads(japanese, [lead('うみのうた', 'Primarina'), lead('グレンタウン', 'Armarouge')], rules);
    expect(doubles.map(pokemon => pokemon.name)).toEqual(['うみのうた', 'グレンタウン', 'チョコクロワ', 'ワスレイヌ']);
    const singles = reorderForLeads(japanese, [lead('ワスレイヌ', 'Houndstone')], rules);
    expect(singles.map(pokemon => pokemon.name)).toEqual(['ワスレイヌ', 'チョコクロワ', 'うみのうた', 'グレンタウン']);
  });

  test('two names of one id: the exact name decides', () => {
    const team = [set('Rias!', 'Dragapult'), set('Rias?', 'Snorlax')];
    expect(reorderForLeads(team, [lead('Rias?', 'Snorlax')], rules).map(pokemon => pokemon.name)).toEqual(['Rias?', 'Rias!']);
  });

  test('one name on two bodies: the species of the lead decides', () => {
    const team = [set('Twin', 'Dragapult'), set('Twin', 'Snorlax')];
    expect(reorderForLeads(team, [lead('Twin', 'Snorlax')], rules).map(pokemon => pokemon.species)).toEqual(['Snorlax', 'Dragapult']);
  });

  test('a lead named by its species finds the body that carries no nickname', () => {
    const team = [set('うみのうた', 'Primarina'), set('Snorlax', 'Snorlax')];
    expect(reorderForLeads(team, [lead('Snorlax', 'Snorlax')], rules).map(pokemon => pokemon.species)).toEqual(['Snorlax', 'Primarina']);
  });

  test('a tile that hides its forme leads the set of that forme (doubles: Urshifu and Zamazenta; singles: one lead)', () => {
    const team = [set('Rillaboom', 'Rillaboom'), set('Zamazenta-Crowned', 'Zamazenta-Crowned'), set('Urshifu-Rapid-Strike', 'Urshifu-Rapid-Strike')];
    expect(reorderForLeads(team, [lead('Urshifu-*', 'Urshifu-*'), lead('Zamazenta-*', 'Zamazenta-*')], rules).map(pokemon => pokemon.species))
      .toEqual(['Urshifu-Rapid-Strike', 'Zamazenta-Crowned', 'Rillaboom']);
    expect(reorderForLeads(team, [lead('Zamazenta-*', 'Zamazenta-*')], rules).map(pokemon => pokemon.species))
      .toEqual(['Zamazenta-Crowned', 'Rillaboom', 'Urshifu-Rapid-Strike']);
  });

  test('two sets of one base species: a hidden forme names neither, an exact name still wins', () => {
    const team = [set('Rillaboom', 'Rillaboom'), set('Urshifu-Rapid-Strike', 'Urshifu-Rapid-Strike'), set('Urshifu-Rapid-Strike-Gmax', 'Urshifu-Rapid-Strike-Gmax')];
    expect(reorderForLeads(team, [lead('Urshifu-*', 'Urshifu-*')], rules).map(pokemon => pokemon.species))
      .toEqual(['Rillaboom', 'Urshifu-Rapid-Strike', 'Urshifu-Rapid-Strike-Gmax']);
    expect(reorderForLeads(team, [lead('Urshifu-Rapid-Strike-Gmax', 'Urshifu-Rapid-Strike-Gmax')], rules).map(pokemon => pokemon.species)[0])
      .toBe('Urshifu-Rapid-Strike-Gmax');
  });
});

describe.each([
  { game: 'Generation 9', rules: { gen: 9 } as GameRules, format: 'gen9doublescustomgame' },
  { game: 'Champions', rules: { gen: 9, mod: 'champions' } as GameRules, format: 'gen9championsvgc2026regma' },
])('reorderForLeads, every tile the simulated Team Preview hides: $game', ({ rules: gameRules, format }) => {
  test('a hidden name leads the set of each forme it stands for, in singles and in doubles', async () => {
    await loadSimMods(format);
    const dex = dexOf(gameRules);
    const species = dex.species.all().filter(entry => entry.exists && !entry.isNonstandard);
    const filler = (name: string) => set('Filler', dex.species.get(name).baseSpecies === 'Pikachu' ? 'Eevee' : 'Pikachu');
    const tiles = new Map<string, string[]>();
    for (let start = 0; start < species.length; start += 6) {
      const batch = species.slice(start, start + 6);
      const battle = new Battle({
        formatid: customGameOf(dex, true) as ID, seed: [1, 2, 3, 4],
        p1: { name: 'p1', team: Teams.pack(batch.map(entry => set(entry.name, entry.name))) },
        p2: { name: 'p2', team: Teams.pack([set('Filler', 'Pikachu')]) },
      });
      const shown = battle.log.filter(line => line.startsWith('|poke|p1|')).map(line => line.split('|')[3].split(',')[0]);
      shown.forEach((tile, index) => {
        if (tile.endsWith('-*')) tiles.set(tile, [...(tiles.get(tile) ?? []), batch[index].name]);
      });
    }
    expect(tiles.size > 0, 'Champions hides no forme').toBe(gameRules.mod === undefined);
    for (const [tile, formes] of tiles) {
      for (const forme of formes) {
        const team = [filler(forme), set(forme, forme)];
        for (const leads of [[lead(tile, tile)], [lead(tile, tile), lead('Filler', 'Pikachu')]]) {
          expect(reorderForLeads(team, leads, gameRules)[0].species, `${tile} for ${forme}`).toBe(forme);
        }
      }
    }
  }, 120_000);
});

describe('trimTeamToBring', () => {
  test('names without an id: the brought names keep their own bodies', () => {
    const kept = trimTeamToBring(japanese, ['グレンタウン', 'うみのうた', 'ワスレイヌ'], { gen: 9, mod: undefined });
    expect(kept.map(pokemon => pokemon.name)).toEqual(['うみのうた', 'ワスレイヌ', 'グレンタウン']);
  });

  test('two names of one id: each brought name keeps its exact body', () => {
    const team = [set('Rias!', 'Dragapult'), set('Rias?', 'Snorlax'), set('Plain', 'Clefable')];
    expect(trimTeamToBring(team, ['Rias?', 'Plain'], { gen: 9, mod: undefined }).map(pokemon => pokemon.name)).toEqual(['Rias?', 'Plain']);
  });
});

describe('extractLeads', () => {
  test('two leads of one species under different names without an id stay two leads', () => {
    const log = ['|switch|p1a: ピカ|Pikachu, L50, F|100/100', '|switch|p1b: チュウ|Pikachu, L50, F|100/100', '|turn|1'].join('\n');
    expect(extractLeads(log).p1Leads).toEqual([lead('ピカ', 'Pikachu'), lead('チュウ', 'Pikachu')]);
  });
});

describe('findPokemonOnSide', () => {
  const battle = new Battle({
    formatid: 'gen9doublescustomgame' as never, seed: [1, 2, 3, 4],
    p1: { name: 'A', team: Teams.pack(japanese) }, p2: { name: 'B', team: Teams.pack([set('Plain', 'Snorlax'), set('Mouse', 'Pikachu')]) },
  });
  const side = battle.sides[0];

  test('a name without an id finds its own body, and a name no body has finds none', () => {
    expect(findPokemonOnSide(side, 'うみのうた')?.species.name).toBe('Primarina');
    expect(findPokemonOnSide(side, 'グレンタウン')?.species.name).toBe('Armarouge');
    expect(findPokemonOnSide(side, 'ぜんぜん')).toBeNull();
  });

  test('a species still finds its body', () => {
    expect(findPokemonOnSide(side, 'Houndstone')?.name).toBe('ワスレイヌ');
    expect(findPokemonOnSide(battle.sides[1], 'Snorlax')?.name).toBe('Plain');
  });
});

describe('the party order the disguises of a log prove', () => {
  const PARTY = ['Zoroark', 'Snorlax', 'Pikachu', 'Raichu', 'Blissey', 'Chansey'];
  const partyOf = (species: string[]) => species.map(name => set(name, name));
  const enter = (slot: string, name: string, tag = 'switch') => `|${tag}|p2${slot}: ${name}|${name}, M|100/100`;
  const breaks = (slot: string) => [`|-damage|p2${slot}: Zoroark|50/100`, `|replace|p2${slot}: Zoroark|Zoroark, M`];
  const logOf = (doubles: boolean, ...lines: string[]) =>
    [`|gametype|${doubles ? 'doubles' : 'singles'}`, '|gen|9', '|tier|[Gen 9] Custom Game', '|start', '|switch|p1a: Snorlax|Snorlax, M|100/100', ...lines, '|turn|99'].join('\n');
  const ordered = (log: string, extra: Partial<Parameters<typeof orderTeams>[0]> = {}, party = PARTY) =>
    orderTeams({ format: 'gen9customgame', p1Team: partyOf(['Snorlax']), p2Team: partyOf(party), replayLog: log, targetTurn: 1, ...extra }).orderedP2.map(body => body.name);

  test('singles: a disguised lead puts the shown body last, the others keep their order', () => {
    expect(ordered(logOf(false, enter('a', 'Pikachu'), '|turn|1', ...breaks('a')))).toEqual(['Zoroark', 'Snorlax', 'Raichu', 'Blissey', 'Chansey', 'Pikachu']);
  });

  test('doubles: the leads keep their slots, and Ally Switch trades two places', () => {
    const leads = [enter('a', 'Snorlax'), enter('b', 'Pikachu'), '|turn|1'];
    expect(ordered(logOf(true, ...leads, ...breaks('b')))).toEqual(['Snorlax', 'Zoroark', 'Raichu', 'Blissey', 'Chansey', 'Pikachu']);
    const swapped = [...leads, '|swap|p2b: Pikachu|0|[from] move: Ally Switch', ...breaks('a')];
    expect(ordered(logOf(true, ...swapped))).toEqual(['Snorlax', 'Zoroark', 'Raichu', 'Blissey', 'Chansey', 'Pikachu']);
  });

  test.each([[false], [true]])('two disguises around a faint fit one order (doubles: %s)', doubles => {
    const partner = doubles ? [enter('b', 'Snorlax')] : [];
    const log = logOf(doubles, enter('a', 'Pikachu'), ...partner, '|turn|1', ...breaks('a'), '|turn|2', enter('a', 'Pikachu'), '|faint|p2a: Pikachu', enter('a', 'Raichu'), '|turn|3', ...breaks('a'));
    expect(ordered(log)).toEqual(['Zoroark', 'Snorlax', 'Blissey', 'Chansey', 'Raichu', 'Pikachu']);
  });

  test('disguises no order explains leave the party as it was', () => {
    const log = logOf(false, enter('a', 'Pikachu'), '|turn|1', ...breaks('a'), '|turn|2', enter('a', 'Blissey'), enter('a', 'Raichu'), '|turn|3', ...breaks('a'));
    expect(ordered(log)).toEqual(PARTY);
  });

  test('a bring limit: the shown body stands behind the guessed fill', () => {
    const log = logOf(true, enter('a', 'Pikachu'), enter('b', 'Snorlax'), '|turn|1', ...breaks('a'));
    const bringOnly = { p1: ['Snorlax'], p2: ['Zoroark', 'Snorlax', 'Pikachu', 'Chansey'], guessed: { p1: 0, p2: 1 } };
    expect(ordered(log, { bringOnly })).toEqual(['Zoroark', 'Snorlax', 'Chansey', 'Pikachu']);
  });

  test('a picked lead takes the first place over the log, and picked four keep their order', () => {
    const log = logOf(false, enter('a', 'Pikachu'), '|turn|1', ...breaks('a'));
    expect(ordered(log, { leadOverride: { p1: null, p2: ['Pikachu'] } })).toEqual(['Pikachu', 'Zoroark', 'Snorlax', 'Raichu', 'Blissey', 'Chansey']);
    expect(ordered(log, { leadOverride: { p1: null, p2: ['Zoroark'] } })).toEqual(['Zoroark', 'Snorlax', 'Raichu', 'Blissey', 'Chansey', 'Pikachu']);
    const four = ['Zoroark', 'Pikachu', 'Snorlax', 'Raichu'];
    expect(ordered(log, { leadOverride: { p1: null, p2: four }, bringOnly: { p1: ['Snorlax'], p2: four } })).toEqual(four);
  });
});
