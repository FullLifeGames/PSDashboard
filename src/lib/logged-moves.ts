import {
  customGameOf, dexOf, inferOpponentTeam, logRules, toId, twinBattle, type RevealedPokemonInfo, type RulesDex,
} from '@fulllifegames/replay-core';

/** The moves the log shows a side's Pokémon using that its set lacks. */
export type MissingMovesReader = (side: 'p1' | 'p2', entry: RevealedPokemonInfo) => string[];

// The simulator swaps a crowned forme's move as the battle starts (sim data/conditions onBattleStart).
function movesAtStart(dex: RulesDex, speciesName: string, moves: string[]): string[] {
  const species = dex.species.get(speciesName);
  const base = typeof species.battleOnly === 'string' ? species.battleOnly : '';
  if (!base || !species.requiredItem || species.isMega || species.isPrimal) return moves;
  const set = {
    name: base, species: base, item: species.requiredItem, ability: '', moves, nature: '', gender: '' as const, level: 100,
    evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
  };
  const battle = twinBattle(customGameOf(dex), { p1: { name: 'A', team: [set] }, p2: { name: 'B', team: [set] } });
  return [...moves, ...battle.sides[0].pokemon[0].moveSlots.map(slot => slot.id)];
}

/** Reads the log without its team sheets: a sheet lists moves nobody used. */
export function missingMovesReader(log: string): MissingMovesReader {
  const dex = dexOf(logRules(log));
  const played = log.replace(/^\|showteam\|.*$/gm, '');
  const teams = { p1: inferOpponentTeam(played, 'p1'), p2: inferOpponentTeam(played, 'p2') };
  const keyOf = (move: string): string => dex.moves.get(move).id || toId(move);
  return (side, entry) => {
    const bodies = teams[side].pokemon.filter(body => body.species === entry.species);
    const body = bodies.find(candidate => candidate.nickname === entry.nickname) ?? bodies[0];
    const used = body?.moves.filter(move => move.source === 'revealed').map(move => move.name) ?? [];
    const held = new Set(entry.moves.map(move => keyOf(move.name)));
    const lacking = used.filter(move => !held.has(keyOf(move)));
    if (lacking.length === 0) return lacking;
    const started = new Set(movesAtStart(dex, entry.species, entry.moves.map(move => move.name)).map(keyOf));
    return lacking.filter(move => !started.has(keyOf(move)));
  };
}
