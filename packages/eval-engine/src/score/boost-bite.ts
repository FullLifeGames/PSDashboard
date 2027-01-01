import type { Battle, BoostsTable, Pokemon, PokemonSet, Side } from '@pkmn/sim';
import { customGameOf } from '@fulllifegames/replay-core';
import { twinBattle } from '../sim-ask/index.ts';
import { EVAL_WEIGHTS } from './weights.ts';
import { livingMons, livingOf, threatGetter, usableSlots, type MatchupCache } from './threat.ts';
import {
  BITE_TURNS, foeWins, holderActs, holderHolds, holderWins, idleHolders, pairRace, raceBodies, stageBites, stageShields, winsHeld, type PairRace, type ThreatOf,
} from './boost-race.ts';
import { residualReader, type Residuals } from './residuals.ts';
import { hitReader, type HitReader } from './contact.ts';
import { DamageContext } from './damage-context.ts';
import { ails, askHealed, weakened, type RaceReaders } from './healed.ts';
import { stageStands } from './switch-out.ts';
import { statusApplied } from './status-factor.ts';


export function stageValue(active: Pokemon, stat: string, stage: number): number {
  const discount = EVAL_WEIGHTS.boostStatusDiscount[active.status];
  const statusDiscount = stage < 0 || discount === undefined ? 1 : statusApplied(active, discount, EVAL_WEIGHTS.boostStatusDiscount['psn']);
  const statWeight = stat === 'atk' || stat === 'spa' || stat === 'spe' ? 1 : 0.5;
  const magnitude = EVAL_WEIGHTS.boostSchedule[Math.min(Math.abs(stage), 6)];
  return Math.sign(stage) * statWeight * magnitude * statusDiscount;
}

const body = (species: string, moves: string[]): PokemonSet => ({
  name: species, species, item: '', ability: 'No Ability', moves, nature: 'Hardy',
  evs: { hp: 252, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
  level: 100, gender: '',
});

/** The twin battle's format: a singles custom game of the battle's generation, on the Champions mod where it runs. */
export function removalFormat(battle: Battle): string {
  return customGameOf(battle.dex);
}

function playedRemoval(format: string, moveId: string, benched: boolean): boolean {
  try {
    const target = () => body('Chansey', ['tackle']);
    const twin = twinBattle(format, {
      p1: { name: 'Target', team: benched ? [target(), target()] : [target()] },
      p2: { name: 'Foe', team: [body('Snorlax', [moveId, 'tackle'])] },
    });
    const boosted = twin.sides[0].active[0];
    boosted.boosts.atk = 2;
    boosted.boosts.spe = 2;
    const user = twin.sides[1].active[0];
    for (let turn = 0; turn < 2 && !twin.ended; turn++) {
      if (!twin.choose('p2', turn === 0 ? 'move 1' : 'default')) return false;
      twin.choose('p1', turn === 0 ? 'move 1' : 'default');
      if (!user.volatiles['twoturnmove'] && !user.volatiles['mustrecharge']) break;
    }
    if (boosted.fainted) return false;
    const now = twin.sides[0].active[0];
    return now !== boosted || !Object.values(now.boosts).some(stage => stage > 0);
  } catch {
    return false;
  }
}

const removals = new Map<string, boolean>();

/** Whether a move removes raised stages: the Dex has no flag for it, so a twin battle plays it (per format, move). */
export function removesStages(format: string, moveId: string, benched: boolean): boolean {
  const key = `${format}|${moveId}|${benched}`;
  let removed = removals.get(key);
  if (removed === undefined) {
    removed = playedRemoval(format, moveId, benched);
    removals.set(key, removed);
  }
  return removed;
}

const stagedStats = (mine: Pokemon): (keyof BoostsTable)[] =>
  (Object.keys(mine.boosts) as (keyof BoostsTable)[]).filter(stat => mine.boosts[stat]);

const shieldStat = (stat: keyof BoostsTable): boolean => stat === 'def' || stat === 'spd';

function statBites(pair: PairRace, stat: keyof BoostsTable, drop: boolean): boolean {
  const { stages, held, full } = pair;
  if (!stages.mineHitting[stat] && !stages.mineDefending[stat]) return false;
  if (stat === 'accuracy' || stat === 'evasion') return true;
  if (winsHeld(held, drop)) return stageBites(held, pair.without(stat), drop, full);
  return !drop && shields(pair, stat);
}

const shields = (pair: PairRace, stat: keyof BoostsTable): boolean =>
  shieldStat(stat) && holderHolds(pair.held) && stageShields(pair.held, pair.without(stat), false, pair.full);

interface Gate { boosts: boolean; bench: boolean }

function frontGate(front: Pokemon[], removers: ReadonlySet<Pokemon>, raceWith: (foe: Pokemon) => PairRace, shielded: (pair: PairRace) => boolean): Gate {
  const gate: Gate = { boosts: true, bench: true };
  for (const foe of front) {
    const pair = raceWith(foe);
    const { held } = pair;
    if (removers.has(foe) || !holderActs(held)) gate.boosts = false;
    const won = holderWins(held) && !(foeWins(held) && held.turnsFoe <= BITE_TURNS);
    if (!won && !shielded(pair)) gate.bench = false;
  }
  return gate;
}

interface Board { foes: Pokemon[]; removers: ReadonlySet<Pokemon>; idle: ReadonlySet<Pokemon>; battle: Battle; renewed: () => ThreatOf }
interface Holder { mine: Pokemon; stats: (keyof BoostsTable)[]; raised: number; lowered: number }
type Races = Map<Pokemon, PairRace>;

type BitesOn = (foe: Pokemon, asked: number) => number;

const bitsOf = (stats: (keyof BoostsTable)[], has: (stat: keyof BoostsTable, bit: number) => boolean): number =>
  stats.reduce((bits, stat, index) => (has(stat, 1 << index) ? bits | 1 << index : bits), 0);

function biteReader({ mine, stats, raised }: Holder, board: Board, { threat, bodies, hits }: RaceReaders, races: Races = new Map()): BitesOn {
  const { foes, removers, idle, battle } = board;
  const raceWith = (foe: Pokemon): PairRace => {
    let race = races.get(foe);
    if (!race) {
      race = pairRace(mine, foe, battle, threat, bodies, hits, idle.has(foe));
      races.set(foe, race);
    }
    return race;
  };
  const shielded = (pair: PairRace) => stats.some(stat => mine.boosts[stat] > 0 && shields(pair, stat));
  let known: Gate | undefined;
  const gate = (): Gate => known ??= frontGate(foes.filter(foe => foe.isActive), removers, raceWith, shielded);
  return (foe, asked) => {
    if (!asked || removers.has(foe) || (!foe.isActive && !gate().bench)) return 0;
    const open = asked & raised && !gate().boosts ? asked & ~raised : asked;
    if (!open) return 0;
    const pair = raceWith(foe);
    return bitsOf(stats, (stat, bit) => !!(open & bit) && statBites(pair, stat, mine.boosts[stat] < 0));
  };
}

function bitesOnFoes(holder: Holder, board: Board, readers: RaceReaders, asked: number[]): number[] {
  const { foes } = board;
  const { raised } = holder;
  const races: Races = new Map();
  const read = biteReader(holder, board, readers, races);
  const now = foes.map((foe, index) => read(foe, asked[index]));
  const open = now.map((bites, index) => asked[index] & (bites ^ raised));
  const weak = foes.filter((foe, index) => (open[index] || foe.isActive) && weakened(foe));
  if (weak.length === 0 || !open.some(Boolean)) return now;
  for (const foe of weak) races.delete(foe);
  const healed = askHealed(weak, true, readers, board.renewed, cured => {
    const again = biteReader(holder, board, cured, races);
    return foes.map((foe, index) => again(foe, open[index]));
  });
  return now.map((bites, index) => (bites & ~open[index]) | healed[index]);
}

// Of the reading as it stands and the healed one, the one that favors the weakened side less counts.
function weakReader(holder: Holder, board: Board, readers: RaceReaders): number[] {
  const { mine, raised, lowered } = holder;
  let bites = bitesOnFoes(holder, board, readers, board.foes.map(() => raised | lowered));
  if (!weakened(mine)) return bites;
  const healed = (asked: number[], drops: true | keyof BoostsTable) =>
    askHealed([mine], drops, readers, board.renewed, cured => bitesOnFoes(holder, board, cured, asked));
  if (bites.some(bits => bits & raised)) {
    const kept = healed(bites.map(bits => bits & raised), true);
    bites = bites.map((bits, index) => bits & (kept[index] | lowered));
  }
  holder.stats.forEach((stat, at) => {
    const bit = lowered & 1 << at;
    if (!bit || bites.every(bits => bits & bit) || !(ails(mine) || weakenedBeside(mine, stat))) return;
    const added = healed(bites.map(bits => bit & ~bits), stat);
    bites = bites.map((bits, index) => bits | added[index]);
  });
  return bites;
}

const weakenedBeside = ({ boosts: { atk, def, spa, spd } }: Pokemon, stat: keyof BoostsTable): boolean =>
  (atk < 0 && stat !== 'atk') || (def < 0 && stat !== 'def') || (spa < 0 && stat !== 'spa') || (spd < 0 && stat !== 'spd');

function holderBites(mine: Pokemon, board: Board, readers: RaceReaders): number {
  const { foes, battle } = board;
  const stats = stagedStats(mine).filter(stat => stageStands(battle, mine, mine.boosts[stat]));
  if (stats.length === 0) return 0;
  const holder: Holder = { mine, stats, raised: bitsOf(stats, stat => mine.boosts[stat] > 0), lowered: bitsOf(stats, stat => mine.boosts[stat] < 0) };
  const weak = weakened(mine) || foes.some(weakened) ? weakReader(holder, board, readers) : null;
  const bitesOn = biteReader(holder, board, readers);
  let value = 0;
  foes.forEach((foe, index) => {
    const bites = weak ? weak[index] : bitesOn(foe, holder.raised | holder.lowered);
    stats.forEach((stat, at) => { if (bites & 1 << at) value += stageValue(mine, stat, mine.boosts[stat]); });
  });
  return value;
}

/** `idle` names the bodies that never act (idleHolders in boost-race.ts): such a foe hits with no raised attack. */
export function boostBiteValue(
  side: Side, sideIndex: 0 | 1, battle: Battle, threat: ThreatOf, residuals: Residuals = residualReader(battle),
  hits: HitReader = hitReader(battle), idle: ReadonlySet<Pokemon> = idleHolders(battle, threat), cache?: MatchupCache,
): number {
  const actives = side.active.filter((mon): mon is Pokemon => !!mon && !mon.fainted && Object.values(mon.boosts).some(Boolean));
  if (actives.length === 0) return 0;
  const foes = livingMons(battle, 1 - sideIndex);
  if (foes.length === 0) return 0;
  const benched = livingOf(side).some(mon => !mon.isActive);
  const twin = removalFormat(battle);
  const removers = new Set(foes.filter(foe => usableSlots(foe).some(slot => removesStages(twin, slot.id, benched))));
  const board: Board = { foes, removers, idle, battle, renewed: () => threatGetter(battle, cache, new DamageContext(battle)) };
  const readers: RaceReaders = { threat, bodies: raceBodies(battle, residuals), hits };
  let value = 0;
  for (const mine of actives) value += holderBites(mine, board, readers);
  return value / foes.length;
}
