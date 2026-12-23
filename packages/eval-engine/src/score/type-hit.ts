import type { Battle, Pokemon } from '@pkmn/sim';
import { groundedIn, type DamageContext, type Pair } from './damage-context.ts';
import { SPEAKS } from './damage-hooks.ts';
import { pairId, Question } from './damage-modifiers.ts';
import { typesNow } from './grounding.ts';
import type { Landed } from './move-facts.ts';

type DexMove = ReturnType<Battle['dex']['moves']['get']>;

const MAX_PAIRS = 60_000;

function heldOf(context: DamageContext, pair: Pair): Map<string, boolean> {
  const { landings } = context.hooks;
  const { user, foe } = pair;
  const { plain, silenced } = groundedIn(foe);
  const key = `${pairId(pair)}|${user.abilityMuted}|${foe.abilityMuted}${foe.itemMuted}|${plain}${silenced}`;
  let held = landings.get(key);
  if (!held) {
    if (landings.size >= MAX_PAIRS) landings.clear();
    landings.set(key, held = new Map());
  }
  return held;
}

const chartLets = ({ battle: { dex } }: DamageContext, pair: Pair, type: string): boolean =>
  (type === 'Ground' ? groundedIn(pair.foe).plain : dex.getImmunity(type, typesNow(pair.foe.mon) as string[]));

export function hitLands(context: DamageContext, attacker: Pokemon, defender: Pokemon, move: DexMove, use: Landed): boolean {
  const pair = context.pair(attacker, defender);
  if (!(pair.speaks & SPEAKS.type)) {
    if (chartLets(context, pair, use.type)) return true;
    if (!pair.parts[0].modifiers.length && !move.ignoreImmunity && !move.ignoreAbility) return false;
  }
  const held = pair.landings ??= heldOf(context, pair);
  const key = `${move.id}/${use.type}/${use.category}`;
  let known = held.get(key);
  if (known === undefined) {
    const { version } = context.hooks;
    known = ((pair.question ??= new Question(context, pair)) as Question).about(move, use, 0).lands();
    if (context.hooks.version === version) held.set(key, known);
  }
  return known;
}
