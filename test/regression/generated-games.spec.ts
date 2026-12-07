import { beforeAll, describe, expect, test } from 'vitest';
import { Battle } from '@pkmn/client';
import { BattleStreams, Dex, Teams, toID } from '@pkmn/sim';
import type { PokemonSet } from '@pkmn/sim';
import { ExhaustiveRunner } from '@pkmn/sim/tools';
import { buildTeamsFromReplay, generationsFor, inferOpponentTeam, parseReplayLogWithObservations } from '@fulllifegames/replay-core';


const FULL = process.env.DICE_SWEEPS === 'full';
const PLAIN_PREFIX = 20;
const FULL_PREFIX: Record<string, number> = { gen7customgame: 85 };
const DEFAULT_FULL_PREFIX = 40;
const prefixOf = (format: string) => FULL ? FULL_PREFIX[format] ?? DEFAULT_FULL_PREFIX : PLAIN_PREFIX;

// Floors: 80 % of what the fixed seeds gave under @pkmn/sim 0.10.11 at the mode's prefix; a changed sequence is red.
const FULL_FLOORS: Record<string, { sides: number; revealed: number }> = {
  gen9customgame: { sides: 62, revealed: 692 }, gen9doublescustomgame: { sides: 58, revealed: 619 },
  gen8customgame: { sides: 28, revealed: 157 }, gen8doublescustomgame: { sides: 28, revealed: 268 },
  gen7customgame: { sides: 37, revealed: 321 }, gen7doublescustomgame: { sides: 20, revealed: 189 },
  gen6customgame: { sides: 58, revealed: 269 }, gen6doublescustomgame: { sides: 57, revealed: 375 },
  gen5customgame: { sides: 60, revealed: 336 }, gen5doublescustomgame: { sides: 60, revealed: 339 },
  gen4customgame: { sides: 64, revealed: 365 }, gen4doublescustomgame: { sides: 63, revealed: 390 },
  gen3customgame: { sides: 64, revealed: 392 }, gen3doublescustomgame: { sides: 64, revealed: 451 },
  gen2customgame: { sides: 64, revealed: 416 }, gen1customgame: { sides: 40, revealed: 217 },
};
const PLAIN_FLOORS: Record<string, { sides: number; revealed: number }> = {
  gen9customgame: { sides: 31, revealed: 337 }, gen9doublescustomgame: { sides: 28, revealed: 315 },
  gen8customgame: { sides: 12, revealed: 85 }, gen8doublescustomgame: { sides: 15, revealed: 99 },
  gen7customgame: { sides: 7, revealed: 84 }, gen7doublescustomgame: { sides: 12, revealed: 127 },
  gen6customgame: { sides: 28, revealed: 123 }, gen6doublescustomgame: { sides: 30, revealed: 148 },
  gen5customgame: { sides: 31, revealed: 212 }, gen5doublescustomgame: { sides: 31, revealed: 156 },
  gen4customgame: { sides: 32, revealed: 186 }, gen4doublescustomgame: { sides: 32, revealed: 187 },
  gen3customgame: { sides: 32, revealed: 212 }, gen3doublescustomgame: { sides: 32, revealed: 207 },
  gen2customgame: { sides: 32, revealed: 172 }, gen1customgame: { sides: 32, revealed: 160 },
};
const floorOf = (format: string) => (FULL ? FULL_FLOORS : PLAIN_FLOORS)[format] ?? { sides: 1, revealed: 1 };

type Teams2 = { p1: PokemonSet[]; p2: PokemonSet[] };
type Game = { log: string; teams: Teams2 };
type CreateAI = (stream: unknown, options: unknown) => { start(): Promise<void> };
type RunnerOptions = { prng: { random(n: number): number; getSeed(): [number, number, number, number] }; p1options: { team: PokemonSet[]; createAI: CreateAI }; p2options: { team: PokemonSet[]; createAI: CreateAI } };

const FORMATS = (ExhaustiveRunner as unknown as { FORMATS: string[] }).FORMATS;
const SIDES = ['p1', 'p2'] as const;

async function play(o: RunnerOptions, format: string): Promise<Game> {
  const streams = BattleStreams.getPlayerStreams(new BattleStreams.BattleStream());
  const seedOf = () => [o.prng.random(0x10000), o.prng.random(0x10000), o.prng.random(0x10000), o.prng.random(0x10000)] as [number, number, number, number];
  const spec = { formatid: format, seed: o.prng.getSeed() };
  const p1 = o.p1options.createAI(streams.p1, { seed: seedOf(), ...o.p1options });
  const p2 = o.p2options.createAI(streams.p2, { seed: seedOf(), ...o.p2options });
  void p1.start();
  void p2.start();
  void streams.omniscient.write(`>start ${JSON.stringify(spec)}\n>player p1 ${JSON.stringify({ name: 'Bot 1', team: Teams.pack(o.p1options.team) })}\n>player p2 ${JSON.stringify({ name: 'Bot 2', team: Teams.pack(o.p2options.team) })}`);
  const spectator: string[] = [];
  const reading = (async () => { for await (const chunk of streams.spectator) spectator.push(String(chunk)); })();
  for await (const chunk of streams.omniscient) void chunk;
  await streams.omniscient.writeEnd();
  await reading;
  return { log: spectator.join('\n'), teams: { p1: o.p1options.team, p2: o.p2options.team } };
}

async function scripted(format: string, teams: Teams2, turns: Record<(typeof SIDES)[number], string>[]): Promise<Game> {
  const streams = BattleStreams.getPlayerStreams(new BattleStreams.BattleStream());
  const spectator: string[] = [];
  const reading = (async () => { for await (const chunk of streams.spectator) spectator.push(String(chunk)); })();
  const choices = turns.map(turn => `>p1 ${turn.p1}\n>p2 ${turn.p2}`).join('\n');
  void streams.omniscient.write([
    `>start ${JSON.stringify({ formatid: format, seed: [1, 2, 3, 4] })}`,
    `>player p1 ${JSON.stringify({ name: 'Bot 1', team: Teams.pack(teams.p1) })}`,
    `>player p2 ${JSON.stringify({ name: 'Bot 2', team: Teams.pack(teams.p2) })}`,
    '>p1 default', '>p2 default', choices, '>forcetie',
  ].join('\n'));
  for await (const chunk of streams.omniscient) void chunk;
  await streams.omniscient.writeEnd();
  await reading;
  return { log: spectator.join('\n'), teams };
}

async function generate(format: string): Promise<Game[]> {
  const games: Game[] = [];
  const runner = new ExhaustiveRunner({
    format, maxGames: prefixOf(format), cycles: 1, prng: [1, 2, 3, 4], maxFailures: 3, log: false,
    runner: async (o: RunnerOptions) => { games.push(await play(o, format)); },
  } as unknown as ConstructorParameters<typeof ExhaustiveRunner>[0]);
  expect(await runner.run(), `${format}: the simulator's own runner failed on a generated game`).toBe(0);
  return games;
}

const norm = (move: string) => toID(move).replace(/^hiddenpower[a-z]+$/, 'hiddenpower').replace(/^return\d+$/, 'return');

function copiesMoves(log: string): boolean {
  for (const line of log.split('\n')) {
    const p = line.split('|');
    if (p[1] === '-transform') return true;
    if (p[1] === '-activate' && Dex.moves.get(p[4] ?? '').exists) return true;
    // Mimic names the move too (Disable as well: a superset).
    if (p[1] === '-start' && Dex.moves.get(p[3] ?? '').exists && Dex.moves.get(p[4] ?? '').exists) return true;
    const viaOtherEffect = (field: string) => {
      const from = /^\[from\]\s*(move|ability):\s*(.*)$/.exec(field);
      return from !== null && !(from[1] === 'move' && toID(from[2]) === toID(p[3] ?? ''));
    };
    if (p[1] === 'move' && (Dex.moves.get(p[3] ?? '').callsMove || p.some(viaOtherEffect))) return true;
  }
  return false;
}

function legalSides(format: string, game: Game): Array<(typeof SIDES)[number]> {
  const dex = Dex.forFormat(format);
  return SIDES.filter(side => {
    const sets = game.teams[side];
    const bases = sets.map(set => toID(dex.species.get(set.species).baseSpecies || set.species));
    if (new Set(bases).size !== bases.length) return false;
    if (sets.some(set => toID(set.ability) === 'illusion' || toID(set.species).startsWith('zoroark'))) return false;
    return !sets.some(set => set.moves.some(move => { const m = dex.moves.get(move); return !!(m.isZ || m.isMax); }));
  });
}

function clientRoster(format: string, log: string, side: (typeof SIDES)[number]): string[] {
  const battle = new Battle(generationsFor(format));
  for (const line of log.split('\n')) if (line.startsWith('|')) battle.add(line);
  return battle[side].team.map(mon => mon.speciesForme);
}

type Readings = { p1: ReturnType<typeof inferOpponentTeam>; p2: ReturnType<typeof inferOpponentTeam>; parsed: ReturnType<typeof parseReplayLogWithObservations>; built: ReturnType<typeof buildTeamsFromReplay> };
const readings = new WeakMap<Game, Readings>();
function readingsOf(game: Game): Readings {
  let found = readings.get(game);
  if (!found) {
    found = { p1: inferOpponentTeam(game.log, 'p1'), p2: inferOpponentTeam(game.log, 'p2'), parsed: parseReplayLogWithObservations(game.log), built: buildTeamsFromReplay(game.log) };
    readings.set(game, found);
  }
  return found;
}

const CRLF_EVERY = 4;

const baseOf = (format: string, species: string) => toID(Dex.forFormat(format).species.get(species).baseSpecies || species);

function rosterMismatches(format: string, game: Game): string[] {
  const wrong: string[] = [];
  for (const side of legalSides(format, game)) {
    const species = readingsOf(game)[side].pokemon.map(info => baseOf(format, info.species));
    const roster = clientRoster(format, game.log, side);
    if (species.length !== roster.length) wrong.push(`${side}: ${species.length} inferred, ${roster.length} in the client roster`);
    if (new Set(species).size !== species.length) wrong.push(`${side}: a species twice in ${species.join(',')}`);
  }
  return wrong;
}

const MEGA_FORMATS = FORMATS.filter(format => {
  const dex = Dex.forFormat(format);
  return dex.items.all().some(item => item.megaStone && item.gen <= dex.gen);
});

describe.each(MEGA_FORMATS)('a Mega that switches out and back is one body, %s', format => {
  test('the inferred team matches the client roster after the Mega Evolution switches in again', async () => {
    const dex = Dex.forFormat(format);
    const doubles = /doubles/.test(format);
    const stone = dex.items.all().find(item => item.megaStone && item.gen <= dex.gen)!;
    const holder = dex.species.get(Object.keys(stone.megaStone!)[0]);
    const idle = dex.moves.all().find(move => move.category === 'Status' && move.target === 'self' && !move.isNonstandard
      && !move.boosts && !move.heal && !move.volatileStatus && !move.sideCondition && !move.weather && !move.terrain
      && !move.pseudoWeather && !move.selfSwitch && !move.flags.charge && !move.onTry && !move.onHit && !move.onPrepareHit && !move.onTryHit)!;
    const fillers = dex.species.all().filter(species => species.exists && !species.isNonstandard && !species.forme && !species.battleOnly
      && species.gen <= dex.gen && species.num > 0 && species.num !== holder.num && !species.abilities['1'] && species.abilities['0'] !== 'Illusion');
    const set = (species: typeof holder, item = ''): PokemonSet => ({
      name: species.name, species: species.name, item, ability: species.abilities['0'], moves: [idle.name],
      nature: '', gender: '', evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, level: 100,
    });
    const bench = doubles ? 3 : 2;
    const teams = {
      p1: fillers.slice(0, bench).map(species => set(species)),
      p2: [set(holder, stone.name), ...fillers.slice(bench, 2 * bench - 1).map(species => set(species))],
    };
    const lead = (choice: string) => (doubles ? `${choice}, move 1` : choice);
    const game = await scripted(format, teams, [
      { p1: doubles ? 'move 1, move 1' : 'move 1', p2: lead('move 1 mega') },
      { p1: doubles ? 'move 1, move 1' : 'move 1', p2: lead(`switch ${bench}`) },
      { p1: doubles ? 'move 1, move 1' : 'move 1', p2: lead(`switch ${bench}`) },
    ]);
    expect(game.log, 'the Mega Evolution switches in again').toMatch(new RegExp(`\\|switch\\|p2a: [^|]*\\|${holder.baseSpecies}-Mega`));
    expect(rosterMismatches(format, game)).toEqual([]);
  });
});

describe.each(FORMATS)('generated games, %s', format => {
  let games: Game[] = [];
  beforeAll(async () => { games = await generate(format); }, 120_000);

  test('the cycle reaches the populations the checks need', () => {
    const wanted = prefixOf(format);
    expect(games.length, `${format}: games played`).toBeGreaterThanOrEqual(Math.min(wanted, 25));
    const sides = games.reduce((sum, game) => sum + legalSides(format, game).length, 0);
    expect(sides, `${format}: sides with a legal generated team`).toBeGreaterThanOrEqual(floorOf(format).sides);
    if (/^gen7(doubles)?customgame$/.test(format)) {
      expect(games.filter(game => game.log.includes('[zeffect]')).length, `${format}: the generator no longer reaches the Z-move population`).toBeGreaterThan(0);
    }
  });

  test('no throw: the inference, the parser and the build read every generated log', () => {
    const thrown: string[] = [];
    games.forEach((game, index) => {
      try { readingsOf(game); } catch (error) { thrown.push(`game ${index}: ${String(error).slice(0, 160)}`); }
    });
    expect(thrown).toEqual([]);
  });

  test('no impossible reveal: a revealed move is in the true set', () => {
    const impossible: string[] = [];
    let revealed = 0;
    games.forEach((game, index) => {
      if (copiesMoves(game.log)) return;
      for (const side of legalSides(format, game)) {
        for (const info of readingsOf(game)[side].pokemon) {
          const truth = game.teams[side].find(set => toID(set.species) === toID(info.species) || toID(set.name) === toID(info.species));
          if (!truth) continue;
          const known = new Set(truth.moves.map(norm));
          for (const move of info.moves.filter(m => m.source === 'revealed')) {
            revealed++;
            if (!known.has(norm(move.name))) impossible.push(`game ${index} ${side} ${info.species}: ${move.name} is revealed but not in the true set`);
          }
        }
      }
    });
    expect(revealed, `${format}: revealed moves checked`).toBeGreaterThanOrEqual(floorOf(format).revealed);
    expect(impossible).toEqual([]);
  });

  test('a CRLF log gives the same inference, parse and build as its LF text', () => {
    games.filter((_, index) => index % CRLF_EVERY === 0).forEach(game => {
      const lf = readingsOf(game);
      const crlf = game.log.replace(/\n/g, '\r\n');
      for (const side of SIDES) expect(inferOpponentTeam(crlf, side)).toEqual(lf[side]);
      expect(parseReplayLogWithObservations(crlf)).toEqual(lf.parsed);
      expect(buildTeamsFromReplay(crlf)).toEqual(lf.built);
    });
  });

  test('one roster entry per body: the inferred team matches the client\'s roster', () => {
    expect(games.flatMap((game, index) => rosterMismatches(format, game).map(wrong => `game ${index} ${wrong}`))).toEqual([]);
  });
});
