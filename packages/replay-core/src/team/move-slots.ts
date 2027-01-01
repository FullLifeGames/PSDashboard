import type { RulesDex } from '../rules-dex.ts';
import type { SetAssumption } from '../smogon/sets-lookup.ts';
import type { UsageProbability } from '../smogon/stats-types.ts';
import { toId } from '../ids.ts';

/** The key a move fills a slot with: every typed Hidden Power answers a typeless one (logs before gen 8 show none). */
export function slotMoveKey(dex: RulesDex, name: string): string {
  const move = dex.moves.get(name);
  const id = move.exists ? move.id as string : toId(name);
  return id.startsWith('hiddenpower') ? 'hiddenpower' : id;
}

const slotKeys = (dex: RulesDex, move: SetAssumption) => new Set((move.options ?? [move.value]).map(option => slotMoveKey(dex, option)));

/** The slots the revealed moves fill: one move per slot, as many slots as the moves can fill (a maximum matching). */
export function filledSlots(dex: RulesDex, moves: SetAssumption[], revealedKeys: Iterable<string>): Set<number> {
  const keys = moves.map(move => slotKeys(dex, move));
  const order = keys.map((_, index) => index).sort((a, b) => keys[a].size - keys[b].size);
  const holder = new Map<number, string>();
  const place = (key: string, tried: Set<number>): boolean => {
    for (const slot of order) {
      if (!keys[slot].has(key) || tried.has(slot)) continue;
      tried.add(slot);
      const previous = holder.get(slot);
      if (previous === undefined || place(previous, tried)) {
        holder.set(slot, key);
        return true;
      }
    }
    return false;
  };
  for (const key of new Set(revealedKeys)) place(key, new Set());
  return new Set(holder.keys());
}

function keyShares(dex: RulesDex, usage: readonly UsageProbability[]): Map<string, number> {
  const shares = new Map<string, number>();
  for (const move of usage) {
    const key = slotMoveKey(dex, move.value);
    shares.set(key, (shares.get(key) ?? 0) + move.probability);
  }
  return shares;
}

function openOptions(
  dex: RulesDex, moves: SetAssumption[], revealedKeys: ReadonlySet<string>, usage: readonly UsageProbability[],
  clashes: (name: string) => boolean,
): Map<number, string[]> {
  const open = new Map<number, string[]>();
  if (!moves.some(move => (move.options?.length ?? 0) > 1)) return open;
  const filled = filledSlots(dex, moves, revealedKeys);
  const shares = keyShares(dex, usage);
  const share = (name: string) => shares.get(slotMoveKey(dex, name)) ?? 0;
  const taken = new Set(moves.filter(move => (move.options?.length ?? 0) <= 1).map(move => slotMoveKey(dex, move.value)));
  moves.forEach((move, index) => {
    if ((move.options?.length ?? 0) <= 1 || filled.has(index)) return;
    const behind = (name: string) => Number(usage.length > 0 && name !== move.value && clashes(name));
    const ranked = move.options!.filter(option => !revealedKeys.has(slotMoveKey(dex, option)))
      .sort((a, b) => behind(a) - behind(b) || share(b) - share(a));
    const head = usage.length > 0 ? ranked.find(option => !taken.has(slotMoveKey(dex, option))) : undefined;
    if (head) {
      ranked.splice(ranked.indexOf(head), 1);
      ranked.unshift(head);
      taken.add(slotMoveKey(dex, head));
    }
    open.set(index, ranked);
  });
  return open;
}

/** The set's slots in place, each open one holding the option the species plays most. */
export function playedOptions(
  dex: RulesDex, moves: SetAssumption[], revealedKeys: ReadonlySet<string>, usage: readonly UsageProbability[],
  clashes: (name: string) => boolean = () => false,
): SetAssumption[] {
  const open = openOptions(dex, moves, revealedKeys, usage, clashes);
  return moves.map((move, index) => {
    const value = open.get(index)?.[0];
    return value === undefined ? move : { ...move, value };
  });
}

/** The build's offer order: fixed moves, each open slot's most played unseen option (`usage`), then their others. */
export function slotOrderedMoves(
  dex: RulesDex, moves: SetAssumption[], revealedKeys: ReadonlySet<string>, usage: readonly UsageProbability[] = [],
  clashes: (name: string) => boolean = () => false,
): SetAssumption[] {
  if (!moves.some(move => (move.options?.length ?? 0) > 1)) return moves;
  const open = openOptions(dex, moves, revealedKeys, usage, clashes);
  const fixed = moves.filter(move => (move.options?.length ?? 0) <= 1);
  const slots = [...open].map(([index, options]) => options.map(value => ({ value, sourceDetail: moves[index].sourceDetail })));
  return [...fixed, ...slots.map(options => options[0]), ...slots.flatMap(options => options.slice(1))]
    .filter((move): move is SetAssumption => move !== undefined);
}
