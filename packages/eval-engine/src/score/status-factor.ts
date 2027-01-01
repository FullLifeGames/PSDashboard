import { PRNG, toID, type Battle, type Pokemon, type PokemonSet } from '@pkmn/sim';
import { customGameOf } from '@fulllifegames/replay-core';
import { twinBattle } from '../sim-ask/index.ts';
import { abilitySuppressed } from '../calc/body.ts';

/** Burn, poison and toxic at its early ramp; the first idle turn of a toxic body takes half of this. */
export function residualFraction(status: string, gen: number): number {
  if (status === 'brn') return gen >= 2 && gen <= 6 ? 1 / 8 : 1 / 16;
  if (status === 'psn') return gen === 1 ? 1 / 16 : 1 / 8;
  if (status === 'tox') return 1 / 8;
  return 0;
}

const PLAYED = new Set(['brn', 'par', 'psn', 'tox']);

const CHANNELS = ['residual', 'physOut', 'specOut', 'physIn', 'specIn', 'speed'] as const;
type Channel = (typeof CHANNELS)[number];

type Reading = Record<Channel, number>;

const PHYSICAL = 'aerialace';
const SPECIAL = 'aurasphere';

const SEEDS = ['1,2,3,4', '5,6,7,8', '9,10,11,12', '13,14,15,16', '17,18,19,20', '21,22,23,24', '25,26,27,28', '29,30,31,32'] as const;
type Seed = (typeof SEEDS)[number];

const NOISE = 0.03;
const RESIDUAL_NOISE = 1e-3;

const noise = (channel: Channel, value: number): number => Math.max(NOISE * Math.abs(value), channel === 'residual' ? RESIDUAL_NOISE : 0);

function twinOf(format: string, ability: string, seed: Seed): Battle {
  const mon = (id: string): PokemonSet => ({
    name: 'Snorlax', species: 'Snorlax', item: '', ability: id, moves: ['splash'], nature: 'Hardy',
    evs: { hp: 252, atk: 252, def: 0, spa: 252, spd: 4, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
    level: 100, gender: '',
  });
  return twinBattle(format, { p1: { name: 'Mine', team: [mon(ability)] }, p2: { name: 'Foe', team: [mon('noability')] } }, { seed });
}

/** The damage `from` deals `to` with the move at the fixed dice, no crit, from the simulator's damage step. */
export function damageOf(battle: Battle, from: Pokemon, to: Pokemon, moveId: string): number {
  const move = battle.dex.getActiveMove(moveId);
  const { activeMove, activePokemon, activeTarget, prng } = battle;
  battle.activeMove = move;
  battle.activePokemon = from;
  battle.activeTarget = to;
  battle.prng = new PRNG('1,2,3,4');
  try {
    return battle.actions.getDamage(from, to, move, true) || 0;
  } finally {
    battle.activeMove = activeMove;
    battle.activePokemon = activePokemon;
    battle.activeTarget = activeTarget;
    battle.prng = prng;
  }
}

function carrying(format: string, ability: string, status: string | null, seed: Seed): { battle: Battle; mine: Pokemon; foe: Pokemon } | null {
  const battle = twinOf(format, ability, seed);
  const mine = battle.sides[0].active[0]!;
  const foe = battle.sides[1].active[0]!;
  if (status && (!mine.setStatus(status, null, null, true) || mine.status !== status)) return null;
  return { battle, mine, foe };
}

interface Idle { gain: number; taken: number }

function idleTurn(format: string, ability: string, status: string | null, seed: Seed): Idle | null {
  const twin = carrying(format, ability, status, seed);
  if (!twin) return null;
  const { mine } = twin;
  const { hp } = mine;
  const damage = mine.damage.bind(mine);
  let taken = 0;
  mine.damage = (amount, source, effect) => {
    const lost = damage(amount, source, effect);
    if (effect?.id === status) taken += lost;
    return lost;
  };
  twin.battle.choose('p1', 'move 1');
  twin.battle.choose('p2', 'move 1');
  return { gain: (mine.hp - hp) / mine.maxhp, taken: taken / mine.maxhp };
}

interface Played { fixed: Reading; idle: Idle[] }

function readChannels(format: string, ability: string, status: string | null): Played | null {
  try {
    const twin = carrying(format, ability, status, SEEDS[0]);
    if (!twin) return null;
    const { battle, mine, foe } = twin;
    const idle = SEEDS.map(seed => idleTurn(format, ability, status, seed));
    if (idle.some(turn => turn === null)) return null;
    const fixed: Reading = {
      residual: 0,
      physOut: damageOf(battle, mine, foe, PHYSICAL),
      specOut: damageOf(battle, mine, foe, SPECIAL),
      physIn: -damageOf(battle, foe, mine, PHYSICAL),
      specIn: -damageOf(battle, foe, mine, SPECIAL),
      speed: mine.getActionSpeed(),
    };
    return { fixed, idle: idle as Idle[] };
  } catch {
    return null;
  }
}

const readings = new Map<string, Played | null>();

function memoReading(format: string, ability: string, status: string | null): Played | null {
  const key = `${format}|${ability}|${status}`;
  let reading = readings.get(key);
  if (reading === undefined) {
    reading = readChannels(format, ability, status);
    readings.set(key, reading);
  }
  return reading;
}

function givenBack(channel: Channel, base: [number, number], mon: [number, number]): number {
  const [baseHealthy, baseStatused] = base;
  const [healthy, statused] = mon;
  const share = (from: number, to: number) => (channel === 'residual' || from === 0 ? from - to : 1 - to / from);
  const baseCost = share(baseHealthy, baseStatused);
  return Math.min(1, Math.max(0, 1 - share(healthy, statused) / baseCost));
}

function verdictOn(seed: number, played: [Played, Played, Played, Played]): number {
  const [baseHealthy, baseStatused, healthy, statused] = played;
  const at = (turn: Played): Reading => ({ ...turn.fixed, residual: turn.idle[seed].gain });
  const [bh, bs, h, s] = [at(baseHealthy), at(baseStatused), at(healthy), at(statused)];
  if (CHANNELS.some(channel => s[channel] > h[channel] + noise(channel, h[channel]))) return 1;
  const costs = CHANNELS.filter(channel => bs[channel] < bh[channel] - noise(channel, bh[channel]));
  if (costs.length === 0) return 0;
  return costs.reduce((sum, channel) => sum + givenBack(channel, [bh[channel], bs[channel]], [h[channel], s[channel]]), 0) / costs.length;
}

interface Verdict { recovered: number; dice: boolean }

const NONE: Verdict = { recovered: 0, dice: false };

function verdictOf(format: string, ability: string, status: string): Verdict {
  const played = [memoReading(format, 'noability', null), memoReading(format, 'noability', status), memoReading(format, ability, null), memoReading(format, ability, status)];
  if (played.some(turn => !turn)) return NONE;
  const bySeed = SEEDS.map((_, seed) => verdictOn(seed, played as [Played, Played, Played, Played]));
  return { recovered: bySeed.reduce((sum, value) => sum + value, 0) / bySeed.length, dice: bySeed.some(value => Math.abs(value - bySeed[0]) > 1e-9) };
}

const verdicts = new Map<string, Verdict>();

function verdictFor(format: string, ability: string, status: string): Verdict {
  const key = `${format}|${ability}|${status}`;
  let verdict = verdicts.get(key);
  if (!verdict) {
    verdict = verdictOf(format, ability, status);
    verdicts.set(key, verdict);
  }
  return verdict;
}

/** The right multiplier under `status`: 1 for a gain, else `applied` plus what the ability gives back unless `read`. */
export function statusRight(format: string, ability: string, status: string, applied: number, read = false): number {
  const id = toID(ability);
  if (!id || id === 'noability' || applied === 1 || !PLAYED.has(status)) return applied;
  const { recovered } = verdictFor(format, id, status);
  return recovered >= 1 ? 1 : read ? applied : applied + (1 - applied) * recovered;
}

/** Whether the dice of the idle turn decide what the ability gives back (Shed Skin: a cure a third of the time). */
export function statusByChance(format: string, ability: string, status: string): boolean {
  const id = toID(ability);
  return !!id && id !== 'noability' && PLAYED.has(status) && verdictFor(format, id, status).dice;
}

const formats = new WeakMap<object, string>();

function formatOf(dex: Battle['dex']): string {
  let format = formats.get(dex);
  if (format === undefined) {
    format = customGameOf(dex);
    formats.set(dex, format);
  }
  return format;
}

/** False where the ability gives the cost of its status back in full or gains by it (Guts, Poison Heal). */
export function statusCosts(pokemon: Pokemon): boolean {
  const ability = abilitySuppressed(pokemon) ? '' : pokemon.ability;
  return statusRight(formatOf(pokemon.battle.dex), ability, pokemon.status, 0, true) < 1;
}

const shares = new Map<string, number>();

function playedShare(format: string, ability: string, status: string): number {
  const [plain, own] = ['noability', ability].map(id => memoReading(format, id, status)?.idle.reduce((sum, turn) => sum + turn.taken, 0));
  return plain && own !== undefined ? own / plain : 1;
}

/** The share of its status's damage a body takes: Magic Guard none, Heatproof half a burn, a silenced ability all. */
export function statusShare(pokemon: Pokemon): number {
  const { status, battle: { dex, gen } } = pokemon;
  if (gen < 3 || !pokemon.ability || abilitySuppressed(pokemon)) return 1;
  const format = formatOf(dex);
  const key = `${format}|${pokemon.ability}|${status}`;
  let share = shares.get(key);
  if (share === undefined) shares.set(key, share = playedShare(format, pokemon.ability, status));
  return share;
}

/** A burned body's `applied`: poison's residual part less what its ability gives back; damageStep halves the hits. */
export function statusApplied(pokemon: Pokemon, applied: number, poisoned: number): number {
  if (pokemon.status !== 'brn') return applied;
  const { gen } = pokemon.battle;
  const typical = Math.min(1 - applied, ((1 - poisoned) * residualFraction('brn', gen)) / residualFraction('psn', gen));
  return 1 - typical * statusShare(pokemon);
}
