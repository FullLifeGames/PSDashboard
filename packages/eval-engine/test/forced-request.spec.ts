import { readFileSync } from 'fs';
import { test, expect, describe } from 'vitest';
import type { Battle, PokemonSet } from '@pkmn/sim';
import { buildTeamsFromReplay, getBranchSimulatorFormat, parseReplayLogWithObservations } from '@fulllifegames/replay-core';
import { buildChoiceLockContext } from '../src/choice-lock';
import { reconstructBranchRuntime } from '../src/branch-engine';
import { loadSimMods } from '../src/forward/sim-mods';
import { collectForcedSwitchSpecies, parseTurnBlocks } from '../src/branch/protocol-choices';
import { rulesDex } from '@fulllifegames/replay-core';

// Older logs (gens 6 and 8, 2022) write a pivot's switch without `[from]`, after the slot's own move;
// gens 1 to 4 replace a fainted body before upkeep.

type Replay = { id: string; format: string; formatid?: string; players: string[]; log: string };
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf-8')) as Replay;
const block = (replay: Replay, turn: number) => parseTurnBlocks(replay.log).turns.find(entry => entry.turn === turn)!;

describe('the forced list reads every answered request', () => {
  test('an old-protocol pivot and a gen 3 faint replacement join the forced list', () => {
    const pivot = block(fixture('smogtours-gen6ou-653785.json'), 5);
    expect(collectForcedSwitchSpecies(pivot.preUpkeep, pivot.postUpkeep, 'p1', rulesDex(9))).toEqual(['Excadrill']);
    const explosion = block(fixture('gen3customgame-2115579570.json'), 8);
    expect(collectForcedSwitchSpecies(explosion.preUpkeep, explosion.postUpkeep, 'p1', rulesDex(9))).toEqual(['Charizard']);
    expect(collectForcedSwitchSpecies(explosion.preUpkeep, explosion.postUpkeep, 'p2', rulesDex(9))).toEqual(['Electabuzz']);
    const knockedOut = block(fixture('gen3customgame-2115579570.json'), 4);
    expect(collectForcedSwitchSpecies(knockedOut.preUpkeep, knockedOut.postUpkeep, 'p1', rulesDex(9))).toEqual(['Gengar']);
  });

  test('doubles: a pivot on one slot leaves the partner\'s chosen switch alone', () => {
    const lines = [
      '|switch|p1a: Ferrothorn|Ferrothorn, M|100/100',
      '|move|p1b: Scizor|U-turn|p2a: Snorlax',
      '|-damage|p2a: Snorlax|80/100',
      '|switch|p1b: Heatran|Heatran, M|100/100',
    ];
    expect(collectForcedSwitchSpecies(lines, [], 'p1', rulesDex(9))).toEqual(['Heatran']);
  });

  test('a chosen switch that Pursuit hits on the way out stays the side\'s choice', () => {
    const lines = [
      '|-activate|p1a: Latias|move: Pursuit',
      '|move|p2a: Weavile|Pursuit|p1a: Latias|[from]Pursuit',
      '|-damage|p1a: Latias|60/100',
      '|switch|p1a: Ferrothorn|Ferrothorn, M|352/352',
    ];
    expect(collectForcedSwitchSpecies(lines, [], 'p1', rulesDex(9))).toEqual([]);
  });
});

function simBlock(battle: Battle, boundary: number): string[] {
  const log = battle.log;
  const end = log.lastIndexOf(`|turn|${boundary}`);
  const start = log.lastIndexOf(`|turn|${boundary - 1}`, end);
  return log.slice(start + 1, end).filter((line, index, all) => !line.startsWith('|split|') && !all[index - 1]?.startsWith('|split|'));
}

const switchIns = (lines: string[], slot: string) =>
  lines.filter(line => line.startsWith(`|switch|${slot}:`)).map(line => line.split('|')[3].split(',')[0].trim());

async function boundaries<T>(replay: Replay, teams: { p1Team: PokemonSet[]; p2Team: PokemonSet[] }, turns: number[], read: (battle: Battle) => T) {
  const { snapshots, observations } = parseReplayLogWithObservations(replay.log);
  const snapshotFor = (turn: number) => snapshots[Math.min(turn - 1, snapshots.length - 1)] ?? null;
  const seen = new Map<number, T>();
  const targetTurn = Math.max(...turns) + 1;
  const runtime = await reconstructBranchRuntime({
    format: getBranchSimulatorFormat(replay), ...teams, replayLog: replay.log,
    targetTurn, snapshot: snapshotFor(targetTurn),
    choiceLocks: buildChoiceLockContext(replay.log, teams, observations),
    capturePositions: {
      snapshotFor,
      onPosition: (turn, battle) => {
        if (turns.includes(turn) && !seen.has(turn)) seen.set(turn, read(battle));
      },
    },
  });
  return { runtime, seen };
}

function builtTeams(replay: Replay) {
  const { observations, speedOrders } = parseReplayLogWithObservations(replay.log);
  return buildTeamsFromReplay(replay.log, { observations, speedOrders });
}

describe('the sim brings the body the protocol shows', () => {
  test('653785: Tornadus\'s U-turn brings Excadrill, and the Knock Off lands on Excadrill', { timeout: 240000 }, async () => {
    const replay = fixture('smogtours-gen6ou-653785.json');
    const { seen } = await boundaries(replay, builtTeams(replay), [6], battle => {
      const lines = simBlock(battle, 6);
      return {
        pivot: switchIns(lines, 'p1a'),
        knocked: lines.find(line => line.includes('[from] move: Knock Off'))?.split('|')[2].split(': ')[1] ?? null,
      };
    });
    expect(seen.get(6)?.pivot).toEqual(['Excadrill']);
    expect(seen.get(6)?.knocked).toBe(builtTeams(replay).p1Team.find(set => set.species === 'Excadrill')!.name);
  });

  test('gen 3: a body knocked out before it acts is replaced before upkeep, not at turn start', { timeout: 240000 }, async () => {
    const replay = fixture('gen3customgame-2115579570.json');
    const { seen } = await boundaries(replay, builtTeams(replay), [5, 9], battle => {
      const lines = simBlock(battle, battle.turn);
      return { p1: switchIns(lines, 'p1a'), p2: switchIns(lines, 'p2a'), fainted: lines.filter(line => line.startsWith('|faint|')).length };
    });
    expect(seen.get(5)).toEqual({ p1: ['Gengar'], p2: [], fainted: 1 });
    expect(seen.get(9)).toEqual({ p1: ['Charizard'], p2: ['Electabuzz'], fainted: 2 });
  });

  test('doubles: an old-protocol U-turn on p1b brings the body the protocol names, not the first free one', async () => {
    const ivs = { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 };
    const mon = (species: string, ability: string, moves: string[], spe = 0): PokemonSet => ({
      name: species, species, item: '', ability, moves, nature: 'Serious',
      evs: { hp: 252, atk: 0, def: 0, spa: 0, spd: 0, spe }, ivs, level: 100,
    });
    const lines = [
      '|gametype|doubles', '|player|p1|Alice||', '|player|p2|Bob||', '|gen|8', '|tier|[Gen 8] Doubles OU',
      '|poke|p1|Blissey, F|', '|poke|p1|Scizor, M|', '|poke|p1|Snorlax, M|', '|poke|p1|Heatran, M|',
      '|poke|p2|Chansey, F|', '|poke|p2|Happiny, F|', '|start',
      '|switch|p1a: Blissey|Blissey, F|100/100',
      '|switch|p1b: Scizor|Scizor, M|100/100',
      '|switch|p2a: Chansey|Chansey, F|100/100',
      '|switch|p2b: Happiny|Happiny, F|100/100',
      '|turn|1',
      '|move|p1b: Scizor|U-turn|p2a: Chansey',
      '|-damage|p2a: Chansey|90/100',
      '|switch|p1b: Heatran|Heatran, M|100/100',
      '|move|p1a: Blissey|Seismic Toss|p2b: Happiny',
      '|-damage|p2b: Happiny|80/100',
      '|move|p2a: Chansey|Seismic Toss|p1a: Blissey',
      '|-damage|p1a: Blissey|85/100',
      '|move|p2b: Happiny|Pound|p1a: Blissey',
      '|-damage|p1a: Blissey|84/100',
      '|upkeep',
      '|turn|2',
    ];
    const replay = { id: 'synthetic-gen8-doubles-pivot', format: 'gen8doublesou', formatid: 'gen8doublesou', players: ['Alice', 'Bob'], log: lines.join('\n') };
    const teams = {
      p1Team: [
        mon('Blissey', 'Natural Cure', ['Seismic Toss', 'Soft-Boiled']), mon('Scizor', 'Technician', ['U-turn', 'Bullet Punch'], 252),
        mon('Snorlax', 'Immunity', ['Body Slam']), mon('Heatran', 'Flash Fire', ['Lava Plume']),
      ],
      p2Team: [mon('Chansey', 'Natural Cure', ['Seismic Toss', 'Soft-Boiled']), mon('Happiny', 'Natural Cure', ['Pound', 'Seismic Toss'])],
    };
    const { runtime, seen } = await boundaries(replay, teams, [2], battle => switchIns(simBlock(battle, 2), 'p1b'));
    expect(runtime.choiceErrors.count).toBe(0);
    expect(seen.get(2)).toEqual(['Heatran']);
  });

  test.each([
    ['[Gen 9] Doubles OU', 'gen9doublesou'], ['[Gen 9] VGC 2026 Reg I', 'gen9vgc2026regi'], ['[Gen 9 Champions] VGC 2026 Reg M-B', 'gen9championsvgc2026regmb'],
  ])('two teammates pivot in one turn, the slower species first: the built sets keep the order, and each pivot brings its own body: %s', async (tier, formatid) => {
    await loadSimMods(formatid);
    const usage = (species: string, nature: string, spe: number, moves: string[]) => ({
      species, rawCount: 1000, abilities: [], items: [], moves: moves.map(value => ({ value, probability: 0.9, sourceDetail: 'u' })),
      spreads: [{ value: '', nature, evs: { hp: 252 - spe, atk: 252, def: 0, spa: 0, spd: 4, spe }, probability: 0.5, sourceDetail: 'u' }],
    });
    const lines = [
      '|gametype|doubles', '|player|p1|Alice||', '|player|p2|Bob||', '|gen|9', `|tier|${tier}`,
      ...['Scizor, L50, M', 'Basculegion, L50, M', 'Incineroar, L50, M', 'Garchomp, L50, M'].map(name => `|poke|p1|${name}|`),
      ...['Snorlax, L50, M', 'Slowbro, L50, M', 'Blastoise, L50, M', 'Venusaur, L50, M'].map(name => `|poke|p2|${name}|`), '|start',
      '|switch|p1a: Scizor|Scizor, L50, M|100/100', '|switch|p1b: Basculegion|Basculegion, L50, M|100/100',
      '|switch|p2a: Snorlax|Snorlax, L50, M|100/100', '|switch|p2b: Slowbro|Slowbro, L50, M|100/100',
      '|turn|1',
      '|move|p1a: Scizor|U-turn|p2a: Snorlax', '|-damage|p2a: Snorlax|80/100',
      '|switch|p1a: Garchomp|Garchomp, L50, M|100/100|[from] U-turn',
      '|move|p1b: Basculegion|Flip Turn|p2a: Snorlax', '|-damage|p2a: Snorlax|60/100',
      '|switch|p1b: Scizor|Scizor, L50, M|100/100|[from] Flip Turn',
      '|move|p2a: Snorlax|Amnesia|p2a: Snorlax', '|-boost|p2a: Snorlax|spd|2',
      '|move|p2b: Slowbro|Calm Mind|p2b: Slowbro', '|-boost|p2b: Slowbro|spa|1', '|-boost|p2b: Slowbro|spd|1',
      '|upkeep', '|turn|2',
    ];
    const replay = { id: 'synthetic-teammate-pivots', format: tier, formatid, players: ['Alice', 'Bob'], log: lines.join('\n') };
    const { observations, speedOrders } = parseReplayLogWithObservations(replay.log);
    const usageStats = {
      format: 'test', month: 'm', source: 's',
      pokemon: {
        scizor: usage('Scizor', 'Adamant', 0, ['U-turn', 'Bullet Punch', 'Protect', 'Swords Dance']),
        basculegion: usage('Basculegion', 'Adamant', 252, ['Flip Turn', 'Aqua Jet', 'Protect', 'Last Respects']),
      },
    };
    const teams = buildTeamsFromReplay(replay.log, { observations, speedOrders, usageStats });
    const { runtime, seen } = await boundaries(replay, teams, [2], battle => {
      const lines = simBlock(battle, 2);
      return { first: lines.find(line => line.startsWith('|move|'))?.split('|')[3], p1a: switchIns(lines, 'p1a'), p1b: switchIns(lines, 'p1b') };
    });
    expect(runtime.choiceErrors.count).toBe(0);
    expect(seen.get(2)).toEqual({ first: 'U-turn', p1a: ['Garchomp'], p1b: ['Scizor'] });
  });
});
