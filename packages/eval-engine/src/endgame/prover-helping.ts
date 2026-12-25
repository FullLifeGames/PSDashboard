import type { Battle } from '@pkmn/sim';
import { sideIndex } from '@fulllifegames/replay-core';
import type { CellEvent } from '../cell-blend.ts';
import { splitOutcome } from '../search/secondary-classes.ts';
import type { EndgameChildren } from './children.ts';
import { positionBattle } from '../forward-model.ts';
import type { Side } from './prover-order.ts';
import { foeReadsStages } from './stage-readers.ts';
import { stageReading } from './board-facts.ts';

// A secondary that only helps the mover takes the proof of the class without it; read from realized state, no names.

/** A class key `${order}:${outcomes}` split at the first colon (an effect id holds one: `hit-nokill+boosts:spd`). */
export function splitClassKey(key: string): { order: string; outcomes: string[] } | null {
  const cut = key.indexOf(':');
  return cut < 0 ? null : { order: key.slice(0, cut), outcomes: key.slice(cut + 1).split('|') };
}

/** The fired position is the unfired one with the mover's stages up, the foe's down, no Speed stage, nothing else. */
export function onlyHelpsMover(unfired: Battle, fired: Battle, mover: Side): boolean {
  const before = stageReading(unfired);
  const after = stageReading(fired);
  if (before.rest !== after.rest) return false;
  const own = sideIndex(mover);
  return before.boosts.every((bodies, side) => bodies.every((was, body) => {
    const now = after.boosts[side][body];
    return [...new Set([...Object.keys(was), ...Object.keys(now)])].every(stat => {
      const change = (now[stat] ?? 0) - (was[stat] ?? 0);
      if (stat === 'spe') return change === 0;
      return side === own ? change >= 0 : change <= 0;
    });
  }));
}

function hpGap(unfired: Battle, fired: Battle, mover: Side): number {
  const gaps = unfired.sides.flatMap((side, index) => side.pokemon.map((body, slot) => {
    const change = fired.sides[index].pokemon[slot].hp - body.hp;
    return index === sideIndex(mover) ? change : -change;
  }));
  return gaps.some(gap => gap < 0) ? Infinity : gaps.reduce((sum, gap) => sum + gap, 0);
}

type ClassKey = NonNullable<ReturnType<typeof splitClassKey>>;

function effectsUnfired(fired: ClassKey, unfired: ClassKey, events: CellEvent[], side: Side): number | null {
  if (unfired.order !== fired.order || unfired.outcomes.length !== fired.outcomes.length) return null;
  const differing = fired.outcomes.flatMap((outcome, at) => (outcome === unfired.outcomes[at] ? [] : [at]));
  if (differing.length !== 1 || events[differing[0]].side !== side) return null;
  const [mine, plain] = [fired, unfired].map(({ outcomes }) => splitOutcome(outcomes[differing[0]], events[differing[0]].secondary));
  const extra = mine.tokens.filter(token => !plain.tokens.includes(token));
  if (mine.base !== 'hit-nokill' || plain.base !== 'hit-nokill' || extra.length === 0 || extra.length !== mine.tokens.length - plain.tokens.length) return null;
  return plain.tokens.length;
}

/** Per child, the index of the child whose proof it takes over, or -1 when proven on its own; plain cells take none. */
export function helpedSources(cell: Pick<EndgameChildren, 'children' | 'events' | 'tree'>, side: Side): number[] {
  const sources = cell.children.map(() => -1);
  const parsed = cell.children.map(child => (child.key === undefined ? null : splitClassKey(child.key)));
  cell.children.forEach((child, index) => {
    const mine = parsed[index];
    if (!mine || mine.outcomes.length !== cell.events.length) return;
    let best = -1;
    let fewest = Infinity;
    let nearest = Infinity;
    const firedBattle = positionBattle(child.position);
    cell.children.forEach((sibling, other) => {
      const effects = parsed[other] && effectsUnfired(mine, parsed[other], cell.events, side);
      if (effects === null || effects > fewest) return;
      const unfiredBattle = positionBattle(sibling.position);
      const gap = cell.tree ? hpGap(unfiredBattle, firedBattle, side) : 0;
      if (gap === Infinity || (effects === fewest && gap >= nearest)) return;
      if (foeReadsStages(firedBattle, side) || !onlyHelpsMover(unfiredBattle, firedBattle, side)) return;
      [best, fewest, nearest] = [other, effects, gap];
    });
    sources[index] = best;
  });
  for (let index = 0; index < sources.length; index++) {
    for (let hops = 0; sources[index] >= 0 && sources[sources[index]] >= 0 && hops < sources.length; hops++) sources[index] = sources[sources[index]];
  }
  return sources;
}
