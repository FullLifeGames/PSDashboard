import { readFileSync } from 'node:fs';
import * as simulator from '@pkmn/sim';
import { describe, expect, test, vi, afterEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { inferOpponentTeam, toId, type SmogonUsageStats, type OpponentTeamInfo } from '@fulllifegames/replay-core';
import type { SmogonSetAssumptions as SetsFile } from '../../../src/lib/smogon-sets';
import { useTeamKnowledge, type TeamKnowledgeInputs } from '../../../src/hooks/useTeamKnowledge';
import { replayFixture, type ReplayKind } from '../fixtures/replay';
import { fakeReplayWorkerClient } from '../fixtures/worker';
import { buildReplayTeams, type TeamBuildSources } from '../../../src/lib/eval-acquire';
import { infoOfTeam } from '../../../src/hooks/useNewGame';
import { usePinnedTeams } from '../../../src/hooks/usePinnedTeams';
import { teamOfInfo } from '../../../src/lib/new-game/edit-team';
import { startNewGame } from '../../../src/lib/new-game/start';
import { gameReplayData } from '../../../src/lib/new-game/record';
import { formatRules } from '@fulllifegames/replay-core';
import { startGameLog } from '@fulllifegames/eval-engine';
import { teamEditsKey } from '../../../src/lib/team-edits-store';

const { replayData, observations, speedOrders, hpEvidence } = replayFixture('singles');
const p1Info = inferOpponentTeam(replayData.log, 'p1');
const opponentInfo = inferOpponentTeam(replayData.log, 'p2');
const p1Lead = p1Info.pokemon[0].species;

const usageWith = (species: string, moves: string[]): SmogonUsageStats => ({
  format: 'gen9ou', month: 'test', source: 'test',
  pokemon: {
    [species.toLowerCase().replace(/[^a-z0-9]/g, '')]: {
      species, rawCount: 100, abilities: [{ value: 'Rough Skin', probability: 0.9, sourceDetail: 'test' }],
      items: [{ value: 'Loaded Dice', probability: 0.6, sourceDetail: 'test' }],
      spreads: [], moves: moves.map((value, index) => ({ value, probability: 0.9 - index * 0.1, sourceDetail: 'test' })),
    },
  },
});

function inputs(overrides: Partial<TeamKnowledgeInputs> = {}): TeamKnowledgeInputs {
  return {
    replayData, p1Info, opponentInfo, observations, speedOrders, hpEvidence,
    usageStats: { stats: null, loading: false, error: null }, setAssumptions: { assumptions: null, loading: false, error: null },
    onTeamsEdited: vi.fn(), replayWorker: fakeReplayWorkerClient(() => []).client,
    ...overrides,
  };
}

const setsText = (p1Species: string) => [
  `=== p1: ${replayData.players[0]} ===`, '', `${p1Species} @ Choice Band`, 'Ability: Rough Skin', '- Earthquake', '',
  `=== p2: ${replayData.players[1]} ===`, '',
].join('\n');

const NL = '\n';

describe('useTeamKnowledge', () => {
  test('the effective teams start as the enriched inferred teams and carry a fingerprint of the edits', () => {
    const { result } = renderHook(() => useTeamKnowledge(inputs()));
    expect(result.current.effectiveP1Info?.pokemon.map(mon => mon.species)).toEqual(p1Info.pokemon.map(mon => mon.species));
    expect(result.current.effectiveP2Info?.pokemon).toHaveLength(opponentInfo.pokemon.length);
    expect(result.current.editedP1Info).toBeNull();
    expect(result.current.editorSide).toBeNull();
    expect(result.current.setsPanelOpen).toBe(false);
    expect(result.current.setsFingerprint).toBe(JSON.stringify([null, null, '']));
    expect(result.current.replayGenNumber).toBe(9);
  });

  test('usage stats fill guessed moves into the effective team', () => {
    const stats = usageWith(p1Lead, ['Earthquake', 'Swords Dance', 'Scale Shot', 'Fire Fang']);
    const { result } = renderHook(() => useTeamKnowledge(inputs({ usageStats: { stats, loading: false, error: null } })));
    const lead = result.current.effectiveP1Info!.pokemon[0];
    expect(lead.moves.some(move => move.source === 'guessed')).toBe(true);
    expect(lead.item.value).toBe('Loaded Dice');
  });

  test('saving one side keeps it as the edit, closes the editor, and reports both teams', async () => {
    const wired = inputs({ replayWorker: fakeReplayWorkerClient(() => [{ type: 'solveSpreadsResult', entries: [] }]).client });
    const { result } = renderHook(() => useTeamKnowledge(wired));
    act(() => { void result.current.setEditorSide('p1'); });
    await waitFor(() => expect(result.current.editorSide).toBe('p1'));
    expect(result.current.editorSide).toBe('p1');

    const edited = { pokemon: result.current.effectiveP1Info!.pokemon.map(mon => ({ ...mon, item: { value: 'Choice Band', source: 'manual' as const } })) };
    act(() => result.current.saveTeam('p1', edited));
    expect(result.current.editorSide).toBeNull();
    expect(result.current.editedP1Info).toBe(edited);
    expect(result.current.effectiveP1Info).toBe(edited);
    expect(wired.onTeamsEdited).toHaveBeenCalledWith({ p1: edited, p2: result.current.effectiveP2Info });
    expect(result.current.setsFingerprint).not.toBe(JSON.stringify([null, null, '']));
  });

  test.each(['editor', 'sets panel'] as const)('the %s opens when the first spread solve has settled, and closes at once', async kind => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const { client, requests } = fakeReplayWorkerClient(async () => {
      await gate;
      return [{ type: 'solveSpreadsResult', entries: [] }];
    });
    const { result } = renderHook(() => useTeamKnowledge(inputs({
      replayWorker: client, usageStats: { stats: usageWith(p1Lead, ['Earthquake']), loading: false, error: null },
    })));
    const isOpen = () => (kind === 'editor' ? result.current.editorSide === 'p1' : result.current.setsPanelOpen);
    const open = () => (kind === 'editor' ? result.current.setEditorSide('p1') : result.current.setSetsPanelOpen(true));
    const close = () => (kind === 'editor' ? result.current.setEditorSide(null) : result.current.setSetsPanelOpen(false));

    await act(async () => open());
    await waitFor(() => expect(requests.filter(request => request.type === 'solveSpreads')).toHaveLength(1));
    expect(isOpen()).toBe(false);
    await act(async () => release());
    await waitFor(() => expect(isOpen()).toBe(true));
    act(() => close());
    expect(isOpen()).toBe(false);
  });

  test('a new replay forgets the edits', () => {
    const { result, rerender } = renderHook((props: TeamKnowledgeInputs) => useTeamKnowledge(props), { initialProps: inputs() });
    act(() => result.current.saveTeam('p2', result.current.effectiveP2Info!));
    expect(result.current.editedP2Info).not.toBeNull();
    rerender(inputs({ replayData: { ...replayData, id: 'other' } }));
    expect(result.current.editedP2Info).toBeNull();
    expect(result.current.editorSide).toBeNull();
  });

  test('a sets import overlays both sides as manual knowledge, persists per replay, and is restored on the next load', () => {
    const wired = inputs();
    const { result } = renderHook(() => useTeamKnowledge(wired));
    let outcome: string | null = 'unset';
    act(() => { outcome = result.current.applySetsText(setsText(p1Lead)); });
    expect(outcome).toBeNull();
    const lead = result.current.effectiveP1Info!.pokemon[0];
    expect(lead.item).toMatchObject({ value: 'Choice Band', source: 'manual' });
    expect(wired.onTeamsEdited).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(`ps-replay-interceptor:sets:${replayData.id}`)).toContain('Choice Band');

    const restored = renderHook(() => useTeamKnowledge(inputs()));
    expect(restored.result.current.effectiveP1Info!.pokemon[0].item.value).toBe('Choice Band');
  });

  test('a sets import that is routed (a game) hands the checked infos over and overlays, stores and refreshes nothing; a side the text leaves out is null', () => {
    const wired = inputs();
    const { result } = renderHook(() => useTeamKnowledge(wired));
    const route = vi.fn();
    let outcome: string | null = 'unset';
    act(() => { outcome = result.current.applySetsText(setsText(p1Lead), route); });
    expect(outcome).toBeNull();
    expect(route).toHaveBeenCalledTimes(1);
    const { p1, p2 } = route.mock.calls[0][0];
    expect(p1.pokemon[0].item).toMatchObject({ value: 'Choice Band', source: 'manual' });
    expect(p2).toBeNull();
    expect(result.current.editedP1Info).toBeNull();
    expect(wired.onTeamsEdited).not.toHaveBeenCalled();
    expect(localStorage.getItem(`ps-replay-interceptor:sets:${replayData.id}`)).toBeNull();
    act(() => { outcome = result.current.applySetsText('Garchomp @ Leftovers\n- Earthquake', route); });
    expect(outcome).toMatch(/No side headers found/);
    expect(route).toHaveBeenCalledTimes(1);
  });

  test('an import without side headers is refused with the explanation', () => {
    const { result } = renderHook(() => useTeamKnowledge(inputs()));
    let outcome: string | null = null;
    act(() => { outcome = result.current.applySetsText('Garchomp @ Leftovers\n- Earthquake'); });
    expect(outcome).toMatch(/No side headers found/);
    expect(result.current.editedP1Info).toBeNull();

    const empty = renderHook(() => useTeamKnowledge(inputs({ replayData: null, p1Info: null, opponentInfo: null })));
    act(() => { outcome = empty.result.current.applySetsText(setsText(p1Lead)); });
    expect(outcome).toBe('Load a replay first.');
  });

  describe.each(['singles', 'doubles'] as const)('a sets import with values the game does not have (%s)', kind => {
    test('is refused with every value named, and nothing is applied or stored', async () => {
      const fixture = replayFixture(kind);
      const team1 = inferOpponentTeam(fixture.replayData.log, 'p1');
      const team2 = inferOpponentTeam(fixture.replayData.log, 'p2');
      const lead = team1.pokemon[0].species;
      const wired = inputs({
        replayData: fixture.replayData, p1Info: team1, opponentInfo: team2, observations: fixture.observations,
        speedOrders: fixture.speedOrders, hpEvidence: fixture.hpEvidence,
        replayWorker: fakeReplayWorkerClient(() => [{ type: 'solveSpreadsResult', entries: [] }]).client,
      });
      const { result } = renderHook(() => useTeamKnowledge(wired));
      await act(async () => result.current.setSetsPanelOpen(true));
      await waitFor(() => expect(result.current.setsPanelOpen).toBe(true));

      const bad = [
        `=== p1: A ===`, '', `${lead} @ Choice Band`, 'Ability: Foo Bar', '- Moon Landing', '- Sky Cannon', '',
        'Foo Mon', '- Splash', '', `=== p2: B ===`, '',
      ].join(NL);
      let outcome: string | null = null;
      act(() => { outcome = result.current.applySetsText(bad); });
      expect(outcome).toMatch(/Foo Bar/);
      expect(outcome).toMatch(/Moon Landing/);
      expect(outcome).toMatch(/Sky Cannon/);
      expect(outcome).toMatch(/foomon/i);
      expect(result.current.editedP1Info).toBeNull();
      expect(wired.onTeamsEdited).not.toHaveBeenCalled();
      expect(localStorage.getItem(`ps-replay-interceptor:sets:${fixture.replayData.id}`)).toBeNull();

      const legalMove = (await (await import('../../../src/lib/pokemon-options')).getMovePool(lead, 9))[0];
      const good = ['=== p1: A ===', '', `${lead} @ Choice Band`, `- ${legalMove}`, '', '=== p2: B ===', ''].join(NL);
      act(() => { outcome = result.current.applySetsText(good); });
      expect(outcome).toBeNull();
      expect(wired.onTeamsEdited).toHaveBeenCalledTimes(1);
    });
  });

  test('a pasted team reports its match with the replay and applies to the effective team', () => {
    const { result } = renderHook(() => useTeamKnowledge(inputs()));
    act(() => result.current.handleTeamLoad(`${p1Lead} @ Leftovers\nAbility: Rough Skin\n- Earthquake\n- Protect`));
    expect(result.current.teamPasteStatus).toBe('Team loaded (1 Pokémon, 1 match this replay)');
    expect(result.current.teamPasteError).toBeNull();
    expect(result.current.effectiveP1Info!.pokemon[0].item.value).toBe('Leftovers');

    act(() => result.current.handleTeamLoad('Mew @ Leftovers\n- Psychic'));
    expect(result.current.teamPasteStatus).toBe('Team loaded (1 Pokémon, 0 match this replay)');
    expect(result.current.teamPasteError).toMatch(/None of the pasted Pokémon appear in this replay/);
  });

  test('the stats view applies solved spreads once the worker answers', async () => {
    const candidate = { evs: { hp: 0, atk: 252, def: 0, spa: 0, spd: 4, spe: 252 }, nature: 'Jolly' };
    const { client } = fakeReplayWorkerClient(request => (request.type === 'solveSpreads'
      ? [{ type: 'solveSpreadsResult', id: request.id, entries: [[`p1:${p1Lead.toLowerCase().replace(/[^a-z0-9]/g, '')}`, candidate]] }]
      : []));
    const { result } = renderHook(() => useTeamKnowledge(inputs({ replayWorker: client })));
    await result.current.getInferredSpreads();
    await waitFor(() => expect(result.current.solvedSpreads).not.toBeNull());
    expect(result.current.statsP1Info?.pokemon[0].evs.value.atk).toBe(252);
    await expect(result.current.sensitivityTargetsFor('p1')).resolves.toEqual([]);
  });

  describe('the item probes', () => {
    const usageItems = (species: string[], items: string[]): SmogonUsageStats => ({
      format: 'gen9ou', month: 'test', source: 'test',
      pokemon: Object.fromEntries(species.map(name => [toId(name), {
        species: name, rawCount: 100, abilities: [], moves: [], spreads: [],
        items: items.map((value, index) => ({ value, probability: 0.6 - index * 0.1, sourceDetail: 'test' })),
      }])),
    });
    const solved = { evs: { hp: 0, atk: 252, def: 0, spa: 0, spd: 4, spe: 252 }, nature: 'Jolly' };

    test.each([
      { kind: 'singles', body: 'Kingambit', items: ['Leftovers', 'Assault Vest', 'Mental Herb'], answer: { item: 'Choice Scarf', itemReason: 'moved-first' }, settled: [] },
      { kind: 'doubles', body: 'Squirtle', items: ['Life Orb', 'Choice Scarf', 'Sitrus Berry', 'Focus Sash'], answer: { item: 'Focus Sash', itemReason: 'no-boost' }, settled: [{ items: ['Life Orb', 'Choice Scarf'] }] },
      { kind: 'doubles', body: 'Bulbasaur', items: ['Life Orb', 'Choice Scarf', 'Sitrus Berry'], answer: { item: 'Focus Sash', itemReason: 'no-boost' }, settled: [] },
    ] as const)('the $kind probes of $body asked before the spread solve answers read the items it settles', async ({ kind, body, items, answer, settled }) => {
      const fixture = replayFixture(kind);
      const foe = inferOpponentTeam(fixture.replayData.log, 'p2');
      let release: () => void = () => undefined;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const { client, requests } = fakeReplayWorkerClient(async request => {
        await gate;
        return request.type === 'solveSpreads'
          ? [{ type: 'solveSpreadsResult', id: request.id, entries: [[`p2:${toId(body)}`, { ...solved, ...answer }]] }]
          : [];
      });
      const wired = inputs({
        ...fixture, speedOrders: speedOrders, p1Info: inferOpponentTeam(fixture.replayData.log, 'p1'), opponentInfo: foe, replayWorker: client,
        usageStats: { stats: usageItems([body], [...items]), loading: false, error: null },
      });
      const { result } = renderHook(() => useTeamKnowledge(wired));
      expect(result.current.effectiveP2Info!.pokemon.find(mon => mon.species === body)!.item).toMatchObject({ value: items[0], source: 'guessed' });

      const building = result.current.getInferredSpreads();
      const early = result.current.sensitivityTargetsFor('p2');
      await act(async () => release());
      await building;
      await expect(early).resolves.toEqual(settled.map(target => ({ species: body, ...target })));
      await waitFor(() => expect(result.current.solvedSpreads).not.toBeNull());
      await expect(result.current.sensitivityTargetsFor('p2')).resolves.toEqual(await early);
      expect(requests.filter(request => request.type === 'solveSpreads')).toHaveLength(1);
    });
  });
});

describe('useTeamKnowledge, stand-ins for the bodies a side never showed', () => {
  const fixture = (name: string) => JSON.parse(readFileSync(`test/regression/fixtures/${name}.json`, 'utf-8'));
  const sceneLog: string = fixture('smogtours-gen4ou-544639').log;
  const stats = (() => {
    const payload = fixture('stats-gen4ou-trimmed') as { pokemon: Record<string, { count: number; teammates: Record<string, number> }> };
    const pokemon: SmogonUsageStats['pokemon'] = {};
    for (const [name, entry] of Object.entries(payload.pokemon)) {
      pokemon[name.toLowerCase().replace(/[^a-z0-9]/g, '')] = {
        species: name, rawCount: entry.count, abilities: [], items: [], moves: [], spreads: [],
        teammates: Object.entries(entry.teammates).map(([value, probability]) => ({ value, probability, sourceDetail: 'test' })),
      };
    }
    return { format: 'gen4ou', month: 'test', source: 'test', pokemon } as SmogonUsageStats;
  })();

  const sceneInputs = (overrides: Partial<TeamKnowledgeInputs> = {}) => inputs({
    replayData: { ...replayData, id: 'smogtours-gen4ou-544639', format: '[Gen 4] OU', formatid: 'gen4ou', log: sceneLog },
    p1Info: inferOpponentTeam(sceneLog, 'p1'), opponentInfo: inferOpponentTeam(sceneLog, 'p2'),
    usageStats: { stats, loading: false, error: null }, ...overrides,
  });

  test('P1 shows 3 of 6: the panel lists six, the three guesses flagged and last, P2 untouched', () => {
    const { result } = renderHook(wired => useTeamKnowledge(wired), { initialProps: sceneInputs() });
    const p1 = result.current.effectiveP1Info!.pokemon;
    expect(p1).toHaveLength(6);
    expect(p1.slice(0, 3).map(mon => mon.species)).toEqual(['Azelf', 'Gyarados', 'Metagross']);
    expect(p1.map(mon => !!mon.standIn)).toEqual([false, false, false, true, true, true]);
    expect(result.current.effectiveP2Info!.pokemon.some(mon => mon.standIn)).toBe(false);
  });

  test('without the format\'s statistics the panel stays at the three bodies the log shows', () => {
    const { result } = renderHook(wired => useTeamKnowledge(wired), { initialProps: sceneInputs({ usageStats: { stats: null, loading: false, error: null } }) });
    expect(result.current.effectiveP1Info!.pokemon).toHaveLength(3);
  });

  test('a pasted six-body team fills the three open slots with its own sets, and no guess is left', () => {
    const { result } = renderHook(wired => useTeamKnowledge(wired), { initialProps: sceneInputs() });
    const paste = [['Azelf', 'Nasty Plot'], ['Gyarados', 'Dragon Dance'], ['Metagross', 'Meteor Mash'], ['Heatran', 'Fire Blast'], ['Scizor', 'Bullet Punch'], ['Dragonite', 'Outrage']]
      .map(([species, move]) => `${species} @ Leftovers\nAbility: Pressure\n- ${move}`).join('\n\n');
    act(() => result.current.handleTeamLoad(paste));
    const p1 = result.current.effectiveP1Info!.pokemon;
    expect(p1.map(mon => mon.species)).toEqual(['Azelf', 'Gyarados', 'Metagross', 'Heatran', 'Scizor', 'Dragonite']);
    expect(p1.some(mon => mon.standIn)).toBe(false);
    expect(p1[4].moves).toEqual([{ name: 'Bullet Punch', source: 'manual' }]);
    expect(result.current.teamPasteStatus).toBe('Team loaded (6 Pokémon, 3 match this replay)');
  });

  test('a simulator-made Doubles OU log fills both sides to six', () => {
    const { Battle, Teams } = simulator;
    const set = (species: string) => ({
      name: species, species, item: '', ability: '', moves: ['tackle'], nature: '', gender: '',
      evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, level: 100,
    });
    const team = Teams.pack(['Azelf', 'Gyarados', 'Metagross', 'Heatran', 'Latias', 'Tyranitar'].map(set) as never);
    const battle = new Battle({ formatid: 'gen4doublesou' as never, seed: [1, 2, 3, 4], p1: { name: 'a', team }, p2: { name: 'b', team } });
    battle.makeChoices('default', 'default');
    const log = battle.log.join('\n');
    const doubles = sceneInputs({
      replayData: { ...replayData, id: 'gen4doublesou-1', format: '[Gen 4] Doubles OU', formatid: 'gen4doublesou', log },
      p1Info: inferOpponentTeam(log, 'p1'), opponentInfo: inferOpponentTeam(log, 'p2'),
    });
    const { result } = renderHook(wired => useTeamKnowledge(wired), { initialProps: doubles });
    expect(result.current.effectiveP1Info!.pokemon).toHaveLength(6);
    expect(result.current.effectiveP2Info!.pokemon).toHaveLength(6);
    expect(result.current.effectiveP1Info!.pokemon.filter(mon => mon.standIn)).toHaveLength(4);
  });
});

describe.each([
  { label: 'Gen 3 Random Battle', id: 'gen3randombattle-1', missing: 3 },
  { label: 'Gen 9 Random Doubles Battle', id: 'gen9randomdoublesbattle-11', missing: 2 },
])('useTeamKnowledge, random-set stand-ins: $label', ({ id, missing }) => {
  const game = JSON.parse(readFileSync(`packages/replay-core/test/fixtures/random-${id}.json`, 'utf-8')) as {
    formatid: string; log: string; randomSets: Record<string, never>;
  };
  const randomInputs = (withFile: boolean) => inputs({
    replayData: { ...replayData, id, format: game.formatid, formatid: game.formatid, log: game.log },
    p1Info: inferOpponentTeam(game.log, 'p1'), opponentInfo: inferOpponentTeam(game.log, 'p2'),
    setAssumptions: {
      assumptions: withFile ? { format: game.formatid, source: 'test', pokemon: {}, randomSets: game.randomSets } : null,
      loading: false, error: null,
    },
  });

  test('the side that showed fewer bodies gets guesses with the file\'s moves, the other side stays', () => {
    const { result } = renderHook(wired => useTeamKnowledge(wired), { initialProps: randomInputs(true) });
    const p1 = result.current.effectiveP1Info!.pokemon;
    expect(p1).toHaveLength(6);
    expect(p1.filter(mon => mon.standIn)).toHaveLength(missing);
    for (const guess of p1.filter(mon => mon.standIn)) expect(guess.moves.length).toBeGreaterThan(0);
    expect(result.current.effectiveP2Info!.pokemon).toHaveLength(6);
    expect(result.current.effectiveP2Info!.pokemon.some(mon => mon.standIn)).toBe(false);
  });

  test('without the file the panel stays at the bodies the log shows', () => {
    const { result } = renderHook(wired => useTeamKnowledge(wired), { initialProps: randomInputs(false) });
    expect(result.current.effectiveP1Info!.pokemon).toHaveLength(6 - missing);
  });
});

function scene(kind: ReplayKind, replayId?: string) {
  const fixture = replayFixture(kind);
  const replayData = replayId ? { ...fixture.replayData, id: replayId } : fixture.replayData;
  const p1Info = inferOpponentTeam(replayData.log, 'p1');
  const opponentInfo = inferOpponentTeam(replayData.log, 'p2');
  const inputs = (): TeamKnowledgeInputs => ({
    replayData, p1Info, opponentInfo, observations: fixture.observations, speedOrders: fixture.speedOrders, hpEvidence: fixture.hpEvidence,
    usageStats: { stats: null, loading: false, error: null }, setAssumptions: { assumptions: null, loading: false, error: null },
    onTeamsEdited: vi.fn(), replayWorker: fakeReplayWorkerClient(() => []).client,
  });
  const lead = p1Info.pokemon[0].species;
  const importText = (item: string) => [
    `=== p1: ${replayData.players[0]} ===`, '', `${lead} @ ${item}`, 'Ability: Rough Skin', '- Earthquake', '',
    `=== p2: ${replayData.players[1]} ===`, '',
  ].join('\n');
  return { replayData, inputs, importText };
}

const withItem = (info: OpponentTeamInfo, item: string): OpponentTeamInfo => ({
  pokemon: info.pokemon.map((mon, index) => (index === 0 ? { ...mon, item: { value: item, source: 'manual' as const } } : mon)),
});

type Session = ReturnType<typeof mountSession>;
function mountSession(make: () => TeamKnowledgeInputs) {
  const hook = renderHook(() => useTeamKnowledge(make()));
  return {
    ...hook,
    shown: () => ({ p1: hook.result.current.effectiveP1Info, p2: hook.result.current.effectiveP2Info }),
    edit: (side: 'p1' | 'p2', item: string) => act(() => {
      const current = side === 'p1' ? hook.result.current.effectiveP1Info : hook.result.current.effectiveP2Info;
      hook.result.current.saveTeam(side, withItem(current!, item));
    }),
    importText: (text: string) => act(() => { expect(hook.result.current.applySetsText(text)).toBeNull(); }),
  };
}

const reload = (session: Session, make: () => TeamKnowledgeInputs) => { session.unmount(); return mountSession(make); };

describe.each(['singles', 'doubles'] as const)('an edited set survives a reload (%s)', kind => {
  const { replayData, inputs, importText } = scene(kind);
  const leadOf = (session: Session, side: 'p1' | 'p2') => session.shown()[side]!.pokemon[0];

  test('E: an edit made in the editor reloads whole', () => {
    const first = mountSession(inputs);
    first.edit('p2', 'Safety Goggles');
    const showed = first.shown();
    expect(localStorage.getItem(teamEditsKey(replayData.id))).not.toBeNull();
    const second = reload(first, inputs);
    expect(second.shown()).toEqual(showed);
    expect(leadOf(second, 'p2').item).toMatchObject({ value: 'Safety Goggles', source: 'manual' });
    expect(second.result.current.editedP2Info).not.toBeNull();
    expect(second.result.current.setsFingerprint).toBe(first.result.current.setsFingerprint);
  });

  test('E+I: an import after an edit lands on top of it and both reload', () => {
    const first = mountSession(inputs);
    first.edit('p2', 'Safety Goggles');
    first.importText(importText('Choice Band'));
    const showed = first.shown();
    expect(leadOf(first, 'p1').item.value).toBe('Choice Band');
    expect(leadOf(first, 'p2').item.value).toBe('Safety Goggles');
    const second = reload(first, inputs);
    expect(second.shown()).toEqual(showed);
  });

  test('I+E: an edit after an import holds the import and reloads without the stored text', () => {
    const first = mountSession(inputs);
    first.importText(importText('Choice Band'));
    first.edit('p2', 'Safety Goggles');
    const showed = first.shown();
    expect(localStorage.getItem(`ps-replay-interceptor:sets:${replayData.id}`)).toBeNull();
    const second = reload(first, inputs);
    expect(second.shown()).toEqual(showed);
    expect(leadOf(second, 'p1').item.value).toBe('Choice Band');
  });

  test('import, edit, import: a second import after both reloads as the session showed', () => {
    const first = mountSession(inputs);
    first.importText(importText('Choice Band'));
    first.edit('p2', 'Safety Goggles');
    first.importText(importText('Life Orb'));
    const showed = first.shown();
    expect(leadOf(first, 'p1').item.value).toBe('Life Orb');
    const second = reload(first, inputs);
    expect(second.shown()).toEqual(showed);
    expect(leadOf(second, 'p2').item.value).toBe('Safety Goggles');
  });

  test('edit, import, edit: a later edit replaces the import text and the first edit', () => {
    const first = mountSession(inputs);
    first.edit('p2', 'Safety Goggles');
    first.importText(importText('Choice Band'));
    first.edit('p1', 'Leftovers');
    const showed = first.shown();
    expect(localStorage.getItem(`ps-replay-interceptor:sets:${replayData.id}`)).toBeNull();
    const second = reload(first, inputs);
    expect(second.shown()).toEqual(showed);
    expect(leadOf(second, 'p1').item.value).toBe('Leftovers');
    expect(leadOf(second, 'p2').item.value).toBe('Safety Goggles');
  });

  test('a replay with no saved edit loads as before, and another replay id starts clean', () => {
    const plain = mountSession(inputs);
    expect(plain.result.current.editedP1Info).toBeNull();
    expect(plain.result.current.editedP2Info).toBeNull();
    plain.edit('p2', 'Safety Goggles');
    const other = scene(kind, 'another-replay');
    const fresh = reload(plain, other.inputs);
    expect(fresh.result.current.editedP2Info).toBeNull();
    expect(leadOf(fresh, 'p2').item.value).not.toBe('Safety Goggles');
  });

  test('the editor starts from the restored edit, and the edit is not re-written by a plain mount', () => {
    const first = mountSession(inputs);
    first.edit('p2', 'Safety Goggles');
    const stored = localStorage.getItem(teamEditsKey(replayData.id));
    const second = reload(first, inputs);
    expect(localStorage.getItem(teamEditsKey(replayData.id))).toBe(stored);
    expect(second.result.current.effectiveP2Info).toBe(second.result.current.editedP2Info);
  });

  test('a record of another team is ignored and an import text still applies', () => {
    localStorage.setItem(teamEditsKey(replayData.id), JSON.stringify({ version: 1, p1: null, p2: { pokemon: [{ species: 'Magikarp' }] } }));
    localStorage.setItem(`ps-replay-interceptor:sets:${replayData.id}`, importText('Choice Band'));
    const session = mountSession(inputs);
    expect(session.shown().p2!.pokemon.map(mon => mon.species)).not.toContain('Magikarp');
    expect(leadOf(session, 'p1').item.value).toBe('Choice Band');
  });
});

describe.each(['singles', 'doubles'] as const)('reset to inferred sets, %s', kind => {
  const fixture = replayFixture(kind);
  const sides = { p1Info: inferOpponentTeam(fixture.replayData.log, 'p1'), opponentInfo: inferOpponentTeam(fixture.replayData.log, 'p2') };

  test('deletes the stored edit and the import text, shows the inferred sets again and reports them', () => {
    const wired = inputs({ ...fixture, ...sides });
    const { result } = renderHook(() => useTeamKnowledge(wired));
    const inferred = { p1: result.current.effectiveP1Info, p2: result.current.effectiveP2Info };
    expect(result.current.hasEdits).toBe(false);
    act(() => result.current.saveTeam('p2', { pokemon: inferred.p2!.pokemon.map(mon => ({ ...mon, item: { value: 'Safety Goggles', source: 'manual' as const } })) }));
    localStorage.setItem(`ps-replay-interceptor:sets:${fixture.replayData.id}`, 'text');
    expect(result.current.hasEdits).toBe(true);

    act(() => result.current.resetTeams());
    expect(result.current.hasEdits).toBe(false);
    expect(result.current.editedP2Info).toBeNull();
    expect(result.current.effectiveP2Info).toEqual(inferred.p2);
    expect(localStorage.getItem(teamEditsKey(fixture.replayData.id))).toBeNull();
    expect(localStorage.getItem(`ps-replay-interceptor:sets:${fixture.replayData.id}`)).toBeNull();
    expect(wired.onTeamsEdited).toHaveBeenLastCalledWith({ p1: inferred.p1, p2: inferred.p2 }, true);
  });
});

describe('a browser storage that throws', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  test('the app still loads, edits and saves for the session', () => {
    const { inputs, replayData } = scene('singles');
    const mine = (key: string) => key === teamEditsKey(replayData.id) || key === `ps-replay-interceptor:sets:${replayData.id}`;
    const realGet = Storage.prototype.getItem;
    const realSet = Storage.prototype.setItem;
    const realRemove = Storage.prototype.removeItem;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
      if (mine(key)) throw new Error('SecurityError');
      return realGet.call(this, key);
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (mine(key)) throw new Error('QuotaExceededError');
      realSet.call(this, key, value);
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key: string) {
      if (mine(key)) throw new Error('SecurityError');
      realRemove.call(this, key);
    });
    const session = mountSession(inputs);
    expect(session.result.current.editedP2Info).toBeNull();
    session.edit('p2', 'Safety Goggles');
    expect(session.result.current.editedP2Info).not.toBeNull();
    expect(session.result.current.editorSide).toBeNull();
    session.importText(scene('singles').importText('Choice Band'));
    expect(session.shown().p1!.pokemon[0].item.value).toBe('Choice Band');
  });
});

describe.each(['singles', 'doubles', 'vgc'] as const)('the fingerprint names the guessed sets, %s', kind => {
  const fixture = replayFixture(kind);
  const sides = { p1Info: inferOpponentTeam(fixture.replayData.log, 'p1'), opponentInfo: inferOpponentTeam(fixture.replayData.log, 'p2') };
  const species = sides.p1Info.pokemon[0].species;
  const loaded = <T,>(value: T) => ({ ...value, loading: false, error: null });
  const fingerprint = (stats: SmogonUsageStats | null, loading = false, assumptions: SetsFile | null = null) => renderHook(() => useTeamKnowledge(inputs({
    ...fixture, ...sides, usageStats: { ...loaded({ stats }), loading }, setAssumptions: loaded({ assumptions }),
  }))).result.current.setsFingerprint;
  const unguessed = JSON.stringify([null, null, '']);

  test('statistics that guess a set give another fingerprint than none, and the same ones give the same', () => {
    const guessed = fingerprint(usageWith(species, ['Protect', 'Earthquake']));
    expect(guessed).not.toBe(fingerprint(null));
    expect(fingerprint(usageWith(species, ['Protect', 'Earthquake']))).toBe(guessed);
    expect(fingerprint(usageWith(species, ['Protect', 'Swords Dance']))).not.toBe(guessed);
  });

  test('published sets alone change it too', () => {
    const sets: SetsFile = { format: 'gen9ou', source: 'test', pokemon: { [toId(species)]: { species, sourceDetail: 'test', moves: [{ value: 'Protect', sourceDetail: 'test' }] } } };
    expect(fingerprint(null, false, sets)).not.toBe(unguessed);
  });

  test('no data, the empty answers of a capture and statistics without these species give the fingerprint of the edits alone', () => {
    expect(fingerprint(null)).toBe(unguessed);
    expect(fingerprint({ format: 'gen9ou', month: 'test', source: 'test', pokemon: {} }, false, { format: 'gen9ou', source: 'test', pokemon: {} })).toBe(unguessed);
    expect(fingerprint(usageWith('Magikarp', ['Splash']))).toBe(unguessed);
  });

  test('the key order and undefined fields of the data do not change it', () => {
    const stats = usageWith(species, ['Protect', 'Earthquake']);
    const shuffled: SmogonUsageStats = {
      ...stats,
      pokemon: Object.fromEntries(Object.entries(stats.pokemon).map(([id, entry]) =>
        [id, { teammates: undefined, ...Object.fromEntries(Object.entries(entry).reverse()) } as typeof entry])),
    };
    expect(fingerprint(shuffled)).toBe(fingerprint(stats));
  });

  test('it waits for both loads before it names the guesses', () => {
    expect(fingerprint(usageWith(species, ['Protect']), true)).toBe(unguessed);
  });
});


describe('useTeamKnowledge of a new game', () => {
  const PASTE = 'Garchomp\n- Earthquake\n- Protect\n\nSnorlax\n- Body Slam';
  const NONE = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
  const guesses = (species: string) => ({
    species, rawCount: 100, abilities: [], items: [{ value: 'Leftovers', probability: 0.9, sourceDetail: 'test' }],
    spreads: [{ nature: 'Jolly', evs: { ...NONE, hp: 252, spe: 252 }, probability: 0.9, sourceDetail: 'test' }],
    moves: ['Outrage', 'Curse'].map(value => ({ value, probability: 0.8, sourceDetail: 'test' })),
  });
  const usage: SmogonUsageStats = { format: 'test', month: 'test', source: 'test', pokemon: { garchomp: guesses('Garchomp'), snorlax: guesses('Snorlax') } };

  test.each([
    ['singles', 'gen9ou'], ['doubles', 'gen9doublesou'], ['a Custom Game', 'gen9customgame'], ['a doubles Custom Game', 'gen9doublescustomgame'],
    ['Champions singles', 'gen9championsou'], ['Champions VGC', 'gen9championsvgc2026regmc'],
  ])('%s: the page, the built sets and the sensitivity targets hold what the battle plays, no guess (%s)', async (_type, format) => {
    const record = await startNewGame({ format, formatName: format, names: ['Ann', 'Bo'], texts: [PASTE, PASTE], seed: '1,2,3,4' });
    const data = gameReplayData(record);
    const gen = formatRules(format).gen;
    const wired = inputs({
      replayData: data, p1Info: infoOfTeam(record.teams.p1, gen), opponentInfo: infoOfTeam(record.teams.p2, gen), observations: [], speedOrders: [], hpEvidence: [],
      usageStats: { stats: usage, loading: false, error: null },
    });
    const teams = { p1Team: record.teams.p1, p2Team: record.teams.p2 };
    const { result } = renderHook(() => ({ knowledge: useTeamKnowledge(wired), pins: usePinnedTeams(data.id, teams) }));
    const shown = result.current.knowledge.statsP1Info!;
    expect(shown.pokemon.map(mon => mon.moves.map(move => move.name))).toEqual([['Earthquake', 'Protect'], ['Body Slam']]);
    for (const [index, mon] of shown.pokemon.entries()) {
      expect(mon.evs.value).toEqual(record.teams.p1[index].evs);
      expect(mon.nature?.value).toBe('Serious');
      expect(mon.item.value).toBe('');
      expect([mon.evs.source, mon.nature?.source, mon.item.source]).toEqual(['manual', 'manual', 'manual']);
    }
    const battle = await startGameLog({ format, p1Team: record.teams.p1, p2Team: record.teams.p2, seed: record.seed });
    const fromPage = await startGameLog({ format, p1Team: teamOfInfo(shown, record.teams.p1), p2Team: record.teams.p2, seed: record.seed });
    expect(fromPage.bodies.p1).toEqual(battle.bodies.p1);
    const sources = { teamText: '', pinnedTeams: result.current.pins.teams } as unknown as TeamBuildSources;
    expect(await buildReplayTeams(data, sources)).toEqual(teams);
    expect(await act(() => result.current.knowledge.sensitivityTargetsFor('p1'))).toEqual([]);
  }, 60_000);
});
