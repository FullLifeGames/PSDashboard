import { toId } from '../ids.ts';
import type { RevealedPokemonInfo } from '../types.ts';

// oracle: packages/replay-core/test/click-evidence-sweep.spec.ts
// eslint-disable-next-line names/no-new-dex-name -- pokemon.js reads the ability by name in ignoringItem, no handler
export const KLUTZ = 'klutz';

/** The rule-outs with further items barred, whatever the ability. */
export function withItemsBarred({ ruledOut }: RevealedPokemonInfo, items: readonly string[]): NonNullable<RevealedPokemonInfo['ruledOut']> {
  const open = ruledOut?.unlessKlutz?.filter(id => !items.includes(id));
  return { abilities: ruledOut?.abilities ?? [], items: [...(ruledOut?.items ?? []), ...items], ...(open?.length ? { unlessKlutz: open } : {}) };
}

/** Builds a set twice at most: the items a Klutz body may hold come back only when the set then has Klutz. */
export function settleKlutzItems<T>(info: RevealedPokemonInfo, build: (info: RevealedPokemonInfo) => T, abilityOf: (built: T) => string): T {
  const { unlessKlutz, abilities = [], items = [] } = info.ruledOut ?? {};
  if (!unlessKlutz?.length) return build(info);
  const freed = build({ ...info, ruledOut: { abilities, items: items.filter(id => !unlessKlutz.includes(id)) } });
  return toId(abilityOf(freed)) === KLUTZ ? freed : build(info);
}
