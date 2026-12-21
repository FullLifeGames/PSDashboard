import type { Battle } from '@pkmn/sim';
import { positionBattle, type SimPosition } from '../forward-model.ts';
import { readDelay, type DelayRead } from './delay-rule.ts';
import { endgameKey } from './key.ts';
import { helpedSources } from './prover-helping.ts';
import type { Cell, Side } from './prover-order.ts';

export interface CellView { read: DelayRead | null; view: Cell; sources: number[] }

export class CellBook {
  private readonly rows = new Map<string, Cell[]>();
  private readonly keys = new WeakMap<SimPosition, string>();
  private readonly views = new WeakMap<Cell, CellView>();

  keyOf(position: SimPosition): string {
    let key = this.keys.get(position);
    if (key === undefined) this.keys.set(position, key = endgameKey(positionBattle(position)));
    return key;
  }

  row(position: SimPosition, ownChoice: string, drawBudget: number, draw: () => Cell[] | null): Cell[] | null {
    const key = `${this.keyOf(position)}|${ownChoice}|${drawBudget}`;
    const cells = this.rows.get(key) ?? draw();
    if (cells) this.rows.set(key, cells);
    return cells;
  }

  viewOf(root: Battle, cell: Cell, side: Side): CellView {
    let known = this.views.get(cell);
    if (!known) {
      const read = readDelay(root, side, cell);
      const view: Cell = read?.split ? { ...cell, children: read.children } : cell;
      known = { read, view, sources: read?.split ? view.children.map(() => -1) : helpedSources(cell, side) };
      this.views.set(cell, known);
    }
    return known;
  }
}
