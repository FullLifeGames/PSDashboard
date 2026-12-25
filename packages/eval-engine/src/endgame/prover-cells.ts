import type { Battle } from '@pkmn/sim';
import { positionBattle, type ChoiceOption, type SimPosition } from '../forward-model.ts';
import { readDelay, type DelayRead } from './delay-rule.ts';
import { endgameKey } from './key.ts';
import { helpedSources } from './prover-helping.ts';
import type { Cell, Side } from './prover-order.ts';

export interface CellView { read: DelayRead | null; view: Cell; sources: number[] }

interface DrawnRow { drawn: Map<string, Cell>; sorted: Cell[] | null }

export interface RowDraw {
  replies: ChoiceOption[];
  fits(count: number): boolean;
  draw(reply: ChoiceOption): Cell;
  worth(cell: Cell): number;
}

const missingIn = (drawn: Map<string, Cell>, replies: ChoiceOption[]): ChoiceOption[] => replies.filter(reply => !drawn.has(reply.choice));

function sortedRow(drawn: Map<string, Cell>, { replies, fits, draw, worth }: RowDraw): Cell[] | null {
  const missing = missingIn(drawn, replies);
  if (!fits(missing.length)) return null;
  for (const reply of missing) drawn.set(reply.choice, draw(reply));
  const priced = replies.map(reply => drawn.get(reply.choice)!).map(cell => ({ cell, worth: worth(cell) }));
  return priced.sort((a, b) => a.worth - b.worth).map(({ cell }) => cell);
}

export class CellBook {
  private readonly rows = new Map<string, DrawnRow>();
  private readonly keys = new WeakMap<SimPosition, string>();
  private readonly views = new WeakMap<Cell, CellView>();

  keyOf(position: SimPosition): string {
    let key = this.keys.get(position);
    if (key === undefined) this.keys.set(position, key = endgameKey(positionBattle(position)));
    return key;
  }

  wholeRow(key: string, ask: RowDraw): Cell[] | null {
    const row = this.rowOf(key);
    return row.sorted ??= sortedRow(row.drawn, ask);
  }

  *oneByOne(key: string, { replies, fits, draw }: RowDraw): Generator<Cell | null> {
    const { drawn } = this.rowOf(key);
    for (const [index, reply] of replies.entries()) {
      if (!fits(missingIn(drawn, replies.slice(index)).length)) return yield null;
      if (!drawn.has(reply.choice)) drawn.set(reply.choice, draw(reply));
      yield drawn.get(reply.choice)!;
    }
  }

  private rowOf(key: string): DrawnRow {
    let row = this.rows.get(key);
    if (!row) this.rows.set(key, row = { drawn: new Map(), sorted: null });
    return row;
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
