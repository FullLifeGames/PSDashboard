import type { WinBudget } from './types.ts';

// Counted and never timed, so a step answers the same on every machine.
/** The work caps of a win-path step: `cells` the first choice prices, simulator `turns` the dice search plays. */
export const WIN_BUDGET: WinBudget = { cells: 350, turns: 175 };

export const LUCK_FLOOR = 0.001;

const shareOf = (count: number, cap: number): number => (cap > 0 ? count / cap : 1);

export class WinMeter {
  readonly cap: WinBudget;
  private cellCount = 0;
  private turnCount = 0;
  private highest = 0;
  private readonly onRise: ((share: number) => void) | undefined;

  constructor(cap: Partial<WinBudget> = {}, onRise?: (share: number) => void) {
    this.cap = { ...WIN_BUDGET, ...cap };
    this.onRise = onRise;
  }

  get cells(): number {
    return this.cellCount;
  }

  set cells(value: number) {
    this.cellCount = value;
    this.raise(shareOf(value, this.cap.cells));
  }

  get turns(): number {
    return this.turnCount;
  }

  set turns(value: number) {
    this.turnCount = value;
    this.raise(shareOf(value, this.cap.turns));
  }

  get share(): number {
    return this.highest;
  }

  raise(share: number): void {
    const next = Math.min(1, share);
    if (!(next > this.highest)) return;
    this.highest = next;
    this.onRise?.(next);
  }

  get exhausted(): boolean {
    return this.cells >= this.cap.cells || this.turns >= this.cap.turns;
  }

  get spent(): { cells: number; turns: number } {
    return { cells: this.cells, turns: this.turns };
  }
}
