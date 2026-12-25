import './champions-mod';
import { describe, expect, test } from 'vitest';
import { Dex, type Battle, type PokemonSet } from '@pkmn/sim';
import { battleOrigins, customGameOf, enrichTeamInfo, inferOpponentTeam, manualField, rulesDex, toId, type RulesDex, type SmogonUsageStats } from '../src/index';
import { battleIn, mon, type SimView } from './sim-views';

// The generations and mods of the corpus that hold an item with such a forme.
const REALMS: [string, RulesDex][] = [
  ['Generation 6', rulesDex(6)], ['Generation 7', rulesDex(7)], ['Champions', rulesDex(9, 'champions')], ['Champions Regulation M-B', rulesDex(9, 'championsregmb')],
];
const VIEWS = REALMS.flatMap(([name, dex]) => [false, true].map((doubles): SimView => ({ name: `${name} ${doubles ? 'doubles' : 'singles'}`, dex: dex as unknown as typeof Dex, doubles, format: customGameOf(dex, doubles) })))
  .filter(view => Dex.formats.get(view.format).exists);

interface Holder { origin: string; item: string; id: string }
const holders = (view: SimView, kind: 'click' | 'entry'): Holder[] => {
  const dex = view.dex as unknown as RulesDex;
  return dex.species.all().filter(forme => forme.exists && forme.requiredItem && forme.gen <= dex.gen && dex.items.get(forme.requiredItem).gen <= dex.gen).flatMap(forme => {
    const item = dex.items.get(forme.requiredItem);
    const made = kind === 'entry' ? item.isPrimalOrb : item.megaStone || item.zMove;
    return made ? battleOrigins(dex as never, forme as never).map(origin => ({ origin, item: item.name, id: item.id })) : [];
  });
};

const FOE = mon('Blissey', ['Splash']);
const PARTNER = mon('Chansey', ['Splash'], { name: 'Partner' });
const shownLog = (battle: Battle) => battle.log.filter((line, index) => !line.startsWith('|split|') && !battle.log[index - 1]?.startsWith('|split|')).join('\n');
const read = (battle: Battle, name = 'Subject') => inferOpponentTeam(shownLog(battle), 'p2').pokemon.find(entry => entry.nickname === name)!;

type Clicks = (request: { canMegaEvo?: boolean; canUltraBurst?: boolean }, turn: number) => string;

// Returns on how many turns the simulator offered the subject a change it did not click.
function play(view: SimView, battle: Battle, turns: number, clicks: Clicks = () => 'move 1', partner: Clicks = () => 'move 1'): number {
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
  const clicked = holders(view, 'click');
  const first = clicked[0];
  const team = (own: PokemonSet) => (view.doubles ? [own, PARTNER] : [own]);

  test('every item whose forme a click takes is noted from the second turn the simulator offers it (never to a Zygarde that is not Complete)', () => {
    expect(clicked.length).toBeGreaterThan(40);
    const wrong: string[] = [];
    const refused = new Set<string>();
    for (const holder of clicked) {
      const battle = start(view, team(subject(holder)));
      let offered = 0;
      const noted = [1, 2].map(() => { offered += play(view, battle, 1); return [offered, read(battle).idleStones?.includes(holder.id) ?? false]; });
      if (noted.some(([turns, told]) => told !== (Number(turns) >= 2))) wrong.push(`${holder.origin} @ ${holder.item}: ${JSON.stringify(noted)}`);
      if (offered < 2) refused.add(holder.origin);
    }
    expect(wrong).toEqual([]);
    expect([...refused].filter(origin => !origin.startsWith('Zygarde'))).toEqual([]);
  });

  test('a body that evolves on its third turn shows its stone', () => {
    const battle = start(view, team(subject(first)));
    play(view, battle, 3, (request, turn) => (turn === 3 ? evolve(request) : 'move 1'));
    const info = read(battle);
    expect([info.item, info.idleStones]).toEqual([expect.objectContaining({ value: first.item, source: 'revealed' }), undefined]);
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
    expect([offered, read(battle).idleStones]).toEqual([1, undefined]);
  });

  test('Struggle offers no change', () => {
    const battle = start(view, team(subject(first)));
    battle.p2.active[0].moveSlots[0].pp = 0;
    const offered = play(view, battle, 2);
    expect(shownLog(battle)).toContain('|move|p2a: Subject|Struggle');
    expect([offered, read(battle).idleStones]).toEqual([0, undefined]);
  });

  test('a pair or a bench counts until its team used the change', () => {
    const mate = clicked.find(holder => holder.origin !== first.origin && view.dex.items.get(holder.item).megaStone)!;
    const second = subject(mate, ['Splash'], { name: 'Second' });
    const battle = start(view, view.doubles ? [subject(first), second] : [subject(first), second]);
    if (view.doubles) {
      const offered = play(view, battle, 3, undefined, (request, turn) => (turn === 2 ? evolve(request) : 'move 1'));
      expect([offered, read(battle).idleStones]).toEqual([2, undefined]);
    } else {
      play(view, battle, 1);
      for (const click of ['switch 2', evolve({}), 'switch 2', 'move 1', 'move 1']) {
        expect(battle.choose('p2', click), battle.p2.choice.error).toBe(true);
        battle.choose('p1', 'move 1');
      }
      expect(read(battle).idleStones).toBeUndefined();
    }
  });

  const orbs = holders(view, 'entry');
  test.runIf(orbs.length > 0)('an entry without the Primal Reversion rules its orb out at once, one that ends on hazards does not', () => {
    for (const orb of orbs) {
      const without = start(view, team(subject({ ...orb, item: '' })));
      expect(read(without).ruledOut?.items).toContain(orb.id);
      const mate = mon('Snorlax', ['Splash']);
      const held = start(view, [...team(subject(orb)), mate]);
      for (let turn = 1; turn <= 2; turn++) {
        expect(held.choose('p2', view.doubles ? 'switch 3, move 1' : 'switch 2'), held.p2.choice.error).toBe(true);
        held.choose('p1', view.doubles ? 'move 1, move 1' : 'move 1');
      }
      expect(shownLog(held)).toMatch(/\|-primal\|p2a: Subject\|[^]*\|switch\|p2a: Snorlax\|[^]*\|switch\|p2a: Subject\|/);
      expect(read(held).ruledOut?.items ?? []).not.toContain(orb.id);
      const bench = subject(orb);
      const fallen = start(view, view.doubles ? [FOE, PARTNER, bench] : [FOE, bench]);
      const at = view.doubles ? 2 : 1;
      fallen.p2.addSideCondition('stealthrock', fallen.p1.active[0]);
      fallen.p2.pokemon[at].hp = 1;
      expect(fallen.choose('p2', view.doubles ? 'switch 3, move 1' : 'switch 2')).toBe(true);
      fallen.choose('p1', view.doubles ? 'move 1, move 1' : 'move 1');
      expect(shownLog(fallen)).toContain('|faint|p2a: Subject');
      expect(read(fallen).ruledOut?.items ?? []).not.toContain(orb.id);
    }
  });
});

describe('an idle stone yields to the next item, in singles and doubles', () => {
  const entry = (items: Record<string, number>) => ({
    species: 'Gyarados', rawCount: 10, abilities: [], moves: [], spreads: [],
    items: Object.entries(items).map(([value, probability]) => ({ value, probability, sourceDetail: 'u' })),
  });
  const usageOf = (items: Record<string, number>): SmogonUsageStats => ({ format: 'gen6ou', month: 'latest', source: 's', pokemon: { gyarados: entry(items) } });
  const guess = (view: SimView, items: Record<string, number>, edit = {}) => {
    const battle = start(view, view.doubles ? [mon('Gyarados', ['Splash'], { name: 'Subject' }), PARTNER] : [mon('Gyarados', ['Splash'], { name: 'Subject' })]);
    play(view, battle, 2);
    const info = inferOpponentTeam(shownLog(battle), 'p2');
    return enrichTeamInfo({ ...info, pokemon: info.pokemon.map(body => ({ ...body, ...edit })) }, usageOf(items)).pokemon[0].item.value;
  };

  test.each(VIEWS.filter(view => view.name.startsWith('Generation 6')))('$name: Leftovers, the stone where the usage lists nothing else, and the stone the user set', view => {
    expect(guess(view, { Gyaradosite: 0.8, Leftovers: 0.2 })).toBe('Leftovers');
    expect(guess(view, { Gyaradosite: 1 })).toBe('Gyaradosite');
    expect(guess(view, { Gyaradosite: 0.8, Leftovers: 0.2 }, { item: manualField('Gyaradosite') })).toBe('Gyaradosite');
    expect(toId(guess(view, { Leftovers: 0.6, Gyaradosite: 0.4 }))).toBe('leftovers');
  });
});
