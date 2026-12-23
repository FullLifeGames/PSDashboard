---
name: round-process
description: How work runs in ps-dashboard-2, from the class of a change to its booking. Load before starting, planning or booking a round, wave or batch, before writing or triaging an issue, opening a pull request, preparing a release, or dispatching an agent.
---

# Rounds, issues, pull requests, releases and agents

AGENTS.md holds the rules for the code, the tests and the user's okays; this skill holds the process. Gates, release okays and measurements are in the skill `wave-integrator`.

## Change classes

Every change gets a class before work starts: the integrator proposes it, the user can move it. The class sets the process, so delivery stays fast and machine time goes where a measurement decides something.

| Class | What it is | Process | Measurement |
| --- | --- | --- | --- |
| Small fix | A bug or a small TODO with a known cause and a local fix: one function or a few files, no new weight, no re-fit, no change to the package API | Red test, fix, green, straight into the batch branch; no spec | None per fix; the batch check at the end |
| Larger bug | The cause is unclear or spans several modules, or the fix changes a rule many paths read | Diagnosis first (a probe with the scene and its numbers, written down), then its TODO issue, then the fix test-first | By its score class: lossless (D4) or score-touching (D3) |
| Feature | New behaviour for the user in the app, the engine or the package API | A round: brainstorming, spec with success criteria, plan, build with tests, measurement, user gate, booking | D3 or D4, as the change touches scores |
| Epic | A programme of several features (the Showdown Companion) | Its own spec and plan with ordered steps; each step runs as a feature round with its own gate | Per step |

- Small fixes collect in a batch on one branch, score-touching ones included. The batch ends with one check: the checks before push, the cache version bumped once, two feedback runs compared byte for byte with the tier census, the paired bank only when the user asks for it. Every pin the batch moves waits for one gate at the end; each fix gets its own commit.
- A small fix that grows (a second cause, a re-fit, more than a few files) becomes a larger bug and gets its TODO.
- A feedback run takes about ten minutes and a bank run in CI about five, so a run per lane fits a wave and separates the lanes' effects; never one per fix.

## Issues and the board

- Every TODO is a GitHub issue (`gh issue list`; the board: `gh project item-list`). Labels: its status (`approved`; `parked`, with its trigger in the text; `needs triage` for a report or a proposal), its class (`small fix`, `larger bug`, `feature`, `epic`), its score class (`lossless`, `score-touching`), its area (`area: app`, `area: engine`, `area: replay-core`, `area: harness`), and `known drift` for a pin in known drift. The milestone names the release. The board "PS Dashboard" gives each issue of a milestone its Status (Approved, In wave, Gate, Done) and, in a wave, its Lane. Older TODOs keep their T-number in the title; a new one goes by its issue number.
- A new TODO needs the user's approval. The gate that proposes it gives its user scene, what a user of the app or the packages sees, and whether it is worth building before the release. Only an approved TODO gets the label `approved` and its milestone; a report from someone else stays at `needs triage` until a gate rules on it, and one the user turns down is parked with a trigger or closed.
- An audit or review that names a wrong rule leaves a TODO proposal with its red sweep the same day. A triage closes a TODO's issue only when the wrong rule is gone from the code; otherwise it parks the TODO with a trigger.

## A round

- Rounds are numbered in one series (the ledger calls them "improvement round N"): brainstorming and spec, build with tests, measurement, user gate, booking, push after the okay. A batch of small fixes is a round too, with a number and a short booking, without a spec and with its one check at the end.
- Branches: each round, lane or batch runs on its own branch from `master` and reaches master through a pull request; the branch is deleted after the merge.
- The repair recipe for zeroed `.git` files is in `docs/completed/` (incident of 20.09.2026).
- The final suite of a round runs in the main checkout and only for what CI cannot run: the local test data (the saved replay HTML of `reconstruction.spec.ts`, the fit corpus). A clone or a worktree skips those tests, so the report lists the skipped ones (`--reporter verbose` marks them). It sets `CORPUS_SWEEP=full`, which plays the whole fit corpus, and leaves `DICE_SWEEPS=full` and `EVAL_SIM_FAST=0` to the pull request's required jobs.
- Booking at the end: a ledger block in `test/regression/eval-calibration.spec.ts`, an entry in `docs/completed/<area>.md` (goal, delivered, evidence, measurement, gate, lessons, rests), the round's pull request, which closes its issues (`Closes #N`), and rests as TODO proposals for the gate and, once approved, as new issues with their labels and milestone. A fresh reviewer checks new TODOs against the code before their issues are written.
- The round's pull request brings the documents its change touches; the release pull request checks once more that they describe what ships.

## Waves

- Several lanes in parallel, one branch and worktree per lane (its Lane on the board), no shared file, measurements through the integrator's queue (one heavy run at a time), the merge in a separate clone, then a wave run with all holdouts and one gate with a table over all lanes.
- The integrator pushes a lane branch and starts its Tests run; a red required job goes to the lane's next step. The lane's last step and the round's merge run the full local list of AGENTS.md.
- Each lane brings the documents its change touches on its own branch before its merge, and its file list names them. The merge step checks that they are there, and the `wave-reviewer` reads the documents against the merged code before the final gate.

## Pull requests

The title names the release or the change. The body says first what it produces:

1. Summary: one or two sentences (the version it ships, the count of commits and issues) and a short sketch with `+` for a new feature, `~` for changed behaviour and `-` for what goes away.
2. "New features", "Changes to existing behaviour" and "Fixes", grouped by area, each item with its issue number; then "Packages" and "Tests and tooling" where they move.
3. "Evidence": one table of check and result. The full measurement record stays in `docs/completed/` and the ledger, and the body points there.
4. "Merge Danger": the door (one-way or two-way) and what a user notices after the merge.
5. "Closes": the issues on one line, with the ones that close with a rest below it.

Check every feature claim against the issue and the code: new or renamed, and which version a format carries.

## Releases

- The pull request of the wave or batch that closes the last open issue of a milestone raises the version itself, next to the docs check: `npm version <minor|patch> --workspaces --include-workspace-root --no-git-tag-version` (the four manifests and the lockfile). Its merge is the release, so it merges with the user's okay that names the release, after the release gate (skill `wave-integrator`). A milestone that is no release (a clean-up) says so in its description and raises no version.
- A merge into master updates the nightly at the root of GitHub Pages once its Tests run passes (`pages.yml`). `release.yml` finds a version without a tag and makes the tag, the GitHub Release, the npm packages and the frozen copy.
- The production copy on fulllifegames.com, which the README calls the release, changes only through a deploy after the release, with an okay of its own.

## Agents

- Roles in `.claude/agents/`: `wave-planner` plans a step that needs judgment and commits nothing; `wave-builder` builds one step; `wave-builder-opus` builds a hard one (a step a `wave-builder` ended STUCK, a change across modules of the engine or the search, or one the planner marks hard); `wave-reviewer` checks claims against the code; `wave-scout` finds and counts; `wave-reader` reads measurements; `wave-tester` clicks through the running app. Their files name model, effort and cache time. The main session stays on Opus; of the sub-agents only `wave-planner`, `wave-tester` and `wave-builder-opus` run on Opus (user 05.11., 12.11. and 11.12.2026), the others on Sonnet or Haiku (`.claude/settings.local.json` lifts the global Opus setting).
- Trial (user 11.12.2026): `wave-builder` runs at effort medium, and hard steps go to `wave-builder-opus`. The booking of the next wave or batch compares both with the round before: STUCK rate, fix steps after a tester, reviewer or gate, reviewer and tester findings, and tokens per TODO DONE; its gate keeps or reverts them. Five agents moved to newer model versions on 21.12.2026, inside round 94, so its booking reads the steps before and after that change apart (the round's brief names each).
- One fresh agent per step, starting from the brief, the plan, the ledger and `git log`, and writing its step into the ledger before it stops. A follow-up of the same step within 50 minutes (a measurement's result, a reviewer's finding) goes to the same agent with SendMessage, whose cache still holds its context; after a longer pause, and for a new step, start a fresh agent. A monitor reports the end of a measurement, never a sleep.
- The brief holds what every lane shares; the rulings of one lane go into its folder (`lanes/<X>/rulings.md`), so a builder reads the shared part and its own.
- A UI plan ends with a `wave-tester` run on its built state, before its gate, and a wave ends with one on the merged head, before the final gate. Its findings go to a builder or into the gate.
