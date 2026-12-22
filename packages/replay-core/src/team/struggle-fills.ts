import { toId } from '../ids.ts';
import type { RulesDex } from '../rules-dex.ts';
import type { MoveCandidate } from '../set-coherence.ts';
import { blockedMoves } from '../sim-ask/blocked-moves.ts';
import type { RevealedPokemonInfo } from '../types.ts';

/** Whether a set with this item and move can struggle as logged: an item that locks explains it with any moves. */
export function fitsStruggles(dex: RulesDex, info: RevealedPokemonInfo, item: string): (moveName: string) => boolean {
  const blocks = (info.struggles ?? []).filter(reading => !reading.lockOnly && !reading.locks.includes(toId(item)))
    .flatMap(reading => blockedMoves(dex, reading.scene) ?? []);
  return moveName => blocks.every(blocked => blocked.has(dex.moves.get(moveName).id));
}

/** The pool without the guesses that would have left the body a move to click. */
export function strugglingPool(dex: RulesDex, info: RevealedPokemonInfo, item: string, pool: MoveCandidate[]): MoveCandidate[] {
  const fits = fitsStruggles(dex, info, item);
  return pool.filter(candidate => !candidate.guessed || fits(candidate.name));
}

/** The Choice item of a proven lock when no list offers one: the boost of the locked move, else Speed; '' for none. */
export function lockItemFor(dex: RulesDex, info: RevealedPokemonInfo): string {
  const reading = info.struggles?.find(entry => entry.lockOnly);
  if (!reading?.scene.first) return '';
  const boost = dex.moves.get(reading.scene.first).category === 'Special' ? 'onModifySpA' : 'onModifyAtk';
  const items = reading.locks.filter(id => !info.ruledOut?.items.includes(id)).map(id => dex.items.get(id));
  return (items.find(item => boost in item) ?? items.find(item => 'onModifySpe' in item) ?? items[0])?.name ?? '';
}
