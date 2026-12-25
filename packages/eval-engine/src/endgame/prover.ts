import type { Battle } from '@pkmn/sim';
import { createMatchupCache, type MatchupCache, type StaticRuleset } from '../eval-function.ts';
import { createRootPosition, legalChoices, positionBattle, type ChoiceOption, type SimPosition } from '../forward-model.ts';
import { isCombined } from '../search/hints.ts';
import { leafValue } from '../search/leaf.ts';
import { searchOptions } from '../search/options.ts';
import { MIN_FORCED_MASS, PROVER_ROOT_ROWS, type ForcedWinCaveat, type ForcedWinProof, type TeraAllowance } from '../types.ts';
import { endgameChildren, type EndgameChild } from './children.ts';
import { FIRST_PASS_DEPTH, INNER_CANDIDATES, PASSES, PROVER_BUDGET, PROVER_DRAW_BUDGET, PROVER_INNER_DRAW_BUDGET, type Pass, type ProverBudget, type ProveRequest } from './prover-budget.ts';
import { cellProof, worse } from './prover-cell.ts';
import { CellBook, type RowDraw } from './prover-cells.ts';
import { proveChildren } from './prover-children.ts';
import { NONE, OPEN, SURE, WON, openFields, orderByOdds, orderByRanking, minWithin, other, proofCaveat, proofTurns, wonBy, type Cell, type CellProof, type Proven, type Side } from './prover-order.ts';
import { cachedStrike, rootChoiceFields } from './prover-strike.ts';

export { PROVER_BUDGET, type ProverBudget, type ProveRequest } from './prover-budget.ts';
export { dominates } from './prover-order.ts';

/** The forced-win prover: an AND/OR proof search; design in EVALUATION.md "The forced-win prover" and ADR 0026. */

interface Memo extends Proven { remaining: number; wide: boolean }
interface Book { proofs: Map<string, Memo>; reach: Map<string, number> }
const newBook = (): Book => ({ proofs: new Map(), reach: new Map() });
export interface ProofPlan { own: ChoiceOption; reply: ChoiceOption }
interface ReplyProof { proven: Proven; cells: CellProof[]; plan?: ProofPlan; choice?: string }
/** The defaults are the production path. */
export interface ProverExtras { floor?: number; plan?: boolean; onWork?: (share: number) => void; firstPassOf?: ForcedWinProver }
interface ProverOptions { tera?: TeraAllowance; sleepClause?: boolean; ruleset?: StaticRuleset }

export class ForcedWinProver {
  /** Swapped for a fresh book during a lazy pass: a lazy mass must never answer the full pass. */
  private book = newBook();
  private lazy = false;
  private readonly drawn: CellBook;
  private readonly entered = new Set<string>();
  private readonly inProgress = new Set<string>();
  private readonly strikes: WeakMap<SimPosition, ChoiceOption | null>;
  private readonly cache: MatchupCache;
  private readonly side: Side;
  private readonly first: boolean;
  private readonly opts: ProverOptions;
  private budget: ProverBudget;
  private depth: number;
  private wide = false;
  private readonly floor: number;
  private readonly planned: boolean;
  private readonly onWork: ((share: number) => void) | undefined;
  readonly plans = new Map<string, ProofPlan>();
  /** A states or cells cap cut a branch; a depth cut is the turns asked and does not count. */
  capped = false;
  states: number;
  cells: number;

  constructor(side: Side, opts: ProverOptions, budget: ProverBudget, spent: { states: number; cells: number }, extras: ProverExtras = {}) {
    this.side = side;
    this.opts = opts;
    this.first = extras.firstPassOf !== undefined;
    this.drawn = extras.firstPassOf?.drawn ?? new CellBook();
    this.strikes = extras.firstPassOf?.strikes ?? new WeakMap();
    this.cache = extras.firstPassOf?.cache ?? createMatchupCache(opts.ruleset);
    this.budget = budget;
    this.depth = budget.depth;
    this.states = spent.states;
    this.cells = spent.cells;
    this.floor = extras.floor ?? MIN_FORCED_MASS;
    this.planned = extras.plan ?? false;
    this.onWork = extras.onWork;
  }

  private work(): void { this.onWork?.(Math.max(this.states / this.budget.states, this.cells / this.budget.cells)); }

  private get last(): boolean { return this.depth >= this.budget.depth; }

  private lost(mass: number): boolean { return mass <= 0 || mass < this.floor; }

  prove(position: SimPosition, ply: number): Proven {
    const battle = positionBattle(position);
    if (battle.ended) return wonBy(battle, this.side) ? WON : NONE;
    const key = this.drawn.keyOf(position);
    const hit = this.book.proofs.get(key);
    if (hit && this.settled(hit, this.depth - ply)) return hit;
    if (this.inProgress.has(key) || ply >= this.depth || !this.enter(key)) return hit ?? OPEN;
    this.inProgress.add(key);
    const { proven, plan } = this.expand(position, ply, null);
    this.inProgress.delete(key);
    const kept = hit && hit.mass >= proven.mass ? { ...hit, reach: Math.min(hit.reach, proven.reach) } : proven;
    this.book.proofs.set(key, { ...kept, remaining: this.depth - ply, wide: this.wide || this.last });
    if (plan && proven.mass > 0 && kept === proven) this.plans.set(key, plan);
    return kept;
  }

  private settled(hit: Memo, remaining: number): boolean {
    return hit.reach <= hit.mass || (hit.remaining >= remaining && (!this.wide || hit.wide || hit.mass > 0));
  }

  private enter(key: string): boolean {
    if (this.entered.has(key)) return true;
    if (this.states >= this.budget.states) {
      this.capped = true;
      return false;
    }
    this.states += 1;
    this.entered.add(key);
    this.work();
    return true;
  }

  private candidatesOf(position: SimPosition, own: ChoiceOption[], order: (options: ChoiceOption[]) => ChoiceOption[], limit: number): ChoiceOption[] {
    const strike = cachedStrike(this.strikes, position, this.side, own, this.opts.tera);
    const today = order(strike ? own.filter(option => option.choice !== strike.choice) : own).slice(0, limit);
    return strike ? [strike, ...today] : today;
  }

  rootCandidates(root: SimPosition, rootOrder: string[]): string[] {
    const own = searchOptions(root, this.side, this.opts);
    const order = (options: ChoiceOption[]) => (rootOrder.length > 0 ? orderByRanking(options, rootOrder) : orderByOdds(positionBattle(root), this.side, options));
    return this.candidatesOf(root, own, order, PROVER_ROOT_ROWS).map(candidate => candidate.choice);
  }

  // Replies are every legal choice of the simulator, never the tree's doubles combo list: that list is a search budget,
  // not a refutation. A single slot keeps the engine's list, without field moves that fail into a standing condition.
  expand(position: SimPosition, ply: number, rootOrder: string[] | null): ReplyProof {
    const battle = positionBattle(position);
    const own = searchOptions(position, this.side, this.opts);
    const replies = this.replyChoices(position);
    if (own.length === 0 || replies.length === 0) return { proven: NONE, cells: [] };
    const order = (options: ChoiceOption[]) => (rootOrder && rootOrder.length > 0 ? orderByRanking(options, rootOrder) : orderByOdds(battle, this.side, options));
    const candidates = this.candidatesOf(position, own, order, rootOrder ? PROVER_ROOT_ROWS : INNER_CANDIDATES);
    if (rootOrder) return this.rootLoop(position, ply, candidates, replies);
    return this.innerLoop(position, ply, candidates, replies);
  }

  private innerLoop(position: SimPosition, ply: number, candidates: ChoiceOption[], replies: ChoiceOption[]): ReplyProof {
    let best: ReplyProof = { proven: NONE, cells: [] };
    let reach = 0;
    for (const candidate of candidates) {
      const key = `${this.drawn.keyOf(position)}|${candidate.choice}`;
      const known = this.book.reach.get(key) ?? 1;
      if (this.lost(known) || known <= best.proven.mass) continue;
      const attempt = this.replies(position, candidate.choice, replies, ply);
      this.book.reach.set(key, Math.min(known, attempt.proven.reach));
      reach = Math.max(reach, attempt.proven.reach);
      if (attempt.proven.mass > best.proven.mass) best = this.planned ? { ...attempt, plan: this.planOf(candidate, attempt) } : attempt;
      if (best.proven.mass >= 1) break;
      if (this.holdsNext(attempt.proven)) break;
    }
    return { ...best, proven: { ...best.proven, reach: Math.max(reach, best.proven.mass) } };
  }

  private holdsNext({ reach, mass }: Proven): boolean {
    return !this.last && reach >= SURE && (!this.wide || mass > 0);
  }

  /** The reply of an AND node's proof with the minimum mass (the first in the node's order on a tie). */
  private planOf(own: ChoiceOption, attempt: ReplyProof): ProofPlan | undefined {
    const worst = attempt.cells.reduce<CellProof | null>((low, proof) => (!low || proof.proven.mass < low.proven.mass ? proof : low), null);
    return worst ? { own, reply: worst.cell.reply } : undefined;
  }

  candidateProof(position: SimPosition, own: ChoiceOption): ReplyProof {
    const proof = this.pass(position, own.choice, this.replyChoices(position), 0, false);
    return this.planned ? { ...proof, plan: this.planOf(own, proof) } : proof;
  }

  planAt(position: SimPosition, ply: number): { proven: Proven; plan: ProofPlan | null } {
    const proven = this.prove(position, ply);
    return { proven, plan: this.plans.get(this.drawn.keyOf(position)) ?? null };
  }

  private replyChoices(position: SimPosition): ChoiceOption[] {
    const legal = legalChoices(position, other(this.side), { tera: this.opts.tera });
    return isCombined(legal) ? legal : searchOptions(position, other(this.side), this.opts);
  }

  private rootLoop(position: SimPosition, ply: number, candidates: ChoiceOption[], replies: ChoiceOption[]): ReplyProof {
    let best: ReplyProof = { proven: NONE, cells: [] };
    let passed = false;
    const ranked = this.strikes.get(position) ? 1 : 0;
    for (const [index, candidate] of candidates.entries()) {
      const early = index === ranked ? this.firstPass(position, candidates.slice(ranked), replies, ply) : null;
      if (early) return early;
      const { lazy, attempt } = this.passes(position, candidate, replies, ply);
      if (lazy.proven.mass < this.floor) continue;
      passed = true;
      const better = attempt.proven.mass > lazy.proven.mass ? attempt : lazy;
      if (better.proven.mass > best.proven.mass) best = { ...better, choice: candidate.choice };
      if (best.proven.mass >= 1) return best;
    }
    if (passed) return best;
    for (const candidate of candidates) {
      const attempt = this.deepen(position, candidate.choice, replies, ply);
      if (attempt.proven.mass > best.proven.mass) best = { ...attempt, choice: candidate.choice };
      if (best.proven.mass >= 1) break;
    }
    return best;
  }

  private firstPass(position: SimPosition, candidates: ChoiceOption[], replies: ChoiceOption[], ply: number): ReplyProof | null {
    if (candidates.length < 2) return null;
    const pass = new ForcedWinProver(this.side, this.opts, { ...this.budget, depth: FIRST_PASS_DEPTH }, this, { floor: SURE, firstPassOf: this });
    for (const { choice } of candidates) {
      const attempt = pass.replies(position, choice, replies, ply);
      [this.states, this.cells] = [pass.states, pass.cells];
      if (attempt.proven.mass >= SURE) return { ...attempt, choice };
    }
    return null;
  }

  // The sure strike runs on cells of its own, given back unless it ends the root: the candidates meet the full budget.
  private passes(position: SimPosition, candidate: ChoiceOption, replies: ChoiceOption[], ply: number): { lazy: ReplyProof; attempt: ReplyProof } {
    const strike = this.strikes.get(position)?.choice === candidate.choice;
    const [before, budget] = [this.cells, this.budget];
    if (strike) this.budget = { ...budget, cells: before + budget.cells };
    try {
      const lazy = this.pass(position, candidate.choice, replies, ply, true);
      const attempt = lazy.proven.mass >= this.floor && lazy.proven.mass < 1 ? this.pass(position, candidate.choice, replies, ply, false) : lazy;
      if (strike && Math.max(lazy.proven.mass, attempt.proven.mass) < 1) this.cells = before;
      return { lazy, attempt };
    } finally {
      this.budget = budget;
    }
  }

  private pass(position: SimPosition, ownChoice: string, replies: ChoiceOption[], ply: number, lazy: boolean): ReplyProof {
    if (!lazy) return this.deepen(position, ownChoice, replies, ply);
    const full = this.book;
    this.book = newBook();
    this.lazy = true;
    try {
      return this.deepen(position, ownChoice, replies, ply);
    } finally {
      this.lazy = false;
      this.book = full;
    }
  }

  private deepen(position: SimPosition, ownChoice: string, replies: ChoiceOption[], ply: number): ReplyProof {
    let best: ReplyProof = { proven: OPEN, cells: [] };
    const starvable = replies.length > 1;
    const passes: Pass[] = starvable ? PASSES.filter(pass => pass.depth < this.budget.depth) : [];
    try {
      for (const { depth, wide = false } of [...passes, { depth: this.budget.depth }]) {
        if (wide && best.proven.mass > 0) continue;
        this.depth = depth;
        this.wide = wide;
        const attempt = this.replies(position, ownChoice, replies, ply);
        if (attempt.proven.mass > best.proven.mass || best.cells.length === 0) best = attempt;
        if (this.last || this.lost(attempt.proven.reach) || attempt.proven.reach <= best.proven.mass) break;
      }
    } finally {
      this.depth = this.budget.depth;
      this.wide = false;
    }
    return best;
  }

  candidateMass(position: SimPosition, ownChoice: string, lazy: boolean): Proven {
    return this.pass(position, ownChoice, this.replyChoices(position), 0, lazy).proven;
  }

  private rowDraw(position: SimPosition, ownChoice: string, replies: ChoiceOption[], drawBudget: number): RowDraw {
    return {
      replies,
      fits: count => {
        if (this.cells + count > this.budget.cells) this.capped = true;
        return this.cells + count <= this.budget.cells;
      },
      draw: reply => {
        const [p1Choice, p2Choice] = this.side === 'p1' ? [ownChoice, reply.choice] : [reply.choice, ownChoice];
        this.cells += 1;
        this.work();
        return { reply, p1Choice, p2Choice, ...endgameChildren(position, p1Choice, p2Choice, drawBudget) };
      },
      worth: cell => this.ownStatic(cell),
    };
  }

  private replies(position: SimPosition, ownChoice: string, replies: ChoiceOption[], ply: number): ReplyProof {
    const battle = positionBattle(position);
    const drawBudget = ply === 0 ? PROVER_DRAW_BUDGET : PROVER_INNER_DRAW_BUDGET;
    const key = `${this.drawn.keyOf(position)}|${ownChoice}|${drawBudget}`;
    const ask = this.rowDraw(position, ownChoice, replies, drawBudget);
    const cells = this.first ? this.drawn.oneByOne(key, ask) : this.drawn.wholeRow(key, ask);
    if (!cells) return { proven: OPEN, cells: [] };
    const proofs: CellProof[] = [];
    let mass = 1;
    let reach = 1;
    let turns = 0;
    let caveat: ForcedWinCaveat = 'none';
    let delay: string | undefined;
    for (const cell of cells) {
      if (!cell) return { proven: OPEN, cells: [] };
      const proof = this.cell(battle, cell, ply);
      proofs.push(proof);
      mass = Math.min(mass, proof.proven.mass);
      reach = Math.min(reach, proof.proven.reach);
      if (this.lost(reach)) return { proven: NONE, cells: proofs };
      if (this.last && this.lost(mass)) break;
      turns = Math.max(turns, proof.proven.turns);
      caveat = worse(caveat, proof.proven.caveat);
      delay ??= proof.proven.delay;
    }
    if (this.lost(mass)) return { proven: { ...NONE, reach }, cells: proofs };
    const within = minWithin(proofs.map(proof => proof.proven.within), turns);
    return { proven: { mass, reach, turns, caveat, within, ...(delay ? { delay } : {}) }, cells: proofs };
  }

  private ownStatic(cell: Cell): number {
    const sign = this.side === 'p1' ? 1 : -1;
    return sign * cell.children.reduce((sum, child) => sum + child.share * leafValue(positionBattle(child.position), this.cache), 0);
  }

  private cell(root: Battle, cell: Cell, ply: number): CellProof {
    const { read, view, sources } = this.drawn.viewOf(root, cell, this.side);
    // A plain cell whose draws disagree on a knock-out has no class to prove per.
    if (cell.unpriced && cell.plain && !read) return { cell, proofs: [], proven: NONE };
    const floor = !read && view.missing.length === 0 ? this.floor : 0;
    // A turned child that ended costs no cell and no state, so the lazy pass reads it.
    const own = (child: EndgameChild, index: number): Proven => (!read?.delays[index] && !(this.lazy && child.turned && !child.ended) ? this.prove(child.position, ply + 1) : NONE);
    const proofs = proveChildren(view.children, sources, floor, own, proof => (this.last ? proof.mass : proof.reach));
    return cellProof(root, cell, view, proofs, read, this.side);
  }
}

/** Proves a forced win for the side from a serialized battle or a root position the caller already holds. */
export function proveForcedWin(rootOrSerialized: string | SimPosition, request: ProveRequest): ForcedWinProof {
  const root = typeof rootOrSerialized === 'string' ? createRootPosition(rootOrSerialized, request.ruleset) : rootOrSerialized;
  const battle = positionBattle(root);
  const budget = { ...PROVER_BUDGET, ...request.budget };
  const spent = request.spent ?? { states: 0, cells: 0 };
  const prover = new ForcedWinProver(request.side, { tera: request.tera, sleepClause: request.sleepClause, ruleset: request.ruleset }, budget, spent);
  if (battle.ended || prover.states >= budget.states) return { ...NONE, openValue: null, states: prover.states, cells: prover.cells };
  const candidates = prover.rootCandidates(root, request.rootOrder);
  if (candidates.length === 0) return { ...NONE, openValue: null, states: prover.states, cells: prover.cells };
  prover.states += 1;
  const { proven, cells, choice } = prover.expand(root, 0, candidates);
  const fields = openFields(battle, request.side, cells, createMatchupCache(request.ruleset));
  const delayName = proven.delay ? battle.dex.moves.get(proven.delay).name : undefined;
  return { mass: proven.mass, turns: proofTurns(proven), caveat: proofCaveat(proven), ...(proven.delay ? { delay: proven.delay } : {}), ...fields, ...rootChoiceFields(root, request.side, { tera: request.tera, sleepClause: request.sleepClause }, choice, proven.mass), ...(delayName ? { delayName } : {}), states: prover.states, cells: prover.cells };
}
