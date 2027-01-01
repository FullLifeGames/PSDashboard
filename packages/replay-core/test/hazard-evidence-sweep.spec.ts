import './champions-mod';
import { describe, expect, test } from 'vitest';
import { type Battle, type PokemonSet } from '@pkmn/sim';
import { customGameOf, inferOpponentTeam, rulesDex, toId, type RulesDex } from '../src/index';
import { battleIn, mon } from './sim-views';

interface View { name: string; format: string; doubles: boolean; dex: RulesDex }

const BOOTS = 'Heavy-Duty Boots';
const REALMS: [string, RulesDex][] = [
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((gen): [string, RulesDex] => [`Generation ${gen}`, rulesDex(gen)]),
  ['Champions', rulesDex(9, 'champions')], ['Champions Regulation M-B', rulesDex(9, 'championsregmb')],
];
const VIEWS: View[] = REALMS.filter(([, dex]) => dex.items.get(BOOTS).gen <= dex.gen)
  .flatMap(([name, dex]) => [false, true].map(doubles => ({ name: `${name} ${doubles ? 'doubles' : 'singles'}`, dex, doubles, format: customGameOf(dex, doubles) })));

const inGen = (dex: RulesDex, entry: { exists: boolean; gen: number }) => entry.exists && entry.gen <= dex.gen;
const hazards = (dex: RulesDex): string[] => dex.moves.all()
  .filter(move => inGen(dex, move) && !!move.condition && 'onSideStart' in move.condition && 'onSwitchIn' in move.condition).map(move => move.id);

const LEAD = 'Lead';
const PREVIEW_DIGITS_LEFT = 7;
const entrant = (index: number, species: string, extra: Partial<PokemonSet> = {}) => mon(species, ['Splash'], { name: `E${index}`, ...extra });
const shown = (battle: Battle) => battle.log.filter((line, index) => !line.startsWith('|debug|') && !line.startsWith('|split|') && !battle.log[index - 1]?.startsWith('|split|')).join('\n');

function parade(view: View, hazard: string, layers: number, bodies: PokemonSet[], item: string): string {
  const battle = battleIn({ ...view, dex: view.dex as never }, [mon('Blissey', ['Splash']), mon('Chansey', ['Splash'])],
    [mon('Blissey', ['Splash'], { name: LEAD }), mon('Chansey', ['Splash'], { name: 'Partner' }), ...bodies.map(body => ({ ...body, item }))]);
  const rest = view.doubles ? ', move 1' : '';
  for (const body of bodies) {
    battle.p2.removeSideCondition(hazard);
    for (let layer = 0; layer < layers; layer++) battle.p2.addSideCondition(hazard, battle.p1.active[0]);
    battle.choose('p1', `move 1${rest}`);
    if (!battle.choose('p2', `switch ${body.name}${rest}`)) throw new Error(`${body.name}: ${battle.p2.choice.error}`);
    for (const own of battle.p2.pokemon) own.hp = own.maxhp;
  }
  return shown(battle);
}

const ruledOut = (log: string) => {
  const team = inferOpponentTeam(log, 'p2').pokemon;
  return (name: string) => {
    const { items = [], unlessKlutz = [] } = team.find(entry => entry.nickname === name)?.ruledOut ?? {};
    return items.includes(toId(BOOTS)) && !unlessKlutz.includes(toId(BOOTS));
  };
};
const entryOf = (log: string, name: string) => {
  const text = log.slice(log.search(new RegExp(`^\\|(switch|drag)\\|p2a: ${name}\\|`, 'm')));
  return text.slice(0, text.search(/^\|(move|turn|upkeep)/m));
};

function misread(view: View, hazard: string, layers: number, bodies: PokemonSet[]): string[] {
  const [bare, booted] = ['', BOOTS].map(item => parade(view, hazard, layers, bodies, item));
  const [bareOut, bootedOut] = [ruledOut(bare), ruledOut(booted)];
  return bodies.flatMap(({ name, species, ability }) => {
    const label = `${hazard} x${layers} on ${species} with ${ability}`;
    if (bootedOut(name)) return [`${label}: held and ruled out`];
    return bareOut(name) === (entryOf(bare, name) !== entryOf(booted, name)) ? [] : [`${label}: ${bareOut(name) ? 'ruled out' : 'stays possible'}`];
  });
}

function squads(dex: RulesDex, bodies: PokemonSet[]): PokemonSet[][] {
  const base = (body: PokemonSet) => dex.species.get(body.species).baseSpecies;
  const teams: PokemonSet[][] = [];
  for (const body of bodies) {
    const open = teams.find(team => team.length < PREVIEW_DIGITS_LEFT && !team.some(other => base(other) === base(body)));
    if (open) open.push(body);
    else teams.push([body]);
  }
  return teams;
}

describe.each(VIEWS.map(view => [view.name, view] as const))('Heavy-Duty Boots against every entry hazard, %s', (_name, view) => {
  const { dex } = view;

  test('a body of every type', () => {
    const species = dex.types.all().filter(type => inGen(dex, type as never)).flatMap(type => {
      const own = dex.species.all().find(entry => inGen(dex, entry) && !entry.forme && entry.types[0] === type.name && !entry.isNonstandard);
      return own ? [own.name] : [];
    });
    const bodies = [...species, 'Snorlax', 'Pidgeot', 'Charizard'].map((name, index) => entrant(index, name));
    const wrong = hazards(dex).flatMap(hazard => [1, 2].flatMap(layers => squads(dex, bodies).flatMap(some => misread(view, hazard, layers, some))));
    expect(wrong).toEqual([]);
    expect(hazards(dex)).toEqual(expect.arrayContaining(['spikes', 'stealthrock', 'stickyweb', 'toxicspikes', ...(dex.gen === 8 ? ['gmaxsteelsurge'] : [])]));
  });

  test('a body with every ability', () => {
    const owners = new Map(dex.species.all().filter(entry => inGen(dex, entry) && !entry.battleOnly && !entry.isMega && !['Blissey', 'Chansey'].includes(entry.name) && !entry.types.includes('Flying'))
      .flatMap(entry => Object.values(entry.abilities).map((ability): [string, string] => [ability, entry.name])));
    const klutz = (species: string) => Object.values(dex.species.get(species).abilities).includes('Klutz');
    const bodies = [...owners].filter(([ability, species]) => inGen(dex, dex.abilities.get(ability)) && (ability === 'Klutz' || !klutz(species)))
      .map(([ability, species], index) => entrant(index, species, { ability }));
    expect(bodies.some(body => body.ability === 'Klutz')).toBe(true);
    const wrong = hazards(dex).flatMap(hazard => squads(dex, bodies).flatMap(some => misread(view, hazard, 1, some)));
    expect(wrong).toEqual([]);
  });
});

describe.each(VIEWS.map(view => [view.name, view] as const))('every way into the hazards, %s', (_name, view) => {
  const WAYS: Record<string, { foe?: string; own?: string }> = { drag: { foe: 'Roar' }, pivot: { own: 'Teleport' }, 'Baton Pass': { own: 'Baton Pass' }, fall: { own: 'Memento' } };

  test.each(Object.keys(WAYS))('%s', way => {
    const { foe = 'Splash', own = 'Splash' } = WAYS[way];
    const play = (hazard: string, item: string): string => {
      const partner = view.doubles ? [mon('Chansey', ['Splash'])] : [];
      const battle = battleIn({ ...view, dex: view.dex as never }, [mon('Blissey', [foe]), ...partner],
        [mon('Blissey', [own], { name: LEAD }), ...partner, entrant(0, 'Snorlax', { item })]);
      battle.p2.addSideCondition(hazard, battle.p1.active[0]);
      const rest = view.doubles ? ', move 1' : '';
      const aim = (name: string) => (view.doubles && battle.actions.targetTypeChoices(battle.dex.moves.get(name).target) ? ' 1' : '');
      battle.choose('p1', `move 1${aim(foe)}${rest}`);
      battle.choose('p2', `move 1${aim(own)}${rest}`);
      if (battle.p2.requestState === 'switch') battle.choose('p2', `switch E0${view.doubles ? ', pass' : ''}`);
      return shown(battle);
    };
    const wrong = hazards(view.dex).flatMap(hazard => {
      const [bare, booted] = [play(hazard, ''), play(hazard, BOOTS)];
      if (!/^\|(switch|drag)\|p2a: E0\|/m.test(bare)) return [`${hazard}: no entry`];
      return [...(ruledOut(bare)('E0') ? [] : [`${hazard}: stays possible`]), ...(ruledOut(booted)('E0') ? [`${hazard}: held and ruled out`] : [])];
    });
    expect(wrong).toEqual([]);
  });
});

describe.each(VIEWS.map(view => [view.name, view] as const))('boots that are switched off, %s', (_name, view) => {
  const SCENES: Record<string, [string, string][]> = {
    'Magic Room': [['Magic Room', 'Splash'], ['Splash', 'E0']],
    'Embargo handed on by Baton Pass': [['Embargo', 'Splash'], ['Splash', 'Baton Pass']],
    'Embargo that ended with the stay': [['Embargo', 'Splash'], ['Splash', 'E0'], ['Splash', 'LEAD']],
  };

  test.each(Object.keys(SCENES))('%s', scene => {
    const partner = view.doubles ? [mon('Chansey', ['Splash'], { name: 'Partner' })] : [];
    const play = (hazard: string, item: string): string => {
      const battle = battleIn({ ...view, dex: view.dex as never }, [mon('Ninjask', ['Splash', 'Magic Room', 'Embargo']), ...partner],
        [mon('Blissey', ['Splash', 'Baton Pass'], { name: 'LEAD', item }), ...partner, entrant(0, 'Snorlax', { item })]);
      battle.p2.addSideCondition(hazard, battle.p1.active[0]);
      const rest = view.doubles ? ', move 1' : '';
      const click = (name: string) => `move ${toId(name)}${view.doubles && battle.actions.targetTypeChoices(battle.dex.moves.get(name).target) ? ' 1' : ''}`;
      for (const [foe, own] of SCENES[scene]) {
        if (!battle.choose('p1', `${click(foe)}${rest}`)) throw new Error(battle.p1.choice.error);
        if (!battle.choose('p2', `${/^[A-Z0-9]+$/.test(own) ? `switch ${own}` : click(own)}${rest}`)) throw new Error(battle.p2.choice.error);
        if (battle.p2.requestState === 'switch') battle.choose('p2', `switch E0${view.doubles ? ', pass' : ''}`);
      }
      return shown(battle);
    };
    const last = (log: string, name: string) => entryOf(log.slice(Math.max(0, log.lastIndexOf(`|switch|p2a: ${name}|`))), name);
    const wrong = hazards(view.dex).flatMap(hazard => {
      const [bare, booted] = [play(hazard, ''), play(hazard, BOOTS)];
      const name = scene.startsWith('Embargo that') ? 'LEAD' : 'E0';
      const works = last(bare, name) !== last(booted, name);
      if (ruledOut(booted)(name)) return [`${hazard}: held and ruled out`];
      return ruledOut(bare)(name) || !works ? [] : [`${hazard}: stays possible`];
    });
    expect(wrong).toEqual([]);
  });
});
