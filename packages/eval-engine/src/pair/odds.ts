import type { Battle, Move as DexMove, Pokemon } from '@pkmn/sim';
import { sideIndex } from '@fulllifegames/replay-core';
import { strengthMix } from '../calc/fickle.ts';
import { bodyAsClicked } from '../calc/tera-click.ts';
import { critRate, moveAccuracy, unpriceable } from '../ko-odds.ts';
import { askCheckOn, AskLeak, callHandler, guarded, isolated } from '../sim-ask/index.ts';
import type { KoOddsInfo } from '../types.ts';
import { parsePairChoice, type PairAction } from './guards.ts';
import { mixedKillShare } from './kill-table.ts';
import { snapshotPair } from './snapshot.ts';


type Odds = Required<KoOddsInfo> & { pKill: number };
type MoveAction = Extract<PairAction, { kind: 'move' }>;

const SPREAD = new Set(['allAdjacentFoes', 'allAdjacent']);
const SINGLE_FOE = new Set(['normal', 'any', 'adjacentFoe']);

const targetsAsked = new WeakMap<Pokemon, Map<string, string>>();

type ModifyMoveHandler = (this: unknown, move: unknown, user: unknown, target: unknown) => void;

/** The move's target as the simulator's ModifyMove leaves it, asked of the Dex handler on copy-on-write stand-ins. */
// Tera Starstorm of Terapagos-Stellar and Expanding Force on Psychic Terrain read allAdjacentFoes; a copy costs 17x.
export function targetAtUse(battle: Battle, attacker: Pokemon, action: MoveAction): string {
  const dexMove = battle.dex.moves.get(action.moveId);
  if (typeof (dexMove as { onModifyMove?: unknown }).onModifyMove !== 'function') return dexMove.target;
  // One answer per body, move and click: valid because a position's reader battle is never written (askCheckOn checks).
  let asked = targetsAsked.get(attacker);
  if (!asked) targetsAsked.set(attacker, asked = new Map());
  const key = `${action.moveId}|${action.tera === true}`;
  const known = asked.get(key);
  if (known !== undefined && !askCheckOn()) return known;
  const answer = askTargetAtUse(battle, attacker, action, dexMove);
  if (known !== undefined && known !== answer) throw new AskLeak();
  asked.set(key, answer);
  return answer;
}

function askTargetAtUse(battle: Battle, attacker: Pokemon, action: MoveAction, dexMove: DexMove): string {
  const handler = (dexMove as { onModifyMove?: unknown }).onModifyMove;
  const body = bodyAsClicked(battle, attacker, action.tera === true);
  // Copy-on-write views: a ModifyMove that writes the user (Beat Up, Gens 3 and 4, adds its volatile) writes the view.
  const view = isolated(battle);
  const mine = view.sides[attacker.side.n].pokemon[attacker.side.pokemon.indexOf(attacker)];
  const user = Object.create(mine, { species: { value: battle.dex.species.get(body.species) } });
  const field = body.abilityOn ? Object.create(view.field, { weather: { value: '' }, terrain: { value: '' } }) : view.field;
  const move = battle.dex.getActiveMove(action.moveId);
  const answered = guarded(battle, [dexMove], () => callHandler(handler as ModifyMoveHandler, { field }, [move, user, null]));
  return answered.ok ? move.target : dexMove.target;
}

function rootTargets(battle: Battle, own: 0 | 1, action: MoveAction, target: string): Pokemon[] {
  const foeSide = battle.sides[own === 0 ? 1 : 0];
  const foes = foeSide.active.filter((mon): mon is Pokemon => !!mon && !mon.fainted);
  if (SPREAD.has(target)) return foes;
  if (!SINGLE_FOE.has(target)) return [];
  if (action.loc !== null && action.loc > 0) {
    const named = foeSide.active[action.loc - 1];
    return named && !named.fainted ? [named] : foes.slice(0, 1);
  }
  return foes.length === 1 ? foes : [];
}

// The sim's spread flag at the move's start: two or more targets, the living ally among them for an allAdjacent move.
function spreadAtStart(battle: Battle, own: 0 | 1, action: MoveAction, targets: readonly Pokemon[], target: string): boolean {
  if (target !== 'allAdjacent') return targets.length > 1;
  const allies = battle.sides[own].active.filter(mon => mon && !mon.fainted && mon.position !== action.slot).length;
  return targets.length + allies > 1;
}

// `cleared`: a click of the option clears weather and terrain (Teraform Zero) before any slot moves, so every slot
// meets the cleared field, the clicking one and its partner alike.
function slotOdds(battle: Battle, attacker: Pokemon, defender: Pokemon, action: MoveAction, spread: boolean, cleared: boolean): Odds | null {
  const move = battle.dex.moves.get(action.moveId);
  if (move.category === 'Status' || unpriceable(attacker, defender, move)) return null;
  const crit = critRate(battle.gen, move.critRatio ?? 1);
  const snapshot = snapshotPair(battle, attacker, defender, action.moveId, spread, action.tera === true);
  if (crit === null || snapshot.shielded) return null;
  const killFraction = mixedKillShare(cleared ? { ...snapshot, weather: '', terrain: '' } : snapshot, defender.hp, crit, strengthMix(battle.dex, move.name));
  if (killFraction === null) return null;
  const accuracy = moveAccuracy(battle, move, attacker, defender, cleared ? '' : undefined);
  return {
    accuracy, killFraction, pKill: accuracy * killFraction, label: `${move.name}→${defender.species.name}`,
    attacker: { slot: action.slot, species: attacker.species.name },
  };
}

function clearsField(battle: Battle, own: 0 | 1, actions: readonly PairAction[]): boolean {
  return actions.some(action => {
    const mon = action.kind === 'move' && action.tera ? battle.sides[own].active[action.slot] : null;
    return !!mon && !mon.fainted && !!bodyAsClicked(battle, mon, true).abilityOn;
  });
}

// The option's headline: the uncertain kill (0 < kill, hit × kill < 1) with the best chance. A foe that another slot
// of the option kills for sure is left out: odds on it say nothing about whether it lives.
function optionOdds(battle: Battle, own: 0 | 1, choice: string): KoOddsInfo | null {
  const events: { defender: Pokemon; odds: Odds }[] = [];
  const actions = parsePairChoice(battle, own, choice) ?? [];
  const cleared = clearsField(battle, own, actions);
  for (const action of actions) {
    if (action.kind !== 'move') continue;
    const attacker = battle.sides[own].active[action.slot];
    if (!attacker || attacker.fainted) continue;
    const target = targetAtUse(battle, attacker, action);
    const targets = rootTargets(battle, own, action, target);
    for (const defender of targets) {
      const odds = slotOdds(battle, attacker, defender, action, spreadAtStart(battle, own, action, targets, target), cleared);
      if (odds) events.push({ defender, odds });
    }
  }
  const doomed = new Set(events.filter(event => event.odds.pKill >= 1).map(event => event.defender));
  let best: Odds | null = null;
  for (const { defender, odds } of events) {
    if (doomed.has(defender) || odds.killFraction <= 0 || odds.pKill >= 1) continue;
    if (!best || odds.pKill > best.pKill) best = odds;
  }
  return best ? { accuracy: best.accuracy, killFraction: best.killFraction, label: best.label, attacker: best.attacker } : null;
}

export function pairKoOdds(battle: Battle, side: 'p1' | 'p2', choices: string[]): (KoOddsInfo | null)[] {
  const own = sideIndex(side);
  return choices.map(choice => optionOdds(battle, own, choice));
}
