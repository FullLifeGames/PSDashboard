import type { Battle, BoostsTable, ID, Pokemon, Side, StatIDExceptHP } from '@pkmn/sim';
import { stageMultiplier } from '../stat-stages.ts';
import { shiftsPriority } from '../sim-ask/index.ts';
import { DamageContext, groundedIn, type Body } from './damage-context.ts';
import { landingChance } from './move-accuracy.ts';
import { damageModifiers } from './damage-modifiers.ts';
import { averageRoll, damageStep, secondStrike, stepKey } from './damage-step.ts';
import {
  abilityStab, keyedAnswers, landedKey, landedOrCatalog, stagedLanded, stagedPower, traitsOf, type Landed,
} from './move-facts.ts';
import { typeModOf } from './type-hit.ts';
import { readsStages, stageScale } from './stages.ts';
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
  hits?: AxisThreat[];
  /** Ids of the moves behind `physical` and `special`, for the race's hit (score/contact.ts); absent: no hit priced. */
  physicalMove?: string;
  specialMove?: string;
  axes?: AxisThreat[];
}

export interface AxisThreat {
  fraction: number;
  id: string;
  holder: 'attacker' | 'defender';
  offense: StatIDExceptHP;
  defense: StatIDExceptHP;
  staged?: { id: string; basePower: number };
  scale?: [offense: number, defense: number];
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

const readsPair = (battle: Battle, { id }: { id: string }): boolean => {
  const { keyed, offAxis } = traitsOf(battle);
  return keyed.has(id) || offAxis.has(id) || HALVING_MOVES.has(id);
};

function pairKey(
  attacker: Pokemon,
  defender: Pokemon,
  slots: Pokemon['moveSlots'],
  answers: ReadonlyMap<string, Landed> | null,
  context: DamageContext,
): string {
  // Every read of pairThreat and singleMoveFraction needs its key term: each worker of the pool keeps its own cache.
  const { hooks } = context;
  const { user, foe, suffix } = context.pair(attacker, defender);
  const userHalf = user.asUser ??= hooks.shortOf(`${userKey(attacker, slots)}:${user.abilityMuted}`);
  const foeHalf = foe.asFoe ??= hooks.shortOf(foeKey(defender, context) + landingKey(foe));
  // A halving move prices off the defender's current HP: the pair keys on it, or the first position to ask freezes it.
  const own = user.plain ? ''
    : `${slots.some(slot => HALVING_MOVES.has(slot.id)) ? `:${defender.hp}` : ''}${axisKey(context, attacker, defender, slots)}${landedKey(answers)}`;
  return `${attacker.side.id}:${userHalf}>${foeHalf}${own}${stepKey(context, attacker, defender, slots)}${suffix}`;
}

function userKey(attacker: Pokemon, slots: Pokemon['moveSlots']): string {
  const usable = slots.map(slot => slot.id).join(',');
  // A Tera click leaves `types` and sets `terastallized`; a Stellar body spends its boost type by type.
  const stellar = attacker.terastallized === 'Stellar' ? `:${attacker.stellarBoostedTypes.join('/')}` : '';
  const offense = `${attacker.types.join('/')}:${attacker.terastallized ?? ''}${stellar}:${attacker.storedStats.atk}:${attacker.storedStats.spa}`;
  return `${attacker.side.id}:${attacker.name}:${attacker.species.id}:${attacker.level}:${attacker.item}:${attacker.ability}:${lockedMoveId(attacker) ?? ''}:${usable}:${offense}`;
}

function foeKey(defender: Pokemon, context: DamageContext): string {
  const defense = `${defender.types.join('/')}:${defender.terastallized ?? ''}:${context.stat(defender, 'def')}:${context.stat(defender, 'spd')}:${defender.maxhp}`;
  return `${defender.side.id}:${defender.name}:${defender.species.id}:${defender.level}:${defender.item}:${defender.ability}:${defense}`;
}

function landingKey(body: Body): string {
  const { struck, struckSilenced } = groundedIn(body);
  return `:${body.abilityMuted}/${body.itemMuted}/${struck}/${struckSilenced}`;
}

function axisKey(context: DamageContext, attacker: Pokemon, defender: Pokemon, slots: Pokemon['moveSlots']): string {
  const battle = attacker.battle;
  const { offAxis } = traitsOf(battle);
  let key = '';
  for (const slot of slots) {
    if (!offAxis.has(slot.id)) continue;
    const move = battle.dex.moves.getByID(slot.id as ID);
    const offense = move.overrideOffensivePokemon === 'target' ? defender : attacker;
    const defense = move.overrideDefensivePokemon === 'source' ? attacker : defender;
    key += `|${slot.id}=${context.stat(offense, offenseStat(move, true))}/${context.stat(offense, offenseStat(move, false))}` +
      `/${context.stat(defense, defenseStat(move, true))}/${context.stat(defense, defenseStat(move, false))}`;
  }
  return key;
}

type DexMove = ReturnType<Battle['dex']['moves']['get']>;

function fixedDamage({ id, damage }: DexMove, attacker: Pokemon, hp: number): number {
  if (damage) return damage === 'level' ? attacker.level : damage;
  if (HALVING_MOVES.has(id)) return Math.floor(hp / 2);
  if (id !== 'psywave') return 0;
  // mods/gen1 psywave draws 1 to floor(1.5 level) - 1, data/moves.ts around the level.
  return attacker.battle.gen === 1 ? Math.floor(attacker.level * 1.5) / 2 : attacker.level;
}

/** Expected damage of one move as a fraction of the defender's max HP; 0 for status, reactive and immune moves. */
export function singleMoveFraction(attacker: Pokemon, defender: Pokemon, moveId: string, battle: Battle, context = new DamageContext(battle)): number {
  const move = battle.dex.moves.get(moveId);
  if (!move.exists || move.category === 'Status') return 0;
  return landedFraction(attacker, defender, move, landedOrCatalog(attacker, defender, move, battle), context);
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

export function fixedStrikes(context: DamageContext, attacker: Pokemon, defender: Pokemon, move: DexMove): number[] {
  const first = fixedDamage(move, attacker, defender.hp);
  return first && secondStrike(context, attacker, defender, move) ? [first, fixedDamage(move, attacker, defender.hp - first)] : [first];
}

function landedFraction(attacker: Pokemon, defender: Pokemon, move: DexMove, use: Landed, context: DamageContext): number {
  const { battle } = context;
  const typeMod = typeModOf(context, attacker, defender, move, use);
  if (typeMod === null) return 0;
  if (!use.basePower || move.damage || move.damageCallback) return (use.simDamage ?? fixedStrikes(context, attacker, defender, move).reduce((sum, hit) => sum + hit, 0)) / defender.maxhp;
  const stab = stabMultiplier(attacker, defender, move, use.type, battle);
  const physical = use.category === 'Physical';
  const defense = defenseStat(move, physical);
  const atk = context.stat(move.overrideOffensivePokemon === 'target' ? defender : attacker, offenseStat(move, physical));
  const def = context.stat(move.overrideDefensivePokemon === 'source' ? attacker : defender, defense);
  const asked = damageModifiers(context, attacker, defender, move, use, defense, typeMod);
  const step = damageStep(context, attacker, defender, move, use.category);
  const [before, after] = battle.gen < 5 ? [step, 1] : [1, step];
  const level = 2 * attacker.level / 5 + 2;
  const powered = teraFloor(attacker, move, use.type, use.basePower * (use.powerMult ?? 1) * asked.power)
    ? level * 60
    : level * use.basePower * (use.powerMult ?? 1) * asked.power;
  const damage = ((powered * atk / def) * asked.stat * asked.early * before / 50 + 2) * stab * 2 ** typeMod * asked.late * after * (use.landing ?? 1);
  return damage * averageRoll(context, move) / defender.maxhp;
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
  const threat: PairThreat = { physical: 0, special: 0 };
  const traits = traitsOf(battle);
  const scaled = readsStages(context, attacker, defender);
  const raised = shiftsPriority(battle.dex.abilities.getByID(attacker.ability));
  for (const slot of slots) {
    const move = battle.dex.moves.getByID(slot.id as ID);
    if (!move.exists || move.category === 'Status') continue;
    const use = known?.get(move.id) ?? threatUse(attacker, defender, move, battle);
    const hit = hitOf(attacker, defender, move, use, context, scaled);
    if (!hit) continue;
    addMove(threat, use, hit, !!hit.scale || !!hit.staged || traits.offAxis.has(move.id));
    if (raised || mayComeFirst(move)) (threat.priorityHits ??= []).push(hit);
  }
  return threat;
}

const mayComeFirst = (move: DexMove): boolean => move.priority > 0 || shiftsPriority(move);

function addMove(threat: PairThreat, use: Landed, hit: AxisThreat, ownAxis: boolean): void {
  const { fraction, id } = hit;
  (threat.hits ??= []).push(hit);
  if (ownAxis) (threat.axes ??= []).push(hit);
  else if (use.category === 'Physical') {
    if (fraction > threat.physical) { threat.physical = fraction; threat.physicalMove = id; }
  } else if (fraction > threat.special) { threat.special = fraction; threat.specialMove = id; }
}

function hitOf(attacker: Pokemon, defender: Pokemon, move: DexMove, use: Landed, context: DamageContext, scaled: boolean): AxisThreat | null {
  const fraction = landedFraction(attacker, defender, move, use, context);
  if (fraction <= 0) return null;
  const hit = axisThreat(move, use, fraction, traitsOf(context.battle).staged.has(move.id));
  const scale = scaled && stageScale(context, attacker, defender, move, hit.offense, hit.defense);
  if (scale) hit.scale = scale;
  return hit;
}

const threatUse = (attacker: Pokemon, defender: Pokemon, move: DexMove, battle: Battle): Landed =>
  (traitsOf(battle).staged.has(move.id) ? stagedLanded(attacker, defender, move, battle) : landedOrCatalog(attacker, defender, move, battle));

function axisThreat(move: DexMove, use: Landed, fraction: number, staged: boolean): AxisThreat {
  const physical = use.category === 'Physical';
  return {
    fraction, id: move.id,
    holder: move.overrideOffensivePokemon === 'target' ? 'defender' : 'attacker',
    offense: offenseStat(move, physical),
    defense: defenseStat(move, physical),
    ...(staged ? { staged: { id: move.id, basePower: use.basePower } } : {}),
  };
}

export function moveFractionNow(attacker: Pokemon, defender: Pokemon, moveId: string, context: DamageContext): number {
  const now = context.pair(attacker, defender).now ??= new Map<string, number>();
  let fraction = now.get(moveId);
  if (fraction === undefined) now.set(moveId, fraction = fractionNow(attacker, defender, moveId, context));
  return fraction;
}

function fractionNow(attacker: Pokemon, defender: Pokemon, moveId: string, context: DamageContext): number {
  const move = context.battle.dex.moves.getByID(moveId as ID);
  if (!move.exists || move.category === 'Status') return 0;
  const hit = hitOf(attacker, defender, move, threatUse(attacker, defender, move, context.battle), context, readsStages(context, attacker, defender));
  return hit ? axisFraction(hit, attacker, defender) : 0;
}

export type StageOverride = Partial<BoostsTable>;

/** The memoized threat on the CURRENT stages (kept out of the memo key); `attackerBoosts` replaces the attacker's. */
export function boostedFraction(threat: PairThreat, attacker: Pokemon, defender: Pokemon, attackerBoosts?: StageOverride): number {
  const atkStage = attackerBoosts?.atk ?? attacker.boosts.atk;
  const spaStage = attackerBoosts?.spa ?? attacker.boosts.spa;
  const physical = threat.physical * stageMultiplier(atkStage) / stageMultiplier(defender.boosts.def);
  const special = threat.special * stageMultiplier(spaStage) / stageMultiplier(defender.boosts.spd);
  const best = Math.max(physical, special);
  return threat.axes ? Math.max(best, axesFraction(threat.axes, attacker, defender, attackerBoosts)) : best;
}

export interface ExpectedHit { rate: number; move: string | null }

const NO_HIT: ExpectedHit = { rate: 0, move: null };

export function expectedHit(threat: ThreatGetter, attacker: Pokemon, defender: Pokemon): ExpectedHit {
  const context = threat.reading ?? new DamageContext(attacker.battle);
  const pair = context.pair(attacker, defender);
  if (pair.expected) return pair.expected;
  let best = NO_HIT;
  for (const hit of threat(attacker, defender).hits ?? []) {
    const fraction = axisFraction(hit, attacker, defender);
    if (fraction <= best.rate) continue;
    const rate = fraction * landingChance(context, attacker, defender, attacker.battle.dex.moves.getByID(hit.id as ID));
    if (rate > best.rate) best = { rate, move: hit.id };
  }
  return pair.expected = best;
}

function axesFraction(axes: AxisThreat[], attacker: Pokemon, defender: Pokemon, attackerBoosts?: StageOverride): number {
  let best = 0;
  for (const axis of axes) best = Math.max(best, axisFraction(axis, attacker, defender, attackerBoosts));
  return best;
}

const UNSCALED: [number, number] = [1, 1];
const clamped = (stage: number): number => Math.max(-6, Math.min(6, stage));

export function axisFraction(axis: AxisThreat, attacker: Pokemon, defender: Pokemon, attackerBoosts?: StageOverride): number {
  const offenseStage = axis.holder === 'attacker'
    ? attackerBoosts?.[axis.offense] ?? attacker.boosts[axis.offense]
    : defender.boosts[axis.offense];
  const [offense, defense] = axis.scale ?? UNSCALED;
  const value = axis.fraction * stageMultiplier(clamped(offenseStage * offense)) / stageMultiplier(clamped(defender.boosts[axis.defense] * defense));
  if (!axis.staged) return value;
  return value * stagedPower(attacker, defender, axis.staged.id, attackerBoosts) / axis.staged.basePower;
}

/** The id of the move boostedFraction reads; null when the threat carries none. */
export function bestMoveId(threat: PairThreat, attacker: Pokemon, defender: Pokemon, attackerBoosts?: StageOverride): string | null {
  const atkStage = attackerBoosts?.atk ?? attacker.boosts.atk;
  const spaStage = attackerBoosts?.spa ?? attacker.boosts.spa;
  let best = 0;
  let id: string | null = null;
  const take = (value: number, move: string | undefined): void => {
    if (value > best) [best, id] = [value, move ?? null];
  };
  take(threat.physical * stageMultiplier(atkStage) / stageMultiplier(defender.boosts.def), threat.physicalMove);
  take(threat.special * stageMultiplier(spaStage) / stageMultiplier(defender.boosts.spd), threat.specialMove);
  for (const axis of threat.axes ?? []) take(axisFraction(axis, attacker, defender, attackerBoosts), axis.id);
  return id;
}

export interface ThreatGetter { (attacker: Pokemon, defender: Pokemon): PairThreat; readonly reading?: DamageContext }

/** Memoizing accessor over one search's MatchupCache; with a `reading` the board must stand still while it lives. */
export function threatGetter(battle: Battle, cache?: MatchupCache, reading?: DamageContext): ThreatGetter {
  const look = (attacker: Pokemon, defender: Pokemon, context: DamageContext): PairThreat => {
    const user = context.body(attacker);
    const slots = user.slots ??= usableSlots(attacker);
    if (!cache) return pairThreat(attacker, defender, battle, null, slots, context);
    user.plain ??= !slots.some(slot => readsPair(battle, slot));
    const answers = user.plain ? null : keyedAnswers(attacker, defender, slots, battle);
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
