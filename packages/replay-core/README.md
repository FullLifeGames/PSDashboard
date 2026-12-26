# @fulllifegames/replay-core

Pokémon Showdown replay parsing: protocol logs in, turn snapshots, revealed teams, and simulator sets out. No network, no DOM.

## Install

```sh
npm install @fulllifegames/replay-core @pkmn/sim @pkmn/dex @pkmn/data @pkmn/client @pkmn/protocol @smogon/calc
```

The sim family is a peer dependency, so one copy serves every package that uses it. The package is tested with `@pkmn/sim` 0.11.3 and pins that exact version, as eval-engine does. It ships ES modules for Node 20 or newer and for bundlers.

## Parse a replay

Copy [`examples/parse-replay.mjs`](./examples/parse-replay.mjs) next to your `package.json` and run it with a replay link or a saved replay JSON:

```sh
node parse-replay.mjs https://replay.pokemonshowdown.com/smogtours-gen8ou-573756
node parse-replay.mjs ./replay.json
```

```js
// Turns a Pokémon Showdown replay into turn snapshots, the revealed opponent team and the simulator sets of both sides.
import { readFile } from 'node:fs/promises';
import { buildTeamsFromReplay, inferOpponentTeam, parseReplayLog } from '@fulllifegames/replay-core';

async function loadReplay(source) {
  if (/^https?:/.test(source)) {
    const url = source.endsWith('.json') ? source : `${source}.json`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`);
    return response.json();
  }
  return JSON.parse(await readFile(source, 'utf8'));
}

const [source] = process.argv.slice(2);
if (!source) {
  console.error('usage: node parse-replay.mjs <replay.json | replay URL>');
  process.exit(1);
}
const replay = await loadReplay(source);
const [p1Name, p2Name] = replay.players;

// One snapshot per turn boundary: HP, status, boosts, and field per side.
const snapshots = parseReplayLog(replay.log);
const last = snapshots.at(-1);
const actives = side => side.pokemon.filter(pokemon => pokemon.isActive).map(pokemon => pokemon.speciesForme);
console.log(`${snapshots.length} turn snapshots; at turn ${last.turn} ${p1Name} has ${actives(last.p1).join(' + ')} out against ${actives(last.p2).join(' + ')}`);

// What the log revealed about p2: moves, item, ability, with their sources.
const revealed = inferOpponentTeam(replay.log, 'p2');
console.log(`${p2Name}'s team as revealed:`);
for (const pokemon of revealed.pokemon) {
  const moves = pokemon.moves.map(move => move.name).join(', ') || 'no moves seen';
  console.log(`  ${pokemon.species.padEnd(16)} ${moves}`);
}

// The sets the simulator gets: revealed evidence first, guesses for the rest.
const { p1Team, p2Team } = buildTeamsFromReplay(replay.log);
for (const [name, team] of [[p1Name, p1Team], [p2Name, p2Team]]) {
  console.log(`${name}'s sim sets:`);
  for (const set of team) console.log(`  ${set.species.padEnd(16)} ${set.item || 'no item'} / ${set.ability} / ${set.moves.join(', ')}`);
}
```

The repository's fixture replay prints:

```
4 turn snapshots; at turn 4 TestPlayer1 has Garchomp out against Great Tusk
TestPlayer2's team as revealed:
  Kingambit        Sucker Punch, Iron Head
  Great Tusk       no moves seen
  Gholdengo        no moves seen
  Iron Valiant     no moves seen
  Slowking-Galar   no moves seen
  Zamazenta        no moves seen
TestPlayer1's sim sets:
  Garchomp         no item / Sand Veil / Earthquake, Swords Dance, Scale Shot
  Dragapult        no item / Clear Body / Tackle
  Heatran          no item / Flash Fire / Tackle
  Rillaboom        no item / Overgrow / Tackle
  Toxapex          no item / Merciless / Tackle
  Corviknight      no item / Pressure / Tackle
TestPlayer2's sim sets:
  Kingambit        no item / Defiant / Sucker Punch, Iron Head
  Great Tusk       no item / Protosynthesis / Tackle
  Gholdengo        no item / Good as Gold / Tackle
  Iron Valiant     no item / Quark Drive / Tackle
  Slowking-Galar   no item / Curious Medicine / Tackle
  Zamazenta        no item / Dauntless Shield / Tackle
```

The fixture is a synthetic four-turn game with nothing to guess from, so unrevealed slots fall back to placeholders. On a real replay, turn the usage files you fetched into the usage of the game with `usageForGame(files, formatId)` (the format's own file first; it counts a Mega's entry with its species where the format allows the stone), then pass that and the set assumptions (`buildTeamsFromReplay(log, { usageStats, setAssumptions })`) and the builder fills them with coherent guesses; `solveReplaySpreads` adds damage-consistent EV spreads.

## What the package offers

- Log to data: `parseReplayLog` gives one `TurnSnapshot` per turn boundary (HP, status, boosts, field, per side; where the log shows an Illusion that breaks later, `standing` holds the sides with the Pokémon behind it); `undisguisedLog` gives the log with that Pokémon's name on its own lines; `parseReplayLogWithObservations` adds the damage and speed-order observations the spread solver reads; `inferOpponentTeam` lists what the log revealed per Pokémon (moves, item, ability, Tera type, each with its source; the turns a screen lasts prove or rule out Light Clay, a landed effect or move hit rules out the ability that would have refused it, a move's last PP spent without a berry line rules out a Leppa Berry, and an item that its holder's move, a hit on its holder or a stat change spends without a line (Throat Spray, Weakness Policy, the stat berries, White Herb, Mirror Herb, Adrenaline Orb) is ruled out too; a Primal Reversion reveals its orb and an entry without one rules it out; a contact hit that a shown Rocky Helmet did not answer tells Protective Pads; a logged Struggle proves a Choice item or limits the guessed moves, `struggles`); `finalPlayedTurn` finds the last turn that was played out.
- Sets: `buildTeamsFromReplay` turns the evidence into simulator `PokemonSet`s (revealed facts first, then pasted teams, usage stats, and coherent set guesses, and for an ability nothing names the species' first one that the format allows (`firstAllowedAbility` reads the slots in the order you give it, 0, 1 and hidden by default); a game without Team Preview whose side showed fewer bodies than its `|teamsize|` gets stand-ins, from the usage stats, or, in a format whose Dex entry generates the team (`generatesTeam`, a Random Battle), from the format's published random-set file you pass as `randomSets`, otherwise that side plays short); `solveReplaySpreads` fits EV spreads to the observed damage; `extractTeamSheets` reads open team sheets; `parseTeamText`, `parsePastedTeam`, and `applyPastedTeam` handle Showdown exports; `applyTeamSheetToInfo` overlays a sheet; `teamInfoOfSets` reads a typed team as the user's own knowledge. When the solver decides an item, the detail text of its source says why; `KNOCKOUT_BOOST_ITEM_DETAIL` is the text for a knockout that no spread of the set reaches and a usage-listed boost item does.
- Formats: `inferReplayFormatId`, `getReplayDisplayFormat`, `getReplayGeneration`, and `getReplayGameType` read the format; `getBranchSimulatorFormat` names the sim format a reconstruction should run; `hasTeamPreview` says whether a log carries a `|teampreview` line; `getReplayBringCount`, `replayBringOnly`, `replayBringList`, and `broughtSpeciesFor` handle VGC bring limits (`replayBringList` returns a `BringList`: for each `BringSide` the bodies it fielded, how many of its brought bodies never entered, and the preview bodies it might have brought in their place, each weighed by its usage in the format's statistics); `formatEnforcesSleepClause` and `splitReplayPassword` cover the edge cases; `getBranchSimulatorFormat` also adds the rules that the log declares and the base format lacks, those that act in a battle (`Sleep Clause Mod`, `Terastal Clause`, `Dynamax Clause`), as custom rules after `@@@`, so a draft game that banned Tera offers none in the branch. Champions singles play `gen9championsou` as it is.
- Knowledge: `enrichTeamInfo` merges revealed, guessed, and manual knowledge with source labels; `manualField`, `manualEvs`, `manualMove`, `itemSetValue`, and `applyInferredSpreads` edit it; the Smogon lookups (`usageForGame`, `getSpeciesUsageStats`, `getItemUsageStats`, `getSpeciesUsageSet`, `fillUsageMoves`, `alternativeItems`, `guessedFieldFromUsage`, `getSpeciesSetAssumption`) work on usage payloads you fetch yourself.
- Helpers and types: `toId`, `sideIndex`, `speciesBaseId`; hidden-power typing (`resolveHiddenPowerType`, `typedHiddenPowerId`, `withHiddenPowerType`, `HP_TYPES`); `WEATHER_BY_ID` and `TERRAIN_BY_ID` for `@smogon/calc`; the types `ReplayData`, `TurnSnapshot`, `PokemonSnapshot`, `OpponentTeamInfo`, `RevealedPokemonInfo`, and the usage-stat payload shapes. `isStruggle` tells Struggle from a move of a set, `battleOrigins` names the species a battle forme comes from, and `StruggleReading` with its `BlockScene` holds what a logged Struggle proves.

- Pokémon Champions: `evBudget(formatId)` returns the EV scale of a format, and for Champions formats that scale is Stat Points (32 per stat, 66 in total) instead of 252 and 508 EVs; `calcEvs` and `calcIvs` put a spread on it. Regulation mods: `CHAMPIONS_MOD` names the base mod, `isChampionsMod(mod)` is true for it and for every mod that inherits it (Reg M-B plays `championsregmb`), `calcModOf(format)` answers a Champions format's mod, `customGameOf(dex, doubles?)` its Custom Game format id, and `isDerivedCustomGame` marks the Custom Games that `registerChampionsDex` derives for a regulation mod.

The barrel is the API: it lists what the app, the evaluation engine, and the example use, plus every type those signatures mention. `test/regression/fixtures/api/replay-core.txt` in the repository pins that list, so widening the surface is a one-line edit to `src/index.ts` plus a snapshot refresh.

## Tests

The package's own suite lives under `test/` (white-box against `src/`; not part of the published package). From the repository root:

```sh
npm test -w packages/replay-core
```

`npm run test:regression` at the root runs it together with the app's suite.

Versioning, publishing, and the license live in the [repository README](https://github.com/FullLifeGames/PSDashboard#readme); the app at the repository root consumes this package through the npm workspace.
