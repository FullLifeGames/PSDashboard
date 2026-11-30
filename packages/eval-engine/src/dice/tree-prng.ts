import type { PRNG } from '@pkmn/sim';
import { answerDie } from './answer.ts';
import { ForcedDicePRNG, moveSlots } from './prng.ts';
import { genShape } from './recognize.ts';
import { dieKey, type DieName, type DieResult, type Draw, type ForcedDie, type NaturalRecord } from './types.ts';
import type { BattleWatch } from './watch.ts';

export interface Drawn { id: string; name: DieName; draw: Draw; natural: number }

export type RollStand = 'seed' | 'median';

export const medianStep = (steps: number): number => Math.floor((steps - 1) / 2);

export class TreePRNG extends ForcedDicePRNG {
  readonly drawn: Drawn[] = [];
  readonly reached = new Set<string>();
  readonly tied: string[][] = [];
  refused = false;
  private readonly counts = new Map<string, number>();
  private readonly answers: ReadonlyMap<string, DieResult>;
  private readonly settled: ReadonlySet<string>;
  private readonly stand: RollStand;
  private readonly probe: 'low' | 'high' | undefined;

  constructor(input: {
    inner: PRNG; watch: BattleWatch; ties: readonly ForcedDie[]; answers: ReadonlyMap<string, DieResult>;
    settled: ReadonlySet<string>; stand: RollStand; probe?: 'low' | 'high';
  }) {
    super({ inner: input.inner, watch: input.watch, forced: input.ties, record: new Map() as NaturalRecord });
    this.answers = input.answers;
    this.settled = input.settled;
    this.stand = input.stand;
    this.probe = input.probe;
  }

  protected override shuffled(items: unknown[], start: number, end: number): void {
    super.shuffled(items, start, end);
    const slots = moveSlots(items, start, end);
    if (slots.length >= 2) this.tied.push(slots);
  }

  protected override decide(name: DieName, draw: Draw, natural: number): number {
    const key = dieKey(name);
    const occurrence = this.counts.get(key) ?? 0;
    this.counts.set(key, occurrence + 1);
    const id = `${key}#${occurrence}`;
    this.drawn.push({ id, name, draw: { ...draw }, natural });
    const gen = this.watch.battle.gen;
    const forced = this.answers.get(id);
    if (forced) {
      const answer = answerDie(name.kind, forced, draw, gen);
      if (!answer || 'noChance' in answer) {
        this.refused = true;
        return natural;
      }
      this.reached.add(id);
      return answer.value;
    }
    if (name.kind !== 'damage-roll') return natural;
    const steps = genShape(gen).roll.steps;
    const step = this.probe && !this.settled.has(id) ? (this.probe === 'low' ? 0 : steps - 1) : this.stand === 'median' ? medianStep(steps) : null;
    const answer = step === null ? null : answerDie(name.kind, { step }, draw, gen);
    return answer && 'value' in answer ? answer.value : natural;
  }
}
