---
Status: accepted (round 91, #241 and #243; the user ruled on 29.11.2026 and 30.11.2026). Supersedes ADR 0020.
---

# Every matrix cell of the forced-win prover is priced over its dice

ADR 0020 priced a cell's chance by outcome classes with one representative child per class and, where the class plan did not cover the cell (every doubles cell, a singles cell with a stalling move), by three or five agreeing draws. A die that no class names (the thaw after a freeze, a crit, a roll that decides a knock-out together with a crit) kept the value of whatever the cell's seed drew. The same board proved 0 %, 8 % or 10 % by a hash of its text, a split cell without a stall proved nothing, and a doubles proof said "on the sampled rolls". Ice Beam's freeze that has to hold through the foe's one move is 0.1 x 0.8 by the Dex (`icebeam.secondary`, `frz.onBeforeMove`; Champions 0.1 x 0.75), and no reading gave that number on every seed.

## The decision

- **Kept from ADR 0020.** The AND/OR proof over the endgame children, the memo, the budget in matrix cells (`PROVER_BUDGET`: 100 cells, 200 states, depth 12; `WIN_BUDGET` for the win paths), no wall clock, three root candidates and the sure strike, the lazy pass, the delay rule and its soundness, the score lift `mass * sign + (1 - mass) * openValue`, `MIN_FORCED_MASS`, `SPOKEN_MASS`.
- **A cell's children come from its dice tree** ([`dice/cell-tree.ts`](../../packages/eval-engine/src/dice/cell-tree.ts), read through [`endgame/tree-children.ts`](../../packages/eval-engine/src/endgame/tree-children.ts)). Every chance die the simulator draws splits by the chance its own call passes (`randomChance`, a `random(100)` with a chance), a hit count by its draw's items, a speed tie between the sides into its two orders, and a damage roll into the runs of steps whose board facts differ, each by its share of the steps. Each critical hit is a child of its own (user ruling of 30.11.2026). The shares are products of the simulator's own chances and sum to 1 within 1e-9.
- **The prover merges the leaves that end in the same position** (`endgameKey`). The endgame solver reads the same children (one rule, one module). A tree cell is never unpriced, has no `missing` class, no `delaySplit` and no caveat: `survivedHit` and the sampled-rolls caveat read only a cell that fell back. Where the class plan covers the cell, each child carries the class key of its leaf (`classifyChild`), so the helping rule and the open event read tree children as they read class children.
- **A cell the tree cannot price** (more than `MAX_TREE_PLAYS` plays, a forced answer the draw refuses, shares off 1) keeps the class path and then the plain path with their caveats; the cell says why (`fell`) and how many plays it spent (`plays`).
- **Not part of this decision.** The search's one-draw cells (`search/cell-sampler.ts`) keep their draw until the user rules on them (K15).

## Soundness of a fully explained split (#243)

A doubles cell whose draws disagree on who faints used to prove nothing, because three or five draws are a sample and a die that none of them rolled stays unseen. The tree does not sample. It plays the cell on one seed and decides the dice of that play one at a time: a chance die is answered by the simulator's own comparison (`ForcedDicePRNG.decide`: yes is a draw below the numerator, no a draw at or above it), so each branch is a real continuation of the game, and the dice the continuation draws later are found by playing it. The dice of one play depend on the answers before them (a failed Protect never draws the foe's accuracy die), so the leaves are disjoint events whose shares are the products of the conditional chances along their paths. They sum to 1, and the tree refuses the cell otherwise (`sum`). A die the play draws twice under one name is one decision per draw (each hit of a multi-hit move has its own crit and roll). A damage roll splits where the facts that later turns read (a faint, a status, an item) differ at the lowest and the top step, found by bisection under the premise that facts change in runs as the damage rises (`cell-tree-sweep.spec.ts` plays it for every Generation and the Champions mod). So the mass of a cell is the expectation, over the dice the walk names, of the proof of the position each leaf ends in, and a mass of the proof is exact over those dice. A hold of a repeated Protect that lets the partner hit is one child of share 1/3 whose position is proven on its own, so Champions VGC 2694505370 turn 10 reads (2/3)(23/24): the failed Protect wins unless the foe's Wood Hammer crits.

What the proof still takes from the cell's seed: the draws that no die names (the length of a sleep, a confusion or a trap, a random target, a drag, Metronome's pick; each leaf counts them in `unnamed`), the HP of a survivor inside one class of a damage roll (the median step), and a speed tie between two bodies of one side. The inner node tries two candidates besides the sure strike, so a mass is a lower bound over the side's choices and exact over the dice of the line it proves.

## Considered options

- Keep ADR 0020 and price the win paths alone through a tree over the chance dice (R91K9 a, 1 to 1.45 times today's cost, lossless): turned down by the user's ruling of 29.11.2026, since the panel and the card would read different numbers for one board.
- Merge the leaves by board facts, so a crit that leaves the same facts as its hit folds into it (R91K10 a): fewer children, 312 of 350 cells on VGC 2629703929 turn 13, the Flame Charge line at 0.281; turned down by the ruling of 30.11.2026 for a child per crit.
- A share cut (branches under 0.001 take the seed): changed no reading and saved no play in the first study.
- The prototype that read an unpriced split through `delaySplit` for every plain cell: one draw's rolls and crits stand for the cell, and the doubles freeze board reads 10 % against the game's 8 %.

## Consequences

- Cost, measured on the 163 positions of round 89 with the production prover and the bank's loop, the tree against stage 1's head in turn on each root (devbox, shared cores, so ratios only): the prover took 3.20 times the base over all positions (singles 2.93, Doubles OU 3.27, VGC 3.01, Champions OU 5.35, Champions VGC 3.43). Eight proofs of the side that won fell to the cell budget (the 100 matrix cells hold fewer positions when each critical hit is a child), rows that met a cap rose from 33 to 56, and 68 of 8,660 cells fell back on the plays cap of 160. Merging by board facts, so that a crit with the same facts as its hit folds into it, lost 3 proofs, met a cap in 45 rows and took 3.36 times. Both are above the line of the plan (no lost proof of the side that won, no rise in the cap count, at most 3 times per family), so the choice between the two goes back to the user with these numbers.
- ADR 0020 stays as the record of the prover's design and of the class model that is now the fallback.
- Score-touching: the cache version moves once in round 91, and the measurement is D3 (bank, the four holdouts, three byte-identical feedback runs, the tier census).
- #243 closes with this decision.

Sources: `docs/adr/0020-a-forced-win-prover-lifts-the-score-after-the-root-search.md`, `docs/adr/0022-the-reconstruction-forces-the-logged-dice.md`, #241, #243, #145, the user gates of 29.11.2026 and 30.11.2026.
