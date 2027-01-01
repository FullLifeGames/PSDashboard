import type { Battle } from '@pkmn/sim';
import { playTurnWith, type LikeliestDie } from '../../dice/likeliest.ts';
import { genShape } from '../../dice/recognize.ts';
import { boardKey, playOf, wonBy, type PathStep } from './luck-path.ts';

// The share of a path's damage rolls, all of its turns together, with which its choices win.

// Boards carried from turn to turn, and plays of the last turn where two or more rolls matter.
const BOARDS = 48;
const LAST_PLAYS = 192;
// Per number of points, a multiplier coprime to it: its powers give each roll every value equally often.
const GRID: Record<number, number> = { [BOARDS]: 5, [LAST_PLAYS]: 29 };

interface Board { battle: Battle; weight: number; key: string }
// `null` is a path that did not win: lost, or off the line's turn and requests.
type After = Battle | 'won' | null;
type Take = (board: Board, weight: number, values: number[]) => void;

const requests = (battle: Battle): string => battle.sides.slice(0, 2).map(side => side.requestState).join('/');
const isRoll = (entry: LikeliestDie): boolean => entry.die.name.kind === 'damage-roll' && 'step' in entry.die.result;
const hpLeft = (battle: Battle, side: number): number => battle.sides[side].pokemon.reduce((sum, mon) => sum + mon.hp / mon.maxhp, 0);
const allHp = (battle: Battle): string => battle.sides.slice(0, 2).map(side => side.pokemon.map(mon => mon.hp).join()).join('|');

function evenValues(point: number, points: number, rolls: number, steps: number): number[] {
  const values: number[] = [];
  let multiplier = GRID[points];
  for (let roll = 0; roll < rolls; roll++) {
    values.push(Math.floor(((((point * multiplier) % points) + 0.5) / points) * steps));
    multiplier = (multiplier * GRID[points]) % points;
  }
  return values;
}

class RollShare {
  private share = 0;
  private readonly steps: number;
  private readonly path: readonly PathStep[];
  private readonly side: 'p1' | 'p2';
  private readonly count: (plays: number) => void;

  constructor(path: readonly PathStep[], side: 'p1' | 'p2', count: (plays: number) => void) {
    this.path = path;
    this.side = side;
    this.count = count;
    this.steps = genShape(path[0].start.gen).roll.steps;
  }

  read(): number {
    const owners = new Set(this.path.flatMap((_, turn) => this.rollsOf(turn).map(at => this.isOwn(turn, at))));
    if (owners.size === 0) return 1;
    const top = this.steps - 1;
    const corners = owners.size === 2 ? [[0, top], [top, 0], [0, 0], [top, top]] : [[0, 0], [top, top]];
    if (corners.every(([own, foe]) => this.winsWith(own, foe))) return 1;
    let boards: Board[] = [{ battle: this.path[0].start, weight: 1, key: '' }];
    for (let turn = 0; turn < this.path.length && boards.length > 0; turn++) {
      const rolls = this.liveRolls(turn, boards);
      if (turn === this.path.length - 1) this.lastTurn(turn, boards, rolls);
      else boards = this.nextBoards(turn, boards, rolls);
    }
    return Math.min(1, this.share);
  }

  private rollsOf(turn: number): number[] {
    return this.path[turn].turn.dice.flatMap((entry, at) => (isRoll(entry) ? [at] : []));
  }

  private isOwn(turn: number, at: number): boolean {
    return this.path[turn].turn.dice[at].die.name.slot.startsWith(this.side);
  }

  private played(from: Battle, turn: number, values: ReadonlyMap<number, number>): Battle | null {
    const step = this.path[turn];
    const dice = step.turn.dice.map((entry, at) => {
      const value = values.get(at);
      return value === undefined ? entry : { ...entry, die: { name: entry.die.name, result: { step: value } } };
    });
    this.count(1);
    try {
      return playTurnWith(from, playOf(step.p1, step.p2), dice).battle;
    } catch {
      return null;
    }
  }

  private after(battle: Battle | null, turn: number): After {
    if (!battle) return null;
    if (battle.ended) return wonBy(battle, this.side) ? 'won' : null;
    const said = this.path[turn].turn.battle;
    return turn < this.path.length - 1 && requests(battle) === requests(said) && battle.turn === said.turn ? battle : null;
  }

  private winsWith(own: number, foe: number): boolean {
    let state: After = this.path[0].start;
    for (let turn = 0; turn < this.path.length && state && state !== 'won'; turn++) {
      const values = new Map(this.rollsOf(turn).map(at => [at, this.isOwn(turn, at) ? own : foe]));
      state = this.after(this.played(state, turn, values), turn);
    }
    return state === 'won';
  }

  // A roll whose two ends leave the same HP, on the boards furthest apart, is left at its likeliest result.
  private liveRolls(turn: number, boards: readonly Board[]): number[] {
    const rolls = this.rollsOf(turn);
    if (rolls.length < 2) return rolls;
    const probes = boards.length > 1 ? [boards[0], boards[boards.length - 1]] : boards;
    // Two hits on one body can decide only where both fall low, so each roll is also tried beside the harsh ends.
    const beside = [new Map<number, number>(), new Map(rolls.map(at => [at, this.isOwn(turn, at) ? 0 : this.steps - 1]))];
    const hpAt = (board: Board, others: ReadonlyMap<number, number>, at: number, value: number): string => {
      const played = this.played(board.battle, turn, new Map([...others, [at, value]]));
      return played ? allHp(played) : '';
    };
    return rolls.filter(at => beside.some(others => probes.some(board => hpAt(board, others, at, 0) !== hpAt(board, others, at, this.steps - 1))));
  }

  private lastTurn(turn: number, boards: readonly Board[], rolls: readonly number[]): void {
    const wins = (board: Board, values: readonly number[]): number =>
      (this.after(this.played(board.battle, turn, new Map(rolls.map((at, index) => [at, values[index]]))), turn) === 'won' ? 1 : 0);
    if (rolls.length >= 2) {
      this.spread(boards, rolls.length, LAST_PLAYS, (board, weight, values) => { this.share += weight * wins(board, values); });
      return;
    }
    for (const board of boards) this.share += board.weight * (rolls.length === 0 ? wins(board, []) : this.edge(value => wins(board, [value])));
  }

  // Every combination on every board where that fits in `points`, else even points over the boards by weight.
  private spread(boards: readonly Board[], rolls: number, points: number, take: Take): void {
    const combos = this.steps ** rolls;
    if (boards.length * combos <= points) {
      for (const board of boards) {
        for (let combo = 0; combo < combos; combo++) {
          take(board, board.weight / combos, Array.from({ length: rolls }, (_, roll) => Math.floor(combo / this.steps ** roll) % this.steps));
        }
      }
      return;
    }
    const total = boards.reduce((sum, board) => sum + board.weight, 0);
    let at = 0;
    let upTo = boards[0].weight;
    for (let point = 0; point < points; point++) {
      const weight = ((point + 0.5) / points) * total;
      while (weight > upTo && at < boards.length - 1) upTo += boards[++at].weight;
      take(boards[at], total / points, evenValues(point, points, rolls, this.steps));
    }
  }

  private edge(won: (value: number) => number): number {
    const top = this.steps - 1;
    const low = won(0);
    if (low === won(top)) {
      // Recoil can fell the striker above the middle while a lower hit leaves it standing.
      if (won(this.steps >> 1) === low) return low;
      return Array.from({ length: this.steps }, (_, value) => won(value)).reduce((sum, win) => sum + win, 0) / this.steps;
    }
    let from = 0;
    let to = top;
    while (to - from > 1) {
      const mid = (from + to) >> 1;
      if (won(mid) === low) from = mid;
      else to = mid;
    }
    return (low ? to : this.steps - to) / this.steps;
  }

  private nextBoards(turn: number, boards: readonly Board[], rolls: readonly number[]): Board[] {
    const next = new Map<string, Board>();
    const held = new Map<string, After>();
    this.spread(boards, rolls.length, BOARDS, (board, weight, values) => {
      const asked = `${board.key}|${values.join()}`;
      let after = held.get(asked);
      if (after === undefined) {
        after = this.after(this.played(board.battle, turn, new Map(rolls.map((at, index) => [at, values[index]]))), turn);
        held.set(asked, after);
      }
      if (after === 'won') this.share += weight;
      if (after === 'won' || after === null) return;
      const key = boardKey(after);
      const same = next.get(key);
      if (same) same.weight += weight;
      else next.set(key, { battle: after, weight, key });
    });
    const own = this.side === 'p1' ? 0 : 1;
    const lead = (board: Board): number => hpLeft(board.battle, own) - hpLeft(board.battle, 1 - own);
    return [...next.values()].sort((a, b) => lead(a) - lead(b));
  }
}

/** The weighted share, 0 to 1, of a winning path's damage rolls that win; `count` is told the turns played. */
export const rollShare = (path: readonly PathStep[], side: 'p1' | 'p2', count: (plays: number) => void): number =>
  new RollShare(path, side, count).read();
