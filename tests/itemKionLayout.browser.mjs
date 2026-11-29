import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const evidence = resolve(process.env.WIKI_REVIEW_EVIDENCE_DIR || '.temp/review-20261129');
const base = process.env.WIKI_REVIEW_BASE_URL || 'http://127.0.0.1:5174';
const origin = new URL(base).origin;
assert.ok(/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(origin), 'Only a local fixture server is allowed');
await mkdir(evidence, { recursive: true });
const results = [];
let browser;
let currentCase;
let failure;

try {
  browser = await chromium.launch({ executablePath: process.env.WIKI_REVIEW_BROWSER_EXECUTABLE || undefined, headless: true });
  for (const width of [1440, 1024, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
    // Fixture modules and approved local WebPs are allowed; every external
    // request (including fonts, analytics and backend services) is blocked.
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    try {
      for (const mode of ['duel', 'group', 'race']) {
        currentCase = { mode, width };
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        try {
          await page.goto(`${base}/tests/browser-fixtures/item-kion-layout.html?mode=${mode}`, { waitUntil: 'domcontentloaded' });
          await page.locator('.wr-kion-picker__trigger').waitFor();
          await page.locator('.s5-kion-reaction').first().waitFor();
          if (mode === 'race') {
            await page.locator('.wr-exploration-hints summary').click();
            assert.equal(await page.locator('.wr-exploration-hints li').count(), 3, 'All unlocked hint chips render');
            assert.match(await page.locator('.wr-exploration-hints__next').innerText(), /00:42/, 'Next unlock time is visible');
          }
          await page.screenshot({ path: `${evidence}/${mode}-${width}.png`, fullPage: mode !== 'race', animations: 'disabled' });
          const layout = await page.evaluate(() => ({
            overflow: document.documentElement.scrollWidth > innerWidth,
            stickers: [...document.querySelectorAll('.s5-kion-reaction .wr-kion-sticker')].map(node => ({
              width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height,
            })),
            names: [...document.querySelectorAll('.item-room-party .pcard-name')].map(node => ({
              text: node.textContent, width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height,
            })),
            hud: document.querySelector('.wr-race-hud')?.getBoundingClientRect().height,
            search: document.querySelector('.s5-lobby-candidates')?.getBoundingClientRect().width,
            roster: document.querySelector('.item-room-party')?.getBoundingClientRect().width,
          }));
          assert.equal(layout.overflow, false, `${mode}/${width} horizontal overflow`);
          const measured = page.locator(mode === 'race' ? '.wr-race-hud' : '.wr-duel-players, .item-room-party .wr-roster');
          const before = await measured.boundingBox();
          await page.locator('.wr-kion-picker__trigger').click();
          const panel = page.locator('.wr-kion-picker__panel--floating');
          await panel.waitFor({ state: 'visible' });
          const box = await panel.boundingBox();
          assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= 1001,
            `${mode}/${width} picker out of viewport ${JSON.stringify(box)}`);
          const after = await measured.boundingBox();
          assert.equal(after?.height, before?.height, `${mode}/${width} layout expands`);
          await page.screenshot({ path: `${evidence}/${mode}-${width}-picker.png`, fullPage: mode !== 'race', animations: 'disabled' });
          await page.getByRole('button', { name: '감정표현 보내기: 좋아!', exact: true }).click();
          await page.getByTestId('sent').filter({ hasText: '전송 1' }).waitFor();
          assert.equal(await panel.count(), 0);
          if (mode !== 'race') {
            assert.equal(await page.locator('[data-item-kion-owner="participant-0"] .s5-kion-reaction').count(), 1);
            assert.equal(await page.locator('[data-item-kion-owner="participant-1"] .s5-kion-reaction').count(), 1);
          } else {
            await page.evaluate(() => window.scrollTo(0, 2400));
            const scrolled = await page.locator('.wr-kion-picker__trigger').boundingBox();
            assert.ok(scrolled && scrolled.y >= 0 && scrolled.y + scrolled.height <= 1000);
            await page.locator('.wr-kion-picker__trigger').click();
            await panel.waitFor({ state: 'visible' });
            await page.keyboard.press('Escape');
            assert.equal(await panel.count(), 0);
            assert.equal(await page.locator('.wr-kion-picker__trigger:focus').count(), 1);
            await page.locator('#parry').click();
            await page.locator('#item').click();
          }
          assert.deepEqual(errors, [], `${mode}/${width} runtime errors`);
          results.push({ mode, width, ...layout, picker: box });
        } catch (error) {
          await page.screenshot({ path: `${evidence}/${mode}-${width}-failure.png`, fullPage: mode !== 'race', animations: 'disabled', timeout: 5000 }).catch(() => {});
          throw error;
        } finally {
          await page.close();
        }
      }
    } finally {
      await context.close();
    }
  }
} catch (error) {
  failure = { ...currentCase, message: error?.message || String(error) };
  throw error;
} finally {
  const report = { passed: !failure, completedCases: results.length, results, ...(failure && { failure }) };
  try {
    await writeFile(resolve(evidence, 'item-ui-browser-results.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await browser?.close();
  }
}
