# Tests: browser rows, feedback runs, probes and worktrees

AGENTS.md says what earns a test and which checks run before a push. This file holds what you need when you touch the browser, the feedback corpus, a probe or a worktree.

## Browser rows

- `npm run test:e2e` starts its own dev server; `PS_DEV_PORT` gives it another port. A row that reads only text or state belongs in a ui spec.
- Browser rows that judge a view (game-review except its Auto row, win-paths, lines-play, hard-mode) read results saved in `test/e2e/fixtures/eval-store/`; `EVAL_STORE=live` runs them live. A seeded page that starts a search fails the row and names `node scripts/capture-eval-store.mjs` (`--only <replay id or file name>`; 2 to 7 minutes per file on devbox). The helper rewrites the cache version, so a score-touching round needs no capture; a changed team build, record shape, game or turn list does. Live searches stay in eval, eval-graph, branch, play-out-finish, the hard-mode engine click, the Auto row and the win-paths job, singles and doubles.
- `test/e2e/fixtures/showdown-client/` is a recording of Showdown's replay client. The CI job "Live Showdown client" turns red when Showdown changes it; it is not required. `npm run capture:showdown-client` records it again.
- The replay iframe's own `Config` stub (`PS_CONFIG_DEFAULTS` in `src/lib/replay-html.ts`) must carry Showdown's routes: the client reads `Config.routes` while it loads, and its scripts load in no fixed order.
- The dev server skips `.calibration`, `.claude`, `.fit-corpus`, `.playwright-mcp`, `.smogon-cache` and `docs` (`vite.config.ts`); a new local folder with many files goes into that list.

## Feedback, bank and local data

- Feedback runs use port 5176; an orphaned dev server there makes every run fail at once. Leave the root Markdown files alone during feedback, e2e and bank runs, because Vite reloads on them. How to start and read these runs: `.claude/skills/wave-integrator/SKILL.md`.
- Rows that need the saved replay HTML or the fit corpus skip in a clone or a worktree. They run in the main checkout.

## Probes

- Probes are `.vt.ts` files under `docs/perf/probes/<date>/` with their own Vitest config and `PROBE_ROOT`, never files under `test/regression/`: the suite collects those. Issue texts that name `r<NN>/…` or `docs/perf/…` point to these local folders.

## Worktrees and files

- A lane that moves dependencies gets its own `node_modules` (`npm ci` in the worktree; through a junction or a link its install rewrites the main checkout's). Its Playwright runs start inside the worktree with their config there: a config under the main checkout's `docs/` loads a second `@playwright/test`, and Playwright stops.
- Before `git worktree remove`, take the links out of the worktree: on Windows remove its junctions (`node_modules`, `.calibration`, `.smogon-cache`, `.fit-corpus`) one by one with `[System.IO.Directory]::Delete('<path>')` and check with a reparse-point scan. Git follows junctions and deletes their targets (incident of 12.09.2026).
- A PowerShell write without `-Encoding utf8` uses the ANSI code page; `test/regression/source-encoding.spec.ts` holds every source file to UTF-8.
- The repository checks out with `core.autocrlf`: scripts match `\r?\n`, and test logs stay LF through `.gitattributes`. Count conflict markers before `git add`.
