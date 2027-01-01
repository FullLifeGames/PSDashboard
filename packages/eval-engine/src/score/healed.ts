import type { BoostsTable, Pokemon } from '@pkmn/sim';
import { EVAL_WEIGHTS } from './weights.ts';
import type { Bodies, ThreatOf } from './boost-race.ts';
import type { HitReader } from './contact.ts';
import { statusResidual } from './races.ts';
import { statusCosts } from './status-factor.ts';

export interface RaceReaders { threat: ThreatOf; bodies: Bodies; hits: HitReader }

/** A burn or a poison whose cost the ability does not give back. */
export const ails = (pokemon: Pokemon): boolean => EVAL_WEIGHTS.boostStatusDiscount[pokemon.status] !== undefined && statusCosts(pokemon);

const lowered = ({ boosts: { atk, def, spa, spd } }: Pokemon): boolean => atk < 0 || def < 0 || spa < 0 || spd < 0;

/** A burn or a poison that costs the body, or a lowered attack or defence; Speed stays out (Trick Room turns it). */
export const weakened = (pokemon: Pokemon): boolean => lowered(pokemon) || ails(pokemon);

const withoutDrops = (boosts: BoostsTable): BoostsTable => ({
  ...boosts, atk: Math.max(0, boosts.atk), def: Math.max(0, boosts.def), spa: Math.max(0, boosts.spa), spd: Math.max(0, boosts.spd),
});

function healedStages(boosts: BoostsTable, drops: true | keyof BoostsTable): BoostsTable {
  const healed = withoutDrops(boosts);
  if (drops !== true) healed[drops] = boosts[drops];
  return healed;
}

interface Kept { mon: Pokemon; status: Pokemon['status']; boosts: BoostsTable; cured: boolean; healedBoosts: BoostsTable }

function stand({ mon, status, boosts }: Kept): void {
  mon.status = status;
  mon.boosts = boosts;
}

function heal({ mon, status, cured, healedBoosts }: Kept): void {
  mon.status = cured ? '' as Pokemon['status'] : status;
  mon.boosts = healedBoosts;
}

/** Asks with the burns and poisons of `mons` off and every drop healed, or all but the one of the stat `drops`. */
export function askHealed<T>(mons: Pokemon[], drops: true | keyof BoostsTable, readers: RaceReaders, renewed: () => ThreatOf, ask: (readers: RaceReaders) => T): T {
  const kept = mons.map((mon): Kept => ({ mon, status: mon.status, boosts: mon.boosts, cured: ails(mon), healedBoosts: healedStages(mon.boosts, drops) }));
  const bodies = new Map(kept.map(({ mon, cured }) => {
    const body = readers.bodies(mon);
    return [mon, cured ? { ...body, residual: body.residual - statusResidual(mon) } : body];
  }));
  // A contact cost is played on a copy of the battle, so it reads the bodies as they stand.
  const hits: HitReader = (attacker, defender, moveId) => {
    kept.forEach(stand);
    try {
      return readers.hits(attacker, defender, moveId);
    } finally {
      kept.forEach(heal);
    }
  };
  kept.forEach(heal);
  try {
    // A damage context reads a status once, a stage at every hit.
    const threat = kept.some(({ cured }) => cured) ? renewed() : readers.threat;
    return ask({ threat, hits, bodies: mon => bodies.get(mon) ?? readers.bodies(mon) });
  } finally {
    kept.forEach(stand);
  }
}
