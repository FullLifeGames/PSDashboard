import { describe, expect, test } from 'vitest';
import type { BranchSlotChoice } from '@fulllifegames/eval-engine';
import { chipAside, chipOrigin, chipPickText, chipPlaceholder } from '../../../src/lib/dock-chip';
import { moveOption, targetOption } from '../fixtures/sim-state';

const moves = [
  moveOption('Flare Blitz', { slot: 2, requiresTarget: true, targetOptions: [targetOption('p2', 0, 'Rillaboom', 1), targetOption('p2', 1, 'Tornadus', 2)] }),
  moveOption('Protect', { slot: 4 }),
];
const flare = (extra: Partial<Extract<BranchSlotChoice, { kind: 'move' }>> = {}): BranchSlotChoice =>
  ({ kind: 'move', moveId: 'flareblitz', moveName: 'Flare Blitz', ...extra });

describe('chipPickText', () => {
  test('a move reads gimmick, move, arrow, target Pokemon, then the dice', () => {
    expect(chipPickText(flare(), moves)).toBe('Flare Blitz');
    expect(chipPickText(flare({ targetLoc: 2 }), moves)).toBe('Flare Blitz→Tornadus');
    expect(chipPickText(flare({ targetLoc: 2, modifier: 'terastallize' }), moves)).toBe('Tera Flare Blitz→Tornadus');
    expect(chipPickText(flare({ modifier: 'mega' }), moves)).toBe('Mega Flare Blitz');
    expect(chipPickText(flare({ modifier: 'ultra' }), moves)).toBe('Ultra Burst Flare Blitz');
    expect(chipPickText(flare({ modifier: 'zmove' }), moves)).toBe('Z-Move Flare Blitz');
    const dice = [{ name: { kind: 'hit', slot: 'p1a', moveId: 'flareblitz' }, result: { happens: true } }] as never;
    expect(chipPickText(flare({ dice }), moves)).toBe('Flare Blitz · dice');
  });

  test('a switch names the body, a missing choice reads empty', () => {
    expect(chipPickText({ kind: 'switch', speciesId: 'kingambit', pokemonName: 'Kingambit' }, moves)).toBe('→ Kingambit');
    expect(chipPickText(null, moves)).toBe('');
  });

  test('a target the move no longer lists falls back to the location', () => {
    expect(chipPickText(flare({ targetLoc: -1 }), moves)).toBe('Flare Blitz→ally 1');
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
    expect(chipAside(choice, [], [{ species: 'Heatran' }], false)).toEqual({ kind: 'sprite', species: 'Heatran' });
    expect(chipAside(choice, [], [], false)).toEqual({ kind: 'sprite', species: 'Lava' });
  });

  test('no choice, or a move the slot does not list, shows nothing', () => {
    expect(chipAside(null, [blast], [], false)).toBeNull();
    expect(chipAside(pick, [], [], false)).toBeNull();
  });
});
