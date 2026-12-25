import { WAITING_LABEL } from '../forward/assignments.ts';

type Step = { p1: string; p2: string; replacement?: 'p1' | 'p2' | 'both' };

export const replacementWords = (label: string): string => label.replace(/ \+ pass$/, '').replace(/^pass \+ /, '');

/** The "replaces: ..." text of a replacement step, one entry per label. */
export const replacesText = (labels: readonly string[], separator = ' · '): string => `replaces: ${labels.map(replacementWords).join(separator)}`;

const stepText = (step: Step, playerNames: readonly [string, string]): string => {
  if (!step.replacement) return [step.p1, step.p2].filter(label => label !== WAITING_LABEL).join(' · ');
  const sides = (['p1', 'p2'] as const).filter(side => (step.replacement === 'both' || step.replacement === side) && step[side] !== WAITING_LABEL);
  return sides.map(side => `${playerNames[side === 'p1' ? 0 : 1]} ${replacesText([step[side]])}`).join(' and ');
};

/** The line as text: a waiting side drops out, a replacement step reads "<player> replaces: ...". */
export const formatLine = (line: Step[], playerNames: readonly [string, string]): string =>
  line.map((step, index) => `${index === 0 ? '' : line[index - 1].replacement ? ', ' : ', then '}${stepText(step, playerNames)}`).join('');
