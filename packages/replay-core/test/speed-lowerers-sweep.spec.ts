import { describe, expect, test } from 'vitest';
import { Dex, type Battle, type Pokemon, type PokemonSet } from '@pkmn/sim';
import { parseReplayLogWithObservations } from '../src/protocol-parser';
import { raceSpeed } from '../src/spreads/race-speed';
import type { RulesDex } from '../src/rules-dex';
import type { RaceSpeedEffects, SpeedOrderObservation } from '../src/types';
import { RULE_VIEWS, spectatorLog } from './screen-scenes';
import { battleIn, mon, type SimView } from './sim-views';

type Kind = 'singles' | 'doubles';
type Side = 'p1' | 'p2';
interface Seat { species: string; moves: string[]; item?: string; ability?: string }
interface Plan {
  view: SimView;
  p1: Seat[];
  p2: Seat[];
  turns: { p1: string; p2: string; then?: { side: Side; choice: string }; hpTo1?: Side }[];
  forced?: string[];
}
interface Stand { stage: number; status: string }
interface Mover { key: string; priority: number; at: Map<string, Stand> }
interface TurnRecord { start: Map<string, Stand>; end: Map<string, Stand>; room: boolean; movers: Mover[] }

const FAST = 'Machamp';
const SLOW = 'Muk';
const PARTNER = 'Shuckle';
const BENCH = 'Snorlax';

const asDex = (view: SimView) => view.dex as unknown as RulesDex;
const kindOf = (view: SimView): Kind => (view.doubles ? 'doubles' : 'singles');
const known = (view: SimView, kind: 'moves' | 'abilities' | 'items', name: string): boolean => {
  const entry = view.dex[kind].get(name);
  return entry.exists && entry.gen <= view.dex.gen;
};

const choice = (view: SimView, id: string, partner = 'splash'): string => {
  if (!view.doubles) return `move ${id}`;
  return `move ${id}, move ${partner}`;
};
const seats = (view: SimView, lead: Seat, bench: Seat[] = []): Seat[] => [lead, ...(view.doubles ? [{ species: PARTNER, moves: ['splash'] }] : []), ...bench];

const keyOf = (pokemon: Pokemon): string => `${pokemon.side.id}:${pokemon.species.name}`;
const standOf = (pokemon: Pokemon): Stand => ({ stage: pokemon.boosts.spe, status: pokemon.status });

function effectsOfStand(gen: number, stand: Stand | undefined): RaceSpeedEffects {
  const effects: RaceSpeedEffects = {};
  if (gen === 1 || !stand) return effects;
  if (stand.stage !== 0) effects.stage = stand.stage;
  if (stand.status === 'par') effects.status = 'par';
  return effects;
}

const entriesOf = (gen: number, key: string, ...points: (Map<string, Stand> | undefined)[]): RaceSpeedEffects[] | undefined => {
  const entries: RaceSpeedEffects[] = [];
  for (const point of points) {
    const effects = effectsOfStand(gen, point?.get(key));
    if (!entries.some(entry => JSON.stringify(entry) === JSON.stringify(effects))) entries.push(effects);
  }
  return entries.some(entry => Object.keys(entry).length > 0) ? entries : undefined;
};

const lowered = (stand: Stand | undefined): boolean => !!stand && (stand.status === 'par' || stand.stage < 0);

interface Played { log: string; battle: Battle; turns: TurnRecord[] }

function play(plan: Plan): Played {
  const set = (seat: Seat) => mon(seat.species, seat.moves, { item: seat.item ?? '', ability: seat.ability ?? 'No Ability', evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 } });
  const battle = battleIn(plan.view, plan.p1.map(set), plan.p2.map(set));
  const draw = battle.randomChance.bind(battle);
  battle.randomChance = (numerator, denominator) => (plan.forced?.includes(`${numerator}/${denominator}`) ?? false) || (!((numerator === 1 && denominator === 4) || (numerator === 63 && denominator === 256)) && draw(numerator, denominator));
  battle.onEvent('ModifyMove', battle.format, ((move: { accuracy: unknown; secondary?: { chance?: number } | null; secondaries?: { chance?: number }[] | null }) => {
    move.accuracy = true;
    for (const secondary of [move.secondary, ...(move.secondaries ?? [])]) if (secondary) secondary.chance = 100;
  }) as never);
  const standing = () => new Map(battle.getAllActive().map(pokemon => [keyOf(pokemon), standOf(pokemon)] as const));
  const turns: TurnRecord[] = [];
  battle.onEvent('BeforeMove', battle.format, ((pokemon: Pokemon, _target: unknown, move: { id: string }) => {
    turns.at(-1)!.movers.push({ key: keyOf(pokemon), priority: battle.dex.moves.get(move.id).priority, at: standing() });
  }) as never);
  const send = (side: Side, text: string) => {
    const seatSide = battle.sides[side === 'p1' ? 0 : 1];
    const aimed = (entry: string, slot: number): string => {
      const moveId = entry.startsWith('move ') ? entry.slice(5) : '';
      const target = (seatSide.activeRequest as { active?: { moves: { id: string; target: string }[] }[] } | null)?.active?.[slot]?.moves.find(move => move.id === moveId)?.target;
      return plan.view.doubles && (!target || ['normal', 'any', 'adjacentFoe'].includes(target)) && moveId ? `${entry} 1` : entry;
    };
    const choices = text.split(', ').map((entry, slot) => (seatSide.active[slot]?.hp ? aimed(entry, slot) : 'pass')).join(', ');
    if (!battle.choose(side, choices)) throw new Error(`${plan.view.name}: ${side} cannot choose "${choices}"`);
  };
  for (const turn of plan.turns) {
    if (battle.ended) break;
    const target = turn.hpTo1 && battle.sides[turn.hpTo1 === 'p1' ? 0 : 1].active[0];
    if (target?.hp) target.sethp(1);
    turns.push({ start: standing(), end: standing(), room: !!battle.field.pseudoWeather['trickroom'], movers: [] });
    send('p1', turn.p1);
    send('p2', turn.p2);
    if (turn.then) send(turn.then.side, turn.then.choice);
    turns.at(-1)!.end = standing();
  }
  return { log: spectatorLog(battle), battle, turns };
}

const describeRace = (race: SpeedOrderObservation): string =>
  `t${race.turn} ${race.firstSide}:${race.firstSpecies}>${race.secondSide}:${race.secondSpecies}${race.knockOut ? ' ko' : ''}${race.trickRoom ? ' room' : ''}` +
  `${race.firstSpeed ? ` first ${JSON.stringify(race.firstSpeed)}` : ''}${race.secondSpeed ? ` second ${JSON.stringify(race.secondSpeed)}` : ''}`;

function expectedRaces(gen: number, turns: TurnRecord[], log: string): string[] {
  const out: string[] = [];
  const race = (turn: number, first: string, second: string, at: Map<string, Stand>, record: TurnRecord, extra: object = {}) => {
    const [firstSide, firstSpecies] = first.split(':');
    const [secondSide, secondSpecies] = second.split(':');
    const sorts = gen >= 8 ? [at] : [record.start, at];
    const firstSpeed = entriesOf(gen, first, ...sorts);
    const secondSpeed = entriesOf(gen, second, ...sorts);
    out.push(describeRace({
      firstSide: firstSide as Side, firstSpecies, secondSide: secondSide as Side, secondSpecies, turn: turn + 1,
      ...extra, ...(record.room ? { trickRoom: true as const } : {}), ...(firstSpeed ? { firstSpeed } : {}), ...(secondSpeed ? { secondSpeed } : {}),
    }));
  };
  const firstOk = (at: Map<string, Stand>, key: string) => gen !== 1 || (at.get(key)?.stage ?? 0) <= 0;
  const slowDrops = (record: TurnRecord, at: Map<string, Stand>, own: Map<string, Stand>, key: string) =>
    gen === 1 && [record.start, at, own].some(point => lowered(point.get(key)));
  turns.forEach((record, turn) => {
    record.movers.forEach((first, i) => {
      for (const second of record.movers.slice(i + 1)) {
        if (first.key.slice(0, 2) === second.key.slice(0, 2) || first.priority !== 0 || second.priority !== 0) continue;
        if (!firstOk(first.at, first.key) || slowDrops(record, first.at, second.at, second.key)) continue;
        race(turn, first.key, second.key, first.at, record);
      }
    });
  });
  const lines = log.split('\n');
  let turn = -1;
  lines.forEach((line, index) => {
    if (line.startsWith('|turn|')) turn = Number(line.split('|')[2]) - 1;
    if (!line.startsWith('|faint|') || turn < 0) return;
    const victimIdent = line.split('|')[2];
    const attackerLine = lines.slice(0, index).reverse().find(entry => entry.startsWith('|move|'));
    if (!attackerLine || attackerLine.split('|')[4] !== victimIdent) return;
    const keyFromIdent = (ident: string) => `${ident.slice(0, 2)}:${ident.split(': ')[1]}`;
    const victim = keyFromIdent(victimIdent);
    const attacker = keyFromIdent(attackerLine.split('|')[2]);
    const record = turns[turn];
    const mover = record?.movers.find(entry => entry.key === attacker);
    if (!record || !mover || attacker.slice(0, 2) === victim.slice(0, 2) || mover.priority !== 0) return;
    if (record.movers.some(entry => entry.key === victim) || !firstOk(mover.at, attacker) || slowDrops(record, mover.at, mover.at, victim)) return;
    race(turn, attacker, victim, mover.at, record, { knockOut: true as const });
  });
  return out.sort();
}

function problemsOf(plan: Plan, played: Played): string[] {
  const gen = plan.view.dex.gen;
  const parsed = parseReplayLogWithObservations(played.log).speedOrders;
  const problems: string[] = [];
  const actual = parsed.map(describeRace).sort();
  const expected = expectedRaces(gen, played.turns, played.log);
  for (const line of expected.filter(entry => !actual.includes(entry))) problems.push(`missing ${line}`);
  for (const line of actual.filter(entry => !expected.includes(entry))) problems.push(`extra ${line}`);
  const stat = (side: Side, species: string) => played.battle.sides[side === 'p1' ? 0 : 1].pokemon.find(pokemon => pokemon.species.name === species)!.storedStats.spe;
  for (const race of parsed) {
    const room = !!race.trickRoom;
    const first = raceSpeed(asDex(plan.view), stat(race.firstSide, race.firstSpecies), false, race.firstSpeed, 'max', room);
    const second = raceSpeed(asDex(plan.view), stat(race.secondSide, race.secondSpecies), false, race.secondSpeed, 'min', room);
    if (first < second) problems.push(`false ${describeRace(race)}: ${first} < ${second}`);
  }
  return problems;
}

const runPlan = (plan: Plan): Played & { problems: string[] } => {
  const played = play(plan);
  return { ...played, problems: problemsOf(plan, played) };
};
const everLowered = (turns: TurnRecord[]): boolean => turns.some(record => [record.start, record.end, ...record.movers.map(mover => mover.at)]
  .some(point => [...point.values()].some(stand => lowered(stand))));

const lowersSpeed = (move: Record<string, unknown>): boolean => {
  const slows = (boosts: unknown) => !!boosts && ((boosts as { spe?: number }).spe ?? 0) < 0;
  const holders = [move, ...[move['secondary'], ...((move['secondaries'] as unknown[]) ?? [])].filter(Boolean)] as Record<string, unknown>[];
  return holders.some(holder => holder['status'] === 'par' || slows(holder['boosts']) ||
    slows((holder['self'] as { boosts?: unknown } | undefined)?.boosts) || slows((holder['selfBoost'] as { boosts?: unknown } | undefined)?.boosts));
};

const lowererIds = (view: SimView): string[] => view.dex.moves.all()
  .filter(move => move.exists && move.gen <= view.dex.gen && !move.isMax && !move.isZ && lowersSpeed(move as unknown as Record<string, unknown>))
  .map(move => move.id).sort();

const lowererScene = (view: SimView, move: string, loserFast: boolean): Plan => {
  const winner: Seat = { species: loserFast ? SLOW : FAST, moves: [move, 'seismictoss', 'splash'] };
  const loser: Seat = { species: loserFast ? FAST : SLOW, moves: ['splash'] };
  return {
    view, p1: seats(view, winner), p2: seats(view, loser),
    turns: [
      { p1: choice(view, move), p2: choice(view, 'splash') },
      { p1: choice(view, move), p2: choice(view, 'splash') },
      { p1: choice(view, 'seismictoss'), p2: choice(view, 'splash'), hpTo1: 'p2' },
    ],
  };
};

describe.each(RULE_VIEWS)('every Dex move that lowers Speed or paralyses reaches a race the simulator\'s order holds: $name', view => {
  const ids = lowererIds(view);

  test('the census finds the lowerers of the Dex', () => {
    expect(ids.length).toBeGreaterThanOrEqual(view.dex.gen === 1 ? 10 : 15);
    expect(ids).toContain('thunderwave');
  });

  test(`each lowerer, with the loser naturally faster and naturally slower, ends in a knock-out on the lowered loser (${kindOf(view)})`, () => {
    const problems: string[] = [];
    const idle: string[] = [];
    for (const id of ids) {
      const runs = [true, false].map(loserFast => runPlan(lowererScene(view, id, loserFast)));
      problems.push(...runs.flatMap((run, index) => run.problems.map(line => `${id} (${index === 0 ? 'loser faster' : 'loser slower'}): ${line}`)));
      if (!runs.some(run => everLowered(run.turns))) idle.push(id);
    }
    expect(idle).toEqual([]);
    expect(problems.slice(0, 8)).toEqual([]);
  });
});

interface PathRow { id: string; title: string; applies: (view: SimView) => boolean; line: RegExp; lowers: boolean; plan: (view: SimView) => Plan }

const abilityOn = (ability: string) => (view: SimView): Plan => ({
  view, p1: seats(view, { species: FAST, moves: ['tackle', 'splash'] }), p2: seats(view, { species: SLOW, moves: ['splash'], ability }),
  turns: [1, 2, 3].map(() => ({ p1: choice(view, 'tackle'), p2: choice(view, 'splash') })), forced: ['3/10', '1/3'],
});

const duel = (view: SimView, winner: Seat, loser: Seat, first: string[], second: string[] = []): Plan => ({
  view, p1: seats(view, winner), p2: seats(view, loser),
  turns: first.map((id, index) => ({ p1: choice(view, id), p2: choice(view, second[index] ?? 'splash') })),
});

const PATH_ROWS: PathRow[] = [
  { id: 'gooey', title: 'Gooey lowers the attacker after its action', applies: view => known(view, 'abilities', 'Gooey'), line: /-unboost\|p1a: Machamp\|spe/, lowers: true, plan: abilityOn('Gooey') },
  { id: 'tanglinghair', title: 'Tangling Hair lowers the attacker after its action', applies: view => known(view, 'abilities', 'Tangling Hair'), line: /-unboost\|p1a: Machamp\|spe/, lowers: true, plan: abilityOn('Tangling Hair') },
  { id: 'cottondown', title: 'Cotton Down lowers every other Pokémon after the hit', applies: view => known(view, 'abilities', 'Cotton Down'), line: /-unboost\|p1a: Machamp\|spe/, lowers: true, plan: abilityOn('Cotton Down') },
  { id: 'static', title: 'Static paralyses the attacker after its action', applies: view => known(view, 'abilities', 'Static'), line: /-status\|p1a: Machamp\|par/, lowers: true, plan: abilityOn('Static') },
  {
    id: 'silktrap', title: 'Silk Trap lowers the attacker that touches it', applies: view => known(view, 'moves', 'Silk Trap'), line: /-unboost\|p1a: Machamp\|spe/, lowers: true,
    plan: view => ({
      view, p1: seats(view, { species: FAST, moves: ['tackle', 'splash'] }), p2: seats(view, { species: SLOW, moves: ['silktrap', 'splash'] }),
      turns: [{ p1: choice(view, 'tackle'), p2: choice(view, 'silktrap') }, { p1: choice(view, 'tackle'), p2: choice(view, 'splash') }, { p1: choice(view, 'tackle'), p2: choice(view, 'splash') }],
    }),
  },
  {
    id: 'stickyweb', title: 'Sticky Web lowers the Pokémon that switches in', applies: view => known(view, 'moves', 'Sticky Web'), line: /-activate\|p2a: Snorlax\|move: Sticky Web/, lowers: true,
    plan: view => ({
      view, p1: seats(view, { species: FAST, moves: ['stickyweb', 'tackle', 'splash'] }), p2: seats(view, { species: SLOW, moves: ['splash'] }, [{ species: BENCH, moves: ['splash'] }]),
      turns: [
        { p1: choice(view, 'stickyweb'), p2: choice(view, 'splash') },
        { p1: choice(view, 'splash'), p2: view.doubles ? 'switch 3, move splash' : 'switch 2' },
        { p1: choice(view, 'tackle'), p2: choice(view, 'splash') },
      ],
    }),
  },
  {
    id: 'roomservice', title: 'Room Service lowers its holder when Trick Room starts', applies: view => known(view, 'items', 'Room Service') && known(view, 'moves', 'Trick Room'), line: /-enditem\|p1a: Machamp\|Room Service/, lowers: true,
    plan: view => ({
      view, p1: seats(view, { species: FAST, moves: ['tackle', 'splash'], item: 'Room Service' }), p2: seats(view, { species: SLOW, moves: ['trickroom', 'splash'] }),
      turns: [{ p1: choice(view, 'splash'), p2: choice(view, 'trickroom') }, { p1: choice(view, 'tackle'), p2: choice(view, 'splash') }, { p1: choice(view, 'tackle'), p2: choice(view, 'splash') }],
    }),
  },
  { id: 'curse', title: 'Curse of a non-Ghost user lowers its own Speed', applies: view => known(view, 'moves', 'Curse'), line: /-unboost\|p1a: Machamp\|spe/, lowers: true,
    plan: view => duel(view, { species: FAST, moves: ['curse', 'splash'] }, { species: SLOW, moves: ['splash'] }, ['curse', 'splash', 'splash']) },
  { id: 'venomdrench', title: 'Venom Drench lowers a poisoned target', applies: view => known(view, 'moves', 'Venom Drench'), line: /-unboost\|p2a: Machamp\|spe/, lowers: true,
    plan: view => duel(view, { species: SLOW, moves: ['toxic', 'venomdrench', 'splash'] }, { species: FAST, moves: ['splash'] }, ['toxic', 'venomdrench', 'splash']) },
  { id: 'syrupbomb', title: 'Syrup Bomb lowers its target at the end of each turn', applies: view => known(view, 'moves', 'Syrup Bomb'), line: /-unboost\|p2a: Machamp\|spe/, lowers: true,
    plan: view => duel(view, { species: SLOW, moves: ['syrupbomb', 'splash'] }, { species: FAST, moves: ['splash'] }, ['syrupbomb', 'splash', 'splash']) },
  { id: 'whiteherb', title: '-clearnegativeboost: a White Herb restores the lowered Speed at once', applies: view => known(view, 'items', 'White Herb') && known(view, 'moves', 'Icy Wind'), line: /-clearnegativeboost\|p2a: Machamp/, lowers: false,
    plan: view => ({
      view, p1: seats(view, { species: SLOW, moves: ['icywind', 'splash'] }), p2: seats(view, { species: FAST, moves: ['splash'], item: 'White Herb' }),
      turns: [1, 2, 3].map(() => ({ p1: choice(view, 'icywind'), p2: choice(view, 'splash') })),
    }) },
  { id: 'topsyturvy', title: '-invertboost: Topsy-Turvy turns a lowered stage into a raised one', applies: view => known(view, 'moves', 'Topsy-Turvy') && known(view, 'moves', 'Icy Wind'), line: /-invertboost\|p2a: Machamp/, lowers: true,
    plan: view => duel(view, { species: SLOW, moves: ['icywind', 'topsyturvy', 'splash'] }, { species: FAST, moves: ['splash'] }, ['icywind', 'topsyturvy', 'splash']) },
  { id: 'psychup', title: '-copyboost: Psych Up copies a lowered stage', applies: view => known(view, 'moves', 'Psych Up') && known(view, 'moves', 'Curse'), line: /-copyboost\|p1a: Muk\|p2a: Machamp/, lowers: true,
    plan: view => duel(view, { species: SLOW, moves: ['psychup', 'splash'] }, { species: FAST, moves: ['curse', 'splash'] }, ['psychup', 'splash', 'splash'], ['curse', 'splash', 'splash']) },
  { id: 'heartswap', title: '-swapboost: Heart Swap moves a lowered stage to the user', applies: view => known(view, 'moves', 'Heart Swap') && known(view, 'moves', 'Curse'), line: /-swapboost\|p1a: Muk\|p2a: Machamp/, lowers: true,
    plan: view => duel(view, { species: SLOW, moves: ['heartswap', 'splash'] }, { species: FAST, moves: ['curse', 'splash'] }, ['heartswap', 'splash', 'splash'], ['curse', 'splash', 'splash']) },
  {
    id: 'batonpass', title: 'Baton Pass hands a lowered stage to the Pokémon that comes in', applies: view => known(view, 'moves', 'Baton Pass') && known(view, 'moves', 'Curse'), line: /-unboost\|p2a: Machamp\|spe/, lowers: true,
    plan: view => ({
      view, p1: seats(view, { species: SLOW, moves: ['splash'] }), p2: seats(view, { species: FAST, moves: ['curse', 'batonpass', 'splash'] }, [{ species: BENCH, moves: ['splash'] }]),
      turns: [
        { p1: choice(view, 'splash'), p2: choice(view, 'curse') },
        { p1: choice(view, 'splash'), p2: choice(view, 'batonpass'), then: { side: 'p2', choice: view.doubles ? 'switch 3' : 'switch 2' } },
        { p1: choice(view, 'splash'), p2: choice(view, 'splash') },
      ],
    }),
  },
];

describe.each(RULE_VIEWS.filter(view => view.dex.gen >= 2))('the paths that write a Speed stage or a status without a lowerer move reach the race the simulator\'s order holds: $name', view => {
  test.each(PATH_ROWS.filter(row => row.applies(view)))('$title', row => {
    const run = runPlan(row.plan(view));
    expect(run.log, 'the path\'s own line is in the log').toMatch(row.line);
    if (row.lowers) expect(everLowered(run.turns), 'a Pokémon stood lowered').toBe(true);
    expect(run.problems.slice(0, 8)).toEqual([]);
  });
});

describe('every Speed path of the Dex outside the lowerer moves has a row or a reason', () => {
  const PATH_CLASSES: Record<string, 'row' | 'status line' | 'cure'> = {
    cottondown: 'row', gooey: 'row', tanglinghair: 'row', static: 'row', roomservice: 'row', silktrap: 'row', stickyweb: 'row',
    curse: 'row', venomdrench: 'row', syrupbomb: 'row',
    triattack: 'status line', direclaw: 'status line', secretpower: 'status line', effectspore: 'status line', gulpmissile: 'status line',
    par: 'status line', limber: 'cure', cheriberry: 'cure', przcureberry: 'cure', smellingsalts: 'cure',
  };
  const WRITES = /spe:\s*-|'par'|"par"/;

  function pathIds(dex: RulesDex): string[] {
    const found = new Set<string>();
    const scan = (id: string, entry: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(entry)) {
        if (typeof value === 'function') {
          if (WRITES.test(String(value))) found.add(id);
        } else if (value && typeof value === 'object' && !Array.isArray(value) && key !== 'dex') {
          if (key === 'boosts' && ((value as { spe?: number }).spe ?? 0) < 0) found.add(id);
          scan(id, value as Record<string, unknown>);
        }
      }
    };
    const entries = [...dex.abilities.all(), ...dex.items.all(), ...dex.moves.all().filter(move => !move.isMax && !move.isZ && !lowersSpeed(move as unknown as Record<string, unknown>)),
      ...Object.keys(dex.data.Conditions).map(id => dex.conditions.get(id))] as unknown as (Record<string, unknown> & { id: string; gen?: number })[];
    for (const entry of entries) if ((entry.gen ?? 0) <= dex.gen) scan(entry.id, entry);
    return [...found];
  }

  test('every handler that writes a negative Speed stage or paralysis, in any generation, is in the table', () => {
    const ids = new Set(RULE_VIEWS.flatMap(view => pathIds(asDex(view))));
    expect([...ids].filter(id => !PATH_CLASSES[id]).sort()).toEqual([]);
    expect(Object.keys(PATH_CLASSES).filter(id => !ids.has(id)).sort()).toEqual([]);
  });

  test('every id the table calls a row has one', () => {
    expect(Object.keys(PATH_CLASSES).filter(id => PATH_CLASSES[id] === 'row').sort()).toEqual(PATH_ROWS.map(row => row.id).filter(id => PATH_CLASSES[id] === 'row').sort());
  });
});

const GENS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const CASES = GENS.flatMap(gen => (['singles', 'doubles'] as Kind[]).filter(kind => kind === 'singles' || gen >= 3).map(kind => [gen, kind] as const));
const tierOf = (gen: number, kind: Kind, name = '') => `[Gen ${gen}${name.startsWith('Champions') ? ' Champions' : ''}] ${kind === 'singles' ? 'OU' : 'Doubles OU'}`;
const logOf = (kind: Kind, tier: string, gen: number, setup: string[], turn: string[], own = FAST, foe = SLOW) => [
  '|player|p1|Alice|', '|player|p2|Bob|', `|teamsize|p1|${kind === 'singles' ? 1 : 2}`, `|teamsize|p2|${kind === 'singles' ? 1 : 2}`,
  `|gen|${gen}`, `|gametype|${kind}`, `|tier|${tier}`, '|start',
  `|switch|p1a: Own|${own}|100/100`, ...(kind === 'doubles' ? [`|switch|p1b: Par|${PARTNER}|100/100`] : []),
  `|switch|p2a: Foe|${foe}|100/100`, ...(kind === 'doubles' ? [`|switch|p2b: Mate|${PARTNER}|100/100`] : []),
  ...setup, '|turn|1', ...turn, '|turn|2',
].join('\n');
const racesOf = (log: string): SpeedOrderObservation[] => parseReplayLogWithObservations(log).speedOrders;

describe('the parser reads exactly the statuses whose action Speed differs from the plain one', () => {
  const STATUS_VIEWS = RULE_VIEWS.filter(view => view.dex.gen >= 2);

  test.each(STATUS_VIEWS)('every status of the Dex, on the winner and on the loser: $name', view => {
    const dex = asDex(view);
    const ids = Object.keys(dex.data.Conditions).filter(id => dex.conditions.get(id).effectType === 'Status');
    expect(ids).toEqual(expect.arrayContaining(['par', 'brn', 'psn', 'tox', 'slp', 'frz']));
    const holder = (id: string): Pokemon => {
      const battle = battleIn(view, seats(view, { species: FAST, moves: ['splash'] }).map(seat => mon(seat.species, seat.moves)), seats(view, { species: SLOW, moves: ['splash'] }).map(seat => mon(seat.species, seat.moves)));
      const lead = battle.sides[0].active[0]!;
      if (id) lead.setStatus(id);
      return lead;
    };
    const plain = holder('').getActionSpeed();
    const slows = ids.filter(id => holder(id).getActionSpeed() !== plain);
    expect(slows, 'the statuses that move Speed in this Dex').toEqual(['par']);
    const tier = tierOf(view.dex.gen, kindOf(view), view.name);
    const wins = ['|move|p1a: Own|Seismic Toss|p2a: Foe', '|-damage|p2a: Foe|50/100', '|move|p2a: Foe|Tackle|p1a: Own', '|-damage|p1a: Own|60/100'];
    const kills = ['|move|p1a: Own|Seismic Toss|p2a: Foe', '|-damage|p2a: Foe|0 fnt', '|faint|p2a: Foe'];
    const read = ids.map(id => ({
      id,
      winner: racesOf(logOf(kindOf(view), tier, view.dex.gen, [`|-status|p1a: Own|${id}`], wins)).map(race => race.firstSpeed),
      loser: racesOf(logOf(kindOf(view), tier, view.dex.gen, [`|-status|p2a: Foe|${id}`], kills)).map(race => race.secondSpeed),
    }));
    expect(read.map(entry => [entry.id, entry.winner, entry.loser])).toEqual(ids.map(id => [id, [id === 'par' ? [{ status: 'par' }] : undefined], [id === 'par' ? [{ status: 'par' }] : undefined]]));
  });
});

describe.each(CASES)('the parser records the lowerer a mover stood under, as the simulator\'s Speed holds it: Gen %i %s', (gen, kind) => {
  const tier = tierOf(gen, kind);
  const first = ['|move|p1a: Own|Seismic Toss|p2a: Foe', '|-damage|p2a: Foe|50/100', '|move|p2a: Foe|Tackle|p1a: Own', '|-damage|p1a: Own|60/100'];
  const kill = ['|move|p1a: Own|Seismic Toss|p2a: Foe', '|-damage|p2a: Foe|0 fnt', '|faint|p2a: Foe'];
  const pair = (extra: object = {}) => ({ firstSide: 'p1', firstSpecies: FAST, secondSide: 'p2', secondSpecies: SLOW, turn: 1, ...extra });
  const races = (setup: string[], turn: string[]) => racesOf(logOf(kind, tier, gen, setup, turn));
  const ONE = gen === 1;

  test('a winner paralysed or at a negative stage at the turn\'s start keeps its race with the lowerer recorded', () => {
    expect(races(['|-status|p1a: Own|par'], first)).toEqual([pair(ONE ? {} : { firstSpeed: [{ status: 'par' }] })]);
    expect(races(['|-unboost|p1a: Own|spe|1'], first)).toEqual([pair(ONE ? {} : { firstSpeed: [{ stage: -1 }] })]);
    expect(races(['|-status|p1a: Own|par', '|-unboost|p1a: Own|spe|2'], first)).toEqual([pair(ONE ? {} : { firstSpeed: [{ stage: -2, status: 'par' }] })]);
  });

  test('a loser paralysed or at a negative stage at the turn\'s start keeps its race with the lowerer recorded; Generation 1 drops it', () => {
    expect(races(['|-status|p2a: Foe|par'], first)).toEqual(ONE ? [] : [pair({ secondSpeed: [{ status: 'par' }] })]);
    expect(races(['|-unboost|p2a: Foe|spe|1'], first)).toEqual(ONE ? [] : [pair({ secondSpeed: [{ stage: -1 }] })]);
    expect(races(['|-status|p2a: Foe|par', '|-unboost|p2a: Foe|spe|1'], first)).toEqual(ONE ? [] : [pair({ secondSpeed: [{ stage: -1, status: 'par' }] })]);
  });

  test('a loser lowered after the winner acted keeps its race with no effect; Generation 1 drops it', () => {
    const after = (line: string) => races([], [first[0], first[1], line, ...first.slice(2)]);
    expect(after('|-status|p2a: Foe|par')).toEqual(ONE ? [] : [pair()]);
    expect(after('|-unboost|p2a: Foe|spe|1')).toEqual(ONE ? [] : [pair()]);
  });

  test('a knock-out on a lowered victim records the victim\'s lowerer; Generation 1 drops it', () => {
    expect(races(['|-status|p2a: Foe|par'], kill)).toEqual(ONE ? [] : [pair({ knockOut: true, secondSpeed: [{ status: 'par' }] })]);
    expect(races(['|-unboost|p2a: Foe|spe|1'], kill)).toEqual(ONE ? [] : [pair({ knockOut: true, secondSpeed: [{ stage: -1 }] })]);
  });

  test.runIf(kind === 'doubles')('a lowerer that lands between the turn\'s start and the winner\'s action is a second entry up to Generation 7 and the only one from Generation 8 on', () => {
    const turn = ['|move|p1b: Par|Icy Wind|p2a: Foe', '|-unboost|p2a: Foe|spe|1', ...first];
    const winner = races(['|-status|p2a: Foe|par'], turn).find(race => race.firstSpecies === FAST && race.secondSpecies === SLOW && race.firstSide === 'p1');
    const lowered = { stage: -1, status: 'par' };
    expect(winner?.secondSpeed).toEqual(gen >= 8 ? [lowered] : [{ status: 'par' }, lowered]);
  });
});

describe.each([['singles'], ['doubles']] as [Kind][])('the 2128483138 scene: a lowerer that lands after the winner acted leaves the race standing: %s', kind => {
  test('Bleakwind Storm slows Rillaboom after Tornadus moved: Tornadus beats Rillaboom with no effect entry', () => {
    const log = [
      '|player|p1|Alice|', '|player|p2|Bob|', `|teamsize|p1|${kind === 'singles' ? 1 : 2}`, `|teamsize|p2|${kind === 'singles' ? 1 : 2}`,
      '|gen|9', `|gametype|${kind}`, `|tier|${tierOf(9, kind)}`, '|start',
      '|switch|p1a: Torn|Tornadus|100/100', ...(kind === 'doubles' ? ['|switch|p1b: Urs|Urshifu-Rapid-Strike|100/100'] : []),
      '|switch|p2a: Rill|Rillaboom|100/100', ...(kind === 'doubles' ? ['|switch|p2b: Ama|Amoonguss|100/100'] : []),
      '|turn|1', '|move|p1a: Torn|Bleakwind Storm|p2a: Rill', '|-damage|p2a: Rill|60/100', '|-unboost|p2a: Rill|spe|1',
      '|move|p2a: Rill|Wood Hammer|p1a: Torn', '|-damage|p1a: Torn|40/100', '|turn|2',
    ].join('\n');
    expect(racesOf(log)).toEqual([{ firstSide: 'p1', firstSpecies: 'Tornadus', secondSide: 'p2', secondSpecies: 'Rillaboom', turn: 1 }]);
  });
});

describe.each(RULE_VIEWS.filter(view => view.doubles && [7, 8, 9].includes(view.dex.gen)))('a partner that slows the loser before the winner acts: Generation 7 sorts once, Generation 8 on sorts again: $name', view => {
  test('the simulator moves the slowed Pokémon late from Generation 8 on, and the race reads the Speeds of that sort', () => {
    const plan: Plan = {
      view, p1: [{ species: SLOW, moves: ['splash'] }, { species: 'Dugtrio', moves: ['icywind', 'splash'] }], p2: seats(view, { species: FAST, moves: ['splash'] }),
      turns: [{ p1: 'move splash, move icywind', p2: 'move splash, move splash' }],
    };
    const run = runPlan(plan);
    const order = run.turns[0].movers.map(mover => mover.key);
    const slowedLate = order.indexOf(`p1:${SLOW}`) < order.indexOf(`p2:${FAST}`);
    expect(slowedLate).toBe(view.dex.gen >= 8);
    expect(run.problems).toEqual([]);
    const pairRace = racesOf(run.log).find(race => race.firstSpecies === (slowedLate ? SLOW : FAST) && race.secondSpecies === (slowedLate ? FAST : SLOW));
    expect(slowedLate ? pairRace?.secondSpeed : pairRace?.firstSpeed).toEqual(slowedLate ? [{ stage: -1 }] : [{}, { stage: -1 }]);
  });
});

describe.each(CASES.filter(([gen]) => gen >= 4))('the parser reads a lowered mover under Trick Room on the room\'s action Speed: Gen %i %s', (gen, kind) => {
  const ROOM = '|-fieldstart|move: Trick Room';
  const first = ['|move|p1a: Own|Seismic Toss|p2a: Foe', '|-damage|p2a: Foe|50/100', '|move|p2a: Foe|Tackle|p1a: Own', '|-damage|p1a: Own|60/100'];
  const kill = ['|move|p1a: Own|Seismic Toss|p2a: Foe', '|-damage|p2a: Foe|0 fnt', '|faint|p2a: Foe'];
  const pair = (extra: object = {}) => ({ firstSide: 'p1', firstSpecies: FAST, secondSide: 'p2', secondSpecies: SLOW, turn: 1, ...extra });
  const races = (setup: string[], turn: string[]) => racesOf(logOf(kind, tierOf(gen, kind), gen, setup, turn));

  test('a lowered first mover keeps its race with the lowerer recorded, a lowered loser records it, with the room or without', () => {
    expect(races([ROOM, '|-status|p1a: Own|par'], first)).toEqual([pair({ trickRoom: true, firstSpeed: [{ status: 'par' }] })]);
    expect(races([ROOM, '|-unboost|p1a: Own|spe|1'], first)).toEqual([pair({ trickRoom: true, firstSpeed: [{ stage: -1 }] })]);
    expect(races([ROOM, '|-status|p2a: Foe|par'], first)).toEqual([pair({ trickRoom: true, secondSpeed: [{ status: 'par' }] })]);
    expect(races([ROOM, '|-unboost|p2a: Foe|spe|1'], first)).toEqual([pair({ trickRoom: true, secondSpeed: [{ stage: -1 }] })]);
    expect(races([ROOM, '|-status|p2a: Foe|par'], kill)).toEqual([pair({ trickRoom: true, knockOut: true, secondSpeed: [{ status: 'par' }] })]);
    expect(races(['|-status|p1a: Own|par'], first)).toEqual([pair({ firstSpeed: [{ status: 'par' }] })]);
    expect(races(['|-status|p2a: Foe|par'], first)).toEqual([pair({ secondSpeed: [{ status: 'par' }] })]);
  });
});

interface Between { id: string; by: string; at?: ' -1' | ' 1'; ability?: string; item?: string; holder?: string; runner?: number; dropped?: 'winner' | 'both' }

const BETWEEN: Between[] = [
  { id: 'tailwind', by: 'tailwind' },
  { id: 'protosynthesis', by: 'sunnyday', holder: 'Walking Wake', ability: 'Protosynthesis' },
  { id: 'quarkdrive', by: 'electricterrain', holder: 'Iron Bundle', ability: 'Quark Drive' },
  { id: 'slowstart', by: 'worryseed', at: ' -1', holder: 'Regigigas', ability: 'Slow Start', runner: 200 },
  { id: 'stage', by: 'thundershock', at: ' -1', holder: 'Electivire', ability: 'Motor Drive' },
  { id: 'stage', by: 'icywind' },
  { id: 'par', by: 'thunderwave', at: ' 1' },
  { id: 'chlorophyll', by: 'sunnyday', holder: 'Venusaur', ability: 'Chlorophyll', dropped: 'winner' },
  { id: 'swiftswim', by: 'raindance', holder: 'Kingdra', ability: 'Swift Swim', dropped: 'winner' },
  { id: 'sandrush', by: 'sandstorm', holder: 'Excadrill', ability: 'Sand Rush', dropped: 'winner' },
  { id: 'slushrush', by: 'hail', holder: 'Beartic', ability: 'Slush Rush', dropped: 'winner' },
  { id: 'surgesurfer', by: 'electricterrain', holder: 'Raichu-Alola', ability: 'Surge Surfer', dropped: 'winner' },
  { id: 'unburden', by: 'knockoff', at: ' -1', holder: 'Hitmonlee', ability: 'Unburden', item: 'Leftovers', dropped: 'winner' },
  { id: 'quickfeet', by: 'willowisp', at: ' -1', holder: 'Jolteon', ability: 'Quick Feet', dropped: 'winner' },
  { id: 'choicescarf', by: 'trick', at: ' -1', dropped: 'both' },
];
const NOT_BETWEEN: Record<string, string> = {
  grasspledge: 'a row of its own', ironball: 'hidden item', machobrace: 'hidden item', poweranklet: 'hidden item', powerband: 'hidden item',
  powerbelt: 'hidden item', powerbracer: 'hidden item', powerlens: 'hidden item', powerweight: 'hidden item', quickpowder: 'hidden item',
};
const REGULATION_B: SimView = { name: 'Champions Regulation M-B doubles', format: 'gen9championsregmbdoublescustomgame', doubles: true, dex: Dex.mod('championsregmb') };
const SORT_VIEWS = [...RULE_VIEWS.filter(view => view.doubles), REGULATION_B];
const speedHandlers = (dex: RulesDex): string[] => [
  ...dex.abilities.all(), ...dex.items.all(), ...dex.moves.all(), ...Object.keys(dex.data.Conditions).map(id => dex.conditions.get(id)),
].filter(entry => {
  const own = entry as unknown as { onModifySpe?: unknown; condition?: { onModifySpe?: unknown }; gen?: number };
  return !!(own.onModifySpe ?? own.condition?.onModifySpe) && (own.gen ?? 0) <= dex.gen;
}).map(entry => entry.id);
const OWN_SPEED = { partner: 300, runner: 100, foe: 130, last: 10 };

interface Sorted { order: string[]; start: Map<string, number>; at: Map<string, Map<string, number>>; races: SpeedOrderObservation[] }

function sortedTurn(view: SimView, p1: PokemonSet[], p2: PokemonSet[], speeds: number[], choices: [string, string]): Sorted {
  const battle = battleIn(view, p1, p2);
  battle.getAllActive().forEach((pokemon, index) => {
    for (const stat of ['atk', 'def', 'spa', 'spd'] as const) pokemon.storedStats[stat] = 50;
    pokemon.storedStats.spe = speeds[index];
  });
  const key = (pokemon: Pokemon) => `${pokemon.side.id}:${pokemon.species.name}`;
  const actionSpeeds = () => new Map(battle.getAllActive().map(pokemon => [key(pokemon), pokemon.getActionSpeed()] as const));
  const run: Sorted = { order: [], start: actionSpeeds(), at: new Map(), races: [] };
  battle.onEvent('BeforeMove', battle.format, ((pokemon: Pokemon) => {
    run.order.push(key(pokemon));
    run.at.set(key(pokemon), actionSpeeds());
  }) as never);
  battle.makeChoices(...choices);
  run.races = racesOf(spectatorLog(battle));
  return run;
}

function misread(view: SimView, run: Sorted, stats: Record<string, number>): string[] {
  const speed = (key: string, effects: RaceSpeedEffects[] | undefined, pick: 'max' | 'min') => raceSpeed(asDex(view), stats[key], false, effects, pick);
  return run.races.flatMap(race => {
    const movers = [[`${race.firstSide}:${race.firstSpecies}`, race.firstSpeed, 'max'], [`${race.secondSide}:${race.secondSpecies}`, race.secondSpeed, 'min']] as const;
    const at = run.at.get(movers[0][0])!;
    return movers.flatMap(([key, effects, pick]) => {
      const held = view.dex.gen >= 8
        ? speed(key, effects, 'max') === at.get(key) && speed(key, effects, 'min') === at.get(key)
        : (pick === 'max' ? speed(key, effects, pick) >= run.start.get(key)! : speed(key, effects, pick) <= run.start.get(key)!);
      return held ? [] : [`${describeRace(race)}: ${key} raced at ${at.get(key)}`];
    });
  });
}

describe.each(SORT_VIEWS)('a Speed effect that starts or ends between two moves of a turn: $name', view => {
  const again = view.dex.gen >= 8;
  const rows = BETWEEN.filter(row => known(view, 'moves', row.by) && (!row.ability || (known(view, 'abilities', row.ability) && view.dex.species.get(row.holder!).gen <= view.dex.gen)));

  test.each(rows.map(row => [`${row.id} by ${row.by}`, row] as const))('%s: the simulator sorts it in from Generation 8 on, and the race reads the Speeds of that sort', (_title, row) => {
    const { holder = 'Smeargle', runner: speed = OWN_SPEED.runner } = row;
    const run = sortedTurn(view,
      [mon(holder, ['splash'], { ability: row.ability ?? 'No Ability', item: row.item ?? '' }), mon('Blissey', [row.by], { item: row.by === 'trick' ? 'Choice Scarf' : '' })],
      [mon('Snorlax', ['splash']), mon('Shuckle', ['splash'])],
      [speed, OWN_SPEED.partner, OWN_SPEED.foe, OWN_SPEED.last], [`move splash, move ${row.by}${row.at ?? ''}`, 'move splash, move splash']);
    const [runner, foe] = [`p1:${holder}`, 'p2:Snorlax'];
    expect(run.at.get(run.order[1])).not.toEqual(run.start);
    expect(run.order).toEqual(['p1:Blissey', ...(again ? [runner, foe] : [foe, runner]), 'p2:Shuckle']);
    expect(misread(view, run, { [runner]: speed, [foe]: OWN_SPEED.foe, 'p1:Blissey': OWN_SPEED.partner, 'p2:Shuckle': OWN_SPEED.last })).toEqual([]);
    const pair = run.races.filter(race => race.firstSide !== race.secondSide && [race.firstSpecies, race.secondSpecies].sort().join() === [holder, 'Snorlax'].sort().join());
    expect(pair).toHaveLength(row.dropped === 'both' || (again && row.dropped) ? 0 : 1);
  });

  test.runIf(known(view, 'moves', 'Grass Pledge'))('the swamp of two pledges slows the foe that still has to move', () => {
    const run = sortedTurn(view, [mon('Smeargle', ['grasspledge']), mon('Blissey', ['waterpledge'])], [mon('Snorlax', ['splash']), mon('Shuckle', ['splash'])],
      [299, OWN_SPEED.partner, OWN_SPEED.foe, OWN_SPEED.last], ['move grasspledge 2, move waterpledge 2', 'move splash, move splash']);
    expect(run.at.get('p2:Snorlax')!.get('p2:Snorlax')).toBeLessThan(run.start.get('p2:Snorlax')!);
    expect(misread(view, run, { 'p1:Smeargle': 299, 'p2:Snorlax': OWN_SPEED.foe, 'p1:Blissey': OWN_SPEED.partner, 'p2:Shuckle': OWN_SPEED.last })).toEqual([]);
  });
});

test('every Speed handler of every Dex has a row between two moves or a reason', () => {
  const ids = new Set(SORT_VIEWS.flatMap(view => speedHandlers(asDex(view))));
  expect([...ids].filter(id => !NOT_BETWEEN[id] && !BETWEEN.some(row => row.id === id)).sort()).toEqual([]);
});
