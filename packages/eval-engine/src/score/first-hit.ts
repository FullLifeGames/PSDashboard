import type { ActiveMove, Battle, ID, Pokemon } from '@pkmn/sim';
import { callHandler, categoryAtUse, only, picksItsCategory } from '../sim-ask/index.ts';
import { DamageContext, groundedIn, heldUp, type Body, type FirstAnswer, type Pair } from './damage-context.ts';
import type { Handler } from './damage-hooks.ts';
import { effectivenessOn, modifiersOf, pairId, Question } from './damage-modifiers.ts';
import { secondStrike } from './damage-step.ts';
import { hitsFactor, landedOrCatalog, type Landed } from './move-facts.ts';
import { axisFraction, defenseStat, fixedStrikes, lockedMoveId, moveFractionNow, usableSlots, type AxisThreat, type ThreatGetter } from './threat.ts';
import { typeModOf } from './type-hit.ts';

type DexMove = ReturnType<Battle['dex']['moves']['get']>;

/** The first use of a move: its share of a steady hit, the HP a guard leaves, the HP a broken shield costs. */
export interface FirstHit {
  share: number;
  leaves: number;
  toll: number;
  capped?: true;
  never?: true;
}

const MAX_KEPT = 50_000;
const FULL = 100;
const HURT = 50;

interface Entry { id: string; flags?: { breakable?: 1 }; onDamage?: Handler; onTryHit?: Handler; onUpdate?: Handler; onStart?: Handler; onSourceModifyDamage?: Handler; onSourceTryPrimaryHit?: Handler; onPrepareHit?: Handler; onFoeTryEatItem?: Handler | boolean }

const abilityOf = ({ mon, abilityMuted }: Body): Entry | null => (mon.ability && !abilityMuted ? mon.battle.dex.abilities.getByID(mon.ability) as unknown as Entry : null);
const itemOf = ({ mon, itemMuted }: Body): Entry | null => (mon.item && !itemMuted ? mon.battle.dex.items.getByID(mon.item) as unknown as Entry : null);
const calls = (entry: Entry, name: keyof Entry): boolean => typeof entry[name] === 'function';

const guards = (entry: Entry | null): boolean => !!entry && (calls(entry, 'onDamage') || calls(entry, 'onTryHit'));
const cuts = (entry: Entry | null): boolean => !!entry && calls(entry, 'onSourceModifyDamage');

export function holdsBack(move: object): boolean {
  const { onDamage } = move as Entry;
  if (typeof onDamage !== 'function') return false;
  const answer = { value: undefined, ...callHandler(onDamage, only({}), [FULL * FULL, only({ hp: HURT }), only({}), move]) };
  return answer.ok && typeof answer.value === 'number' && answer.value < HURT;
}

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
    answer = { shield: entries.some(entry => hits.some(hit => guardIn(entry!, body, hit, true) !== null)), shifts: effectivenessOn(body, hits[0], true) !== effectivenessOn(body, hits[0], false) };
    known.set(key, answer);
  }
  return answer;
}

function meetsFirst(foe: Body): boolean {
  const { shield, shifts } = shieldsOf(foe);
  return shield || shifts || cuts(abilityOf(foe)) || cuts(itemOf(foe)) || heldUp(foe);
}

const itsOwn = (user: Body): boolean => (!!itemOf(user) && calls(itemOf(user)!, 'onSourceTryPrimaryHit')) ||
  user.mon.moveSlots.some(slot => holdsBack(user.mon.battle.dex.moves.getByID(slot.id as ID)));

function mayDiffer(user: Body, foe: Body): boolean {
  user.differsFirst ??= itsOwn(user);
  return user.differsFirst || (foe.meetsFirst ??= meetsFirst(foe));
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

function guardOf(foe: Body, move: DexMove | ActiveMove, question: Question, full: boolean): Guarding | null {
  const ability = abilityOf(foe);
  let found: Guarding | null = null;
  for (const entry of [question.silences(ability, foe) ? null : ability, itemOf(foe)]) {
    if (!guards(entry)) continue;
    const guard = guardIn(entry!, foe, question.active, full);
    if (guard?.blocks) return guard;
    found ??= guard;
  }
  return holdsBack(move) ? { id: move.id, blocks: false, stands: () => true, toll: () => 0 } : found;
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

interface Asked { context: DamageContext; pair: Pair; move: DexMove; use: Landed; full: boolean; eats: boolean; hits: number }

function shareOf({ context, pair, move, use, full, eats, hits }: Asked, question: Question, blocks: boolean): number {
  if (!use.basePower) return blocks ? 1 - 1 / hits : 1;
  const { gen } = context.battle;
  const typeMod = typeModOf(context, pair.user.mon, pair.foe.mon, move, use);
  if (typeMod === null) return 1;
  const shift = full && shieldsOf(pair.foe).shifts ? question.typeModAt(true) - typeMod : 0;
  const gem = gemOf(pair.user, question.active);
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

const MISSED: FirstAnswer = { share: 0, guards: false, toll: 0 };

function askFirst(asked: Asked): FirstAnswer | null {
  const { context, pair, move, use, full, hits } = asked;
  const question = new Question(context, pair).about(move, use, 0);
  if (heldUp(pair.foe) && !new Question(context, pair, { full, eats: asked.eats }).about(move, use, 0).lands()) return MISSED;
  const guard = guardOf(pair.foe, move, question, full);
  const again = hits > 1;
  const told = shareOf(asked, question, !!guard?.blocks);
  const share = Math.abs(told - 1) < 1e-9 ? 1 : told;
  const stands = !!guard && !guard.blocks && (!again || guard.stands(1));
  const toll = guard?.blocks ? guard.toll() : 0;
  return share === 1 && !stands && !toll ? null : { share, guards: stands, toll };
}

const kept = new WeakMap<object, Map<string, FirstAnswer | null>>();

function keptFirst(asked: Asked): FirstAnswer | null {
  const { context, pair, move, use, full, eats, hits } = asked;
  const { hooks } = context;
  let answers = kept.get(hooks);
  if (!answers) kept.set(hooks, answers = new Map());
  const body = ({ mon, abilityMuted, itemMuted }: Body) => `${abilityMuted}/${itemMuted}/${mon.transformed}/${mon === pair.foe.mon && heldUp(pair.foe)}/${groundedIn(pair.foe).silenced}`;
  const key = `${pairId(pair)}|${body(pair.user)}|${body(pair.foe)}|${full}|${eats}|${hits}` +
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

function hitsOf(context: DamageContext, attacker: Pokemon, defender: Pokemon, move: DexMove, use: Landed): number {
  if (use.basePower) return hitsFactor(attacker, defender, move, use.basePower, context.battle) + secondStrike(context, attacker, defender, move);
  const [first, second = 0] = fixedStrikes(context, attacker, defender, move);
  return first ? 1 + second / first : 1;
}

/** The first use of the move as its target meets it at the HP fraction `hp`; undefined where it is a hit like any. */
export function firstHit(context: DamageContext, attacker: Pokemon, defender: Pokemon, moveId: string, hp: number): FirstHit | undefined {
  const capped = holdsBack(context.battle.dex.moves.getByID(moveId as ID));
  if (!capped && !mayDiffer(context.body(attacker), context.body(defender))) return undefined;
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
      hits: hitsOf(context, attacker, defender, move, use),
    });
    (pair.firsts ??= new Map()).set(name, answer);
  }
  if (!answer) return undefined;
  const first: FirstHit = { share: answer.share, leaves: answer.guards ? 1 / defender.maxhp : 0, toll: answer.toll };
  if (!capped) return first;
  return { ...first, capped, ...(anyFinishes(context, attacker, defender) ? {} : { never: true as const }) };
}

function anyFinishes(context: DamageContext, attacker: Pokemon, defender: Pokemon): boolean {
  const locked = lockedMoveId(attacker);
  return usableSlots(attacker).some(({ id }) => (!locked || id === locked) &&
    !holdsBack(context.battle.dex.moves.getByID(id as ID)) && moveFractionNow(attacker, defender, id, context) > 0);
}

export function firstOf(threat: ThreatGetter, attacker: Pokemon, defender: Pokemon, hp: number, bestMove: () => string | null): FirstHit | undefined {
  if (hp <= 0) return undefined;
  const context = threat.reading ?? new DamageContext(attacker.battle);
  if (!mayDiffer(context.body(attacker), context.body(defender))) return undefined;
  const move = bestMove();
  const first = move ? firstHit(context, attacker, defender, move, hp) : undefined;
  const hits = () => threat(attacker, defender).hits ?? [];
  const steady = () => hits().find(hit => hit.id === move);
  if (first?.share === 0 && heldUp(context.body(defender))) return insteadOf(context, hits(), steady(), attacker, defender, hp) ?? first;
  if (!first?.capped || first.never) return first;
  return finisherOf(context, hits(), steady(), attacker, defender, hp) ?? first;
}

function finisherOf(context: DamageContext, hits: readonly AxisThreat[], steady: AxisThreat | undefined, attacker: Pokemon, defender: Pokemon, hp: number): FirstHit | undefined {
  const others = hits.filter(hit => !holdsBack(context.battle.dex.moves.getByID(hit.id as ID)));
  const other = insteadOf(context, others, steady, attacker, defender, hp);
  return other && steady && firstBlow(axisFraction(steady, attacker, defender), hp, other) >= hp ? other : undefined;
}

function insteadOf(context: DamageContext, hits: readonly AxisThreat[], steady: AxisThreat | undefined, attacker: Pokemon, defender: Pokemon, hp: number): FirstHit | undefined {
  if (!steady) return undefined;
  let opening: FirstHit | undefined;
  for (const hit of hits) {
    const own = firstHit(context, attacker, defender, hit.id, hp) ?? { share: 1, leaves: 0, toll: 0 };
    const share = own.share * axisFraction(hit, attacker, defender) / axisFraction(steady, attacker, defender);
    if (share > (opening?.share ?? 0)) opening = { ...own, share };
  }
  return opening;
}

export function firstBlow(frac: number, hp: number, first: FirstHit | undefined): number {
  if (!first || frac <= 0) return frac;
  const blow = frac * first.share + first.toll;
  return first.leaves && blow >= hp ? hp - first.leaves : blow;
}

/** The id of the ability, item or move that keeps one hit from finishing its target now, null without one. */
export function standingGuard(battle: Battle, attacker: Pokemon, defender: Pokemon, move: DexMove | ActiveMove): string | null {
  const { dex } = battle;
  if (move.category === 'Status') return null;
  const held = [dex.abilities.getByID(defender.ability), dex.items.getByID(defender.item)] as unknown as Entry[];
  if (!holdsBack(move) && !held.some(guards)) return null;
  const context = new DamageContext(battle);
  const pair = context.pair(attacker, defender);
  const category = move !== battle.activeMove && picksItsCategory(dex, move.id) ? categoryAtUse(battle, attacker, defender, move.id) as DexMove['category'] : move.category;
  const question = new Question(context, pair).about(move as DexMove, { type: move.type, category, basePower: move.basePower }, 0);
  return guardOf(pair.foe, move, question, defender.hp >= defender.maxhp)?.id ?? null;
}
