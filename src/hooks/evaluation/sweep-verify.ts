import {
  REGRET_THRESHOLD, type SensitivityProbe, type TurnSensitivity, type TurnVerification, patchSerializedItem,
  selectProbeCombos, referenceForSide, rowBehindTie, tiedReferenceRows, tiedReplyRows, TIER_THRESHOLDS, type PlayedTurn, type EvalResult, type RankedChoice,
} from '@fulllifegames/eval-engine';
import { EvalWorkerClient, type AppEvalSettings } from '../../lib/eval/worker-client';
import { registerPatchedWorlds } from '../../lib/eval/world-positions';
import { matchOrPhantom, type SweepEnv } from './sweep-types';

/** The tier a flagged turn re-adjudicates at: matrix pairs one depth up; null when the ladder (cap 3) is spent. */
export function verificationDeepSettings(settings: AppEvalSettings): AppEvalSettings | null {
  if ((settings.mode ?? 'matrix') === 'mcts') {
    return { ...settings, depth: 2, mode: 'matrix', keepPlayed: undefined };
  }
  if (settings.depth > 2) return null;
  return { ...settings, depth: (settings.depth + 1) as 2 | 3, mode: 'matrix', keepPlayed: undefined };
}

type PricePair = (own: RankedChoice, reply: RankedChoice) => Promise<number>;

// The log hides which of the tied replies was clicked: the one that leaves the played row the least regret counts.
async function kindestLook(chosen: RankedChoice, best: RankedChoice[], replies: RankedChoice[], price: PricePair): Promise<{ played: number; best: number }> {
  const looks = await Promise.all(replies.map(async reply => {
    const [played, ...values] = await Promise.all([chosen, ...best].map(own => price(own, reply)));
    return { played, best: Math.max(...values) };
  }));
  return looks.reduce((a, b) => (b.best - b.played < a.best - a.played ? b : a));
}

/** Deep re-search before a misplay verdict sticks; the position is acquired only when a flag needs it. */
export async function verifyFlagged(
  env: SweepEnv,
  getSerialized: () => Promise<string>,
  result: EvalResult,
  turnPlayed: PlayedTurn | null,
  settings: AppEvalSettings,
): Promise<TurnVerification | null> {
  const deep = verificationDeepSettings(settings);
  if (!deep) return null;
  const p1Choice = matchOrPhantom(result, 'p1', turnPlayed, env.params.rules);
  const p2Choice = matchOrPhantom(result, 'p2', turnPlayed, env.params.rules);
  if (!p1Choice || !p2Choice) return null;
  const flaggedBest = (side: 'p1' | 'p2', chosen: RankedChoice): RankedChoice[] | null => {
    const best = referenceForSide(result, side, turnPlayed, chosen);
    return best && best.ev - chosen.ev >= REGRET_THRESHOLD ? tiedReferenceRows(result, side, turnPlayed, chosen) : null;
  };
  const p1Best = flaggedBest('p1', p1Choice);
  const p2Best = flaggedBest('p2', p2Choice);
  if (!p1Best && !p2Best) return null;
  const serialized = await getSerialized();
  const client = env.clientRef.current ??= new EvalWorkerClient();
  const cells = new Map<string, Promise<number>>();
  const price = (p1: RankedChoice, p2: RankedChoice): Promise<number> => {
    const key = `${p1.choice}|${p2.choice}`;
    const cell = cells.get(key) ?? client.evalPair(serialized, p1.choice, p2.choice, deep);
    cells.set(key, cell);
    return cell;
  };
  const verification: TurnVerification = {};
  if (p1Best) {
    const replies = tiedReplyRows(result, 'p2', turnPlayed, p2Choice, env.params.rules);
    const look = await kindestLook(p1Choice, p1Best, replies, price);
    verification.p1 = { playedDeep: look.played, bestDeep: look.best };
  }
  if (p2Best) {
    const replies = tiedReplyRows(result, 'p1', turnPlayed, p1Choice, env.params.rules);
    const look = await kindestLook(p2Choice, p2Best, replies, async (own, reply) => -await price(reply, own));
    verification.p2 = { playedDeep: -look.played, bestDeep: -look.best };
  }
  return verification;
}

const dropsTier = (from: number, to: number): boolean =>
  Object.values(TIER_THRESHOLDS).some(limit => from >= limit && to < limit);

async function runProbeCombos(env: SweepEnv, args: {
  combos: ReturnType<typeof selectProbeCombos>;
  serialized: string;
  side: 'p1' | 'p2';
  sign: number;
  p1Choice: RankedChoice;
  p2Choice: RankedChoice;
  best: RankedChoice[];
  next: RankedChoice | null;
  regret: number;
  probeSettings: AppEvalSettings;
}): Promise<SensitivityProbe[]> {
  const { combos, serialized, side, sign, p1Choice, p2Choice, best, next, regret, probeSettings } = args;
  const opposing = side === 'p1' ? 'p2' : 'p1';
  const probes: SensitivityProbe[] = [];
  for (const combo of combos) {
    const patched = patchSerializedItem(serialized, opposing, combo.species, combo.item);
    if (!patched) continue;
    // The edited item is valued in every world of a short-side position; a world without the body leaves the blend.
    registerPatchedWorlds(serialized, patched, world => patchSerializedItem(world, opposing, combo.species, combo.item));
    const client = env.clientRef.current ??= new EvalWorkerClient();
    const price = async (position: string, row: RankedChoice): Promise<number> => sign * await (side === 'p1'
      ? client.evalPair(position, row.choice, p2Choice.choice, probeSettings)
      : client.evalPair(position, p1Choice.choice, row.choice, probeSettings));
    const playedEv = await price(patched, side === 'p1' ? p1Choice : p2Choice);
    const tied = await Promise.all(best.map(row => price(patched, row)));
    let bestEv = Math.max(...tied);
    if (next && dropsTier(regret, bestEv - playedEv)) {
      const nextEv = await price(patched, next);
      const [nextBefore, ...tiedBefore] = await Promise.all([next, ...best].map(row => price(serialized, row)));
      const lead = Math.max(...best.map((row, index) => row.ev + tied[index] - tiedBefore[index]));
      if (next.ev + nextEv - nextBefore > lead) bestEv = Math.max(bestEv, nextEv);
    }
    probes.push({ species: combo.species, item: combo.item, playedEv, bestEv });
  }
  return probes;
}

async function probeSide(env: SweepEnv, args: {
  side: 'p1' | 'p2';
  getSerialized: () => Promise<string>;
  result: EvalResult;
  turnPlayed: PlayedTurn | null;
  p1Choice: RankedChoice;
  p2Choice: RankedChoice;
  probeSettings: AppEvalSettings;
  turnVerified: TurnVerification | null;
}): Promise<SensitivityProbe[] | null> {
  const { side, getSerialized, result, turnPlayed, p1Choice, p2Choice, probeSettings, turnVerified } = args;
  const chosen = side === 'p1' ? p1Choice : p2Choice;
  const reference = referenceForSide(result, side, turnPlayed, chosen);
  if (!reference || reference.ev - chosen.ev < REGRET_THRESHOLD) return null;
  const best = tiedReferenceRows(result, side, turnPlayed, chosen);
  const sign = side === 'p1' ? 1 : -1;
  const deepSide = turnVerified?.[side];
  if (deepSide && Math.max(0, sign * (deepSide.bestDeep - deepSide.playedDeep)) < REGRET_THRESHOLD) return null;
  const opposing = side === 'p1' ? 'p2' : 'p1';
  const targets = await env.params.sensitivityTargetsFor!(opposing);
  if (targets.length === 0) return null;
  const serialized = await getSerialized();
  const opposingPlayed = side === 'p1' ? p2Choice : p1Choice;
  const opposingBest = referenceForSide(result, opposing, turnPlayed, opposingPlayed);
  const opposingLabels = [opposingPlayed.label, ...(opposingBest ? [opposingBest.label] : [])];
  const combos = selectProbeCombos(serialized, opposing, targets, opposingLabels);
  const probes = await runProbeCombos(env, {
    combos, serialized, side, sign, p1Choice, p2Choice, best, probeSettings,
    next: rowBehindTie(result, side, turnPlayed, chosen), regret: reference.ev - chosen.ev,
  });
  return probes.length > 0 ? probes : null;
}

/** Item-sensitivity probes for still-flagged sides, at most 2 combos per side; downstream they only acquit. */
export async function probeSensitivity(
  env: SweepEnv,
  getSerialized: () => Promise<string>,
  result: EvalResult,
  turnPlayed: PlayedTurn | null,
  settings: AppEvalSettings,
  turnVerified: TurnVerification | null,
): Promise<TurnSensitivity | null> {
  if (!env.params.sensitivityTargetsFor) return null;
  const p1Choice = matchOrPhantom(result, 'p1', turnPlayed, env.params.rules);
  const p2Choice = matchOrPhantom(result, 'p2', turnPlayed, env.params.rules);
  if (!p1Choice || !p2Choice) return null;
  const probeSettings: AppEvalSettings = { ...settings, keepPlayed: undefined };
  const out: TurnSensitivity = {};
  for (const side of ['p1', 'p2'] as const) {
    const probes = await probeSide(env, { side, getSerialized, result, turnPlayed, p1Choice, p2Choice, probeSettings, turnVerified });
    if (probes) out[side] = probes;
  }
  return out.p1 || out.p2 ? out : null;
}
