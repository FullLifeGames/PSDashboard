import { beforeAll, describe, expect, test } from 'vitest';
import { Battle, Dex, TeamValidator, Teams } from '@pkmn/sim';
import type { PokemonSet } from '@pkmn/sim';
import { evBudget } from '@fulllifegames/replay-core';
import { checkGameTeams, loadSimMods, startGameLog } from '../src/index';
import { SWEEPS_FULL } from './dice-fixtures';
import { legalTeams, playableFormatIds } from './new-game-teams';

const FAMILIES = [
  'gen9ou', 'gen9doublesou', 'gen9vgc2025regi', 'gen9customgame', 'gen9doublescustomgame', 'gen9bssregi', 'gen9championsou',
  'gen9championsvgc2026regmc', 'gen9championscustomgame', 'gen8ou', 'gen4ou', 'gen2ou', 'gen1ou', 'gen3ou', 'gen7doublesou', 'gen9balancedhackmons',
];

let formatIds: string[] = [];
beforeAll(async () => {
  await loadSimMods('gen9championsou');
  const all = playableFormatIds();
  formatIds = SWEEPS_FULL ? all : all.filter((id, index) => FAMILIES.includes(id) || index % 8 === 0);
}, 60_000);

const blank = (team: PokemonSet[]): PokemonSet[] => team.map(set => ({ ...set, ability: '' }));
const toId = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

describe('a pasted set without an ability', () => {
  test('the team check names the ability each blank set will play, in every generation that has abilities, and the validator\'s own complaint goes', async () => {
    const failures: string[] = [];
    let probed = 0;
    for (const id of formatIds) {
      const base = legalTeams(id);
      if ('problems' in base) continue;
      const dex = Dex.forFormat(Dex.formats.get(id));
      const problems = await checkGameTeams(id, { p1: blank(base.p1), p2: base.p2 });
      probed += 1;
      const notes = problems.p1.filter(line => line.includes('has no ability'));
      if (dex.gen < 3) {
        if (notes.length > 0) failures.push(`${id}: generation ${dex.gen} has no abilities, yet ${notes[0]}`);
        continue;
      }
      for (const set of base.p1) {
        const expected = `${dex.species.get(set.species).name} has no ability: plays ${dex.species.get(set.species).abilities['0']}.`;
        if (!notes.includes(expected)) failures.push(`${id}: no line "${expected}" in ${JSON.stringify(notes)}`);
      }
      if (problems.p1.some(line => line.includes('needs to have an ability'))) failures.push(`${id}: the validator still asks for an ability`);
      if (problems.p2.some(line => line.includes('has no ability'))) failures.push(`${id}: the side with abilities got a note`);
    }
    expect(probed).toBeGreaterThan(10);
    expect(failures).toEqual([]);
  }, 600_000);

  test('Start with the fill writes the first ability into the saved team and the battle plays it; without it the simulator plays none', async () => {
    const failures: string[] = [];
    let probed = 0;
    for (const id of formatIds) {
      const base = legalTeams(id);
      if ('problems' in base) continue;
      const dex = Dex.forFormat(Dex.formats.get(id));
      const names = (team: PokemonSet[]) => team.map(set => dex.species.get(set.species).name);
      const plain = await startGameLog({ format: id, p1Team: blank(base.p1), p2Team: base.p2 });
      const filled = await startGameLog({ format: id, p1Team: blank(base.p1), p2Team: base.p2, fillAbilities: true });
      probed += 1;
      if (plain.bodies.p1.some(body => body.ability !== '')) failures.push(`${id}: the simulator plays an ability for a blank set (${plain.bodies.p1.map(body => body.ability)})`);
      for (const [index, species] of names(base.p1).entries()) {
        // Exact while no legal species has its slot 0 banned: new-game-ability-fill.spec.ts holds that case.
        const expected = dex.gen >= 3 ? dex.species.get(species).abilities['0'] : '';
        if (filled.teams.p1[index].ability !== expected) failures.push(`${id} ${species}: the saved team holds "${filled.teams.p1[index].ability}", not "${expected}"`);
        if (filled.bodies.p1[index].ability !== toId(expected)) failures.push(`${id} ${species}: the battle plays "${filled.bodies.p1[index].ability}", not "${toId(expected)}"`);
      }
      if (JSON.stringify(filled.teams.p2.map(set => set.ability)) !== JSON.stringify(base.p2.map(set => set.ability))) failures.push(`${id}: the other side's abilities changed`);
    }
    expect(probed).toBeGreaterThan(10);
    expect(failures).toEqual([]);
  }, 600_000);
});

function pasteOf(formatid: string): PokemonSet[] {
  const dex = Dex.forFormat(Dex.formats.get(formatid));
  const species = dex.species.all().filter(entry => entry.exists && !entry.isNonstandard && !entry.battleOnly && !entry.forme).slice(0, 6);
  return Teams.import(species.map(entry => `${entry.name}\n- Tackle`).join('\n\n'))!;
}

function serverBodies(formatid: string, team: PokemonSet[], levels: number[]) {
  const validator = TeamValidator.get(formatid);
  const validated = team.map((set, index) => {
    const copy = structuredClone(set);
    validator.validateSet(copy, {});
    const evs = evBudget(formatid).statPoints ? TeamValidator.fillStats(null, 0) : copy.evs;
    return { ...structuredClone(set), evs, level: levels[index] };
  });
  const battle = new Battle({ formatid: formatid as never, seed: [1, 2, 3, 4], p1: { team: validated }, p2: { team: structuredClone(validated) } } as never);
  return { evs: validated.map(set => set.evs), bodies: battle.p1.pokemon.map(body => ({ maxHp: body.maxhp, stats: { ...body.storedStats } })) };
}

describe('a pasted set without EVs', () => {
  test('every format of the New game dialog starts it with the validator\'s EVs, and at 0 where a set counts Stat Points', async () => {
    const failures: string[] = [];
    const starts = new Map<number, Set<string>>([[0, new Set()], [252, new Set()]]);
    const all = playableFormatIds();
    for (const id of all) {
      const paste = pasteOf(id);
      expect(paste.length, id).toBeGreaterThan(1);
      expect(paste.every(set => !set.evs), id).toBe(true);
      const start = await startGameLog({ format: id, p1Team: paste, p2Team: paste, fillAbilities: true });
      const server = serverBodies(id, paste.map((set, index) => ({ ...set, ability: start.teams.p1[index].ability })), start.teams.p1.map(set => set.level));
      starts.get(server.evs[0].hp)?.add(Dex.formats.get(id).gameType);
      start.bodies.p1.forEach((body, index) => {
        const played = JSON.stringify([start.teams.p1[index].evs, body.maxHp, Object.entries(body.stats)]);
        const { hp, ...rest } = server.bodies[index].stats as Record<string, number>;
        void hp;
        const expected = JSON.stringify([server.evs[index], server.bodies[index].maxHp, Object.entries(rest)]);
        if (played !== expected) failures.push(`${id} ${body.species}: ${played}, the server gives ${expected}`);
      });
    }
    expect(all.length).toBeGreaterThan(180);
    for (const [ev, types] of starts) expect([...types].sort(), `start ${ev}`).toEqual(['doubles', 'singles']);
    expect(failures.slice(0, 20)).toEqual([]);
  }, 600_000);
});
