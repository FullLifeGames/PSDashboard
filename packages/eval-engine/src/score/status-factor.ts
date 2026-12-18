import { PRNG, toID, type Battle, type ID, type Pokemon, type PokemonSet } from '@pkmn/sim';
import { customGameOf } from '@fulllifegames/replay-core';
import { categoryAtUse, picksItsCategory, twinBattle } from '../sim-ask/index.ts';
import { abilitySuppressed } from '../calc/body.ts';
import { residualFraction } from './races.ts';
import { usableSlots } from './threat.ts';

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

function idleTurn(format: string, ability: string, status: string | null, seed: Seed): number | null {
  const twin = carrying(format, ability, status, seed);
  if (!twin) return null;
  const hp = twin.mine.hp;
  twin.battle.choose('p1', 'move 1');
  twin.battle.choose('p2', 'move 1');
  return (twin.mine.hp - hp) / twin.mine.maxhp;
}

interface Played { fixed: Reading; idle: number[] }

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
    return { fixed, idle: idle as number[] };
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
  const at = (turn: Played): Reading => ({ ...turn.fixed, residual: turn.idle[seed] });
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

const HIT_SEEDS = ['1,2,3,4', '5,6,7,8', '9,10,11,12', '13,14,15,16'] as const;

const FLOOR = 10;

interface Hit { damage: number; crit: boolean }

function statused(mine: Pokemon, status: 'brn' | 'psn'): void {
  if (!mine.setStatus(status, null, null, true)) mine.status = status as ID;
  if (status === 'brn') (mine as unknown as { modifyStat?: (stat: string, factor: number) => void }).modifyStat?.('atk', 0.5);
}

function playedHit(format: string, ability: string, moveId: string, physicalHigher: boolean, status: 'brn' | 'psn', seed: string): Hit | null {
  const set = (id: string, moves: string[], physical: boolean): PokemonSet => ({
    name: 'Snorlax', species: 'Snorlax', item: '', ability: id, moves, nature: physical ? 'Adamant' : 'Modest',
    evs: { hp: 252, atk: physical ? 252 : 0, def: 0, spa: physical ? 0 : 252, spd: 4, spe: 0 },
    ivs: { hp: 31, atk: physical ? 31 : 0, def: 31, spa: 31, spd: 31, spe: 31 }, level: 100, gender: '',
  });
  const twin = twinBattle(format, {
    p1: { name: 'Mine', team: [set(ability, [moveId, 'splash'], physicalHigher)] },
    p2: { name: 'Foe', team: [set('noability', ['splash'], true)] },
  }, { seed });
  const mine = twin.sides[0].active[0]!;
  const foe = twin.sides[1].active[0]!;
  foe.types = ['???'];
  foe.maxhp = foe.hp = 9999;
  statused(mine, status);
  let damage = 0;
  const { actions } = twin;
  const original = actions.getDamage.bind(actions);
  actions.getDamage = ((...args: Parameters<typeof original>) => {
    const dealt = original(...args);
    if (!damage && args[0] === mine && typeof args[2] === 'object' && args[2].id === moveId) damage = dealt || 0;
    return dealt;
  }) as typeof actions.getDamage;
  for (let turn = 0; turn < 2 && !damage && !twin.ended; turn++) {
    if (!twin.choose('p1', turn === 0 ? 'move 1' : 'default') || !twin.choose('p2', 'move 1')) return null;
  }
  return damage ? { damage, crit: twin.log.some(line => line.startsWith('|-crit|')) } : null;
}

function readBurnHalves(format: string, ability: string, moveId: string, physicalHigher: boolean): boolean | null {
  try {
    for (const seed of HIT_SEEDS) {
      const steady = playedHit(format, ability, moveId, physicalHigher, 'psn', seed);
      if (!steady || steady.crit || steady.damage < FLOOR) continue;
      const burned = playedHit(format, ability, moveId, physicalHigher, 'brn', seed);
      if (burned && !burned.crit) return burned.damage < 0.75 * steady.damage;
    }
  } catch {
    return null;
  }
  return null;
}

function halvedByData(dex: Battle['dex'], moveId: string): boolean {
  const move = dex.moves.get(moveId);
  return move.category === 'Physical' && !move.damage && !move.damageCallback && !move.ohko;
}

const halvings = new Map<string, boolean>();
const formats = new WeakMap<object, string>();

function formatOf(dex: Battle['dex']): string {
  let format = formats.get(dex);
  if (format === undefined) {
    format = customGameOf(dex);
    formats.set(dex, format);
  }
  return format;
}

/** Whether the burn halves the move's damage for the ability's user; a move no twin turn plays reads by Dex data. */
export function burnHalves(dex: Battle['dex'], ability: string, moveId: string, physicalHigher: boolean): boolean {
  const format = formatOf(dex);
  const key = `${format}|${toID(ability)}|${moveId}|${physicalHigher}`;
  let halves = halvings.get(key);
  if (halves === undefined) {
    halves = readBurnHalves(format, toID(ability), moveId, physicalHigher) ?? halvedByData(dex, moveId);
    halvings.set(key, halves);
  }
  return halves;
}

function foesOf(pokemon: Pokemon): Pokemon[] {
  const { battle } = pokemon;
  return battle.sides[1 - pokemon.side.n].active.filter((foe): foe is Pokemon => !!foe && !foe.fainted);
}

function halvedBy(pokemon: Pokemon, ability: string, moveId: string, foes: readonly Pokemon[]): number {
  const { battle } = pokemon;
  const { dex } = battle;
  if (!picksItsCategory(dex, moveId)) return burnHalves(dex, ability, moveId, true) ? 1 : 0;
  const halves = burnHalves(dex, ability, PHYSICAL, true);
  if (foes.length === 0) return halves && dex.moves.get(moveId).category === 'Physical' ? 1 : 0;
  return halves ? foes.filter(foe => categoryAtUse(battle, pokemon, foe, moveId) === 'Physical').length / foes.length : 0;
}

function burnGivesBack(format: string, ability: string): number {
  if (!ability || ability === 'noability') return 0;
  const played = [memoReading(format, 'noability', null), memoReading(format, 'noability', 'brn'), memoReading(format, ability, null), memoReading(format, ability, 'brn')];
  if (played.some(turn => !turn)) return 0;
  const [baseHealthy, baseBurned, healthy, burned] = played as Played[];
  const bySeed = SEEDS.map((_, seed) => {
    const base: [number, number] = [baseHealthy.idle[seed], baseBurned.idle[seed]];
    return base[1] < base[0] - RESIDUAL_NOISE ? givenBack('residual', base, [healthy.idle[seed], burned.idle[seed]]) : 0;
  });
  return bySeed.reduce((sum, value) => sum + value, 0) / bySeed.length;
}

const burnedAbility = (pokemon: Pokemon): ID => (abilitySuppressed(pokemon) ? toID('') : toID(pokemon.ability));

/** A burned body's `applied`: poison's residual part less what its ability gives back, the rest by halved moves. */
export function statusApplied(pokemon: Pokemon, applied: number, poisoned: number): number {
  if (pokemon.status !== 'brn') return applied;
  const { dex, gen } = pokemon.battle;
  const damaging = usableSlots(pokemon).filter(slot => dex.moves.get(slot.id).category !== 'Status');
  const ability = burnedAbility(pokemon);
  const foes = foesOf(pokemon);
  const halved = damaging.reduce((sum, slot) => sum + halvedBy(pokemon, ability, slot.id, foes), 0);
  const typical = Math.min(1 - applied, ((1 - poisoned) * residualFraction('brn', gen)) / residualFraction('psn', gen));
  const paid = typical * (1 - burnGivesBack(formatOf(dex), ability));
  return 1 - paid - ((1 - applied - typical) * halved) / Math.max(1, damaging.length);
}
