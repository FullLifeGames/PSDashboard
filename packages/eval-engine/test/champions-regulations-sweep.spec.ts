import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Battle, Dex, TeamValidator, type PokemonSet } from '@pkmn/sim';
import { customGameOf, dexOf, formatRules, getBranchSimulatorFormat, isDerivedCustomGame, logRules, replayRules } from '@fulllifegames/replay-core';
import { loadSimMods } from '../src/forward/sim-mods';

await loadSimMods('gen9championsou');

type LibraryMod = { Scripts?: { inherit?: string }; Formats?: { name?: string }[] };
const nodeRequire = createRequire(import.meta.url);
const packageRoot = path.join(path.dirname(nodeRequire.resolve('@pkmn/mods')), '..');
const exportNames = Object.keys((JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8')) as { exports: Record<string, unknown> }).exports)
  .filter(key => key !== '.').map(key => key.slice(2));
const library = new Map(exportNames.map(name => [name, nodeRequire(`@pkmn/mods/${name}`) as LibraryMod]));
const inheritsChampions = (name: string | undefined): boolean => name === 'champions' || (!!name && inheritsChampions(library.get(name)?.Scripts?.inherit));
const championsMods = [...library.keys()].filter(inheritsChampions);
const libraryFormats = championsMods.flatMap(mod => (library.get(mod)?.Formats ?? []).flatMap(format => (format.name ? [{ mod, name: format.name, id: Dex.toID(format.name) }] : [])));

function modDex(mod: string) {
  const dex = Dex.dexes[mod];
  if (!dex) throw new Error(`${mod} is not registered on the simulator`);
  return dex;
}

describe('every Champions mod of the library is registered by loadSimMods', () => {
  test('the sample is real: the library ships the base Champions mod and a regulation mod that inherits it', () => {
    expect(championsMods).toEqual(expect.arrayContaining(['champions', 'championsregmb']));
    expect(libraryFormats.length).toBeGreaterThan(15);
  });

  test.each(championsMods)('%s: its Dex and every format of its list', mod => {
    expect(modDex(mod).currentMod).toBe(mod);
    const wrong = libraryFormats.filter(format => format.mod === mod)
      .filter(format => !Dex.formats.get(format.id).exists || Dex.formats.get(format.id).mod !== mod).map(format => format.id);
    expect(wrong).toEqual([]);
  });
});

describe('a format reads the mod the library gives it, in every resolver', () => {
  const rows = libraryFormats.map(format => [format.id, format] as const);

  test.each(rows)('%s', (_id, { id, name, mod }) => {
    const read = {
      formatRulesId: formatRules(id).mod, formatRulesName: formatRules(name).mod, formatRulesSuffix: formatRules(`${id}@@@+sleepclausemod`).mod,
      logRules: logRules(`|gen|9\n|tier|${name}\n`).mod, replayFormatid: replayRules({ formatid: id }).mod,
      replayId: replayRules({ id: `${id}-2628340185` }).mod, replayName: replayRules({ format: name }).mod,
      dex: modDex(formatRules(id).mod ?? 'none').currentMod,
    };
    expect(read).toEqual(Object.fromEntries(Object.keys(read).map(key => [key, mod])));
  });

  test.each(['gen9championsvgc2026regma', 'gen9championsvgc2026regmabo3', 'gen9championsou', 'gen9championscustomgame', 'gen9championsdoublescustomgame'])(
    '%s has no mod of its own and reads the Champions mod', id => {
      expect(formatRules(id).mod).toBe('champions');
      expect(replayRules({ id: `${id}-2606286352` }).mod).toBe('champions');
    },
  );
});

describe('a regulation mod plays the Custom Games of its parent under its own mod', () => {
  const regulationMods = championsMods.filter(mod => mod !== 'champions');

  test.each(regulationMods.flatMap(mod => [false, true].map(doubles => [mod, doubles] as const)))('%s, doubles %s', (mod, doubles) => {
    const own = Dex.formats.get(customGameOf(dexOf({ gen: 9, mod }), doubles));
    const parent = Dex.formats.get(customGameOf(dexOf({ gen: 9, mod: 'champions' }), doubles));
    expect([own.exists, own.mod, own.gameType, own.baseRuleset]).toEqual([true, mod, parent.gameType, parent.baseRuleset]);
    expect([isDerivedCustomGame(own.id), isDerivedCustomGame(parent.id)]).toEqual([true, false]);
  });
});

describe('a Champions battle of the regulation Reg M-B builds on its mod (the PP of its Dex)', () => {
  const pp = (formatid: string, move: string): number => {
    const battle = new Battle({ formatid: formatid as never, seed: '1,2,3,4', p1: { name: 'A', team: [mon('Blissey', 'Natural Cure', [move])] }, p2: { name: 'B', team: [mon('Chansey', 'Natural Cure', [move])] } });
    return battle.sides[0].pokemon[0].moveSlots[0].maxpp;
  };

  test.each(['wish', 'strengthsap'])('%s: Reg M-B 12, Reg M-C 8', move => {
    expect([pp('gen9championsvgc2026regmb', move), pp('gen9championsvgc2026regmc', move)]).toEqual([12, 8]);
  });
});

function mon(species: string, ability: string, moves: string[], item = ''): PokemonSet {
  return {
    name: species, species, item, ability, moves, nature: 'Hardy', gender: '', level: 50,
    evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
  };
}

const REGULATIONS = [
  { name: 'Reg M-B doubles', replay: 'gen9championsvgc2026regmb', doubles: true },
  { name: 'Reg M-C doubles', replay: 'gen9championsvgc2026regmc', doubles: true },
  { name: 'Champions OU singles', replay: 'gen9championsou', doubles: false },
] as const;
const ownFormat = (replay: string) => replay;
const branchFormat = (replay: string) => getBranchSimulatorFormat({ formatid: replay });

function startBattle(format: string, p1: PokemonSet[], p2: PokemonSet[]): Battle {
  const battle = new Battle({ formatid: format as never, seed: '1,2,3,4', p1: { name: 'A', team: p1 }, p2: { name: 'B', team: p2 } });
  if (battle.requestState === 'teampreview') battle.makeChoices('default', 'default');
  return battle;
}

const KINDS = ['abilities', 'moves', 'items', 'species'] as const;
const show = (value: unknown): string => (typeof value === 'function' ? value.toString() : JSON.stringify(value));

type Difference = { kind: typeof KINDS[number]; id: string; fields: string[] };
let differences: Difference[] | undefined;

function differing(): Difference[] {
  if (differences) return differences;
  const parent = modDex('champions');
  const child = modDex('championsregmb');
  const found: Difference[] = [];
  for (const kind of KINDS) {
    for (const entry of child[kind].all() as unknown as ({ id: string } & Record<string, unknown>)[]) {
      const base = parent[kind].get(entry.id) as unknown as Record<string, unknown>;
      const fields = Object.keys(entry).filter(key => key !== 'inherit' && show(base[key]) !== show(entry[key]));
      if (fields.length) found.push({ kind, id: entry.id, fields });
    }
  }
  return (differences = found);
}

const PLAYED_HANDLERS = ['abilities.flashfire.onEnd', 'abilities.stalwart.onModifyMove'];

describe('the battle of a replay reads the rules of its own regulation, entry by entry', () => {
  const handlersOf = () => differing().flatMap(entry => entry.fields.filter(field => typeof (modDex('championsregmb')[entry.kind].get(entry.id) as unknown as Record<string, unknown>)[field] === 'function').map(field => `${entry.kind}.${entry.id}.${field}`));

  test('the handlers the regulation mod changes are the two the played rows below cover', () => {
    expect(handlersOf().sort()).toEqual(PLAYED_HANDLERS);
  });

  test('the census is real: Rock Slide, PP, legality and species differ between the two Dexes', () => {
    const diffs = differing();
    const named = diffs.map(entry => `${entry.kind}.${entry.id}`);
    expect(named).toEqual(expect.arrayContaining(['moves.rockslide', 'moves.wish', 'moves.strengthsap']));
    expect(diffs.filter(entry => entry.kind === 'species').length).toBeGreaterThan(10);
  });

  test.each(REGULATIONS)('$name: every differing entry reads as the library format of the regulation reads it', ({ replay, doubles }) => {
    const readers = (format: string) => {
      const team = [mon('Blissey', 'Natural Cure', ['splash']), mon('Chansey', 'Natural Cure', ['splash']), mon('Blissey', 'Natural Cure', ['splash'])];
      return startBattle(format, team, team).dex;
    };
    const own = readers(ownFormat(replay));
    const branch = readers(branchFormat(replay));
    expect(own.currentMod).toBe(Dex.formats.get(ownFormat(replay)).mod);
    const wrong = differing().flatMap(entry => entry.fields.filter(field => show((branch[entry.kind].get(entry.id) as unknown as Record<string, unknown>)[field])
      !== show((own[entry.kind].get(entry.id) as unknown as Record<string, unknown>)[field])).map(field => `${entry.kind}.${entry.id}.${field}`));
    expect(wrong.slice(0, 10), doubles ? 'doubles' : 'singles').toEqual([]);
  });

  test.each(REGULATIONS)('$name: the move slots of a battle carry the PP of the regulation', ({ replay }) => {
    const slots = (format: string) => startBattle(format, [mon('Blissey', 'Natural Cure', ['wish', 'strengthsap', 'rockslide']), mon('Chansey', 'Natural Cure', ['splash']), mon('Blissey', 'Natural Cure', ['splash'])],
      [mon('Chansey', 'Natural Cure', ['splash']), mon('Blissey', 'Natural Cure', ['splash']), mon('Chansey', 'Natural Cure', ['splash'])]).sides[0].pokemon[0].moveSlots.map(slot => slot.maxpp);
    expect(slots(branchFormat(replay))).toEqual(slots(ownFormat(replay)));
  });

  const futureOf = (kind: 'items' | 'moves' | 'species') => differing().find(entry => entry.kind === kind && entry.fields.includes('isNonstandard')
    && (modDex('championsregmb')[kind].get(entry.id) as unknown as { isNonstandard?: string }).isNonstandard === 'Future')?.id;

  test.each(['items', 'moves', 'species'] as const)('a Future entry of kind %s in Reg M-B does not exist in Reg M-B and does in Reg M-C', kind => {
    const id = futureOf(kind);
    expect(id).toBeDefined();
    const name = modDex('champions')[kind].get(id!).name;
    const set = (): PokemonSet => (kind === 'items' ? mon('Garchomp', '', ['splash'], name) : kind === 'moves' ? mon('Garchomp', '', [name]) : mon(name, '', ['splash']));
    const problems = (format: string) => (new TeamValidator(format).validateSet(set(), {}) ?? []).filter(problem => problem.includes(`${name} does not exist`));
    expect(problems('gen9championsvgc2026regmb')).not.toEqual([]);
    expect(problems('gen9championsvgc2026regmc')).toEqual([]);
  });
});

interface FlashFire { boosted: boolean; afterSwitch: boolean; afterGastro: boolean; endLine: boolean }

function flashFireScene(format: string, doubles: boolean): FlashFire {
  const own = [mon('Arcanine', 'Flash Fire', ['flamethrower', 'protect']), mon('Blissey', 'Natural Cure', ['protect']), mon('Chansey', 'Natural Cure', ['protect'])];
  const foe = [mon('Charizard', 'Blaze', ['ember', 'gastroacid', 'protect']), mon('Blissey', 'Natural Cure', ['protect']), mon('Chansey', 'Natural Cure', ['protect'])];
  const battle = startBattle(format, own, foe);
  const turn = (a: string, b: string) => battle.makeChoices(doubles ? `${a}, move protect` : a, doubles ? `${b}, move protect` : b);
  const attack = doubles ? 'move flamethrower 2' : 'move flamethrower';
  const switchTo = doubles ? 'switch 3' : 'switch 2';
  const arcanine = battle.sides[0].pokemon[0];
  turn(attack, doubles ? 'move ember 1' : 'move ember');
  const boosted = !!arcanine.volatiles['flashfire'];
  turn(switchTo, 'move protect');
  turn(switchTo, 'move protect');
  const afterSwitch = !!arcanine.volatiles['flashfire'];
  turn(attack, doubles ? 'move ember 1' : 'move ember');
  turn(attack, doubles ? 'move gastroacid 1' : 'move gastroacid');
  return { boosted, afterSwitch, afterGastro: !!arcanine.volatiles['flashfire'], endLine: battle.log.some(line => /\|-end\|.*Flash Fire\|\[silent\]/.test(line)) };
}

function stalwartHitsThrough(format: string, doubles: boolean): boolean {
  const battle = startBattle(format, [mon('Duraludon', 'Stalwart', ['flashcannon', 'protect']), mon('Blissey', 'Natural Cure', ['protect']), mon('Chansey', 'Natural Cure', ['protect'])],
    [mon('Blissey', 'Natural Cure', ['substitute', 'splash']), mon('Chansey', 'Natural Cure', ['protect']), mon('Blissey', 'Natural Cure', ['protect'])]);
  const turn = (a: string, b: string) => battle.makeChoices(doubles ? `${a}, move protect` : a, doubles ? `${b}, move protect` : b);
  turn('move protect', 'move substitute');
  const before = battle.sides[1].active[0].hp;
  turn(doubles ? 'move flashcannon 1' : 'move flashcannon', 'move splash');
  return battle.sides[1].active[0].hp < before;
}

describe('a played scene on the branch battle matches the same scene on the format of the regulation', () => {
  test.each(REGULATIONS)('$name: Flash Fire through a switch-out and through an ability loss', ({ replay, doubles }) => {
    expect(flashFireScene(branchFormat(replay), doubles)).toEqual(flashFireScene(ownFormat(replay), doubles));
  });

  test.each(REGULATIONS)('$name: Stalwart into a Substitute', ({ replay, doubles }) => {
    expect(stalwartHitsThrough(branchFormat(replay), doubles)).toBe(stalwartHitsThrough(ownFormat(replay), doubles));
  });

  test('Flash Fire and Stalwart play differently under Reg M-B and Reg M-C: the rows above read a real difference', () => {
    expect(flashFireScene('gen9championsvgc2026regmb', true)).not.toEqual(flashFireScene('gen9championsvgc2026regmc', true));
    expect(stalwartHitsThrough('gen9championsvgc2026regmb', true)).not.toBe(stalwartHitsThrough('gen9championsvgc2026regmc', true));
  });
});

// One excerpt of a corpus log per family: the `-end` line a Flash Fire holder gets when it switches out.
const FLASH_FIRE_LOGS = [
  { family: 'Champions OU (Reg M-D)', replay: 'gen9championsou', doubles: false, logShowsEnd: true,
    log: ['|-start|p2a: Ceruledge|ability: Flash Fire', '|turn|8', '|-end|p2a: Ceruledge|ability: Flash Fire|[silent]', '|switch|p2a: Clefable|Clefable, L50, M|87/100'] },
  { family: 'Reg M-B', replay: 'gen9championsvgc2026regmb', doubles: true, logShowsEnd: true,
    log: ['|-start|p2a: Ceruledge|ability: Flash Fire', '|-end|p2a: Ceruledge|ability: Flash Fire|[silent]', '|switch|p2a: Kingambit|Kingambit, L50, F|100/100'] },
];
const UPSTREAM: Record<string, string> = {
  'Champions OU (Reg M-D)': 'the champions mod drops Flash Fire\'s onEnd, so a switch-out writes no -end line',
};

describe('the log of each family against the simulator of the mod the resolver picks for it', () => {
  test.each(FLASH_FIRE_LOGS)('$family: the switch-out line of a Flash Fire holder', ({ family, replay, doubles, log, logShowsEnd }) => {
    expect(log.some(line => /^\|-end\|.*Flash Fire\|\[silent\]$/.test(line))).toBe(logShowsEnd);
    const agrees = flashFireScene(branchFormat(replay), doubles).endLine === logShowsEnd;
    expect(agrees, UPSTREAM[family] ?? '').toBe(!(family in UPSTREAM));
  });
});
