import type { Pokemon } from '@pkmn/client';
import { rulesDex } from '../rules-dex.ts';
import type { RaceSpeedEffects } from '../types.ts';
import { abilitySuppressed } from './hit-facts.ts';
import { PARADOX_VOLATILES } from './paradox-reading.ts';
import type { ParserState } from './parser-state.ts';

/** One Pokémon's Speed at a point of the turn; `lowered` is Generation 1's lowered mover, which drops a race. */
export interface SpeedSeen {
  effects: RaceSpeedEffects;
  lowered: boolean;
  statused: boolean;
  room: boolean;
}

// eslint-disable-next-line names/no-new-dex-name -- reviewed: two abilities and the room whose handlers read state the log shows (speed-effects-sweep.spec.ts)
export const QUICK_FEET = 'quickfeet'; export const TRICK_ROOM = 'trickroom'; const SLOW_START = 'slowstart';

/** Quick Feet is shown and not held down: a status raises Speed, and paralysis halves nothing. */
export const quickFeetHolds = (state: ParserState, mon: Pokemon): boolean => mon.ability === QUICK_FEET && !abilitySuppressed(state, mon);

export const roomStands = (state: ParserState): boolean => !!(state.battle.field.pseudoWeather as Record<string, unknown>)[TRICK_ROOM];

export type SpeedPoint = Map<Pokemon, SpeedSeen>;

const paralysed = (state: ParserState, mon: Pokemon): boolean => mon.status === 'par' && !quickFeetHolds(state, mon);

/** Gen 1 keeps Speed in `modifiedStats` (gen1/scripts.js), records none: a raised first or lowered second drops. */
export function gen1HidesOrder(state: ParserState, mon: Pokemon, role: 'first' | 'second'): boolean {
  if (state.genNum !== 1) return false;
  return role === 'first' ? (mon.boosts.spe ?? 0) > 0 : paralysed(state, mon) || (mon.boosts.spe ?? 0) < 0;
}

function effectsOf(state: ParserState, mon: Pokemon): RaceSpeedEffects {
  const effects: RaceSpeedEffects = {};
  if (state.genNum === 1) return effects;
  const stage = mon.boosts.spe ?? 0;
  if (stage !== 0) effects.stage = stage;
  if (!abilitySuppressed(state, mon)) {
    const volatile = PARADOX_VOLATILES.find(id => (mon.volatiles[id] as { stat?: string } | undefined)?.stat === 'spe');
    if (volatile) effects.volatile = volatile;
  }
  const dex = rulesDex(state.genNum);
  const sideConditions = Object.keys(mon.side.sideConditions).filter(id => typeof (dex.conditions.get(id) as { onModifySpe?: unknown }).onModifySpe === 'function').sort();
  if (sideConditions.length > 0) effects.sideConditions = sideConditions;
  if (!abilitySuppressed(state, mon) && state.slowStartCounting.has(mon)) effects.ability = SLOW_START;
  else if (mon.status && quickFeetHolds(state, mon)) Object.assign(effects, { ability: QUICK_FEET, status: mon.status });
  if (paralysed(state, mon)) effects.status = mon.status;
  return effects;
}

/** The Speed state of every active Pokémon now; a read, the client stays as it is. */
export function speedPointOf(state: ParserState): SpeedPoint {
  return new Map(state.battle.getAllActive().map(mon => {
    const effects = effectsOf(state, mon);
    return [mon, {
      effects,
      lowered: gen1HidesOrder(state, mon, 'second'),
      statused: !!mon.status,
      room: roomStands(state),
    }];
  }));
}

const sameEffects = (a: RaceSpeedEffects, b: RaceSpeedEffects) => JSON.stringify(a) === JSON.stringify(b);

/** `mon`'s distinct effects at the sorts up to `seen` (Gen 8 on: before every move, sim `runAction`), and if lowered */
export function raceEffects(state: ParserState, mon: Pokemon | null | undefined, seen: SpeedPoint): { effects?: RaceSpeedEffects[]; lowered: boolean } {
  const sorts = state.genNum >= 8 ? [seen] : [state.turnStart, seen];
  const points = mon ? sorts.map(point => point.get(mon)) : [];
  const entries: RaceSpeedEffects[] = [];
  for (const point of points) {
    const effects = point?.effects ?? {};
    if (!entries.some(entry => sameEffects(entry, effects))) entries.push(effects);
  }
  return {
    ...(entries.some(entry => Object.keys(entry).length > 0) ? { effects: entries } : {}),
    lowered: points.some(point => point?.lowered),
  };
}

const roomOf = (point: SpeedPoint): boolean | undefined => point.values().next().value?.room;

export function roomAcross(state: ParserState, ...later: (SpeedPoint | boolean)[]): boolean | null {
  const rooms = new Set([roomOf(state.turnStart), ...later.map(point => (typeof point === 'boolean' ? point : roomOf(point)))].filter(room => room !== undefined));
  return rooms.size > 1 ? null : rooms.has(true);
}
