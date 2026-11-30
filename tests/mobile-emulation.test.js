import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { initSchema } from '../src/db/schema.js';
import { createApp } from '../src/server.js';

// Real-browser phone checks. Why this exists: a real Android Chrome phone showed the 10-alert banner as a
// stacked list with unstyled arrows because it held a 7-day-cached OLD app.css. Fresh-context emulation at one
// width never exercised a warm cache, a Samsung "remove animations" setting or a stylesheet that is older than
// the HTML, so it passed. These scenarios cover exactly those gaps.

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_PATH,
    'playwright',
    path.join(here, '../../../node_modules/playwright'),
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      return require(c);
    } catch {
      // try next
    }
  }
  return null;
}
const playwright = loadPlaywright();

const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
const PHONES = [
  { name: 'narrow 360', width: 360, height: 780, dpr: 3 },
  { name: 'galaxy 411', width: 411, height: 890, dpr: 2.6 },
  { name: 'wide 460', width: 460, height: 1000, dpr: 2.4 },
];

function seedAlerts(db, count) {
  const ins = db.prepare(`
    INSERT INTO announcements (
      wp_post_id, slug, published_at, updated_at, title_lt, summary_lt, body_html_lt,
      severity, affected_routes_json, affected_corridor, is_active, effective_from,
      effective_until, source_url, translations_json, created_by
    ) VALUES (?, ?, '2026-11-20T08:00:00Z', '2026-11-20T08:00:00Z', ?, 's', '<p>b</p>', 'schedule_change',
      '[]', NULL, 1, NULL, NULL, 'https://example.invalid/x', '{}', 'test')`);
  for (let i = 0; i < count; i += 1) {
    ins.run(9000 + i, `mobile-emu-${i}`, `Tvarkaraščio pakeitimas ${i} — ilgesnis pavadinimas, kuris turi sutilpti telefone`);
  }
}

// A stylesheet "older than the HTML": the app.css a phone cached before the carousel existed.
function staleCss(css) {
  return css
    .split('}')
    .filter((rule) => !/top-notice__(viewport|track|slide|nav|toggle|counter|controls|collapsed|expand|chevron)/.test(rule))
    .join('}');
}

async function measure(page) {
  return page.evaluate(() => {
    const bar = document.getElementById('slim-top-alert');
    const slides = [...bar.querySelectorAll('[data-alert-slide]')];
    const counter = bar.querySelector('[data-alert-counter]');
    return {
      slides: slides.length,
      rows: new Set(slides.map((s) => Math.round(s.getBoundingClientRect().top))).size,
      barHeight: Math.round(bar.getBoundingClientRect().height),
      docWidth: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
      counter: counter ? counter.textContent.trim() : '',
    };
  });
}

test('Android Chrome phones: banner is one compact row, rotates, never overflows (fresh, stale-CSS, reduced-motion)', {
  skip: playwright ? false : 'playwright not installed',
  timeout: 180000,
}, async (t) => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initSchema(db);
  seedAlerts(db, 10);
  const app = createApp(db, { baseUrl: 'http://127.0.0.1' });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve({ server: s, baseUrl: `http://127.0.0.1:${s.address().port}` }));
  });
  const browser = await playwright.chromium.launch();
  t.after(async () => {
    await browser.close();
    srv.server.close();
    db.close();
  });
  const realCss = fs.readFileSync(path.join(here, '../public/css/app.css'), 'utf8');

  const scenarios = [
    { label: 'fresh', reducedMotion: 'no-preference', css: null },
    { label: 'reduced-motion (Samsung remove animations)', reducedMotion: 'reduce', css: null },
    { label: 'stale cached CSS', reducedMotion: 'no-preference', css: staleCss(realCss) },
    { label: 'stale cached CSS + reduced-motion', reducedMotion: 'reduce', css: staleCss(realCss) },
  ];

  for (const phone of PHONES) {
    for (const sc of scenarios) {
      const ctx = await browser.newContext({
        userAgent: ANDROID_UA,
        viewport: { width: phone.width, height: phone.height },
        deviceScaleFactor: phone.dpr,
        isMobile: true,
        hasTouch: true,
        reducedMotion: sc.reducedMotion,
      });
      const page = await ctx.newPage();
      if (sc.css) {
        await page.route(/\/css\/app\.css/, (route) => route.fulfill({ status: 200, contentType: 'text/css', body: sc.css }));
      }
      await page.goto(`${srv.baseUrl}/lt/`, { waitUntil: 'networkidle' });
      const before = await measure(page);
      const id = `${phone.name} / ${sc.label}`;
      assert.equal(before.slides, 10, `${id}: expected 10 slides`);
      assert.equal(before.rows, 1, `${id}: all slides must sit in one row, got ${before.rows} rows`);
      assert.ok(before.barHeight <= (sc.css ? 110 : 90), `${id}: banner too tall (${before.barHeight}px)`);
      assert.ok(before.docWidth <= before.viewport, `${id}: horizontal overflow ${before.docWidth} > ${before.viewport}`);
      // autoplay is 6s; wait for one advance (also under reduced motion)
      await page.waitForFunction(
        () => (document.querySelector('[data-alert-counter]')?.textContent || '').trim().startsWith('2'),
        null,
        { timeout: 9000 },
      ).catch(() => {});
      const after = await measure(page);
      assert.ok(/^2\s*\//.test(after.counter), `${id}: carousel did not advance (counter "${after.counter}")`);
      await ctx.close();
    }
  }
});

test('Android Chrome mobile UX: planner form above the fold, walkRadiusM control, and PWA manifest link', {
  skip: playwright ? false : 'playwright not installed',
  timeout: 120000,
}, async (t) => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initSchema(db);
  seedAlerts(db, 3);
  const app = createApp(db, { baseUrl: 'http://127.0.0.1' });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve({ server: s, baseUrl: `http://127.0.0.1:${s.address().port}` }));
  });
  const browser = await playwright.chromium.launch();
  t.after(async () => {
    await browser.close();
    srv.server.close();
    db.close();
  });

  for (const phone of [PHONES[0], PHONES[1]]) {
    const ctx = await browser.newContext({
      userAgent: ANDROID_UA,
      viewport: { width: phone.width, height: phone.height },
      deviceScaleFactor: phone.dpr,
      isMobile: true,
      hasTouch: true,
    });
    const page = await ctx.newPage();
    await page.goto(`${srv.baseUrl}/lt/`, { waitUntil: 'networkidle' });
    const metrics = await page.evaluate(() => {
      const fromInput = document.getElementById('from-input');
      const walkSel = document.getElementById('walk-radius-select');
      const manifest = document.querySelector('link[rel="manifest"]');
      const fRect = fromInput ? fromInput.getBoundingClientRect() : null;
      return {
        docW: document.documentElement.scrollWidth,
        vw: window.innerWidth,
        vh: window.innerHeight,
        fromBottom: fRect ? Math.round(fRect.bottom) : 9999,
        hasWalkSelect: Boolean(walkSel),
        manifestHref: manifest ? manifest.getAttribute('href') : '',
      };
    });
    assert.ok(metrics.docW <= metrics.vw, `${phone.name}: overflow ${metrics.docW} > ${metrics.vw}`);
    assert.ok(metrics.fromBottom <= metrics.vh, `${phone.name}: #from-input below fold (${metrics.fromBottom} > ${metrics.vh})`);
    assert.equal(metrics.hasWalkSelect, true, `${phone.name}: missing #walk-radius-select`);
    assert.equal(metrics.manifestHref, '/manifest.webmanifest?lang=lt');
    await ctx.close();
  }
});
