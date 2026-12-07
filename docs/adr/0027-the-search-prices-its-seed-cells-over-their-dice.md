---
Status: accepted (round 91, #241; the user ruled on 05.12.2026). Amends the cost budget (+20 %) of ADR 0009 and builds on ADR 0023 and ADR 0026.
---

# The search prices its seed cells over their dice

A root cell that no class plan covers (a singles cell with no accuracy or kill roll to name, a doubles cell the pair plan hands to its eight-seed fallback) read one random seed, or the mean of a few. A paralysed or frozen mover then counted as stopped or as moving by that one draw, whatever the chance (full paralysis is 1 in 4 in Generation 9 and 1 in 8 in Champions; the thaw is 1 in 5 in Generation 9 and 1 in 4 on the first turn in Champions). ADR 0026 gave the prover's cells their dice tree; the search kept its seeds.

## The decision

- **A seed cell reads its dice tree** ([`search/tree-cell.ts`](../../packages/eval-engine/src/search/tree-cell.ts), the tree of ADR 0026). Every chance die splits by the chance of its own call, each critical hit is a branch of its own, a speed tie splits into its two orders at one half each, and the cell's value is the mean of its leaves' values weighted by their shares. The tree runs with the stand `'seed'` and `holdRolls`: the damage roll stays at the seed's step, so the search adds no branch for it. A tree with one leaf leaves the cell as the seed's play, digit for digit.
- **Caps, all counts of plays.** A singles tree may take 48 plays (`SEARCH_TREE_PLAYS`), a doubles tree 8 (`PAIR_TREE_PLAYS`). A tree whose first play already shows more leaves than the cap stops after that play (`TreeOptions.estimate`), so a cell that would hit the cap costs one play, and the cell keeps its seeds. The prover keeps its own caps (ADR 0026): `MAX_TREE_PLAYS` (160) for a singles cell and `PROVER_TREE_PLAYS` (48) for a doubles cell, with the estimate and without `holdRolls`. Named together: the search's singles cell takes 48 plays, its doubles cell 8, the prover's singles cell 160 and its doubles cell 48.
- **Where it reads.** The singles root matrix (`plainCell`, `tiedSample` in `search/cell-sampler.ts` and `search/tie-sample.ts`), the doubles pair plan's fallback cells (`fallbackCell` with `byDice` in `pair/sampler.ts`), the pair plan's plain cells, and the answer round's plain cells without a deepening (`plainValue` in `search/position.ts`). The cell's trend probe keeps the seed's child against that child's own leaf (`baseDraws: [{ index: 0 }]`).
- **What keeps its seeds.** A cell whose outcome rests on a draw no die names: a random-call move such as Metronome, a random target between two foes and a drag-in (`SEED_BOUND` in `pair/guards.ts`, the random-call list of the singles hook, and a tree whose leaf logs a drag line, because a drag-in can sit on a branch the seed never took). Also the verify round's cells (`plainDraws`), the sub-search cells below the root, and the tree search's root plan. Durations (sleep and confusion turns, a trap's length) stay on the seed inside the tree, as in ADR 0026. Generations 1 and 2 have no class plan and read the tree like the others.

## Considered options

- The full tree with the damage roll split into its fact classes: exact, but the search took 2.2 times the time in the singles matrix, 2.5 in the Doubles OU sketch and 4.5 in the VGC sketch (the cost measurement of round 91, against the base of the round). Turned down.
- The tree for one-draw cells only, where the old code drew a single seed (singles): +49 % forks, and 25 of 1,319 cells stayed more than 0.05 off (4 with the held tree at +19 %).
- Singles only: left Doubles OU with 50 of 1,680 cells more than 0.05 off and VGC with 39 of 652, where the held tree reads 0 and 4.
- Doubles trees with the cap of 48 and the damage roll held: +53 % forks in the Doubles OU sketch and +75 % in the VGC sketch. VGC read 32 of 652 cells off against 4 with the cap of 8; the reference falls back to seeds on 13 % of the full tree's VGC calls, as the cap of 8 does on wide cells, so this count favours the cap of 8.

## Consequences

- **Cost, above the budget of ADR 0009.** ADR 0009 allowed +20 % forks and wall time. Against the base of the round (`dd4d50d1`, devbox, shared cores; forks exact, wall time an ABBA mean), the worst group of each family reads: singles matrix in early turns +19 % forks and +26 % wall, late turns unchanged; Doubles OU +28 % forks and +37 % wall in the sketch, +27 % and +28 % in the tree search; VGC +24 % and +52 % in the sketch, +17 % and +19 % in the tree search. The depth-2 re-check stays within +2 % forks. The singles tree search reads 0 % on both, since its sub-search cells keep their draws. The user accepted this cost: Approved (user, 05.12.2026).
- **Accuracy.** Against the full tree's cell values, the cells more than 0.05 off: singles matrix 49 of 1,319 with the seeds, 4 with the held tree; Doubles OU 50 of 1,680 against 0; VGC 39 of 652 against 4 (the full tree's VGC cells fall back to seeds on 13 % of its calls, which favours the cap of 8 in that count). With the damage roll held and the cap of 48, 1 of 2,245 tree calls reached the cap in the three groups.
- **Moved rows.** A priced chance moves values: the recorded matrix reference in `budget.spec.ts`, the roll-grouping fork counts in `eval-search-forks.spec.ts`, a doubles pair value in `cell-blend.spec.ts`, a doubles tie in `cell-sampler.spec.ts` and two trend-probe rows. They wait for the gate of the round, as every re-pin does.
- **Score-touching.** The cache version moves once in round 91, and the measurement is D3.
- **Open for later.** The sub-search cells keep one draw each. The verify round keeps its 16 seeds per plain cell. The search keeps the damage roll at the seed's step: a split of the roll by the board facts it changes (the full tree) costs the multiples above and waits for a faster tree. A doubles cell whose tree needs more than 8 plays keeps its seeds.

Sources: `docs/adr/0009-chance-is-priced-by-outcome-classes-and-tree-chance-nodes-stay-off.md`, `docs/adr/0023-the-tree-holds-no-chance-nodes.md`, `docs/adr/0026-every-matrix-cell-of-the-prover-is-priced-over-its-dice.md`, #241, the user ruling of 05.12.2026.
