import type { Battle, BoostsTable, Pokemon } from '@pkmn/sim';
import { movesFirst } from '../speed.ts';
import { openingEdge, priorityEdge, type Duel, type PriorityEdge } from './first-move.ts';
import { firstBlow, firstOf, type FirstHit } from './first-hit.ts';
import { axisFraction, bestMoveId, boostedFraction, type PairThreat, type ThreatGetter } from './threat.ts';
import { healProfile } from './heal-profile.ts';
import { lastBlows, ppBudget, raceClocks, statusResidual, type RaceClocks, type RaceSide } from './races.ts';
import type { Residuals } from './residuals.ts';
import { DamageContext } from './damage-context.ts';
import { stagesInHit } from './stages.ts';
import { NO_COST, type HitCost, type HitReader } from './contact.ts';
import { priceHit, type HitPrice } from './contact-price.ts';

/** The race horizon, in turns: beyond three hits to a KO the pair is a stall war, not a sweep. */
export const BITE_TURNS = 3;

export interface PairStages { mineHitting: BoostsTable; foeDefending: BoostsTable; foeHitting: BoostsTable; mineDefending: BoostsTable }

export type ThreatOf = ThreatGetter;

// The four damage stages stand as they are: each hit carries its own factor on them (`AxisThreat.scale`).
const stagesSeen = ({ boosts: { atk, def, spa, spd } }: Pokemon, seen: BoostsTable): BoostsTable => ({ ...seen, atk, def, spa, spd });

export function pairStages(battle: Battle, mine: Pokemon, foe: Pokemon, context = new DamageContext(battle)): PairStages {
  const [byMine, byFoe] = [stagesInHit(context, mine, foe), stagesInHit(context, foe, mine)];
  return {
    mineHitting: stagesSeen(mine, byMine.user), foeDefending: stagesSeen(foe, byMine.foe),
    foeHitting: stagesSeen(foe, byFoe.user), mineDefending: stagesSeen(mine, byFoe.foe),
  };
}

const withoutFoeRaises = (stages: PairStages): PairStages =>
  ({ ...stages, foeHitting: { ...stages.foeHitting, atk: Math.min(stages.foeHitting.atk, 0), spa: Math.min(stages.foeHitting.spa, 0) } });

export const withoutStat = (stages: PairStages, stat: keyof BoostsTable): PairStages => ({
  mineHitting: { ...stages.mineHitting, [stat]: 0 },
  foeDefending: stages.foeDefending,
  foeHitting: stages.foeHitting,
  mineDefending: { ...stages.mineDefending, [stat]: 0 },
});

const viewOf = (pokemon: Pokemon, boosts: BoostsTable): Pokemon => Object.create(pokemon, { boosts: { value: boosts } }) as Pokemon;

export type Body = Omit<RaceSide, 'frac'>;
export type Bodies = (pokemon: Pokemon) => Body;

export function raceBodies(battle: Battle, residuals: Residuals): Bodies {
  const memo = new Map<Pokemon, Body>();
  return pokemon => {
    let body = memo.get(pokemon);
    if (!body) {
      const heal = healProfile(pokemon, battle);
      body = {
        hp: pokemon.hp / pokemon.maxhp, residual: residuals(pokemon) ?? statusResidual(pokemon),
        healRate: heal.rate, healAbsorb: heal.absorb, lump: heal.lump, ppBudget: ppBudget(pokemon),
      };
      memo.set(pokemon, body);
    }
    return body;
  };
}

export interface Race {
  turnsMine: number;
  turnsFoe: number;
  first: boolean;
  foeFirst: boolean;
  mineSurvives: boolean;
  foeSurvives: boolean;
}

interface Inputs {
  duel: Duel;
  mineFrac: number;
  foeFrac: number;
  faster: boolean;
  foeFaster: boolean;
  priorityHits: readonly number[];
  mineMove: string | null;
  foeMove: string | null;
  /** The first hit each body takes at its live HP; a race at full HP brings no spent guard back. */
  onMine: FirstHit | undefined;
  onFoe: FirstHit | undefined;
}

const livesThrough = (hitFraction: number, hp: number, first: FirstHit | undefined): boolean => firstBlow(hitFraction, hp, first) < hp;

function viewsOn(mine: Pokemon, foe: Pokemon, stages: PairStages) {
  return {
    mineHitting: viewOf(mine, stages.mineHitting),
    foeHitting: viewOf(foe, stages.foeHitting),
    foeDefending: viewOf(foe, stages.foeDefending),
    mineDefending: viewOf(mine, stages.mineDefending),
  };
}

const liveHits = ({ priorityHits }: PairThreat, hitting: Pokemon, defending: Pokemon): number[] =>
  (priorityHits ?? []).map(hit => axisFraction(hit, hitting, defending));

const SPEED_ONLY = { priority: false };
const ahead = (edge: PriorityEdge, side: 'a' | 'b', faster: boolean): boolean => (edge.a.priority === edge.b.priority ? faster : edge[side].priority);

function inputsOn(mine: Pokemon, foe: Pokemon, threat: ThreatOf, battle: Battle, stages: PairStages): Inputs {
  const [mineThreat, foeThreat] = [threat(mine, foe), threat(foe, mine)];
  const { mineHitting, foeHitting, foeDefending, mineDefending } = viewsOn(mine, foe, stages);
  return {
    duel: { threat, a: mine, b: foe, stages: { byA: [mineHitting, foeDefending], byB: [foeHitting, mineDefending] } },
    priorityHits: [...liveHits(mineThreat, mineHitting, foeDefending), ...liveHits(foeThreat, foeHitting, mineDefending)],
    mineFrac: boostedFraction(mineThreat, mineHitting, foeDefending),
    foeFrac: boostedFraction(foeThreat, foeHitting, mineDefending),
    faster: movesFirst(mineHitting, foeHitting, SPEED_ONLY, SPEED_ONLY, battle),
    foeFaster: movesFirst(foeHitting, mineHitting, SPEED_ONLY, SPEED_ONLY, battle),
    mineMove: contactReads ? bestMoveId(mineThreat, mineHitting, foeDefending) : null,
    foeMove: contactReads && contactSides === 'both' ? bestMoveId(foeThreat, foeHitting, mineDefending) : null,
    onMine: firstOf(threat, foe, mine, mine.hp / mine.maxhp, () => bestMoveId(foeThreat, foeHitting, mineDefending)),
    onFoe: firstOf(threat, mine, foe, foe.hp / foe.maxhp, () => bestMoveId(mineThreat, mineHitting, foeDefending)),
  };
}

interface PairCost { mine: HitCost; foe: HitCost }

const isFree = (cost: HitCost): boolean => cost.chip === 0 && cost.statuses.length === 0;

const PRICING_PASSES = 2;

const paying = (body: Body, frac: number, price: HitPrice): RaceSide =>
  ({ ...body, frac: frac * price.output, residual: body.residual + price.residual, hp: body.hp + price.buffer });

interface Priced { clocks: RaceClocks; mine: RaceSide; foe: RaceSide }

function pricedClocks(inputs: Inputs, mine: Body, foe: Body, cost: PairCost): Priced {
  let sides: [RaceSide, RaceSide] = [{ ...mine, frac: inputs.mineFrac }, { ...foe, frac: inputs.foeFrac }];
  let clocks = raceClocks(...sides);
  if (isFree(cost.mine) && isFree(cost.foe)) return { clocks, mine: sides[0], foe: sides[1] };
  const passes = cost.mine.statuses.length > 0 || cost.foe.statuses.length > 0 ? PRICING_PASSES : 1;
  for (let pass = 0; pass < passes; pass++) {
    const minePrice = priceHit(cost.mine, clocks.turnsA, clocks.turnsB, inputs.faster);
    const foePrice = priceHit(cost.foe, clocks.turnsB, clocks.turnsA, inputs.foeFaster);
    sides = [paying(mine, inputs.mineFrac, minePrice), paying(foe, inputs.foeFrac, foePrice)];
    clocks = raceClocks(...sides);
  }
  // The buffer pays the last chip of the side that moves second; a finishing priority move comes before that chip.
  return { clocks, mine: { ...sides[0], hp: mine.hp }, foe: { ...sides[1], hp: foe.hp } };
}

function raceOf(inputs: Inputs, mine: Body, foe: Body, cost: PairCost): Race {
  const { onMine, onFoe, faster, foeFaster, duel } = inputs;
  const priced = pricedClocks(inputs, { ...mine, first: onMine }, { ...foe, first: onFoe }, cost);
  const { clocks } = priced;
  const edge = priorityEdge(duel, lastBlows(priced.mine, priced.foe, clocks));
  return {
    turnsMine: clocks.turnsA, turnsFoe: clocks.turnsB, first: ahead(edge, 'a', faster), foeFirst: ahead(edge, 'b', foeFaster),
    mineSurvives: livesThrough(inputs.foeFrac, mine.hp, onMine), foeSurvives: livesThrough(inputs.mineFrac, foe.hp, onFoe),
  };
}

const sameInputs = (a: Inputs, b: Inputs): boolean =>
  a.mineFrac === b.mineFrac && a.foeFrac === b.foeFrac && a.faster === b.faster && a.foeFaster === b.foeFaster &&
  a.mineMove === b.mineMove && a.foeMove === b.foeMove && a.priorityHits.every((hit, index) => hit === b.priorityHits[index]);

let contactReads = true;
let contactSides: 'holder' | 'both' = 'both';

/** Test switch (default on): off, no hit is read and the races run without contact costs. */
export function setContactReads(on: boolean): void {
  contactReads = on;
}

/** Test switch (default both): whose hits are read, the holder's only or the foe's too. */
export function setContactSides(sides: 'holder' | 'both'): void {
  contactSides = sides;
}

let raceCut = true;

/** Test switch (default on): off, every stat runs its own race even where the race cannot differ. */
export function setRaceCut(on: boolean): void {
  raceCut = on;
}

/** `held` gates at the bodies' HP; `full` and `without` race at full HP with and without a stat's stage. */
export interface PairRace {
  stages: PairStages;
  held: Race;
  full: Race;
  without: (stat: keyof BoostsTable) => Race;
}

export function pairRace(
  mine: Pokemon, foe: Pokemon, battle: Battle, threat: ThreatOf, bodies: Bodies, hits: HitReader, idleFoe = false,
): PairRace {
  const stages = idleFoe ? withoutFoeRaises(pairStages(battle, mine, foe, threat.reading)) : pairStages(battle, mine, foe, threat.reading);
  const [mineBody, foeBody] = [bodies(mine), bodies(foe)];
  let last: { mineMove: string | null; foeMove: string | null; cost: PairCost } | undefined;
  const costOf = (inputs: Inputs): PairCost => {
    if (last && last.mineMove === inputs.mineMove && last.foeMove === inputs.foeMove) return last.cost;
    const cost = { mine: hits(mine, foe, inputs.mineMove), foe: inputs.foeMove ? hits(foe, mine, inputs.foeMove) : NO_COST };
    last = { mineMove: inputs.mineMove, foeMove: inputs.foeMove, cost };
    return cost;
  };
  const heldInputs = inputsOn(mine, foe, threat, battle, stages);
  const held = raceOf(heldInputs, mineBody, foeBody, costOf(heldInputs));
  const [mineFull, foeFull] = [{ ...mineBody, hp: 1 }, { ...foeBody, hp: 1 }];
  const full = mineBody.hp === 1 && foeBody.hp === 1 ? held : raceOf(heldInputs, mineFull, foeFull, costOf(heldInputs));
  return {
    stages, held, full,
    without: stat => {
      const inputs = inputsOn(mine, foe, threat, battle, withoutStat(stages, stat));
      return raceCut && sameInputs(inputs, heldInputs) ? full : raceOf(inputs, mineFull, foeFull, costOf(inputs));
    },
  };
}

interface Frame { own: number; other: number; first: boolean; acts: boolean }

const frameOf = (race: Race, helped: 'mine' | 'foe'): Frame => helped === 'mine'
  ? { own: race.turnsMine, other: race.turnsFoe, first: race.first, acts: race.first || race.mineSurvives }
  : { own: race.turnsFoe, other: race.turnsMine, first: race.foeFirst, acts: race.foeFirst || race.foeSurvives };

const wins = (frame: Frame): boolean =>
  frame.own < frame.other || (frame.own === frame.other && frame.own !== Infinity && frame.first);

export const foeWins = (race: Race): boolean => wins(frameOf(race, 'foe'));

export const holderActs = (race: Pick<Race, 'first' | 'mineSurvives'>): boolean => race.first || race.mineSurvives;

/** False when a foe in front moves first and takes the holder's HP with its best hit: the holder never acts. */
export function holderActsInFront(mine: Pokemon, front: readonly Pokemon[], battle: Battle, threat: ThreatOf): boolean {
  return front.every(foe => {
    const { mineHitting, foeHitting, foeDefending, mineDefending } = viewsOn(mine, foe, pairStages(battle, mine, foe, threat.reading));
    const foeThreat = threat(foe, mine);
    const duel: Duel = { threat, a: mine, b: foe, stages: { byA: [mineHitting, foeDefending], byB: [foeHitting, mineDefending] } };
    const edge = openingEdge(duel, mine.hp / mine.maxhp, foe.hp / foe.maxhp);
    const hp = mine.hp / mine.maxhp;
    const first = firstOf(threat, foe, mine, hp, () => bestMoveId(foeThreat, foeHitting, mineDefending));
    return holderActs({
      first: movesFirst(mineHitting, foeHitting, edge.a, edge.b, battle),
      mineSurvives: livesThrough(boostedFraction(foeThreat, foeHitting, mineDefending), hp, first),
    });
  });
}

export const holderWins = (race: Race): boolean => wins(frameOf(race, 'mine')) && race.turnsMine <= BITE_TURNS;

export const withoutRaises = (pokemon: Pokemon): Pokemon =>
  Object.create(pokemon, { boosts: { value: Object.fromEntries(Object.entries(pokemon.boosts).map(([stat, stage]) => [stat, Math.min(stage, 0)])) } }) as Pokemon;

/** Bodies with a raised stage that never act, since a foe moves first and KOs them; pair terms read drops only. */
export function idleHolders(battle: Battle, threat: ThreatOf): ReadonlySet<Pokemon> {
  const idle = new Set<Pokemon>();
  for (const side of battle.sides) {
    const front = side.foe.active.filter((foe): foe is Pokemon => !!foe && !foe.fainted);
    for (const mon of side.active) {
      if (!mon || mon.fainted || !Object.values(mon.boosts).some(stage => stage > 0)) continue;
      if (!holderActsInFront(mon, front, battle, threat)) idle.add(mon);
    }
  }
  return idle;
}

/** The side a stage helps wins the held race within the horizon and acts in it: no stage bites without that. */
export function winsHeld(held: Race, drop: boolean): boolean {
  const now = frameOf(held, drop ? 'foe' : 'mine');
  return wins(now) && now.acts && now.own <= BITE_TURNS;
}

/** The stage moves the race for the side it helps: it wins within the horizon, acts, and won less without it. */
export function stageBites(held: Race, without: Race, drop: boolean, full: Race = held): boolean {
  if (!winsHeld(held, drop)) return false;
  const helped = drop ? 'foe' : 'mine';
  const [fresh, before] = [frameOf(full, helped), frameOf(without, helped)];
  return fresh.own < before.own || fresh.other > before.other || (fresh.first && !before.first);
}

/** The holder acts, has a finite clock, and the foe wins neither within the horizon nor the long race. */
export const holderHolds = (race: Race): boolean =>
  holderActs(race) && race.turnsMine < Infinity && race.turnsFoe > BITE_TURNS && !foeWins(race);

/** A positive stage takes the foe's win away: the foe wins the fresh race without it but not with it. */
export function stageShields(held: Race, without: Race, drop: boolean, full: Race = held): boolean {
  if (drop || !holderHolds(held)) return false;
  const before = frameOf(without, 'foe');
  const fresh = frameOf(full, 'foe');
  return wins(before) && before.own <= BITE_TURNS && fresh.own > BITE_TURNS && !wins(fresh);
}
