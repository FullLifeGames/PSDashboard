import type { BattleWatch } from './watch.ts';

interface ConditionLike { id?: string; effectType?: string; durationCallback?: unknown }

/** The condition whose duration the draw at hand sets, or null when no condition is starting. */
export function durationOf(watch: BattleWatch): string | null {
  const { battle, adding } = watch;
  const dex = battle.dex.conditions;
  if (adding && battle.effect === adding.effect && battle.event === adding.event && (dex.get(adding.id) as ConditionLike).durationCallback) return adding.id;
  const effect = battle.effect as ConditionLike | undefined;
  if (battle.event?.id === 'Start' && effect?.id && (effect.effectType === 'Condition' || effect.effectType === 'Status')) return effect.id;
  return null;
}

/** The seed-row word of one condition ("slp turns"). */
export const durationWord = (condition: string): string => `${condition} turns`;

/** What a turn leaves to the seed: one word per distinct duration, plus "unnamed draw" for the rest. */
export function seedWords(turn: { unnamed: number; durations: readonly string[] }): string[] {
  const words = [...new Set(turn.durations)].map(durationWord);
  return turn.unnamed > turn.durations.length ? [...words, 'unnamed draw'] : words;
}
