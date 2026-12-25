export type BranchMoveModifier = 'terastallize' | 'mega' | 'zmove' | 'ultra';

export const GIMMICK_WORDS: Record<BranchMoveModifier, string> = {
  terastallize: 'Tera', mega: 'Mega', zmove: 'Z-Move', ultra: 'Ultra Burst',
};

/** A click as the app writes it: the gimmick before its move, then an arrow and the target's name. */
export const clickText = (move: string, modifier?: BranchMoveModifier | null, target?: string | null): string =>
  `${modifier ? `${GIMMICK_WORDS[modifier]} ` : ''}${move}${target ? `→${target}` : ''}`;

/** A target whose Pokemon is not at hand, by its location: positive is a foe slot, negative an ally's. */
export const unnamedTarget = (targetLoc: number): string => (targetLoc > 0 ? `foe ${targetLoc}` : `ally ${-targetLoc}`);
