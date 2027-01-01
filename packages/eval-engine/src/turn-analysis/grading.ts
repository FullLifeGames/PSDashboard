import { dexOf } from '@fulllifegames/replay-core';
import type { RankedChoice } from '../types.ts';
import type { PlayedAction, SackInfo } from '../played.ts';
import {
  DECIDED_SCORE, REGRET_THRESHOLD, RISK_PAYOFF_MARGIN,
  TIER_THRESHOLDS, type AnalyzeTurnParams, type NoChoiceSlot, type SensitivityProbe, type Side, type SideAnalysis, type VerdictTier,
} from './types.ts';
import { heldSlots, matchPlayedChoice, matchPlayedSlots, noChoiceSlots, phantomStayIn, referenceRow, setupMoveClicked } from './played-match.ts';
import { rulesOfActives } from './rules.ts';
import { turnRolledFor } from './luck.ts';
import { regretWithoutGuesses } from './unseen.ts';
import { praisedSack, sackGate, type SackGate, type SackGrade } from './sack-gates.ts';

interface PlayedMatch {
  played: RankedChoice | null;
  playedPartial: boolean;
  neverActed: boolean;
  noChoice: NoChoiceSlot[];
}

function matchPlayedForSide(
  params: AnalyzeTurnParams,
  key: Side,
  playedSlots: (PlayedAction | null)[] | undefined,
  playedRaw: PlayedAction | null,
): PlayedMatch {
  let played: RankedChoice | null = null;
  let playedPartial = false;
  let neverActed = false;
  let noChoice: NoChoiceSlot[] = [];
  if (playedSlots) {
    const options = params.result.perSide[key];
    const match = matchPlayedSlots(options, playedSlots, params.result.playedBounds?.[key]);
    played = match.played;
    playedPartial = match.partial;
    noChoice = noChoiceSlots(params.played, key, options[0]?.choice.split(',').length ?? 0);
  } else if (params.played) {
    played = matchPlayedChoice(params.result, key, playedRaw);
    if (!played) {
      const phantom = phantomStayIn(params.result, key, params.played, rulesOfActives(params.actives), params.result.playedBounds?.[key]?.[0]);
      if (phantom) {
        played = phantom;
        neverActed = true;
      }
    }
  }
  return { played, playedPartial, neverActed, noChoice };
}

function verifiedRegret(
  params: AnalyzeTurnParams,
  key: Side,
  played: RankedChoice | null,
  best: RankedChoice | null,
): { regret: number | null; verifiedAtDepth: boolean } {
  let regret = played && best ? Math.max(0, best.ev - played.ev) : null;
  let verifiedAtDepth = false;
  const verifiedSide = params.verified?.[key];
  if (verifiedSide && regret !== null && regret >= REGRET_THRESHOLD) {
    const sign = key === 'p1' ? 1 : -1;
    const deepRegret = Math.max(0, sign * (verifiedSide.bestDeep - verifiedSide.playedDeep));
    if (deepRegret < REGRET_THRESHOLD) {
      regret = deepRegret;
      verifiedAtDepth = true;
    }
  }
  return { regret, verifiedAtDepth };
}

const demoteTier = (current: VerdictTier | undefined): VerdictTier | undefined =>
  current === 'blunder' ? 'mistake' : current === 'mistake' ? 'inaccuracy' : undefined;

const tierOf = (regretValue: number): VerdictTier | undefined =>
  regretValue >= TIER_THRESHOLDS.blunder ? 'blunder'
    : regretValue >= TIER_THRESHOLDS.mistake ? 'mistake'
      : regretValue >= TIER_THRESHOLDS.inaccuracy ? 'inaccuracy' : undefined;

function baseTier(regret: number | null, key: Side, scoreBefore: number): VerdictTier | undefined {
  let tier: VerdictTier | undefined;
  if (regret !== null) {
    tier = tierOf(regret);
    const own = key === 'p1' ? scoreBefore : -scoreBefore;
    if (tier && Math.abs(own) >= DECIDED_SCORE) tier = demoteTier(tier);
  }
  return tier;
}

interface SackVerdict {
  sacrificed: boolean;
  feedVerified: boolean;
  tier: VerdictTier | undefined;
}

// BOUNDED: a blunder-sized regret is a throw whatever the body was worth. A stayed feed verifies when its payoff repaid
// the full regret with the read margin on top.
function sackVerdict(tier: VerdictTier | undefined, regret: number | null, gate: SackGate): SackVerdict {
  const sacrificed = !!(tier && gate.sackApplies && (regret ?? 0) < TIER_THRESHOLDS.blunder);
  const feedVerified = sacrificed && gate.feedPayoff !== null && regret !== null &&
    gate.feedPayoff >= regret + RISK_PAYOFF_MARGIN;
  return { sacrificed, feedVerified, tier: sacrificed ? (feedVerified ? undefined : demoteTier(tier)) : tier };
}

function sideVerdict(
  params: AnalyzeTurnParams,
  key: Side,
  g: SackGrade,
): SackVerdict {
  const tier = baseTier(g.regret, key, params.scoreBefore);
  if (tier) return sackVerdict(tier, g.regret, sackGate(params, key, g.sack, g.played, g.safe));
  const praised = praisedSack(params, key, g);
  return { sacrificed: praised, feedVerified: praised, tier: undefined };
}

const TIER_RANK: Record<VerdictTier | 'none', number> = { none: 0, inaccuracy: 1, mistake: 2, blunder: 3 };

// A verdict that changes band under a plausible alternative item of a guessed-item mon hinges: take the kindest band.
function sensitivityAcquittal(
  tier: VerdictTier | undefined,
  probes: SensitivityProbe[] | undefined,
): { tier: VerdictTier | undefined; sensitivity: SideAnalysis['sensitivity'] } {
  let softened = tier;
  let sensitivity: SideAnalysis['sensitivity'];
  if (tier && probes && probes.length > 0) {
    const probed = probes.map(probe => ({
      probe,
      tier: tierOf(Math.max(0, probe.bestEv - probe.playedEv)) ?? 'none' as const,
    }));
    const charitable = probed.reduce((a, b) => (TIER_RANK[b.tier] < TIER_RANK[a.tier] ? b : a));
    if (TIER_RANK[charitable.tier] < TIER_RANK[tier]) {
      sensitivity = {
        species: charitable.probe.species,
        alternatives: probed
          .filter(entry => entry.probe.species === charitable.probe.species)
          .map(entry => ({ item: entry.probe.item, tier: entry.tier })),
      };
      softened = charitable.tier === 'none' ? undefined : charitable.tier;
    }
  }
  return { tier: softened, sensitivity };
}

export interface SideGrading {
  playedRaw: PlayedAction | null;
  playedSlots: (PlayedAction | null)[] | undefined;
  played: RankedChoice | null;
  playedPartial: boolean;
  neverActed: boolean;
  noChoice: NoChoiceSlot[];
  options: RankedChoice[];
  best: RankedChoice | null;
  safe: RankedChoice | null;
  regret: number | null;
  verifiedAtDepth: boolean;
  tier: VerdictTier | undefined;
  sack: SackInfo | undefined;
  sacrificed: boolean;
  feedVerified: boolean;
  sensitivity: SideAnalysis['sensitivity'];
  guess: SideAnalysis['guess'];
  unseen?: { rows: ReadonlySet<string>; best: RankedChoice | null };
}

function rolledForTurn(params: AnalyzeTurnParams, key: Side, played: RankedChoice | null): { p1: boolean; p2: boolean } | undefined {
  if (!params.sacks?.[key]) return undefined;
  const foe: Side = key === 'p1' ? 'p2' : 'p1';
  const foePlayed = matchPlayedForSide(params, foe, foe === 'p1' ? params.played?.p1Slots : params.played?.p2Slots, params.played?.[foe] ?? null).played;
  const own = { played };
  const other = { played: foePlayed };
  return turnRolledFor(params, key === 'p1' ? own : other, key === 'p1' ? other : own);
}

type Grade = Pick<SideGrading, 'regret' | 'tier' | 'sacrificed' | 'feedVerified' | 'sensitivity'>;

function withoutGuesses(
  params: AnalyzeTurnParams, key: Side, rows: Parameters<typeof regretWithoutGuesses>[2] & { safe: RankedChoice | null },
  grade: Grade, gradeAt: (regret: number) => Grade,
): Grade & Pick<SideGrading, 'best' | 'safe' | 'guess' | 'unseen'> {
  const stays = { ...grade, best: rows.best, safe: rows.safe, guess: undefined };
  if (!grade.tier || grade.regret === null) return stays;
  const recheck = regretWithoutGuesses(params, key, rows);
  if (!recheck) return stays;
  const regret = Math.min(grade.regret, recheck.regret);
  const lower = gradeAt(regret);
  if (TIER_RANK[lower.tier ?? 'none'] >= TIER_RANK[grade.tier]) return stays;
  return {
    ...lower,
    best: lower.tier && rows.played ? { ...recheck.better, ev: rows.played.ev + regret } : rows.best,
    safe: rows.safe && recheck.rows.has(rows.safe.choice) ? null : rows.safe,
    guess: { moves: recheck.moves, tier: grade.tier, regret: grade.regret },
    unseen: { rows: recheck.rows, best: rows.best },
  };
}

export function gradeSide(params: AnalyzeTurnParams, key: Side): SideGrading {
  const playedRaw = params.played?.[key] ?? null;
  const playedSlots = key === 'p1' ? params.played?.p1Slots : params.played?.p2Slots;
  const { played, playedPartial, neverActed, noChoice } = matchPlayedForSide(params, key, playedSlots, playedRaw);
  const options = params.result.perSide[key];
  const best = referenceRow(options, played, noChoice);
  const safe = options.length > 0
    ? options.reduce((a, b) => (b.worstCase > a.worstCase ? b : a))
    : null;
  const { regret, verifiedAtDepth } = verifiedRegret(params, key, played, best);
  const sack = params.sacks?.[key];
  const rolledFor = rolledForTurn(params, key, played);
  const gradeAt = (at: number | null) => {
    const verdict = sideVerdict(params, key, { sack, played, safe, regret: at, neverActed: neverActed || noChoice.length > 0, rolledFor });
    return { regret: at, sacrificed: verdict.sacrificed, feedVerified: verdict.feedVerified, ...sensitivityAcquittal(verdict.tier, params.sensitivity?.[key]) };
  };
  return {
    playedRaw, playedSlots, played, playedPartial, neverActed, noChoice, options, verifiedAtDepth, sack,
    ...withoutGuesses(params, key, { options, played, best, safe, noChoice }, gradeAt(regret), gradeAt),
  };
}

function setupField(params: AnalyzeTurnParams, g: SideGrading): { setupMove?: string } {
  const rules = rulesOfActives(params.actives);
  const setup = rules ? setupMoveClicked({ playedRaw: g.playedRaw, playedSlots: g.playedSlots }, dexOf(rules)) : null;
  return setup ? { setupMove: setup } : {};
}

function heldField(params: AnalyzeTurnParams, key: Side): { heldSlots?: SideAnalysis['heldSlots'] } {
  const held = heldSlots(params.played, key);
  return held.length > 0 ? { heldSlots: held } : {};
}

/** The grading half of the side record, keys in the report's order. */
export function gradingFields(params: AnalyzeTurnParams, key: Side, g: SideGrading): SideAnalysis {
  return {
    playedRaw: g.playedRaw,
    ...setupField(params, g),
    ...(params.played?.prevented?.[key] ? { prevented: params.played.prevented[key] } : {}),
    ...(g.playedSlots ? { playedSlots: g.playedSlots } : {}),
    ...(g.noChoice.length > 0 ? { noChoiceSlots: g.noChoice } : {}),
    ...heldField(params, key),
    ...(g.neverActed ? { neverActed: g.neverActed } : {}),
    played: g.played,
    best: g.best,
    safe: g.safe,
    regret: g.regret,
    choiceCount: g.options.length,
    ...(g.playedPartial ? { playedPartial: g.playedPartial } : {}),
    ...(g.verifiedAtDepth ? { verifiedAtDepth: g.verifiedAtDepth } : {}),
    ...(g.tier ? { tier: g.tier } : {}),
    ...(g.sacrificed && g.sack ? { sacrifice: g.feedVerified ? { ...g.sack, verified: true } : g.sack } : {}),
    ...(g.sensitivity ? { sensitivity: g.sensitivity } : {}),
    ...(g.guess ? { guess: g.guess } : {}),
  };
}
