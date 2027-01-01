# @fulllifegames/eval-engine

Position evaluation for Pokémon Showdown replays: rebuild the battle at any turn from the replay log, search the position, grade the played turn, and write the game report. Pure computation over `@pkmn/sim` and `@smogon/calc`; the worker pool that runs the search in a browser stays in the app.

## Install

```sh
npm install @fulllifegames/eval-engine @fulllifegames/replay-core @pkmn/sim @pkmn/dex @pkmn/mods @smogon/calc
```

`@pkmn/sim`, `@pkmn/dex`, `@pkmn/mods`, and `@smogon/calc` are peer dependencies, so one copy serves both packages. The package is tested with `@pkmn/sim` 0.11.3 and pins it and `@pkmn/mods` to that exact version, because its speed layer copies the simulator's classes. It ships ES modules for Node 20 or newer and for bundlers.

## Evaluate a replay turn

Copy [`examples/evaluate-turn.mjs`](./examples/evaluate-turn.mjs) next to your `package.json` and run it with a replay link or a saved replay JSON:

```sh
node evaluate-turn.mjs https://replay.pokemonshowdown.com/smogtours-gen8ou-573756 12
node evaluate-turn.mjs ./replay.json 12
```

```js
// Evaluates one turn of a Pokémon Showdown replay and prints the win chance and the top lines of each side.
import { readFile } from 'node:fs/promises';
import { buildTeamsFromReplay, getBranchSimulatorFormat, parseReplayLog } from '@fulllifegames/replay-core';
import {
  reconstructBranchRuntime, reconstructionReached, searchPosition, serializeLiveBattle, validateBranchRuntime,
  winPercent,
} from '@fulllifegames/eval-engine';

async function loadReplay(source) {
  if (/^https?:/.test(source)) {
    const url = source.endsWith('.json') ? source : `${source}.json`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`);
    return response.json();
  }
  return JSON.parse(await readFile(source, 'utf8'));
}

const [source, turnArg] = process.argv.slice(2);
if (!source) {
  console.error('usage: node evaluate-turn.mjs <replay.json | replay URL> [turn]');
  process.exit(1);
}
const turn = Number(turnArg ?? 1);
const replay = await loadReplay(source);
const [p1Name, p2Name] = replay.players;

// One snapshot per turn boundary; the reconstruction corrects the sim's
// guessed damage rolls against it so the position matches the real game.
const snapshots = parseReplayLog(replay.log);
const snapshot = snapshots.find(entry => entry.turn === turn);
if (!snapshot) throw new Error(`turn ${turn} is not in this replay (last turn ${snapshots.at(-1)?.turn ?? 0})`);

const { p1Team, p2Team } = buildTeamsFromReplay(replay.log);
const runtime = await reconstructBranchRuntime({
  format: getBranchSimulatorFormat(replay),
  p1Team,
  p2Team,
  replayLog: replay.log,
  targetTurn: turn,
  snapshot,
  playerNames: [p1Name, p2Name],
});
const problem = validateBranchRuntime(runtime);
if (problem) throw new Error(problem);
if (!reconstructionReached(runtime, turn)) throw new Error(`the guessed sets could not reproduce turn ${turn}`);

// depth 1 = the full joint matrix of this turn, one cell per pair of choices: seconds,
// not minutes. Deeper settings and the MCTS mode take the same call.
const result = searchPosition(serializeLiveBattle(runtime.battleStream.battle), { depth: 1, samples: 1 });

console.log(`Turn ${turn}: ${p1Name} wins ${winPercent(result.score)}% of the time`);
for (const [side, name] of [['p1', p1Name], ['p2', p2Name]]) {
  console.log(`${name}:`);
  for (const choice of result.perSide[side].slice(0, 3)) {
    console.log(`  ${choice.label.padEnd(24)} ${winPercent(choice.ev)}%`);
  }
}
```

The repository's fixture replay (`test/e2e/fixtures/replay.json`) at turn 2 prints:

```
Turn 2: TestPlayer1 wins 54% of the time
TestPlayer1:
  Swords Dance             60%
  Tera Earthquake          54%
  Tera Swords Dance        52%
TestPlayer2:
  Tera Sucker Punch        46%
  → Zamazenta              46%
  Tera Iron Head           46%
```

The fixture is a synthetic four-turn game, so its unrevealed move slots fall back to placeholders; on a real replay `buildTeamsFromReplay` fills them from usage stats and set assumptions when you pass those in (see `@fulllifegames/replay-core`). Depth 1 with one sample takes seconds; `{ depth: 2, samples: 3 }` and `{ mode: 'mcts' }` are the app's deeper settings.

## What the package offers

- Reconstruction: `reconstructBranchRuntime` rebuilds a live `@pkmn/sim` battle at a replay turn from the sets and the protocol log, correcting HP, status, and the active Pokémon against the turn snapshot. It plays each turn with the dice the log names forced (misses, crits, hit counts, secondary effects), so a rebuilt turn shows what the log shows. `validateBranchRuntime` and `reconstructionReached` say whether the rebuild can be trusted. `serializeLiveBattle` and `deserializeBattleExact` round-trip a position as a string. `createBranchState`, `executeBranchChoices`, and `resolveSideChoices` play a branch on turn by turn.
- Search: `searchPosition` runs the fixed-depth matrix search with a regret-matching equilibrium solver. `mctsSearch`, `mctsTreeSearch`, and `mergeMctsTrees` are the DUCT tree mode; its dice follow the Dex chance within the sampling error, with the seed of each expansion hashed from tree and iteration and a root cell priced by outcome classes, secondary effects included; a root cell without a class plan is priced over its dice tree, else by its first seed's play (`EvalCellJob.plain`, `executor-types.ts`). `searchOrchestrated` fans the matrix cells out over a `SearchExecutor` of your own (a worker pool, a queue); `createLocalExecutor` runs them inline. At an open replacement request the executor's `choices` answer carries `forced: true` and the orchestrator sends each cell's sub-search with `turn: true`: the executor then answers with the solved value of the whole turn the child opens, and the replacement is priced by that turn. An executor that never sets `forced` keeps the arrival pricing, and one that ignores `turn` prices each cell by its pruned depth-1 sub-search. `searchLeads(executor, settings, led)` ranks the leads of a Team Preview position by turn 1 played out: it plays every lead of a side with at most six, else the best six of a quick look and the ones in `led`, and marks the rows it did not play `quickLook`. `searchTreesOrchestrated` runs the app's tree search (several trees, the verify pass, the prover) over a `TreeExecutor`, and `createLocalTreeExecutor` runs it in one process, the way the calibration bank does. A search stopped through `shouldStop` before its first iteration returns an empty result. A `TreeExecutor`'s `tree` method takes an optional fourth argument, `onPartial`: the orchestrator passes it to tree 0 only, and only when the caller's callbacks carry an `onPartial`, so the tree hands on its interim result (every 150 iterations, `depthCompleted` is the tree's depth) until the first whole tree ends, and a search without a listener computes none. An executor that ignores the argument keeps the first partial at the end of the first tree. `EvalSettings` carries `depth` (1 to 3), `samples`, `tera`, and `mode`. With `koOdds: false` a search leaves `RankedChoice.koOdds` out, which saves time for a caller that runs many small searches: no score moves, and a report built from such a result names no knockout chances. The search budget decides how the app's Auto line picks its engine: `searchBudget()` returns the budget in force, `autoTurnSettings` resolves one position, and `parseSearchBudget` with `configureSearchBudget` sets a measurement form. By default (`SEARCH_BUDGET_DEFAULT`) doubles run four trees of 600 iterations from the first turn, and singles run a depth-1 matrix with three samples until a quarter of all Pokémon have fainted, then the trees.
- Grading and prose: `parsePlayedActions` and `parsePlayedActionsDoubles` read what was played from a turn's protocol lines. `analyzeTurn` grades it against the search (verdict tiers, regret, sacrifices, reads; with `guessedMoves`, the moves per active slot that no log line shows, and `actives` for the game's rules, it takes back a grade that falls without them and names it in `guess`), `summarizeTurn` writes the sentence, `analyzeLeads` grades team preview (a lead with a `quickLook` alone gets no regret; two leads within `LEAD_TIE_MARGIN` read as level), and `buildGameReport` folds the per-turn analyses into accuracies and key moments. `rollToCopy` picks the die the report calls the game's biggest roll and `rolledCopy` plays that logged turn with the one die turned over, so the report can name the winner's chance after a hit as well as after the miss. `computeBlunders` and `selectKeyTurns` pick the graph markers. `tiedReferenceRows` lists the rows tied with the reference, and `referenceForSide(result, side, played, playedChoice)` returns the grading reference row of a side (the top row, or the best row that keeps the stand-in's part in each slot without a choice), `actedLabel(label, noChoice)` drops those slots from a doubles label, and `replacesText(labels)` writes the "replaces: ..." text of a replacement step. A body that did not act because the log names a reason is a `HeldSlot` (`slot`, `reason`, `named`, `name`) on `SideAnalysis.heldSlots`; `heldWords(entry, name)` writes its words ("flinched", "Taunt stopped Recover"), `standInSlots(side)` lists the slots of both held and no-choice bodies, and `swingStandsIn(analysis)` says whether either side's played line rests on a stand-in.
- Lines: a tree search carries the line of each row it rated (`EvalResult.lines`, the types `EvalLine`, `LineStep`, `LineDie`): up to three turns of both sides' choices with every die at its likeliest result and the win chance at the end. Where the last turn asks a side for a replacement, one more step (`LineStep.replacement`) holds the Pokémon the engine would send in; `EvalLine.awaits` names a side whose request the line leaves open, which Revival Blessing causes, and `EvalLine.revives` the side among them that picks a fainted Pokémon to revive. `EvalLine.unforced` lists what the replay left to the seed, and `unforcedTargets` the side, slot and move of each random target among it. `lineRows` in the settings names the rows that want one, `lineReplies` the answers their lines should meet, and `linePass` asks each tree for that many extra iterations aimed at those rows after its result is final (no score, rank or grade moves; `EvalResult.linePass` records the quota that made stored lines). The lines are read after the prover and move no score. A row can hold a second line, marked `EvalLine.versus: 'worst'`, against the reply the search rates lowest for that row (`worstAnswer(result, side, row)` returns a `WorstAnswer`: the lowest cell of the row among the cells the result trusts, else the row's own floor, with its `basis` named); the dashboard shows it when its "Opponent reads my move" preference (`EvalPreferences.hardMode`) is on. The preference changes no search setting. A host that replays lines itself reads the types `LineRequest` (the row, the lines the trees hold for it, the visits asked), `LinesInput` (the requests with the Tera and sleep clause settings), `LineChoice` (one side's choice in a step; its optional `onlyChoice` lists the slots where the request left that side one legal choice), `TreeLineStep` (a step as a tree carries it) and `RowLines` (every tree's lines by row, on `MctsTreeStats.rowLines`); `SearchExecutor.lines`, where an executor has it, answers a `LinesInput` with `EvalLine`s. A matrix search carries no `lines`; its deepened cells name the replacement their turn made by the static pick as a step flagged `replacement` (`RankedChoice.line`; sub-search results carry them as `EvalResult.staticPicks`), and `formatLine` reads such a step as "replaces: ...", with `replacementWords` exported beside it.
- Games and worlds: `startGameLog` asks a format's own battle what a game from two teams looks like at its start, `checkGameTeams` reports the problems the simulator's team validation finds, and `readGameSeed` checks a typed seed (`DEFAULT_GAME_SEED` is the default). `bringWorlds`, `blendWorlds`, `blendValues` and `BRING_WORLD_CAP` turn a bring-limited game's short side into at most three sets of guesses and blend their searches by usage. `BringWorld` is one such set. The types `NewGameStart`, `NewGameBody`, `StartGameParams`, `GameTeamProblems` and `GameSeedRead` are the shapes of the three game calls. `chainResults` and `chainCount` give the rule of a multi-accuracy move's hit chain over `HitResult`s.
- Win paths: `winPaths(serialized, request, onStep?, runners?, onMeter?)` searches a lost endgame for the ways the losing side could have won and returns a `WinPaths` (`side`, `turn`, and one `WinStep` per kind). A `WinPathsRequest` names the side, the turns to look ahead (default 3), the turn's ranking and the choice played, and may name a Tera allowance, a rule set, a `budget` and a `floor` (the chance below which the luck search stops, default 1 in 1,000). A request with `proof` (`{}`, or `{ choice }` for a sure strike the search's list lacks) replays a win the prover proved: with the proof's `turns` and `rootOrder`, only the `stronger` step runs, tries the proof's choice first and returns its line even when that choice is the one played; when the played choice wins in as large a share of the dice within as few turns, its line is the one returned, and the step's `turns` names the turns of the opening choice's proof. Without `proof` the three steps run in this order, each with a meter of its own, and `onStep` reports each one as it ends: `stronger` (another choice at the turn that wins in a larger share of the dice whatever the opponent answers, found by the forced-win prover), `luck` (the likeliest line that wins if the dice fall right, with the chance of those dice) and `mistake` (the smallest slip by the opponent, a lower-ranked choice at one turn, after which the side wins, with its rank). A `WinStep` is `found`, `none`, `stopped` (the budget ran out first) or `failed`, carries an `EvalLine` where it found one, the `caveat` of its proof (`ForcedWinCaveat`, optional), and reports the work it `spent`. `WIN_BUDGET` (type `WinBudget`) is the cap of one step (the `stronger` step's line search has a meter of its own after the proof, and `spent` adds both), counted in matrix cells and simulator turns, never in seconds, so a step answers the same on every machine. `runOnRequestJob(serialized, ruleset, job, onStep)` is the entry a worker calls: an `OnRequestJob` (`{ kind: 'winPaths', request }` or `{ kind: 'bringRanking', request, share }`; `OnRequestOf` picks one kind out of a union) streams `OnRequestStep`s and ends with an `OnRequestResult`. The job reads the position and writes into no `EvalResult`, and it is not part of the engine protocol below. `onMeter` (the fifth parameter of `winPaths` and of `runOnRequestJob`, the host's entry for a job the user asks for) reports each step's progress as a `WinPathsMeter` (`step` and `percent`), wrapped in an `OnRequestMeter` with the job's `kind` by `runOnRequestJob`.
- Bring sets: `bringRequestOf(game, worlds)` builds a `BringRankingRequest` for one side of a bring-limited game, or returns null where every body comes or a bring list names no set. `bringRanking(request, read, onPartial?, leads?)` ranks every set (`BringRanking`) and takes the brought set's turn 1 from `leads`, the result of `searchLeads` for the same teams, where it is given; `read` answers a `BringShare`, on one thread `share => readBringSets(request, ruleset, share)`. `bringSets(teamSize, count)` lists the sets, and `BRING_CUT` says how many of them get turn 1 played.
- Engine protocol: another engine can answer PS Dashboard's positions over HTTP (`ps-dashboard-engine/1`, described in [ENGINES.md](https://github.com/FullLifeGames/PSDashboard/blob/master/ENGINES.md)). `ENGINE_PROTOCOL` and the types `EngineRequest`, `EngineResponse`, and `EngineOption` describe it; `engineRequestFor` builds the request the dashboard sends for a serialized position, `buildEngineRequest` takes options of your choice, `validateEngineResponse` runs the dashboard's checks on an answer, and `engineResponseToResult` reads it into an `EvalResult`. `npx @fulllifegames/eval-engine check-engine <url> [--budget <ms>] [--origin <origin>]...` runs `checkEngine` against an endpoint with the positions in `samples/` (singles, doubles, VGC). It reads every answer the way the dashboard does, times it against the budget (5000 ms unless `--budget` sets another), and asks the browser's preflight question (CORS) for each page that hosts the dashboard; `--origin` replaces that list, once per origin. The command exits with 0 when everything passes, 1 when a check fails and 2 when the command line is wrong.
- Names and labels: `clickText`, `displayName`, `shownTarget` and `unnamedTarget` write a click and its names as the app does. `withShownNames` adds the species of a switch-in or a target to a side's slot choices. `splitCombinedLabel` splits a doubles label into its slots, `leadSpeciesOf` reads the species of a lead label, and `caughtWords` writes the words for a Pokémon caught on its way out.
- Display helpers: `winProbability`, `winPercent`, `winPctText`, and `winDeltaText` turn scores into percentages, and `chanceGapPoints` and `chanceGapText` give the size between two printed chances; `calcSingleDamageRange` gives damage previews; `notationSlotChoice` and `notationSideLabel` write chess-style notation.
- Types for all of the above: `EvalResult`, `RankedChoice`, `TurnAnalysis`, `GameReport`, `BranchRuntime`, `BranchSimState`, and their parts.

- Pokémon Champions: battles in Champions formats run on the Champions mod of `@pkmn/mods`, which loads on demand the first time a Champions position is built (`loadSimMods(format)` registers the base mod and the regulation mod `championsregmb`, and a host awaits it before it asks replay-core's resolver, `calcModOf` and `customGameOf`; `new TeamValidator(<Champions format>)` needs the same `await loadSimMods(format)` and throws "should be a 'Format'" until it has run), and the search scores them with Champions' own weight tables.
- Speed layer: under Node the engine runs the simulator through a faster battle copy and event dispatch by default. Set `EVAL_SIM_FAST=0` to switch the layer off, or `EVAL_SIM_FAST=rules,clone,dispatch` (any subset) to pick levers. A browser host leaves it off until it configures it; the app reads the `localStorage` key `ps-replay-interceptor:sim-fast` (same values) and turns the layer off for an unknown one.

The barrel is the API: it lists what the app, its worker, and the examples use, plus every type those signatures mention. `test/regression/fixtures/api/eval-engine.txt` in the repository pins that list, so widening the surface is a one-line edit to `src/index.ts` plus a snapshot refresh.

## Tests

The package's own suite lives under `test/` (white-box against `src/`; not part of the published package). From the repository root:

```sh
npm test -w packages/eval-engine
```

`npm run test:regression` at the root runs it together with the app's suite.

Versioning, publishing, and the license live in the [repository README](https://github.com/FullLifeGames/PSDashboard#readme); the app at the repository root consumes this package through the npm workspace.
