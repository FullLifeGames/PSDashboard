import type { Battle, Pokemon } from '@pkmn/sim';
import { firstBlow, firstOf } from './first-hit.ts';
import { bestMoveId, boostedFraction, usableSlots, type ThreatGetter } from './threat.ts';

interface FieldPairCells { focus: number; redirect: number }

interface RedirectDex {
  moves: { get(id: string): { target: string; volatileStatus?: string } };
  conditions: { get(id: string): object };
}

/** A self-targeted move whose volatile redirects foe moves (Follow Me, Rage Powder); field-pair.spec.ts plays each. */
export function redirectsFoes(dex: Pick<RedirectDex, 'conditions'>, move: { target: string; volatileStatus?: string }): boolean {
  return move.target === 'self' && !!move.volatileStatus && 'onFoeRedirectTarget' in dex.conditions.get(move.volatileStatus);
}

const fieldOf = (battle: Battle, sideIndex: number): Pokemon[] =>
  battle.sides[sideIndex].active.filter((mon): mon is Pokemon => !!mon && !mon.fainted && mon.hp > 0);

const hpFraction = (mon: Pokemon): number => mon.hp / mon.maxhp;

interface PairHit { hit: number; blow: number; capped?: true }

function hitsOn(mon: Pokemon, foe: Pokemon, threat: ThreatGetter): PairHit {
  const read = threat(mon, foe);
  const hit = boostedFraction(read, mon, foe);
  const hp = hpFraction(foe);
  const first = firstOf(threat, mon, foe, hp, () => bestMoveId(read, mon, foe));
  return { hit, blow: firstBlow(hit, hp, first), capped: first?.capped };
}

/** What two or more hits on one body take together, whichever of them meets its guard. */
export const takenTogether = (hits: readonly PairHit[]): number => (hits.every(({ capped }) => capped)
  ? Math.max(...hits.map(({ blow }) => blow))
  : hits.reduce((sum, { hit }) => sum + hit, 0) - Math.max(...hits.map(({ hit, blow }) => hit - blow)));

function focusCell(mine: Pokemon[], foes: Pokemon[], threat: ThreatGetter): number {
  let focus = 0;
  for (const foe of foes) {
    const foeHp = hpFraction(foe);
    const hits = mine.map(mon => hitsOn(mon, foe, threat));
    const best = Math.max(...hits.map(({ blow }) => blow));
    if (best < foeHp && takenTogether(hits) >= foeHp) focus += (1 - best / foeHp) / foes.length;
  }
  return focus;
}

function redirectCell(mine: Pokemon[], foes: Pokemon[], battle: Battle, threat: ThreatGetter): number {
  let redirect = 0;
  for (const redirector of mine) {
    const redirects = usableSlots(redirector).some(slot => redirectsFoes(battle.dex, battle.dex.moves.get(slot.id)));
    if (!redirects) continue;
    for (const partner of mine) {
      if (partner === redirector) continue;
      let share = 0;
      for (const foe of foes) {
        share = Math.max(share, Math.min(1, hitsOn(partner, foe, threat).blow / hpFraction(foe)));
      }
      redirect += hpFraction(redirector) * share;
    }
  }
  return redirect;
}

export function fieldPairCells(
  sideIndex: 0 | 1,
  battle: Battle,
  threat: ThreatGetter,
): FieldPairCells {
  const cells: FieldPairCells = { focus: 0, redirect: 0 };
  if (battle.gameType !== 'doubles') return cells;
  const mine = fieldOf(battle, sideIndex);
  const foes = fieldOf(battle, 1 - sideIndex);
  if (mine.length < 2 || foes.length === 0) return cells;
  cells.focus = focusCell(mine, foes, threat);
  cells.redirect = redirectCell(mine, foes, battle, threat);
  return cells;
}
