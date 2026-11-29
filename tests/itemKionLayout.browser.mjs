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

async function checkCombatClearance(page, label, { picker = false, tools = false } = {}) {
  await page.waitForFunction(() => {
    const combat = document.querySelector('[data-item-race-dock]')?.getBoundingClientRect();
    const kion = document.querySelector('.s5-kion-floating')?.getBoundingClientRect();
    return combat && kion && kion.bottom <= combat.top - 8;
  }, null, { timeout: 3000 });
  const geometry = await page.evaluate(() => {
    const rect = node => {
      if (!node) return null;
      const { x, y, width, height, top, bottom } = node.getBoundingClientRect();
      return { x, y, width, height, top, bottom };
    };
    return {
      combat: rect(document.querySelector('[data-item-race-dock]')),
      kion: rect(document.querySelector('.s5-kion-floating')),
      picker: rect(document.querySelector('.wr-kion-picker__panel--floating')),
      tools: [...document.querySelectorAll('.item-tool-launcher, .item-tool-panel')].map(rect),
      parry: [...document.querySelectorAll('.duel-v4-parry, .gip-parry-dial')].map(button => {
        const box = rect(button);
        return { ...box, receivesPointer: document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('button') === button };
      }),
    };
  });
  assert.ok(geometry.combat?.height > 0, `${label}: combat area is visible`);
  assert.ok(geometry.kion.bottom <= geometry.combat.top - 8, `${label}: Kion covers combat controls`);
  if (picker) assert.ok(geometry.picker && geometry.picker.bottom <= geometry.combat.top - 8, `${label}: open picker covers combat controls`);
  if (tools) {
    assert.equal(geometry.tools.length, 3, `${label}: both tool launchers and one active panel are visible`);
    for (const box of geometry.tools) assert.ok(box.bottom <= geometry.combat.top - 8, `${label}: tool overlaps combat controls ${JSON.stringify(box)}`);
  }
  for (const box of geometry.parry) {
    assert.ok(box.width >= 64 && box.height >= 64, `${label}: parry hit area remains at least 64px`);
    assert.equal(box.receivesPointer, true, `${label}: a floating control intercepts parry`);
  }
  return geometry;
}

try {
  browser = await chromium.launch({ executablePath: process.env.WIKI_REVIEW_BROWSER_EXECUTABLE || undefined, headless: true });
  for (const width of [1440, 1024, 390]) {
    const height = width === 390 ? 844 : 1000;
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce', serviceWorkers: 'block' });
    // Fixture modules and approved local WebPs are allowed; every external
    // request (including fonts, analytics and backend services) is blocked.
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    try {
      for (const mode of ['duel', 'group', 'race']) {
        currentCase = { mode, width, height };
        const page = await context.newPage();
        const errors = [];
        const navigations = [];
        let combat;
        page.on('pageerror', error => errors.push(error.message));
        page.on('framenavigated', frame => {
          if (frame === page.mainFrame()) navigations.push(frame.url());
        });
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
          await page.evaluate(() => {
            const trigger = document.querySelector('.wr-kion-picker__trigger');
            window.__itemKionLayoutEvents = [];
            const record = type => {
              const rect = trigger.getBoundingClientRect();
              window.__itemKionLayoutEvents.push({
                type, expanded: trigger.getAttribute('aria-expanded'),
                scrollY, height: innerHeight, top: rect.top, bottom: rect.bottom,
              });
              window.__itemKionLayoutEvents.splice(0, Math.max(0, window.__itemKionLayoutEvents.length - 30));
            };
            window.addEventListener('scroll', () => record('scroll'), true);
            window.addEventListener('resize', () => record('resize'));
            new MutationObserver(() => record('picker-state')).observe(trigger, { attributes: true, attributeFilter: ['aria-expanded'] });
            record('before-open');
          });
          await page.locator('.wr-kion-picker__trigger').click();
          const panel = page.locator('.wr-kion-picker__panel--floating');
          await panel.waitFor({ state: 'visible' });
          const box = await panel.boundingBox();
          assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1,
            `${mode}/${width} picker out of viewport ${JSON.stringify(box)}`);
          const after = await measured.boundingBox();
          assert.equal(after?.height, before?.height, `${mode}/${width} layout expands`);
          // Capture the open portal in the real viewport. Chromium full-page
          // capture can change layout/scroll beyond the viewport and dismiss a
          // trigger-anchored popup; full lobby composition is captured above.
          await page.screenshot({ path: `${evidence}/${mode}-${width}-picker.png`, fullPage: false, animations: 'disabled' });
          assert.equal(await panel.count(), 1, `${mode}/${width} picker closed during viewport capture`);
          await page.getByRole('button', { name: '감정표현 보내기: 좋아!', exact: true }).click();
          await page.getByTestId('sent').filter({ hasText: '전송 1' }).waitFor();
          assert.equal(await panel.count(), 0);
          if (mode !== 'race') {
            assert.equal(await page.locator('[data-item-kion-owner="participant-0"] .s5-kion-reaction').count(), 1);
            assert.equal(await page.locator('[data-item-kion-owner="participant-1"] .s5-kion-reaction').count(), 1);
          } else {
            await page.evaluate(() => window.scrollTo(0, 2400));
            const scrolled = await page.locator('.wr-kion-picker__trigger').boundingBox();
            assert.ok(scrolled && scrolled.y >= 0 && scrolled.y + scrolled.height <= height);
            await page.locator('.wr-kion-picker__trigger').click();
            await panel.waitFor({ state: 'visible' });
            await page.keyboard.press('Escape');
            assert.equal(await panel.count(), 0);
            assert.equal(await page.locator('.wr-kion-picker__trigger:focus').count(), 1);
            await page.locator('#item').click();
            // Incoming warnings are external game events. Fixture controls use
            // programmatic activation so they do not synthesize outside-pointer
            // dismissal of a picker that was already open when an attack arrived.
            await page.locator('.wr-kion-picker__trigger').click();
            await panel.waitFor({ state: 'visible' });
            await page.evaluate(() => document.querySelector('#warn-duel').click());
            const duelCombat = await checkCombatClearance(page, `duel warning/${width}`, { picker: true });
            await page.screenshot({ path: `${evidence}/race-${width}-duel-warning.png`, fullPage: false, animations: 'disabled' });
            await page.locator('.duel-v4-warning button.duel-v4-parry').click();
            await page.getByTestId('parries').filter({ hasText: '패링 1' }).waitFor();
            assert.equal(await page.locator('[data-item-race-dock]').count(), 0);
            await page.evaluate(() => document.querySelector('#tools').click());
            await page.locator('.item-tool-panel').waitFor({ state: 'visible' });
            await page.evaluate(() => document.querySelector('#warn-group').click());
            const groupCombat = await checkCombatClearance(page, `group warning/tools/${width}`, { tools: true });
            await page.screenshot({ path: `${evidence}/race-${width}-group-warning-tools.png`, fullPage: false, animations: 'disabled' });
            assert.equal(await page.locator('.gip-parry-dial').count(), 2);
            await page.locator('.gip-parry-dial').first().click();
            await page.getByTestId('parries').filter({ hasText: '패링 2' }).waitFor();
            await checkCombatClearance(page, `remaining group warning/${width}`, { tools: true });
            await page.locator('.gip-parry-dial').click();
            await page.getByTestId('parries').filter({ hasText: '패링 3' }).waitFor();
            await page.waitForFunction(() => document.querySelector('.s5-kion-floating')?.style.getPropertyValue('--s5-kion-reserved-bottom') === '0px');
            combat = { duel: duelCombat, group: groupCombat, successfulParries: 3 };
          }
          assert.deepEqual(errors, [], `${mode}/${width} runtime errors`);
          results.push({ mode, width, height, ...layout, picker: box, ...(combat && { combat }) });
        } catch (error) {
          const events = await page.evaluate(() => window.__itemKionLayoutEvents || []).catch(() => []);
          currentCase = { ...currentCase, navigations, events };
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
