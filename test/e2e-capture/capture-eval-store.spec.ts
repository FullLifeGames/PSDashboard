import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page } from '@playwright/test';
import type { ReplayData } from '@fulllifegames/replay-core';
import { EVAL_STORE_CAPTURES, EVAL_STORE_DIR, evalStoreFileName, serializeEvalStoreFile, type EvalStoreFile, type EvalStoreRecord } from '../e2e/eval-store';
import { currentTag, openReplayAnalysis, readBringRecords, readEvalStore, readWinPathsRecords } from '../e2e/eval-store-seed';
import { installReplayEmbedCache } from '../e2e/helpers';

const here = dirname(fileURLToPath(import.meta.url));
const only = process.env.EVAL_STORE_ONLY;
const onlyBring = process.env.EVAL_STORE_BRING === '1';

test.beforeAll(installReplayEmbedCache);
test.use({ actionTimeout: 60_000 });

// JSON would turn Infinity or NaN into null, so the seed would differ from the live record.
function findNonFinite(value: unknown, path: string): string | null {
  if (typeof value === 'number') return Number.isFinite(value) ? null : path;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const found = findNonFinite(value[i], `${path}[${i}]`);
      if (found) return found;
    }
  } else if (value && typeof value === 'object') {
    for (const [name, item] of Object.entries(value)) {
      const found = findNonFinite(item, `${path}.${name}`);
      if (found) return found;
    }
  }
  return null;
}

function readReplay(id: string): ReplayData {
  const dirs = ['../../packages/eval-engine/test/fixtures', '../e2e-feedback/fixtures'].map(dir => join(here, dir, `${id}.json`));
  const found = dirs.find(path => existsSync(path));
  if (!found) throw new Error(`No replay fixture ${id}`);
  return JSON.parse(readFileSync(found, 'utf-8')) as ReplayData;
}

// The sweep saves fire and forget: read until the count stands still.
async function settledRecords(page: Page, replayId: string): Promise<EvalStoreRecord[]> {
  let records = await readEvalStore(page, replayId);
  for (let stable = 0; stable < 3;) {
    await page.waitForTimeout(1_000);
    const next = await readEvalStore(page, replayId);
    stable = next.length === records.length ? stable + 1 : 0;
    records = next;
  }
  return records;
}

for (const capture of EVAL_STORE_CAPTURES.filter(entry => (!onlyBring || entry.bring) && (!only || entry.replay === only || evalStoreFileName(entry.replay, entry.settings, entry.turns) === only))) {
  test(`capture ${evalStoreFileName(capture.replay, capture.settings, capture.turns)}`, async ({ page }) => {
    test.setTimeout(1_800_000);
    const replay = readReplay(capture.replay);
    const name = evalStoreFileName(replay.id, capture.settings, capture.turns);
    const target = join(process.cwd(), EVAL_STORE_DIR, name);
    await openReplayAnalysis(page, replay, capture.settings, capture.bring && existsSync(target) ? { seed: name } : {});
    const panel = page.locator('.ps-main-right .ps-eval-panel');
    let records: EvalStoreFile['records'];
    if (capture.turns) {
      // A doubles turn saves its second record seconds after its first: wait for the next position's record too.
      for (const turn of capture.turns) {
        await page.locator('input[type="range"]').fill(String(turn));
        const column = panel.locator(`svg rect[data-turn="${turn}"]`).first();
        if (await column.count() > 0) await column.click({ force: true });
        const analyze = panel.getByRole('button', { name: /^Analyze this position/ });
        await expect(analyze).toBeEnabled({ timeout: 60_000 });
        await analyze.click();
        await expect.poll(async () => {
          const keys = (await readEvalStore(page, replay.id)).map(record => record.key);
          return [turn, turn + 1].every(position => keys.some(key => key.includes(`|${replay.id}:${position}:`)));
        }, { message: `the records of turn ${turn} and ${turn + 1}`, timeout: 600_000, intervals: [2_000] }).toBe(true);
      }
      records = await settledRecords(page, replay.id);
    } else {
      await panel.getByRole('button', { name: 'Analyze game' }).click();
      await expect(panel.getByRole('button', { name: 'Re-analyze' })).toBeVisible({ timeout: 1_500_000 });
      // An Auto sweep keeps no lines on its matrix turns: the app searches them after the report; wait for that stage.
      const stage = panel.locator('.ps-eval-review').getByText(/Finding lines for graded turns: \d+ of \d+/);
      if (await stage.waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false)) await stage.waitFor({ state: 'hidden', timeout: 1_200_000 });
      records = await settledRecords(page, replay.id);
      if (capture.winPaths) {
        const winner = replay.log.match(/\|win\|(.+)/)![1].trim();
        const loser = replay.players.find(name => name !== winner)!;
        const review = panel.locator('.ps-eval-review');
        await review.getByRole('button', { name: /Game review/ }).click();
        await review.getByRole('button', { name: new RegExp(`^Endgame · T\\d+ · How could ${loser} have won\\?$`) }).click();
        await expect(review.getByRole('region', { name: `How could ${loser} have won?` }).locator('[data-step]')).toHaveCount(3, { timeout: 1_200_000 });
        const proofTurns = capture.proofTurns ?? [];
        for (const turn of proofTurns) {
          await panel.locator(`svg rect[data-turn="${turn}"]`).first().click({ force: true });
          await expect(panel.locator('.ps-eval-analysis')).toContainText(`Turn ${turn}`, { timeout: 60_000 });
          await panel.getByRole('button', { name: /^How does .+ win from here\?$/ }).click();
          await expect(panel.getByRole('region', { name: /^How does .+ win\?$/ }).locator('[data-step]')).toHaveCount(1, { timeout: 1_200_000 });
        }
        await expect.poll(async () => (await readWinPathsRecords(page, replay.id)).length, { message: 'the win-paths records', timeout: 60_000 }).toBe(1 + proofTurns.length);
        records = [...records, ...await readWinPathsRecords(page, replay.id)];
      }
    }
    if (capture.bring) {
      await panel.locator('svg rect[data-turn="0"]').first().click({ force: true });
      await expect(panel.locator('.ps-eval-analysis')).toContainText('Team preview', { timeout: 60_000 });
      const lists = panel.locator('.bring-list');
      for (const [index, player] of replay.players.entries()) {
        await panel.getByRole('button', { name: new RegExp(`^Which \\w+ should ${player.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} have brought\\?$`) }).click();
        await expect(lists).toHaveCount(index + 1, { timeout: 1_200_000 });
        await expect(panel.getByRole('progressbar', { name: 'Bring ranking progress' })).toHaveCount(0, { timeout: 1_200_000 });
      }
      await expect.poll(async () => (await readBringRecords(page, replay.id)).length, { message: 'the bring records', timeout: 60_000 }).toBe(2);
      records = [...records, ...await readBringRecords(page, replay.id)];
    }
    expect(records.length, 'the analysis saved records').toBeGreaterThan(0);
    for (const record of records) expect(findNonFinite(record, record.key), 'a saved record that JSON cannot hold').toBeNull();

    const file: EvalStoreFile = {
      format: 1, replay: replay.id, cacheVersion: await currentTag(page), settings: capture.settings, ...(capture.turns ? { turns: capture.turns } : {}), records,
    };
    mkdirSync(dirname(target), { recursive: true });
    const text = serializeEvalStoreFile(file);
    writeFileSync(target, text);
    console.log(`${target}: ${records.length} records, ${(text.length / 1024).toFixed(0)} KiB`);
  });
}
