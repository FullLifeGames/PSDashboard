import type { Pokemon } from '@pkmn/sim';
import { toId } from '@fulllifegames/replay-core';

export interface Muted { mon: Pokemon; abilityMuted: boolean; itemMuted: boolean }

export const holds = (ids: string | string[], id: string): boolean => (Array.isArray(ids) ? ids.some(name => toId(name) === id) : toId(ids) === id);

/** The types a body is hit and grounded by: the Tera type once clicked (a Stellar Tera keeps the old ones). */
export function typesNow(pokemon: Pokemon): readonly string[] {
  const tera = pokemon.terastallized;
  return tera && tera !== 'Stellar' ? [tera] : pokemon.types;
}

// From Generation 5 the simulator reads a benched body as ability- and itemless: it is asked as entered.
function asEntered<T>(mon: Pokemon, ask: () => T): T {
  if (mon.isActive) return ask();
  mon.isActive = true;
  try {
    return ask();
  } finally {
    mon.isActive = false;
  }
}

export const mutedOf = (mon: Pokemon): Muted =>
  asEntered(mon, () => ({ mon, abilityMuted: !!mon.ignoringAbility(), itemMuted: !!mon.item && !!mon.ignoringItem() }));

// An item that goes with the first hit (Air Balloon's onDamagingHit) holds its body up until then.
export const goesWithHit = ({ item, battle: { dex } }: Pokemon): boolean => !!item && 'onDamagingHit' in dex.items.getByID(item);

/** The simulator's grounding; its own hasType would run the Type event, which only Roost's one turn answers. */
export const isGrounded = ({ mon, abilityMuted, itemMuted }: Muted, { silenced = false, negateImmunity = false, struck = false } = {}): boolean => !!mon.isGrounded.call({
  battle: { gen: mon.battle.gen, field: mon.battle.field, suppressingAbility: () => silenced },
  item: struck && goesWithHit(mon) ? '' : mon.item, volatiles: mon.volatiles, ignoringItem: () => itemMuted,
  hasType: (type: string) => typesNow(mon).includes(type), hasAbility: (ids: string | string[]) => !abilityMuted && holds(ids, mon.ability),
} as unknown as Pokemon, negateImmunity);
