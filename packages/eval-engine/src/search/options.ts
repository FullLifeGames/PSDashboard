import { legalChoices, positionBattle, type ChoiceOption, type SimPosition } from '../forward-model.ts';
import { coreOf, GIMMICK_TOKENS } from '../rank.ts';
import { findConsistentOptions, findPlayedOption } from '../analysis.ts';
import { rowsWithinBounds, withinBounds } from '../turn-analysis/played-match.ts';
import { playedBoundsOf } from '../branch/action-bound.ts';
import { isPivotMove } from '../pivot-moves.ts';
import type { PlayedAction, SlotBound } from '../played.ts';
import { createMatchupCache, type MatchupCache } from '../eval-function.ts';
import type { EvalSettings, RootList, TeraAllowance } from '../types.ts';
import { isCombined, optionHints, singlesOptionHints } from './hints.ts';
import { putsOff, smallGameOrder } from './root-list.ts';
import { sideIndex } from '@fulllifegames/replay-core';
import { refusedByBody } from '../sim-ask/index.ts';


const RESTRICT_K = 8;

const RESTRICT_K_DOUBLES = 16;
const BASE_CORE_BUDGET = 12;
const GIMMICK_CORE_BUDGET = 4;
const EVOLVE_TOKENS = new Set(['mega', 'ultra']);
const VERSION_STEP = 1e-3;
const GAME_POOL = 48;

interface ScoredOption { option: ChoiceOption; index: number; value: number }

interface RankedOptions { scored: ScoredOption[]; cores: ScoredOption[][] }

function rankByHint(position: SimPosition, side: 'p1' | 'p2', options: ChoiceOption[], cache: MatchupCache | undefined): RankedOptions {
  const hints = optionHints(position, side, options, cache);
  const scored = options.map((option, index) => ({ option, index, value: hints[index] }));
  const cores = versionsByCore(scored).sort((a, b) => bestValue(b) - bestValue(a) || a[0].index - b[0].index);
  return { scored, cores };
}

const bestValue = (group: ScoredOption[]): number => Math.max(...group.map(entry => entry.value));

const mainChoice = (group: ScoredOption[]): string => (mainVersion(group) ?? group[0]).option.choice;

function rankByGame({ scored, cores }: RankedOptions, order: readonly string[]): RankedOptions {
  const top = bestValue(scored) + 1;
  const byChoice = new Map(cores.map(group => [mainChoice(group), group]));
  const first = order.map(choice => byChoice.get(choice)).filter(group => group !== undefined);
  const played = new Set(first);
  for (const [place, group] of cores.slice(0, BASE_CORE_BUDGET).entries()) {
    if (!played.has(group)) first.splice(place, 0, group);
  }
  for (const [rank, group] of first.entries()) {
    const best = bestValue(group);
    for (const entry of group) entry.value = top + first.length - rank + (entry.value - best) * VERSION_STEP;
  }
  return { scored, cores: [...new Set([...first, ...cores])] };
}

/** The pairs of both sides that the small game of a doubles root plays, best hint first; null where no list is cut. */
export function rootPools(position: SimPosition, opts: ListOptions): RootList | null {
  const { dex, ended } = positionBattle(position);
  if (ended) return null;
  const legal = (side: 'p1' | 'p2'): ChoiceOption[] => legalList(position, side, { ...opts, keep: opts.played?.[`${side}Slots`] });
  const lists = [legal('p1'), legal('p2')];
  if (!lists.some(options => isCombined(options) && options.length > RESTRICT_K_DOUBLES)) return null;
  const pool = (side: 'p1' | 'p2'): string[] => {
    const choices = rankByHint(position, side, lists[sideIndex(side)], opts.cache).cores.map(mainChoice);
    const acting = choices.filter(choice => !putsOff(dex, choice));
    return (acting.length > 0 ? acting : choices).slice(0, GAME_POOL);
  };
  const pools = { p1: pool('p1'), p2: pool('p2') };
  return pools.p1.length > 0 && pools.p2.length > 0 ? pools : null;
}

const smallGames = new WeakMap<SimPosition, Map<string, RootList | null>>();

function gameOrder(position: SimPosition, opts: ListOptions): RootList | null {
  if (opts.order) return opts.order.p1.length > 0 ? opts.order : null;
  const key = JSON.stringify([opts.tera, opts.sleepClause, opts.played?.p1Slots, opts.played?.p2Slots]);
  const games = smallGames.get(position) ?? new Map<string, RootList | null>();
  smallGames.set(position, games);
  let order = games.get(key);
  if (order === undefined) {
    const pools = rootPools(position, opts);
    order = pools && smallGameOrder(position, pools, opts.cache ?? createMatchupCache(position.ruleset));
    games.set(key, order);
  }
  return order;
}

function restrictCombined(
  position: SimPosition,
  side: 'p1' | 'p2',
  options: ChoiceOption[],
  bounds: (SlotBound | null)[] | undefined,
  opts: ListOptions,
): ChoiceOption[] {
  if (options.length <= RESTRICT_K_DOUBLES) return options;
  const { keep, root = false } = opts;
  const byHint = rankByHint(position, side, options, opts.cache);
  const order = root ? gameOrder(position, opts)?.[side] : null;
  const { scored, cores: rankedCores } = order ? rankByGame(byHint, order) : byHint;

  const selection: ScoredOption[] = [];
  for (const group of rankedCores.slice(0, BASE_CORE_BUDGET)) {
    selection.push(mainVersion(group) ?? group[0]);
  }
  for (const group of rankedCores.slice(0, GIMMICK_CORE_BUDGET)) {
    for (const entry of group) {
      if (selection.length >= RESTRICT_K_DOUBLES) break;
      if (!selection.includes(entry)) selection.push(entry);
    }
  }
  const restricted = selection
    .sort((a, b) => a.index - b.index)
    .map(entry => entry.option);

  keepPlayedCore(options, restricted, scored, keep, bounds);
  if (root) coverEveryMove(restricted, scored, keep, bounds);
  return restricted;
}

const evolves = (choice: string): boolean => choice.split(/[ ,]+/).some(token => EVOLVE_TOKENS.has(token));

export function versionsByCore(scored: ScoredOption[]): ScoredOption[][] {
  const groups = new Map<string, ScoredOption[]>();
  for (const entry of scored) {
    const key = coreOf(entry.option.choice);
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  return [...groups.values()];
}

// Without its Mega version a pair is misread: Aurora Veil needs the Snow that only Froslass-Mega's Snow Warning brings.
export const mainVersion = (group: ScoredOption[]): ScoredOption | undefined =>
  group.filter(entry => evolves(entry.option.choice)).sort((a, b) => b.value - a.value)[0] ??
  group.find(entry => versionRank(entry.option.choice) === 1);

const partAt = (choice: string, slot: number): string => (choice.split(',')[slot] ?? '').trim();

const moveAt = (choice: string, slot: number): string | undefined => {
  const [verb, id] = partAt(choice, slot).split(' ');
  return verb === 'move' ? id : undefined;
};

const versionRank = (choice: string): number => evolves(choice) ? 2 : choice.split(/[ ,]+/).some(token => GIMMICK_TOKENS.has(token)) ? 0 : 1;

function coverEveryMove(
  restricted: ChoiceOption[],
  scored: ScoredOption[],
  keep: (PlayedAction | null)[] | undefined,
  bounds: (SlotBound | null)[] | undefined,
): void {
  const allowed = keep && bounds ? new Set(rowsWithinBounds(scored.map(entry => entry.option), keep, bounds)) : null;
  const better = (a: ScoredOption, b: ScoredOption): boolean =>
    versionRank(a.option.choice) === versionRank(b.option.choice) ? a.value > b.value : versionRank(a.option.choice) > versionRank(b.option.choice);
  const slots = Math.max(...scored.map(entry => entry.option.choice.split(',').length));
  for (let slot = 0; slot < slots; slot++) {
    const evolving = new Set(scored
      .filter(entry => (!allowed || allowed.has(entry.option)) && evolves(partAt(entry.option.choice, slot)))
      .map(entry => moveAt(entry.option.choice, slot)));
    const covers = (choice: string): boolean => !evolving.has(moveAt(choice, slot)) || evolves(partAt(choice, slot));
    const standing = new Set(restricted
      .filter(option => (!allowed || allowed.has(option)) && covers(option.choice)).map(option => moveAt(option.choice, slot)));
    const best = new Map<string, ScoredOption>();
    for (const entry of scored) {
      const id = moveAt(entry.option.choice, slot);
      if (!id || standing.has(id) || (allowed && !allowed.has(entry.option)) || !covers(entry.option.choice)) continue;
      const kept = best.get(id);
      if (!kept || better(entry, kept)) best.set(id, entry);
    }
    for (const entry of best.values()) restricted.push(entry.option);
  }
}

function keepPlayedCore(
  options: ChoiceOption[],
  restricted: ChoiceOption[],
  scored: ScoredOption[],
  keep: (PlayedAction | null)[] | undefined,
  bounds: (SlotBound | null)[] | undefined,
): void {
  if (!keep) return;
  const valueOf = new Map(scored.map(entry => [entry.option, entry.value]));
  const consistent = findConsistentOptions(options, keep);
  const held = bounds && keep.some((action, slot) => action === null && bounds[slot]?.gimmick) ? rowsWithinBounds(consistent, keep, bounds) : [];
  if (held.length > 0) {
    for (const option of held) if (!restricted.includes(option)) restricted.push(option);
    return;
  }
  const played = findPlayedOption(options, keep) ??
    (consistent.length > 0
      ? withinBounds(consistent, keep, bounds).reduce((a, b) => ((valueOf.get(b) ?? 0) > (valueOf.get(a) ?? 0) ? b : a))
      : null);
  if (played) {
    const playedCore = withoutOpenTargets(played.choice, keep);
    for (const option of options) {
      if (withoutOpenTargets(option.choice, keep) === playedCore && !restricted.includes(option)) restricted.push(option);
    }
  }
}

const withoutOpenTargets = (choice: string, keep: (PlayedAction | null)[]): string => coreOf(choice).split(', ')
  .map((part, slot) => keep[slot]?.kind === 'move' && keep[slot].targetLoc == null ? part.replace(/ -?\d+$/, '') : part)
  .join(', ');

/** Layers at which a layered hazard refuses another; only `onSideRestart` code says it, no Dex field. */
// oracle: packages/eval-engine/test/noop-moves-oracle.spec.ts
export const LAYER_CAPS: Record<string, number> = { spikes: 3, toxicspikes: 2 };

type Side = ReturnType<typeof positionBattle>['sides'][number];

/** Field moves that fail against a standing condition (`Side.addSideCondition`): clicking one is a pass. */
export function failsAgainstStanding(dex: ReturnType<typeof positionBattle>['dex'], moveId: string, own: Side, foe: Side): boolean {
  const move = dex.moves.get(moveId);
  if (!move.sideCondition) return false;
  const standing = (move.target === 'foeSide' ? foe : own).sideConditions[move.sideCondition] as { layers?: number } | undefined;
  // An onHitSide move (Quick Guard, Wide Guard) runs it either way and prints no failure.
  if (!standing || typeof (move as { onHitSide?: unknown }).onHitSide === 'function') return false;
  if (typeof (dex.conditions.get(move.sideCondition) as { onSideRestart?: unknown }).onSideRestart !== 'function') return true;
  const cap = LAYER_CAPS[move.sideCondition];
  return cap !== undefined && (standing.layers ?? 0) >= cap;
}

// From the battle's own ruleTable, or the settings flag (custom-game reconstructions lose their @@@ suffix).
// Rest-sleeps do not trip the real clause; the filter accepts that rare false drop.
function sleepClauseActive(battle: ReturnType<typeof positionBattle>, sleepClause: boolean | undefined): boolean {
  return sleepClause === true || battle.ruleTable?.has('sleepclausemod') === true;
}

function dropNoopMoves(
  battle: ReturnType<typeof positionBattle>,
  side: 'p1' | 'p2',
  options: ChoiceOption[],
  sleepClause?: boolean,
): ChoiceOption[] {
  const own = battle.sides[sideIndex(side)];
  const foe = battle.sides[side === 'p1' ? 1 : 0];
  const foeBody = foe.active.find(body => body && !body.fainted);
  const foeSleeps = sleepClauseActive(battle, sleepClause) &&
    foe.pokemon.some(pokemon => !pokemon.fainted && pokemon.status === 'slp');
  const filtered = options.filter(option => {
    if (!option.choice.startsWith('move ')) return true;
    const moveId = option.choice.split(' ')[1];
    if (foeSleeps && battle.dex.moves.get(moveId).status === 'slp') return false;
    const body = own.active[0];
    return !failsAgainstStanding(battle.dex, moveId, own, foe) && !(body && foeBody && refusedByBody(battle, body, foeBody, moveId, sleepClause === true));
  });
  return filtered.length > 0 ? filtered : options;
}

function dropRefusedParts(battle: ReturnType<typeof positionBattle>, side: 'p1' | 'p2', options: ChoiceOption[], sleepClause?: boolean): ChoiceOption[] {
  const own = battle.sides[sideIndex(side)];
  const foeBody = battle.sides[side === 'p1' ? 1 : 0].active.find(body => body && !body.fainted);
  if (!foeBody) return options;
  const parts = options.map(option => option.choice.split(',').map(part => part.trim()));
  const refused = new Map<string, boolean>();
  const refusedAt = (slot: number, part: string): boolean => {
    const key = `${slot}:${part}`;
    let answer = refused.get(key);
    if (answer === undefined) {
      const body = own.active[slot];
      const [verb, moveId] = part.split(' ');
      refused.set(key, answer = verb === 'move' && !!body && !body.fainted && refusedByBody(battle, body, foeBody, moveId, sleepClause === true));
    }
    return answer;
  };
  const starved = new Set<number>();
  for (let slot = 0; slot < Math.max(...parts.map(each => each.length)); slot++) {
    if (parts.every(each => each[slot] === undefined || refusedAt(slot, each[slot]))) starved.add(slot);
  }
  const kept = options.filter((_option, index) => parts[index].every((part, slot) => starved.has(slot) || !refusedAt(slot, part)));
  return kept.length > 0 ? kept : options;
}

interface ListOptions {
  tera?: TeraAllowance; keep?: (PlayedAction | null)[]; sleepClause?: boolean; played?: EvalSettings['keepPlayed']; root?: boolean;
  /** The root's rows when another part of the same search made them (choices); one unknown choice voids them. */
  given?: readonly string[];
  order?: RootList | null;
  cache?: MatchupCache;
}

/** Every option of a side that the simulator takes and does not refuse, before any cut; it plays nothing. */
export function legalList(position: SimPosition, side: 'p1' | 'p2', opts: ListOptions): ChoiceOption[] {
  const options = legalChoices(position, side, { tera: opts.tera, partner: opts.keep });
  const refuse = isCombined(options) ? dropRefusedParts : dropNoopMoves;
  return refuse(positionBattle(position), side, options, opts.sleepClause);
}

function namedOptions(options: ChoiceOption[], choices: readonly string[]): ChoiceOption[] | null {
  const byChoice = new Map(options.map(option => [option.choice, option]));
  const named = choices.flatMap(choice => byChoice.get(choice) ?? []);
  return named.length === choices.length && named.length > 0 ? named : null;
}

export function searchOptions(position: SimPosition, side: 'p1' | 'p2', opts: ListOptions = {}): ChoiceOption[] {
  const options = legalList(position, side, opts);
  if (!isCombined(options)) return options;
  const given = opts.root && opts.given ? namedOptions(options, opts.given) : null;
  if (given) return given;
  const bounds = opts.keep?.some(action => action === null) ? playedBoundsOf(positionBattle(position), opts.played)?.[side] : undefined;
  return restrictCombined(position, side, options, bounds, opts);
}

/** Root singles only: a pivot move plus its incoming Pokémon is one option; the battle's Dex says which moves pivot. */
export function expandPivotPairs(position: SimPosition, side: 'p1' | 'p2', options: ChoiceOption[]): ChoiceOption[] {
  if (isCombined(options)) return options;
  const battle = positionBattle(position);
  const pivots = (option: ChoiceOption) => option.choice.startsWith('move ') && isPivotMove(battle.dex, option.choice.split(' ')[1]);
  if (!options.some(pivots)) return options;
  const sideState = battle.sides[sideIndex(side)];
  const bench = sideState.pokemon
    .map((pokemon, index) => ({ pokemon, slot: index + 1 }))
    .filter(({ pokemon }) => !pokemon.isActive && !pokemon.fainted);
  if (bench.length === 0) return options;
  const expanded: ChoiceOption[] = [];
  for (const option of options) {
    if (!pivots(option)) {
      expanded.push(option);
      continue;
    }
    for (const { pokemon, slot } of bench) {
      expanded.push({
        choice: `${option.choice} > switch ${slot}`,
        label: `${option.label} → ${pokemon.species.name}`,
      });
    }
  }
  return expanded;
}

/** Caps a wide option list for sub-searches: every base move stays, Tera variants and switches compete by hints. */
export function restrictOptions(position: SimPosition, side: 'p1' | 'p2', options: ChoiceOption[]): ChoiceOption[] {
  if (options.length <= RESTRICT_K) return options;

  const isBaseMove = (option: ChoiceOption) =>
    option.choice.startsWith('move ') && !option.choice.endsWith(' terastallize');
  const baseMoves = options.filter(isBaseMove);
  const rest = options.filter(option => !isBaseMove(option));

  const restHints = singlesOptionHints(position, side, rest);
  const kept = rest
    .map((option, index) => ({ option, index, value: restHints[index] }))
    .sort((a, b) => b.value - a.value || a.index - b.index)
    .slice(0, Math.max(0, RESTRICT_K - baseMoves.length))
    .sort((a, b) => a.index - b.index)
    .map(entry => entry.option);
  return [...baseMoves, ...kept];
}
