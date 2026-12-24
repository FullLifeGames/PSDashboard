import { Protocol } from '@pkmn/protocol';
import { choiceItems } from '../dex-facts/index.ts';
import { isStruggle, toId } from '../ids.ts';
import { ppUsedOf } from '../protocol/parser-state.ts';
import { dexOf, type RulesDex } from '../rules-dex.ts';
import { blockedMoves, blocksMoves, clickableMoves } from '../sim-ask/blocked-moves.ts';
import { itemSetValue } from '../team-info.ts';
import { itemClauseLimit } from '../team/inferred-items.ts';
import type { BlockScene, RevealedPokemonInfo } from '../types.ts';
import { clientPokemon } from './client-facts.ts';
import { noteItemTell } from './contact-tell.ts';
import { canHaveDancer, findPokemon, ruleOut, type InferrerState } from './inferrer-state.ts';
import { arg, hasKw, identOf, keyOf, type LogLine } from './log-line.ts';
import { maxPpOf } from './pp-trigger.ts';

// Four moves to a set: 10,569 of 10,596 open sheets; the others are Kangaskhan and Ditto.
const SET_MOVES = 4;

interface Stint {
  // `ran`: own moves since the entry or the last item handed over; `stopped`: the clicks a |cant| line names.
  ran: string[];
  stopped: string[];
  acted: boolean;
  ateBerry: boolean;
  named: Map<string, string>;
}

interface StandingBody {
  ident: string;
  scene: BlockScene;
  /** '' for an item it lost, undefined while its own never showed. */
  held: string | undefined;
  lockedInto: string | null;
  spent: string[];
  /** The client misses the Pressure on a move the forme turned into a spread one (Tera Starstorm). */
  mayBeSpent: string[];
  imprisoners: string[];
}

export interface StruggleWatch {
  relevant: boolean;
  stints: Map<string, Stint>;
  moves: Map<string, Set<string>>;
  standing: Map<string, StandingBody>;
  seen: StandingBody[];
}

const isStruggleLine = (line: LogLine): boolean => line.cmd === 'move' && isStruggle(arg(line, 2));

function newWatch(state: InferrerState): StruggleWatch {
  const relevant = state.lines.some(line => isStruggleLine(line) && identOf(arg(line, 1))?.side === state.opponentSide);
  return { relevant, stints: new Map(), moves: new Map(), standing: new Map(), seen: [] };
}

const newStint = (): Stint => ({ ran: [], stopped: [], acted: false, ateBerry: false, named: new Map() });

function stintOf(watch: StruggleWatch, ident: string): Stint {
  const stint = watch.stints.get(keyOf(ident)) ?? newStint();
  watch.stints.set(keyOf(ident), stint);
  return stint;
}

function noteMove(state: InferrerState, watch: StruggleWatch, line: LogLine) {
  const ident = arg(line, 1);
  if (hasKw(line, 'from') || isStruggleLine(line)) return;
  const id = toId(arg(line, 2));
  const stint = stintOf(watch, ident);
  stint.ran.push(id);
  stint.acted = true;
  if (!clientPokemon(state, ident)?.volatiles.transform) watch.moves.set(keyOf(ident), (watch.moves.get(keyOf(ident)) ?? new Set()).add(id));
}

function noteItem(state: InferrerState, watch: StruggleWatch, line: LogLine) {
  const stint = stintOf(watch, arg(line, 1));
  if (line.cmd === '-enditem') stint.ateBerry ||= hasKw(line, 'eat') && !!dexOf(state).items.get(arg(line, 2)).isBerry;
  else if (state.swappedIdents.has(arg(line, 1))) stint.ran = stint.stopped = [];
}

function noteStint(state: InferrerState, watch: StruggleWatch, line: LogLine) {
  if (line.cmd === 'switch' || line.cmd === 'drag') watch.stints.set(keyOf(arg(line, 1)), newStint());
  else if (line.cmd === 'move') noteMove(state, watch, line);
  else if (line.cmd === '-item' || line.cmd === '-enditem') noteItem(state, watch, line);
  else if (line.cmd === '-start' && arg(line, 3)) stintOf(watch, arg(line, 1)).named.set(toId(Protocol.parseEffect(arg(line, 2)).name), toId(arg(line, 3)));
  else if (line.cmd === 'cant') {
    const stint = stintOf(watch, arg(line, 1));
    stint.acted = true;
    if (arg(line, 3)) stint.stopped.push(toId(arg(line, 3)));
  }
}

type ClientPokemon = NonNullable<ReturnType<typeof clientPokemon>>;

function spentOf(dex: RulesDex, mon: ClientPokemon, perUse: number): string[] {
  return Object.entries(ppUsedOf(mon) ?? {}).filter(([name, used]) => {
    const max = maxPpOf(dex, name);
    return max !== null && (typeof used === 'number' ? used : used[1]) * perUse >= max;
  }).map(([name]) => toId(name));
}

function effectsOf(dex: RulesDex, mon: ClientPokemon, stint: Stint): BlockScene['effects'] {
  // The line of Encore names no move: it holds the last one.
  const held = (id: string) => stint.named.get(id) ?? stint.ran.at(-1);
  return Object.keys(mon.volatiles).filter(id => blocksMoves(dex, id)).map(id => ({ id, ...(held(id) ? { move: held(id) } : {}) }));
}

const heldNow = (mon: ClientPokemon): string | undefined => mon.item || (mon.lastItem ? '' : undefined);

function standingBody(state: InferrerState, watch: StruggleWatch, mon: ClientPokemon): StandingBody {
  const dex = dexOf(state);
  const stint = stintOf(watch, mon.ident);
  const foes = clientFoes(state).filter(foe => Object.keys(foe.volatiles).some(id => foeBlocks(dex, id)));
  const fields = Object.keys(state.hitWalk!.battle.field.pseudoWeather).filter(id => blocksMoves(dex, id));
  const clicks = new Set([...stint.ran, ...stint.stopped]);
  return {
    ident: mon.ident, held: heldNow(mon), spent: spentOf(dex, mon, 1), mayBeSpent: spentOf(dex, mon, 2), imprisoners: foes.map(foe => keyOf(foe.ident)),
    lockedInto: stint.ran.length > 0 && clicks.size === 1 && !canHaveDancer(state, mon.ident) ? stint.ran[0] : null,
    scene: {
      ...(stint.ran.length > 0 ? { first: stint.ran[0], last: stint.ran.at(-1) } : {}),
      ...(stint.acted ? { acted: true } : {}), ...(stint.ateBerry ? { ateBerry: true } : {}),
      effects: effectsOf(dex, mon, stint), ...(fields.length > 0 ? { fields } : {}),
      ...(foes.length > 0 ? { foeEffects: [...new Set(foes.flatMap(foe => Object.keys(foe.volatiles)))].filter(id => foeBlocks(dex, id)) } : {}),
    },
  };
}

const foeBlocks = (dex: RulesDex, id: string): boolean => 'onFoeDisableMove' in dex.conditions.get(id);

const clientActives = (state: InferrerState, side: 'p1' | 'p2'): ClientPokemon[] =>
  state.hitWalk!.battle[side].active.filter((mon): mon is ClientPokemon => !!mon && !mon.fainted);

const clientFoes = (state: InferrerState): ClientPokemon[] => clientActives(state, state.opponentSide === 'p1' ? 'p2' : 'p1');

/** Keeps what stands on each body at the turn's request: there the simulator decides on Struggle. */
export function watchStruggles(state: InferrerState, line: LogLine) {
  const watch = (state.struggles ??= newWatch(state));
  if (!watch.relevant) return;
  noteStint(state, watch, line);
  if (line.cmd === 'turn' && state.hitWalk) {
    const bodies = clientActives(state, state.opponentSide).filter(mon => !mon.volatiles.transform);
    watch.standing = new Map(bodies.map(mon => [keyOf(mon.ident), standingBody(state, watch, mon)]));
  } else if (isStruggleLine(line)) {
    const body = watch.standing.get(keyOf(arg(line, 1)));
    if (body) watch.seen.push(body);
  }
}

interface Reader {
  dex: RulesDex;
  body: StandingBody;
  info: RevealedPokemonInfo;
  scene: BlockScene;
  shown: string[];
  open: number;
  held: string;
  ability: string;
}

// A move an effect names (Disable; Imprison, whose user's own Imprison the body lacks) or a move's own rule (Belch)
// fills no open slot; a class of moves does (Taunt).
function explains({ dex, shown, open, scene }: Reader, item: string, ability: string, spent: readonly string[]): boolean {
  const blocked = blockedMoves(dex, { ...scene, item, ability });
  const ownRule = blockedMoves(dex, { last: scene.last, acted: scene.acted, ateBerry: scene.ateBerry });
  if (!blocked || !ownRule || !shown.every(id => blocked.has(id) || spent.includes(id))) return false;
  return [...blocked].filter(id => !ownRule.has(id) && !shown.includes(id) && !scene.foeEffects?.includes(id)).length >= open;
}

function openAbilities(state: InferrerState, dex: RulesDex, info: RevealedPokemonInfo): string[] {
  const known = toId(info.ability.value);
  if (known) return [known];
  const own = Object.values(dex.species.get(info.species.replace(/-\*$/, '')).abilities ?? {}) as string[];
  const all = state.freeAbilities ? dex.abilities.all().map(entry => entry.name) : own;
  return all.map(toId).filter(id => id && !info.ruledOut?.abilities.includes(id));
}

function lockItems(state: InferrerState, { dex, info }: Reader, limit: number): string[] {
  const others = [...state.pokemonMap.values()].filter(mon => mon !== info && mon.item.source === 'revealed').map(mon => toId(itemSetValue(mon.item.value)));
  return [...choiceItems(dex)].filter(id => {
    const entry = dex.items.get(id);
    return entry.gen <= dex.gen && !entry.isNonstandard && !info.ruledOut?.items.includes(id) && others.filter(other => other === id).length < limit;
  });
}

function readerOf(watch: StruggleWatch, body: StandingBody, info: RevealedPokemonInfo, dex: RulesDex, abilities: string[]): Reader {
  const shown = info.moves.filter(move => move.source === 'revealed').map(move => dex.moves.get(move.name).id as string);
  const foeMoves = [...new Set(body.imprisoners.flatMap(foe => [...watch.moves.get(foe) ?? []]))];
  return {
    dex, body, info, shown, open: Math.max(0, SET_MOVES - shown.length), scene: { ...body.scene, ...(foeMoves.length > 0 ? { foeMoves } : {}) },
    held: body.held ?? toId(itemSetValue(info.item.value)), ability: abilities.length === 1 ? abilities[0] : '',
  };
}

function locksOf(state: InferrerState, reader: Reader, abilities: string[], limit: number): { items: string[]; abilities: string[] } {
  const { body, dex, held, ability } = reader;
  if (body.lockedInto === null) return { items: [], abilities: [] };
  // An Imprison may hold a move its user never showed.
  const spent = [...body.mayBeSpent, ...(body.imprisoners.length > 0 ? [body.lockedInto] : [])];
  return {
    items: held || body.held === '' ? [] : lockItems(state, reader, limit).filter(item => explains(reader, item, ability, spent)),
    abilities: ability ? [] : abilities.filter(id => 'onDisableMove' in dex.abilities.get(id) && explains(reader, held, id, spent)),
  };
}

function proveLock(state: InferrerState, { dex, info, body, scene }: Reader, nickname: string, locks: string[]) {
  (info.struggles ??= []).push({ locks, lockOnly: true, scene, blockedMoveIds: [] });
  for (const item of dex.items.all()) if (item.exists && !locks.includes(item.id)) ruleOut(state, nickname, 'items', item.id);
  if (locks.length > 1) return;
  const detail = `Struggled while ${dex.moves.get(body.lockedInto!).name} was blocked`;
  noteItemTell(state, info, { id: locks[0], name: dex.items.get(locks[0]).name, detail });
}

function readStruggle(state: InferrerState, watch: StruggleWatch, body: StandingBody, limit: number) {
  const dex = dexOf(state);
  const nickname = identOf(body.ident)!.name.trim();
  const info = findPokemon(state, nickname);
  if (!info) return;
  const abilities = openAbilities(state, dex, info);
  const reader = readerOf(watch, body, info, dex, abilities);
  const { open, held, ability } = reader;
  const locks = locksOf(state, reader, abilities, limit);
  if (explains(reader, held, ability, body.spent)) {
    const scene = { ...reader.scene, ...(held ? { item: held } : {}), ...(ability ? { ability } : {}) };
    // Encore on a blocked move blocks every move of the game: any set struggles.
    const blockedMoveIds = [...blockedMoves(dex, scene)!];
    const anySet = blockedMoveIds.length === clickableMoves(dex).length;
    if (open > 0 && !anySet && locks.abilities.length === 0) (info.struggles ??= []).push({ locks: locks.items, scene, blockedMoveIds });
  } else if (locks.items.length > 0 && locks.abilities.length === 0) proveLock(state, reader, nickname, locks.items);
  else if (locks.items.length === 0 && locks.abilities.length > 0) {
    for (const id of abilities) if (!locks.abilities.includes(id)) ruleOut(state, nickname, 'abilities', id);
  }
}

/** Reads every logged Struggle against the whole log: the item it proves, or the moves the set can still hold. */
export function readStruggles(state: InferrerState, log: string) {
  const watch = state.struggles;
  if (!watch?.seen.length) return;
  const limit = itemClauseLimit(log) ?? Infinity;
  for (const body of watch.seen) readStruggle(state, watch, body, limit);
}
