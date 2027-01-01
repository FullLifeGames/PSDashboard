import { describe, expect, test } from 'vitest';
import type { Battle, Dex, Pokemon, PokemonSet } from '@pkmn/sim';
import { createMatchupCache, evaluatePosition } from '../src/eval-function';
import { lastPairRace, lastPairValue } from '../src/score/last-pair';
import { matchupTerms } from '../src/score/matchup';
import { unansweredMons } from '../src/score/unanswered';
import { ALL_VIEWS, battleIn, known, mon, type SimView } from './sim-views';

const everyBoard = process.env.DICE_SWEEPS === 'full';

interface Kind { name: string; moves: string[]; ability?: string; item?: string }

function kindsOf(dex: typeof Dex): Kind[] {
  const flagged = dex.moves.all().filter(move => move.exists && !move.isNonstandard && move.gen <= dex.gen && move.flags['heal'] && !move.isMax && !move.isZ);
  const heals = flagged.filter(move => !move.drain).map(move => ({ name: move.id, moves: [move.id] }));
  const drains = flagged.filter(move => move.drain && move.basePower >= 50).slice(0, 3).map(move => ({ name: move.id, moves: [move.id] }));
  return [
    ...heals, ...drains,
    ...(dex.gen >= 2 ? [{ name: 'Rest and Sleep Talk', moves: ['rest', 'sleeptalk'] }, { name: 'Leftovers', moves: [], item: 'Leftovers' }] : []),
    { name: 'Leech Seed', moves: ['leechseed'] },
    ...(dex.gen >= 4 ? [{ name: 'Poison Heal', moves: [], ability: 'Poison Heal' }] : []),
    ...(dex.gen >= 5 ? [{ name: 'Regenerator', moves: [], ability: 'Regenerator' }] : []),
  ];
}

const HEALERS: [string, string[]][] = [['Snorlax', ['bodyslam', 'earthquake']], ['Slowbro', ['surf', 'psychic']]];
const ATTACKERS: [string, string[]][] = [['Tauros', ['bodyslam', 'earthquake']], ['Kingler', ['crabhammer', 'bodyslam']], ['Snorlax', ['bodyslam', 'earthquake', 'rest']]];

interface Pairing { kind: Kind; ability: string; healer: [string, string[]]; attacker: [string, string[]]; bench: boolean }
interface Board { title: string; battle: Battle }

function pairingsOf(view: SimView): Pairing[] {
  const guards = everyBoard && view.dex.gen >= 4 ? ['No Ability', 'Unaware'] : ['No Ability'];
  return kindsOf(view.dex).flatMap((kind, index) => (kind.ability ? [kind.ability] : guards).flatMap(ability =>
    (everyBoard ? HEALERS : HEALERS.slice(0, 1)).flatMap(healer => (everyBoard ? ATTACKERS : [ATTACKERS[index % ATTACKERS.length]]).flatMap(attacker =>
      [false, true].map(bench => ({ kind, ability, healer, attacker, bench }))))));
}

function battleFor(view: SimView, { kind, ability, healer, attacker, bench }: Pairing): Battle {
  const others: PokemonSet[] = [...(view.doubles ? [mon('Magikarp', ['splash'])] : []), ...(bench ? [mon('Gengar', ['thunderbolt', 'hypnosis'])] : [])];
  const theirs = mon(healer[0], [...healer[1], ...kind.moves], { ability, item: kind.item ?? '' });
  const battle = battleIn(view, [mon(attacker[0], known(view, attacker[1])), ...others], [theirs, ...others]);
  const body = battle.sides[1].active[0]!;
  if (kind.name === 'Poison Heal') body.setStatus('tox', body, null, true);
  const partners = view.doubles ? battle.sides.map(side => side.active[1]!) : [];
  for (const partner of partners) {
    if (bench) partner.sethp(1);
    else partner.faint();
  }
  battle.resolveFaints();
  return battle;
}

const sharesOf = (view: SimView, bench: boolean): [number, number][] => {
  if (everyBoard && view.name === 'Gen 9') return [[1, 1], [0.5, 1], [1, 0.45], [0.25, 0.7]];
  return bench ? [[1, 1]] : [[0.6, 0.45]];
};

function* boardsOf(view: SimView): Generator<Board> {
  for (const pairing of pairingsOf(view)) {
    const battle = battleFor(view, pairing);
    const [mine, theirs] = battle.sides.map(side => side.active[0]!);
    for (const [mineHp, theirHp] of sharesOf(view, pairing.bench)) {
      mine.sethp(Math.round(mineHp * mine.maxhp));
      theirs.sethp(Math.round(theirHp * theirs.maxhp));
      yield { title: `${pairing.attacker[0]} (${mineHp} HP) into ${pairing.healer[0]} (${theirHp} HP, ${pairing.kind.name}, ${pairing.ability}${pairing.bench ? ', a bench' : ''})`, battle };
    }
  }
}

const sideOf = (sweep: { side: string } | undefined): number => (sweep ? (sweep.side === 'p1' ? 1 : -1) : 0);

function readingsOf(battle: Battle, ruleset: Ruleset): Record<string, number> {
  const cache = createMatchupCache(ruleset);
  const [race, profile] = [lastPairRace(battle, cache), unansweredMons(battle, cache)];
  return {
    ...matchupTerms(battle, cache), value: evaluatePosition(battle, cache),
    race: race ? lastPairValue(race) : 0, verdict: sideOf(profile.decided) || sideOf(profile.nearDecided),
  };
}

const STAGES = { atk: 0, def: 0, spa: 0, spd: 0 };
interface Weakness { name: string; terms: string[]; weaken: (mine: Pokemon, foe: Pokemon) => void }
const EVERY = ['matchup', 'coverage', 'race', 'verdict', 'value'];
const without = (...left: string[]) => EVERY.filter(term => !left.includes(term));
const ill = (status: string, terms: string[]): Weakness => ({ name: status, terms, weaken: (mine, foe) => { mine.setStatus(status, foe, null, true); } });
const lower = (stat: 'def' | 'spd'): Weakness => ({ name: `${stat} one stage down`, terms: without('verdict'), weaken: mine => { mine.boosts[stat] = -1; } });
const WEAKNESSES = [ill('brn', EVERY), ill('psn', without('verdict', 'coverage')), lower('def'), lower('spd')];

function risesOn({ title, battle }: Board, ruleset: Ruleset): string[] {
  const mine = battle.sides[0].active[0]!;
  const rises: string[] = [];
  const compare = (stronger: Record<string, number>, weaker: Record<string, number>, step: string, terms = EVERY) => {
    for (const term of terms) if (weaker[term] > stronger[term] + 1e-9) rises.push(`${title}, ${step}: ${term} ${stronger[term].toFixed(3)} to ${weaker[term].toFixed(3)}`);
  };
  const at = (stage: number, weaken?: Weakness['weaken']) => {
    Object.assign(mine.boosts, STAGES, { atk: stage });
    mine.status = '' as never;
    weaken?.(mine, battle.sides[1].active[0]!);
    return readingsOf(battle, ruleset);
  };
  let stronger = at(6);
  for (let stage = 5; stage >= -6; stage--) {
    const weaker = at(stage);
    compare(stronger, weaker, `Attack ${stage + 1} to ${stage}`);
    stronger = weaker;
  }
  for (const stage of [2, 0, -2]) {
    const healthy = at(stage);
    for (const { name, terms, weaken } of WEAKNESSES) compare(healthy, at(stage, weaken), `${name} at Attack ${stage}`, terms);
  }
  return rises;
}

type Ruleset = Parameters<typeof createMatchupCache>[0];
const ROWS: [string, SimView, Ruleset][] = ALL_VIEWS.flatMap(view => {
  const rules: Ruleset[] = /champions/.test(view.format) ? ['champions'] : view.doubles ? ['standard', 'vgc'] : ['standard'];
  return rules.map((ruleset): [string, SimView, Ruleset] => [ruleset === 'vgc' ? `${view.name}, VGC` : view.name, view, ruleset]);
});

describe('a weaker attacker never raises its own side against a body that heals', () => {
  test.each(ROWS)('%s: every heal of the Dex, Attack +6 to -6, a burn, a poison and a lowered defence', (_, view, ruleset) => {
    const rises: string[] = [];
    let boards = 0;
    for (const board of boardsOf(view)) {
      boards++;
      rises.push(...risesOn(board, ruleset));
    }
    expect(boards).toBeGreaterThan(5);
    expect(rises).toEqual([]);
  }, 900_000);
});
