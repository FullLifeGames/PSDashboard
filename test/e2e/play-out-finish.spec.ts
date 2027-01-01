import { test, expect, type Frame, type Page } from '@playwright/test';
import { readFileSync } from 'fs';
import { fixturePath, installReplayEmbedCache, routeOfflineFixtures, startVariationAt, waitForExactPickers, type ReplayWindow } from './helpers';

test.beforeAll(installReplayEmbedCache);

// The singles replay hits the 100-turn cap, the doubles replay ends its battle after a dozen turns.
const REPLAYS = [
  ['singles', 'replay.json'],
  ['doubles', 'dock-doublesou-2693620934.json'],
] as const;

const notice = (page: Page) => page.getByText(/Play-out (finished|stopped)/);
const branchIframe = (page: Page) => page.locator('iframe[title="Branch Simulation"]');
const replayIframe = (page: Page) => page.locator('iframe[title="PS Replay"]');
const turnZeroLabel = (page: Page) => page.locator('.ps-branch-bar strong', { hasText: /^T0$/ });

async function load(page: Page, file: string) {
  const replay = JSON.parse(readFileSync(fixturePath(file), 'utf-8')) as { id: string };
  await routeOfflineFixtures(page);
  await page.goto('/');
  await page.locator('input[type="text"]').first().fill(replay.id);
  await page.locator('button', { hasText: /^(Load|Game)( ▾)?$/ }).first().click();
  await expect(page.locator('.ps-branch-bar input[type="range"]')).toBeVisible({ timeout: 60_000 });
}

async function branchFrame(page: Page, iframe = branchIframe(page)): Promise<Frame> {
  const handle = await iframe.elementHandle({ timeout: 120_000 });
  const frame = (await handle!.contentFrame())!;
  await expect.poll(() => frame.evaluate(() => !!(window as ReplayWindow).Replays?.battle), { timeout: 30_000 }).toBe(true);
  return frame;
}

async function frameState(frame: Frame) {
  return frame.evaluate(() => {
    const battle = (window as ReplayWindow).Replays?.battle;
    return { turn: battle?.turn ?? -1, paused: !!battle?.paused, atQueueEnd: !!battle?.atQueueEnd };
  });
}

async function sliderTurn(page: Page): Promise<number> {
  const label = await page.locator('.ps-branch-bar').innerText();
  return Number(/T(\d+)\/\d+/.exec(label)?.[1] ?? -1);
}

async function playHyperfast(frame: Frame) {
  const paused = await frame.evaluate(() => !!(window as ReplayWindow).Replays?.battle?.paused);
  if (paused) await frame.locator('button').filter({ hasText: /^\s*Play\s*$/ }).first().click({ timeout: 10_000 });
  await frame.locator('button').filter({ hasText: /^\s*Hyperfast\s*$/ }).first().click({ timeout: 10_000 });
}

async function playOutFromVariation(page: Page, file: string) {
  await load(page, file);
  await startVariationAt(page, 2);
  const frame = await branchFrame(page);
  await expect(page.locator('.ps-dock-chip').first()).toBeVisible({ timeout: 60_000 });
  await page.getByLabel('Fast play-out').check();
  return frame;
}

test.describe('the end of a play-out', () => {
  for (const [name, file] of REPLAYS) {
    test(`${name}: one play-out from a variation at turn 2, a frame that plays on and Watch from turn N`, async ({ page }) => {
      test.setTimeout(360_000);
      const frame = await playOutFromVariation(page, file);
      await page.locator('button', { hasText: 'Let it play out' }).click();
      await playHyperfast(frame);
      await expect(notice(page)).toBeVisible({ timeout: 180_000 });
      const watch = page.locator('button', { hasText: /Watch from turn \d+/ }).first();
      const watchTurn = Number(/Watch from turn (\d+)/.exec(await watch.innerText())?.[1]);

      await test.step(`${name}: a frame that plays during the run keeps playing from its turn after the notice`, async () => {
        const atNotice = await frameState(frame);
        for (let sample = 0; sample < 6; sample++) {
          await page.waitForTimeout(500);
          const now = await frameState(frame);
          expect(now.turn, `sample ${sample}, at the notice ${JSON.stringify(atNotice)}`).toBeGreaterThanOrEqual(atNotice.turn);
          expect(now.paused && !now.atQueueEnd, `sample ${sample}: ${JSON.stringify(now)}`).toBe(false);
        }
        // Pointer and frame name the same turn: the end position of an ended battle sits one past the last played turn.
        await expect.poll(async () => {
          const [slider, shown] = [await sliderTurn(page), (await frameState(frame)).turn];
          return slider - shown;
        }, { timeout: 10_000, intervals: [250] }).toBeGreaterThanOrEqual(0);
        expect(await sliderTurn(page)).toBeGreaterThanOrEqual(atNotice.turn);
        await expect(branchIframe(page)).toHaveCount(1);
        await expect(page.locator('.ps-line-chip button.on-vari')).toBeVisible();
      });

      await test.step(`${name}: Watch from turn N plays the variation from N while the frame plays past N`, async () => {
        await frame.locator('.speedchooser button[value="normal"]').click({ timeout: 10_000 });
        await frame.evaluate(() => { const battle = (window as ReplayWindow).Replays?.battle as { paused?: boolean; play?: () => void } | undefined; if (battle?.paused) battle.play?.(); });
        await expect.poll(async () => (await frameState(frame)).turn, { timeout: 90_000 }).toBeGreaterThanOrEqual(watchTurn + 2);
        await watch.click();
        await expect.poll(async () => (await frameState(frame)).turn, { timeout: 3000, intervals: [100] }).toBeLessThanOrEqual(watchTurn);
        await expect.poll(async () => {
          const state = await frameState(frame);
          return !state.paused || state.atQueueEnd;
        }, { timeout: 10_000 }).toBe(true);
        await expect.poll(async () => (await frameState(frame)).turn, { timeout: 30_000 }).toBeGreaterThan(watchTurn);
        await expect(branchIframe(page)).toHaveCount(1);
        await expect(page.locator('.ps-line-chip button.on-vari')).toBeVisible();
      });
    });

    test(`${name}: a run from the main line keeps the slider and the frame on the turn it started from`, async ({ page }) => {
      test.setTimeout(240_000);
      await load(page, file);
      await page.locator('.ps-branch-bar input[type="range"]').fill('2');
      await expect(page.locator('.ps-dock-chip').first()).toBeVisible({ timeout: 60_000 });
      const replay = await branchFrame(page, replayIframe(page));
      await expect.poll(async () => (await frameState(replay)).turn).toBe(2);
      await page.getByLabel('Fast play-out').check();
      await page.locator('button', { hasText: 'Let it play out' }).click();

      await expect(page.locator('.ps-playout-progress')).toContainText(/[1-9]\d* turns? played/, { timeout: 120_000 });
      expect(await sliderTurn(page), 'during the run').toBe(2);
      expect((await frameState(replay)).turn, 'during the run').toBe(2);

      await expect(notice(page)).toBeVisible({ timeout: 180_000 });
      await page.waitForTimeout(3000);
      expect(await sliderTurn(page)).toBe(2);
      expect((await frameState(replay)).turn).toBe(2);
      await expect(branchIframe(page)).toHaveCount(0);
      await expect(page.locator('.ps-line-chip button', { hasText: 'Variation' })).toBeVisible();

      await page.getByRole('button', { name: /Watch from turn 2$/ }).click();
      const frame = await branchFrame(page);
      await expect.poll(async () => (await frameState(frame)).turn, { timeout: 10_000, intervals: [50] }).toBe(2);
      // The pointer takes the first turn the variation covers.
      expect(await sliderTurn(page)).toBe(3);
      await expect.poll(async () => (await frameState(frame)).turn, { timeout: 30_000 }).toBeGreaterThan(2);
      await expect(page.locator('.ps-line-chip button.on-vari')).toBeVisible();
    });

    test(`${name}: a stop with a turn in flight sends the frame no play or follow-end command`, async ({ page }) => {
      test.setTimeout(240_000);
      const frame = await playOutFromVariation(page, file);
      await frame.evaluate(() => {
        const w = window as unknown as { __appends: { t: number; playFromTurn?: number; followEnd?: boolean }[] };
        w.__appends = [];
        window.addEventListener('message', event => {
          const data = event.data || {};
          if (data.type === 'ps-append-log') w.__appends.push({ t: Date.now(), playFromTurn: data.playFromTurn, followEnd: data.followEnd });
        });
      });
      await page.evaluate(() => {
        const w = window as unknown as { __stopAt: number | null };
        w.__stopAt = null;
        const observer = new MutationObserver(() => {
          const progress = (document.querySelector('.ps-playout-progress') as HTMLElement | null)?.innerText ?? '';
          const stop = Array.from(document.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Stop');
          if (w.__stopAt === null && /\b3 turns played/.test(progress) && stop) {
            w.__stopAt = 0;
            // A separate task, as a user's click is: the passive effects of the render have run by then.
            setTimeout(() => { w.__stopAt = Date.now(); stop.click(); }, 20);
          }
        });
        observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      });
      await page.locator('button', { hasText: 'Let it play out' }).click();
      await expect(notice(page)).toBeVisible({ timeout: 180_000 });
      const stopAt = await page.evaluate(() => (window as unknown as { __stopAt: number | null }).__stopAt);
      expect(stopAt, 'the run reached three turns').toBeGreaterThan(0);

      const appends = await frame.evaluate(() => (window as unknown as { __appends: { t: number; playFromTurn?: number; followEnd?: boolean }[] }).__appends);
      const late = appends.filter(append => append.t >= (stopAt ?? 0));
      for (const append of late) {
        expect(append.playFromTurn, JSON.stringify(append)).toBeUndefined();
        expect(append.followEnd, JSON.stringify(append)).not.toBe(true);
      }
    });
  }
});

test.describe('a play-out from turn 0', () => {
  for (const [name, file] of REPLAYS) {
    test(`${name}: the view stays on Turn 0 and Watch from turn 0 plays the leads in`, async ({ page }) => {
      test.setTimeout(240_000);
      await load(page, file);
      await page.locator('.ps-branch-bar button[title^="Turn 0"]').click();
      await expect(page.getByText(/team preview: pick each side|pick both leads per side/)).toBeVisible();
      await page.getByLabel('Fast play-out').check();
      await page.locator('button', { hasText: 'Let it play out' }).click();
      await expect(page.locator('.ps-playout-progress')).toContainText(/from turn 0\. [1-9]\d* turns? played/, { timeout: 120_000 });
      await expect(turnZeroLabel(page), 'during the run').toBeVisible();
      await expect(notice(page)).toBeVisible({ timeout: 180_000 });
      const watch = page.getByRole('button', { name: /Watch from turn 0/ });
      await expect(watch).toBeVisible();
      await expect(turnZeroLabel(page)).toBeVisible();
      await expect(branchIframe(page)).toHaveCount(0);
      await expect(page.locator('.ps-line-chip button', { hasText: 'Variation' })).toBeVisible();
      await expect(page.locator('.ps-panel', { hasText: 'Variation moves' })).toContainText('lead');

      await watch.click();
      const frame = await branchFrame(page);
      await expect.poll(async () => (await frameState(frame)).turn, { timeout: 10_000, intervals: [50] }).toBe(0);
      expect(await sliderTurn(page)).toBe(1);
      const log = await frame.evaluate(() => ((window as ReplayWindow).Replays?.battle as { stepQueue?: string[] } | undefined)?.stepQueue ?? []);
      const firstTurn = log.findIndex(line => line.startsWith('|turn|'));
      expect(log.slice(0, firstTurn).some(line => line.startsWith('|teampreview'))).toBe(true);
      expect(log.slice(0, firstTurn).filter(line => line.startsWith('|switch|') || line.startsWith('|drag|')).length).toBeGreaterThanOrEqual(2);
      await expect.poll(async () => (await frameState(frame)).turn, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
      await expect(branchIframe(page)).toHaveCount(1);
      await expect(page.locator('.ps-line-chip button.on-vari')).toBeVisible();
    });
  }
});

test.describe('Stop', () => {
  const stopButton = (page: Page) => page.getByRole('button', { name: 'Stop', exact: true });
  const startButton = (page: Page) => page.getByRole('button', { name: /Let it play out/ });

  async function centre(page: Page) {
    await expect(stopButton(page)).toBeEnabled({ timeout: 60_000 });
    const box = (await stopButton(page).boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }

  async function expectEnded(page: Page, spot: { x: number; y: number }, gesture: string) {
    await expect(notice(page), gesture).toContainText('Play-out stopped', { timeout: 60_000 });
    const under = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button, label')?.textContent ?? null, spot);
    expect(under, `${gesture}: no control stands where Stop stood`).toBeNull();
    await page.waitForTimeout(2000);
    await expect(stopButton(page), `${gesture}: no run started again`).toHaveCount(0);
    await expect(page.getByRole('alertdialog'), gesture).toHaveCount(0);
  }

  for (const [name, file] of REPLAYS) {
    test(`${name}: a double click and a second click after it end a run in the variation panel, and none starts again`, async ({ page }) => {
      test.setTimeout(300_000);
      await load(page, file);
      await startVariationAt(page, 2);
      await expect(page.locator('.ps-variation-panel')).toBeVisible();
      for (const gesture of ['double click', 'two clicks'] as const) {
        await startButton(page).click();
        const spot = await centre(page);
        if (gesture === 'double click') await page.mouse.dblclick(spot.x, spot.y);
        else {
          await page.mouse.click(spot.x, spot.y);
          await page.waitForTimeout(250);
          await page.mouse.click(spot.x, spot.y);
        }
        await expectEnded(page, spot, gesture);
      }
    });

    test(`${name}: a double click on Cancel in the Evaluation panel ends a run from the main line and starts nothing`, async ({ page }) => {
      test.setTimeout(240_000);
      await load(page, file);
      await page.locator('.ps-branch-bar input[type="range"]').fill('2');
      await startButton(page).click();
      const cancel = page.locator('.ps-eval-controls').getByRole('button', { name: 'Cancel' });
      await expect(cancel).toBeEnabled({ timeout: 60_000 });
      const box = (await cancel.boundingBox())!;
      const spot = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await page.mouse.dblclick(spot.x, spot.y);
      await expectEnded(page, spot, 'double click');
      await expect(page.getByRole('checkbox', { name: 'On load' })).not.toBeChecked();
    });

    test(`${name}: on a phone the running play-out and Stop stand on screen after a start on the main line`, async ({ page }) => {
      test.setTimeout(240_000);
      await page.setViewportSize({ width: 390, height: 844 });
      await load(page, file);
      await page.locator('.ps-branch-bar input[type="range"]').fill('2');
      await startButton(page).evaluate(button => button.scrollIntoView({ block: 'start' }));
      await startButton(page).click();
      const run = page.locator('.ps-variation-panel').getByText(/^Engine play-out running/);
      await expect(run).toBeVisible({ timeout: 60_000 });
      await expect(run).toBeInViewport({ ratio: 1 });
      const spot = await centre(page);
      expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.textContent, spot), 'nothing covers Stop').toBe('Stop');
      await page.mouse.click(spot.x, spot.y);
      await expect(notice(page)).toBeVisible({ timeout: 60_000 });
    });
  }
});

for (const [name, file] of REPLAYS) {
  test(`${name}: two clicks on Stop end a play-out from the main line and open no choices`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1366, height: 768 });
    await load(page, file);
    await waitForExactPickers(page, 2);
    await page.getByRole('button', { name: /Let it play out/ }).click();
    const stop = page.locator('.ps-variation-panel').getByRole('button', { name: 'Stop', exact: true });
    await expect(stop).toBeVisible({ timeout: 60_000 });
    const dockTop = async () => (await page.locator('.ps-dock').boundingBox())!.y;
    const box = (await stop.boundingBox())!;
    const click = () => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await click();
    await page.waitForTimeout(250);
    await click();
    await expect(notice(page).first()).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('.ps-dock-chip').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.ps-tray')).toHaveCount(0);
    expect(await dockTop(), 'the dock stands below the clicked point').toBeGreaterThan(box.y + box.height / 2);
    await page.locator('.ps-branch-bar button', { hasText: '▶' }).click();
    await expect(page.getByText('T3/')).toBeVisible();
    await expect.poll(() => page.evaluate(() => {
      const [timeline, dock] = ['.ps-branch-bar', '.ps-dock-log, .ps-dock'].map(part => document.querySelector(part)?.getBoundingClientRect());
      return timeline && dock ? dock.top - timeline.bottom : Infinity;
    }), { message: 'on another turn the dock follows the timeline again' }).toBeLessThanOrEqual(16);
  });
}
