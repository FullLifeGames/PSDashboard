import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import {
  dockChip, dockReplays, fixturePath, installReplayEmbedCache, moveTimeline, openTray, pickMove, routeOfflineFixtures, type DockSlotKey, dockTray,
} from './helpers';
import { evalStoreFileName } from './eval-store';
import { openReplayAnalysis } from './eval-store-seed';
import { lightEngine, loadDockReplay, openVariationHistory, variationPanel } from './dock-helpers';

test.beforeAll(installReplayEmbedCache);

// P2's fourth body is unknown: its bench holds its fielded bodies and the heaviest world's guess, never all six.
const FILE = 'interlude-vgc-2335527677.json';
const P1_BROUGHT = /Clefable|Dusclops|Ursaluna|Gastrodon/;
const P1_HOME = /Torracat|Tsareena/;
const P2_HOME = /Decidueye|Donphan|Grumpig/;

async function load(page: Page) {
  const replay = JSON.parse(readFileSync(fixturePath(FILE), 'utf-8')) as { id: string };
  await routeOfflineFixtures(page);
  await page.route('**/replay.pokemonshowdown.com/**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: readFileSync(fixturePath(FILE), 'utf-8'),
  }));
  await page.goto('/');
  await page.locator('input[type="text"]').first().fill(replay.id);
  await page.locator('button', { hasText: /^(Load|Game)( ▾)?$/ }).first().click();
  await expect(page.locator('.ps-branch-bar input[type="range"]')).toBeVisible({ timeout: 60_000 });
}

const stamp = Date.now();
const log = (text: string) => console.log(`[bench-bring +${Math.round((Date.now() - stamp) / 1000)}s] ${text}`);

async function bench(page: Page, slot: DockSlotKey): Promise<string[]> {
  const tray = await openTray(page, slot);
  await tray.locator('.ps-switchbtn').first().waitFor({ timeout: 8_000 }).catch(() => undefined);
  return (await tray.locator('.ps-switchbtn').allInnerTexts()).map(text => text.replace(/\s+/g, ' ').trim());
}

async function expectBenches(page: Page, label: string, { expectP1 = true } = {}) {
  for (const slot of ['p1a', 'p1b'] as const) {
    const offered = await bench(page, slot);
    log(`${label} ${slot}: ${offered.join(' | ')}`);
    if (expectP1) expect(offered.length, `${label} ${slot}`).toBeGreaterThan(0);
    for (const text of offered) {
      expect(text, `${label} ${slot} offers ${text}`).toMatch(P1_BROUGHT);
      expect(text, `${label} ${slot} offers ${text}`).not.toMatch(P1_HOME);
    }
  }
  const p2 = (await bench(page, 'p2a')).join(' | ');
  log(`${label} p2a: ${p2}`);
  expect(p2, `${label} p2a offers its guess`).toMatch(P2_HOME);
}

async function settleForced(page: Page, label: string) {
  for (let round = 0; round < 6; round++) {
    const forced = page.locator('.ps-dock-chip[data-forced="true"]');
    await forced.first().waitFor({ timeout: 4_000 }).catch(() => undefined);
    if (await forced.count() === 0) return;
    // The chip names its slot as "p10" (side 1, slot 0): the helpers' keys are "p1a".
    const raw = (await forced.first().getAttribute('data-chip')) ?? '';
    const slot = `${raw.slice(0, 2)}${raw[2] === '0' ? 'a' : 'b'}` as DockSlotKey;
    const offered = await bench(page, slot);
    log(`${label} forced ${slot}: ${offered.join(' | ')}`);
    if (slot.startsWith('p1')) for (const text of offered) expect(text, `${label} forced ${slot} offers ${text}`).not.toMatch(P1_HOME);
    await (await openTray(page, slot)).locator('.ps-switchbtn:enabled').first().click();
    await page.waitForTimeout(1_000);
  }
}

async function playTurn(page: Page, label: string) {
  for (const slot of ['p1a', 'p1b', 'p2a', 'p2b'] as const) await pickMove(page, slot);
  log(`${label}: moves picked`);
  await page.locator('.ps-execute-btn').click();
  await expect(page.locator('.ps-execute-btn:not([disabled])')).toBeVisible({ timeout: 60_000 });
  log(`${label}: executed`);
  await settleForced(page, label);
}

async function startAtTurnOne(page: Page) {
  await load(page);
  await moveTimeline(page, 1);
  await expect(page.locator('.ps-dock-status')).toContainText('Choices from the reconstructed position', { timeout: 120_000 });
  log('loaded');
}

test('doubles, bring four: the replay turn offers no body that stayed home', async ({ page }) => {
  test.setTimeout(240_000);
  await startAtTurnOne(page);
  await expectBenches(page, 'replay T1');
  await expect(dockChip(page, 'p1a')).toBeVisible();
});

test('doubles, bring four: the What-if tip, its inner turn and its forced replacement offer no body that stayed home', async ({ page }) => {
  test.setTimeout(420_000);
  await startAtTurnOne(page);
  await playTurn(page, 'variation turn 1');
  await playTurn(page, 'variation turn 2');
  await expectBenches(page, 'variation tip', { expectP1: false });
  await moveTimeline(page, 2);
  await expect(page.getByText('T2/')).toBeVisible();
  await expect(page.locator('.ps-dock-chip').first()).toBeVisible({ timeout: 30_000 });
  await expectBenches(page, 'variation inner turn');
});

const CHAMPIONS_SHORT = 'gen9championsvgc2026regma-2625939941';
const P2_HOME_BODIES = /Kangaskhan|Torkoal/;
const P1_FIELDED = /Farigiraf|Basculegion|Lopunny/;
const P1_CANDIDATES = /Ceruledge|Ninetales|Kingambit/;

test.describe('Champions VGC, P1 short by one body (2625939941)', () => {
  test.use({ viewport: { width: 1366, height: 768 } });

  test.beforeEach(async ({ page }) => {
    await lightEngine(page);
    await routeOfflineFixtures(page);
    await page.goto('/');
    await loadDockReplay(page, CHAMPIONS_SHORT, 1);
  });

  test('P1\'s fourth tile carries the guess mark and the engine panel ranks no body P2 left home', async ({ page }) => {
    test.setTimeout(600_000);
    expect(dockReplays.some(replay => replay.id === CHAMPIONS_SHORT)).toBe(true);
    const tray = await openTray(page, 'p1a');
    const tiles = tray.locator('.ps-switchbtn');
    await tiles.first().waitFor({ timeout: 10_000 });
    const names = (await tiles.locator('.ps-switchbtn-name').allInnerTexts()).map(name => name.trim());
    log(`p1a bench: ${names.join(' | ')}`);
    expect(names.length).toBe(2);
    const marked = tray.locator('.ps-switchbtn', { has: page.locator('.ps-guess-badge') });
    await expect(marked).toHaveCount(1);
    await expect(marked).toContainText(P1_CANDIDATES);
    await expect(marked.locator('.ps-guess-badge')).toHaveAttribute('title', /The log never showed this player's last Pokémon\. The engine plays/);
    await expect(tray.locator('.ps-switchbtn', { hasText: P1_FIELDED }).locator('.ps-guess-badge')).toHaveCount(0);
    const p2 = (await (await openTray(page, 'p2a')).locator('.ps-switchbtn').allInnerTexts()).join(' | ');
    expect(p2).not.toMatch(P2_HOME_BODIES);
    await expect(dockTray(page).locator('.ps-guess-badge')).toHaveCount(0);

    const panel = page.locator('.ps-main-right .ps-eval-panel');
    await panel.locator('button', { hasText: 'Analyze game' }).click();
    await expect(panel.locator('button', { hasText: 'Re-analyze' })).toBeVisible({ timeout: 360_000 });
    await panel.locator('.ps-eval-graph rect[data-turn="1"]').click();
    await expect(panel.locator('.ps-eval-choice').first()).toBeVisible({ timeout: 120_000 });
    const rows = (await panel.locator('.ps-eval-choice').allInnerTexts()).join('\n');
    log(`ranked rows: ${rows.replace(/\s+/g, ' ').slice(0, 400)}`);
    expect(rows).not.toMatch(P2_HOME_BODIES);
  });

  test('Let it play out from turn 1 fields no body P2 left home', async ({ page }) => {
    test.setTimeout(420_000);
    await page.locator('button', { hasText: 'Let it play out' }).click();
    await expect(page.getByText(/Engine is playing both sides from turn 1/)).toBeVisible({ timeout: 120_000 });
    await expect.poll(async () => {
      const body = await page.textContent('body');
      return /Engine is playing both sides from turn 1\. [1-9]/.test(body ?? '') || /after [1-9]\d* turns?/.test(body ?? '');
    }, { timeout: 300_000 }).toBe(true);
    await page.locator('.ps-btn', { hasText: 'Stop' }).click();
    await expect(page.getByText(/Play-out stopped|Play-out finished/)).toBeVisible({ timeout: 60_000 });
    await openVariationHistory(page);
    const history = await variationPanel(page).innerText();
    log(`history: ${history.replace(/\s+/g, ' ').slice(0, 400)}`);
    expect(history).not.toMatch(P2_HOME_BODIES);
  });
});

const here = dirname(fileURLToPath(import.meta.url));
const engineFixture = (name: string) => JSON.parse(readFileSync(join(here, '../../packages/eval-engine/test/fixtures', `${name}.json`), 'utf-8')) as { id: string; players: [string, string] };
const BRING_SETTINGS = { mode: 'auto', depth: 1, samples: 1 };
const BRING_GAMES = [
  { kind: 'VGC 2630452654 (four of six)', id: 'gen9vgc2026regi-2630452654', word: 'four' },
  { kind: 'Battle Stadium Singles 986844 (three of six)', id: 'smogtours-gen9bssregi-986844', word: 'three' },
];

for (const game of BRING_GAMES) {
  test(`${game.kind}: the Turn 0 card folds a bring list that opens with the brought row and fits 1366 and 390 px`, async ({ page }) => {
    test.setTimeout(1_500_000);
    const replay = engineFixture(game.id);
    await page.setViewportSize({ width: 1366, height: 900 });
    const { guard } = await openReplayAnalysis(page, replay, BRING_SETTINGS, { seed: evalStoreFileName(replay.id, BRING_SETTINGS) });
    const panel = page.locator('.ps-main-right .ps-eval-panel');
    await panel.getByRole('button', { name: 'Analyze game' }).click();
    await guard.race(expect(panel.getByRole('button', { name: 'Re-analyze' })).toBeVisible({ timeout: 700_000 }));
    await panel.locator('svg rect[data-turn="0"]').first().click({ force: true });
    await expect(panel.locator('.ps-eval-analysis')).toContainText('Team preview', { timeout: 60_000 });

    const [first, second] = replay.players;
    const fold = (player: string) => panel.getByRole('button', { name: `Which ${game.word} should ${player} have brought?` });
    await expect(fold(first)).toHaveAttribute('aria-expanded', 'false');
    await expect(fold(second)).toHaveAttribute('aria-expanded', 'false');
    await expect(panel.locator('.bring-list')).toHaveCount(0);

    await fold(first).click();
    const list = panel.locator('.bring-list');
    await guard.race(expect(list).toBeVisible({ timeout: 1_200_000 }));
    await expect(fold(first)).toHaveAttribute('aria-expanded', 'true');
    await expect(list.locator('.ps-played-badge')).toHaveText('brought');
    await expect(list.locator('li').first()).toContainText(/^1\./);
    await expect(panel).toContainText(`Ranked against the ${game.word} ${second} brought.`);
    guard.assertClean();

    const lead = game.word === 'four' ? 2 : 1;
    const picked = page.locator('.ps-lead-side').first();
    const tiles = () => picked.locator('button[aria-pressed="true"]').evaluateAll(buttons => buttons.map(button =>
      `${button.querySelector('.ps-switchbtn-name')?.textContent} ${(button.querySelector('.ps-lead-slot')?.textContent ?? 'a').replace(/[34]/, 'back')}`).sort());
    await page.getByRole('button', { name: "Use engine's leads" }).click();
    const brought = await tiles();
    expect(brought).toHaveLength(lead + 2);
    await list.locator('li', { hasText: 'brought' }).locator('button').click();
    expect(await tiles()).toEqual(brought);
    const other = list.locator('li', { hasNotText: 'brought' }).locator('button').first();
    for (const width of [1366, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await other.click();
      await expect.poll(tiles, `at ${width} px`).not.toEqual(brought);
      expect(await tiles()).toHaveLength(lead + 2);
      await page.getByRole('button', { name: "Use engine's leads" }).click();
      await expect.poll(tiles, `back at ${width} px`).toEqual(brought);
    }
    await page.setViewportSize({ width: 1366, height: 900 });

    for (const width of [1366, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const fits = await page.evaluate(() => {
        const box = document.querySelector('.bring-list') as HTMLElement;
        const rows = [...box.querySelectorAll('li')];
        return { list: box.scrollWidth <= box.clientWidth, rows: rows.every(row => row.scrollWidth <= row.clientWidth), page: document.documentElement.scrollWidth <= window.innerWidth };
      });
      expect(fits, `at ${width} px`).toEqual({ list: true, rows: true, page: true });
    }

    await fold(first).click();
    await expect(list).toHaveCount(0);
  });
}
