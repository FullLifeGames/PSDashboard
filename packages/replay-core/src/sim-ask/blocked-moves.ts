import type { PokemonSet } from '@pkmn/sim';
import { isStruggle } from '../ids.ts';
import { customGameOf, type RulesDex } from '../rules-dex.ts';
import type { BlockScene } from '../types.ts';
import { twinBattle } from './twin.ts';

type Move = ReturnType<RulesDex['moves']['get']>;

// eslint-disable-next-line names/no-new-dex-name -- pokemon.js reads these by name, no handler: getMoves, ignoringItem, ignoringAbility
const READ_BY_NAME = new Set(['dynamax', 'embargo', 'gastroacid', 'magicroom']);
const BLOCK_HANDLER = /^on(Foe)?DisableMove$/;

/** Whether the simulator asks this condition which moves a body may click. */
export const blocksMoves = (dex: RulesDex, id: string): boolean =>
  READ_BY_NAME.has(id) || Object.keys(dex.conditions.get(id)).some(key => BLOCK_HANDLER.test(key));

const movesByDex = new WeakMap<RulesDex, Move[]>();

/** The moves a body of this game may know, one entry per id (the typed Hidden Powers share theirs). */
export function clickableMoves(dex: RulesDex): readonly Move[] {
  let moves = movesByDex.get(dex);
  if (!moves) {
    const known = dex.moves.all().filter(move => move.exists && move.gen <= dex.gen && !move.isZ && !move.isMax && !isStruggle(move.id));
    moves = [...new Map(known.map(move => [move.id, move])).values()];
    movesByDex.set(dex, moves);
  }
  return moves;
}

const slotOf = (move: Move) => ({
  move: move.name, id: move.id, pp: move.pp, maxpp: move.pp, target: move.target, disabled: false, disabledSource: '', used: false,
});

// The packed team holds 24 moves at most, so the slots are laid on the standing body.
function play(dex: RulesDex, scene: BlockScene): Set<string> {
  const species = dex.species.all().find(entry => entry.gen <= dex.gen && !entry.isNonstandard)!.name;
  const moves = clickableMoves(dex);
  const body = (item: string, ability: string): PokemonSet => ({
    name: species, species, item, ability, moves: [moves[0].name], nature: 'Hardy', gender: '', level: 100,
    evs: { hp: 4, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
  });
  const battle = twinBattle(customGameOf(dex), { p1: { name: 'Body', team: [body(scene.item ?? '', scene.ability ?? '')] }, p2: { name: 'Foe', team: [body('', '')] } });
  const mon = battle.p1.active[0];
  const foe = battle.p2.active[0];
  mon.moveSlots = moves.map(slotOf);
  foe.moveSlots = moves.filter(move => scene.foeMoves?.includes(move.id)).map(slotOf);
  // The lock comes from ModifyMove, up to Generation 4 from AfterMove.
  if (scene.first) {
    const first = battle.dex.getActiveMove(scene.first);
    battle.activeMove = first;
    battle.activePokemon = mon;
    mon.lastMove = first;
    battle.runEvent('ModifyMove', mon, foe, first, first);
    battle.runEvent('AfterMove', mon, foe, first);
  }
  if (scene.last) mon.lastMove = battle.dex.getActiveMove(scene.last);
  mon.activeMoveActions = scene.acted ? 1 : 0;
  mon.ateBerry = !!scene.ateBerry;
  const lay = (holder: typeof mon, source: typeof mon, id: string, move?: string) => {
    holder.volatiles[id] = battle.initEffectState({ id, name: battle.dex.conditions.get(id).name, target: holder, source, move, slotIndex: moves.findIndex(entry => entry.id === move) });
  };
  for (const { id, move } of scene.effects ?? []) lay(mon, foe, id, move);
  for (const id of scene.foeEffects ?? []) lay(foe, foe, id);
  for (const id of scene.fields ?? []) battle.field.pseudoWeather[id] = battle.initEffectState({ id });
  battle.endTurn();
  const open = new Set(mon.getMoves().filter(entry => !entry.disabled).map(entry => entry.id as string));
  return new Set(moves.map(move => move.id as string).filter(id => !open.has(id)));
}

const memoByDex = new WeakMap<RulesDex, Map<string, ReadonlySet<string> | null>>();

/** Every move of the game a body in this scene could not click at the turn's request, 0 PP aside; null: unplayable. */
export function blockedMoves(dex: RulesDex, scene: BlockScene): ReadonlySet<string> | null {
  const memo = memoByDex.get(dex) ?? new Map<string, ReadonlySet<string> | null>();
  memoByDex.set(dex, memo);
  const key = JSON.stringify(scene);
  if (!memo.has(key)) {
    try {
      memo.set(key, play(dex, scene));
    } catch {
      memo.set(key, null);
    }
  }
  return memo.get(key)!;
}
