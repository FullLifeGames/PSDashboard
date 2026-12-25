import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { ReplayData } from '@fulllifegames/replay-core';
import { dockReplays, fixturePath, installReplayEmbedCache, routeOfflineFixtures, startVariationAt } from './helpers';
import { holdSmogon, routeSmogon } from './smogon-routes';
import { failOnResizeLoops, lightEngine, loadDockReplay } from './dock-helpers';

const ID = 'gen9championsvgc2026regma-2625939941';
const FORMAT = '[Gen 9 Champions] VGC 2026 Reg M-B (Bo3)';
const PLAYERS = ['SpiringOcean', 'sigueinventando'];

test.beforeAll(installReplayEmbedCache);
failOnResizeLoops(test);

async function loadLongNames(page: Page): Promise<void> {
  await lightEngine(page);
  await routeOfflineFixtures(page);
  const replay = dockReplays.find(candidate => candidate.id === ID)!;
  // The last route registered answers first, so this one wins over the offline fixtures' for the same replay.
  await page.route('**/replay.pokemonshowdown.com/**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ ...replay, format: FORMAT, players: PLAYERS }),
  }));
  await page.goto('/');
  await loadDockReplay(page, ID, 1);
}

for (const viewport of [{ width: 2560, height: 1290 }, { width: 1366, height: 768 }]) {
  test(`${viewport.width} x ${viewport.height}: the bar's children share one line, the tag holds the full name`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(viewport);
    await loadLongNames(page);
    const tag = page.locator('.ps-topbar-match .ps-format-tag');
    await expect(tag).toHaveText(FORMAT);
    await expect(tag).toHaveAttribute('title', FORMAT);
    const names = page.locator('.ps-topbar-match .ps-player');
    await expect(names).toHaveCount(2);
    for (const [index, name] of PLAYERS.entries()) await expect(names.nth(index)).toHaveAttribute('title', name);

    const facts = await page.evaluate(() => {
      const bar = document.querySelector('.ps-topbar') as HTMLElement;
      const rects = [...bar.children].map(child => child.getBoundingClientRect());
      const clipped = (selector: string) => [...bar.querySelectorAll<HTMLElement>(selector)].map(element => element.scrollWidth > element.clientWidth + 1);
      return {
        count: rects.length, tops: rects.map(rect => rect.top), bottoms: rects.map(rect => rect.bottom),
        tagClipped: clipped('.ps-format-tag')[0], namesClipped: clipped('.ps-player'),
      };
    });
    const message = JSON.stringify(facts);
    expect(facts.count, message).toBeGreaterThanOrEqual(3);
    expect(Math.max(...facts.tops), `the bar's children share one line ${message}`).toBeLessThan(Math.min(...facts.bottoms));
    if (facts.tagClipped) expect(facts.namesClipped, `the names stay whole while the tag clips ${message}`).toEqual([false, false]);
  });
}

for (const [kind, id] of [['VGC', ID], ['Doubles OU', 'gen9doublesou-2693620934']] as const) {
  test(`1280 px, ${kind}: with a variation open the format and both names stay whole`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await lightEngine(page);
    await routeOfflineFixtures(page);
    const replay = dockReplays.find(candidate => candidate.id === id)!;
    await page.route('**/replay.pokemonshowdown.com/**', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ ...replay, format: FORMAT, players: PLAYERS }),
    }));
    await page.goto('/');
    await loadDockReplay(page, id, 1);
    await startVariationAt(page, 1);
    await expect(page.locator('.ps-topbar-position')).toHaveText('Turn 2 · Variation');
    await expect(page.locator('.ps-topbar-match')).not.toContainText(LOADING, { timeout: 30_000 });
    const clipped = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.ps-topbar-match span')]
      .filter(element => element.scrollWidth > element.clientWidth + 1).map(element => element.textContent));
    expect(clipped, 'the spans of the match line that clip their text').toEqual([]);
  });
}

const singlesReplay = JSON.parse(readFileSync(fixturePath('interlude-singles-752301.json'), 'utf-8')) as ReplayData;
const LOADING = /Smogon (stats|sets) loading/;

async function openHeld(page: Page, replay: ReplayData): Promise<() => void> {
  await lightEngine(page);
  await routeOfflineFixtures(page);
  await page.route('**/replay.pokemonshowdown.com/**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(replay),
  }));
  const release = await holdSmogon(page);
  await page.goto(`/?replay=${replay.id}`);
  await expect(page.locator('.ps-loader-toggle')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.ps-topbar-match')).toContainText('loading...');
  return release;
}

const barFacts = (page: Page) => page.evaluate(() => {
  const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
  return { bar: box('.ps-topbar').height, gameTop: box('.ps-loader-toggle').top, tag: box('.ps-topbar-match .ps-format-tag').width };
});

const frameTop = (page: Page) => page.evaluate(() => document.querySelector('.ps-iframe-wrap')!.getBoundingClientRect().top);

const stripFacts = (page: Page) => page.evaluate(() => {
  const strip = document.querySelector('.ps-topbar-status')!;
  const bar = document.querySelector('.ps-topbar')!;
  const others = [...bar.querySelectorAll('*')].filter(element => !strip.contains(element) && !element.contains(strip) && element.getClientRects().length > 0);
  return {
    stripTop: strip.getBoundingClientRect().top, stripBottom: strip.getBoundingClientRect().bottom, barBottom: bar.getBoundingClientRect().bottom,
    frameTop: document.querySelector('.ps-iframe-wrap')!.getBoundingClientRect().top,
    rowBottom: Math.max(...others.map(element => element.getBoundingClientRect().bottom)),
  };
});

const PRESS_SCENES: [string, ReplayData][] = [
  ['singles', singlesReplay],
  ['Doubles OU', dockReplays[1]],
  ['VGC', dockReplays[2]],
];

for (const [kind, replay] of PRESS_SCENES) {
  test(`390 px, ${kind}: a tap on Game that outlasts the Smogon load opens the menu`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const release = await openHeld(page, replay);
    const toggle = page.locator('.ps-loader-toggle');
    const box = (await toggle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    release();
    await expect(page.locator('.ps-topbar-match')).not.toContainText(LOADING, { timeout: 30_000 });
    await expect(page.locator('.ps-topbar-match')).not.toContainText(LOADING);
    await page.mouse.up();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  });
}

for (const [width, kind, replay] of [[390, 'singles', singlesReplay], [1366, 'Champions VGC', dockReplays[3]]] as const) {
  test(`${width} px, ${kind}: the bar keeps its height and the tag its width while the Smogon lines load`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 844 });
    const release = await openHeld(page, width === 1366 ? { ...replay, format: FORMAT, players: PLAYERS } : replay);
    const held = await barFacts(page);
    const strip = await stripFacts(page);
    const frameHeld = strip.frameTop;
    expect(strip.stripTop, `the lines start below the bar's row ${JSON.stringify(strip)}`).toBeGreaterThanOrEqual(strip.rowBottom - 0.5);
    expect(strip.stripBottom, `the lines end inside the bar ${JSON.stringify(strip)}`).toBeLessThanOrEqual(strip.barBottom + 0.5);
    expect(strip.stripBottom, `the lines cover nothing of the battle frame ${JSON.stringify(strip)}`).toBeLessThanOrEqual(strip.frameTop + 0.5);
    release();
    await expect(page.locator('.ps-topbar-match')).not.toContainText(LOADING, { timeout: 30_000 });
    const loaded = await barFacts(page);
    expect(loaded.gameTop, 'the Game button keeps its place').toBe(held.gameTop);
    expect(loaded.tag, 'the tag keeps its width').toBe(held.tag);
    expect(held.bar - loaded.bar, 'the bar grows for the lines only while they load').toBeGreaterThan(10);
    const frameLoaded = await frameTop(page);
    expect(frameHeld - frameLoaded, 'the battle frame moves back up').toBeCloseTo(held.bar - loaded.bar, 0);
  });
}

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`${reducedMotion}: a failed Smogon load shows its text, then goes ${reducedMotion === 'reduce' ? 'without a fade' : 'with a fade'} and stays in the page`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ reducedMotion });
    await page.setViewportSize({ width: 390, height: 844 });
    await lightEngine(page);
    await routeOfflineFixtures(page);
    await routeSmogon(page, route => route.abort());
    await page.goto('/?replay=gen9doublesou-2693620934');
    const strip = page.locator('.ps-topbar-status');
    await expect(strip).toContainText('Smogon stats unavailable', { timeout: 60_000 });
    const seen = await page.evaluate(() => new Promise<number[]>(resolve => {
      const element = document.querySelector('.ps-topbar-status')!;
      const values = new Set<number>();
      const timer = setInterval(() => values.add(Number(getComputedStyle(element).opacity)), 50);
      setTimeout(() => { clearInterval(timer); resolve([...values]); }, 10_000);
    }));
    expect(seen).toContain(1);
    expect(seen).toContain(0);
    const inBetween = seen.some(value => value > 0 && value < 1);
    expect(inBetween, `opacities seen ${JSON.stringify(seen)}`).toBe(reducedMotion === 'no-preference');
    await expect(strip).toHaveText(/Smogon stats unavailable/);
  });
}

for (const [width, reducedMotion] of [[390, 'no-preference'], [1366, 'no-preference'], [390, 'reduce']] as const) {
  test(`${width} px, ${reducedMotion}: a failed Smogon load shows on the line below the bar's row, then the bar gives the line back`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ reducedMotion });
    await page.setViewportSize({ width, height: 844 });
    await lightEngine(page);
    await routeOfflineFixtures(page);
    await routeSmogon(page, route => route.abort());
    await page.goto('/?replay=gen9doublesou-2693620934');
    await expect(page.locator('.ps-topbar-status')).toContainText('Smogon stats unavailable', { timeout: 60_000 });
    const shown = await stripFacts(page);
    const barShown = (await barFacts(page)).bar;
    expect(shown.stripTop, `the line starts below the bar's row ${JSON.stringify(shown)}`).toBeGreaterThanOrEqual(shown.rowBottom - 0.5);
    expect(shown.stripBottom, `the line ends above the frame ${JSON.stringify(shown)}`).toBeLessThanOrEqual(shown.frameTop + 0.5);
    expect(shown.stripBottom, `the line ends inside the bar ${JSON.stringify(shown)}`).toBeLessThanOrEqual(shown.barBottom + 0.5);
    await expect.poll(async () => (await barFacts(page)).bar, { timeout: 15_000 }).toBeLessThan(barShown - 10);
    expect(barShown - (await barFacts(page)).bar, 'the bar gives back the height of the line').toBeLessThan(30);
  });
}

test('390 px: the format, both names and the Smogon status each show whole on a bar that wraps', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const release = await openHeld(page, { ...dockReplays[3], format: FORMAT, players: PLAYERS });
  await expect(page.locator('.ps-topbar-match')).toContainText('Smogon stats loading...');
  const clipped = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.ps-topbar-match span')]
    .filter(element => element.scrollWidth > element.clientWidth + 1).map(element => element.textContent));
  expect(clipped, 'the spans of the match line that clip their text').toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  release();
});

for (const [kind, replay] of [['singles', singlesReplay], ['Doubles OU', dockReplays[1]], ['Champions VGC', dockReplays[3]]] as const) {
  test(`390 px, ${kind}: "vs" never ends a line, it shares one with the second name`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const release = await openHeld(page, { ...replay, format: FORMAT, players: ['PsychedelicDawgII', 'VillagerZz'] });
    release();
    const second = page.locator('.ps-topbar-match .ps-player').nth(1);
    await expect(second).toHaveAttribute('title', 'VillagerZz');
    const tops = await page.evaluate(() => {
      const versus = [...document.querySelectorAll('.ps-topbar-match span')].find(element => element.textContent === 'vs')!;
      const names = document.querySelectorAll('.ps-topbar-match .ps-player');
      const rect = (element: Element) => element.getBoundingClientRect();
      return { vsTop: rect(versus).top, vsBottom: rect(versus).bottom, secondTop: rect(names[1]).top, secondBottom: rect(names[1]).bottom };
    });
    const message = JSON.stringify(tops);
    expect(tops.vsTop, message).toBeLessThan(tops.secondBottom);
    expect(tops.secondTop, message).toBeLessThan(tops.vsBottom);
  });
}

async function openSetupPanel(page: Page, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport);
  await lightEngine(page);
  await routeOfflineFixtures(page);
  await page.goto('/');
  await loadDockReplay(page, 'gen9doublesou-2693620934', 1);
  const button = page.getByRole('button', { name: 'Setup', exact: true });
  await button.click();
  const panel = page.locator('.ps-setup-panel');
  await expect(panel).toBeVisible();
  // `.ps-btn:hover` lifts the button 1 px over 0.1 s, and the click leaves the pointer on it:
  // the pointer leaves and the lift settles before the layout boxes are read.
  await page.mouse.move(2, viewport.height - 2);
  await expect(button).toHaveCSS('transform', 'none');
  const boxes = await page.evaluate(() => {
    const rect = (selector: string) => {
      const box = document.querySelector(selector)!.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
    };
    return { panel: rect('.ps-setup-panel'), button: rect('.ps-setup-toggle'), width: document.documentElement.clientWidth };
  });
  return { panel, boxes, message: JSON.stringify(boxes) };
}

for (const width of [390, 640]) {
  test(`${width} px: the open Setup panel lies inside the window with every control visible`, async ({ page }) => {
    test.setTimeout(120_000);
    const { panel, boxes, message } = await openSetupPanel(page, { width, height: 844 });
    expect(boxes.panel.left, `the panel's left edge ${message}`).toBeGreaterThanOrEqual(0);
    expect(boxes.panel.right, `the panel's right edge ${message}`).toBeLessThanOrEqual(boxes.width);
    expect(boxes.panel.top, `the panel hangs under the button ${message}`).toBeGreaterThanOrEqual(boxes.button.bottom);
    await expect(panel.getByRole('checkbox', { name: 'Animate branch turns' })).toBeVisible();
    await expect(panel.getByRole('checkbox', { name: 'Opponent reads my move' })).toBeVisible();
    await expect(panel.getByLabel('Size')).toBeVisible();
    for (const name of ['Edit Player', 'Edit Opp', 'Import/Export Sets']) await expect(panel.getByRole('button', { name, exact: true })).toBeVisible();
    for (const control of await panel.locator('input, select, button').all()) {
      const box = (await control.boundingBox())!;
      expect(box.x, `a control's left edge ${message}`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `a control's right edge ${message}`).toBeLessThanOrEqual(width);
    }
  });
}

for (const width of [641, 1366]) {
  test(`${width} px: the open Setup panel keeps its place under the button`, async ({ page }) => {
    test.setTimeout(120_000);
    const { boxes, message } = await openSetupPanel(page, { width, height: 768 });
    expect(boxes.panel.right, `the panel's right edge is the button's ${message}`).toBeCloseTo(boxes.button.right, 0);
    expect(boxes.panel.top, `the panel hangs 4 px under the button ${message}`).toBeCloseTo(boxes.button.bottom + 4, 0);
    expect(boxes.panel.left, `the panel stays inside the window ${message}`).toBeGreaterThanOrEqual(0);
  });
}

// The status text is set to the long form before the read (the fixture's branch reads a short turn); no render follows.
test('390 px: the branch status, Game, Setup and the support links do not overlap', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await lightEngine(page);
  await routeOfflineFixtures(page);
  await page.goto('/');
  await loadDockReplay(page, 'gen9doublesou-2693620934', 1);
  await page.locator('.ps-execute-btn').click();
  const status = page.locator('.ps-topbar-actions > .ps-topbar-position');
  await expect(status).toBeVisible({ timeout: 90_000 });
  await status.evaluate(element => { element.textContent = 'Turn 133 · Main line'; });
  const boxes = await page.evaluate(() => {
    const rect = (element: Element) => {
      const box = element.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, text: (element.textContent ?? '').trim().slice(0, 24) };
    };
    const bar = document.querySelector('.ps-topbar')!;
    return [
      ...bar.querySelectorAll('.ps-topbar-actions > span, .ps-topbar-actions button'),
      ...bar.querySelectorAll('.ps-support-links > button, .ps-support-links > a'),
    ].map(rect);
  });
  expect(boxes.length, JSON.stringify(boxes)).toBeGreaterThanOrEqual(5);
  for (let a = 0; a < boxes.length; a++) {
    for (let b = a + 1; b < boxes.length; b++) {
      const across = Math.min(boxes[a].right, boxes[b].right) - Math.max(boxes[a].left, boxes[b].left);
      const down = Math.min(boxes[a].bottom, boxes[b].bottom) - Math.max(boxes[a].top, boxes[b].top);
      expect(across > 1 && down > 1, `"${boxes[a].text}" and "${boxes[b].text}" overlap ${JSON.stringify(boxes)}`).toBe(false);
    }
  }
  for (const box of boxes) expect(box.bottom - box.top, `"${box.text}" stays on one line ${JSON.stringify(boxes)}`).toBeLessThan(30);
});
