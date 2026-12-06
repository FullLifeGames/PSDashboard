# @fulllifegames/replay-scout

Pokémon Showdown replay scouting without the simulator: both teams of a game, what each Pokémon showed, and how the game went. No dependencies, no network, no DOM, so a browser page can scout hundreds of replays on its own.

## Install

```sh
npm install @fulllifegames/replay-scout
```

It ships ES modules for Node 20.10 or newer and for bundlers.

## Scout a replay

Copy [`examples/scout-replay.mjs`](./examples/scout-replay.mjs) next to your `package.json` and run it with a replay link or a saved replay JSON, and optionally the player to scout:

```sh
node scout-replay.mjs https://replay.pokemonshowdown.com/smogtours-gen8ou-573756
node scout-replay.mjs ./replay.json "Player Name"
```

```js
// Scouts a Pokémon Showdown replay: how the game went, and what each Pokémon of a player's team showed.
import { readFile } from 'node:fs/promises';
import { findSide, readGame } from '@fulllifegames/replay-scout';

async function loadReplay(source) {
  if (/^https?:/.test(source)) {
    const url = source.endsWith('.json') ? source : `${source}.json`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`);
    return response.json();
  }
  return JSON.parse(await readFile(source, 'utf8'));
}

const [source, user] = process.argv.slice(2);
if (!source) {
  console.error('usage: node scout-replay.mjs <replay.json | replay URL> [player]');
  process.exit(1);
}
const game = readGame((await loadReplay(source)).log);
const [first, second] = game.sides;
const winner = game.sides.find(side => side.side === game.winner)?.player ?? 'nobody';
console.log(`${game.format}: ${first.player} vs ${second.player}, ${winner} won after ${game.turns} turns (${game.end})`);

// A player is found as the C# scouter finds one: a name that holds the search, else one a few typos away.
const scouted = user ? game.sides.filter(side => side.side === findSide(game, user)) : game.sides;
for (const side of scouted) {
  const tera = side.tera ? `, Terastallized ${side.tera.pokemon} into ${side.tera.type} on turn ${side.tera.turn}` : '';
  console.log(`${side.player}${tera}:`);
  for (const pokemon of side.team) {
    const shown = [pokemon.items, pokemon.abilities, pokemon.moves].map(values => values.join(', ')).filter(Boolean);
    const name = `${pokemon.forme ?? pokemon.species}${pokemon.lead ? ' (lead)' : ''}`;
    console.log(`  ${name.padEnd(22)} ${shown.join(' / ') || (pokemon.brought ? 'nothing shown' : 'not brought')}`);
  }
}
```

A draft game from the repository's fixtures prints:

```
[Gen 9] Tera Preview Draft: Eggzplosion vs SkelyStealth, SkelyStealth won after 40 turns (faint)
Eggzplosion, Terastallized Latias into Fairy on turn 15:
  Latias (lead)          Leftovers / Calm Mind, Draining Kiss, Stored Power
  Iron Treads            Occa Berry / Iron Defense, Body Press, Knock Off, Stealth Rock
  Meowscarada            Protean / Knock Off, Brick Break
  Pecharunt              Black Sludge / Parting Shot, Recover, Shadow Ball
  Comfey                 Leech Seed, Draining Kiss
  Ninetales-Alola        Snow Warning / Aurora Veil, Blizzard
SkelyStealth, Terastallized Latias into Ghost on turn 28:
  ...
```

## What the package offers

- `readGame(log)` reads one game into a `ScoutGame`: the format, generation, game type, whether it was rated and had Team Preview, the turns, the winner and how the game ended (`faint`, `forfeit`, `timer`, `tie` or `unfinished`), the faints by turn, and per side the player, the rating, the Terastallization and the team. Each `ScoutPokemon` lists its species and forme, its nicknames, the abilities, items, Tera types and moves it showed, whether it led and whether it was brought.
- What a Pokémon showed is what belongs to its set: a move another move called, a Max move, an item it received by Trick or Thief, an ability it copied or caught (Trace, Skill Swap, Mummy) and an ability of a Mega forme are left out; a Pokémon that transformed shows the copied Pokémon's moves for that one. Sets a player posted in the chat (`!showteam`, `!showset`) and an Open Team Sheet replace what the log showed. `parsePostedSets` reads such a post on its own.
- `findSide(game, user)` finds the side a searched user played, allowing a few typos; `editDistance` is the distance it uses.
- `teamKey(game, side)` names the team a side brought: the format and the species, and the leads where the game had no Team Preview. `mergeTeams` merges several games' views of one team.
- `toId` is Showdown's ID of a name.

The barrel is the API. `test/regression/fixtures/api/replay-scout.txt` in the repository pins it.

The package ports the log reading of the C# Replay Scouter, and the two read every replay alike. `test/csharp-reference-sweep.spec.ts` holds it to the C# reader on 38 replays: every generation's OU, VGC with and without Open Team Sheets, Champions, and the logs that test a rule (Illusion, Imposter, Trace, Skill Swap, Mummy, Fling, Bug Bite, Sticky Barb, As One, timer, tie). The C# reader wrote `test/fixtures/csharp-reference/expected/` from `test/fixtures/csharp-reference/logs/`; after a change to either reader, rewrite it from a ShowdownReplayScouter checkout:

```sh
dotnet run --project ShowdownReplayScouter.Cmd -- reference <logs> <expected>
```

`test/replay-core-sweep.spec.ts` compares it with `@fulllifegames/replay-core` on that package's fixtures and lists each known difference with its reason.

## Tests

The package's own suite lives under `test/`. From the repository root:

```sh
npm test -w packages/replay-scout
```

Versioning, publishing and the license live in the [repository README](https://github.com/FullLifeGames/PSDashboard#readme).
