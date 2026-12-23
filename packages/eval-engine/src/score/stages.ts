import type { Battle, BoostsTable, Pokemon, StatIDExceptHP } from '@pkmn/sim';
import type { DamageContext } from './damage-context.ts';
import { SPEAKS, type StageFactors } from './damage-hooks.ts';
import { pairId, Question } from './damage-modifiers.ts';

type DexMove = ReturnType<Battle['dex']['moves']['get']>;

const ONE: Readonly<BoostsTable> = { atk: 1, def: 1, spa: 1, spd: 1, spe: 1, accuracy: 1, evasion: 1 };
const MAX_PAIRS = 60_000;
const PLAIN = { id: '', type: '???', category: 'Physical', basePower: 0, flags: {} } as unknown as DexMove;

export const readsStages = (context: DamageContext, attacker: Pokemon, defender: Pokemon): boolean =>
  (context.pair(attacker, defender).speaks & SPEAKS.stages) !== 0;

function questionOf(context: DamageContext, attacker: Pokemon, defender: Pokemon, move: DexMove): Question {
  const pair = context.pair(attacker, defender);
  return ((pair.question ??= new Question(context, pair)) as Question).about(move, move, 0);
}

// Every damaging move of a user reads the same stages but the ones that ignore abilities themselves.
function factorsOf(context: DamageContext, attacker: Pokemon, defender: Pokemon, move: DexMove): StageFactors | null {
  if (!readsStages(context, attacker, defender)) return null;
  const { stageFactors } = context.hooks;
  const key = `${pairId(context.pair(attacker, defender))}|${!!move.ignoreAbility}`;
  let known = stageFactors.get(key);
  if (!known) {
    const question = questionOf(context, attacker, defender, move);
    if (stageFactors.size >= MAX_PAIRS) stageFactors.clear();
    stageFactors.set(key, known = { user: question.stages('user', ONE), foe: question.stages('foe', ONE) });
  }
  return known;
}

export function stageScale(
  context: DamageContext, attacker: Pokemon, defender: Pokemon, move: DexMove, offense: StatIDExceptHP, defense: StatIDExceptHP,
): [offense: number, defense: number] | null {
  const factors = factorsOf(context, attacker, defender, move);
  return factors && [factors.user[offense], factors.foe[defense]];
}

export function stagesInHit(context: DamageContext, attacker: Pokemon, defender: Pokemon, move: DexMove = PLAIN): { user: BoostsTable; foe: BoostsTable } {
  if (!readsStages(context, attacker, defender)) return { user: attacker.boosts, foe: defender.boosts };
  const question = questionOf(context, attacker, defender, move);
  return { user: question.stages('user', attacker.boosts), foe: question.stages('foe', defender.boosts) };
}
