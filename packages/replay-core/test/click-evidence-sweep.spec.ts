import './champions-mod';
import { describe, expect, test } from 'vitest';
import { Dex, type Battle, type PokemonSet } from '@pkmn/sim';
import { customGameOf, inferOpponentTeam, rulesDex, toId, type RulesDex } from '../src/index';
import { battleIn, mon } from './sim-views';

interface View { name: string; format: string; doubles: boolean; dex: RulesDex }

const REALMS: [string, RulesDex][] = [
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((gen): [string, RulesDex] => [`Generation ${gen}`, rulesDex(gen)]),
  ['Champions', rulesDex(9, 'champions')], ['Champions Regulation M-B', rulesDex(9, 'championsregmb')],
];
const VIEWS: View[] = REALMS.flatMap(([name, dex]) => [false, true].map(doubles => ({ name: `${name} ${doubles ? 'doubles' : 'singles'}`, dex, doubles, format: customGameOf(dex, doubles) })))
  .filter(view => Dex.formats.get(view.format).exists);

const inGen = (dex: RulesDex, entry: { exists: boolean; gen: number }) => entry.exists && entry.gen <= dex.gen;
const refusers = (dex: RulesDex): string[] => dex.items.all().filter(item => inGen(dex, item) && (item.isChoice || 'onDisableMove' in item)).map(item => item.name);
const stoppers = (dex: RulesDex): string[] => dex.moves.all()
  .filter(move => inGen(dex, move) && !move.isZ && !move.isMax && !!move.condition && Object.keys(move.condition).some(key => /BeforeMove$|ModifyMove$/.test(key)))
  .map(move => move.name);

const idle = 'Splash';
const CLICKS = ['Harden', 'Recover', 'Fly', 'Me First', 'Focus Punch', 'Tackle'];
const FREE = 'Swift';

type Turn = [foe: string, subject: string];
interface Scene { label: string; turns: Turn[]; subject?: Partial<PokemonSet>; moves?: string[]; foe?: Partial<PokemonSet>; conservative?: string }

function scenesOf(stopper: string, click: string): Scene[] {
  return [
    { label: 'stopped, then another move', turns: [[stopper, click], [idle, FREE]] },
    { label: 'another move, then stopped', turns: [[idle, FREE], [stopper, click]] },
    { label: 'ran, then stopped', turns: [[idle, click], [stopper, click]] },
    { label: 'ran, stopped, another move', turns: [[idle, click], [stopper, click], [idle, FREE]] },
    { label: 'two moves, then stopped', turns: [[idle, FREE], [idle, click], [stopper, click]] },
    { label: 'stopped, away and back, another move', turns: [[stopper, click], [idle, 'switch'], [idle, 'switch'], [idle, FREE]] },
    { label: 'called by Sleep Talk, then stopped', turns: [['Spore', FREE], [stopper, 'Sleep Talk'], [idle, 'Sleep Talk']], moves: ['Sleep Talk', click] },
  ];
}

const shown = (battle: Battle) => battle.log.filter((line, index) => !line.startsWith('|split|') && !battle.log[index - 1]?.startsWith('|split|')).join('\n');

function clicks(battle: Battle, side: 'p1' | 'p2', name: string, doubles: boolean): boolean {
  const rest = doubles ? ', move 1' : '';
  if (name === 'switch') return battle.choose(side, `switch ${doubles ? 3 : 2}${rest}`);
  const entries = battle[side].active[0].getMoveRequestData().moves;
  const index = entries.findIndex(entry => entry.id === toId(name));
  if (index < 0) return false;
  const target = battle.dex.moves.get(name).target;
  const aim = doubles && battle.actions.targetTypeChoices(target) && !target.startsWith('adjacentAlly') ? ' 1' : '';
  return battle.choose(side, `move ${index + 1}${aim}${rest}`);
}

function played(view: View, scene: Scene, item: string): string | null {
  const known = (moves: string[]) => [...new Set(moves)].filter(name => inGen(view.dex, view.dex.moves.get(name)));
  const filler = () => mon('Chansey', [idle], { name: 'Filler' });
  const subject = mon('Snorlax', known([...scene.moves ?? [], ...scene.turns.map(turn => turn[1])].filter(name => name !== 'switch')), { name: 'Subject', item, ...scene.subject });
  const foe = mon('Ninjask', known([idle, ...scene.turns.flatMap(([foeMove, own]) => (own === FREE || own === 'switch' || own === 'Sleep Talk' ? [foeMove] : [foeMove, own])), ...scene.moves ?? []]), { name: 'Stopper', evs: { hp: 252, atk: 0, def: 0, spa: 0, spd: 0, spe: 252 }, ...scene.foe });
  const battle = battleIn({ ...view, dex: view.dex as never }, [foe, filler(), filler()], [subject, filler(), filler()]);
  let onField = true;
  for (const [foeMove, own] of scene.turns) {
    for (const side of battle.sides) for (const body of side.active) if (body) { body.hp = body.maxhp; }
    const choice = own !== 'switch' && !onField ? 'switch' : own;
    if (!clicks(battle, 'p1', foeMove, view.doubles) || !clicks(battle, 'p2', choice, view.doubles)) return null;
    if (choice === 'switch') onField = !onField;
    if (battle.ended || battle.sides.some(side => side.requestState !== 'move')) break;
  }
  return shown(battle);
}

const disproved = (log: string, nickname: string): string[] => {
  const { items = [], unlessKlutz = [] } = inferOpponentTeam(log, 'p2').pokemon.find(entry => entry.nickname === nickname)?.ruledOut ?? {};
  return items.filter(id => !unlessKlutz.includes(id));
};
const out = (log: string): string[] => disproved(log, 'Subject');

function misread(view: View, scene: Scene): string[] {
  const plain = played(view, scene, '');
  if (plain === null) return [];
  return refusers(view.dex).flatMap(item => {
    const log = played(view, scene, item);
    if (log !== null) return out(log).includes(toId(item)) ? [`${scene.label}: ${item} held and ruled out`] : [];
    return out(plain).includes(toId(item)) || scene.conservative ? [] : [`${scene.label}: ${item} stays possible`];
  });
}

const V = 'Harden';
const wait = (turns: number, own: string): Turn[] => Array.from({ length: turns }, () => [idle, own]);
const REPEATED = 'a move run while the item was off may come back through Encore or Instruct, so it proves nothing later';

const offScenes = (effect: string): Scene[] => [
  { label: 'off, then two moves', turns: [[effect, FREE], [idle, V], [idle, FREE]] },
  { label: 'a move, off after the click', turns: [[idle, FREE], [effect, V]] },
  { label: 'a move, off, then another', turns: [[idle, FREE], [effect, FREE], [idle, V]] },
  { label: 'off and over, then two new moves', turns: [[effect, FREE], ...wait(5, FREE), [idle, V], [idle, 'Tackle']] },
  { label: 'locked, off, another move, over, the same again', turns: [[idle, FREE], [effect, FREE], ...wait(5, V)], conservative: REPEATED },
  { label: 'locked, off, another move, over, Encore on it', turns: [[idle, FREE], [effect, FREE], ...wait(4, V), ['Encore', FREE]] },
  { label: 'off, away and back, two moves', turns: [[effect, FREE], [idle, 'switch'], ...wait(4, 'switch'), [idle, FREE], [idle, V]] },
];

const klutzScenes = (dex: RulesDex): Scene[] => [
  { label: 'a Klutz holder', subject: { species: 'Lopunny', ability: 'Klutz' }, turns: [[idle, FREE], [idle, V]] },
  { label: 'Golurk hands Trick around', subject: { species: 'Golurk', ability: 'Klutz' }, foe: { ability: 'Klutz' }, turns: [[idle, 'Trick'], [idle, 'Stealth Rock'], [idle, 'Rock Polish']] },
  { label: 'a possible Klutz that proves Limber later', subject: { species: 'Lopunny', ability: 'Limber' }, turns: [[idle, FREE], [idle, V], ['Thunder Wave', V], ['Thunder Wave', V]] },
  { label: 'a possible Klutz that proves nothing', subject: { species: 'Lopunny', ability: 'Limber' }, turns: [[idle, FREE], [idle, V]], conservative: 'the item may be a Klutz body\'s' },
  ...[...(dex.gen > 4 ? ['Skill Swap'] : []), 'Entrainment'].map((move): Scene => ({ label: `Klutz by ${move}`, foe: { ability: 'Klutz' }, turns: [[move, FREE], [idle, V]] })),
  { label: 'Klutz by Role Play', foe: { ability: 'Klutz' }, turns: [[idle, 'Role Play'], [idle, V]] },
].filter(scene => scene.turns.flat().every(name => inGen(dex, dex.moves.get(name))) && (!scene.subject || (Object.values(dex.species.get(scene.subject.species!).abilities) as string[]).includes(scene.subject.ability!)));

function switchesOff(view: View): string[] {
  const battle = battleIn({ ...view, dex: view.dex as never }, [mon('Chansey', [idle]), mon('Chansey', [idle])], [mon('Snorlax', [idle], { item: 'Leftovers' }), mon('Chansey', [idle])]);
  const holder = battle.p2.active[0];
  const found = view.dex.abilities.all().filter(ability => {
    holder.ability = ability.id;
    return inGen(view.dex, ability) && holder.ignoringItem();
  }).map(ability => ability.id as string);
  holder.ability = '' as never;
  const conditions = new Set([...Object.keys(view.dex.data.Conditions), ...view.dex.moves.all().filter(move => inGen(view.dex, move) && !!move.condition).map(move => move.id as string)]);
  for (const id of conditions) {
    for (const place of [holder.volatiles, battle.field.pseudoWeather] as Record<string, object>[]) {
      place[id] = { id };
      if (holder.ignoringItem()) found.push(id);
      delete place[id];
    }
  }
  return found;
}

const namedStop = (log: string) => /\|cant\|p2a: Subject\|(?:move: )?([^|\n]+)\|(?!\[)[^|\n]+/.exec(log)?.[1];

describe.each(VIEWS.map(view => [view.name, view] as const))('the clicks a held item refuses, %s', (_name, view) => {
  const { dex } = view;

  test('every effect that stops a named move', () => {
    const wrong: string[] = [];
    const stops = new Set<string>();
    for (const stopper of stoppers(dex)) {
      for (const click of CLICKS.filter(name => inGen(dex, dex.moves.get(name)))) {
        const stopped = namedStop(played(view, { label: '', turns: [[idle, click], [stopper, click]] }, '') ?? '') ?? namedStop(played(view, { label: '', turns: [[stopper, click]] }, '') ?? '');
        if (!stopped) continue;
        stops.add(toId(stopped));
        wrong.push(...scenesOf(stopper, click).flatMap(scene => misread(view, scene)).map(text => `${stopper} on ${click}, ${text}`));
      }
    }
    expect(wrong).toEqual([]);
    const expected: [number, string][] = [[1, 'disable'], [3, 'taunt'], [3, 'imprison'], [3, 'focuspunch'], [4, 'healblock'], [4, 'gravity']];
    expect(stops).toEqual(new Set(expected.filter(([gen]) => gen <= dex.gen).map(([, id]) => id)));
  });

  test('every effect that switches the item off', () => {
    const known: [number, string][] = [[4, 'klutz'], [4, 'embargo'], [5, 'magicroom']];
    const effects = known.filter(([gen]) => gen <= dex.gen).map(([, id]) => id);
    expect(new Set(switchesOff(view))).toEqual(new Set(effects));
    const cast = effects.filter(id => id !== 'klutz').map(id => dex.moves.get(id).name);
    const klutz = effects.includes('klutz') ? klutzScenes(dex) : [];
    const wrong = [...cast.flatMap(effect => offScenes(effect).map(scene => ({ ...scene, label: `${effect}, ${scene.label}` }))), ...klutz].flatMap(scene => misread(view, scene));
    expect(wrong).toEqual([]);
  });

  test('Clefable uses Follow Me, then Taunt stops its Spore', () => {
    const scene: Scene = { label: 'Clefable', subject: { species: 'Clefable' }, turns: [[idle, 'Follow Me'], ['Taunt', 'Spore']] };
    const wrong = inGen(dex, dex.moves.get('Taunt')) ? misread(view, scene) : [];
    expect(wrong).toEqual([]);
  });

  test('every move of the game, clicked once', () => {
    const vests = refusers(dex).filter(item => !dex.items.get(item).isChoice);
    const wrong: string[] = [];
    for (const item of vests) {
      const holder = battleIn({ ...view, dex: dex as never }, [mon('Chansey', [idle]), mon('Chansey', [idle])], [mon('Snorlax', [idle], { item }), mon('Chansey', [idle])]).p2.active[0];
      const moves = dex.moves.all().filter(move => inGen(dex, move) && !move.isZ && !move.isMax && move.id !== 'struggle');
      holder.moveSlots = moves.map(move => ({ move: move.name, id: move.id, pp: 5, maxpp: 5, disabled: false, used: false }));
      dex.items.get(item).onDisableMove!.call(holder.battle, holder);
      for (const slot of holder.moveSlots) {
        const log = ['|gen|' + dex.gen, `|tier|${view.dex.formats.get(view.format).name}`, '|switch|p2a: Subject|Snorlax, M|100/100', '|turn|1', `|move|p2a: Subject|${slot.move}|p1a: Foe`].join('\n');
        if (out(log).includes(toId(item)) !== !!slot.disabled) wrong.push(`${item}: ${slot.move}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
