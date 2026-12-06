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
