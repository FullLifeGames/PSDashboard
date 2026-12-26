import type { PokemonSet } from '@pkmn/sim';
import { hasTeamPreview, type OpponentTeamInfo, type ReplayData } from '@fulllifegames/replay-core';
import type { BranchSlotChoice, EvalPreferences } from '@fulllifegames/eval-engine';
import type { BranchHistoryEntry } from './branch-history';
import type { ViewLine } from './timeline';
import { playedTurnCount, turnEntryCount, turnsText } from './variation-turns';
import { isGameId, type NewGameRecord } from './new-game/record';

export const SUPPORT_STATE_KIND = 'ps-dashboard-state';
export const SUPPORT_STATE_VERSION = 1;
export const NEW_ISSUE_URL = 'https://github.com/FullLifeGames/PSDashboard/issues/new';
export const CREATOR_URL = 'https://fulllifegames.com';

type Choices = { p1: (BranchSlotChoice | null)[]; p2: (BranchSlotChoice | null)[] };
export type SupportHistoryEntry = Omit<BranchHistoryEntry, 'serializedPosition'>;

export interface SupportState {
  kind: typeof SUPPORT_STATE_KIND;
  version: typeof SUPPORT_STATE_VERSION;
  createdAt: string;
  app: { version: string; commit: string; url: string; embed: boolean };
  browser: { userAgent: string; width: number; height: number; pixelRatio: number };
  replay: Pick<ReplayData, 'id' | 'format' | 'formatid' | 'players' | 'log' | 'uploadtime' | 'rating' | 'viewpoint'> | null;
  knowledge: { teamText: string; editedP1Info: OpponentTeamInfo | null; editedP2Info: OpponentTeamInfo | null };
  /** The teams the app builds right now (null when no build was at hand). */
  builtSets: { p1Team: PokemonSet[]; p2Team: PokemonSet[] } | null;
  variation: { startTurn: number | null; branching: boolean; history: SupportHistoryEntry[] };
  view: { turn: number; line: ViewLine; t0: boolean; viewingVariation: boolean; liveTip: boolean };
  choices: { draft: Choices; live: Choices };
  /** The open new game's record; absent for a replay (no key at all), which keeps the version at 1. */
  game?: NewGameRecord;
  messages: Record<string, string | null>;
  engine: { prefs: EvalPreferences; fastPlayOut: boolean; animateBranchTurns: boolean; playOutActive: boolean };
}

export interface IssueReport {
  fileName: string;
  issueUrl: string;
  downloaded: boolean;
}

export type SupportStateInputs = Omit<SupportState, 'kind' | 'version' | 'variation' | 'game' | 'replay'> & {
  replay: (NonNullable<SupportState['replay']> & { password?: string }) | null;
  variation: { startTurn: number | null; branching: boolean; history: BranchHistoryEntry[] };
  game?: NewGameRecord | null;
};

export function buildSupportState({ game, ...inputs }: SupportStateInputs): SupportState {
  const secret = inputs.replay?.password ? `-${inputs.replay.password}pw` : null;
  const scrub = <T extends string | null>(text: T): T => (secret && text ? (text.split(secret).join('') as T) : text);
  const history = inputs.variation.history.map(entry => {
    const kept: Partial<BranchHistoryEntry> = { ...entry };
    delete kept.serializedPosition;
    return kept as SupportHistoryEntry;
  });
  return {
    kind: SUPPORT_STATE_KIND,
    version: SUPPORT_STATE_VERSION,
    ...inputs,
    app: { ...inputs.app, url: scrub(inputs.app.url) },
    messages: Object.fromEntries(Object.entries(inputs.messages).map(([key, text]) => [key, scrub(text)])),
    replay: inputs.replay && {
      id: inputs.replay.id, format: inputs.replay.format, formatid: inputs.replay.formatid, players: inputs.replay.players,
      log: inputs.replay.log, uploadtime: inputs.replay.uploadtime, rating: inputs.replay.rating, viewpoint: inputs.replay.viewpoint,
    },
    variation: { ...inputs.variation, history },
    ...(game ? { game } : {}),
  };
}

/** True for a file this app wrote (any later version reads its own kind). */
export function isSupportState(value: unknown): value is SupportState {
  return !!value && typeof value === 'object' && (value as { kind?: unknown }).kind === SUPPORT_STATE_KIND
    && (value as { version?: unknown }).version === SUPPORT_STATE_VERSION;
}

const NOT_A_STATE = `Not a PS Dashboard state file (kind ${SUPPORT_STATE_KIND}, version ${SUPPORT_STATE_VERSION}).`;

/** Why a value is no file this app reads, in words for the restore's error; null for a file it reads. */
export function supportStateProblem(value: unknown): string | null {
  if (isSupportState(value)) return null;
  const file = value as { kind?: unknown; version?: unknown } | null;
  if (file && typeof file === 'object' && file.kind === SUPPORT_STATE_KIND && typeof file.version === 'number' && file.version > SUPPORT_STATE_VERSION) {
    return `This state file has version ${file.version}; this app reads version ${SUPPORT_STATE_VERSION}. Open it in a newer PS Dashboard.`;
  }
  return NOT_A_STATE;
}

export function positionLabel(state: Pick<SupportState, 'view' | 'variation' | 'game' | 'replay'>): string {
  const { view, variation } = state;
  const length = turnsText(playedTurnCount(variation.history));
  const hasVariation = variation.startTurn !== null && turnEntryCount(variation.history) > 0;
  if (!view.t0 && view.viewingVariation && hasVariation) return `T${view.turn} in the variation from turn ${variation.startTurn} (${length})`;
  // a finished game's last position is the timeline's End, not one more turn (the record's turns are the finished ones)
  const atEnd = !!state.game && view.turn > state.game.turns && state.game.body.some(line => line.startsWith('|win|'));
  const where = view.t0 ? `T0, ${state.replay && !hasTeamPreview(state.replay.log) ? 'the leads' : 'the team preview'}` : atEnd ? 'the End of the main line' : `T${view.turn} on the main line`;
  return hasVariation ? `${where} (variation from turn ${variation.startTurn}, ${length})` : where;
}

export function screenMessage(state: Pick<SupportState, 'messages'>): string | null {
  return Object.values(state.messages).find((text): text is string => typeof text === 'string' && text.trim() !== '') ?? null;
}

export function supportFileName(state: Pick<SupportState, 'replay' | 'createdAt'>): string {
  const id = (state.replay?.id ?? 'no-replay').replace(/[^a-z0-9-]+/gi, '-');
  const stamp = state.createdAt.replace(/[:.]/g, '-').replace(/-\d{3}Z$/, 'Z');
  return `ps-dashboard-state-${id}-${stamp}.json`;
}

// GitHub refuses a URL past its limit (414).
const FIELD_MAX = 600;
const clip = (text: string) => (text.length > FIELD_MAX ? `${text.slice(0, FIELD_MAX - 1)}…` : text);

// GitHub fills a form's text fields from query parameters named by their ids; no link fills the upload field. It reads
// forms from the default branch only, and without the form opens a blank issue: the description carries the same facts.
export function issueUrl(state: SupportState, fileName: string): string {
  const message = screenMessage(state);
  const played = state.game ? `, seed ${state.game.seed}, ${state.game.turns} ${state.game.turns === 1 ? 'turn' : 'turns'} played` : '';
  const replay = !state.replay ? 'none loaded'
    : isGameId(state.replay.id) ? `New game ${state.replay.id}, ${state.replay.format}${played} (no Showdown replay)`
      : `https://replay.pokemonshowdown.com/${state.replay.id}`;
  const version = `${state.app.version} (${state.app.commit})`;
  const position = positionLabel(state);
  const stateFile = `Attach ${fileName} (downloaded by "Report issue") to this issue.`;
  const body = [
    '### What happened?', '', 'The steps that led there, what you saw, and what you expected instead.', '',
    '### State file', '', stateFile, '',
    `**App version:** ${version}`, `**Replay:** ${replay}`, `**Position:** ${position}`,
    ...(message ? [`**Message on screen:** ${clip(message)}`] : []),
  ].join('\n');
  const params = new URLSearchParams({
    template: 'bug_report.yml',
    title: clip(`${state.replay?.id ?? 'PS Dashboard'}: ${message ?? position}`),
    version,
    replay,
    position,
    message: clip(message ?? ''),
    body,
  });
  return `${NEW_ISSUE_URL}?${params.toString()}`;
}
