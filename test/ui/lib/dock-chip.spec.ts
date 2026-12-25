import { describe, expect, test } from 'vitest';
import { Battle, Dex, Teams, toID, type PokemonSet } from '@pkmn/sim';
import { createElement } from 'react';
import { render, screen } from '@testing-library/react';
import { createBranchStateFromBattle, loadSimMods, notationSlotChoice, searchPosition, serializeLiveBattle, withShownNames, type BranchSimState, type BranchSlotChoice, type BranchSwitchOption } from '@fulllifegames/eval-engine';
import { customGameOf, rulesDex, toId } from '@fulllifegames/replay-core';
import { buildDockModel, type DockModelArgs } from '../../../src/components/dock/dock-model';
import { EMPTY_SIDE_DAMAGE } from '../../../src/lib/branch-damage';
import { displayName } from '../../../src/lib/branch-history';
import { playedSlotsLabel } from '../../../src/components/eval/turn-copy';
import { ChoicePicker } from '../../../src/components/dock/WhatIfSection';
import { sideAnalysis } from '../fixtures/analysis';
import { chipAside, chipOrigin, chipPickText, chipPlaceholder } from '../../../src/lib/dock-chip';
import type { PlayedAtPosition } from '../../../src/lib/played-pick';
import { moveOption, targetOption } from '../fixtures/sim-state';

const moves = [
  moveOption('Flare Blitz', { slot: 2, requiresTarget: true, targetOptions: [targetOption('p2', 0, 'Rillaboom', 1), targetOption('p2', 1, 'Tornadus', 2)] }),
  moveOption('Protect', { slot: 4 }),
];
const flare = (extra: Partial<Extract<BranchSlotChoice, { kind: 'move' }>> = {}): BranchSlotChoice =>
  ({ kind: 'move', moveId: 'flareblitz', moveName: 'Flare Blitz', ...extra });

describe('chipPickText', () => {
  test('a move reads gimmick, move, arrow, target Pokemon, then the dice', () => {
    expect(chipPickText(flare(), moves, [])).toBe('Flare Blitz');
    expect(chipPickText(flare({ targetLoc: 2 }), moves, [])).toBe('Flare Blitz→Tornadus');
    expect(chipPickText(flare({ targetLoc: 2, modifier: 'terastallize' }), moves, [])).toBe('Tera Flare Blitz→Tornadus');
    expect(chipPickText(flare({ modifier: 'mega' }), moves, [])).toBe('Mega Flare Blitz');
    expect(chipPickText(flare({ modifier: 'ultra' }), moves, [])).toBe('Ultra Burst Flare Blitz');
    expect(chipPickText(flare({ modifier: 'zmove' }), moves, [])).toBe('Z-Move Flare Blitz');
    const dice = [{ name: { kind: 'hit', slot: 'p1a', moveId: 'flareblitz' }, result: { happens: true } }] as never;
    expect(chipPickText(flare({ dice }), moves, [])).toBe('Flare Blitz · dice');
  });

  test('a switch names the body, a missing choice reads empty', () => {
    expect(chipPickText({ kind: 'switch', speciesId: 'kingambit', pokemonName: 'Kingambit' }, moves, [])).toBe('→ Kingambit');
    expect(chipPickText(null, moves, [])).toBe('');
  });

  test('a target the move no longer lists falls back to the location', () => {
    expect(chipPickText(flare({ targetLoc: -1 }), moves, [])).toBe('Flare Blitz→ally 1');
  });
});

describe('chipOrigin', () => {
  test('the seed\'s own choice is "played"; any other choice is the user\'s; no choice has no origin', () => {
    const seeded = flare();
    expect(chipOrigin(seeded, seeded)).toBe('played');
    expect(chipOrigin(flare(), seeded)).toBeNull();
    expect(chipOrigin(null, seeded)).toBeNull();
    expect(chipOrigin(seeded, null)).toBeNull();
    expect(chipOrigin(seeded, undefined)).toBeNull();
  });
  test('a choice the engine filled is "engine", also over a seed; no choice has none even if marked', () => {
    expect(chipOrigin(flare(), null, true)).toBe('engine');
    expect(chipOrigin(flare(), undefined, true)).toBe('engine');
    const seeded = flare();
    expect(chipOrigin(seeded, seeded, true)).toBe('engine');
    expect(chipOrigin(null, null, true)).toBeNull();
    expect(chipOrigin(flare(), null, false)).toBeNull();
  });
});

describe('chipPlaceholder', () => {
  const base = { forceSwitch: false, nobodyLeft: false, played: null, hasRecord: true };
  test('a slot without a logged action says so; a played move the picker lacks names it', () => {
    expect(chipPlaceholder(base)).toBe('no logged move · choose');
    expect(chipPlaceholder({ ...base, waits: true, played: { kind: 'move', name: 'Rock Slide' } })).toBe('waits for the switch');
    expect(chipPlaceholder({ ...base, played: { kind: 'move', name: 'Rock Slide' } })).toBe('played: Rock Slide · choose');
    expect(chipPlaceholder({ ...base, played: { kind: 'switch', name: 'Kingambit' } })).toBe('played: → Kingambit · choose');
  });

  test('a held slot names what held it; every other empty chip keeps its text', () => {
    expect(chipPlaceholder({ ...base, held: { reason: 'flinch' } })).toBe('flinched · choose');
    expect(chipPlaceholder({ ...base, held: { reason: 'slp' } })).toBe('was asleep · choose');
    expect(chipPlaceholder({ ...base, held: { reason: 'move: Taunt', named: 'Tera Blast' } })).toBe('Taunt stopped Tera Blast · choose');
    expect(chipPlaceholder({ ...base, held: null })).toBe('no logged move · choose');
    expect(chipPlaceholder({ ...base, hasRecord: false, held: { reason: 'flinch' } })).toBe('choose');
    expect(chipPlaceholder({ ...base, nobodyLeft: true, held: { reason: 'flinch' } })).toBe('fainted · no one left');
  });
  test('without a played record the slot reads "choose"; a forced replacement and an empty bench say their own', () => {
    expect(chipPlaceholder({ ...base, hasRecord: false })).toBe('choose');
    expect(chipPlaceholder({ ...base, forceSwitch: true })).toBe('choose a replacement');
    expect(chipPlaceholder({ ...base, nobodyLeft: true })).toBe('fainted · no one left');
  });
  test('a fainted slot that is not asked while its partner switches out waits for that switch; it does not claim an empty bench', () => {
    expect(chipPlaceholder({ ...base, nobodyLeft: true, partnerSwitching: true })).toBe('fainted · waits for the switch');
    expect(chipPlaceholder({ ...base, nobodyLeft: true, partnerSwitching: false })).toBe('fainted · no one left');
  });
  test('a Tatsugiri that commands its Dondozo says it has no choice, also while the engine fills the side', () => {
    expect(chipPlaceholder({ ...base, commanding: true })).toBe('commanding · no choice');
    expect(chipPlaceholder({ ...base, hasRecord: false, commanding: true, engine: 'pending' })).toBe('commanding · no choice');
  });
  test('while the engine fills or is blocked by the game analysis, an empty slot says so; an empty bench keeps its text, and so does a forced replacement while the analysis blocks the engine', () => {
    expect(chipPlaceholder({ ...base, hasRecord: false, engine: 'pending' })).toBe('engine choosing…');
    expect(chipPlaceholder({ ...base, hasRecord: false, engine: 'busy' })).toBe('engine busy with the game analysis');
    expect(chipPlaceholder({ ...base, hasRecord: false, engine: null })).toBe('choose');
    expect(chipPlaceholder({ ...base, hasRecord: false, engine: 'busy', forceSwitch: true })).toBe('choose a replacement');
    expect(chipPlaceholder({ ...base, hasRecord: false, engine: 'busy', nobodyLeft: true })).toBe('fainted · no one left');
  });
});

describe("chipPlaceholder, the engine's deferred pick", () => {
  const base = { forceSwitch: false, nobodyLeft: false, played: null, hasRecord: false };
  test('a held slot with a deferred pick reads "engine: <pick> · choose", in the manner of the played pick', () => {
    expect(chipPlaceholder({ ...base, deferred: { kind: 'move', name: 'Rock Slide' } })).toBe('engine: Rock Slide · choose');
    expect(chipPlaceholder({ ...base, deferred: { kind: 'switch', name: 'Kingambit' } })).toBe('engine: → Kingambit · choose');
  });
  test("the deferred pick outranks the played one and a forced replacement's text; an empty bench keeps its own", () => {
    const played = { kind: 'move' as const, name: 'Protect' };
    expect(chipPlaceholder({ ...base, played, hasRecord: true, deferred: { kind: 'move', name: 'Rock Slide' } })).toBe('engine: Rock Slide · choose');
    expect(chipPlaceholder({ ...base, forceSwitch: true, deferred: { kind: 'switch', name: 'Kingambit' } })).toBe('engine: → Kingambit · choose');
    expect(chipPlaceholder({ ...base, nobodyLeft: true, deferred: { kind: 'switch', name: 'Kingambit' } })).toBe('fainted · no one left');
  });
});

describe('chipPlaceholder, a forced replacement the engine fills', () => {
  const base = { forceSwitch: true, nobodyLeft: false, played: null, hasRecord: false };
  test('while the run is pending the forced slot says the engine is choosing, as any slot; with no engine it asks for a replacement', () => {
    expect(chipPlaceholder({ ...base, engine: 'pending' })).toBe('engine choosing…');
    expect(chipPlaceholder({ ...base, engine: null })).toBe('choose a replacement');
    expect(chipPlaceholder(base)).toBe('choose a replacement');
  });
});

describe('chipAside', () => {
  const blast = moveOption('Tera Blast', { type: 'Normal', typeUnderTera: 'Fire' });
  const pick: BranchSlotChoice = { kind: 'move', moveId: 'terablast', moveName: 'Tera Blast' };

  test('a move shows the type its tile shows, the Tera type while the toggle is pressed', () => {
    expect(chipAside(pick, [blast], [], false)).toEqual({ kind: 'type', type: 'Normal' });
    expect(chipAside(pick, [blast], [], true)).toEqual({ kind: 'type', type: 'Fire' });
  });

  test('a switch shows the bench body\'s species, else the name the choice carries', () => {
    const choice: BranchSlotChoice = { kind: 'switch', speciesId: 'heatran', pokemonName: 'Lava' };
    expect(chipAside(choice, [], [{ name: 'Lava', species: 'Heatran' }], false)).toEqual({ kind: 'sprite', species: 'Heatran' });
    expect(chipAside(choice, [], [], false)).toEqual({ kind: 'sprite', species: 'Lava' });
  });

  test('no choice, or a move the slot does not list, shows nothing', () => {
    expect(chipAside(null, [blast], [], false)).toBeNull();
    expect(chipAside(pick, [], [], false)).toBeNull();
  });
});

await loadSimMods('gen9championscustomgame');

const set = (species: string, name: string, extra: Partial<PokemonSet> = {}): PokemonSet => ({
  name, species, item: '', ability: '', moves: ['splash'], nature: 'Hardy', gender: '', level: 100,
  evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, ...extra,
});

function battleOf(formatid: string, own: PokemonSet[], foe: PokemonSet[] = [set('Pikachu', 'A'), set('Pikachu', 'B')]): Battle {
  const battle = new Battle({ formatid: toID(formatid) as never, seed: [1, 2, 3, 4] as never, p1: { name: 'A', team: Teams.pack(own) }, p2: { name: 'B', team: Teams.pack(foe) } });
  if (battle.sides[0].requestState === 'teampreview') battle.makeChoices('default', 'default');
  return battle;
}

const dock = (state: BranchSimState, extra: Partial<DockModelArgs> = {}) => buildDockModel({
  simState: state, slots: state, damageBySide: { p1: EMPTY_SIDE_DAMAGE, p2: EMPTY_SIDE_DAMAGE }, gimmickFor: () => ({}) as never, ...extra,
});

const switchTo = (option: BranchSwitchOption): BranchSlotChoice => ({ kind: 'switch', speciesId: toId(option.species), pokemonName: option.name });

function chipText(state: BranchSimState, slot: number, partySlot: number): string {
  const option = state.p1SwitchesBySlot[slot].find(entry => entry.slot === partySlot)!;
  const p1Choices = state.p1Choices.map((choice, index) => (index === slot ? switchTo(option) : choice));
  return dock({ ...state, p1Choices }).p1[slot].pickText;
}

const RULES = [...[3, 4, 5, 6, 7, 8, 9].map(gen => ({ gen, mod: undefined as string | undefined })), { gen: 9, mod: 'champions' }];

const formesOf = (gen: number, mod?: string) => rulesDex(gen, mod).species.all().filter(species => species.exists && species.gen <= gen
  && (species.isMega || species.isPrimal || !!species.battleOnly || species.forme.endsWith('Gmax')));

describe('a switch reads the same on the dock chip as in the engine row, for every forme a bench body can carry', () => {
  test.each(RULES.flatMap(rules => [{ ...rules, game: 'singles', active: 1 }, { ...rules, game: 'doubles', active: 2 }]))(
    'generation $gen, mod $mod, $game', ({ gen, mod, active }) => {
      const formes = formesOf(gen, mod);
      expect(formes.length).toBeGreaterThan(0);
      const format = customGameOf(rulesDex(gen, mod), active === 2);
      const off: string[] = [];
      const rows = new Set<string>();
      const size = active === 2 ? 2 : 10;
      for (let from = 0; from < formes.length; from += size) {
        const bench = formes.slice(from, from + size);
        const leads = [set('Pikachu', 'Lead'), set('Raichu', 'Aide')].slice(0, active);
        const spare = bench.length < active ? [set('Eevee', 'Spare')] : [];
        const own = [...leads, ...bench.map((species, index) => set(species.name, `Nick ${index}`)), ...spare];
        const battle = battleOf(format, own);
        const state = createBranchStateFromBattle(battle as never, [], {});
        for (const { choice, label } of searchPosition(serializeLiveBattle(battle as never), { depth: 1, samples: 1, tera: false }).perSide.p1) {
          const parts = choice.split(', ');
          label.split(' + ').forEach((row, slot) => {
            if (!parts[slot].startsWith('switch ')) return;
            rows.add(`${slot} ${row}`);
            const chip = chipText(state, slot, Number(parts[slot].slice(7)));
            if (chip !== row) off.push(`slot ${slot}: chip "${chip}", row "${row}"`);
          });
        }
        for (const option of state.p1SwitchesBySlot.flat()) expect(displayName(option.name, option.species)).toContain(option.species);
      }
      expect([...new Set(off)].slice(0, 5)).toEqual([]);
      const unread = formes.flatMap(species => Array.from({ length: active }, (_, slot) => `${slot} → ${species.name}`)).filter(row => !rows.has(row));
      expect(unread).toEqual([]);
    });
});

describe('the dock names a switch by the species of the bench body', () => {
  const played = (name: string, species: string): PlayedAtPosition => ({ p1: { kind: 'switch', name, species }, p2: null });

  test('a Dragalge that Mega Evolved and left reads "→ Dragalge-Mega" on the chip, the played and the engine\'s word', () => {
    const battle = battleOf('gen9customgame', [set('Dragalge', 'Dragalge', { item: 'Dragalgite' }), set('Eevee', 'Spare')]);
    battle.makeChoices('move 1 mega', 'move 1');
    battle.makeChoices('switch 2', 'move 1');
    const state = createBranchStateFromBattle(battle as never, [], {});
    const [body] = state.p1SwitchesBySlot[0];
    expect(chipText(state, 0, body.slot)).toBe('→ Dragalge-Mega');
    expect(dock(state, { played: played('Dragalge', 'Dragalge') }).p1[0].placeholder).toBe('played: → Dragalge-Mega · choose');
    const fill = { deferred: { p1: [switchTo(body)], p2: [null] }, engine: { p1: [false], p2: [false] }, pending: false, busy: false } as never;
    expect(dock(state, { fill }).p1[0].placeholder).toBe('engine: → Dragalge-Mega · choose');
  });

  test('two nicknamed bodies in doubles: each slot names its own species', () => {
    const battle = battleOf('gen9doublescustomgame', [set('Pikachu', 'Lead'), set('Raichu', 'Aide'), set('Heatran', 'Lava'), set('Kingambit', 'Boss')]);
    const state = createBranchStateFromBattle(battle as never, [], {});
    expect([chipText(state, 0, 3), chipText(state, 1, 4)]).toEqual(['→ Heatran', '→ Kingambit']);
    const record: PlayedAtPosition = { p1: null, p2: null, p1Slots: [played('Lava', 'Heatran').p1, played('Boss', 'Kingambit').p1], p2Slots: [] };
    expect(dock(state, { played: record }).p1.map(slot => slot.placeholder)).toEqual(['played: → Heatran · choose', 'played: → Kingambit · choose']);
  });
});

describe('a partner that shows the same name as a living foe reads "ally", wherever a click is printed', () => {
  test.each([
    { game: 'Doubles OU', format: () => 'gen9doublesou' },
    { game: 'VGC', format: () => 'gen9vgc2024regg' },
    { game: 'Champions VGC', format: () => customGameOf(rulesDex(9, 'champions'), true) },
  ])('$game', ({ format: formatOf }) => {
    const format = formatOf();
    expect(Dex.formats.get(format).gameType, 'the simulator plays the format in doubles').toBe('doubles');
    for (const { partner, reads } of [{ partner: 'Incineroar', reads: 'ally Incineroar' }, { partner: 'Sinistcha', reads: 'Sinistcha' }]) {
      const battle = battleOf(format,
        [set('Pikachu', 'User', { moves: ['uturn'] }), set(partner, 'Own'), set('Eevee', 'Spare'), set('Ditto', 'Rest')],
        [set('Incineroar', 'Cat'), set('Raichu', 'Mouse'), set('Eevee', 'Spare'), set('Ditto', 'Rest')]);
      const state = createBranchStateFromBattle(battle as never, [], {});
      const picked = (targetLoc: number): BranchSlotChoice => ({ kind: 'move', moveId: 'uturn', moveName: 'U-turn', targetLoc });
      const [atFoe, atPartner] = ['U-turn→Incineroar', `U-turn→${reads}`];

      const rows = searchPosition(serializeLiveBattle(battle as never), {
        depth: 1, samples: 1, tera: false, keepPlayed: { p1: null, p2: null, p1Slots: [{ kind: 'move', name: 'U-turn', targetLoc: -2 }, null] },
      }).perSide.p1.map(row => row.label.split(' + ')[0].split(' → ')[0]);
      expect(rows, 'engine rows').toEqual(expect.arrayContaining([atFoe, atPartner]));

      const chip = (loc: number) => dock({ ...state, p1Choices: [picked(loc), null] }).p1[0].pickText;
      expect([chip(1), chip(-2)], 'dock chip').toEqual([atFoe, atPartner]);

      const history = withShownNames(battle as never, 'p1', [picked(1), picked(-2)].slice(1)).map(notationSlotChoice);
      expect(history, 'history and shared branch').toEqual([atPartner]);

      const view = render(createElement(ChoicePicker, { side: 'p1', label: 'P1A', moves: state.p1MovesBySlot[0], switches: [], blockedSwitchKeys: new Set<string>(), onPick: () => {} }));
      const listed = screen.getAllByRole('option').map(option => option.textContent);
      expect(listed.filter(text => text!.startsWith('U-turn') && !text!.includes('Raichu')), 'All choices').toEqual([atFoe, atPartner]);
      view.unmount();

      const card = playedSlotsLabel(sideAnalysis({ playedSlots: [{ kind: 'move', name: 'U-turn', targetLoc: -2 }] }), ['Pikachu', partner], ['Incineroar', 'Raichu']);
      expect(card, 'turn card').toBe(atPartner);
    }
  });
});
