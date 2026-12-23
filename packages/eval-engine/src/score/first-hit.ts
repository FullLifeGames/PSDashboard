import type { ActiveMove, Battle, ID, Pokemon } from '@pkmn/sim';
import { callHandler, categoryAtUse, only, picksItsCategory } from '../sim-ask/index.ts';
import { DamageContext, type Body, type FirstAnswer, type Pair } from './damage-context.ts';
import type { Handler } from './damage-hooks.ts';
import { modifiersOf, pairId, Question } from './damage-modifiers.ts';
import { hitsSeveral } from './damage-step.ts';
import { hitsFactor, landedOrCatalog, type Landed } from './move-facts.ts';
import { defenseStat, liveTypes, type ThreatGetter } from './threat.ts';

type DexMove = ReturnType<Battle['dex']['moves']['get']>;

/** The first use of a move: its share of a steady hit, the HP a guard leaves, the HP a broken shield costs. */
export interface FirstHit {
  share: number;
  leaves: number;
  toll: number;
}

const MAX_KEPT = 50_000;
const FULL = 100;
const HURT = 50;

interface Entry { id: string; flags?: { breakable?: 1 }; onDamage?: Handler; onTryHit?: Handler; onUpdate?: Handler; onStart?: Handler; onSourceModifyDamage?: Handler; onSourceTryPrimaryHit?: Handler; onPrepareHit?: Handler; onFoeTryEatItem?: Handler | boolean }

const abilityOf = ({ mon, abilityMuted }: Body): Entry | null => (mon.ability && !abilityMuted ? mon.battle.dex.abilities.getByID(mon.ability) as unknown as Entry : null);
const itemOf = ({ mon, itemMuted }: Body): Entry | null => (mon.item && !itemMuted ? mon.battle.dex.items.getByID(mon.item) as unknown as Entry : null);
const calls = (entry: Entry, name: keyof Entry): boolean => typeof entry[name] === 'function';

// Tera Shell: the simulator reads it in runEffectiveness, outside every handler.
function fullHpShift(body: Body, move: object, silenced: boolean): number {
  const { mon } = body;
  const relayed = (at: number) => (...args: unknown[]) => args[at];
  const battle = { dex: mon.battle.dex, singleEvent: relayed(6), runEvent: relayed(4), suppressingAbility: () => silenced, add: () => undefined };
  const modAt = (hp: number) => mon.runEffectiveness.call({
    battle, hp, maxhp: FULL, species: mon.species, terastallized: mon.terastallized, abilityState: {}, getTypes: () => liveTypes(mon),
    hasAbility: (name: string) => abilityOf(body) !== null && mon.battle.dex.abilities.get(name).id === mon.ability, runImmunity: () => true,
  } as unknown as Pokemon, move as ActiveMove);
  return modAt(FULL) - modAt(HURT);
}

const guards = (entry: Entry | null): boolean => !!entry && (calls(entry, 'onDamage') || calls(entry, 'onTryHit'));
const cuts = (entry: Entry | null): boolean => !!entry && calls(entry, 'onSourceModifyDamage');

const NEUTRAL = { id: '', type: '???', flags: {}, effectType: 'Move' };
const bySpecies = new WeakMap<object, Map<string, { shield: boolean; shifts: boolean }>>();

function shieldsOf(body: Body): { shield: boolean; shifts: boolean } {
  const { mon } = body;
  let known = bySpecies.get(mon.battle.dex);
  if (!known) bySpecies.set(mon.battle.dex, known = new Map());
  const key = `${mon.species.id}|${body.abilityMuted ? '' : mon.ability}|${body.itemMuted ? '' : mon.item}|${mon.transformed}`;
  let answer = known.get(key);
  if (!answer) {
    const hits = ['Physical', 'Special'].map(category => ({ ...NEUTRAL, category }) as unknown as ActiveMove);
    const entries = [abilityOf(body), itemOf(body)].filter(guards);
    answer = { shield: entries.some(entry => hits.some(hit => guardIn(entry!, body, hit, true) !== null)), shifts: fullHpShift(body, hits[0], false) !== 0 };
    known.set(key, answer);
  }
  return answer;
}

function meetsFirst(foe: Body): boolean {
  const { shield, shifts } = shieldsOf(foe);
  return shield || shifts || cuts(abilityOf(foe)) || cuts(itemOf(foe));
}

function mayDiffer(user: Body, foe: Body): boolean {
  user.raisesFirst ??= !!itemOf(user) && calls(itemOf(user)!, 'onSourceTryPrimaryHit');
  return user.raisesFirst || (foe.meetsFirst ??= meetsFirst(foe));
}

interface Guarding { id: string; blocks: boolean; stands: (hp: number) => boolean; toll: () => number }

// Focus Band's tenth is a chance, no guard. Generation 4's sash stands as a volatile for every hit of the move.
function guardIn(entry: Entry, foe: Body, move: ActiveMove, full: boolean): Guarding | null {
  const { mon } = foe;
  const { dex, gen } = mon.battle;
  const hpNow = full ? FULL : HURT;
  let raised: ID | null = null;
  const target = (hp: number) => only({
    hp, maxhp: FULL, species: mon.species, transformed: mon.transformed, useItem: () => true, addVolatile: (id: ID) => { raised = id; },
  });
  if (calls(entry, 'onTryHit')) callHandler(entry.onTryHit!, only({}), [target(hpNow), only({}), move]);
  const { onDamage } = raised ? dex.conditions.getByID(raised) as unknown as Entry : entry;
  if (typeof onDamage !== 'function') return null;
  const effectState = {};
  const source = only({ volatiles: { [move.id]: {} } });
  const answer = (hp: number): number | null => {
    const { ok, value } = { value: undefined, ...callHandler(onDamage, only({ effectState, gen, randomChance: () => false }), [FULL * FULL, target(hp), source, move]) };
    return ok && typeof value === 'number' && value < hp ? value : null;
  };
  const left = answer(hpNow);
  if (left === null) return null;
  const toll = () => {
    let taken = 0;
    const self = only({ effectState, effect: entry, dex, damage: (amount: number) => { taken += amount; } });
    if (calls(entry, 'onUpdate')) callHandler(entry.onUpdate!, self, [only({ species: mon.species, baseMaxhp: 1, formeChange: () => undefined })]);
    return taken;
  };
  return { id: entry.id, blocks: left === 0, stands: hp => answer(hp) !== null, toll };
}

function guardOf(foe: Body, question: Question, full: boolean): Guarding | null {
  const ability = abilityOf(foe);
  let found: Guarding | null = null;
  for (const entry of [question.silences(ability, foe) ? null : ability, itemOf(foe)]) {
    if (!guards(entry)) continue;
    const guard = guardIn(entry!, foe, question.active, full);
    if (guard?.blocks) return guard;
    found ??= guard;
  }
  return found;
}

function gemOf(user: Body, move: ActiveMove): ID | null {
  const spent = itemOf(user);
  if (!spent || !calls(spent, 'onSourceTryPrimaryHit')) return null;
  let raised: ID | null = null;
  callHandler(spent.onSourceTryPrimaryHit!, only({}), [only({}), only({ useItem: () => true, addVolatile: (id: ID) => { raised = id; } }), move]);
  return raised;
}

function mayEat(context: DamageContext, user: Body): boolean {
  return [user, ...context.beside(user)].every(body => {
    const ability = abilityOf(body);
    if (!ability || ability.onFoeTryEatItem === undefined) return true;
    if (typeof ability.onFoeTryEatItem !== 'function') return !!ability.onFoeTryEatItem;
    const effectState = body.mon.isActive ? body.mon.abilityState : {};
    if (!body.mon.isActive && calls(ability, 'onStart')) callHandler(ability.onStart!, only({ effectState }), [only({})]);
    const answer = callHandler(ability.onFoeTryEatItem, only({ effectState }), []);
    return !answer.ok || !!answer.value;
  });
}

function strikesAgain(user: Body, move: ActiveMove, spreadHit: boolean): boolean {
  const ability = abilityOf(user);
  if (!ability || !calls(ability, 'onPrepareHit')) return false;
  const copy = Object.assign(Object.create(move) as ActiveMove, { spreadHit });
  callHandler(ability.onPrepareHit!, only({}), [only({}), only({}), copy]);
  return Number(copy.multihit) > 1;
}

interface Asked { context: DamageContext; pair: Pair; move: DexMove; use: Landed; full: boolean; eats: boolean; hits: number; spread: boolean }

function shareOf({ context, pair, move, use, full, eats, hits }: Asked, active: ActiveMove, silenced: boolean, blocks: boolean): number {
  if (!use.basePower) return blocks ? 0 : 1;
  const { foe: { mon } } = pair;
  const { gen, dex } = context.battle;
  const typeMod = dex.getEffectiveness(use.type, liveTypes(mon)) + (use.type === 'Stellar' && mon.terastallized ? 1 : 0);
  const shift = full && shieldsOf(pair.foe).shifts ? fullHpShift(pair.foe, active, silenced) : 0;
  const gem = gemOf(pair.user, active);
  const asked = (question: Question, at: number): number => {
    const { power, stat, early, late } = modifiersOf(question.about(move, use, at), gen, use, defenseStat(move, use.category === 'Physical'));
    return power * stat * early * late * 2 ** (at - typeMod);
  };
  const steady = asked(new Question(context, pair), typeMod);
  if (!steady) return 1;
  const raised = gem ? context.withVolatile(pair, gem) : pair;
  const first = blocks ? 0 : asked(new Question(context, raised, { full, eats }), typeMod + shift);
  const later = hits > 1 ? asked(new Question(context, raised), typeMod + shift) : 0;
  return (first / hits + later * (1 - 1 / hits)) / steady;
}

function askFirst(asked: Asked): FirstAnswer | null {
  const { context, pair, move, use, full, hits, spread } = asked;
  const question = new Question(context, pair).about(move, use, 0);
  const guard = guardOf(pair.foe, question, full);
  const again = hits > 1 || strikesAgain(pair.user, question.active, spread);
  const told = shareOf(asked, question.active, question.silences(abilityOf(pair.foe), pair.foe), !!guard?.blocks);
  const share = Math.abs(told - 1) < 1e-9 ? 1 : told;
  const stands = !!guard && !guard.blocks && (!again || guard.stands(1));
  const toll = guard?.blocks ? guard.toll() : 0;
  return share === 1 && !stands && !toll ? null : { share, guards: stands, toll };
}

const kept = new WeakMap<object, Map<string, FirstAnswer | null>>();

function keptFirst(asked: Asked): FirstAnswer | null {
  const { context, pair, move, use, full, eats, hits, spread } = asked;
  const { hooks } = context;
  let answers = kept.get(hooks);
  if (!answers) kept.set(hooks, answers = new Map());
  const body = ({ mon, abilityMuted, itemMuted }: Body) => `${abilityMuted}/${itemMuted}/${mon.transformed}`;
  const key = `${pairId(pair)}|${body(pair.user)}|${body(pair.foe)}|${full}|${eats}|${hits}|${spread}` +
    `|${move.id}/${use.type}/${use.category}/${use.basePower}/${use.powerMult ?? 1}`;
  let known = answers.get(key);
  if (known === undefined) {
    const { version } = hooks;
    known = askFirst(asked);
    if (answers.size >= MAX_KEPT) answers.clear();
    if (hooks.version === version) answers.set(key, known);
  }
  return known;
}

/** The first use of the move as its target meets it at the HP fraction `hp`; undefined where it is a hit like any. */
export function firstHit(context: DamageContext, attacker: Pokemon, defender: Pokemon, moveId: string, hp: number): FirstHit | undefined {
  if (!mayDiffer(context.body(attacker), context.body(defender))) return undefined;
  const pair = context.pair(attacker, defender);
  const full = hp >= 1;
  const name = `${moveId}|${full}`;
  let answer = pair.firsts?.get(name);
  if (answer === undefined) {
    const { battle } = context;
    const move = battle.dex.moves.getByID(moveId as ID);
    const use = landedOrCatalog(attacker, defender, move, battle);
    const berry = itemOf(pair.foe);
    answer = keptFirst({
      context, pair, move, use, full, eats: cuts(berry) && mayEat(context, pair.user),
      hits: move.multihit && use.basePower ? hitsFactor(attacker, defender, move, use.basePower, battle) : 1,
      spread: hitsSeveral(context, attacker, defender, move),
    });
    (pair.firsts ??= new Map()).set(name, answer);
  }
  return answer ? { share: answer.share, leaves: answer.guards ? 1 / defender.maxhp : 0, toll: answer.toll } : undefined;
}

export function firstOf(threat: ThreatGetter, attacker: Pokemon, defender: Pokemon, hp: number, bestMove: () => string | null): FirstHit | undefined {
  if (hp <= 0) return undefined;
  const context = threat.reading ?? new DamageContext(attacker.battle);
  if (!mayDiffer(context.body(attacker), context.body(defender))) return undefined;
  const move = bestMove();
  return move ? firstHit(context, attacker, defender, move, hp) : undefined;
}

export function firstBlow(frac: number, hp: number, first: FirstHit | undefined): number {
  if (!first || frac <= 0) return frac;
  const blow = frac * first.share + first.toll;
  return first.leaves && blow >= hp ? hp - first.leaves : blow;
}

/** The id of the ability or item that keeps one hit of the move from finishing its target now, null without one. */
export function standingGuard(battle: Battle, attacker: Pokemon, defender: Pokemon, move: DexMove | ActiveMove): string | null {
  const { dex } = battle;
  if (move.category === 'Status') return null;
  const held = [dex.abilities.getByID(defender.ability), dex.items.getByID(defender.item)] as unknown as Entry[];
  if (!held.some(guards)) return null;
  const context = new DamageContext(battle);
  const pair = context.pair(attacker, defender);
  const category = move !== battle.activeMove && picksItsCategory(dex, move.id) ? categoryAtUse(battle, attacker, defender, move.id) as DexMove['category'] : move.category;
  const question = new Question(context, pair).about(move as DexMove, { type: move.type, category, basePower: move.basePower }, 0);
  return guardOf(pair.foe, question, defender.hp >= defender.maxhp)?.id ?? null;
}
