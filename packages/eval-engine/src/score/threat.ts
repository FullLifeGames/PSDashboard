import type { Battle, BoostsTable, ID, Pokemon, Side, StatIDExceptHP } from '@pkmn/sim';
import { stageMultiplier } from '../stat-stages.ts';
import { shiftsPriority } from '../sim-ask/index.ts';
import { DamageContext } from './damage-context.ts';
import { damageModifiers } from './damage-modifiers.ts';
import { damageStep, stepKey } from './damage-step.ts';
import {
  abilityStab, keyedAnswers, landedKey, landedOrCatalog, stagedLanded, stagedPower, traitsOf, type Landed,
} from './move-facts.ts';
import type { StaticRuleset } from './weights.ts';


export const livingOf = (side: Side): Pokemon[] =>
  side.pokemon.filter(pokemon => !pokemon.fainted && pokemon.hp > 0);
export const livingMons = (battle: Battle, index: number): Pokemon[] => livingOf(battle.sides[index]);

/** HP- and boost-independent threat estimate of one attacker→defender direction. */
export interface PairThreat {
  /** Expected damage of the best physical move as a fraction of the defender's max HP (`special`: the same). */
  physical: number;
  special: number;
  priorityHits?: AxisThreat[];
  physicalAcc?: number;
  specialAcc?: number;
  /** Ids of the moves behind `physical` and `special`, for the race's hit (score/contact.ts); absent: no hit priced. */
  physicalMove?: string;
  specialMove?: string;
  /** Moves that read other stages than their category's (Body Press, Psyshock, Foul Play, boost-set power). */
  axes?: AxisThreat[];
}

export interface AxisThreat {
  fraction: number;
  acc: number;
  id: string;
  holder: 'attacker' | 'defender';
  offense: StatIDExceptHP;
  defense: StatIDExceptHP;
  staged?: { id: string; basePower: number };
}

/** The memo of the boost-independent threat of one search, a function of its key (pairKey). */
export type MatchupCache = Map<string, PairThreat> & {
  /** The rule set whose weight table the static applies; the memo is weight-free, a plain Map reads as 'standard'. */
  readonly ruleset: StaticRuleset;
};

export function createMatchupCache(ruleset: StaticRuleset | undefined): MatchupCache {
  return Object.assign(new Map<string, PairThreat>(), { ruleset: ruleset ?? 'standard' });
}

export function lockedMoveId(pokemon: Pokemon): string | null {
  const locked = pokemon.volatiles['choicelock'] as { move?: string } | undefined;
  return locked?.move ?? null;
}

/** Move slots with PP left to click; PP is read live from the sim state, a slot without a pp field stays usable. */
export function usableSlots(pokemon: Pokemon): Pokemon['moveSlots'] {
  return pokemon.moveSlots.filter(slot => (slot.pp ?? 1) > 0);
}

// oracle: packages/eval-engine/test/halving-moves-oracle.spec.ts
export const HALVING_MOVES: ReadonlySet<string> = new Set(['superfang', 'naturesmadness', 'ruination']);

function pairKey(
  attacker: Pokemon,
  defender: Pokemon,
  slots: Pokemon['moveSlots'],
  answers: ReadonlyMap<string, Landed> | null,
  context: DamageContext,
): string {
  // Every read of pairThreat and singleMoveFraction needs its key term: each worker of the pool keeps its own cache.
  const user = context.half(attacker, 'user', () => userKey(attacker, slots));
  const foe = context.half(defender, 'foe', () => foeKey(defender));
  // A halving move prices off the defender's current HP: the pair keys on it, or the first position to ask freezes it.
  const liveHp = slots.some(slot => HALVING_MOVES.has(slot.id)) ? `:${defender.hp}` : '';
  return `${attacker.side.id}:${user}>${foe}${liveHp}${axisKey(attacker, defender, slots)}${landedKey(answers)}${stepKey(context, attacker, defender, slots)}${context.suffix(attacker, defender)}`;
}

function userKey(attacker: Pokemon, slots: Pokemon['moveSlots']): string {
  const usable = slots.map(slot => slot.id).join(',');
  // A Tera click leaves `types` and sets `terastallized`; a Stellar body spends its boost type by type.
  const stellar = attacker.terastallized === 'Stellar' ? `:${attacker.stellarBoostedTypes.join('/')}` : '';
  const offense = `${attacker.types.join('/')}:${attacker.terastallized ?? ''}${stellar}:${attacker.storedStats.atk}:${attacker.storedStats.spa}`;
  return `${attacker.side.id}:${attacker.name}:${attacker.species.id}:${attacker.level}:${attacker.item}:${attacker.ability}:${lockedMoveId(attacker) ?? ''}:${usable}:${offense}`;
}

function foeKey(defender: Pokemon): string {
  const defense = `${defender.types.join('/')}:${defender.terastallized ?? ''}:${defender.storedStats.def}:${defender.storedStats.spd}:${defender.maxhp}`;
  return `${defender.side.id}:${defender.name}:${defender.species.id}:${defender.level}:${defender.item}:${defender.ability}:${defense}`;
}

function axisKey(attacker: Pokemon, defender: Pokemon, slots: Pokemon['moveSlots']): string {
  const battle = attacker.battle;
  const { offAxis } = traitsOf(battle);
  let key = '';
  for (const slot of slots) {
    if (!offAxis.has(slot.id)) continue;
    const move = battle.dex.moves.getByID(slot.id as ID);
    const offense = (move.overrideOffensivePokemon === 'target' ? defender : attacker).storedStats;
    const defense = (move.overrideDefensivePokemon === 'source' ? attacker : defender).storedStats;
    key += `|${slot.id}=${offense[offenseStat(move, true)]}/${offense[offenseStat(move, false)]}` +
      `/${defense[defenseStat(move, true)]}/${defense[defenseStat(move, false)]}`;
  }
  return key;
}

/** The types a body defends with: the sim's `types` (a Tera click leaves them), not `getTypes()` (Roost, added). */
export function liveTypes(pokemon: Pokemon): string[] {
  const tera = pokemon.terastallized;
  return tera && tera !== 'Stellar' ? [tera] : pokemon.types;
}

const ABILITY_IMMUNITIES: Record<string, string[]> = {
  levitate: ['Ground'],
  flashfire: ['Fire'],
  wellbakedbody: ['Fire'],
  waterabsorb: ['Water'],
  dryskin: ['Water'],
  stormdrain: ['Water'],
  voltabsorb: ['Electric'],
  lightningrod: ['Electric'],
  motordrive: ['Electric'],
  sapsipper: ['Grass'],
  eartheater: ['Ground'],
};

const ABILITY_FLAG_IMMUNITIES: Record<string, 'wind' | 'sound' | 'bullet'> = {
  windrider: 'wind',
  soundproof: 'sound',
  bulletproof: 'bullet',
};

type DexMove = ReturnType<Battle['dex']['moves']['get']>;

// Level moves deal the user's level, halving moves half the target's HP; the reactive family and self-sacrifice stay 0.
function fixedDamage(move: DexMove, attacker: Pokemon, defender: Pokemon): number {
  if (HALVING_MOVES.has(move.id)) return Math.floor(defender.hp / 2);
  switch (move.id) {
    case 'seismictoss':
    case 'nightshade':
    case 'psywave':
      return attacker.level;
    case 'dragonrage':
      return 40;
    case 'sonicboom':
      return 20;
    default:
      return 0;
  }
}

function ignoresImmunity(attacker: Pokemon, type: string): boolean {
  return (attacker.ability === 'scrappy' || attacker.ability === 'mindseye') && (type === 'Normal' || type === 'Fighting');
}

/** Expected damage of one move as a fraction of the defender's max HP; 0 for status, reactive and immune moves. */
export function singleMoveFraction(attacker: Pokemon, defender: Pokemon, moveId: string, battle: Battle, context = new DamageContext(battle)): number {
  const move = battle.dex.moves.get(moveId);
  if (!move.exists || move.category === 'Status') return 0;
  return landedFraction(attacker, defender, move, landedOrCatalog(attacker, defender, move, battle), context);
}

function blanked(attacker: Pokemon, defender: Pokemon, move: DexMove, type: string, defenderTypes: string[], battle: Battle): boolean {
  if ((ABILITY_IMMUNITIES[defender.ability] ?? []).includes(type)) return true;
  const blankedFlag = ABILITY_FLAG_IMMUNITIES[defender.ability];
  if (blankedFlag && move.flags[blankedFlag]) return true;
  return !ignoresImmunity(attacker, type) && !battle.dex.getImmunity(type, defenderTypes);
}

const offenseStat = (move: DexMove, physical: boolean): StatIDExceptHP => move.overrideOffensiveStat ?? (physical ? 'atk' : 'spa');
export const defenseStat = (move: DexMove, physical: boolean): StatIDExceptHP => move.overrideDefensiveStat ?? (physical ? 'def' : 'spd');

// BattleActions#modifyDamage writes the battle, so its STAB rules are mirrored (test/threat.stab-rules.spec.ts).
function stabMultiplier(attacker: Pokemon, defender: Pokemon, move: DexMove, type: string, battle: Battle): number {
  if (type === '???') return 1;
  const tera = attacker.terastallized;
  const oldType = attacker.types.includes(type);
  const stab = oldType || (tera !== 'Stellar' && tera === type) ? 1.5 : 1;
  if (tera === 'Stellar') {
    if (attacker.stellarBoostedTypes.includes(type)) return stab;
    return oldType ? 2 : 4915 / 4096;
  }
  const rule = tera === type && oldType ? 2 : stab;
  return rule > 1 && traitsOf(battle).stabAbilities.has(attacker.ability) ? abilityStab(attacker, defender, move, rule, battle) : rule;
}

// getDamage's 60-power floor for a Tera-type move, mirrored and held by test/threat.stab-rules.spec.ts.
function teraFloor(attacker: Pokemon, move: DexMove, type: string, power: number): boolean {
  const tera = attacker.terastallized;
  if (!tera || power >= 60 || move.priority > 0 || move.multihit) return false;
  if (move.basePowerCallback && (move.basePower === 0 || move.basePower === 150)) return false;
  return tera === 'Stellar' ? !attacker.stellarBoostedTypes.includes(type) : tera === type;
}

function landedFraction(attacker: Pokemon, defender: Pokemon, move: DexMove, use: Landed, context: DamageContext): number {
  const { battle } = context;
  const defenderTypes = liveTypes(defender);
  if (blanked(attacker, defender, move, use.type, defenderTypes, battle)) return 0;
  if (!use.basePower) return (use.simDamage ?? fixedDamage(move, attacker, defender)) / defender.maxhp;
  const typeMod = battle.dex.getEffectiveness(use.type, defenderTypes);
  const typeMult = Math.pow(2, typeMod);
  // A Stellar move hits a terastallized target twice as hard (pokemon.runEffectiveness).
  const stellar = use.type === 'Stellar' && defender.terastallized ? 2 : 1;
  const stab = stabMultiplier(attacker, defender, move, use.type, battle);
  const physical = use.category === 'Physical';
  const defense = defenseStat(move, physical);
  const atk = (move.overrideOffensivePokemon === 'target' ? defender : attacker).storedStats[offenseStat(move, physical)];
  const def = (move.overrideDefensivePokemon === 'source' ? attacker : defender).storedStats[defense];
  const asked = damageModifiers(context, attacker, defender, move, use, defense, stellar > 1 ? typeMod + 1 : typeMod);
  const step = damageStep(context, attacker, defender, move, use.category);
  const [before, after] = battle.gen < 5 ? [step, 1] : [1, step];
  const level = 2 * attacker.level / 5 + 2;
  const powered = teraFloor(attacker, move, use.type, use.basePower * (use.powerMult ?? 1) * asked.power)
    ? level * 60
    : level * use.basePower * (use.powerMult ?? 1) * asked.power;
  const damage = ((powered * atk / def) * asked.stat * asked.early * before / 50 + 2) * stab * typeMult * stellar * asked.late * after * (use.landing ?? 1);
  return damage / defender.maxhp;
}

/** The threat of one direction; threatGetter passes what the memo key already read (`known`, usable slots). */
export function pairThreat(
  attacker: Pokemon,
  defender: Pokemon,
  battle: Battle,
  known?: ReadonlyMap<string, Landed> | null,
  usable: Pokemon['moveSlots'] = usableSlots(attacker),
  context = new DamageContext(battle),
): PairThreat {
  const locked = lockedMoveId(attacker);
  const slots = locked ? usable.filter(slot => slot.id === locked) : usable;
  const threat: PairThreat = { physical: 0, special: 0, physicalAcc: 1, specialAcc: 1 };
  const traits = traitsOf(battle);
  const raised = shiftsPriority(battle.dex.abilities.getByID(attacker.ability));
  for (const slot of slots) {
    const move = battle.dex.moves.getByID(slot.id as ID);
    if (!move.exists || move.category === 'Status') continue;
    const staged = traits.staged.has(move.id);
    const use = known?.get(move.id) ?? threatUse(attacker, defender, move, battle, staged);
    const fraction = landedFraction(attacker, defender, move, use, context);
    if (fraction <= 0) continue;
    addMove(threat, move, use, fraction, staged || traits.offAxis.has(move.id) ? staged : null);
    if (raised || mayComeFirst(move)) (threat.priorityHits ??= []).push(axisThreat(move, use, fraction, accuracyOf(move), staged));
  }
  return threat;
}

const mayComeFirst = (move: DexMove): boolean => move.priority > 0 || shiftsPriority(move);

function addMove(threat: PairThreat, move: DexMove, use: Landed, fraction: number, ownAxis: boolean | null): void {
  const accuracy = accuracyOf(move);
  if (ownAxis !== null) {
    (threat.axes ??= []).push(axisThreat(move, use, fraction, accuracy, ownAxis));
  } else if (use.category === 'Physical') {
    if (fraction > threat.physical) { threat.physical = fraction; threat.physicalAcc = accuracy; threat.physicalMove = move.id; }
  } else if (fraction > threat.special) { threat.special = fraction; threat.specialAcc = accuracy; threat.specialMove = move.id; }
}

const threatUse = (attacker: Pokemon, defender: Pokemon, move: DexMove, battle: Battle, staged: boolean): Landed =>
  (staged ? stagedLanded(attacker, defender, move, battle) : landedOrCatalog(attacker, defender, move, battle));

const accuracyOf = (move: DexMove): number => (move.accuracy === true ? 1 : move.accuracy / 100);

function axisThreat(move: DexMove, use: Landed, fraction: number, acc: number, staged: boolean): AxisThreat {
  const physical = use.category === 'Physical';
  return {
    fraction, acc, id: move.id,
    holder: move.overrideOffensivePokemon === 'target' ? 'defender' : 'attacker',
    offense: offenseStat(move, physical),
    defense: defenseStat(move, physical),
    ...(staged ? { staged: { id: move.id, basePower: use.basePower } } : {}),
  };
}

/** Stages that override the attacker's live ones (a setup move's would-be boosts). */
export type StageOverride = Partial<BoostsTable>;

/** The memoized threat on the CURRENT stages (kept out of the memo key); `attackerBoosts` replaces the attacker's. */
export function boostedFraction(threat: PairThreat, attacker: Pokemon, defender: Pokemon, attackerBoosts?: StageOverride): number {
  const atkStage = attackerBoosts?.atk ?? attacker.boosts.atk;
  const spaStage = attackerBoosts?.spa ?? attacker.boosts.spa;
  const physical = threat.physical * stageMultiplier(atkStage) / stageMultiplier(defender.boosts.def);
  const special = threat.special * stageMultiplier(spaStage) / stageMultiplier(defender.boosts.spd);
  const best = Math.max(physical, special);
  return threat.axes ? Math.max(best, axesFraction(threat.axes, attacker, defender, attackerBoosts, false)) : best;
}

/** boostedFraction with each fraction weighed by its move's accuracy (the narrative race's rate). */
export function expectedFraction(threat: PairThreat, attacker: Pokemon, defender: Pokemon): number {
  const physical = threat.physical * (threat.physicalAcc ?? 1) *
    stageMultiplier(attacker.boosts.atk) / stageMultiplier(defender.boosts.def);
  const special = threat.special * (threat.specialAcc ?? 1) *
    stageMultiplier(attacker.boosts.spa) / stageMultiplier(defender.boosts.spd);
  const best = Math.max(physical, special);
  return threat.axes ? Math.max(best, axesFraction(threat.axes, attacker, defender, undefined, true)) : best;
}

function axesFraction(axes: AxisThreat[], attacker: Pokemon, defender: Pokemon, attackerBoosts: StageOverride | undefined, withAccuracy: boolean): number {
  let best = 0;
  for (const axis of axes) best = Math.max(best, axisFraction(axis, attacker, defender, attackerBoosts, withAccuracy));
  return best;
}

export function axisFraction(axis: AxisThreat, attacker: Pokemon, defender: Pokemon, attackerBoosts: StageOverride | undefined, withAccuracy: boolean): number {
  const offenseStage = axis.holder === 'attacker'
    ? attackerBoosts?.[axis.offense] ?? attacker.boosts[axis.offense]
    : defender.boosts[axis.offense];
  const value = axis.fraction * (withAccuracy ? axis.acc : 1) *
    stageMultiplier(offenseStage) / stageMultiplier(defender.boosts[axis.defense]);
  if (!axis.staged) return value;
  return value * stagedPower(attacker, defender, axis.staged.id, attackerBoosts) / axis.staged.basePower;
}

/** The id of the move boostedFraction reads, with `expected` expectedFraction; null when the threat carries none. */
export function bestMoveId(threat: PairThreat, attacker: Pokemon, defender: Pokemon, attackerBoosts?: StageOverride, expected = false): string | null {
  const atkStage = attackerBoosts?.atk ?? attacker.boosts.atk;
  const spaStage = attackerBoosts?.spa ?? attacker.boosts.spa;
  const landing = (fraction: number, accuracy = 1): number => (expected ? fraction * accuracy : fraction);
  let best = 0;
  let id: string | null = null;
  const take = (value: number, move: string | undefined): void => {
    if (value > best) [best, id] = [value, move ?? null];
  };
  take(landing(threat.physical, threat.physicalAcc) * stageMultiplier(atkStage) / stageMultiplier(defender.boosts.def), threat.physicalMove);
  take(landing(threat.special, threat.specialAcc) * stageMultiplier(spaStage) / stageMultiplier(defender.boosts.spd), threat.specialMove);
  for (const axis of threat.axes ?? []) take(axisFraction(axis, attacker, defender, attackerBoosts, expected), axis.id);
  return id;
}

export interface ThreatGetter { (attacker: Pokemon, defender: Pokemon): PairThreat; readonly reading?: DamageContext }

/** Memoizing accessor over one search's MatchupCache; with a `reading` the board must stand still while it lives. */
export function threatGetter(battle: Battle, cache?: MatchupCache, reading?: DamageContext): ThreatGetter {
  const look = (attacker: Pokemon, defender: Pokemon, context: DamageContext): PairThreat => {
    const slots = usableSlots(attacker);
    if (!cache) return pairThreat(attacker, defender, battle, null, slots, context);
    const answers = keyedAnswers(attacker, defender, slots, battle);
    const { version } = context.hooks;
    const key = pairKey(attacker, defender, slots, answers, context);
    let value = cache.get(key);
    if (value === undefined) {
      value = pairThreat(attacker, defender, battle, answers, slots, context);
      cache.set(context.hooks.version === version ? key : pairKey(attacker, defender, slots, answers, context), value);
    }
    return value;
  };
  const get = (attacker: Pokemon, defender: Pokemon): PairThreat => {
    const context = reading ?? new DamageContext(battle);
    return context.pair(attacker, defender).threat ??= look(attacker, defender, context);
  };
  return Object.assign(get, { reading });
}
