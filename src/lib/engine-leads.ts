import { LEAD_TIE_MARGIN, leadSpeciesOf, type EvalResult, type LeadAnalysis } from '@fulllifegames/eval-engine';
import { speciesBaseId, type GameRules } from '@fulllifegames/replay-core';
import type { LeadOption } from './lead-options';
import type { BringSide as Side } from './bring-list-host';

export type LeadPicks = Partial<Record<Side, string[]>>;
type BySide<T> = Record<Side, T>;

const SIDES: Side[] = ['p1', 'p2'];

function tileFor(name: string, options: LeadOption[], rules: GameRules): string | null {
  const exact = options.find(option => option.species === name);
  if (exact) return exact.species;
  const base = speciesBaseId(name, rules);
  const same = options.filter(option => speciesBaseId(option.species, rules) === base);
  return same.length === 1 ? same[0].species : null;
}

/** One side's tile names: `lead`, then `rest`, then `kept`, cut to `maxPicks`; null when a lead has no tile. */
export function picksFor(options: LeadOption[], lead: string[], rest: string[], kept: string[], maxPicks: number, rules: GameRules): string[] | null {
  const leads = lead.map(name => tileFor(name, options, rules));
  if (leads.includes(null)) return null;
  const others = [...rest, ...kept].map(name => tileFor(name, options, rules));
  return [...new Set([...leads, ...others].filter((tile): tile is string => tile !== null))].slice(0, maxPicks);
}

export function engineLeadPicks({ options, leads, bringOnlyLists, current, maxPicks, rules }: {
  options: BySide<LeadOption[]>;
  leads: LeadAnalysis;
  bringOnlyLists: BySide<string[]> | null;
  current: BySide<string[]> | null;
  maxPicks: number;
  rules: GameRules;
}): LeadPicks {
  const picks: LeadPicks = {};
  for (const side of SIDES) {
    const best = leads[side].best;
    const tiles = best && picksFor(options[side], leadSpeciesOf(best.label), bringOnlyLists?.[side] ?? [], current?.[side] ?? [], maxPicks, rules);
    if (tiles) picks[side] = tiles;
  }
  return picks;
}

export function levelLeads(result: EvalResult): Side[] {
  return SIDES.filter(side => {
    const [best, next] = result.perSide[side];
    return next !== undefined && !next.quickLook && best.ev - next.ev <= LEAD_TIE_MARGIN;
  });
}
