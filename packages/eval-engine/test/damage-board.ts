import { toID, type ActiveMove, type Battle, type Pokemon } from '@pkmn/sim';
import { FixedDice } from '../src/sim-ask';
import { inGame } from './dice-sweep-support';
import { singleMoveFraction } from '../src/score/threat';
import { set } from './move-oracle';
import { battleOf } from './power-oracle';

const HOOK = /^on(Any|Ally|Foe|Source)?(BasePower|Modify(Atk|SpA|Def|SpD|Damage(Phase[12])?)|WeatherModifyDamage)$/;

const SINCE: Record<string, number> = { gem: 5, dynamax: 8, rolloutstorage: 2 };

export const VIEWS = [
  ...[9, 8, 7, 6, 5, 4, 3, 2].map(gen => ({ name: `gen ${gen} singles`, format: `gen${gen}customgame`, doubles: false })),
  { name: 'Champions singles', format: 'gen9championscustomgame', doubles: false },
  ...[9, 8, 7, 6, 5, 4, 3].map(gen => ({ name: `gen ${gen} doubles`, format: `gen${gen}doublescustomgame`, doubles: true })),
  { name: 'Champions doubles', format: 'gen9championsdoublescustomgame', doubles: true },
  { name: 'Champions Reg M-B doubles', format: 'gen9championsvgc2026regmb', doubles: true },
];
export type View = (typeof VIEWS)[number];

export type Kind = 'ability' | 'item' | 'volatile' | 'weather' | 'terrain' | 'pseudoWeather';
export interface Entry { kind: Kind; id: string; users: string[] }
export type Seat = 'user' | 'foe' | 'userAlly' | 'foeAlly';

const ownersOf = (dex: Battle['dex'], ability: string): string[] =>
  dex.species.all().filter(species => species.exists && Object.values(species.abilities).some(name => toID(name) === ability)).slice(0, 1).map(species => species.name);

export function entriesOf(battle: Battle): Entry[] {
  const { dex } = battle;
  const hooked = (effect: object): boolean => Object.entries(effect).some(([key, value]) => HOOK.test(key) && typeof value === 'function');
  const played = (id: string): boolean => [dex.moves, dex.abilities, dex.items].some(table => inGame(dex, table.get(id))) || SINCE[id] <= dex.gen;
  const kindOf = (id: string): Kind | null => {
    const effect = dex.conditions.get(id);
    const move = dex.moves.get(id);
    // Beat Up's condition reads the party its own move carries.
    if (!played(id) || id === 'beatup') return null;
    if (effect.effectType === 'Weather') return 'weather';
    if (effect.effectType === 'Terrain' || move.terrain) return 'terrain';
    if (move.exists && move.pseudoWeather) return 'pseudoWeather';
    return move.exists && move.sideCondition ? null : 'volatile';
  };
  const named = (list: readonly { id: string; condition?: object }[]) => list.filter(entry => entry.condition).map(entry => entry.id);
  const [abilities, items, moves] = [dex.abilities.all(), dex.items.all(), dex.moves.all()].map(list => list.filter(entry => inGame(dex, entry)));
  const conditions = [...new Set([...Object.keys(dex.data.Conditions), ...named(abilities), ...named(items), ...named(moves)])];
  return [
    ...abilities.filter(hooked).map(({ id }): Entry => ({ kind: 'ability', id, users: ownersOf(dex, id) })),
    ...items.filter(item => hooked(item) || (item as { isGem?: boolean }).isGem).map((item): Entry => ({ kind: 'item', id: item.id, users: (item as { itemUser?: string[] }).itemUser ?? [] })),
    ...conditions.filter(id => hooked(dex.conditions.get(id))).flatMap((id): Entry[] => {
      const kind = kindOf(id);
      return kind ? [{ kind, id, users: [] }] : [];
    }),
  ];
}

type DexMove = ReturnType<Battle['dex']['moves']['get']>;

export function sampleMoves(battle: Battle): Map<string, string> {
  const { dex } = battle;
  const noise = (move: DexMove) => Object.keys(move.flags).filter(flag => !['protect', 'mirror', 'metronome'].includes(flag)).length + (move.secondaries ? 1 : 0);
  const plain = dex.moves.all().filter(move => inGame(dex, move) && move.category !== 'Status' && !move.isZ && !move.isMax && move.basePower > 0 &&
    !move.basePowerCallback && !move.onBasePower && !move.damageCallback && !move.damage && !move.multihit && !move.willCrit && !move.ohko &&
    !move.onModifyType && !move.onEffectiveness && !move.selfdestruct && !move.condition && move.id !== 'hiddenpower')
    .sort((a, b) => noise(a) - noise(b) || b.basePower - a.basePower);
  const kept = new Map<string, string>();
  const keep = (key: string, id: string) => { if (!kept.has(key)) kept.set(key, id); };
  for (const move of plain) {
    if (move.basePower > 60) keep(`${move.type} ${move.category}`, move.id);
    if (move.basePower <= 60) keep(`weak ${move.category}`, move.id);
    for (const flag of Object.keys(move.flags)) keep(flag, move.id);
    if (move.secondaries) keep('secondaries', move.id);
    if (move.recoil) keep('recoil', move.id);
    if (move.hasCrashDamage) keep('hasCrashDamage', move.id);
    if (move.overrideDefensiveStat) keep('overrideDefensiveStat', move.id);
    keep(move.id, move.id);
  }
  return kept;
}

export function sourceOf({ dex }: Battle, { kind, id }: Entry): string {
  const effect = kind === 'ability' ? dex.abilities.get(id) : kind === 'item' ? dex.items.get(id) : dex.conditions.get(id);
  return Object.values(effect).filter(value => typeof value === 'function').map(String).join();
}

export function movesFor(battle: Battle, entry: Entry, samples: ReadonlyMap<string, string>): string[] {
  const words = [...sourceOf(battle, entry).matchAll(/['".](\w+)\b/g)].map(([, word]) => word);
  const keys = words.flatMap(word => [word, `${word} Physical`, `${word} Special`]);
  return [...new Set(['Normal Physical', 'Psychic Special', 'weak Physical', 'weak Special', ...keys].map(key => samples.get(key)).filter(move => move !== undefined))];
}

export interface Board { battle: Battle; seats: Record<Seat, Pokemon | undefined>; reset(): void }

const SHARES = new WeakMap<Battle, number>();

function meanRoll(battle: Battle, damage: number): number {
  const roll = (Object.getPrototypeOf(battle) as Battle).randomizer;
  let sum = 0;
  for (let die = 0; die < 16; die++) sum += roll.call({ trunc: battle.trunc, random: () => die } as unknown as Battle, damage);
  return sum / 16;
}

export const meanShare = (battle: Battle): number => meanRoll(battle, 40_000) / 40_000;

export function averageRolls(battle: Battle): void {
  if (battle.gen > 2) SHARES.set(battle, meanShare(battle));
  battle.randomizer = damage => Math.round(meanRoll(battle, damage));
  battle.prng = new FixedDice({ quantile: battle.gen > 2 ? 0.9999 : 0.5, chance: false });
  (battle as { debugMode: boolean }).debugMode = false;
}

export function boardOf(view: View): Board {
  const count = view.doubles ? 2 : 1;
  const team = Array.from({ length: Math.max(count, 4) }, () => set('Snorlax', ['splash'], { evs: { hp: 32, atk: 32, def: 0, spa: 0, spd: 0, spe: 0 } }));
  const battle = battleOf(view.format, team, team);
  const [p1, p2] = battle.sides;
  const seats = { user: p1.active[0], foe: p2.active[0], userAlly: p1.active[1], foeAlly: p2.active[1] };
  const bodies = [...p1.active, ...p2.active];
  const plain = { species: bodies[0].species, baseSpecies: bodies[0].baseSpecies };
  averageRolls(battle);
  // Gen 2 rolls a stat over above 1023.
  const stats = battle.gen > 2 ? { atk: 800, def: 200, spa: 800, spd: 200, spe: 100 } : { atk: 240, def: 60, spa: 240, spd: 60, spe: 100 };
  const reset = () => {
    for (const body of bodies) {
      Object.assign(body, plain, {
        ability: 'noability', abilityState: battle.initEffectState({ id: 'noability', target: body }), item: '', itemState: battle.initEffectState({ id: '' }),
        volatiles: {}, status: '', gender: 'M', types: ['???'], level: 100, maxhp: 99999, hp: 90000, storedStats: { ...stats },
        fainted: false, transformed: false, activeTurns: 2,
      });
    }
    Object.assign(battle.field, { weather: '', terrain: '', pseudoWeather: {} });
  };
  reset();
  return { battle, seats, reset };
}

const STATES: Record<string, object> = {
  supremeoverlord: { fallen: 3 }, slowstart: { counter: 3 }, metronome: { numConsecutive: 2 }, helpinghand: { multiplier: 1.5 }, ripen: { berryWeaken: true },
};
export const BEST_STATS = ['atk', 'def', 'spa', 'spd'];

export function place({ battle, seats }: Board, { kind, id }: Entry, seat: Seat, state: object = STATES[id] ?? {}): void {
  const body = seats[seat]!;
  const { field } = battle;
  if (kind === 'ability') Object.assign(body, { ability: id, abilityState: battle.initEffectState({ id, target: body, ...state }) });
  else if (kind === 'item') Object.assign(body, { item: id, itemState: battle.initEffectState({ id, target: body, ...state }) });
  else if (kind === 'volatile') {
    body.volatiles[id] = battle.initEffectState({ id, target: body, ...state });
    if (battle.dex.abilities.get(id).exists) Object.assign(body, { ability: id, abilityState: battle.initEffectState({ id, target: body }) });
  }
  else if (kind === 'weather') Object.assign(field, { weather: id, weatherState: battle.initEffectState({ id }) });
  else if (kind === 'terrain') Object.assign(field, { terrain: id, terrainState: battle.initEffectState({ id }) });
  else field.pseudoWeather[id] = battle.initEffectState({ id });
}

export function simDamage(battle: Battle, user: Pokemon, foe: Pokemon, moveId: string): number {
  const share = SHARES.get(battle);
  if (share === undefined) return dealt(battle, user, foe, moveId);
  const averaged = battle.randomizer;
  let rolled = false;
  battle.randomizer = damage => {
    rolled = true;
    return damage;
  };
  const top = dealt(battle, user, foe, moveId);
  battle.randomizer = averaged;
  return rolled ? top * share : top;
}

function dealt(battle: Battle, user: Pokemon, foe: Pokemon, moveId: string): number {
  const move: ActiveMove = battle.dex.getActiveMove(moveId);
  const kept = [user, foe].map(body => ({ body, item: body.item, itemState: body.itemState, volatiles: { ...body.volatiles }, hp: body.hp, boosts: { ...body.boosts }, stellarBoostedTypes: [...body.stellarBoostedTypes], ability: { ...body.abilityState } }));
  battle.setActiveMove(move, user, foe);
  battle.singleEvent('ModifyType', move, null, user, foe, move, move);
  battle.singleEvent('ModifyMove', move, null, user, foe, move, move);
  battle.runEvent('ModifyType', user, foe, move, move);
  battle.runEvent('ModifyMove', user, foe, move, move);
  battle.runEvent('TryPrimaryHit', foe, user, move);
  move.spreadHit = move.target.startsWith('allAdjacent') && user.getMoveTargets(move, foe).targets.length > 1;
  move.willCrit = false;
  if (user.ability === 'parentalbond') battle.runEvent('PrepareHit', user, foe, move);
  let damage = 0;
  for (move.hit = 1; move.hit <= (move.multihitType ? 2 : 1); move.hit++) {
    const strike = battle.runEvent('TryHit', foe, user, move) && battle.actions.getDamage(user, foe, move, true);
    damage += Number(strike || 0);
    foe.hp -= Number(strike || 0);
  }
  battle.clearActiveMove();
  for (const { body, ability, ...rest } of kept) {
    Object.assign(body, rest);
    Object.assign(body.abilityState, ability);
  }
  battle.log.length = 0;
  battle.sentLogPos = 0;
  return damage;
}

export interface Way { name: string; set(board: Board): void }

export const holding = (kind: Entry['kind'], id: string, seat: Seat) => (board: Board): void => place(board, { kind, id, users: [] }, seat);
export const allOf = (...sets: ((board: Board) => void)[]) => (board: Board): void => { for (const each of sets) each(board); };
export const abilitiesOf = ({ battle: { dex } }: Board) => dex.abilities.all().filter(ability => inGame(dex, ability));

export function waysPast(board: Board, doubles: boolean): Way[] {
  const { battle: { dex } } = board;
  const breakers = abilitiesOf(board).filter(ability => /ignoreAbility\s*=\s*true/.test(String((ability as { onModifyMove?: unknown }).onModifyMove))).map(ability => ability.id as string);
  const gastro = (seat: Seat): Way => ({ name: `Gastro Acid on the ${seat}`, set: holding('volatile', 'gastroacid', seat) });
  const gas = (doubles ? ['user', 'userAlly', 'foeAlly'] as const : ['user'] as const).map((seat): Way => ({ name: `Neutralizing Gas on the ${seat}`, set: holding('ability', 'neutralizinggas', seat) }));
  const plain: Way[] = [
    ...breakers.map((id): Way => ({ name: `${id} on the user`, set: holding('ability', id, 'user') })),
    ...(dex.gen > 3 ? [gastro('foe')] : []), ...(inGame(dex, dex.abilities.get('neutralizinggas')) ? gas : []),
  ];
  const broken = breakers.slice(0, 1).map((id): Way => ({ name: `a muted ${id}`, set: allOf(holding('ability', id, 'user'), gastro('user').set) }));
  const shield = inGame(dex, dex.items.get('abilityshield')) ? plain.map((way): Way => ({ name: `${way.name}, Ability Shield`, set: allOf(way.set, holding('item', 'abilityshield', 'foe')) })) : [];
  return [{ name: 'nothing', set: () => undefined }, ...plain, ...broken, ...shield];
}
export const slotsOf = (moves: readonly string[]): Pokemon['moveSlots'] => moves.map(id => ({ id, pp: 5 })) as Pokemon['moveSlots'];

export function typedMoves(battle: Battle): string[] {
  const { dex } = battle;
  const samples = sampleMoves(battle);
  const types = dex.types.names().map(type => samples.get(`${type} Physical`) ?? samples.get(`${type} Special`));
  const own = dex.moves.all().filter(move => inGame(dex, move) && !move.isZ && !move.isMax && move.category !== 'Status' && move.basePower > 0 && !move.flags.futuremove && !move.multihit && !move.willCrit &&
    (move.ignoreAbility || move.ignoreImmunity || move.onEffectiveness || move.overrideOffensiveStat || move.overrideDefensiveStat || move.overrideOffensivePokemon)).map(move => move.id as string);
  return [...new Set([...types, ...['sound', 'bullet', 'wind', 'powder'].map(flag => samples.get(flag)), ...own])].filter(id => id !== undefined);
}

export const PAIR_BOARDS = [
  { name: 'singles', format: 'gen9customgame', ruleset: 'standard', few: { hp: 96, rolls: 2 }, most: { hp: 87, rolls: 11 } },
  { name: 'Doubles OU', format: 'gen9doublesou', ruleset: 'standard', few: { hp: 96, rolls: 2 }, most: { hp: 87, rolls: 11 } },
  { name: 'VGC', format: 'gen9vgc2025regi', ruleset: 'vgc', few: { hp: 96, rolls: 2 }, most: { hp: 87, rolls: 11 } },
  { name: 'Champions OU', format: 'gen9championscustomgame', ruleset: 'champions', few: { hp: 113, rolls: 2 }, most: { hp: 102, rolls: 12 } },
  { name: 'Champions VGC', format: 'gen9championsvgc2026regmb', ruleset: 'champions', few: { hp: 113, rolls: 2 }, most: { hp: 102, rolls: 12 } },
] as const;

export function pairBoard(format: string, foeHp: number): { battle: Battle; mine: Pokemon; theirs: Pokemon } {
  const mon = (species: string, move: string) => set(species, [move], { ability: 'No Ability', level: 50, evs: { hp: 0, atk: 32, def: 0, spa: 32, spd: 0, spe: 0 } });
  const bench = /customgame/.test(format) ? [] : [0, 1, 2].map(() => mon('Blissey', 'splash'));
  const battle = battleOf(format, [mon('Garchomp', 'dragonclaw'), ...bench], [mon('Snorlax', 'bodyslam'), ...bench]);
  if (battle.requestState === 'teampreview') battle.makeChoices('default', 'default');
  for (const side of battle.sides) {
    for (const body of side.pokemon.slice(1)) Object.assign(body, { hp: 0, fainted: true });
    side.pokemonLeft = 1;
  }
  const [mine, theirs] = battle.sides.map(side => side.active[0]!);
  mine.sethp(Math.round(mine.maxhp / 10));
  theirs.sethp(foeHp);
  return { battle, mine, theirs };
}

const ROLLED: [move: string, user: string, strikes: number][] = [['bodyslam', 'Tauros', 1], ['psychic', 'Alakazam', 1], ['doublekick', 'Tauros', 2]];

function meanDamage(battle: Battle, user: Pokemon, foe: Pokemon, move: string): number {
  const steps = battle.gen > 2 ? 16 : 39;
  let sum = 0;
  for (let step = 0; step < steps; step++) {
    battle.prng = new FixedDice({ quantile: (step + 0.5) / steps, chance: false });
    sum += simDamage(battle, user, foe, move);
  }
  return sum / steps;
}

export function offTheMean(format: string, doubles: boolean): string[] {
  const rolled = [...ROLLED];
  if (!format.startsWith('gen1')) rolled.push(['seismictoss', 'Alakazam', 1]);
  if (format.startsWith('gen2')) rolled.push(['flail', 'Tauros', 1]);
  return rolled.flatMap(([move, species, strikes]) => {
    const team = (name: string) => [name, ...(doubles ? ['Blissey'] : [])].map(each => set(each, ['splash'], { level: 100, evs: { hp: 32, atk: 32, def: 0, spa: 2, spd: 0, spe: 0 } }));
    const battle = battleOf(format, team(species), team('Snorlax'));
    (battle as { debugMode: boolean }).debugMode = false;
    const [user, foe] = [battle.sides[0].active[0]!, battle.sides[1].active[0]!];
    if (move === 'flail') user.hp = 1;
    const own = singleMoveFraction(user, foe, move, battle) * foe.maxhp;
    const game = meanDamage(battle, user, foe, move) * strikes;
    return game && Math.abs(own - game) <= 0.025 * game + 1 ? [] : [`${move}: static ${own.toFixed(1)}, mean of the rolls ${game.toFixed(1)}`];
  });
}
