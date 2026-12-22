import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { test, expect } from '@playwright/test';
import type { ReplayData } from '@fulllifegames/replay-core';
import { SEARCH_REQUESTS, evalStoreFileName } from './eval-store';
import { openReplayAnalysis } from './eval-store-seed';
import { expectFrameAtTurnStart, expectReplaySettled, installReplayEmbedCache, type ReplayWindow } from './helpers';
import { openVariationHistory, variationPanel } from './dock-helpers';

// The game's sweep and the job's finished answer read saved engine results (scripts/capture-eval-store.mjs;
// EVAL_STORE=live runs both live, and the reload half then reads the answer the live job saved).
const here = dirname(fileURLToPath(import.meta.url));
const read = (dir: string, name: string) => JSON.parse(readFileSync(join(here, dir, `${name}.json`), 'utf-8')) as ReplayData;
const engineFixture = (name: string) => read('../../packages/eval-engine/test/fixtures', name);
const feedbackFixture = (name: string) => read('../e2e-feedback/fixtures', name);

test.beforeAll(installReplayEmbedCache);
test.use({ actionTimeout: 60_000 });

const GAMES = [
  { kind: 'singles (Gen 6 OU 649664)', replay: () => engineFixture('smogtours-gen6ou-649664') },
  { kind: 'Champions VGC 2695803506 (doubles, 1 v 1)', replay: () => feedbackFixture('gen9championsvgc2026regmc-2695803506') },
  { kind: 'VGC 2629703929 (doubles, 1 v 2)', replay: () => feedbackFixture('gen9vgc2026regi-2629703929') },
  { kind: 'Doubles OU 912045', replay: () => feedbackFixture('smogtours-gen9doublesou-912045') },
];

const winnerOf = (replay: ReplayData): string => replay.log.match(/\|win\|(.+)/)![1].trim();

const SETTINGS = { mode: 'matrix', depth: 1, samples: 1 };

const bare = (text: string) => text.replace(/ \([^)]*\)/g, '').replace(/ → [^:]+(?=:)/, '').trim();

for (const game of GAMES) {
  test(`${game.kind}: the Endgame row, three steps in order, ▶ Play of a luck path plays to the win`, async ({ page }) => {
    test.setTimeout(1_500_000);
    const replay = game.replay();
    const winner = winnerOf(replay);
    const loser = replay.players.find(name => name !== winner)!;
    const { guard } = await openReplayAnalysis(page, replay, SETTINGS, { seed: evalStoreFileName(replay.id, SETTINGS) });
    const panel = page.locator('.ps-main-right .ps-eval-panel');
    await panel.getByRole('button', { name: 'Analyze game' }).click();
    await guard.race(expect(panel.getByRole('button', { name: 'Re-analyze' })).toBeVisible({ timeout: 700_000 }));
    const review = panel.locator('.ps-eval-review');
    await guard.race(expect(review).toBeVisible({ timeout: 60_000 }));
    await review.getByRole('button', { name: /Game review/ }).click();

    const entry = review.getByRole('button', { name: new RegExp(`^Endgame · T\\d+ · How could ${loser} have won\\?$`) });
    await expect(entry).toBeVisible();
    await expect(review.getByRole('button', { name: /How could .* have won\?/ })).toHaveCount(1);
    guard.assertClean();
    await entry.click();
    const win = review.getByRole('region', { name: `How could ${loser} have won?` });
    await expect(win).toBeVisible();

    const steps = win.locator('[data-step]');
    await guard.race(expect(steps).toHaveCount(3, { timeout: 400_000 }));
    const titles = await steps.locator('.ps-winpaths-step-title').allTextContents();
    expect(titles[0]).toMatch(/^1 · (A stronger play|The best chance)$/);
    expect(titles.slice(1)).toEqual(['2 · Luck', `3 · A mistake by ${winner}`]);
    const sentences = /^(None within 3 turns\.|None within 3 turns at 1 in 1,000 or better\.|Stopped at the search limit; (nothing found so far|the engine proved that .+ wins in \d+ % of the dice \(turn \d+, "How does .+ win from here\?"\))\.)$/;
    const summary: string[] = [];
    for (const kind of ['stronger', 'luck', 'mistake']) {
      const step = win.locator(`[data-step="${kind}"]`);
      const plays = await step.getByRole('button', { name: '▶ Play' }).count();
      if (plays === 0) await expect(step.locator('.ps-winpaths-empty'), `${kind} has a sentence`).toHaveText(sentences);
      else await expect(step.locator('.ps-winpaths-headline'), `${kind} says what it found`).toBeVisible();
      summary.push(`${kind}: ${plays > 0 ? 'found' : (await step.locator('.ps-winpaths-empty').textContent())}`);
    }
    test.info().annotations.push({ type: 'steps', description: `${loser}: ${summary.join(' | ')}` });
    const picker = win.getByRole('group', { name: 'Endgame turn' });
    if (await picker.count() > 0) expect((await picker.getByRole('button').allTextContents())[0]).toMatch(/^T\d+$/);

    await review.getByRole('button', { name: /^Endgame · T\d+/ }).click();
    await expect(win).toHaveCount(0);
    await review.getByRole('button', { name: /^Endgame · T\d+/ }).click();
    await expect(win.locator('[data-step]')).toHaveCount(3, { timeout: 30_000 });
    guard.assertClean();

    await page.reload();
    await expect(page.getByText(replay.players[0], { exact: true }).first()).toBeVisible({ timeout: 30_000 });
    await panel.getByRole('button', { name: 'Analyze game' }).click();
    await guard.race(expect(panel.getByRole('button', { name: 'Re-analyze' })).toBeVisible({ timeout: 700_000 }));
    await review.getByRole('button', { name: /Game review/ }).click();
    await review.getByRole('button', { name: /^Endgame · T\d+/ }).click();
    await expect(win.locator('[data-step]')).toHaveCount(3, { timeout: 30_000 });
    expect(await win.locator('.ps-winpaths-step-title').allTextContents(), 'the reload shows the stored paths').toEqual(titles);
    guard.assertClean();
    guard.pause();

    const luck = win.locator('[data-step="luck"]');
    const play = luck.getByRole('button', { name: '▶ Play' });
    if (await play.count() === 0) return;
    const named = (((await play.getAttribute('title')) ?? '').split('\n').slice(1).filter(line => /^(T\d+|Replacement): /.test(line))).map(line => bare(line.replace(/^(T\d+|Replacement): /, '')));
    await play.click();
    const history = variationPanel(page);
    await expect(history).toContainText(/\d+ turns?/, { timeout: 240_000 });
    await expect(page.locator('.ps-branch-ended').first()).toContainText(`${loser} wins this variation.`, { timeout: 120_000 });
    await openVariationHistory(page);
    const marked = (await page.getByRole('group', { name: 'Forced dice' }).allTextContents()).flatMap(text => text.replace(/^Forced dice/, '').split(/(?=P[12] )/)).map(text => bare(text.replace(/^P[12] /, '')));
    for (const mark of marked.filter(text => text !== '')) expect(named, `the tooltip lists ${mark}`).toContain(mark);

    const frame = (await (await page.locator('iframe[title="Branch Simulation"]').elementHandle())!.contentFrame())!;
    await expectReplaySettled(frame);
    await expect.poll(() => frame.evaluate(() => !!(window as ReplayWindow).Replays?.battle?.ended)).toBe(true);
    await page.locator('.ps-branch-bar button', { hasText: '◀' }).click();
    await expectFrameAtTurnStart(page, frame);
  });
}

const PROOF_GAMES = [
  { kind: 'singles (Gen 6 OU 649664), turn 24', replay: GAMES[0].replay, turn: 24 },
  { kind: 'VGC 2629703929 (doubles), turn 10', replay: GAMES[2].replay, turn: 10 },
];

for (const game of PROOF_GAMES) {
  test(`${game.kind}: the card's "How does X win from here?" shows the proof's line, and ▶ Play plays it to the win`, async ({ page }) => {
    test.setTimeout(900_000);
    const replay = game.replay();
    const { guard } = await openReplayAnalysis(page, replay, SETTINGS, { seed: evalStoreFileName(replay.id, SETTINGS) });
    const panel = page.locator('.ps-main-right .ps-eval-panel');
    await panel.getByRole('button', { name: 'Analyze game' }).click();
    await guard.race(expect(panel.getByRole('button', { name: 'Re-analyze' })).toBeVisible({ timeout: 700_000 }));
    await panel.locator(`svg rect[data-turn="${game.turn}"]`).first().click({ force: true });
    await expect(panel.locator('.ps-eval-analysis')).toContainText(`Turn ${game.turn}`, { timeout: 60_000 });

    const toggle = panel.getByRole('button', { name: /^How does .+ win from here\?$/ });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const player = /How does (.+) win from here\?/.exec(await toggle.innerText())![1];
    await toggle.click();
    const win = panel.getByRole('region', { name: `How does ${player} win?` });
    await guard.race(expect(win.locator('[data-step]')).toHaveCount(1, { timeout: 60_000 }));
    await expect(win.locator('.ps-winpaths-step-title')).toHaveText('The proof\'s line');
    await expect(win.locator('.ps-winpaths-headline')).toContainText(/^The engine proved the win in \d+ % of the dice whatever .+ plays.*is one way to reach it(; the line below wins within \d+ turns?( if .+ rolls\))?)?\./);
    await expect(win.getByRole('group', { name: 'Endgame turn' })).toHaveCount(0);
    guard.assertClean();
    guard.pause();

    await win.getByRole('button', { name: '▶ Play' }).click();
    await expect(variationPanel(page)).toContainText(/\d+ turns?/, { timeout: 240_000 });
    await expect(page.locator('.ps-branch-ended').first()).toContainText(`${player} wins this variation.`, { timeout: 120_000 });
  });
}

test('singles (Gen 6 OU 649664), turn 24: results saved without Smogon data are not read once it guesses Choice Specs, and a proof\'s line plays', async ({ page }) => {
  test.setTimeout(1_500_000);
  const replay = GAMES[0].replay();
  const keldeo = { count: 1000, items: { 'Choice Specs': 1 }, moves: { 'Secret Sword': 1, Scald: 0.9, 'Hydro Pump': 0.8, 'Icy Wind': 0.7 } };
  const { guard } = await openReplayAnalysis(page, replay, SETTINGS, {
    seed: evalStoreFileName(replay.id, SETTINGS),
    smogon: route => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify(route.request().url().endsWith('/stats/gen6ou.json') ? { pokemon: { Keldeo: keldeo } } : {}),
    }),
  });
  const panel = page.locator('.ps-main-right .ps-eval-panel');
  await panel.getByRole('button', { name: 'Analyze game' }).click();
  await expect.poll(() => guard.requests().filter(type => (SEARCH_REQUESTS as readonly string[]).includes(type)).length, { message: 'the sweep searches instead of reading the saved turns', timeout: 120_000 }).toBeGreaterThan(0);
  guard.pause();
  await expect(panel.getByRole('button', { name: 'Re-analyze' })).toBeVisible({ timeout: 1_200_000 });
  await panel.locator('svg rect[data-turn="24"]').first().click({ force: true });
  await expect(panel.locator('.ps-eval-analysis')).toContainText('Turn 24', { timeout: 60_000 });

  const toggle = panel.getByRole('button', { name: /^How does .+ win from here\?$/ });
  if (await toggle.count() === 0) return;
  const player = /How does (.+) win from here\?/.exec(await toggle.innerText())![1];
  await toggle.click();
  const win = panel.getByRole('region', { name: `How does ${player} win?` });
  await win.getByRole('button', { name: '▶ Play' }).click({ timeout: 400_000 });
  await expect(variationPanel(page)).toContainText(/\d+ turns?/, { timeout: 240_000 });
  await expect(page.locator('.ps-branch-ended').first()).toContainText(`${player} wins this variation.`, { timeout: 120_000 });
  await expect(page.getByText(/is disabled for/)).toHaveCount(0);
});

