import './champions-mod';
import { describe, expect, test } from 'vitest';
import { Dex, type Battle, type PokemonSet } from '@pkmn/sim';
import { battleOrigins, customGameOf, inferOpponentTeam, rulesDex, type RulesDex } from '../src/index';
import { battleIn, mon, type SimView } from './sim-views';

const REALMS: [string, RulesDex][] = [
  ['Generation 6', rulesDex(6)], ['Generation 7', rulesDex(7)], ['Champions', rulesDex(9, 'champions')], ['Champions Regulation M-B', rulesDex(9, 'championsregmb')],
];
const VIEWS = REALMS.flatMap(([name, dex]) => [false, true].map((doubles): SimView => ({ name: `${name} ${doubles ? 'doubles' : 'singles'}`, dex: dex as unknown as typeof Dex, doubles, format: customGameOf(dex, doubles) })))
  .filter(view => Dex.formats.get(view.format).exists);

interface Holder { origin: string; item: string; id: string }
const holders = (view: SimView): Holder[] => {
  const dex = view.dex as unknown as RulesDex;
  return dex.species.all().filter(forme => forme.exists && forme.requiredItem && forme.gen <= dex.gen && dex.items.get(forme.requiredItem).gen <= dex.gen).flatMap(forme => {
    const item = dex.items.get(forme.requiredItem);
    return item.megaStone || item.zMove ? battleOrigins(dex as never, forme as never).map(origin => ({ origin, item: item.name, id: item.id })) : [];
  });
};

const FOE = mon('Blissey', ['Splash']);
const PARTNER = mon('Chansey', ['Splash'], { name: 'Partner' });
const shownLog = (battle: Battle) => battle.log.filter((line, index) => !line.startsWith('|split|') && !battle.log[index - 1]?.startsWith('|split|')).join('\n');
const read = (battle: Battle, name = 'Subject') => inferOpponentTeam(shownLog(battle), 'p2').pokemon.find(entry => entry.nickname === name)!;

type Clicks = (request: { canMegaEvo?: boolean; canUltraBurst?: boolean }, turn: number) => string;

function playAndCountOffers(view: SimView, battle: Battle, turns: number, clicks: Clicks = () => 'move 1', partner: Clicks = () => 'move 1'): number {
  let offered = 0;
  for (let turn = 1; turn <= turns; turn++) {
    const request = battle.p2.active[0].getMoveRequestData();
    const click = clicks(request, turn);
    if ((request.canMegaEvo || request.canUltraBurst) && click === 'move 1') offered++;
    const own = view.doubles ? `${click}, ${partner(battle.p2.active[1].getMoveRequestData(), turn)}` : click;
    if (!battle.choose('p2', own) || !battle.choose('p1', view.doubles ? 'move 1, move 1' : 'move 1')) throw new Error(`${battle.p2.choice.error} ${battle.p1.choice.error}`);
  }
  return offered;
}
const start = (view: SimView, own: PokemonSet[]) => battleIn(view, view.doubles ? [FOE, PARTNER] : [FOE], own);
const subject = (holder: Holder, moves = ['Splash'], extra: Partial<PokemonSet> = {}) => mon(holder.origin, moves, { name: 'Subject', item: holder.item, ...extra });
const evolve = (request: { canUltraBurst?: boolean }) => `move 1 ${request.canUltraBurst ? 'ultra' : 'mega'}`;

describe.each(VIEWS)('$name', view => {
  const clicked = holders(view);
  const first = clicked[0];
  const team = (own: PokemonSet) => (view.doubles ? [own, PARTNER] : [own]);

  test('every item whose forme a click takes counts the turns the simulator offers it (never to a Zygarde that is not Complete)', () => {
    expect(clicked.length).toBeGreaterThan(40);
    const wrong: string[] = [];
    const refused = new Set<string>();
    for (const holder of clicked) {
      const battle = start(view, team(subject(holder)));
      let offered = 0;
      const counts = [1, 2].map(() => { offered += playAndCountOffers(view, battle, 1); return [offered, read(battle).idleStones?.[holder.id] ?? 0]; });
      if (counts.some(([turns, told]) => told !== turns)) wrong.push(`${holder.origin} @ ${holder.item}: ${JSON.stringify(counts)}`);
      if (offered < 2) refused.add(holder.origin);
    }
    expect(wrong).toEqual([]);
    expect([...refused].filter(origin => !origin.startsWith('Zygarde'))).toEqual([]);
  });

  test('a body that evolves on its third turn waited on two and shows its stone', () => {
    const battle = start(view, team(subject(first)));
    playAndCountOffers(view, battle, 3, (request, turn) => (turn === 3 ? evolve(request) : 'move 1'));
    const info = read(battle);
    expect([info.item, info.idleStones?.[first.id]]).toEqual([expect.objectContaining({ value: first.item, source: 'revealed' }), 2]);
  });

  test.each([['a locked Petal Dance', 'Petal Dance'], ['the recharge after Hyper Beam', 'Hyper Beam'], ['the second turn of Solar Beam', 'Solar Beam']])('%s offers no change and counts for nothing', (_, move) => {
    const battle = start(view, view.doubles ? [subject(first, [move]), PARTNER] : [subject(first, [move])]);
    const aim = view.dex.moves.get(move).target === 'normal' && view.doubles ? 'move 1 1' : 'move 1';
    let offered = 0;
    for (let turn = 1; turn <= 2; turn++) {
      const request = battle.p2.active[0].getMoveRequestData();
      if (request.canMegaEvo) offered++;
      const click = request.canMegaEvo ? aim : 'move 1';
      expect(battle.choose('p2', view.doubles ? `${click}, move 1` : click), battle.p2.choice.error).toBe(true);
      battle.choose('p1', view.doubles ? 'move 1, move 1' : 'move 1');
    }
    expect([offered, read(battle).idleStones?.[first.id]]).toEqual([1, 1]);
  });

  test('Struggle offers no change', () => {
    const battle = start(view, team(subject(first)));
    battle.p2.active[0].moveSlots[0].pp = 0;
    const offered = playAndCountOffers(view, battle, 2);
    expect(shownLog(battle)).toContain('|move|p2a: Subject|Struggle');
    expect([offered, read(battle).idleStones]).toEqual([0, undefined]);
  });

  test.each([['a click that Taunt stops counts', 'Taunt', 'taunt|Splash', 1], ['a turn lost to sleep shows no click', 'Sing', 'slp', undefined]])('%s', (_, move, stopped, turns) => {
    const foe = mon('Ninjask', [move], { ability: 'No Guard' });
    const battle = battleIn(view, view.doubles ? [foe, PARTNER] : [foe], team(subject(first)));
    for (const [side, click] of [['p2', 'move 1'], ['p1', 'move 1 1']] as const) expect(battle.choose(side, view.doubles ? `${click}, move 1` : click), battle[side].choice.error).toBe(true);
    expect(shownLog(battle)).toMatch(new RegExp(`\\|cant\\|p2a: Subject\\|(move: )?${stopped.replace('|', '\\|')}`, 'i'));
    expect(read(battle).idleStones?.[first.id]).toBe(turns);
  });

  test('a pair or a bench counts until its team used the change', () => {
    const mate = clicked.find(holder => holder.origin !== first.origin && view.dex.items.get(holder.item).megaStone)!;
    const second = subject(mate, ['Splash'], { name: 'Second' });
    const battle = start(view, view.doubles ? [subject(first), second] : [subject(first), second]);
    if (view.doubles) {
      const offered = playAndCountOffers(view, battle, 3, undefined, (request, turn) => (turn === 2 ? evolve(request) : 'move 1'));
      expect([offered, read(battle).idleStones?.[first.id]]).toEqual([2, 1]);
    } else {
      playAndCountOffers(view, battle, 1);
      for (const click of ['switch 2', evolve({}), 'switch 2', 'move 1', 'move 1']) {
        expect(battle.choose('p2', click), battle.p2.choice.error).toBe(true);
        battle.choose('p1', 'move 1');
      }
      expect(read(battle).idleStones?.[first.id]).toBe(1);
    }
  });
});
