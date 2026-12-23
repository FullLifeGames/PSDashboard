import { describe, expect, test } from 'vitest';
import type { Battle, PokemonSet } from '@pkmn/sim';
import { formatRules, rulesDex } from '@fulllifegames/replay-core';
import { getMainChoice, parseTurnBlocks } from '../src/branch/protocol-choices';
import { isRelayedMoveLine, moveLineSource } from '../src/branch/relayed-move';
import { loadSimMods } from '../src/forward/sim-mods';
import { parsePlayedActions, parsePlayedActionsDoubles, type PlayedTurn } from '../src/played';
import { CHAMPIONS, mon, RULES, stableLog, sweepSelection, type Mode, type Rules } from './dice-fixtures';
import { dexOfRules, SWEEP_CASES, type DexMove } from './dice-sweep-support';
import { battleOf } from './power-oracle';

// `|move|` lines with `|[from] <effect>` are no click: Magic Bounce, Dancer, Magic Coat, Snatch relay another move.
// A lock continuation (`lockedmove`) and a move run early under its own click (Pursuit) are the body's click.
await loadSimMods('gen9championsou');

const DEX = rulesDex(9);

describe('the rule on written lines', () => {
  const line = (from: string, move = 'Taunt') => `|move|p2b: Hatterene|${move}|p1a: markiplier|${from}`;

  test('an Ability is another effect\'s line, with or without the prefix and the space', () => {
    for (const from of ['[from] ability: Magic Bounce', '[from]ability: Magic Bounce', '[from] Magic Bounce', '[from]Magic Bounce', '[from] ability: Dancer']) {
      expect(isRelayedMoveLine(line(from), DEX), from).toBe(true);
    }
    expect(isRelayedMoveLine(`${line('[from] ability: Magic Bounce')}|[still]`, DEX)).toBe(true);
  });

  test('the volatile of a move that relays another body\'s move is another effect\'s line', () => {
    for (const from of ['[from] Magic Coat', '[from]Snatch']) expect(isRelayedMoveLine(line(from), DEX), from).toBe(true);
  });

  test('a lock continuation, a move the body clicked, a bare move name and a line without a source are the body\'s own', () => {
    for (const from of ['[from] lockedmove', '[from]lockedmove', '[from] Pursuit', '[from] move: Pursuit', '[from] move: Round', '[from]move: Sleep Talk',
      '[from]Sleep Talk', '[from] move: Grass Pledge', '[from]Grass Pledge', '[from] item: Leppa Berry']) {
      expect(isRelayedMoveLine(line(from), DEX), from).toBe(false);
    }
    expect(isRelayedMoveLine('|move|p1a: Snorlax|Splash|p1a: Snorlax', DEX)).toBe(false);
    expect(moveLineSource('|move|p1a: Snorlax|Splash|p1a: Snorlax')).toBeUndefined();
    expect(moveLineSource(line('[from] ability: Dancer'))).toBe('ability: Dancer');
  });
});

// `|split|pN` writes each private line twice: the owner's line, then the spectator's.
const publicLines = (battle: Battle): string[] => {
  const out: string[] = [];
  for (let index = 0; index < battle.log.length; index++) {
    if (battle.log[index].startsWith('|split|')) index++; else out.push(battle.log[index]);
  }
  return out;
};

interface Clicks { p1: string; p2: string }
interface Scene { rules: Rules; mode: Mode; p1: PokemonSet[]; p2: PokemonSet[]; turns: Clicks[] }

const build = ({ rules, mode, p1, p2 }: Scene): Battle => battleOf(mode === 'singles' ? rules.singles : rules.doubles!, p1, p2);

function play(battle: Battle, clicks: Clicks): void {
  if (!battle.choose('p1', clicks.p1) || !battle.choose('p2', clicks.p2)) throw new Error(`refused "${clicks.p1}" / "${clicks.p2}"`);
}

interface Played { events: string[]; choice: string; accepted: boolean; same: boolean; relayed: string[]; kept: string[]; parsed: PlayedTurn }

const playedOf = (rules: Rules, mode: Mode, events: string[]): PlayedTurn => {
  const game = formatRules(mode === 'singles' ? rules.singles : rules.doubles!);
  return mode === 'singles' ? parsePlayedActions(events, game) : parsePlayedActionsDoubles(events, game);
};

const holderAction = (played: PlayedTurn) => (played.p2Slots ? played.p2Slots[0] : played.p2);

// The holder's click is known: its action is that move or nothing, and a move line of its own must be read.
function expectOwnClick(result: Played, dex: ReturnType<typeof dexOfRules>, clicked: string, where: string): void {
  // A click whose move is disabled by then (Gravity on Splash) is Struggle to the simulator.
  const name = result.events.some(entry => entry.startsWith('|-activate|p2a') && entry.includes('|move: Struggle')) ? 'Struggle' : dex.moves.get(clicked).name;
  const action = holderAction(result.parsed);
  const seen = `${where}: ${result.events.filter(entry => entry.includes('p2a')).join(' ; ')}`;
  expect(action?.name ?? name, seen).toBe(name);
  if (result.events.some(entry => entry.startsWith('|move|p2a') && entry.split('|')[3] === name && !moveLineSource(entry))) expect(action?.name, seen).toBe(name);
}

function roundTrip(scene: Scene): Played | null {
  const dex = dexOfRules(scene.rules);
  const original = build(scene);
  if (!scene.turns.every(clicks => original.choose('p1', clicks.p1) && original.choose('p2', clicks.p2))) return null;
  const last = scene.turns.length;
  const events = parseTurnBlocks(publicLines(original).join('\n')).turns.find(turn => turn.turn === last)!.preUpkeep;
  const board = build(scene);
  scene.turns.slice(0, -1).forEach(clicks => play(board, clicks));
  const choice = getMainChoice(events, 'p2', board as never);
  const accepted = board.choose('p2', choice) && board.choose('p1', scene.turns[last - 1].p1);
  const sourced = events.filter(entry => entry.startsWith('|move|p2') && moveLineSource(entry));
  return {
    events, choice, accepted, same: accepted && stableLog(board) === stableLog(original), parsed: playedOf(scene.rules, scene.mode, events),
    relayed: sourced.filter(entry => isRelayedMoveLine(entry, dex)).map(entry => moveLineSource(entry)!),
    kept: sourced.filter(entry => !isRelayedMoveLine(entry, dex)).map(entry => moveLineSource(entry)!),
  };
}

const holderOf = (rules: Rules, moves: string[], ability?: string): PokemonSet => ({
  ...mon(rules, { species: 'Snorlax', moves, gender: 'M' }), ...(ability && rules.generation >= 3 ? { ability } : {}),
});

function scene(rules: Rules, mode: Mode, probe: string[], holder: PokemonSet, turns: Clicks[]): Scene {
  const body = (species: string, moves: string[]) => mon(rules, { species, moves, gender: 'M' });
  const p1 = mode === 'singles'
    ? [body('Pikachu', probe), body('Blissey', ['splash'])]
    : [body('Pikachu', probe), body('Blissey', ['splash']), body('Chansey', ['splash'])];
  const p2 = mode === 'singles' ? [holder] : [holder, body('Vaporeon', ['splash'])];
  return { rules, mode, p1, p2, turns };
}

const AIMED = new Set(['normal', 'any', 'adjacentFoe']);
const clickOf = (mode: Mode, aimed: boolean): string => (mode === 'singles' ? 'move 1' : `move 1${aimed ? ' 1' : ''}, move 1`);
const holderClick = (mode: Mode, aimed = false): string => (mode === 'singles' ? 'move 1' : `move 1${aimed ? ' 1' : ''}, move 1`);
const switchClick = (mode: Mode): string => (mode === 'singles' ? 'switch 2' : 'switch 3, move 1');

describe('the four mechanisms on the simulator, singles and doubles', () => {
  const rules = RULES[8];
  const taunt = (mode: Mode): Clicks => ({ p1: clickOf(mode, true), p2: holderClick(mode) });

  for (const mode of ['singles', 'doubles'] as const) {
    test(`${mode}: Magic Bounce sends Taunt back; the holder's own click is its own move`, () => {
      const result = roundTrip(scene(rules, mode, ['taunt'], holderOf(rules, ['splash'], 'Magic Bounce'), [taunt(mode)]))!;
      expect(result.relayed).toEqual(['ability: Magic Bounce']);
      expect(result.events.some(entry => entry.includes('|Taunt|') && entry.includes('[from] ability: Magic Bounce'))).toBe(true);
      expect(result.choice.startsWith('move 1')).toBe(true);
      expect(result.same, result.choice).toBe(true);
    });

    test(`${mode}: Dancer copies Dragon Dance; the holder's own click is its own move`, () => {
      const result = roundTrip(scene(rules, mode, ['dragondance'], holderOf(rules, ['splash'], 'Dancer'), [{ p1: clickOf(mode, false), p2: holderClick(mode) }]))!;
      expect(result.relayed).toEqual(['ability: Dancer']);
      expect(result.same, result.choice).toBe(true);
    });

    test(`${mode}: Magic Coat sends Taunt back`, () => {
      const result = roundTrip(scene(rules, mode, ['taunt'], holderOf(rules, ['magiccoat', 'splash']), [taunt(mode)]))!;
      expect(result.relayed).toEqual(['Magic Coat']);
      expect(result.same, result.choice).toBe(true);
    });

    test(`${mode}: Snatch takes Dragon Dance`, () => {
      const result = roundTrip(scene(rules, mode, ['dragondance'], holderOf(rules, ['snatch', 'splash']), [{ p1: clickOf(mode, false), p2: holderClick(mode) }]))!;
      expect(result.relayed).toEqual(['Snatch']);
      expect(result.same, result.choice).toBe(true);
    });
  }
});

// A miss ends a move before Magic Coat or Snatch, so only moves that never miss are asked.
const firstOf = (rules: Rules, keep: (move: DexMove) => boolean, count = 1): DexMove[] => {
  const dex = dexOfRules(rules);
  return dex.moves.all().filter(move => move.exists && !move.isZ && !move.isMax && move.gen <= dex.gen && move.accuracy === true
    && (move.isNonstandard === null || move.isNonstandard === undefined || move.isNonstandard === 'Past') && keep(move)).slice(0, count);
};

const locksUser = (rules: Rules, move: DexMove): boolean => {
  const dex = dexOfRules(rules);
  const volatile = move.volatileStatus ?? move.self?.volatileStatus;
  return !!move.flags.charge || (!!volatile && 'onLockMove' in dex.conditions.get(volatile));
};

const handlerSource = (entry: object): string =>
  Object.values(entry).filter((value): value is () => unknown => typeof value === 'function').map(String).join('\n');
const dispatches = (entry: object | undefined): boolean => !!entry && /useMove\(|runMove\(|useMoveInner\(/.test(handlerSource(entry));

describe('the sweep: every Dex ability and move that can write a move line for a body', () => {
  for (const { rules, mode, name } of SWEEP_CASES) {
    test(name, () => {
      const dex = dexOfRules(rules);
      const clicks = (aimed: boolean): Clicks => ({ p1: clickOf(mode, aimed), p2: holderClick(mode) });
      const probes: { label: string; p1: string[]; click: Clicks }[] = [
        ...firstOf(rules, move => move.category === 'Status' && !!move.flags.reflectable && AIMED.has(move.target), 3)
          .map(move => ({ label: `reflect ${move.id}`, p1: [move.id], click: clicks(true) })),
        ...firstOf(rules, move => !!move.flags.dance && move.target === 'self' && !move.selfdestruct)
          .map(move => ({ label: `dance ${move.id}`, p1: [move.id], click: clicks(false) })),
        ...firstOf(rules, move => !!move.flags.snatch && move.target === 'self' && move.category === 'Status' && !!move.boosts, 2)
          .map(move => ({ label: `snatch ${move.id}`, p1: [move.id], click: clicks(false) })),
        { label: 'switch', p1: ['splash'], click: { p1: switchClick(mode), p2: holderClick(mode) } },
      ];
      const seen = { relayed: new Set<string>(), kept: new Set<string>() };
      const check = (label: string, holder: PokemonSet, probe: typeof probes[number]) => {
        const result = roundTrip(scene(rules, mode, probe.p1, holder, [probe.click]));
        if (!result) return;
        expect(result.same, `${name} ${label} vs ${probe.label}: "${result.choice}" for ${result.events.filter(entry => entry.startsWith('|move|p2')).join(' ; ')}`).toBe(true);
        expectOwnClick(result, dex, holder.moves[0], `${name} ${label} vs ${probe.label}`);
        result.relayed.forEach(source => seen.relayed.add(dex.abilities.get(source.replace(/^ability: /, '')).exists ? 'ability' : source));
        result.kept.forEach(source => seen.kept.add(source));
      };

      const abilities = rules.generation >= 3 ? dex.abilities.all().filter(ability => ability.exists && ability.gen <= dex.gen
        && (ability.isNonstandard === null || ability.isNonstandard === undefined || ability.isNonstandard === 'Past')) : [];
      const chosen = new Set(sweepSelection(abilities, 'moves').map(ability => ability.id));
      for (const ability of abilities) if (dispatches(ability)) chosen.add(ability.id);
      for (const id of ['magicbounce', 'dancer']) if (dex.abilities.get(id).exists) chosen.add(id);
      for (const ability of abilities.filter(entry => chosen.has(entry.id))) {
        for (const probe of probes) check(`ability ${ability.id}`, holderOf(rules, ['splash'], ability.name), probe);
      }

      const withCondition = dex.moves.all().filter(move => move.exists && !move.isZ && !move.isMax && move.gen <= dex.gen
        && (move.isNonstandard === null || move.isNonstandard === undefined || move.isNonstandard === 'Past') && !!move.condition);
      const picked = new Set(sweepSelection(withCondition, 'moves').map(move => move.id));
      for (const move of withCondition) if (dispatches(move.condition)) picked.add(move.id);
      for (const move of withCondition.filter(entry => picked.has(entry.id))) {
        for (const probe of probes) check(`move ${move.id}`, holderOf(rules, [move.id, 'splash']), { ...probe, click: { ...probe.click, p2: holderClick(mode, AIMED.has(move.target)) } });
      }

      const locking = dex.moves.all().filter(move => move.exists && !move.isZ && !move.isMax && move.gen <= dex.gen
        && (move.isNonstandard === null || move.isNonstandard === undefined || move.isNonstandard === 'Past') && locksUser(rules, move) && !move.flags.futuremove);
      const lockedIn = locking.filter(move => !move.flags.charge);
      for (const move of [...lockedIn, ...sweepSelection(locking.filter(move => !!move.flags.charge), 'moves')]) {
        const turn = { p1: clickOf(mode, false), p2: holderClick(mode, AIMED.has(move.target)) };
        const sceneOf = scene(rules, mode, ['splash'], holderOf(rules, [move.id, 'splash']), [turn, turn]);
        const result = roundTrip(sceneOf);
        if (!result) continue;
        expect(result.same, `${name} lock ${move.id}: "${result.choice}" for ${result.events.filter(entry => entry.startsWith('|move|p2')).join(' ; ')}`).toBe(true);
        expectOwnClick(result, dex, move.id, `${name} lock ${move.id}`);
        result.kept.forEach(source => seen.kept.add(source));
        result.relayed.forEach(source => seen.relayed.add(source));
      }

      if (rules.generation >= 3) expect([...seen.kept].some(source => /Pursuit$/.test(source)), `${name}: Pursuit's own line was played and kept, seen ${[...seen.relayed]} / ${[...seen.kept]}`).toBe(true);
      if (rules.generation >= 5) expect(seen.relayed.has('ability'), `${name}: an Ability line was played`).toBe(true);
      if (rules.generation >= 3) {
        expect(seen.relayed.has('Magic Coat'), `${name}: Magic Coat was played, seen ${[...seen.relayed]} / ${[...seen.kept]}`).toBe(true);
        expect(seen.relayed.has('Snatch'), `${name}: Snatch was played, seen ${[...seen.relayed]} / ${[...seen.kept]}`).toBe(true);
      }
      expect([...seen.relayed].filter(source => source !== 'ability' && source !== 'Magic Coat' && source !== 'Snatch'), `${name}: nothing else is skipped`).toEqual([]);
      if (rules.generation >= 3) expect(seen.kept.has('lockedmove'), `${name}: a lock continuation was played and kept, seen ${[...seen.relayed]} / ${[...seen.kept]}`).toBe(lockedIn.length > 0);
    }, 300_000);
  }
});

// A dance copy is a whole move to the simulator, so what stops a move stops the copy with a `|cant|` line of its own.
describe('a copy that is stopped is no click', () => {
  const dancer = (rules: Rules, moves: string[]) => holderOf(rules, moves, 'Dancer');
  const turns = (mode: Mode, aimedOwn: boolean): Clicks[] => [
    { p1: clickOf(mode, true), p2: holderClick(mode, aimedOwn) },
    { p1: mode === 'singles' ? 'move 2' : 'move 2, move 1', p2: holderClick(mode, aimedOwn) },
  ];

  for (const mode of ['singles', 'doubles'] as const) {
    const rules = RULES[8];

    test(`${mode}: Taunt stops the copy of Swords Dance; the own Pound is the action`, () => {
      const result = roundTrip(scene(rules, mode, ['taunt', 'swordsdance'], dancer(rules, ['pound', 'swordsdance']), turns(mode, true)))!;
      expect(result.events.filter(entry => entry.startsWith('|cant|p2a'))).toEqual(['|cant|p2a: Snorlax|move: Taunt|Swords Dance']);
      expect(holderAction(result.parsed)).toMatchObject({ kind: 'move', name: 'Pound' });
      expect(result.parsed.prevented).toBeUndefined();
      expect(result.parsed.held).toBeUndefined();
      expect(result.same, result.choice).toBe(true);
    });

    test(`${mode}: after a copy that ran, the own cant settles the slot`, () => {
      const result = roundTrip(scene(rules, mode, ['revelationdance'], dancer(rules, ['focuspunch']), [{ p1: clickOf(mode, true), p2: holderClick(mode, true) }]))!;
      expect(result.relayed).toEqual(['ability: Dancer']);
      expect(result.events.filter(entry => entry.startsWith('|cant|p2a'))).toHaveLength(1);
      expect(result.parsed.held?.p2?.[0]?.named).toBe('Focus Punch');
      expect(result.same, result.choice).toBe(true);
    });
  }

  test('singles: a sleeping Dancer: the own cant settles the slot after the copy\'s', () => {
    const result = roundTrip(scene(RULES[8], 'singles', ['spore', 'swordsdance'], dancer(RULES[8], ['pound']), turns('singles', false)))!;
    expect(result.events.filter(entry => entry.startsWith('|cant|p2a'))).toEqual(['|cant|p2a: Snorlax|slp', '|cant|p2a: Snorlax|slp']);
    expect(result.parsed).toMatchObject({ p2: null, prevented: { p2: 'slp' } });
    expect(result.same, result.choice).toBe(true);
  });

  // The rebuild gives a sleeping body a stand-in move from its place among the actions around its own `|cant|`.
  test('doubles: a sleeping Dancer whose own cant ends the turn keeps its place behind the foes', () => {
    const rules = RULES[8];
    const played = scene(rules, 'doubles', ['spore'], dancer(rules, ['pound', 'circlethrow']), [{ p1: 'move 1 1, move 1', p2: 'move 2 1, move 1' }]);
    played.p1[0] = mon(rules, { species: 'Dragapult', moves: ['spore'], gender: 'M' });
    played.p1[1] = mon(rules, { species: 'Jolteon', moves: ['swordsdance'] });
    played.p2[1] = mon(rules, { species: 'Vaporeon', moves: ['shelltrap'], gender: 'M' });
    const result = roundTrip(played)!;
    expect(result.events.filter(entry => entry.startsWith('|cant|p2a'))).toHaveLength(2);
    expect(result.same, `${result.choice}: ${result.events.join(' ; ')}`).toBe(true);
  });

  test('doubles: Taunt before the dance stops the copy and the own Splash: the own cant settles the slot', () => {
    const rules = RULES[8];
    const played = scene(rules, 'doubles', ['taunt'], dancer(rules, ['splash', 'swordsdance']), [{ p1: 'move 1 1, move 1', p2: 'move 1, move 1' }]);
    played.p1[1] = mon(rules, { species: 'Blissey', moves: ['swordsdance'] });
    const result = roundTrip(played)!;
    expect(result.events.filter(entry => entry.startsWith('|cant|p2a'))).toHaveLength(2);
    expect(result.parsed.held?.p2?.[0]?.named).toBe('Splash');
    expect(result.same, result.choice).toBe(true);
  });

  for (const rules of [RULES[8], CHAMPIONS]) {
    test(`${rules.name} singles: a bounced Stealth Rock before the own Pound`, () => {
      const result = roundTrip(scene(rules, 'singles', ['stealthrock'], holderOf(rules, ['pound'], 'Magic Bounce'), [{ p1: 'move 1', p2: 'move 1' }]))!;
      expect(result.relayed).toEqual(['ability: Magic Bounce']);
      expect(holderAction(result.parsed)).toMatchObject({ kind: 'move', name: 'Pound' });
    });
  }

  test('a bounced Parting Shot sends the holder out: the switch is no click', () => {
    const rules = RULES[8];
    const battle = battleOf(rules.singles, [mon(rules, { species: 'Pikachu', moves: ['partingshot'] }), mon(rules, { species: 'Blissey', moves: ['splash'] })],
      [holderOf(rules, ['pound'], 'Magic Bounce'), mon(rules, { species: 'Vaporeon', moves: ['splash'] })]);
    play(battle, { p1: 'move 1', p2: 'move 1' });
    expect(battle.choose('p2', 'switch 2')).toBe(true);
    const events = parseTurnBlocks(publicLines(battle).join('\n')).turns[0].preUpkeep;
    expect(playedOf(rules, 'singles', events)).toMatchObject({ p2: null, prevented: { p2: 'forced' } });
  });

  // Every Dex move whose condition can answer BeforeMove, played on a Dancer before a status and an attacking dance.
  const stops = (rules: Rules, move: DexMove): boolean => {
    const dex = dexOfRules(rules);
    const id = move.volatileStatus ?? move.status ?? move.pseudoWeather ?? move.secondary?.volatileStatus ?? move.id;
    const condition = dex.conditions.get(id);
    return ['onBeforeMove', 'onFoeBeforeMove'].some(handler => handler in condition);
  };

  for (const { rules, mode, name } of SWEEP_CASES.filter(entry => entry.rules.generation >= 7)) {
    test(`${name}: every move that can stop a move, before a dance`, () => {
      const dex = dexOfRules(rules);
      const stoppers = dex.moves.all().filter(move => move.exists && !move.isZ && !move.isMax && move.gen <= dex.gen
        && (move.isNonstandard === null || move.isNonstandard === undefined || move.isNonstandard === 'Past') && stops(rules, move));
      let copiesStopped = 0;
      for (const stopper of stoppers) {
        for (const dance of ['swordsdance', 'revelationdance']) {
          for (const own of ['pound', 'splash']) {
            const aimed = own === 'pound';
            const click = turns(mode, aimed);
            click[0].p1 = clickOf(mode, AIMED.has(stopper.target));
            const result = roundTrip(scene(rules, mode, [stopper.id, dance], dancer(rules, [own]), click));
            if (!result) continue;
            const where = `${name} ${stopper.id} before ${dance}, own ${own}`;
            expectOwnClick(result, dex, own, where);
            expect(result.same, `${where}: "${result.choice}" for ${result.events.join(' ; ')}`).toBe(true);
            const copyAt = result.events.findIndex(entry => entry.startsWith('|-activate|p2a: Snorlax|ability: Dancer'));
            const next = result.events.slice(copyAt + 1).find(entry => /^\|(move|cant)\|p2a/.test(entry));
            if (copyAt >= 0 && next?.startsWith('|cant|')) copiesStopped++;
          }
        }
      }
      expect(copiesStopped, `${name}: copies were stopped`).toBeGreaterThan(0);
    }, 300_000);
  }
});
