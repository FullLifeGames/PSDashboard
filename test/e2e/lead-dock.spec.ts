import { test, expect, type Page } from '@playwright/test';
import { fixtureReplay, installReplayEmbedCache, routeOfflineFixtures, startVariationAt } from './helpers';
import { lightEngine, loadDockReplay } from './dock-helpers';

test.beforeAll(installReplayEmbedCache);

test.beforeEach(async ({ page }) => {
  await lightEngine(page);
  await routeOfflineFixtures(page);
});

async function openTurnZero(page: Page): Promise<void> {
  await page.goto('/');
  await loadDockReplay(page, 'gen9doublesou-2693620934', 5);
  await page.locator('.ps-branch-bar button[title^="Turn 0"]').click();
  await expect(page.locator('.ps-lead')).toBeVisible({ timeout: 30_000 });
}

test('the picker stands under the timeline in the dock look, and a pick moves no tile', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1366, height: 768 });
  await openTurnZero(page);
  const lead = page.locator('.ps-lead');
  expect(await page.locator('.ps-main-left').evaluate(left => left.lastElementChild?.classList.contains('ps-lead')), 'the last child of the column').toBe(true);
  const facts = await page.evaluate(() => {
    const root = document.querySelector('.ps-lead') as HTMLElement;
    const sides = [...root.querySelectorAll('.ps-lead-side')].map(side => side.getBoundingClientRect());
    const start = root.querySelector('.ps-dock-bar > .ps-execute-btn') as HTMLElement;
    const above = root.previousElementSibling!.getBoundingClientRect();
    return { top: root.getBoundingClientRect().top, aboveBottom: above.bottom, p1Bottom: sides[0].bottom, p2Top: sides[1].top, startWidth: start.getBoundingClientRect().width, sides: sides.length };
  });
  expect(facts.sides).toBe(2);
  expect(facts.p2Top, 'P2 stands below P1').toBeGreaterThanOrEqual(facts.p1Bottom);
  expect(facts.top - facts.aboveBottom, 'the picker follows the content directly').toBeLessThanOrEqual(16);
  expect(Math.round(facts.startWidth), 'Start fills Execute\'s column').toBe(150);

  const tiles = lead.locator('.ps-lead-side').first().locator('.ps-switchbtn');
  const before = await Promise.all((await tiles.all()).map(tile => tile.boundingBox()));
  await lead.locator('.ps-lead-side').first().locator('.ps-switchbtn:not(.ps-switchbtn-selected)').first().click();
  const after = await Promise.all((await tiles.all()).map(tile => tile.boundingBox()));
  expect(after.map(box => [box!.x, box!.y, box!.width, box!.height]), 'no tile changes its box when a pick lands').toEqual(before.map(box => [box!.x, box!.y, box!.width, box!.height]));
});

test('on a phone the fixed bar scrolls inside, the page does not scroll sideways, and Start starts the game', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await openTurnZero(page);
  const facts = await page.evaluate(() => {
    const bar = document.querySelector('.ps-lead .ps-dock-bar') as HTMLElement;
    return { barHeight: bar.getBoundingClientRect().height, innerHeight: window.innerHeight, scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth };
  });
  expect(facts.barHeight, 'the bar keeps to 60 % of the window').toBeLessThanOrEqual(facts.innerHeight * 0.6 + 1);
  expect(facts.scrollWidth, 'no horizontal scroll').toBeLessThanOrEqual(facts.clientWidth);
  const start = page.locator('.ps-lead .ps-execute-btn');
  const tiles = page.locator('.ps-lead-side').first().locator('.ps-switchbtn');
  const picked = tiles.nth(await tiles.evaluateAll(list => list.findIndex(tile => tile.classList.contains('ps-switchbtn-selected'))));
  await picked.click();
  await expect(start).toBeDisabled();
  await expect(start, 'the tiles under the waiting button do not show through it').toHaveCSS('opacity', '1');
  await picked.click();
  await start.filter({ hasText: 'Play from turn 0' }).click();
  await expect(page.locator('.ps-dock-chip').first()).toBeVisible({ timeout: 60_000 });
});

for (const [name, id] of [['singles', fixtureReplay.id], ['doubles', 'gen9doublesou-2693620934']] as const) {
  test(`${name}: on a phone the question before a play-out from turn 0 stands on screen, clear of the picker`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await loadDockReplay(page, id, 2);
    await startVariationAt(page, 2);
    await page.locator('.ps-branch-bar button[title^="Turn 0"]').click();
    await expect(page.locator('.ps-lead')).toBeVisible({ timeout: 30_000 });
    // A frame that grows between the press and the release would take the button away from the pointer.
    const iframe = page.locator('.ps-iframe-wrap iframe').first();
    await expect(page.frameLocator('.ps-iframe-wrap iframe').first().locator('.replay-controls button').first()).toBeVisible({ timeout: 60_000 });
    let height = -1;
    await expect.poll(async () => {
      const before = height;
      height = (await iframe.boundingBox())!.height;
      return height === before;
    }, { intervals: [500], timeout: 30_000 }).toBe(true);
    await page.getByRole('button', { name: /Let it play out/ }).click();
    const question = page.getByRole('alertdialog');
    await expect(question).toContainText('replace the existing variation from turn 2 (1 turn)?');
    await expect(question).toBeInViewport({ ratio: 1 });
    const expectClear = async (when: string) => {
      const facts = await question.evaluate(banner => ({
        questionEnd: banner.getBoundingClientRect().bottom, pickerTop: document.querySelector('.ps-lead')!.getBoundingClientRect().top,
      }));
      expect(facts.questionEnd, when).toBeLessThanOrEqual(facts.pickerTop);
    };
    await expectClear('after the tap');
    await iframe.evaluate(frame => { frame.style.minHeight = `${frame.getBoundingClientRect().height + 180}px`; });
    await page.waitForTimeout(500);
    await expectClear('after the battle frame above it grew');
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(question).toHaveCount(0);
  });
}
