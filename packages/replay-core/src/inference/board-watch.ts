import { Protocol } from '@pkmn/protocol';
import type { LineContext } from './item-evidence.ts';
import { arg } from './log-line.ts';

export const healthOf = (text: string | undefined) => Protocol.parseHealth((text ?? '') as Protocol.PokemonHPStatus);

export function onEntry({ watch, line, key, opponent }: LineContext) {
  if (!opponent) return;
  watch.slots.set(arg(line, 1).slice(0, 3), key);
  watch.hp.set(key, arg(line, 3));
}

// Full HP inside the residual phase (Grassy Terrain before the Leftovers turn) leaves nothing to heal.
export function onHp({ watch, line, key, opponent }: LineContext) {
  if (!opponent) return;
  watch.hp.set(key, arg(line, 2));
  const health = healthOf(arg(line, 2));
  if (watch.residual?.has(key) && health && health.hp >= health.maxhp) watch.residualSilenced.add(key);
}

export function onSwap({ watch, line, opponent }: LineContext) {
  if (!opponent) return;
  const from = arg(line, 1).slice(0, 3);
  const to = `${from.slice(0, 2)}${'abcd'[Number(arg(line, 2))] ?? ''}`;
  const moved = watch.slots.get(from);
  const other = watch.slots.get(to);
  if (!moved || to === from) return;
  watch.slots.set(to, moved);
  if (other) watch.slots.set(from, other);
  else watch.slots.delete(from);
}
