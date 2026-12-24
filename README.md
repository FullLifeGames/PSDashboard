# PS Dashboard

[![Deploy GitHub Pages](https://github.com/FullLifeGames/PSDashboard/actions/workflows/pages.yml/badge.svg)](https://github.com/FullLifeGames/PSDashboard/actions/workflows/pages.yml) [![Tests](https://github.com/FullLifeGames/PSDashboard/actions/workflows/test.yml/badge.svg)](https://github.com/FullLifeGames/PSDashboard/actions/workflows/test.yml) [![Release](https://img.shields.io/github/v/release/FullLifeGames/PSDashboard)](https://github.com/FullLifeGames/PSDashboard/releases/latest)

Chess-style analysis for Pokémon Showdown replays. Load a replay, scrub to any turn, read the engine's evaluation, and play out your own line from there.

![PS Dashboard at turn 12 of a Gen 8 OU tournament game: the replay and the turn dock on the left, the evaluation and the turn's analysis on the right](./public/ps-dashboard.png)

- **Use it:** [release](https://fulllifegames.com/Tools/PSDashboard/) · [nightly](https://fulllifegames.github.io/PSDashboard/) · [all hosted builds](https://fulllifegames.github.io/PSDashboard/versions/)
- **Read more:** [ARCHITECTURE.md](./ARCHITECTURE.md) for how the code works · [EVALUATION.md](./EVALUATION.md) for what the engine computes and how far to trust it · [ENGINES.md](./ENGINES.md) for plugging in an engine of your own · [ARCHITECTURE-DETAILS.md](./ARCHITECTURE-DETAILS.md) and [EVALUATION-DETAILS.md](./EVALUATION-DETAILS.md) for the mechanisms behind them

## What it does

- **Load any replay.** A Showdown URL, a `psim.us/r/<id>` short link, or an id (private `-…pw` links and smogtours ids included), or a downloaded replay `.html` or raw protocol log dropped onto the page.
- **See both teams.** Revealed facts come from the protocol, the rest from usage stats and Smogon sets, and EV spreads are fitted to the damage the replay showed. Every field is labeled revealed, sheet, guessed, or manual. In a game without Team Preview (Gen 1 to 4) a side that never showed its whole team gets stand-ins for the missing Pokémon, guessed from the format's teammate statistics and marked as not revealed, with the badge `guessed`. A Random Battle has no such statistics, so its stand-ins come from the format's random-set data and the mark says so. In a bring-limited game (VGC, Champions VGC, Battle Stadium Singles) a side whose game ended before its last brought Pokémon entered gets one guess for each missing one, marked "Not fielded (guessed from usage)".
- **Read the position like a chess engine.** A search on the real simulator plays out every legal choice pair, solves the result as a matrix game, and reports a win probability calibrated on real game outcomes. It covers singles, doubles, VGC bring-four, and Pokémon Champions, where each regulation reads its own mod: a Reg M-B game plays on `championsregmb` (Rock Slide at 90 % with a 30 % flinch, Stalwart stopped by a Substitute, its PP and legal sets), every other regulation on the base Champions mod.
- **Grade the whole game.** `Analyze game` draws the win-probability graph, bands every turn as inaccuracy, mistake, or blunder, splits each swing into decision and luck, grades each player's lead by turn 1 played out, and writes a report with accuracy scores, key moments, paid-off reads, and, when a sure kill missed, the die that swung the game with the winner's chance after a hit and after the miss.
- **Read a turn's payoff matrix.** `Open matrix` on the turn card opens the whole choice-by-choice table in a dialog: every pair of choices at Player 1's win probability, the played row and column and the engine's best row and column marked in words, each player's worst reply marked, every choice with its equilibrium weight. A click on a cell plays that pair out. In doubles, a choice whose guaranteed floor comes from a reply the table does not list gets a line under the table. The overview keeps its small `Matrix` toggle.
- **Play your own line.** Execute a different move at any turn, turn 0 included, and the variation opens right there. Step back, try another move, or let the engine finish the game for both sides. At Turn 0 of a game with Team Preview, `Use engine's leads` under the sentence above the lead tiles picks the engine's best lead for both players, and in a bring-limited game the rest of the four (or three) each player brought follows. It fills the tiles and starts nothing; `Analyze game` ranks the leads first. The dock's `Dice · What if` list offers the moves the game's format allows: the Champions mod's moves in a Champions game, the simulator's pool for a Past species in a National Dex draft.
- **Read the lines.** Under a turn's analysis the `Lines` toggle opens the Lines section, which starts closed like the Explanation and closes again on every turn; it shows, for each player, the engine's line and the line that was played: up to three turns of both players' choices with every die at its likeliest result, and the win chance at the end. `▶ Play` opens the line as a variation with those dice forced. A row's percentage averages many outcomes and a line follows one of them, and the section says why the two numbers differ.
- **Game review.** A closed section under the game report and under each turn's card that lists each player's graded turns with the engine's line and the played line, marks them on the graph (a circle for player 1, a square for player 2) and adds an `Endgame` row for the player who lost an endgame. A click on a row's turn shows that turn's card above the review, which stays open and marks the row; the section stays open or closed while the game is loaded.
- **Opponent reads my move.** A checkbox in the `Setup` menu, off by default, with a note under it that says what it does: in a variation, each move you pick meets the reply the search rates lowest for it, where the opponent otherwise answers with its top choice. A click on an engine move names that reply in its title, and the `worst vs` beside a move names the same reply. `Lines` keeps the usual line of each choice, and with the box on a second fold, `Lines if the opponent reads the move`, shows each line against that reply. The turn dock's note `Opponent reads your move` says where the read stands, with a `Turn off` button. Row tails and the Game review keep the usual line; the engine's suggestion, the grades and the win chances stay.
- **See how a lost game could have been won, and how a proven win goes.** The card of every turn where the player who lost stands 0.3 or more behind on the engine's score (-1 to +1), and of every endgame turn (three Pokémon or fewer standing in total), carries a closed `How could <player> have won from here?` toggle for that player; opening it starts the search. A search on a worker of its own answers in three steps, and a bar shows how far each step has searched: a stronger play that wins within three turns in a share of the dice whatever the opponent answers, the likeliest dice that give the player the win, and the smallest mistake by the opponent that hands it over. Each step shows its line with `▶ Play`, and each chance is a lower bound. A finished search stays in the browser, so a reload shows its paths without searching again. The card of a turn where the engine proved a forced win also carries a closed `How does <player> win from here?` toggle for the player who wins; opening it replays the proof as one line with `▶ Play`.
- **See which Pokémon a player should have brought.** In a game with a bring limit (four of six in VGC, three of six in Battle Stadium Singles) the Turn 0 card carries a closed `Which four should <player> have brought?` toggle for each player. Opening it ranks every set the player could have brought against the Pokémon the opponent brought, with the lead and the two in the back for each row and the brought set marked. The ranking takes a quick look at every set and shows the rows at once, then plays turn 1, with every move, Mega Evolution and Terastallization included, for the best seven and the brought one. A row still waiting shows its quick look value, marked "quick look", until its turn 1 is played; a bar shows both passes and another click stops it. The brought set takes its value from the lead ranking of the card. It uses hindsight, since the player did not see the opponent's team at Team Preview, and it gives no grade. A finished ranking stays in the browser. The built-in engine only, on the main line.
- **Set the dice.** The dice panel shows the dice of a turn (accuracy, crits, damage rolls, secondary effects, hit counts) and forces any of them in the variation. A multi-hit move gets one `Hits` row of counts; a count the game cut short reads, for example, "5 landed".
- **Start a game from two teams.** `Game`, then `New game`, takes two teams as Showdown text and a format (a listed one, the Reg M-B formats of the Champions group included, or a Custom Game). The game opens at Team Preview with both teams in full view, and you play both sides or let the engine play. The dice seed is shown and can be set before Start. The simulator checks both teams against the format as you paste, and `Validate` runs the check again: the dialog lists each problem (and "has no ability: plays <ability>" for a set without one) or says the team is valid, and Start still plays the team as pasted. Only three things stop Start, each with its reason under the box that causes it: a side with no readable set, a side with more than six sets, and a species the format's Dex does not know (a seed the engine refuses shows under the seed field). The "plays the team as pasted" note appears only while nothing stops Start. Start gives a set without an ability the first ability of the species that the format allows (the Showdown import takes the first one; Evasion Abilities Clause or a banned Commander skips it), Generation 3 and later. `Start` and loading a replay or a saved game ask first while an open variation is not saved (`Discard variation`), and the `Discard variation` button asks first once the variation holds a played turn ("The variation has 2 played turns. Discarding drops them."; a variation with no played turn goes at once). Every finished turn saves the game: `Game` and the start page list the saved games, a reload opens the one in the address (`?game=<id>`), and `Copy Share Link` in the `Game` menu shares the game and its open variation. Grading, the report, the lines and variations work as on a replay; if `Analyze game` cannot rebuild the game's positions, its notice says so in the game's own words and a second click rebuilds them again.
- **One panel for your variation.** While a variation is open, the panel under the timeline shows its start turn and length and holds `Main line` and `Variation`, `Discard variation`, `Let it play out` (with `Watch from turn N` after a run), `Save Branch`, `Copy Share Link` and the list of its moves. The top bar names the turn on screen and its line ("Turn 14 · Variation"). Without an open variation, `Let it play out` stands under the evaluation.
- **Keep your variation through a reload.** After every turn you play, the browser keeps the open variation under its replay or game. Open the replay again and a bar under the timeline offers it: "Your variation from turn 11 (13 turns), played on 21 December, is still here." `Restore variation` plays the choices again on the sets as they are now and leaves you at the tip; the bar says how many turns still play, or that HP can differ when the sets changed. Nothing restores by itself, and `Discard variation` on the bar asks first. A start that would replace the kept variation asks first too. `Restore variation` asks first while another variation is open, one from a share link for instance. The browser keeps the variations of the 20 replays you played on last; `Save Branch` and share links work as before.
- **Fix the hidden information.** Edit sets in place (a species the generation's standard Dex hides, such as a Past species in a National Dex draft, takes its moves and abilities from the battle's own rules) or import both teams as text; both rebuild the variation. Both persist per replay in the browser: an import keeps its text, and `Save` in the editor keeps the edited sets whole, so a reload shows the sets as the session showed them. In a new game the edit rewrites the game's saved record, and an edit that makes played turns invalid asks first: the question says how many turns fall away, how many the game keeps and whether the open variation goes.
- **Embed it.** A deep link loads a replay on startup, embed mode hides the chrome, and a `postMessage` handoff feeds in replays you host yourself.
- **Bring your own engine.** A bot or model of yours evaluates in place of the built-in search: it answers the engine protocol over HTTP ([ENGINES.md](./ENGINES.md)), and `+ engine` in the Evaluation panel adds it. The `Engine` select in the `Setup` menu switches between engines, and the Evaluation header names an engine other than the built-in one beside its title.
- **Report a problem.** `Report issue` in the header opens a dialog: download the app's state as a file, then open a prefilled GitHub issue and attach the file.

## Quick start

1. Paste a replay URL or id, or drop an exported replay file onto the loader. To play without a replay, open `Game` and choose `New game`.
2. Scrub to a turn. Pause there for a second and the app rebuilds the exact position: PP, disabled moves, doubles targets.
3. Read the evaluation column: the score, the ranked lines, the safe line, and the punishing reply.
4. Click an engine line, or pick a move for each side and execute. The variation opens and the timeline marks it in gold.
5. `Analyze game` grades every turn; `On load` in the Evaluation header starts it by itself when a replay loads. Click a graph point to jump to that turn's analysis.
6. The `Setup` menu in the top bar holds `Edit Player`, `Edit Opp`, and `Import/Export Sets`, which fix the hidden information when a guess is wrong, the switch for animating branch turns, the `Opponent reads my move` checkbox, the search's `Depth` (`Auto` by default; `1`, `2` and `MCTS` pick a mode; under a matrix depth a `Samples` select appears), `Tera` (`Auto`, `On`, `Off` or `Revealed`; only where the format's simulator rules offer Tera, so not in Champions, under Terastal Clause or before Generation 9) and, once you have added an engine, the `Engine` select. The `Size` select (`Auto` or a fixed step) scales the interface. Another engine decides its own depth, so the menu hides `Depth` and `Samples` then.

   You can also paste your own team (`Paste your team`, on the start page and in the `Game` menu). A pasted or edited set stays as you wrote it. When it lacks a move the replay shows that Pokémon using, the line beside `Paste your team` names both (`Used in this replay, not in the set: Noivern (Air Slash)`) and the set editor shows the move marked `used in replay, not in set`. The hint goes once the set holds the move.

The score is an estimate for spotting swings and blunders, not an oracle. The app needs the network: replays come from replay.pokemonshowdown.com (file drops work offline), the viewer script and sprites from play.pokemonshowdown.com, and usage stats from data.pkmn.cc with a GitHub Pages mirror. A Random Battle also reads its random-set data from data.pkmn.cc/random, mirrored by the randbats pages.

## Reporting a problem

The header names the app, marks it as a beta, and carries `Report issue` and the creator link. `Report issue` opens a dialog with two steps: download `ps-dashboard-state-<replay>-<time>.json`, then open the GitHub issue form, which comes with the app version, the replay, the position and the message on screen filled in. Drop the file into the form's State file field: it holds the replay log (for a new game, the game's record with its teams, seed and turns), the sets the app played with, the variation and its choices, the position on screen, unsent drafts, the messages, the engine settings and the window size, enough to replay the report exactly. A GitHub issue is public, and the file shows the replay and any team you pasted.

To reproduce a report, run `REPRO_STATE=<state file> npm run test:e2e -- test/e2e/repro-state.spec.ts`: the test loads the file's replay, restores the state, prints what the reporter saw, and stops with a screenshot. In the browser console, `await window.__psState.capture()` returns the current state, and `await window.__psState.restore(state)` restores one onto the loaded replay.

## Embedding

- **Deep link:** `?replay=gen3customgame-2115579570` loads that replay on startup, standalone or inside an iframe. The app writes the address of what is open: `?replay=<id>` for a replay loaded by link or id, `?game=<id>` for a game it saved in your browser.
- **Deep link to a turn:** `?replay=<id>&turn=<n>` opens the replay on turn `n` (`<id>` is the full id such as `smogtours-gen6ou-655336`; Showdown's server answers 404 for the number alone), as if you had moved the timeline there: the frame, the slider and the analysis stand on that turn, and the analysis opens that turn's card even when the saved game report loads after the link. A turn past the end opens on the last position, a value that is not a whole number is ignored, and the link without `turn` opens on turn 1. A `#branch=` share link in the same address or a saved game named by `game=` takes precedence: the turn belongs to the replay link, and the share link brings its own turn. The address is read once at load. Afterwards, while it carries `turn`, it follows the turn on screen without a new history entry (an open variation keeps the turn it starts from), so a reload opens the turn you were on (Turn 0 writes `turn=1`, because the link cannot name Turn 0); a replay loaded from a file names nothing a link can open, so its address drops `turn`; a link without `turn` stays without it, and every other part of the address stays as written. Embed mode reads the link and never rewrites it.
- **Embed mode:** `?embed=1` hides the header and the loader; the top bar keeps `Report issue` and leaves the creator link to the host page. Combine both: `?embed=1&replay=<id>`.
- **postMessage** for replays you host yourself (exported HTML files, raw logs):

```html
<iframe id="dashboard" src="https://…/?embed=1"></iframe>
<script>
  window.addEventListener('message', (event) => {
    if (event.data?.type === 'ps-embed-ready') {
      // A replay id/URL, a raw protocol log, or a full exported replay HTML document:
      document.getElementById('dashboard').contentWindow
        .postMessage({ type: 'ps-load-replay', replay: 'gen3customgame-2115579570' }, '*');
    }
    if (event.data?.type === 'ps-replay-loaded') console.log('loaded', event.data.id);
    if (event.data?.type === 'ps-replay-error') console.warn(event.data.message);
  });
</script>
```

The app posts `ps-embed-ready` once it accepts replays and answers every `ps-load-replay` with `ps-replay-loaded` (`id`, `format`) or `ps-replay-error` (`message`). [examples/embed-host.html](./examples/embed-host.html) is a runnable host page: start `npm run dev` and open `http://localhost:5173/examples/embed-host.html`.

## Repository layout

- `src/`: the React app (Vite, TypeScript): components, controller hooks, `lib/`, and the worker that runs searches and replay jobs off the main thread.
- [packages/replay-core](./packages/replay-core/): `@fulllifegames/replay-core`, replay logs to snapshots, revealed teams, simulator sets, and fitted spreads. No network, no DOM.
- [packages/eval-engine](./packages/eval-engine/): `@fulllifegames/eval-engine`, position reconstruction, search, grading, and the game report.
- [packages/replay-scout](./packages/replay-scout/): `@fulllifegames/replay-scout`, replay scouting without the simulator: both teams, what each Pokémon showed, and how the game went. No dependencies; the Replay Scouter reads replays with it.
- `test/regression/`: Vitest specs for the app code and the measurement harnesses; `test/ui/`: component and hook specs under jsdom.
- `test/e2e/`: Playwright browser flows, one file per theme; `test/e2e-capture/`: the capture of the saved engine results the browser flows seed; `test/e2e-build/`: a smoke test of the minified bundle; `test/e2e-feedback/`: the expert-feedback drift suite.
- `scripts/`: bank, feedback, fit corpus, lint-ratchet, release, and test tooling ([scripts/README.md](./scripts/README.md) says how to call each script); `examples/`: the embed host page; `packages/eval-engine/examples/engine-python/`: a sample engine; `public/`: static assets.
- [Issues](https://github.com/FullLifeGames/PSDashboard/issues) hold the open work, [milestones](https://github.com/FullLifeGames/PSDashboard/milestones) the releases it belongs to, and [docs/completed/](./docs/completed/) the finished rounds. [AGENTS.md](./AGENTS.md) holds the working rules for agents and contributors.

## Development

Node.js 24 and npm. One install covers the npm workspace (the app and the three packages).

```bash
npm install
npx playwright install   # once, for the browser suites
npm run dev              # local Vite server
```

| Command | What it checks |
| --- | --- |
| `npm run lint` | ESLint with size and complexity ceilings, import zones, the name ratchet, the comment rules (shape and history) with their line ratchet, the spec-file ratchet, the rule for test titles and spec file names and the dash rule for the text the app shows |
| `npm run build` | the production bundle |
| `npm run build:packages` | compiles the three packages to their `dist/` |
| `npm run bench:eval` | the engine bench: forward-model and search throughput on a six against six position, printed to the console (outside the suite) |
| `npm run test:regression` | the Vitest suite in five projects: app, replay-core, replay-scout, eval-engine, ui (`npx vitest` for watch mode, `--changed` for the tests behind your edits); the specs that read the local fit corpus (`.fit-corpus`, absent in CI) play a fixed sample of the corpus in a plain run (every game with a `|-transform|` line and every 8th of the rest) and the whole corpus under `CORPUS_SWEEP=full` |
| `npm run test:ui` | the app suite alone: components and hooks under jsdom with Testing Library |
| `npm run test:coverage` | the whole Vitest suite with the v8 coverage provider (`@vitest/coverage-v8`, pinned to vitest's version); it writes `coverage-final.json` and the summary to `.calibration/coverage/` and takes about an hour on devbox |
| `node scripts/cov-compare.mjs <before> <after> <root>` | two `coverage-final.json` files of the same source: statements, branches, functions and lines per package, and every item the first covers and the second does not (exit 1; exit 2 when a source file changed between the runs) |
| `node scripts/rows-collect.mjs <out.json> [vitest list arguments]` | the rows of the suite by project and full name, listed without playing them (`vitest list --json --staticParse=false`: the files run to collect, so helper-registered sweep parts are listed); set `DICE_SWEEPS=full` and `CORPUS_SWEEP=full` for the full list |
| `node scripts/rows-compare.mjs <before.json> <after.json> [--map <table.json>] [--expect-lost <names.json>] [--expect-gained <names.json>]` | two such lists: rows lost or gained (exit 1); a table maps renamed rows by exact name or prefix; the two flags name the rows a change removes or adds on purpose, and exit 0 only when exactly those differ |
| `npm run test:e2e` | browser flows against fixture replays, with Showdown's client served from the saved fixtures in `test/e2e/fixtures/showdown-client/`; rows that judge a view seed saved engine results, `EVAL_STORE=live` runs them live |
| `npm run capture:eval-store` | captures those saved engine results again (`-- --only <replay id>` for one replay); run it when a seeded row fails and names it |
| `npm run capture:showdown-client` | records Showdown's replay client files for the browser specs again; `-- --check` compares the saved copy with the live client and writes nothing (exit 1 when it differs) |
| `npm run test:build` | the minified bundle, driven in a browser |
| `npm run test:feedback` | the expert-feedback drift report, on demand; it writes its report to `docs/reports/`, which stays local |
| `npm run knip` | unused files, exports, and dependencies |
| `npm test -w packages/<name>` | one package's own suite |
| `npm run pack:smoke` | packs the three packages and runs their README examples from the tarballs |
| `npx @fulllifegames/eval-engine check-engine <url>` | an engine endpoint against the engine protocol ([ENGINES.md](./ENGINES.md)) |

CI ([test.yml](./.github/workflows/test.yml)) runs on every push to master and on pull requests, in six required checks: the Node suites (the app, replay-core, replay-scout and ui projects), the eval-engine project twice with the simulator speed layer forced off and forced on (`EVAL_SIM_FAST=0` and `1`; the only runs of that project; three parts each behind one check named `Engine suite`), the dice sweeps over every move of the Dex (`DICE_SWEEPS=full`, two parts behind one check), the other specs that read the same switch (the sweeps and the generated-games spec, which plays 20 games per format in a plain run and 40, or 85 for Gen 7 singles, under the switch; eight parts behind one check), the browser flows (four parts side by side and a last job named `Browser flows` that gates them), and a smoke test of the production build with `npm run pack:smoke`. A job outside the six required checks, "Live Showdown client, no required check", compares the recorded client files and the teambuilder table with the live host and blocks nothing. A plain run of the engine sweep specs plays a sample of their rule sets (the oldest rules of each mode, Generation 9 and Champions), and `DICE_SWEEPS=full` plays every one, the ability sweep of `status-fix.spec.ts` and the protector memo included (one of the Full sweeps parts). A branch can run the same jobs by hand with `workflow_dispatch`. Two more workflows start only from a pushed branch: [bank.yml](./.github/workflows/bank.yml) runs the calibration bank (`bank/<name>`) and [feedback.yml](./.github/workflows/feedback.yml) runs the feedback corpus several times and compares the runs byte for byte (`feedback/<name>`). The pages workflow lints before it deploys.

### Contributing

- Report a bug with the form under [Issues](https://github.com/FullLifeGames/PSDashboard/issues/new/choose) ("Report issue" in the app fills most of it); a new report starts with the label `needs triage`. Changes reach `master` through pull requests that pass the six required checks of the test workflow.
- New files stay under the lint ceilings of 300 lines per file, 60 per function, and complexity 15. Older files sit on shrink-only pins in `eslint.ratchet.mjs`; `node scripts/update-lint-ratchet.mjs` re-measures them and refuses to raise a pin. The same script holds the number of spec files per test project in `spec-count-ratchet.json`: the count only falls, and a new spec file goes with a new source module, sweep or browser flow (`--allow-raise` raises it; the pull request names the module).
- `eslint.zones.mjs` makes the layering a lint error: a package never reaches `src/`, replay-core never imports the engine, the app imports the packages by name (dynamic imports go through `src/lib/lazy/`), nothing under `src/lib` imports the UI, and `branch/execute.ts` imports the simulator and the dice module as types only (it loads the dice module on demand).
- Keep the knip report empty; internal helpers stay unexported. `npm run knip` and `npm run lint` run in CI, in the required job `Production build smoke` of the test workflow (and `npm run lint` again in the Pages workflow), so a merge needs both clean.
- Package barrels (`packages/*/src/index.ts`) are the public API. After widening one, run `UPDATE_API_SNAPSHOT=1 npm run test:regression -- test/regression/package-api.spec.ts`.
- A package behavior gets its spec under `packages/<name>/test/`. A spec that needs app code goes under `test/regression/`, a component or hook spec under `test/ui/`, and a browser flow into the matching theme file under `test/e2e/`.

## Releases and hosting

Bumping the version on `master` cuts a release (`npm version patch --workspaces --include-workspace-root --no-git-tag-version` moves the app and the three packages; the pull request with that commit is merged). The [release workflow](./.github/workflows/release.yml) builds the app, tags `v<version>`, and publishes a GitHub Release with `ps-dashboard-<version>.zip`.

The same release publishes the three library packages at that version ([scripts/publish-packages.mjs](./scripts/publish-packages.mjs), `--dry-run` prints the plan). Each package names this repository and `release.yml` as its npm trusted publisher, so there is no npm secret and every published version carries a provenance attestation. npm sets up a trusted publisher only for a package that is already on the registry, so a new package's first version is published by hand; the release then skips a version that is on the registry already. A new trusted publisher expires unless a publish uses it within 2 days, so it is set up right before the release that first publishes through it.

The [pages workflow](./.github/workflows/pages.yml) deploys every push to `master` once its tests pass, and every release:

| URL | Channel |
| --- | --- |
| `/` | nightly, current `master` |
| `/latest/` | the newest release |
| `/v<version>/` | that release, frozen; the ten most recent stay hosted |
| `/versions/` | index of every hosted build |

Frozen builds come from the release zip and never rebuild from old source. `vite.config.ts` keeps `base: "./"` so a build runs from any subdirectory. A maintainer copies a release to fulllifegames.com by hand; no workflow deploys there.

## License

[MIT](./LICENSE)
