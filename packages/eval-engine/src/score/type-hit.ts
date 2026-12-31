import type { Battle, Pokemon } from '@pkmn/sim';
import { groundedIn, type DamageContext, type Pair } from './damage-context.ts';
import { SPEAKS } from './damage-hooks.ts';
import { pairId, Question } from './damage-modifiers.ts';
import { typesNow } from './grounding.ts';
import type { Landed } from './move-facts.ts';

type DexMove = ReturnType<Battle['dex']['moves']['get']>;

const MAX_PAIRS = 60_000;

function heldOf(context: DamageContext, pair: Pair): Map<string, number | null> {
  const { typeMods } = context.hooks;
  const { user, foe } = pair;
  const { struck, struckSilenced } = groundedIn(foe);
  const key = `${pairId(pair)}|${user.abilityMuted}|${foe.abilityMuted}${foe.itemMuted}|${struck}${struckSilenced}`;
  let held = typeMods.get(key);
  if (!held) {
    if (typeMods.size >= MAX_PAIRS) typeMods.clear();
    typeMods.set(key, held = new Map());
  }
  return held;
}

function onChart({ battle: { dex } }: DamageContext, { foe }: Pair, type: string): number | null {
  const types = typesNow(foe.mon) as string[];
  if (type === 'Ground' ? !groundedIn(foe).struck : !dex.getImmunity(type, types)) return null;
  return type === 'Stellar' && foe.mon.terastallized ? 1 : dex.getEffectiveness(type, types);
}

const mayLand = (context: DamageContext, pair: Pair, move: DexMove): boolean => context.partsOf(pair)[0].modifiers.length > 0 || !!move.ignoreImmunity || !!move.ignoreAbility;

export function typeModOf(context: DamageContext, attacker: Pokemon, defender: Pokemon, move: DexMove, use: Landed): number | null {
  const pair = context.pair(attacker, defender);
  if (!(pair.speaks & SPEAKS.type) && !(move as { onEffectiveness?: unknown }).onEffectiveness) {
    const plain = onChart(context, pair, use.type);
    if (plain !== null || !mayLand(context, pair, move)) return plain;
  }
  const held = pair.typeMods ??= heldOf(context, pair);
  const key = `${move.id}/${use.type}/${use.category}`;
  let known = held.get(key);
  if (known === undefined) {
    const { version } = context.hooks;
    const question = ((pair.question ??= new Question(context, pair)) as Question).about(move, use, 0);
    known = question.lands() ? question.typeModAt(false) : null;
    if (context.hooks.version === version) held.set(key, known);
  }
  return known;
}
