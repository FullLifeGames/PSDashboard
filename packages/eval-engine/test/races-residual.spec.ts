import { describe, expect, test } from 'vitest';
import { PRNG, type Battle, type ID, type Pokemon, type PokemonSet } from '@pkmn/sim';
import { loadSimMods } from '../src/forward/sim-mods';
import { lastPairRace } from '../src/score/last-pair';
import { statusResidual } from '../src/score/races';
import { singleMoveFraction } from '../src/score/threat';
import { FixedDice } from '../src/sim-ask';
import { inGame } from './dice-sweep-support';
import { set } from './move-oracle';
import { battleOf, fingerprint } from './power-oracle';

await loadSimMods('gen9championscustomgame');
await loadSimMods('gen9championsvgc2026regmb');

const VIEWS = [
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(gen => ({ name: `gen ${gen} singles`, format: `gen${gen}customgame` })),
  { name: 'Champions singles', format: 'gen9championscustomgame' },
  { name: 'Doubles OU', format: 'gen9doublesou' },
  { name: 'VGC', format: 'gen9vgc2025regi' },
  { name: 'Champions VGC', format: 'gen9championsvgc2026regmb' },
];
type Status = 'brn' | 'psn' | 'tox';
const STATUSES: Status[] = ['brn', 'psn', 'tox'];
const MAX_HP = 9600;

function board(format: string): { battle: Battle; mon: Pokemon } {
  const team = Array.from({ length: 4 }, () => set('Snorlax', ['splash'], { evs: { hp: 32, atk: 32, def: 0, spa: 2, spd: 0, spe: 0 }, level: 50 }));
  const battle = battleOf(format, team, team);
  (battle as { debugMode: boolean }).debugMode = false;
  return { battle, mon: battle.sides[0].active[0] };
}

interface Holder { ability?: string; item?: string; acid?: boolean }

function hold(battle: Battle, mon: Pokemon, status: Status, { ability = 'noability', item = '', acid = false }: Holder, dice: PRNG): void {
  for (const side of battle.sides) for (const body of side.active) Object.assign(body, { maxhp: MAX_HP, baseMaxhp: MAX_HP, hp: MAX_HP * 3 / 4, volatiles: {}, status: '', fainted: false });
  for (const side of battle.sides) for (const body of side.active) for (const slot of body.moveSlots) slot.pp = 40;
  battle.turn = 1;
  const state = (id: string) => battle.initEffectState({ id, target: mon });
  Object.assign(mon, { ability: ability as ID, abilityState: state(ability), item: item as ID, itemState: state(item), status: status as ID, statusState: { ...state(status), stage: 0 } });
  if (acid) mon.volatiles['gastroacid'] = state('gastroacid');
  battle.prng = dice;
  battle.log.length = 0;
  battle.sentLogPos = 0;
}

function statusLoss(battle: Battle, mon: Pokemon): number {
  let [hp, lost] = [mon.hp, 0];
  const idle = battle.gameType === 'doubles' ? 'move 1, move 1' : 'move 1';
  battle.makeChoices(idle, idle);
  // Behind a |split| line stand the exact HP and, one line on, the HP the other side sees.
  for (const line of battle.log.filter((_, index) => !battle.log[index - 2]?.startsWith('|split|'))) {
    const [, kind, ident, condition, from] = line.split('|');
    if (!ident?.startsWith('p1a') || (kind !== '-damage' && kind !== '-heal') || !condition) continue;
    const now = parseInt(condition, 10);
    if (kind === '-damage' && /^\[from\] (brn|psn)/.test(from ?? '')) lost += hp - now;
    hp = now;
  }
  return lost / mon.maxhp;
}

const SEEDS = Array.from({ length: 48 }, (_, at) => `${at + 1},${at + 2},${at + 3},${at + 4}`);

function played({ battle, mon }: ReturnType<typeof board>, status: Status, holder: Holder): { loss: number; dice: boolean; cured: boolean } {
  const turn = (dice: PRNG) => { hold(battle, mon, status, holder, dice); return statusLoss(battle, mon); };
  // No item rolls a die about a status.
  const [never, always = never] = (holder.item ? [false] : [false, true]).map(chance => turn(new FixedDice({ chance })));
  const cured = !mon.status;
  if (never === always) return { loss: never, dice: false, cured };
  const all = SEEDS.map(seed => turn(new PRNG(seed as never)));
  return { loss: all.reduce((sum, loss) => sum + loss, 0) / all.length, dice: true, cured: false };
}

describe('the status damage of the race clocks, against a played idle turn', { timeout: 600_000 }, () => {
  test.each(VIEWS)('$name: every ability with and without Gastro Acid, and in singles every item', ({ format }) => {
    const at = board(format);
    const { battle, mon } = at;
    const { dex } = battle;
    const holders: Holder[] = [
      {}, ...(battle.gen > 2 ? dex.abilities.all().filter(entry => inGame(dex, entry)).flatMap(({ id }) => [{ ability: id }, { ability: id, acid: true }]) : []),
      ...(battle.gen > 1 && battle.gameType === 'singles' ? dex.items.all().filter(entry => inGame(dex, entry)).map(({ id }) => ({ item: id })) : []),
    ];
    const [wrong, dice, less] = [[] as string[], new Set<string>(), new Set<string>()];
    for (const status of battle.gen > 2 ? STATUSES : STATUSES.slice(0, 2)) {
      const plain = played(at, status, {});
      expect(plain.loss, status).toBeGreaterThan(0);
      hold(battle, mon, status, {}, new PRNG('1,2,3,4'));
      const table = statusResidual(mon);
      if (status !== 'tox') expect(Math.abs(plain.loss - table), status).toBeLessThan(0.001);
      for (const holder of holders) {
        const name = `${holder.ability ?? holder.item ?? 'plain'}${holder.acid ? ' under Gastro Acid' : ''} | ${status}`;
        const game = played(at, status, holder);
        // A holder that cures its status before the damage stands beside one only while it is silent.
        if (game.cured && game.loss === 0) continue;
        if (game.dice) dice.add(name);
        hold(battle, mon, status, holder, new PRNG('1,2,3,4'));
        const live = fingerprint(battle, [mon], 'splash');
        const [truth, read] = [game.loss / plain.loss, statusResidual(mon) / table];
        expect(fingerprint(battle, [mon], 'splash'), name).toBe(live);
        if (truth < 0.99) less.add(name);
        if (Math.abs(truth - read) > (game.dice ? 0.2 : 0.01)) wrong.push(`${name} | game ${truth.toFixed(3)}, clocks ${read.toFixed(3)}`);
      }
    }
    expect(wrong).toEqual([]);
    expect([...dice].sort()).toEqual(battle.gen > 2 ? STATUSES.map(status => `shedskin | ${status}`) : []);
    const spared = ['magicguard | brn', 'magicguard | psn', 'magicguard | tox', 'poisonheal | psn', 'poisonheal | tox'];
    expect([...less]).toEqual(expect.arrayContaining(battle.gen < 4 ? [] : [...spared, 'heatproof | brn'].filter(name => inGame(dex, dex.abilities.get(name.split(' ')[0])))));
  });
});

const FORMATS = [
  { name: 'Gen 6 singles', format: 'gen6customgame', level: 100 }, { name: 'singles', format: 'gen9customgame', level: 100 },
  { name: 'Doubles OU', format: 'gen9doublesou', level: 100 }, { name: 'VGC', format: 'gen9vgc2025regi', level: 50 },
  { name: 'Champions OU', format: 'gen9championscustomgame', level: 50 }, { name: 'Champions VGC', format: 'gen9championsvgc2026regmb', level: 50 },
];
interface Scene { title: string; species: string; ability: string; tick: number; acid?: boolean; wins: boolean }
const SCENES: Scene[] = [
  { title: 'a burned Heatproof Bronzong takes half a tick and outlasts the foe', species: 'Bronzong', ability: 'Heatproof', tick: 0.5, wins: true },
  { title: 'a burned Poison Heal Gliscor takes the whole tick and falls first', species: 'Gliscor', ability: 'Poison Heal', tick: 1, wins: false },
  { title: 'a burned Magic Guard Clefable under Gastro Acid takes the whole tick and falls first', species: 'Clefable', ability: 'Magic Guard', tick: 1, acid: true, wins: false },
  { title: 'a burned Magic Guard Clefable takes none and outlasts the foe', species: 'Clefable', ability: 'Magic Guard', tick: 0, wins: true },
];

function lastPair(format: string, level: number, { species, ability, acid, tick }: Scene): Battle {
  const evs = { hp: 32, atk: 0, def: 32, spa: 0, spd: 2, spe: 0 };
  const strong = (name: string, extra: Partial<PokemonSet>) => set(name, ['aerialace'], { level, evs, ...extra });
  const spare = [0, 1, 2].map(() => strong('Blissey', {}));
  const battle = battleOf(format, [strong(species, { ability }), ...spare], [strong('Garchomp', {}), ...spare]);
  for (const side of battle.sides) {
    for (const body of side.pokemon.slice(1)) Object.assign(body, { hp: 0, fainted: true });
    side.pokemonLeft = 1;
  }
  const [mon, foe] = battle.sides.map(side => side.active[0]);
  (battle as { debugMode: boolean }).debugMode = false;
  battle.randomizer = damage => damage;
  battle.prng = new FixedDice({ quantile: 0.9999, chance: false });
  const state = (id: string) => battle.initEffectState({ id, target: mon });
  Object.assign(mon, { status: 'brn', statusState: state('brn') });
  if (acid) mon.volatiles['gastroacid'] = state('gastroacid');
  const plain = battle.gen > 6 ? 1 / 16 : 1 / 8;
  // Below a whole tick two hits and two ticks fall short of this HP; a whole tick and two hits pass it.
  mon.hp = Math.round((2 * singleMoveFraction(foe, mon, 'aerialace', battle) + plain * (tick < 1 ? 2 * tick + 0.5 : 0.5)) * mon.maxhp);
  foe.hp = Math.round(1.5 * singleMoveFraction(mon, foe, 'aerialace', battle) * foe.maxhp);
  for (const body of [mon, foe]) expect(body.hp).toBeLessThanOrEqual(body.maxhp);
  return battle;
}

function duelWinner(battle: Battle): 0 | 1 {
  for (let turn = 0; turn < 10 && !battle.ended; turn++) battle.makeChoices();
  return battle.sides[0].active[0].hp > 0 ? 0 : 1;
}

describe.each(FORMATS)('the last pair, $name', ({ format, level }) => {
  test.each(SCENES)('$title', scene => {
    const battle = lastPair(format, level, scene);
    const race = lastPairRace(battle);
    expect(duelWinner(battle)).toBe(scene.wins ? 0 : 1);
    expect(race?.winner).toBe(scene.wins ? 0 : 1);
  });
});
