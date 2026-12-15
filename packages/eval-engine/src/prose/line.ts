import { WAITING_LABEL } from '../forward/assignments.ts';

type Step = { p1: string; p2: string; replacement?: 'p1' | 'p2' | 'both' };

export const replacementWords = (label: string): string => label.replace(/ \+ pass$/, '').replace(/^pass \+ /, '');

/** The "replaces: ..." text of a replacement step, one entry per label. */
export const replacesText = (labels: readonly string[], separator = ' · '): string => `replaces: ${labels.map(replacementWords).join(separator)}`;

const stepText = (step: Step): string => {
  const labels = [step.p1, step.p2].filter(label => label !== WAITING_LABEL);
  return step.replacement ? replacesText(labels) : labels.join(' · ');
};

/** The line as text: a waiting side drops out, a replacement step reads "replaces: ...". */
export const formatLine = (line: Step[]): string =>
  line.map((step, index) => `${index === 0 ? '' : line[index - 1].replacement ? ', ' : ' → '}${stepText(step)}`).join('');
