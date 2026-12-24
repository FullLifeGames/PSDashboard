import { test, expect, type Frame, type Page } from '@playwright/test';
import { readFileSync } from 'fs';
import {
  dockChip, fixturePath, installReplayEmbedCache, moveTimeline, pickMove, routeOfflineFixtures, startVariationAt,
  type ReplayWindow,
} from './helpers';
import { lightEngine } from './dock-helpers';

test.beforeAll(installReplayEmbedCache);

// A replacement on both sides is an interlude, not a turn. The rows name no species: a play-out's bodies may change.
// The slider ends at the larger of the replay's end and the variation's tip (`sliderMax`).
const DOUBLES = 'interlude-vgc-2335527677.json';
const SINGLES = 'interlude-singles-752301.json';
const HAND = 'dock-doublesou-2693620934.json';

async function load(page: Page, file: string) {
  const replay = JSON.parse(readFileSync(fixturePath(file), 'utf-8')) as { id: string };
  await routeOfflineFixtures(page);
  await page.route('**/replay.pokemonshowdown.com/**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: readFileSync(fixturePath(file), 'utf-8'),
  }));
  await page.goto('/');
  await page.locator('input[type="text"]').first().fill(replay.id);
  await page.locator('button', { hasText: /^(Load|Game)( ▾)?$/ }).first().click();
  await expect(page.locator('.ps-branch-bar input[type="range"]')).toBeVisible({ timeout: 60_000 });
}

async function slider(page: Page): Promise<{ turn: number; max: number }> {
  const input = page.locator('.ps-branch-bar input[type="range"]');
  return { turn: Number(await input.inputValue()), max: Number(await input.getAttribute('max')) };
}

interface FrameBody { name: string; species: string }
async function frameField(page: Page, turn: number): Promise<{ p1: (FrameBody | null)[]; p2: (FrameBody | null)[] }> {
  const handle = await page.locator('iframe[title="Branch Simulation"]').elementHandle({ timeout: 60_000 });
  const frame: Frame = (await handle!.contentFrame())!;
  const read = () => frame.evaluate(() => {
    const battle = (window as ReplayWindow).Replays?.battle as unknown as {
      turn: number; seeking: number | null; sides: { active: ({ name: string; speciesForme: string } | null)[] }[];
    } | undefined;
    if (!battle) return null;
    const side = (index: number) => battle.sides[index].active.map(body => (body ? { name: body.name, species: body.speciesForme } : null));
    return { turn: battle.turn, seeking: battle.seeking, p1: side(0), p2: side(1) };
  });
  await expect.poll(async () => {
    const state = await read();
    return state && state.seeking === null ? state.turn : -1;
  }, { timeout: 30_000, intervals: [250] }).toBe(turn);
  const state = (await read())!;
  return { p1: state.p1, p2: state.p2 };
}

async function dockField(page: Page): Promise<Record<string, string>> {
  const chips = await page.locator('.ps-dock-chip').evaluateAll(elements => elements.map(element => ({
    slot: element.getAttribute('data-chip') ?? '', text: (element as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
  })));
  const bodies: Record<string, string> = {};
  for (const { slot, text } of chips) bodies[slot] = /^P\d[AB]\s+(.+?)\s+·/.exec(text)?.[1] ?? text;
  return bodies;
}

async function expectDockMatchesFrame(page: Page, turn: number, label: string) {
  await moveTimeline(page, turn);
  await expect(page.getByText(`T${turn}/`)).toBeVisible();
  const field = await frameField(page, turn);
  await expect(page.locator('.ps-dock-chip').first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => {
    const dock = await dockField(page);
    const rows: string[] = [];
    (['p1', 'p2'] as const).forEach((side, sideIndex) => field[side].forEach((body, slot) => {
      const chip = dock[`p${sideIndex + 1}${slot}`];
      if (body === null || chip === undefined) return;
      if (!chip.includes(body.name) && !chip.includes(body.species)) rows.push(`${side}${slot}: the dock names ${chip}, the frame ${body.name}`);
    }));
    return rows;
  }, { message: `${label}: dock and frame bodies at T${turn}`, timeout: 30_000, intervals: [500] }).toEqual([]);
  await expect(page.locator('.ps-dock-chip[data-forced="true"]'), `${label}: no replacement asked at T${turn}`).toHaveCount(0);
  await expect(page.locator('.ps-force-switch-note'), `${label}: no replacement note at T${turn}`).toHaveCount(0);
  await expect(page.locator('.ps-execute-btn'), `${label}: Execute Turn at T${turn}`).toBeVisible();
}

test.describe('the dock on the inner turns of a variation with a replacement', () => {
  test('doubles: a play-out of the issue replay, every inner turn shows the frame\'s bodies and the counts read real turns', async ({ page }) => {
    test.setTimeout(420_000);
    await load(page, DOUBLES);
    await moveTimeline(page, 1);
    await expect(page.locator('.ps-dock-status')).toContainText('Choices from the reconstructed position', { timeout: 120_000 });
    const replayEnd = (await slider(page)).max;
    await page.getByLabel('Fast play-out').check();
    await page.locator('button', { hasText: 'Let it play out' }).click();
    const notice = page.getByText(/Play-out (finished|stopped)/);
    await expect(notice).toBeVisible({ timeout: 360_000 });

    const played = Number(/after (\d+) turns?/.exec(await notice.innerText())?.[1] ?? -1);
    const { max } = await slider(page);
    expect(played, 'the turns the notice names').toBeGreaterThan(3);
    expect(max, 'the slider ends at the larger of the replay end and the start turn plus the real turns').toBe(Math.max(replayEnd, 1 + played));
    await expect(page.getByTitle(`Variation: turns 1 to ${1 + played}`), 'the stripe names the real turns').toBeVisible();
    await expect(page.locator('.ps-panel', { hasText: 'Variation moves' })).toContainText(`${played} turns`);
    await page.getByRole('button', { name: /Variation moves/ }).click();
    await expect(page.getByText(/replacement \(P[12]\)/).first()).toBeVisible();

    for (let turn = 2; turn < 1 + played; turn++) await expectDockMatchesFrame(page, turn, 'issue replay');
  });

  test('doubles: a knockout on both sides at turn 6, played by hand, keeps the inner turn right', async ({ page }) => {
    test.setTimeout(420_000);
    await lightEngine(page);
    await load(page, HAND);
    const replayEnd = (await slider(page)).max;
    // Turn 6: Shadow Ball downs Dragonite, Brave Bird downs Sinistcha and its recoil Zapdos: P1A, P1B and P2B replace.
    await moveTimeline(page, 6);
    await expect(page.getByText('T6/')).toBeVisible();
    await expect(page.locator('.ps-dock-status')).toContainText('Choices from the reconstructed position', { timeout: 120_000 });
    await pickMove(page, 'p1b');
    await page.locator('.ps-execute-btn').click();
    await expect(page.locator('.ps-dock-chip[data-forced="true"]:not([inert])')).toHaveCount(3, { timeout: 90_000 });
    for (const slot of ['p1a', 'p1b', 'p2b'] as const) {
      await dockChip(page, slot).click();
      await page.locator('.ps-tray .ps-switchbtn:enabled').first().click();
    }
    await expect(page.locator('.ps-dock-chip[data-forced="true"]')).toHaveCount(0, { timeout: 60_000 });
    for (const slot of ['p1a', 'p1b', 'p2a', 'p2b'] as const) await pickMove(page, slot);
    await page.locator('.ps-execute-btn').click();
    const history = page.locator('.ps-panel', { hasText: 'Variation moves' });
    await expect(history).toContainText('2 turns', { timeout: 60_000 });
    await page.getByRole('button', { name: /Variation moves/ }).click();
    await expect(page.getByText(/replacement \(both sides\)/).first()).toBeVisible();
    expect(await slider(page)).toMatchObject({ max: Math.max(replayEnd, 6 + 2) });
    await expect(page.getByTitle('Variation: turns 6 to 8'), 'the stripe names the real turns').toBeVisible();

    await expectDockMatchesFrame(page, 7, 'doubles knockout on both sides');
  });

  test('singles: a double knockout of Close Combat and poison, played by hand, keeps the inner turn right', async ({ page }) => {
    test.setTimeout(300_000);
    await load(page, SINGLES);
    // Turn 29: Close Combat takes the foe down and poison takes Iron Valiant down, so both sides replace.
    await moveTimeline(page, 29);
    await expect(page.getByText('T29/')).toBeVisible();
    await expect(page.locator('.ps-dock-status')).toContainText('Choices from the reconstructed position', { timeout: 120_000 });
    await pickMove(page, 'p1a', /Close Combat/);
    await pickMove(page, 'p2a');
    await page.locator('.ps-execute-btn').click();
    await expect(page.locator('.ps-dock-chip[data-forced="true"]:not([inert])')).toHaveCount(2, { timeout: 60_000 });
    for (const side of ['p1a', 'p2a'] as const) {
      await dockChip(page, side).click();
      await page.locator('.ps-tray .ps-switchbtn:enabled').first().click();
    }
    await expect(page.locator('.ps-dock-chip[data-forced="true"]')).toHaveCount(0, { timeout: 60_000 });
    await pickMove(page, 'p1a');
    await pickMove(page, 'p2a');
    await page.locator('.ps-execute-btn').click();
    await expect(page.locator('.ps-panel', { hasText: 'Variation moves' })).toContainText('2 turns', { timeout: 60_000 });
    expect(await slider(page)).toMatchObject({ max: 29 + 2 });

    await expectDockMatchesFrame(page, 30, 'singles double knockout');
  });
});

test.describe('a kept variation', () => {
  test('VGC: a reload, Restore variation, and one more turn', async ({ page }) => {
    test.setTimeout(300_000);
    await lightEngine(page);
    await load(page, DOUBLES);
    await startVariationAt(page, 1);
    const moves = page.getByRole('button', { name: /Variation moves · \d+ turns?/ });
    const played = await moves.innerText();

    await load(page, DOUBLES);
    const bar = page.getByRole('status', { name: 'Kept variation' });
    await expect(bar).toContainText('Your variation from turn 1 (1 turn)', { timeout: 30_000 });
    await bar.getByRole('button', { name: 'Restore variation' }).click();
    await expect(moves).toHaveText(played, { timeout: 120_000 });
    await expect(bar).toHaveCount(0);

    for (const slot of ['p1a', 'p1b', 'p2a', 'p2b'] as const) await pickMove(page, slot);
    await page.locator('.ps-execute-btn').click();
    await expect(moves).toContainText('2 turns', { timeout: 60_000 });
  });
});
