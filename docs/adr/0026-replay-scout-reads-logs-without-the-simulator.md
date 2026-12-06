---
Status: accepted (user 05.12.2026, the Replay Scouter v2)
---

# A third package, replay-scout, reads logs without the simulator and keeps one scouting rule set with the C# Replay Scouter

The Replay Scouter v2 (the replay-scouter-app repository, the page behind fulllifegames.com/Tools/ReplayScouter/) scouts a player in the visitor's browser: it fetches up to a few hundred of their replays from Showdown and reads each log into the teams, the sets each Pokémon showed and how the game went. The C# Replay Scouter (ShowdownReplayScouter) has read logs on a server since before this repository existed, and the Tournament Teams view reads its output. `inferOpponentTeam` in replay-core reads what a log revealed too, but for the reconstruction: it needs the simulator family as peers, registers the Champions mod first, and adds deductions with sources (Light Clay from a screen's length, an ability from a single-ability species). On 05.12.2026 the user ruled that the scouting reader is one package shared by this repository and the Replay Scouter, kept consistent with the C# reader, so that the browser, the C# API and Tournament Teams show the same team for the same replay.

## Decision

1. **`@fulllifegames/replay-scout` in `packages/replay-scout`.** `readGame(log)` returns a `ScoutGame`: format, generation, game type, rated, Team Preview, turns, winner and how the game ended, the faints by turn, and per side the player, the rating, the Terastallization and the team with what each Pokémon showed. `findSide`, `teamKey` and `mergeTeams` port the C# player search, team key and merger.
2. **No dependencies.** The reader splits lines at `|` and reads `[from]` and `[of]` itself; `eslint.zones.mjs` forbids an import of another workspace package, `@pkmn/*` or `@smogon/*` in its sources. The names its rules need live in two data files: `src/data/rules.json` (the effects each rule knows by name, which `test/data.spec.ts` checks against the Dex) and `src/data/dex-tables.json` (Z-crystals, Mega stones, formes whose abilities differ, packed sheet names), which the same spec rebuilds from `@pkmn/dex` and compares, so a Dex update that changes a table fails the spec until the table is rebuilt with `UPDATE_SCOUT_TABLES=1`.
3. **What a Pokémon showed is what belongs to its set.** A move another move called, a Max move, an item received by Trick or Thief, an ability copied or caught (Trace, Role Play, Skill Swap, Mummy) until the next switch-in, and an ability shown after a forme change into a forme with other abilities (a Mega) are left out. A transformed Pokémon's moves and abilities go to the Pokémon it copied, as replay-core books them. Posted sets (`!showteam`, `!showset`) and Open Team Sheets replace what the log showed.
4. **One rule set with the C# reader.** The rules port the C# handlers (`TeamHandler`, `MoveHandler`, `ItemHandler`, `AbilityHandler`, `PostedSetHandler`, `WinHandler`) and their order. A rule this package adds goes into the C# reader in the same round, and a reference file the C# reader writes for a set of replays pins both readers to one output.
5. **A spec compares it with replay-core.** Two readers of a log now live in this repository. `packages/replay-scout/test/replay-core-sweep.spec.ts` reads replay-core's fixtures with both and lists each difference with its reason; a new or a vanished difference fails it.

## Considered options

- `inferOpponentTeam` in the browser: the page would load the simulator family and the Champions mod to list teams, and its deductions answer the reconstruction's question (which set can the simulator play), not the scouting one (what did the player show).
- A port inside replay-scouter-app: a third copy of the rules beside the C# reader and replay-core, with nothing that keeps it in step, while Tournament Teams and the Showdown Companion (ADR 0021) need the same reading.
- `@pkmn/protocol` for the line parsing (the plan of 05.12.2026): the reader uses only the split at `|` and the keyword arguments, and a package without dependencies loads in any page with no peer to match.
- Basing replay-core's inferrer on replay-scout: its deductions and sources are evidence of the reconstruction with their own specs; the sweep shows where the two differ, and a later round may merge them.

## Consequences

The repository has three packages; replay-scout sits beside replay-core and imports neither, so the cycle that ruled out a third package in ADR 0016 does not arise. The packages keep one version (ADR 0017): `publish-packages.mjs` publishes replay-scout after the other two, `pack:smoke` installs three tarballs and runs `examples/scout-replay.mjs`, the CI job `Node suites` runs the `replay-scout` project, and the API snapshot pins its barrel. Its Dex tables follow `upgrade:pkmn` through the spec, not through a pin, because the package has no `@pkmn` dependency.

Sources: the grilling of the Replay Scouter v2 (05.12.2026, questions 8 and 14), the C# reader in ShowdownReplayScouter (`ShowdownReplayScouter.Core/ReplayAnalyzers/LogAnalysis`), issue #99 (the Showdown Companion).
