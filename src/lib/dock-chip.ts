import { toId } from '@fulllifegames/replay-core';
import { clickText, heldWords, unnamedTarget, type BranchMoveOption, type BranchSlotChoice, type BranchSwitchOption, type HeldSlot } from '@fulllifegames/eval-engine';
import { shownType } from './move-damage-text';
import type { PlayedPick } from './played-pick';


export type ChipOrigin = 'played' | 'engine' | 'user';

function targetName(choice: Extract<BranchSlotChoice, { kind: 'move' }>, moves: BranchMoveOption[]): string | undefined {
  if (choice.targetLoc === undefined) return undefined;
  const move = moves.find(option => toId(option.name) === choice.moveId);
  return move?.targetOptions.find(option => option.targetLoc === choice.targetLoc)?.species ?? unnamedTarget(choice.targetLoc);
}

export function switchName(pick: { name: string; species?: string }, switches: Pick<BranchSwitchOption, 'name' | 'species'>[]): string {
  const key = toId(pick.species || pick.name);
  const body = switches.find(sw => toId(sw.species) === key) ?? switches.find(sw => toId(sw.name) === toId(pick.name));
  return body?.species ?? pick.name;
}

export function chipPickText(
  choice: BranchSlotChoice | null | undefined, moves: BranchMoveOption[], switches: Pick<BranchSwitchOption, 'name' | 'species'>[],
): string {
  if (!choice) return '';
  const dice = choice.dice?.length ? ' · dice' : '';
  if (choice.kind === 'switch') return `→ ${switchName({ name: choice.pokemonName, species: choice.speciesId }, switches)}${dice}`;
  return `${clickText(choice.moveName, choice.modifier, targetName(choice, moves))}${dice}`;
}

/** The merge hands an untouched slot the seed's own object, so identity tells a seeded choice from a pick. */
export function chipOrigin(choice: BranchSlotChoice | null, seedChoice: BranchSlotChoice | null | undefined, engine = false): ChipOrigin | null {
  if (!choice) return null;
  if (engine) return 'engine';
  return seedChoice && choice === seedChoice ? 'played' : null;
}

/** What the engine is doing about an empty slot: filling it, or kept off by the game analysis. */
export type EngineWait = 'pending' | 'busy';

/** The text of an empty chip; `hasRecord`: the position has a played record (a replay turn) to seed from. */
export function chipPlaceholder({ forceSwitch, nobodyLeft, partnerSwitching, played, hasRecord, engine, deferred, commanding, waits, held }: {
  forceSwitch: boolean; nobodyLeft: boolean; played: Pick<PlayedPick, 'kind' | 'name'> | null; hasRecord: boolean; engine?: EngineWait | null;
  /** The engine's pick for this slot, held back while its tray is open. */
  deferred?: Pick<PlayedPick, 'kind' | 'name'> | null;
  /** A Tatsugiri inside its Dondozo: the game asks the slot nothing this turn. */
  commanding?: boolean;
  waits?: boolean;
  /** Another slot of the side must switch (pivot move, Parting Shot): the fainted slot's replacement follows. */
  partnerSwitching?: boolean;
  held?: Pick<HeldSlot, 'reason' | 'named'> | null;
}): string {
  if (nobodyLeft) return partnerSwitching ? 'fainted · waits for the switch' : 'fainted · no one left';
  if (commanding) return 'commanding · no choice';
  if (waits) return 'waits for the switch';
  if (deferred) return `engine: ${deferred.kind === 'move' ? deferred.name : `→ ${deferred.name}`} · choose`;
  if (engine === 'pending') return 'engine choosing…';
  if (forceSwitch) return 'choose a replacement';
  if (engine === 'busy') return 'engine busy with the game analysis';
  if (played) return `played: ${played.kind === 'move' ? played.name : `→ ${played.name}`} · choose`;
  if (!hasRecord) return 'choose';
  return held ? `${heldWords({ slot: 0, ...held }, '').trim()} · choose` : 'no logged move · choose';
}

export type ChipAside = { kind: 'type'; type: string } | { kind: 'sprite'; species: string };

/** A move shows the type its tile shows (`shownType`: Tera counts while toggled); a switch, the bench body. */
export function chipAside(
  choice: BranchSlotChoice | null | undefined, moves: BranchMoveOption[], switches: Pick<BranchSwitchOption, 'name' | 'species'>[], teraArmed: boolean,
): ChipAside | null {
  if (choice?.kind === 'switch') {
    return { kind: 'sprite', species: switchName({ name: choice.pokemonName, species: choice.speciesId }, switches) };
  }
  const move = choice?.kind === 'move' ? moves.find(option => toId(option.name) === choice.moveId) : undefined;
  return move ? { kind: 'type', type: shownType(move, teraArmed) } : null;
}
