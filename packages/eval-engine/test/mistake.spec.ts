import { describe, expect, test } from 'vitest';
import { byMildest, mistakeStep, type Slip } from '../src/endgame/win-paths/mistake';
import { WinMeter } from '../src/endgame/win-paths/budget';
import { fingerprint } from './power-oracle';
import { set } from './move-oracle';
import { playTurnWith } from '../src/dice/likeliest';
import { playOf } from '../src/endgame/win-paths/luck-path';
import { Teams, type Battle } from '@pkmn/sim';
import { mon, playLine, REQUEST, serializedBoard, won, type Board, playLineOn } from './win-paths-support';
import { readFileSync } from 'node:fs';
import { getBranchSimulatorFormat, parseReplayLogWithObservations, type ReplayData } from '@fulllifegames/replay-core';
import { reconstructBranchRuntime } from '../src/branch-engine';
import { buildChoiceLockContext } from '../src/choice-lock';
import { loadSimMods } from '../src/forward/sim-mods';
import { serializeLiveBattle } from '../src/serialize';
import { searchPosition } from '../src/search/position';
import { reconstruct } from './arrival-turn';

const SLIP: Board = {
  format: 'gen9customgame',
  p1: [mon('Snorlax', ['Tackle'])],
  p2: [mon('Pikachu', ['Seismic Toss', 'Tackle', 'Splash', 'Growl'])],
  prepare: battle => { battle.sides[0].pokemon[0].hp = 1; battle.sides[1].pokemon[0].hp = 1; },
};
const FOE_RANKING = [
  { choice: 'move seismictoss', ev: 0.9 },
  { choice: 'move tackle', ev: 0.8 },
  { choice: 'move splash', ev: 0.1 },
  { choice: 'move growl', ev: -0.2 },
];
const FIRST = { p1: 'move tackle', p2: 'move seismictoss' };
const ASK = (extra = {}) => REQUEST('p1', { turn: 5, first: FIRST, foeRanking: FOE_RANKING, ...extra });

describe('a mistake by the opponent, singles', () => {
  test('the mildest lower-ranked choice that lets the side win is named, the dice it needs priced', async () => {
    const { serialized } = await serializedBoard(SLIP);
    const step = mistakeStep(serialized, ASK());
    expect(step.status).toBe('found');
    expect(step.deviation).toEqual({ turn: 5, label: 'Splash', rank: 3 });
    expect(step.line!.steps).toHaveLength(1);
    expect(step.line!.steps[0].p2.label).toBe('Splash');
    expect(step.line!.steps[0].p1.label).toBe('Tackle');
    expect(step.chance).toBeCloseTo(1, 12);
    expect(step.spent.turns).toBeGreaterThan(0);
  }, 60_000);

  test('a ranking whose second choice wins names the second', async () => {
    const { serialized } = await serializedBoard(SLIP);
    const ranking = [FOE_RANKING[0], FOE_RANKING[2], FOE_RANKING[1], FOE_RANKING[3]];
    const step = mistakeStep(serialized, ASK({ foeRanking: ranking }));
    expect(step.deviation).toEqual({ turn: 5, label: 'Splash', rank: 2 });
  }, 60_000);

  test('the line replays through the branch engine to the side\'s win under two seeds', async () => {
    const { serialized } = await serializedBoard(SLIP);
    const step = mistakeStep(serialized, ASK());
    for (const seed of ['1,2,3,4', '905,17,333,4096']) expect(won(await playLine(SLIP, step.line!, seed), 'p1'), seed).toBe(true);
  }, 120_000);

  test('the mildest by loss comes first, then the earlier turn, then the better rank', () => {
    const slip = (turn: number, rank: number, loss: number): Slip => ({ turn, rank, loss });
    const order = [slip(2, 2, 0.3), slip(1, 3, 0.5), slip(1, 2, 0.3), slip(3, 2, 0.1), slip(2, 3, 0.3)].sort(byMildest);
    expect(order.map(item => [item.turn, item.rank])).toEqual([[3, 2], [1, 2], [2, 2], [2, 3], [1, 3]]);
  });

  test('none: one slip is not enough when the win needs the foe to stand still for three turns', async () => {
    const board: Board = {
      format: 'gen9customgame',
      p1: [mon('Snorlax', ['Seismic Toss'])],
      p2: [mon('Pikachu', ['Seismic Toss', 'Splash'])],
      prepare: battle => { battle.sides[0].pokemon[0].hp = 80; battle.sides[1].pokemon[0].hp = 150; },
    };
    const { serialized } = await serializedBoard(board);
    const step = mistakeStep(serialized, REQUEST('p1', { turn: 1, first: { p1: 'move seismictoss', p2: 'move seismictoss' }, foeRanking: [{ choice: 'move seismictoss', ev: 0.5 }, { choice: 'move splash', ev: 0 }] }));
    expect(step).toMatchObject({ kind: 'mistake', status: 'none' });
    expect(step.line).toBeUndefined();
    expect(step.deviation).toBeUndefined();
  }, 60_000);

  test('a slip on a later turn: the ranking at the root lists only the first choice, the matrix ranks the later positions', async () => {
    const board: Board = {
      format: 'gen9customgame',
      p1: [mon('Snorlax', ['Seismic Toss'])],
      p2: [mon('Pikachu', ['Seismic Toss', 'Splash'])],
      prepare: battle => { battle.sides[0].pokemon[0].hp = 80; battle.sides[1].pokemon[0].hp = 100; },
    };
    const { serialized } = await serializedBoard(board);
    const request = REQUEST('p1', { turn: 7, first: { p1: 'move seismictoss', p2: 'move seismictoss' }, foeRanking: [{ choice: 'move seismictoss', ev: 0.5 }] });
    const step = mistakeStep(serialized, request);
    expect(step.status).toBe('found');
    expect(step.deviation).toMatchObject({ turn: 8, label: 'Splash', rank: 2 });
    expect(step.line!.steps).toHaveLength(2);
    expect(step.line!.steps[0].p2.label).toBe('Seismic Toss');
    expect(step.line!.steps[1].p2.label).toBe('Splash');
    for (const seed of ['1,2,3,4', '905,17,333,4096']) expect(won(await playLine(board, step.line!, seed), 'p1'), seed).toBe(true);
  }, 120_000);

  test('a budget that ends the search first stops it and says so', async () => {
    const { serialized } = await serializedBoard(SLIP);
    const step = mistakeStep(serialized, ASK(), new WinMeter({ turns: 1 }));
    expect(step.status).toBe('stopped');
    expect(step.line).toBeUndefined();
  }, 60_000);

  test('the live battle stays as it was and two runs agree', async () => {
    const { runtime, serialized } = await serializedBoard(SLIP);
    const battle = runtime.battleStream.battle!;
    const pokemon = battle.sides.flatMap(side => side.pokemon);
    const before = fingerprint(battle, pokemon, 'tackle');
    const one = mistakeStep(serialized, ASK());
    const two = mistakeStep(serialized, ASK());
    expect(fingerprint(battle, pokemon, 'tackle')).toBe(before);
    expect(JSON.stringify(two)).toBe(JSON.stringify(one));
  }, 60_000);
});

describe('a mistake by the opponent, doubles (2 v 2 bodies: the engine fixture builder cannot start a doubles game with one body)', () => {
  const DOUBLES: Board = {
    format: 'gen9doublescustomgame',
    p1: [mon('Snorlax', ['Heat Wave']), mon('Pidgeot', ['Splash'])],
    p2: [mon('Pikachu', ['Seismic Toss', 'Splash']), mon('Pikachu', ['Seismic Toss', 'Splash'])],
    prepare: battle => {
      battle.sides[0].pokemon[0].hp = 1;
      for (const pokemon of battle.sides[1].pokemon) pokemon.hp = 1;
    },
  };

  test('a slip by the pair is found from the one-turn matrix, and its line replays to the win under two seeds', async () => {
    const { serialized } = await serializedBoard(DOUBLES);
    const step = mistakeStep(serialized, REQUEST('p1', { turn: 3 }));
    expect(step.status).toBe('found');
    expect(step.deviation!.turn).toBe(3);
    expect(step.deviation!.rank).toBeGreaterThan(1);
    expect(step.line!.steps).toHaveLength(1);
    expect(step.line!.steps[0].p1.slots.length).toBe(2);
    expect(step.line!.steps[0].p2.slots.length).toBe(2);
    expect(step.chance).toBeCloseTo(0.9 * 0.9, 12);
    for (const seed of ['1,2,3,4', '905,17,333,4096']) expect(won(await playLine(DOUBLES, step.line!, seed), 'p1'), seed).toBe(true);
  }, 120_000);

  test('a slip whose win hangs on three rolls of two turns is priced over all of them', async () => {
    const fallsToBurn = (battle: Battle, side: number) => { battle.sides[side].pokemon[1].hp = 1; battle.sides[side].pokemon[1].setStatus('brn'); };
    const board: Board = {
      format: 'gen9doublesou',
      p1: [set('Ursaluna-Bloodmoon', ['Vacuum Wave']), set('Pidgeot', ['Splash'])],
      p2: [set('Corviknight', ['Drill Peck', 'Roost']), set('Pidgeot', ['Splash'])],
      prepare: battle => { fallsToBurn(battle, 0); fallsToBurn(battle, 1); },
    };
    const live = (await serializedBoard(board)).runtime.battleStream.battle!;
    const play = playOf({ choice: 'move 1 1, move 1', label: 'x' }, { choice: 'move 1 1, move 1', label: 'y' });
    const table = (slot: 'p1a' | 'p2a', target: number): number[] => {
      const roll = playTurnWith(live, play, []).dice.find(entry => entry.die.name.kind === 'damage-roll' && entry.die.name.slot === slot)!;
      return Array.from({ length: 16 }, (_, step) => live.sides[target].pokemon[0].hp - playTurnWith(live, play, [{ die: { name: roll.die.name, result: { step } } }]).battle.sides[target].pokemon[0].hp);
    };
    const [own, foe] = [table('p1a', 1), table('p2a', 0)];
    const [ownHp, foeHp] = [own[8] + own[0], foe[12]];
    const sized: Board = { ...board, prepare: battle => { board.prepare!(battle); battle.sides[1].pokemon[0].hp = ownHp; battle.sides[0].pokemon[0].hp = foeHp; } };
    const { serialized } = await serializedBoard(sized);
    // Corviknight's own choice is Roost, which no two hits outrun; the slip is Drill Peck.
    const first = { p1: 'move vacuumwave 1, move splash', p2: 'move roost, move splash' };
    const step = mistakeStep(serialized, REQUEST('p1', { turn: 3, turns: 2, first, foeRanking: [{ choice: first.p2, ev: 0.5 }, { choice: 'move drillpeck 1, move splash', ev: 0.4 }] }));
    expect(step.status).toBe('found');
    const share = (own.flatMap(a => own.map(b => a + b)).filter(dealt => dealt >= ownHp).length / 256) * (foe.filter(taken => taken < foeHp).length / 16);
    // The second turn's rolls are read on 192 points.
    expect(Math.abs(step.chance! - (23 / 24) ** 2 * share)).toBeLessThan(0.02);
  }, 200_000);

  test('none: one slip is not enough when the foes stand at full HP', async () => {
    const board: Board = { ...DOUBLES, prepare: battle => { battle.sides[0].pokemon[0].hp = 1; for (const pokemon of battle.sides[1].pokemon) pokemon.hp = pokemon.maxhp; } };
    const { serialized } = await serializedBoard(board);
    const step = mistakeStep(serialized, REQUEST('p1', { turn: 3 }));
    expect(step.status).toBe('none');
    expect(step.line).toBeUndefined();
  }, 120_000);
});

await loadSimMods('gen9championsou');

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../../test/e2e-feedback/fixtures/${name}.json`, import.meta.url), 'utf-8')) as ReplayData;

const SCENES = [
  { id: '649664 t23, devin (singles)', name: 'smogtours-gen6ou-649664', turn: 23, side: 'p2', ruleset: 'standard', deviation: { turn: 24, label: 'Scald', rank: 2 } },
  { id: 'Champions VGC 2695803506 t10, juacox300 (doubles 1 v 1)', name: 'gen9championsvgc2026regmc-2695803506', turn: 10, side: 'p2', ruleset: 'champions', champions: true, deviation: { turn: 11, label: 'Heat Wave', rank: 2 } },
] as const;

async function run(scene: typeof SCENES[number]) {
  const rebuild = () => reconstruct(('champions' in scene ? 'champions/' : '') + scene.name, scene.turn, fixture(scene.name));
  const { runtime } = await rebuild();
  const serialized = serializeLiveBattle(runtime.battleStream.battle!);
  const ranking = searchPosition(serialized, { depth: 1, samples: 1, mode: 'matrix', ruleset: scene.ruleset, tera: true });
  const foe = scene.side === 'p1' ? 'p2' : 'p1';
  const first = { p1: ranking.perSide.p1[0].choice, p2: ranking.perSide.p2[0].choice };
  const foeRanking = ranking.perSide[foe].map(row => ({ choice: row.choice, ev: row.ev }));
  const step = mistakeStep(serialized, REQUEST(scene.side, { turn: scene.turn, first, foeRanking, ruleset: scene.ruleset, tera: true }));
  return { step, rebuild, foeRanking: ranking.perSide[foe].map(row => `${row.label} ${row.ev.toFixed(3)}`) };
}

const APP_TEAMS_655336 = {
  p1: 'Charizard||CharizarditeX|Blaze|FlareBlitz,DragonDance,DragonClaw,Roost|Jolly|72,180,4,,,252|F||S||]Landorus|LandorusTherian|RockyHelmet|Intimidate|StealthRock,Earthquake,StoneEdge,Uturn|Impish|,252,240,,8,8|M||S||]Dragonite||LumBerry|Multiscale|DragonDance,DragonClaw,FirePunch,ExtremeSpeed|Adamant|48,204,,,4,252|F||S||]Klefki||RockyHelmet|Prankster|Spikes,ThunderWave,MagnetRise,FoulPlay|Careful|252,,4,,252,|M||S||]Bisharp||LifeOrb|Defiant|KnockOff,SwordsDance,IronHead,SuckerPunch|Adamant|72,180,4,,,252|F||S||]Starmie||LifeOrb|Analytic|Thunder,RapidSpin,HydroPump,Psychic|Timid|8,,,244,4,252||29,,,,,|S||',
  p2: 'Lopunny||Lopunnite|Limber|FakeOut,Return,HighJumpKick,QuickAttack|Adamant|,252,4,,,252|F||||]Landorus|LandorusTherian|RockyHelmet|Intimidate|StealthRock,Uturn,Earthquake,StoneEdge|Impish|248,4,240,,8,8|M||||]Heatran||Leftovers|FlashFire|MagmaStorm,Taunt,Toxic,EarthPower|Modest|240,,,16,,252|M||||]Slowbro||Leftovers|Regenerator|Scald,Protect,ThunderWave,SlackOff|Bold|248,,176,4,80,|M||||]Clefable||LifeOrb|MagicGuard|Moonblast,IceBeam,SoftBoiled,CalmMind|Hardy|252,,,252,,4|F||||]Latias||ChoiceScarf|Levitate|Trick,HealingWish,Defog,DracoMeteor|Timid|,,4,,,252|F||||',
};

describe('the mistake step on the corpus', () => {
  test('655336 t24 (singles): a line of three hits is priced over the rolls of all three', async () => {
    const replay = fixture('smogtours-gen6ou-655336');
    const { snapshots, observations } = parseReplayLogWithObservations(replay.log);
    // The sets the app builds for this game from its usage statistics.
    const p1Team = Teams.unpack(APP_TEAMS_655336.p1)!;
    const p2Team = Teams.unpack(APP_TEAMS_655336.p2)!;
    const runtime = await reconstructBranchRuntime({
      format: getBranchSimulatorFormat(replay), p1Team, p2Team, replayLog: replay.log, targetTurn: 24, snapshot: snapshots[23],
      playerNames: [replay.players[0], replay.players[1]], choiceLocks: buildChoiceLockContext(replay.log, { p1Team, p2Team }, observations),
    });
    const foeRanking = [
      { choice: 'move dragondance', ev: 0.2987927652156223 }, { choice: 'move roost', ev: 0.19448995421165707 },
      { choice: 'move flareblitz', ev: 0.03809354430339627 }, { choice: 'move dragonclaw', ev: -0.1416879047507599 },
    ];
    const step = mistakeStep(serializeLiveBattle(runtime.battleStream.battle!), REQUEST('p2', { turn: 24, first: { p1: 'move dragondance', p2: 'move return' }, foeRanking, sleepClause: true, ruleset: 'standard' }));
    expect(step.deviation).toMatchObject({ turn: 25, label: 'Dragon Dance' });
    // 3,088 turns count every combination of the line's rolls: 48.1 %.
    expect(Math.abs(step.chance! - 0.481)).toBeLessThan(0.02);
  }, 300_000);
  test.each(SCENES)('$id', async scene => {
    const { step, rebuild, foeRanking } = await run(scene);
    console.info(`${scene.id}: foe ranking ${foeRanking.join(' | ')} -> ${step.status} ${JSON.stringify(step.deviation)} chance ${step.chance} spent ${JSON.stringify(step.spent)} line ${step.line?.steps.map(item => `${item.p1.label} / ${item.p2.label}`).join(' > ')}`);
    expect(step.status).toBe('found');
    expect(step.deviation).toEqual(scene.deviation);
    expect(step.chance).toBeGreaterThan(0.5);
    expect(step.spent.cells).toBeLessThan(350);
    expect(step.spent.turns).toBeLessThan(175);
    expect(won(await playLineOn((await rebuild()).runtime, step.line!), scene.side)).toBe(true);
  }, 300_000);
});
