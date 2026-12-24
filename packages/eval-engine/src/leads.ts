import { TIER_THRESHOLDS, type VerdictTier } from './analysis.ts';
import type { EvalResult, RankedChoice } from './types.ts';

// Graded like any other simultaneous choice, with no decided-position leniency; pure, no sim imports.

/** Two leads this close in value read as level (wp-units). */
export const LEAD_TIE_MARGIN = 0.02;

/** The grade of one side's lead choice. */
export interface LeadSideAnalysis {
  played: RankedChoice | null;
  best: RankedChoice | null;
  /** best.ev − played.ev (own perspective), floored at 0; null for a played lead the engine only looked at. */
  regret: number | null;
  tier?: VerdictTier;
}

/** The lead analysis of both sides. */
export interface LeadAnalysis {
  p1: LeadSideAnalysis;
  p2: LeadSideAnalysis;
  leadsPlayed?: true;
}

/** Sweep payload for the turn-0 slot. */
export interface LeadEvalData {
  result: EvalResult;
  played: { p1: string[] | null; p2: string[] | null };
}

/** 'Lead Scizor + Sneasler' → ['Scizor', 'Sneasler']; 'Lead Heatran' → ['Heatran']. */
export const leadSpeciesOf = (label: string): string[] =>
  label.replace(/^Lead /, '').split(' + ');

/** Matches led species as an unordered set: the engine enumerates pairs i<j, the replay shows slot order. */
export function matchLeadOption(
  options: RankedChoice[],
  species: string[] | null,
): RankedChoice | null {
  if (!species || species.length === 0) return null;
  const wanted = [...species].sort().join('|');
  return options.find(option => leadSpeciesOf(option.label).sort().join('|') === wanted) ?? null;
}

/** Grades each side's played lead against the best ranked pair, by regret tier. */
export function analyzeLeads(
  result: EvalResult,
  played: { p1: string[] | null; p2: string[] | null },
): LeadAnalysis {
  const side = (key: 'p1' | 'p2'): LeadSideAnalysis => {
    const options = result.perSide[key];
    const best = options[0] ?? null;
    const matched = matchLeadOption(options, played[key]);
    const regret = matched && best && !matched.quickLook ? Math.max(0, best.ev - matched.ev) : null;
    let tier: VerdictTier | undefined;
    if (regret !== null) {
      if (regret >= TIER_THRESHOLDS.blunder) tier = 'blunder';
      else if (regret >= TIER_THRESHOLDS.mistake) tier = 'mistake';
      else if (regret >= TIER_THRESHOLDS.inaccuracy) tier = 'inaccuracy';
    }
    return { played: matched, best, regret, ...(tier ? { tier } : {}) };
  };
  return { p1: side('p1'), p2: side('p2'), ...(result.leadsPlayed ? { leadsPlayed: true } : {}) };
}
