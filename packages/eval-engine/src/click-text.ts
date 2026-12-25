export type BranchMoveModifier = 'terastallize' | 'mega' | 'zmove' | 'ultra';

export const GIMMICK_WORDS: Record<BranchMoveModifier, string> = {
  terastallize: 'Tera', mega: 'Mega', zmove: 'Z-Move', ultra: 'Ultra Burst',
};

/** A click as the app writes it: the gimmick before its move, then an arrow and the target's name. */
export const clickText = (move: string, modifier?: BranchMoveModifier | null, target?: string | null): string =>
  `${modifier ? `${GIMMICK_WORDS[modifier]} ` : ''}${move}${target ? `→${target}` : ''}`;

export const unnamedTarget = (targetLoc: number): string => (targetLoc > 0 ? `foe ${targetLoc}` : `ally ${-targetLoc}`);

/** A target's name in a click: "ally X" on the own side where a living foe on the field shows X too. */
export const shownTarget = (name: string, targetLoc: number, foes: readonly (string | undefined)[]): string =>
  targetLoc < 0 && foes.includes(name) ? `ally ${name}` : name;

export const livingNames = (actives: readonly ({ fainted: boolean; species: { name: string } } | null | undefined)[]): string[] =>
  actives.flatMap(body => (body && !body.fainted ? [body.species.name] : []));

export function displayName(name: string, species: string): string {
  if (!name || name === species) return species || name;
  return `${name} (${species})`;
}
