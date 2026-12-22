import type { BoostsTable, Pokemon } from '@pkmn/sim';
import { boostedFraction, pairThreat, singleMoveFraction } from '../eval-function.ts';
import { DamageContext } from '../score/damage-context.ts';
import { positionBattle, type ChoiceOption, type SimPosition } from '../forward-model.ts';
import { forkBattle } from '../forward/position.ts';
import { bodyAsClicked } from '../calc/tera-click.ts';
import { RULE_MOVES } from '../move-use.ts';
import { shieldsFromHits, shieldsSide } from '../dex-facts/protect.ts';
import { sideIndex } from '@fulllifegames/replay-core';
import { bodyInView, callHandler, firstTurnOnly, guarded, isolated, protectorStops } from '../sim-ask/index.ts';


export const isCombined = (options: ChoiceOption[]) => options.some(option => option.choice.includes(','));

const SUPPORT_HINT = 0.25;
const FLINCH_BONUS = 0.3;
const PAIR_KO_BONUS = FLINCH_BONUS;
const SETUP_HORIZON = 2;
const SPREAD_FACTOR = 0.75;

const clampStage = (stage: number) => Math.max(-6, Math.min(6, stage));

interface HintBoard {
  position: SimPosition;
  side: 'p1' | 'p2';
  battle: ReturnType<typeof positionBattle>;
  sideState: ReturnType<typeof positionBattle>['sides'][number];
  foeActives: (Pokemon | null)[];
  foes: Pokemon[];
  actors: Pokemon[];
  damage: DamageContext;
}

const threatOf = (damage: DamageContext, attacker: Pokemon, defender: Pokemon) =>
  pairThreat(attacker, defender, damage.battle, undefined, undefined, damage);

function hintBoard(position: SimPosition, side: 'p1' | 'p2', battle = positionBattle(position)): HintBoard {
  const sideState = battle.sides[sideIndex(side)];
  const foeActives = sideState.foe.active;
  const foes = foeActives.filter((foe): foe is Pokemon => !!foe && !foe.fainted);
  const actors = sideState.active.filter((active): active is Pokemon => !!active && !active.fainted);
  return { position, side, battle, sideState, foeActives, foes, actors, damage: new DamageContext(battle) };
}

type HintDex = HintBoard['battle']['dex'];
type DexMove = ReturnType<HintDex['moves']['get']>;

/** A self-targeted move whose volatile has the redirect handler (Follow Me, Rage Powder); doubles-pair-hints.spec.ts */
export function redirectsFoes(dex: HintDex, move: DexMove): boolean {
  return move.target === 'self' && !!move.volatileStatus && 'onFoeRedirectTarget' in dex.conditions.get(move.volatileStatus);
}

/** The moves that stop hits on their user or its side, by dex-facts/protect.ts; test/side-protector-hints.spec.ts. */
export { shieldsFromHits, shieldsSide };

export { protectorStops };

const STAGES = ['atk', 'def', 'spa', 'spd', 'spe', 'accuracy', 'evasion'] as const;

/** The stages a status move gives its user: `self.boosts`, and `boosts` only for the targets 'self' and 'allies'. */
export function ownStages(move: DexMove): Partial<BoostsTable> | null {
  const onUser = move.target === 'self' || move.target === 'allies' ? move.boosts : null;
  const self = move.self?.boosts;
  if (!onUser && !self) return null;
  const stages: Partial<BoostsTable> = {};
  for (const stat of STAGES) {
    const stage = (onUser?.[stat] ?? 0) + (self?.[stat] ?? 0);
    if (stage) stages[stat] = stage;
  }
  return Object.keys(stages).length > 0 ? stages : null;
}

function setupEquity(board: HintBoard, attacker: Pokemon, moveId: string): number {
  const { battle, foes, damage } = board;
  const boosts = ownStages(battle.dex.moves.get(moveId));
  if (!boosts) return 0;
  const stages: Partial<BoostsTable> = {};
  for (const stat of STAGES) stages[stat] = clampStage(attacker.boosts[stat] + (boosts[stat] ?? 0));
  let equity = 0;
  for (const foe of foes) {
    const threat = threatOf(damage, attacker, foe);
    const now = boostedFraction(threat, attacker, foe);
    const then = boostedFraction(threat, attacker, foe, stages);
    equity = Math.max(equity, (then - now) * SETUP_HORIZON);
  }
  return equity;
}

function switchHint(board: HintBoard, tokens: string[]): number {
  const { damage, sideState, foes } = board;
  const candidate = sideState.pokemon[parseInt(tokens[1], 10) - 1];
  if (!candidate || foes.length === 0) return 0;
  return Math.max(...foes.map(foe =>
    boostedFraction(threatOf(damage, candidate, foe), candidate, foe) -
    boostedFraction(threatOf(damage, foe, candidate), foe, candidate)));
}

function asClicked<T>(attacker: Pokemon, clicked: boolean, ask: () => T): T {
  if (!clicked || attacker.terastallized || !attacker.teraType) return ask();
  attacker.terastallized = attacker.teraType;
  try {
    return ask();
  } finally {
    attacker.terastallized = undefined;
  }
}

interface ClickedTwin {
  battle: ReturnType<typeof positionBattle>;
  mon: Pokemon;
  board: HintBoard | null;
}

// The twin is a fork of the position whose body the simulator's terastallize ran on, kept per body: the position never
// changes and is never written. Null where the click keeps the forme.
const clickedTwins = new WeakMap<Pokemon, ClickedTwin | null>();

function clickedTwin(position: SimPosition, side: 'p1' | 'p2', mon: Pokemon): ClickedTwin | null {
  let twin = clickedTwins.get(mon);
  if (twin === undefined) {
    twin = formeClick(position, side, mon);
    clickedTwins.set(mon, twin);
  }
  return twin;
}

function formeClick(position: SimPosition, side: 'p1' | 'p2', mon: Pokemon): ClickedTwin | null {
  if (mon.terastallized || !mon.teraType) return null;
  const battle = positionBattle(position);
  if (bodyAsClicked(battle, mon, true).species === mon.species.name) return null;
  const fork = forkBattle(position, '1,2,3,4');
  const twinMon = fork.sides[sideIndex(side)].pokemon[battle.sides[sideIndex(side)].pokemon.indexOf(mon)];
  fork.actions.terastallize(twinMon);
  return { battle: fork, mon: twinMon, board: null };
}

function twinBoard(twin: ClickedTwin, position: SimPosition, side: 'p1' | 'p2'): HintBoard {
  twin.board ??= hintBoard(position, side, twin.battle);
  return twin.board;
}

function targetAtUse(board: HintBoard, attacker: Pokemon, move: DexMove, victim: Pokemon | undefined = board.foes[0]): DexMove['target'] {
  const handler = RULE_MOVES.has(move.id) ? (move as { onModifyMove?: unknown }).onModifyMove : undefined;
  if (typeof handler !== 'function') return move.target;
  const { battle } = board;
  const active = battle.dex.getActiveMove(move.id);
  const view = isolated(battle);
  const answered = guarded(battle, [move], () =>
    callHandler(handler as (this: unknown, move: unknown, user: Pokemon, target: Pokemon | undefined) => void, view,
      [active, bodyInView(view, attacker), victim && bodyInView(view, victim)]));
  return answered.ok ? active.target : move.target;
}

function deniedDamage(board: HintBoard, protector: DexMove, covered: Pokemon[]): number {
  const { battle, foes } = board;
  let most = 0;
  for (const foe of foes) {
    for (const slot of foe.moveSlots) {
      const move = battle.dex.moves.get(slot.id);
      if (slot.pp <= 0 || slot.disabled || !move.exists || move.category === 'Status') continue;
      let summed = 0;
      let largest = 0;
      let spread = false;
      for (const body of covered) {
        const attack = battle.dex.getActiveMove(move.id);
        attack.target = targetAtUse(board, foe, move, body);
        if (!protectorStops(battle, protector, attack, foe, body)) continue;
        spread = attack.target === 'allAdjacentFoes' || attack.target === 'allAdjacent';
        const denied = Math.min(singleMoveFraction(foe, body, move.id, battle, board.damage) * (spread ? SPREAD_FACTOR : 1), body.hp / body.maxhp);
        summed += denied;
        largest = Math.max(largest, denied);
      }
      most = Math.max(most, spread ? summed : largest);
    }
  }
  return most;
}

interface PartRead {
  hint: number;
  foeSlot: number;
  foeHp: number;
  damage: number;
  attack: number;
  redirect: boolean;
  tempo: number;
}

const plainRead = (hint: number): PartRead => ({ hint, foeSlot: 0, foeHp: 0, damage: 0, attack: 0, redirect: false, tempo: 0 });

function pairOnlyKo(board: HintBoard, mon: Pokemon): boolean {
  const hits = board.foes.map(foe => boostedFraction(threatOf(board.damage, foe, mon), foe, mon));
  const hp = mon.hp / mon.maxhp;
  return hits.length > 1 && hits.every(hit => hit < hp) && hits.reduce((sum, hit) => sum + hit, 0) >= hp;
}

function moveHint(board: HintBoard, tokens: string[], partIndex: number): PartRead {
  const attacker = board.actors[partIndex];
  if (!attacker || board.foes.length === 0) return plainRead(0);
  const clicks = tokens.includes('terastallize');
  const twin = clicks ? clickedTwin(board.position, board.side, attacker) : null;
  if (twin) return moveHintOf(twinBoard(twin, board.position, board.side), tokens, twin.mon);
  return asClicked(attacker, clicks, () => moveHintOf(board, tokens, attacker));
}

function moveHintOf(board: HintBoard, tokens: string[], attacker: Pokemon): PartRead {
  const { battle, foes } = board;
  const move = battle.dex.moves.get(tokens[1]);
  if (move.category === 'Status') {
    const read = plainRead(Math.max(SUPPORT_HINT, setupEquity(board, attacker, tokens[1])));
    read.redirect = redirectsFoes(battle.dex, move);
    if (shieldsFromHits(battle.dex, move)) read.tempo = pairOnlyKo(board, attacker) ? PAIR_KO_BONUS : Math.min(PAIR_KO_BONUS, deniedDamage(board, move, [attacker]));
    if (shieldsSide(battle.dex, move)) read.tempo = Math.min(PAIR_KO_BONUS, deniedDamage(board, move, board.actors));
    return read;
  }
  const target = targetAtUse(board, attacker, move);
  if (target === 'allAdjacentFoes' || target === 'allAdjacent') {
    const spread = foes.reduce((sum, foe) => sum + singleMoveFraction(attacker, foe, tokens[1], battle, board.damage), 0) * SPREAD_FACTOR;
    return { ...plainRead(spread), attack: spread };
  }
  const targetLoc = tokens.length > 2 ? parseInt(tokens[2], 10) : NaN;
  // A move aimed at the own partner (Pollen Puff's heal, a U-turn into it) is support, not foe damage.
  if (targetLoc < 0) return plainRead(SUPPORT_HINT);
  return aimedRead(board, tokens, attacker, targetLoc);
}

function aimedRead(board: HintBoard, tokens: string[], attacker: Pokemon, targetLoc: number): PartRead {
  const { battle, foeActives, foes } = board;
  let damage: number;
  let foe: Pokemon | undefined;
  if (Number.isFinite(targetLoc) && targetLoc > 0) {
    const aimed = foeActives[targetLoc - 1];
    foe = aimed && !aimed.fainted ? aimed : undefined;
    damage = foe ? singleMoveFraction(attacker, foe, tokens[1], battle, board.damage) : 0;
  } else {
    damage = Math.max(...foes.map(each => singleMoveFraction(attacker, each, tokens[1], battle, board.damage)));
    if (foes.length === 1) foe = foes[0];
  }
  const opens = firstTurnOnly(battle.dex, tokens[1]) && battle.dex.moves.get(tokens[1]).secondary?.volatileStatus === 'flinch';
  const hint = opens && attacker.activeMoveActions === 0 ? damage + FLINCH_BONUS : damage;
  const read: PartRead = { ...plainRead(hint), attack: hint };
  if (foe) {
    read.foeSlot = foeActives.indexOf(foe) + 1;
    read.foeHp = foe.hp / foe.maxhp;
    read.damage = damage;
  }
  return read;
}

function partRead(board: HintBoard, part: string, partIndex: number): PartRead {
  const tokens = part.trim().split(' ');
  if (tokens[0] === 'switch') return plainRead(switchHint(board, tokens));
  if (tokens[0] !== 'move') return plainRead(0);
  return moveHint(board, tokens, partIndex);
}

function pairTerms(reads: PartRead[]): number {
  if (reads.length !== 2) return 0;
  const [a, b] = reads;
  let extra = a.tempo + b.tempo;
  if (a.redirect) extra += Math.max(0, b.attack - a.hint);
  if (b.redirect) extra += Math.max(0, a.attack - b.hint);
  if (a.foeSlot > 0 && a.foeSlot === b.foeSlot && a.damage > 0 && b.damage > 0) {
    const hp = a.foeHp;
    if (a.damage < hp && b.damage < hp && a.damage + b.damage >= hp) extra += PAIR_KO_BONUS;
  }
  return extra;
}

// A hint that reads a body on other terms restores it, so the position's battle never changes.
const partHints = new WeakMap<SimPosition, Map<string, PartRead>>();

function partMemo(position: SimPosition): Map<string, PartRead> {
  let memo = partHints.get(position);
  if (!memo) {
    memo = new Map();
    partHints.set(position, memo);
  }
  return memo;
}

export function combinedOptionHints(
  position: SimPosition,
  side: 'p1' | 'p2',
  options: ChoiceOption[],
): number[] {
  const memo = partMemo(position);
  let board: HintBoard | null = null;
  return options.map(option => {
    const reads = option.choice.split(',').map((part, partIndex) => {
      const key = `${side}:${partIndex}:${part}`;
      let read = memo.get(key);
      if (read === undefined) {
        board ??= hintBoard(position, side);
        read = partRead(board, part, partIndex);
        memo.set(key, read);
      }
      return read;
    });
    return reads.reduce((sum, read) => sum + read.hint, 0) + pairTerms(reads);
  });
}

export function singlesOptionHints(position: SimPosition, side: 'p1' | 'p2', options: ChoiceOption[]): number[] {
  const battle = positionBattle(position);
  const sideState = battle.sides[sideIndex(side)];
  const opponent = battle.sides[side === 'p1' ? 1 : 0].active[0];
  const active = sideState.active[0];
  const damage = new DamageContext(battle);
  const hint = (option: ChoiceOption): number => {
    if (option.choice === 'wait') return 0;
    if (!opponent || opponent.fainted) return 0;
    if (option.choice.startsWith('move ')) {
      if (!active || active.fainted) return 0;
      const clicks = option.choice.endsWith(' terastallize');
      const moveId = option.choice.split(' ')[1];
      const twin = clicks ? clickedTwin(position, side, active) : null;
      if (twin) return singleMoveFraction(twin.mon, twin.battle.sides[side === 'p1' ? 1 : 0].active[0], moveId, twin.battle);
      return asClicked(active, clicks, () => singleMoveFraction(active, opponent, moveId, battle, damage));
    }
    const slot = parseInt(option.choice.split(' ')[1], 10);
    const candidate = sideState.pokemon[slot - 1];
    if (!candidate) return 0;
    return boostedFraction(threatOf(damage, candidate, opponent), candidate, opponent) -
      boostedFraction(threatOf(damage, opponent, candidate), opponent, candidate);
  };
  return options.map(hint);
}

export function optionHints(position: SimPosition, side: 'p1' | 'p2', options: ChoiceOption[]): number[] {
  if (isCombined(options)) return combinedOptionHints(position, side, options);
  return singlesOptionHints(position, side, options);
}
