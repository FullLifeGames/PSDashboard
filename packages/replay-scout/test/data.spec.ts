import { readFileSync, writeFileSync } from 'node:fs';
import { Dex } from '@pkmn/dex';
import { expect, test } from 'vitest';
import { RULES, type DexTables } from '../src/data';

const TABLES = new URL('../src/data/dex-tables.json', import.meta.url);

const packName = (name: string) => name.replace(/[^A-Za-z0-9]+/g, '');
const splitPacked = (packed: string) => packed.replace(/([a-z\d])([A-Z])/g, '$1 $2');
const sorted = <Value>(entries: [string, Value][]) => Object.fromEntries(entries.sort(([one], [other]) => one.localeCompare(other)));

// Z-moves exist only in Generation 7, so its Dex decides which moves and crystals there are.
function zTables(): Pick<DexTables, 'zMoveCrystals' | 'zStatusCrystals'> {
  const dex = Dex.forGen(7);
  const typeCrystals = new Map(dex.items.all().filter(item => item.zMoveType && !item.zMoveFrom).map(item => [item.zMoveType, item.name]));
  const zMoves = dex.moves.all().filter(move => typeof move.isZ === 'string');
  const statusMoves = dex.moves.all().filter(move => move.category === 'Status' && !move.isZ && !move.isNonstandard && typeCrystals.has(move.type));
  return {
    zMoveCrystals: sorted(zMoves.map(move => [move.name, dex.items.get(move.isZ as string).name])),
    zStatusCrystals: sorted(statusMoves.map(move => [move.name, typeCrystals.get(move.type) as string])),
  };
}

function packedTable(names: string[]): Record<string, string> {
  return sorted(names.filter(name => splitPacked(packName(name)) !== name).map(name => [packName(name), name]));
}

// A forme a battle brings about (Mega, Primal, a Tera forme) names the formes it comes from as `battleOnly`.
function abilityChangingFormes(): string[] {
  const abilitiesOf = (name: string) => Object.values(Dex.species.get(name).abilities).sort().join('/');
  return Dex.species.all().filter(entry => entry.battleOnly)
    .filter(entry => [entry.battleOnly].flat().some(base => abilitiesOf(base as string) !== abilitiesOf(entry.name)))
    .map(entry => entry.name).sort();
}

// "As One (Spectrier)" shows as "As One".
function speciesAbilityNames(): DexTables['speciesAbilityNames'] {
  return sorted(Dex.species.all().flatMap(entry => {
    const named = Object.values(entry.abilities).filter(name => name.includes(' ('));
    return named.length ? [[entry.name, sorted(named.map(name => [name.split(' (')[0], name]))]] : [];
  }));
}

function built(): DexTables {
  const species = Dex.species.all();
  return {
    ...zTables(),
    formeItems: sorted(species.filter(entry => (entry.isMega || entry.isPrimal) && entry.requiredItem)
      .map(entry => [entry.name, entry.requiredItem as string])),
    abilityChangingFormes: abilityChangingFormes(),
    speciesAbilityNames: speciesAbilityNames(),
    hyphenatedSpecies: species.filter(entry => entry.name.includes('-') && entry.baseSpecies === entry.name)
      .map(entry => entry.name).sort(),
    packedMoves: packedTable(Dex.moves.all().map(move => move.name)),
    packedItems: packedTable(Dex.items.all().map(item => item.name)),
    packedAbilities: packedTable(Dex.abilities.all().map(ability => ability.name)),
  };
}

test('the scouting tables are the ones the Dex gives', () => {
  const expected = `${JSON.stringify(built(), null, 2)}\n`;
  if (process.env.UPDATE_SCOUT_TABLES) writeFileSync(TABLES, expected);
  expect(readFileSync(TABLES, 'utf8'), 'rebuild with UPDATE_SCOUT_TABLES=1').toBe(expected);
});

test('a packed name stands for one name of its kind', () => {
  for (const names of [Dex.moves.all(), Dex.items.all(), Dex.abilities.all()].map(all => all.map(entry => entry.name))) {
    const byPacked = new Map<string, Set<string>>();
    for (const name of names) byPacked.set(packName(name), (byPacked.get(packName(name)) ?? new Set()).add(name));
    expect([...byPacked.values()].filter(group => group.size > 1).map(group => [...group])).toEqual([]);
  }
});

type Kind = 'moves' | 'abilities' | 'items';
const RULE_KINDS: Record<keyof typeof RULES, Kind | 'effects'> = {
  movesOutsideSets: 'moves', callersOfForeignMoves: 'moves', moveReflectingAbilities: 'abilities', moveRevealingAbilities: 'abilities',
  itemSwapMoves: 'moves', itemRevealingMoves: 'moves', itemTakingEffects: 'effects', attackerHurtingItems: 'items',
  itemsPassedOnContact: 'items', itemThrowingMoves: 'moves', abilitySwappingMoves: 'moves', abilityCopyingAbilities: 'abilities',
  abilityPassingAbilities: 'abilities', itemRevealingAbilities: 'abilities', attackerHealingAbilities: 'abilities',
  abilityAnnouncements: 'abilities',
};

// "move: Thief" and "ability: Pickup" name an effect of either kind.
function namesOf(kind: Kind | 'effects', names: string[]): [Kind, string][] {
  if (kind !== 'effects') return names.map(name => [kind, name]);
  return names.map(effect => [effect.startsWith('move: ') ? 'moves' : 'abilities', effect.replace(/^(move|ability): /, '')]);
}

test('every name of the reading rules is a move, ability or item of the Dex, spelled as the Dex spells it', () => {
  const unknown = Object.entries(RULES).flatMap(([rule, value]) => {
    const names = Array.isArray(value) ? value : Object.entries(value).flatMap(([ability, parts]) => [ability, ...parts]);
    return namesOf(RULE_KINDS[rule as keyof typeof RULES], names)
      .filter(([kind, name]) => Dex[kind].get(name).name !== name || !Dex[kind].get(name).exists)
      .map(([kind, name]) => `${rule}: ${kind} ${name}`);
  });
  expect(unknown).toEqual([]);
});
