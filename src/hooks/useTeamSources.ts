import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PokemonSet } from '@pkmn/sim';
import {
  type DamageObservation, type HiddenPowerEvidence, type OpponentTeamInfo, type ReplayData,
  type SpeedOrderObservation, logRules, parsePastedTeam, countMatchingSpecies, type PastedSet, parseTeamText, type SpreadCandidate,
} from '@fulllifegames/replay-core';
import type { useSmogonUsageStats } from './useSmogonUsageStats';
import type { useSmogonSetAssumptions } from './useSmogonSetAssumptions';
import type { TeamBuildOptions } from '../lib/eval-acquire';
import type { ReplayWorkerClient } from '../lib/replay-jobs/client';
import type { MissingMovesReader } from '../lib/logged-moves';
import { readStored, removeStored, writeStored } from '../lib/browser-storage';
import { useMountedRef } from './useMountedRef';

const TEAM_PASTE_STORAGE_KEY = 'ps-replay-interceptor:team-paste';

function restoreTeamPaste(): { text: string; sets: PastedSet[] } | null {
  const saved = readStored(TEAM_PASTE_STORAGE_KEY);
  if (!saved?.trim()) return null;
  try {
    const sets = parsePastedTeam(saved);
    const readable = sets.every(set => typeof set.species === 'string' && Array.isArray(set.moves) && set.moves.every(move => typeof move === 'string'));
    return readable && sets.length > 0 ? { text: saved, sets } : null;
  } catch {
    return null;
  }
}

export function useTeamPaste() {
  const [teamText, setTeamText] = useState(() => restoreTeamPaste()?.text ?? '');
  const [pastedSets, setPastedSets] = useState<PastedSet[] | null>(() => restoreTeamPaste()?.sets ?? null);
  const [teamPasteError, setTeamPasteError] = useState<string | null>(null);

  const handleTeamLoad = useCallback((rawText: string) => {
    const processed = parseTeamText(rawText);
    if (!processed.trim()) {
      setTeamText('');
      setPastedSets(null);
      setTeamPasteError(null);
      removeStored(TEAM_PASTE_STORAGE_KEY);
      return;
    }

    const sets = parsePastedTeam(processed);
    if (sets.length === 0) {
      setTeamPasteError('Could not read any Pokémon sets from the paste: expected the Showdown export format.');
      return;
    }

    setTeamText(processed);
    setPastedSets(sets);
    setTeamPasteError(null);
    writeStored(TEAM_PASTE_STORAGE_KEY, processed);
  }, []);

  return { teamText, pastedSets, teamPasteParseError: teamPasteError, handleTeamLoad };
}

export function useHpResolver(
  replayData: ReplayData | null,
  hpEvidence: HiddenPowerEvidence[],
  usageStats: ReturnType<typeof useSmogonUsageStats>,
) {
  const [hpModule, setHpModule] = useState<typeof import('../lib/lazy/hidden-power') | null>(null);
  useEffect(() => {
    if (!replayData) return;
    void import('../lib/lazy/team-builder');
    void import('../lib/lazy/branch-engine');
    // The HP-type resolver pulls @pkmn/sim's Dex: keep it out of the main chunk.
    let stale = false;
    void import('../lib/lazy/hidden-power').then(module => {
      if (!stale) setHpModule(module);
    });
    return () => { stale = true; };
  }, [replayData]);

  const replayGenNumber = parseInt(replayData?.log.match(/^\|gen\|(\d)/m)?.[1] ?? '9', 10);
  const rules = useMemo(() => (replayData ? logRules(replayData.log) : { gen: replayGenNumber, mod: undefined }), [replayData, replayGenNumber]);

  const hpResolverFor = useCallback((side: 'p1' | 'p2') => {
    if (!hpModule) return undefined;
    const sideEvidence = hpEvidence.filter(entry => entry.attackerSide === side);
    return (species: string) =>
      hpModule.resolveHiddenPowerType(sideEvidence, usageStats.stats, species, rules);
  }, [hpModule, hpEvidence, usageStats.stats, rules]);

  return { hpResolverFor, replayGenNumber };
}

interface SpreadSolveEntry {
  refs: unknown[];
  content: string;
  value: Promise<Map<string, SpreadCandidate>>;
}

/** The damage-consistent spread solve in the replay worker, cached across call sites; callers share the promise. */
export function useSpreadSolve(inputs: {
  replayData: ReplayData | null;
  observations: DamageObservation[];
  speedOrders: SpeedOrderObservation[];
  teamText: string;
  effectiveP1Info: OpponentTeamInfo | null;
  effectiveP2Info: OpponentTeamInfo | null;
  usageStats: ReturnType<typeof useSmogonUsageStats>;
  setAssumptions: ReturnType<typeof useSmogonSetAssumptions>;
  replayWorker: ReplayWorkerClient;
}) {
  const { replayData, observations, speedOrders, teamText, effectiveP1Info, effectiveP2Info, usageStats, setAssumptions, replayWorker } = inputs;
  const spreadSolveRef = useRef<SpreadSolveEntry | null>(null);
  const mountedRef = useMountedRef();
  const [solved, setSolved] = useState<{ replay: ReplayData | null; spreads: Map<string, SpreadCandidate> | null }>({ replay: replayData, spreads: null });
  if (solved.replay !== replayData) setSolved({ replay: replayData, spreads: null });
  useEffect(() => {
    spreadSolveRef.current = null;
  }, [replayData]);

  const getInferredSpreads = useCallback(async (
    p1InfoOverride?: OpponentTeamInfo | null,
    p2InfoOverride?: OpponentTeamInfo | null,
    opts?: TeamBuildOptions,
  ) => {
    if (!replayData || (observations.length === 0 && speedOrders.length === 0)) return undefined;
    const info1 = p1InfoOverride ?? effectiveP1Info;
    const info2 = p2InfoOverride ?? effectiveP2Info;
    const refs = [replayData, observations, speedOrders, usageStats.stats, setAssumptions.assumptions];
    const content = JSON.stringify([teamText, info1, info2]);
    const cached = spreadSolveRef.current;
    if (cached && cached.content === content && cached.refs.every((entry, index) => entry === refs[index])) {
      return cached.value;
    }
    if (opts?.cachedOnly || usageStats.loading || setAssumptions.loading) return undefined;
    const value = replayWorker.solveSpreads({
      log: replayData.log,
      observations,
      speedOrders,
      userTeamText: teamText || undefined,
      p1Info: info1,
      p2Info: info2,
      usageStats: usageStats.stats,
      setAssumptions: setAssumptions.assumptions,
    });
    const entry: SpreadSolveEntry = { refs, content, value };
    spreadSolveRef.current = entry;
    value
      .then(spreads => {
        if (mountedRef.current && spreadSolveRef.current === entry) setSolved({ replay: replayData, spreads });
      })
      .catch(() => {
        if (spreadSolveRef.current === entry) spreadSolveRef.current = null;
      });
    return value;
  }, [
    replayData, observations, speedOrders, teamText, effectiveP1Info, effectiveP2Info,
    usageStats.stats, usageStats.loading, setAssumptions.assumptions, setAssumptions.loading, replayWorker, mountedRef,
  ]);

  return { solvedSpreads: solved.spreads, getInferredSpreads };
}

export const sheetsOfLog = (log: string) => import('../lib/lazy/team-builder').then(({ extractTeamSheets }) => extractTeamSheets(log));

/** Posted open team sheets, surfaced in the stats panel as 'sheet' knowledge. */
export function useSheetTeams(replayData: ReplayData | null) {
  const [sheetTeams, setSheetTeams] = useState<{ p1: PokemonSet[] | null; p2: PokemonSet[] | null }>({ p1: null, p2: null });
  const [sheetsFor, setSheetsFor] = useState(replayData);
  if (sheetsFor !== replayData) {
    setSheetsFor(replayData);
    setSheetTeams({ p1: null, p2: null });
  }
  useEffect(() => {
    let stale = false;
    if (!replayData) return;
    void sheetsOfLog(replayData.log).then(sheets => {
      if (!stale) setSheetTeams(sheets);
    });
    return () => { stale = true; };
  }, [replayData]);
  return sheetTeams;
}

function missingHint(teams: (OpponentTeamInfo | null)[], missingMoves: MissingMovesReader | null): string | null {
  if (!missingMoves) return null;
  const lacking = (['p1', 'p2'] as const).flatMap((side, index) => (teams[index]?.pokemon ?? []).flatMap(entry => {
    const moves = missingMoves(side, entry);
    return moves.length > 0 ? [`${side === 'p2' ? 'opponent\'s ' : ''}${entry.species} (${moves.join(', ')})`] : [];
  }));
  return lacking.length > 0 ? `Used in this replay, not in the set: ${lacking.join(', ')}` : null;
}

/** The paste's status line (with the used moves the sets lack) and its error. */
export function useTeamStatus(args: {
  paste: ReturnType<typeof useTeamPaste>;
  p1Info: OpponentTeamInfo | null;
  effectiveP1Info: OpponentTeamInfo | null;
  effectiveP2Info: OpponentTeamInfo | null;
  missingMoves: MissingMovesReader | null;
}) {
  const { paste, p1Info, effectiveP1Info, effectiveP2Info, missingMoves } = args;
  const loadedStatus = useMemo(() => {
    if (!paste.pastedSets || paste.pastedSets.length === 0) return null;
    if (!p1Info) return `Team loaded (${paste.pastedSets.length} Pokémon)`;
    const matched = countMatchingSpecies(p1Info, paste.pastedSets);
    return `Team loaded (${paste.pastedSets.length} Pokémon, ${matched} match this replay)`;
  }, [paste.pastedSets, p1Info]);
  const teamPasteStatus = useMemo(
    () => [loadedStatus, missingHint([effectiveP1Info, effectiveP2Info], missingMoves)].filter(Boolean).join('. ') || null,
    [loadedStatus, effectiveP1Info, effectiveP2Info, missingMoves],
  );
  const teamPasteMismatch = useMemo(() => {
    if (!paste.pastedSets || paste.pastedSets.length === 0 || !p1Info) return null;
    return countMatchingSpecies(p1Info, paste.pastedSets) === 0
      ? 'None of the pasted Pokémon appear in this replay; the paste will be ignored for branching.'
      : null;
  }, [paste.pastedSets, p1Info]);
  return { teamPasteStatus, teamPasteError: paste.teamPasteParseError || teamPasteMismatch };
}
