import type { BoostsTable, Pokemon } from '@pkmn/sim';
import { boostedFraction, type MatchupCache } from '../eval-function.ts';
import { takenTogether } from '../score/field-pair.ts';
import { firstBlow, firstHit } from '../score/first-hit.ts';
import { bestMoveId, moveFractionNow, threatGetter, type ThreatGetter } from '../score/threat.ts';
import { DamageContext } from '../score/damage-context.ts';
import { isSpread, targetAtUse } from '../score/damage-step.ts';
import { positionBattle, type ChoiceOption, type SimPosition } from '../forward-model.ts';
import { forkBattle } from '../forward/position.ts';
import { bodyAsClicked } from '../calc/tera-click.ts';
import { shieldsFromHits, shieldsSide } from '../dex-facts/protect.ts';
import { sideIndex } from '@fulllifegames/replay-core';
import { firstTurnOnly, protectorStops } from '../sim-ask/index.ts';


export const isCombined = (options: ChoiceOption[]) => options.some(option => option.choice.includes(','));

const SUPPORT_HINT = 0.25;
const FLINCH_BONUS = 0.3;
const PAIR_KO_BONUS = FLINCH_BONUS;
const SETUP_HORIZON = 2;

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
  cache: MatchupCache | undefined;
  threat: ThreatGetter;
}

interface Clicked { hit: number; blow: number; capped?: true }

function clickedHit(damage: DamageContext, attacker: Pokemon, defender: Pokemon, moveId: string): Clicked {
  return asFirst(damage, attacker, defender, moveId, moveFractionNow(attacker, defender, moveId, damage));
}

function asFirst(damage: DamageContext, attacker: Pokemon, defender: Pokemon, moveId: string | null, hit: number): Clicked {
  const hp = defender.hp / defender.maxhp;
  const first = hit > 0 && moveId ? firstHit(damage, attacker, defender, moveId, hp) : undefined;
  return { hit, blow: firstBlow(hit, hp, first), capped: first?.capped };
}

const clickedDamage = (damage: DamageContext, attacker: Pokemon, defender: Pokemon, moveId: string): number => clickedHit(damage, attacker, defender, moveId).blow;

function hintBoard(position: SimPosition, side: 'p1' | 'p2', damage: DamageContext, cache: MatchupCache | undefined): HintBoard {
  const { battle } = damage;
  const sideState = battle.sides[sideIndex(side)];
  const foeActives = sideState.foe.active;
  const foes = foeActives.filter((foe): foe is Pokemon => !!foe && !foe.fainted);
  const actors = sideState.active.filter((active): active is Pokemon => !!active && !active.fainted);
  return { position, side, battle, sideState, foeActives, foes, actors, damage, cache, threat: threatGetter(battle, cache, damage) };
}

type HintDex = HintBoard['battle']['dex'];
type DexMove = ReturnType<HintDex['moves']['get']>;

/** A self-targeted move whose volatile has the redirect handler (Follow Me, Rage Powder); doubles-pair-hints.spec.ts */
export function redirectsFoes(dex: HintDex, move: DexMove): boolean {
  return move.target === 'self' && !!move.volatileStatus && 'onFoeRedirectTarget' in dex.conditions.get(move.volatileStatus);
}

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
  const { battle, foes, threat: threatOf } = board;
  const boosts = ownStages(battle.dex.moves.get(moveId));
  if (!boosts) return 0;
  const stages: Partial<BoostsTable> = {};
  for (const stat of STAGES) stages[stat] = clampStage(attacker.boosts[stat] + (boosts[stat] ?? 0));
  let equity = 0;
  for (const foe of foes) {
    const threat = threatOf(attacker, foe);
    const now = boostedFraction(threat, attacker, foe);
    const then = boostedFraction(threat, attacker, foe, stages);
    equity = Math.max(equity, (then - now) * SETUP_HORIZON);
  }
  return equity;
}

function switchHint(board: HintBoard, tokens: string[]): number {
  const { threat, sideState, foes } = board;
  const candidate = sideState.pokemon[parseInt(tokens[1], 10) - 1];
  if (!candidate || foes.length === 0) return 0;
  return Math.max(...foes.map(foe =>
    boostedFraction(threat(candidate, foe), candidate, foe) - boostedFraction(threat(foe, candidate), foe, candidate)));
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

// A fork of the position whose body the simulator's own click ran on; null where the click keeps the forme.
type Click = 'tera' | 'evolve';
const clickedTwins: Record<Click, WeakMap<Pokemon, ClickedTwin | null>> = { tera: new WeakMap(), evolve: new WeakMap() };

const clickOf = (tokens: string[]): Click | null =>
  tokens.includes('terastallize') ? 'tera' : tokens.includes('mega') || tokens.includes('ultra') ? 'evolve' : null;

function clickedTwin(position: SimPosition, side: 'p1' | 'p2', mon: Pokemon, click: Click): ClickedTwin | null {
  let twin = clickedTwins[click].get(mon);
  if (twin === undefined) {
    twin = formeClick(position, side, mon, click);
    clickedTwins[click].set(mon, twin);
  }
  return twin;
}

function formeClick(position: SimPosition, side: 'p1' | 'p2', mon: Pokemon, click: Click): ClickedTwin | null {
  const battle = positionBattle(position);
  if (click === 'evolve' ? !mon.canMegaEvo && !mon.canUltraBurst : !!mon.terastallized || !mon.teraType) return null;
  if (click === 'tera' && bodyAsClicked(battle, mon, true).species === mon.species.name) return null;
  const fork = forkBattle(position, '1,2,3,4');
  const twinMon = fork.sides[sideIndex(side)].pokemon[battle.sides[sideIndex(side)].pokemon.indexOf(mon)];
  if (click === 'tera') fork.actions.terastallize(twinMon);
  else fork.actions.runMegaEvo(twinMon);
  return { battle: fork, mon: twinMon, board: null };
}

function twinBoard(twin: ClickedTwin, { position, side, cache }: HintBoard): HintBoard {
  twin.board ??= hintBoard(position, side, new DamageContext(twin.battle), cache);
  return twin.board;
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
      const target = targetAtUse(board.damage, foe, move);
      const spread = isSpread(target);
      const attack = battle.dex.getActiveMove(move.id);
      attack.target = target;
      for (const body of covered) {
        if (!protectorStops(battle, protector, attack, foe, body)) continue;
        const denied = Math.min(clickedDamage(board.damage, foe, body, move.id), body.hp / body.maxhp);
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
  second: number;
  capped?: true;
  attack: number;
  redirect: boolean;
  tempo: number;
}

const plainRead = (hint: number): PartRead => ({ hint, foeSlot: 0, foeHp: 0, damage: 0, second: 0, attack: 0, redirect: false, tempo: 0 });

function pairOnlyKo(board: HintBoard, mon: Pokemon): boolean {
  const hits = board.foes.map(foe => {
    const threat = board.threat(foe, mon);
    return asFirst(board.damage, foe, mon, bestMoveId(threat, foe, mon), boostedFraction(threat, foe, mon));
  });
  const hp = mon.hp / mon.maxhp;
  return hits.length > 1 && hits.every(({ blow }) => blow < hp) && takenTogether(hits) >= hp;
}

function moveHint(board: HintBoard, tokens: string[], partIndex: number): PartRead {
  const attacker = board.actors[partIndex];
  if (!attacker || board.foes.length === 0) return plainRead(0);
  const click = clickOf(tokens);
  const twin = click ? clickedTwin(board.position, board.side, attacker, click) : null;
  if (twin) return moveHintOf(twinBoard(twin, board), tokens, twin.mon);
  return asClicked(attacker, click === 'tera', () => moveHintOf(board, tokens, attacker));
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
  if (isSpread(targetAtUse(board.damage, attacker, move))) {
    const spread = foes.reduce((sum, foe) => sum + clickedDamage(board.damage, attacker, foe, tokens[1]), 0);
    return { ...plainRead(spread), attack: spread };
  }
  const targetLoc = tokens.length > 2 ? parseInt(tokens[2], 10) : NaN;
  // A move aimed at the own partner (Pollen Puff's heal, a U-turn into it) is support, not foe damage.
  if (targetLoc < 0) return plainRead(SUPPORT_HINT);
  return aimedRead(board, tokens, attacker, targetLoc);
}

function aimedRead(board: HintBoard, tokens: string[], attacker: Pokemon, targetLoc: number): PartRead {
  const { battle, foeActives, foes } = board;
  const [, moveId] = tokens;
  let foe: Pokemon | undefined = foes.length === 1 ? foes[0] : undefined;
  if (Number.isFinite(targetLoc) && targetLoc > 0) {
    const aimed = foeActives[targetLoc - 1];
    foe = aimed && !aimed.fainted ? aimed : undefined;
    if (!foe) return hitRead(battle, attacker, moveId, 0);
  }
  if (!foe) return hitRead(battle, attacker, moveId, Math.max(...foes.map(each => clickedDamage(board.damage, attacker, each, moveId))));
  const { hit, blow, capped } = clickedHit(board.damage, attacker, foe, moveId);
  return { ...hitRead(battle, attacker, moveId, blow), foeSlot: foeActives.indexOf(foe) + 1, foeHp: foe.hp / foe.maxhp, damage: blow, second: hit, capped };
}

function hitRead(battle: HintBoard['battle'], attacker: Pokemon, moveId: string, damage: number): PartRead {
  const opens = firstTurnOnly(battle.dex, moveId) && battle.dex.moves.get(moveId).secondary?.volatileStatus === 'flinch';
  const hint = opens && attacker.activeMoveActions === 0 ? damage + FLINCH_BONUS : damage;
  return { ...plainRead(hint), attack: hint };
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
    if (a.damage < hp && b.damage < hp && takenTogether([a, b].map(({ second, damage, capped }) => ({ hit: second, blow: damage, capped }))) >= hp) extra += PAIR_KO_BONUS;
  }
  return extra;
}

// A hint that reads a body on other terms restores it, so the position's battle never changes.
interface Read { parts: Map<string, PartRead>; damage: DamageContext }
const readings = new WeakMap<SimPosition, Read>();

function readOf(position: SimPosition): Read {
  let read = readings.get(position);
  if (!read) readings.set(position, read = { parts: new Map(), damage: new DamageContext(positionBattle(position)) });
  return read;
}

export function combinedOptionHints(
  position: SimPosition,
  side: 'p1' | 'p2',
  options: ChoiceOption[],
  cache?: MatchupCache,
): number[] {
  const { parts: memo, damage } = readOf(position);
  let board: HintBoard | null = null;
  return options.map(option => {
    const reads = option.choice.split(',').map((part, partIndex) => {
      const key = `${side}:${partIndex}:${part}`;
      let read = memo.get(key);
      if (read === undefined) {
        board ??= hintBoard(position, side, damage, cache);
        read = partRead(board, part, partIndex);
        memo.set(key, read);
      }
      return read;
    });
    return reads.reduce((sum, read) => sum + read.hint, 0) + pairTerms(reads);
  });
}

export function singlesOptionHints(position: SimPosition, side: 'p1' | 'p2', options: ChoiceOption[], cache?: MatchupCache): number[] {
  const battle = positionBattle(position);
  const sideState = battle.sides[sideIndex(side)];
  const opponent = battle.sides[side === 'p1' ? 1 : 0].active[0];
  const active = sideState.active[0];
  const { damage } = readOf(position);
  const threat = threatGetter(battle, cache, damage);
  const hint = (option: ChoiceOption): number => {
    if (option.choice === 'wait') return 0;
    if (!opponent || opponent.fainted) return 0;
    if (option.choice.startsWith('move ')) {
      if (!active || active.fainted) return 0;
      const tokens = option.choice.split(' ');
      const moveId = tokens[1];
      const listDropsMega = battle.gameType !== 'singles';
      const click = listDropsMega || tokens.includes('terastallize') ? clickOf(tokens) : null;
      const twin = click ? clickedTwin(position, side, active, click) : null;
      if (twin) return clickedDamage(new DamageContext(twin.battle), twin.mon, twin.battle.sides[side === 'p1' ? 1 : 0].active[0], moveId);
      return asClicked(active, click === 'tera', () => clickedDamage(damage, active, opponent, moveId));
    }
    const slot = parseInt(option.choice.split(' ')[1], 10);
    const candidate = sideState.pokemon[slot - 1];
    if (!candidate) return 0;
    return boostedFraction(threat(candidate, opponent), candidate, opponent) - boostedFraction(threat(opponent, candidate), opponent, candidate);
  };
  return options.map(hint);
}

export function optionHints(position: SimPosition, side: 'p1' | 'p2', options: ChoiceOption[], cache?: MatchupCache): number[] {
  return (isCombined(options) ? combinedOptionHints : singlesOptionHints)(position, side, options, cache);
}
