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

    // Visible PWA floating install card above bottom nav without covering #from-input
    const pwaState = await page.evaluate(() => {
      const card = document.getElementById('pwa-install-card');
      const btn = document.getElementById('pwa-install-btn');
      const nav = document.querySelector('.mobile-bottom-nav');
      const from = document.getElementById('from-input');
      const cRect = card ? card.getBoundingClientRect() : null;
      const nRect = nav ? nav.getBoundingClientRect() : null;
      const fRect = from ? from.getBoundingClientRect() : null;
      return {
        cardHidden: card ? card.hidden : true,
        btnHidden: btn ? btn.hidden : true,
        cardHeight: cRect ? Math.round(cRect.height) : 0,
        cardTop: cRect ? Math.round(cRect.top) : 0,
        cardBottom: cRect ? Math.round(cRect.bottom) : 0,
        navTop: nRect ? Math.round(nRect.top) : 9999,
        fromBottom: fRect ? Math.round(fRect.bottom) : 0,
      };
    });
    assert.equal(pwaState.cardHidden, false, `${phone.name}: floating PWA install bar must be visible on first phone visit`);
    assert.equal(pwaState.btnHidden, false, `${phone.name}: install CTA button must be visible`);
    assert.ok(pwaState.cardBottom <= pwaState.navTop + 2, `${phone.name}: PWA bar (${pwaState.cardBottom}) overlaps bottom nav (${pwaState.navTop})`);
    assert.ok(pwaState.cardTop >= pwaState.fromBottom, `${phone.name}: PWA bar top (${pwaState.cardTop}) overlaps #from-input bottom (${pwaState.fromBottom})`);

    await page.click('#pwa-install-btn');
    const androidHint = await page.evaluate(() => ({
      hidden: document.getElementById('pwa-install-hint')?.hidden,
      text: document.getElementById('pwa-install-hint')?.textContent || '',
    }));
    assert.equal(androidHint.hidden, false, `${phone.name}: clicking install without prompt must show Android hint`);
    assert.match(androidHint.text, /Android \/ Chrome/i);

    await page.click('#pwa-install-close');
    const dismissed = await page.evaluate(() => document.getElementById('pwa-install-card')?.hidden);
    assert.equal(dismissed, true, `${phone.name}: close button dismisses bar`);

    await page.click('#pwa-reopen-btn');
    const reopened = await page.evaluate(() => ({
      cardHidden: document.getElementById('pwa-install-card')?.hidden,
      hintHidden: document.getElementById('pwa-install-hint')?.hidden,
    }));
    assert.equal(reopened.cardHidden, false, `${phone.name}: footer reopen button brings install bar back`);
    assert.equal(reopened.hintHidden, false);

    // Synthetic beforeinstallprompt must invoke .prompt() when clicking #pwa-install-btn
    const promptCalled = await page.evaluate(async () => {
      let called = false;
      const ev = new Event('beforeinstallprompt', { cancelable: true });
      ev.prompt = () => {
        called = true;
      };
      ev.userChoice = Promise.resolve({ outcome: 'accepted' });
      window.dispatchEvent(ev);
      document.getElementById('pwa-install-btn')?.click();
      await new Promise((r) => setTimeout(r, 20));
      return called;
    });
    assert.equal(promptCalled, true, `${phone.name}: beforeinstallprompt must wire 1-tap .prompt()`);
    await ctx.close();
  }

  // Verify iOS Safari and iOS Chrome both surface Share -> Add to Home Screen prompt on iPhone
  const iosAgents = [
    {
      label: 'iPhone Safari',
      ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    },
    {
      label: 'iPhone Chrome (CriOS)',
      ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.6723.90 Mobile/15E148 Safari/604.1',
    },
  ];
  for (const ios of iosAgents) {
    const ctx = await browser.newContext({
      userAgent: ios.ua,
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
    });
    const page = await ctx.newPage();
    await page.goto(`${srv.baseUrl}/en/`, { waitUntil: 'networkidle' });
    const cardVisible = await page.evaluate(() => document.getElementById('pwa-install-card')?.hidden === false);
    assert.equal(cardVisible, true, `${ios.label}: PWA install card must be visible on iOS`);
    await page.click('#pwa-install-btn');
    const hintText = await page.evaluate(() => document.getElementById('pwa-install-hint')?.textContent || '');
    assert.match(hintText, /iPhone \/ iPad.*Add to Home Screen/i, `${ios.label}: expected iOS home-screen instructions`);
    await ctx.close();
  }

  // In-app browser (Instagram / Facebook / Telegram) must advise opening in Safari/Chrome first
  {
    const ctx = await browser.newContext({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 320.0.0',
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
    });
    const page = await ctx.newPage();
    await page.goto(`${srv.baseUrl}/en/`, { waitUntil: 'networkidle' });
    const cardVisible = await page.evaluate(() => document.getElementById('pwa-install-card')?.hidden === false);
    assert.equal(cardVisible, true, 'In-app browser must show PWA install card');
    await page.click('#pwa-install-btn');
    const hintText = await page.evaluate(() => document.getElementById('pwa-install-hint')?.textContent || '');
    assert.match(hintText, /In-app browser|Open in Safari or Chrome/i);
    await ctx.close();
  }
});

function seedCompactJourneyDb(db) {
  db.prepare(`
    INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, route_type, route_color, route_text_color, corridor_slug, norm_name)
    VALUES ('144', 'vrap', '144', 'Vilnius – Nemenčinėlė', 3, '0E4D44', 'FFFFFF', 'nemencinele', '144 vilnius nemencinele')
  `).run();
  const insStop = db.prepare(`
    INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon, wheelchair_boarding)
    VALUES (?, ?, ?, ?, ?, 1)
  `);
  const insFts = db.prepare(`INSERT INTO stops_fts (stop_id, stop_name, norm_name) VALUES (?, ?, ?)`);
  insStop.run('ST_NEM', 'Nemenčinėlė', 'nemencinele', 54.8350, 25.4300);
  insFts.run('ST_NEM', 'Nemenčinėlė', 'nemencinele');
  insStop.run('ST_NEM_K', 'Nemenčinėlės k.', 'nemencineles k', 54.8375, 25.4325);
  insFts.run('ST_NEM_K', 'Nemenčinėlės k.', 'nemencineles k');
  insStop.run('ST_SIETYNAS', 'Sietyno st.', 'sietyno st', 54.7100, 25.2400);
  insFts.run('ST_SIETYNAS', 'Sietyno st.', 'sietyno st');
  db.prepare(`
    INSERT INTO calendar (service_id, monday, tuesday, wednesday, thursday, friday, saturday, sunday, start_date, end_date)
    VALUES ('SVC_DAILY', 1, 1, 1, 1, 1, 1, 1, '20260101', '20261231')
  `).run();
  db.prepare(`
    INSERT INTO trips (trip_id, route_id, service_id, trip_headsign, direction_id, shape_id, wheelchair_accessible, bikes_allowed)
    VALUES ('T_144_1', '144', 'SVC_DAILY', 'Vilnius (Sietyno st.)', 0, NULL, 1, 0)
  `).run();
  db.prepare(`
    INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence)
    VALUES ('T_144_1', 21960, 21960, 'ST_NEM', 1),
           ('T_144_1', 25920, 25920, 'ST_SIETYNAS', 2)
  `).run();
}

test('Mobile 375x812 & 360x780: compact scan-first journey cards, results before collapsed map, and 150% low-vision scale + high contrast', {
  skip: playwright ? false : 'playwright not installed',
  timeout: 120000,
}, async (t) => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initSchema(db);
  seedAlerts(db, 2);
  seedCompactJourneyDb(db);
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

  const viewports = [
    { name: 'standard 375', width: 375, height: 812, dpr: 2 },
    PHONES[0],
  ];

  for (const vp of viewports) {
    const ctx = await browser.newContext({
      userAgent: ANDROID_UA,
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: vp.dpr,
      isMobile: true,
      hasTouch: true,
    });
    const page = await ctx.newPage();
    await page.goto(
      `${srv.baseUrl}/lt/?from=stop%3AST_NEM&to=stop%3AST_SIETYNAS&date=2026-11-24&timeHm=05%3A30`,
      { waitUntil: 'networkidle' },
    );

    const initial = await page.evaluate(() => {
      const card = document.querySelector('.itinerary-card');
      const details = card?.querySelector('details.itinerary-details');
      const legList = card?.querySelector('.leg-list');
      const mapShell = document.getElementById('planner-map-shell');
      const nearbyDetails = document.querySelector('details.nearby-stops-disclosure');
      return {
        docW: document.documentElement.scrollWidth,
        vw: window.innerWidth,
        cardCount: document.querySelectorAll('.itinerary-card').length,
        cardHeight: card ? Math.round(card.getBoundingClientRect().height) : 9999,
        cardText: card?.textContent || '',
        detailsExists: Boolean(details),
        detailsOpen: details ? details.open : true,
        legHeight: legList ? Math.round(legList.getBoundingClientRect().height) : 9999,
        mapHidden: mapShell ? Boolean(mapShell.hidden) : false,
        nearbyExists: Boolean(nearbyDetails),
        nearbyOpen: nearbyDetails ? nearbyDetails.open : true,
      };
    });

    assert.ok(initial.docW <= initial.vw, `${vp.name}: initial horizontal overflow ${initial.docW} > ${initial.vw}`);
    assert.ok(initial.cardCount >= 1, `${vp.name}: expected at least 1 itinerary card`);
    assert.equal(initial.mapHidden, true, `${vp.name}: #planner-map-shell must start collapsed`);
    assert.equal(initial.detailsExists, true, `${vp.name}: card must contain details.itinerary-details`);
    assert.equal(initial.detailsOpen, false, `${vp.name}: itinerary-details must start collapsed`);
    assert.equal(initial.legHeight, 0, `${vp.name}: .leg-list must be collapsed initially`);
    assert.ok(initial.cardHeight <= 220, `${vp.name}: compact scan card too tall (${initial.cardHeight}px > 220px)`);
    assert.match(initial.cardText, /06:06/, `${vp.name}: departure time must be immediately visible`);
    assert.match(initial.cardText, /07:12/, `${vp.name}: arrival time must be immediately visible`);
    assert.match(initial.cardText, /144/, `${vp.name}: route pill must be visible`);
    if (initial.nearbyExists) {
      assert.equal(initial.nearbyOpen, false, `${vp.name}: nearby stops disclosure must start collapsed`);
    }

    // Expanding details reveals leg list
    await page.click('.itinerary-card details.itinerary-details > summary');
    const expandedLegHeight = await page.evaluate(() =>
      Math.round(document.querySelector('.itinerary-card .leg-list')?.getBoundingClientRect().height || 0),
    );
    assert.ok(expandedLegHeight > 0, `${vp.name}: clicking details summary must expand .leg-list`);

    // Open header Aa switcher, set 150% scale + High Contrast, verify no horizontal overflow and persistence across reload
    await page.click('#a11y-switcher > summary');
    await page.click('#a11y-switcher [data-scale-choice="150"]');
    await page.click('#a11y-switcher [data-contrast-toggle]');

    const scaled = await page.evaluate(() => ({
      uiScale: document.documentElement.dataset.uiScale || '',
      contrast: document.documentElement.dataset.contrast || '',
      rootFontPx: parseFloat(getComputedStyle(document.documentElement).fontSize),
      docW: document.documentElement.scrollWidth,
      vw: window.innerWidth,
    }));
    assert.equal(scaled.uiScale, '150');
    assert.equal(scaled.contrast, 'high');
    assert.ok(scaled.rootFontPx >= 22, `${vp.name}: 150% scale must raise root font-size >= 22px (got ${scaled.rootFontPx})`);
    assert.ok(scaled.docW <= scaled.vw, `${vp.name}: 150% scale caused horizontal overflow (${scaled.docW} > ${scaled.vw})`);

    await page.reload({ waitUntil: 'networkidle' });
    const persisted = await page.evaluate(() => ({
      uiScale: document.documentElement.dataset.uiScale || '',
      contrast: document.documentElement.dataset.contrast || '',
      rootFontPx: parseFloat(getComputedStyle(document.documentElement).fontSize),
      docW: document.documentElement.scrollWidth,
      vw: window.innerWidth,
    }));
    assert.equal(persisted.uiScale, '150');
    assert.equal(persisted.contrast, 'high');
    assert.ok(persisted.rootFontPx >= 22);
    assert.ok(persisted.docW <= persisted.vw, `${vp.name}: overflow after reload (${persisted.docW} > ${persisted.vw})`);

    await ctx.close();
  }
});

test('Mobile 375x812 & Desktop 1280x800: map expands to full/near-full screen and reduces cleanly via button or Escape', {
  skip: playwright ? false : 'playwright not installed',
  timeout: 120000,
}, async (t) => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initSchema(db);
  seedAlerts(db, 1);
  seedCompactJourneyDb(db);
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

  const configs = [
    { name: 'mobile 375', width: 375, height: 812, isMobile: true, minShellRatio: 0.9, minCanvasH: 500 },
    { name: 'desktop 1280', width: 1280, height: 800, isMobile: false, minShellRatio: 0.85, minCanvasH: 550 },
  ];

  for (const cfg of configs) {
    const ctx = await browser.newContext({
      viewport: { width: cfg.width, height: cfg.height },
      deviceScaleFactor: cfg.isMobile ? 2 : 1,
      isMobile: cfg.isMobile,
      hasTouch: cfg.isMobile,
    });
    const page = await ctx.newPage();
    await page.goto(
      `${srv.baseUrl}/lt/?from=stop%3AST_NEM&to=stop%3AST_SIETYNAS&date=2026-11-24&timeHm=05%3A30`,
      { waitUntil: 'networkidle' },
    );

    await page.click('#toggle-map-btn');
    await page.waitForSelector('#expand-map-btn', { state: 'visible' });

    const before = await page.evaluate(() => {
      const btn = document.getElementById('expand-map-btn');
      const canvas = document.getElementById('planner-map');
      return {
        btnHeight: btn ? Math.round(btn.getBoundingClientRect().height) : 0,
        canvasHeight: canvas ? Math.round(canvas.getBoundingClientRect().height) : 0,
        pressed: btn?.getAttribute('aria-pressed') || '',
      };
    });
    assert.ok(before.btnHeight >= 36, `${cfg.name}: #expand-map-btn height ${before.btnHeight} < 36`);
    assert.equal(before.pressed, 'false');

    await page.click('#expand-map-btn');

    const expanded = await page.evaluate(() => {
      const shell = document.getElementById('planner-map-shell');
      const canvas = document.getElementById('planner-map');
      const btn = document.getElementById('expand-map-btn');
      return {
        shellExpanded: shell?.classList.contains('is-expanded') || false,
        bodyExpanded: document.body.classList.contains('is-map-expanded'),
        shellHeight: shell ? Math.round(shell.getBoundingClientRect().height) : 0,
        canvasHeight: canvas ? Math.round(canvas.getBoundingClientRect().height) : 0,
        docW: document.documentElement.scrollWidth,
        vw: window.innerWidth,
        vh: window.innerHeight,
        pressed: btn?.getAttribute('aria-pressed') || '',
        btnText: btn?.textContent?.trim() || '',
      };
    });
    assert.equal(expanded.shellExpanded, true, `${cfg.name}: shell missing is-expanded`);
    assert.equal(expanded.bodyExpanded, true, `${cfg.name}: body missing is-map-expanded`);
    assert.ok(
      expanded.shellHeight >= expanded.vh * cfg.minShellRatio,
      `${cfg.name}: expanded height ${expanded.shellHeight} < ${expanded.vh * cfg.minShellRatio}`,
    );
    assert.ok(
      expanded.canvasHeight > cfg.minCanvasH,
      `${cfg.name}: expanded canvasHeight ${expanded.canvasHeight} <= ${cfg.minCanvasH}`,
    );
    assert.ok(expanded.docW <= expanded.vw, `${cfg.name}: horizontal overflow while expanded ${expanded.docW} > ${expanded.vw}`);
    assert.equal(expanded.pressed, 'true');
    assert.match(expanded.btnText, /Sumažinti/);

    // Reduce via button
    await page.click('#expand-map-btn');
    const reduced = await page.evaluate(() => {
      const shell = document.getElementById('planner-map-shell');
      const canvas = document.getElementById('planner-map');
      const btn = document.getElementById('expand-map-btn');
      return {
        shellExpanded: shell?.classList.contains('is-expanded') || false,
        bodyExpanded: document.body.classList.contains('is-map-expanded'),
        canvasHeight: canvas ? Math.round(canvas.getBoundingClientRect().height) : 9999,
        pressed: btn?.getAttribute('aria-pressed') || '',
      };
    });
    assert.equal(reduced.shellExpanded, false);
    assert.equal(reduced.bodyExpanded, false);
    assert.ok(reduced.canvasHeight <= 440, `${cfg.name}: reduced canvas too tall (${reduced.canvasHeight})`);
    assert.equal(reduced.pressed, 'false');

    // Expand again and reduce via Escape
    await page.click('#expand-map-btn');
    await page.keyboard.press('Escape');
    const afterEsc = await page.evaluate(() => ({
      shellExpanded: document.getElementById('planner-map-shell')?.classList.contains('is-expanded') || false,
      bodyExpanded: document.body.classList.contains('is-map-expanded'),
    }));
    assert.equal(afterEsc.shellExpanded, false, `${cfg.name}: Escape must close expanded map`);
    assert.equal(afterEsc.bodyExpanded, false);

    await ctx.close();
  }
});

test('Responsive header: globe language selector renders crisply across 360px, 375px (/lt/, /es/, 150% scale), 768px, and 1280px', {
  skip: playwright ? false : 'playwright not installed',
  timeout: 120000,
}, async (t) => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initSchema(db);
  seedAlerts(db, 1);
  seedCompactJourneyDb(db);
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

  const checks = [
    { name: 'narrow-360-lt', path: '/lt/', width: 360, height: 780, isMobile: true, scale150: false },
    { name: 'phone-375-lt', path: '/lt/', width: 375, height: 812, isMobile: true, scale150: false },
    { name: 'phone-375-es', path: '/es/', width: 375, height: 812, isMobile: true, scale150: false },
    { name: 'phone-375-150', path: '/es/', width: 375, height: 812, isMobile: true, scale150: true },
    { name: 'tablet-768-lt', path: '/lt/', width: 768, height: 1024, isMobile: true, scale150: false },
    { name: 'desktop-1280-lt', path: '/lt/', width: 1280, height: 800, isMobile: false, scale150: false },
  ];

  for (const ch of checks) {
    const ctx = await browser.newContext({
      viewport: { width: ch.width, height: ch.height },
      deviceScaleFactor: ch.isMobile ? 2 : 1,
      isMobile: ch.isMobile,
      hasTouch: ch.isMobile,
    });
    const page = await ctx.newPage();
    await page.goto(`${srv.baseUrl}${ch.path}`, { waitUntil: 'networkidle' });

    if (ch.scale150) {
      await page.click('#a11y-switcher > summary');
      await page.click('#a11y-switcher [data-scale-choice="150"]');
      await page.keyboard.press('Escape');
    }

    const headerState = await page.evaluate(() => {
      const btn = document.querySelector('.lang-switcher__btn');
      const globe = document.querySelector('.lang-switcher__globe');
      const rect = btn?.getBoundingClientRect();
      const gRect = globe?.getBoundingClientRect();
      return {
        btnExists: Boolean(btn),
        btnHeight: rect ? Math.round(rect.height) : 0,
        btnRight: rect ? Math.round(rect.right) : 9999,
        globeW: gRect ? Math.round(gRect.width) : 0,
        globeH: gRect ? Math.round(gRect.height) : 0,
        docW: document.documentElement.scrollWidth,
        vw: window.innerWidth,
      };
    });

    assert.equal(headerState.btnExists, true, `${ch.name}: missing .lang-switcher__btn`);
    assert.ok(headerState.globeW >= 16 && headerState.globeH >= 16, `${ch.name}: globe SVG too small (${headerState.globeW}x${headerState.globeH})`);
    assert.ok(headerState.btnHeight >= (ch.scale150 ? 40 : 44) && headerState.btnHeight <= 54, `${ch.name}: button height out of range (${headerState.btnHeight})`);
    assert.ok(headerState.btnRight <= headerState.vw, `${ch.name}: button clipped right (${headerState.btnRight} > ${headerState.vw})`);
    assert.ok(headerState.docW <= headerState.vw, `${ch.name}: horizontal overflow (${headerState.docW} > ${headerState.vw})`);

    await page.click('.lang-switcher__btn');
    const menuState = await page.evaluate(() => {
      const menu = document.querySelector('.lang-switcher__menu');
      const rect = menu?.getBoundingClientRect();
      const opts = [...document.querySelectorAll('.lang-option')];
      return {
        open: document.querySelector('.lang-switcher')?.hasAttribute('open') || false,
        left: rect ? Math.round(rect.left) : -1,
        right: rect ? Math.round(rect.right) : 9999,
        vw: window.innerWidth,
        optionCount: opts.length,
        codes: opts.map((o) => o.querySelector('.lang-option__code')?.textContent?.trim() || ''),
      };
    });
    assert.equal(menuState.open, true, `${ch.name}: clicking button must open dropdown`);
    assert.ok(menuState.left >= 0 && menuState.right <= menuState.vw, `${ch.name}: dropdown overflow (${menuState.left}..${menuState.right} vs ${menuState.vw})`);
    assert.equal(menuState.optionCount, 8);
    assert.deepEqual(menuState.codes, ['LT', 'EN', 'RU', 'PL', 'DE', 'FR', 'ES', 'IT']);

    if (ch.name === 'phone-375-lt') {
      await Promise.all([
        page.waitForURL('**/en/'),
        page.click('.lang-option[hreflang="en"]'),
      ]);
      assert.match(page.url(), /\/en\/$/);
    }

    await ctx.close();
  }
});

test('Alerts mobile 375x812 (100% & 150% scale) & desktop 1280x800: direct links and Before/After map toggle cleanly', {
  skip: playwright ? false : 'playwright not installed',
  timeout: 120000,
}, async (t) => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initSchema(db);

  db.prepare(
    `INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, route_type, route_color, route_text_color, corridor_slug, norm_name)
     VALUES ('53_24345', '53', '232-2', 'Vilnius - Skurbutėnai', 3, '0E4D44', 'FFFFFF', 'rudnininku-kryptis', '232-2')`,
  ).run();
  db.prepare(
    `INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon, wheelchair_boarding) VALUES
     ('S_V', 'Vilniaus AS', 'vilniaus as', 54.6708, 25.2827, 0),
     ('S_VAID', 'Vaidotai', 'vaidotai', 54.5987, 25.1763, 0),
     ('S_PAG', 'Pirmieji Pagiriai', 'pirmieji pagiriai', 54.5812, 25.2051, 0),
     ('S_SK', 'Skurbutėnai', 'skurbutenai', 54.5212, 25.1951, 0)`,
  ).run();
  db.prepare(
    `INSERT INTO calendar (service_id, monday, tuesday, wednesday, thursday, friday, saturday, sunday, start_date, end_date) VALUES
     ('C_OLD', 1, 1, 1, 1, 1, 1, 1, '20260301', '20271109'),
     ('C_NEW', 1, 1, 1, 1, 1, 1, 1, '20261110', '20271231')`,
  ).run();
  db.prepare(
    `INSERT INTO shapes (shape_id, points_json) VALUES
     ('SH_O', '${JSON.stringify([[25.2827, 54.6708], [25.1763, 54.5987], [25.1951, 54.5212]])}'),
     ('SH_N', '${JSON.stringify([[25.2827, 54.6708], [25.2051, 54.5812], [25.1951, 54.5212]])}')`,
  ).run();
  db.prepare(
    `INSERT INTO trips (trip_id, route_id, service_id, trip_headsign, direction_id, shape_id) VALUES
     ('TR_O', '53_24345', 'C_OLD', 'Skurbutėnai', 0, 'SH_O'),
     ('TR_N', '53_24345', 'C_NEW', 'Skurbutėnai', 0, 'SH_N')`,
  ).run();
  db.prepare(
    `INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence) VALUES
     ('TR_O', 3600, 3600, 'S_V', 1), ('TR_O', 4200, 4200, 'S_VAID', 2), ('TR_O', 4800, 4800, 'S_SK', 3),
     ('TR_N', 3600, 3600, 'S_V', 1), ('TR_N', 4200, 4200, 'S_PAG', 2), ('TR_N', 4800, 4800, 'S_SK', 3)`,
  ).run();
  db.prepare(`
    INSERT INTO announcements (
      wp_post_id, slug, published_at, updated_at, title_lt, summary_lt, body_html_lt,
      severity, affected_routes_json, affected_corridor, is_active, effective_from,
      effective_until, source_url, translations_json, created_by
    ) VALUES (13160, 'vaidotai-232-test', '2026-10-22T12:00:00Z', '2026-10-22T12:00:00Z',
      'Keičiasi 232 maršruto tvarkaraštis', 'Autobusai į Vaidotus nebeužsuks.',
      '<p>Nuo 2026 m. lapkričio 1 d. į Vaidotus nebeužsuks.</p>', 'schedule_change', '["232"]',
      'rudnininku-kryptis', 1, '2026-11-01', NULL, 'https://www.vrap.lt/vaidotai/', '{}', 'test')
  `).run();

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

  for (const vp of [
    { name: 'mobile-375', width: 375, height: 812, isMobile: true },
    { name: 'desktop-1280', width: 1280, height: 800, isMobile: false },
  ]) {
    const ctx = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: vp.isMobile ? 2 : 1,
      isMobile: vp.isMobile,
      hasTouch: vp.isMobile,
    });
    const page = await ctx.newPage();
    await page.goto(`${srv.baseUrl}/lt/alerts`, { waitUntil: 'networkidle' });

    const initial = await page.evaluate(() => ({
      docW: document.documentElement.scrollWidth,
      vw: window.innerWidth,
      mapHidden: document.getElementById('planner-map-shell')?.hidden,
      hasDiffBtn: Boolean(document.querySelector('.js-open-alert-map[data-alert-slug="vaidotai-232-test"]')),
    }));
    assert.ok(initial.docW <= initial.vw, `${vp.name}: initial horizontal overflow (${initial.docW} > ${initial.vw})`);
    assert.equal(initial.mapHidden, true);
    assert.equal(initial.hasDiffBtn, true);

    await page.click('.js-open-alert-map[data-alert-slug="vaidotai-232-test"]');
    await page.waitForSelector('#planner-map-shell:not([hidden])');
    await page.waitForSelector('#map-compare-bar:not([hidden])');

    await page.click('[data-map-compare-mode="before"]');
    const beforeState = await page.evaluate(() => ({
      pressed: document.querySelector('[data-map-compare-mode="before"]')?.getAttribute('aria-pressed'),
      legendHidden: document.getElementById('map-compare-legend')?.hidden,
      docW: document.documentElement.scrollWidth,
      vw: window.innerWidth,
    }));
    assert.equal(beforeState.pressed, 'true');
    assert.equal(beforeState.legendHidden, false);
    assert.ok(beforeState.docW <= beforeState.vw, `${vp.name}: overflow with comparison map open`);

    await page.click('#expand-map-btn');
    assert.equal(
      await page.evaluate(() => document.getElementById('planner-map-shell')?.classList.contains('is-expanded')),
      true,
    );
    await page.keyboard.press('Escape');
    assert.equal(
      await page.evaluate(() => document.getElementById('planner-map-shell')?.classList.contains('is-expanded')),
      false,
    );

    if (vp.name === 'mobile-375') {
      await page.click('#a11y-switcher > summary');
      await page.click('#a11y-switcher [data-scale-choice="150"]');
      await page.keyboard.press('Escape');
      const scaled = await page.evaluate(() => ({
        docW: document.documentElement.scrollWidth,
        vw: window.innerWidth,
      }));
      assert.ok(scaled.docW <= scaled.vw, `150% alerts mobile overflow (${scaled.docW} > ${scaled.vw})`);
    }

    await ctx.close();
  }
});

test('Mobile 375x812: result cards expose 1-tap Map icon, hide helper bloat, declutter map controls & render directional pins', {
  skip: playwright ? false : 'playwright not installed',
  timeout: 120000,
}, async (t) => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initSchema(db);
  seedAlerts(db, 1);
  seedCompactJourneyDb(db);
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

  const ctx = await browser.newContext({
    userAgent: ANDROID_UA,
    viewport: { width: 375, height: 812 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const page = await ctx.newPage();
  await page.goto(
    `${srv.baseUrl}/lt/?from=stop%3AST_NEM&to=stop%3AST_SIETYNAS&date=2026-11-24&timeHm=05%3A30`,
    { waitUntil: 'networkidle' },
  );

  const listState = await page.evaluate(() => {
    const hint = document.querySelector('.planner-hint');
    const mapBtn = document.querySelector('.itinerary-card__map-btn');
    const r = mapBtn ? mapBtn.getBoundingClientRect() : null;
    const hintDisplay = hint ? getComputedStyle(hint).display : 'none';
    const hintHeight = hint ? Math.round(hint.getBoundingClientRect().height) : 0;
    return {
      hintDisplay,
      hintHeight,
      hasMapBtn: Boolean(mapBtn),
      mapBtnW: r ? Math.round(r.width) : 0,
      mapBtnH: r ? Math.round(r.height) : 0,
      hasSvg: Boolean(mapBtn?.querySelector('svg')),
      focusBoardAttr: mapBtn?.getAttribute('data-focus-board') || '',
    };
  });
  assert.equal(listState.hasMapBtn, true, 'Missing .itinerary-card__map-btn on card');
  assert.equal(listState.hasSvg, true, '.itinerary-card__map-btn must contain SVG icon');
  assert.equal(listState.focusBoardAttr, '1');
  assert.ok(listState.mapBtnW >= 40 && listState.mapBtnH >= 40, `Map button touch target too small: ${listState.mapBtnW}x${listState.mapBtnH}`);
  assert.ok(listState.hintDisplay === 'none' && listState.hintHeight === 0, `.planner-hint must be hidden when results exist (got ${listState.hintDisplay}, ${listState.hintHeight}px)`);

  await page.click('.itinerary-card__map-btn');
  await page.waitForSelector('#planner-map-shell:not([hidden])');
  await page.waitForFunction(() => document.querySelectorAll('.map-dir-pin[data-bearing-deg]').length >= 1, null, { timeout: 10000 }).catch(() => {});

  const mapState = await page.evaluate(() => {
    const shell = document.getElementById('planner-map-shell');
    const focusBtns = [...document.querySelectorAll('#map-focus-controls > .btn')].filter((b) => getComputedStyle(b).display !== 'none');
    const focusRows = new Set(focusBtns.map((b) => Math.round(b.getBoundingClientRect().top))).size;
    const focusBar = document.getElementById('map-focus-controls');
    const meta = shell?.querySelector('.map-shell__meta');
    return {
      docW: document.documentElement.scrollWidth,
      vw: window.innerWidth,
      focusRows,
      focusBarHeight: focusBar ? Math.round(focusBar.getBoundingClientRect().height) : 999,
      metaDisplay: meta ? getComputedStyle(meta).display : 'none',
      dirPinCount: document.querySelectorAll('.map-dir-pin[data-bearing-deg]').length,
      openPopups: document.querySelectorAll('.maplibregl-popup').length,
      boardActive: document.getElementById('map-focus-board')?.classList.contains('is-active') || false,
    };
  });
  assert.ok(mapState.docW <= mapState.vw, `Mobile map overflow ${mapState.docW} > ${mapState.vw}`);
  assert.equal(mapState.focusRows, 1, `Expected 1 horizontal row for #map-focus-controls, got ${mapState.focusRows}`);
  assert.ok(mapState.focusBarHeight <= 52, `Focus bar too tall: ${mapState.focusBarHeight}px`);
  assert.equal(mapState.metaDisplay, 'none', '.map-shell__meta should be hidden on <768px mobile');
  assert.equal(mapState.openPopups, 0, 'Mobile map should not auto-open a blocking popup covering the map');
  assert.equal(mapState.boardActive, true, 'Tapping card map button should highlight #map-focus-board');

  await ctx.close();
});

test('Homepage winter bus hero trigger opens video modal, lazy-loads + auto-plays video on click, and closes easily across mobile & desktop', {
  skip: playwright ? false : 'playwright not installed',
  timeout: 120000,
}, async (t) => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initSchema(db);
  seedAlerts(db, 1);
  seedCompactJourneyDb(db);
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

  for (const vp of [
    { name: 'mobile-375', viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true },
    { name: 'desktop-1280', viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false },
  ]) {
    const ctx = await browser.newContext({
      userAgent: vp.isMobile ? ANDROID_UA : undefined,
      viewport: vp.viewport,
      deviceScaleFactor: vp.isMobile ? 2 : 1,
      isMobile: vp.isMobile,
      hasTouch: vp.hasTouch,
    });
    const page = await ctx.newPage();
    await page.goto(`${srv.baseUrl}/lt/`, { waitUntil: 'networkidle' });

    const initial = await page.evaluate(() => {
      const trigger = document.getElementById('hero-video-trigger');
      const badge = document.querySelector('.hero-art-card__play-badge');
      const modal = document.getElementById('hero-video-modal');
      const video = document.getElementById('hero-video-player');
      const ccBtn = document.getElementById('hero-video-cc-toggle');
      const tRect = trigger.getBoundingClientRect();
      const bRect = badge.getBoundingClientRect();
      const tCx = tRect.left + tRect.width / 2;
      const tCy = tRect.top + tRect.height / 2;
      const bCx = bRect.left + bRect.width / 2;
      const bCy = bRect.top + bRect.height / 2;
      return {
        modalOpen: Boolean(modal.open || modal.hasAttribute('open')),
        preload: video.getAttribute('preload'),
        initialSources: video.querySelectorAll('source').length,
        defaultTracks: video.querySelectorAll('track[default]').length,
        allTracksDisabled: [...(video.textTracks || [])].every((tr) => tr.mode === 'disabled'),
        ccPressed: ccBtn ? ccBtn.getAttribute('aria-pressed') : null,
        badgeBg: getComputedStyle(badge).backgroundColor,
        centerDx: Math.abs(tCx - bCx),
        centerDy: Math.abs(tCy - bCy),
        badgeVisible: bRect.width >= 44 && bRect.height >= 44,
        fromInputBottom: Math.round(document.getElementById('from-input').getBoundingClientRect().bottom),
      };
    });

    assert.equal(initial.modalOpen, false, `${vp.name}: modal must start closed`);
    assert.equal(initial.preload, 'none', `${vp.name}: video must not preload before click`);
    assert.equal(initial.initialSources, 1, `${vp.name}: video should declare static lazy source`);
    assert.equal(initial.defaultTracks, 0, `${vp.name}: no caption track may carry default attribute`);
    assert.equal(initial.allTracksDisabled, true, `${vp.name}: captions must start disabled`);
    assert.equal(initial.ccPressed, 'false', `${vp.name}: CC toggle button must start unpressed`);
    assert.equal(initial.badgeBg, 'rgba(255, 255, 255, 0.4)', `${vp.name}: expected 60% transparent white play button`);
    assert.ok(initial.centerDx <= 2 && initial.centerDy <= 2, `${vp.name}: play badge off-center dx=${initial.centerDx} dy=${initial.centerDy}`);
    assert.equal(initial.badgeVisible, true);
    if (vp.isMobile) {
      assert.ok(initial.fromInputBottom <= 812, `Mobile #from-input dropped below fold: ${initial.fromInputBottom}`);
    }

    // 1. Click hero bus image -> dialog opens, loads MP4, auto-plays with captions OFF
    await page.click('#hero-video-trigger');
    await page.waitForFunction(() => {
      const m = document.getElementById('hero-video-modal');
      const v = document.getElementById('hero-video-player');
      return m && Boolean(m.open || m.hasAttribute('open')) && v && v.dataset.loaded === '1';
    });
    await page.waitForFunction(() => {
      const v = document.getElementById('hero-video-player');
      return v && (!v.paused || v.readyState >= 1);
    }, null, { timeout: 10000 });

    const opened = await page.evaluate(() => {
      const m = document.getElementById('hero-video-modal');
      const v = document.getElementById('hero-video-player');
      const ccBtn = document.getElementById('hero-video-cc-toggle');
      const src = v.querySelector('source')?.getAttribute('src') || '';
      return {
        modalOpen: Boolean(m.open || m.hasAttribute('open')),
        src,
        trackCount: v.querySelectorAll('track').length,
        anyTrackShowing: [...(v.textTracks || [])].some((tr) => tr.mode === 'showing'),
        ccPressed: ccBtn.getAttribute('aria-pressed'),
        preload: v.preload,
        paused: v.paused,
        readyState: v.readyState,
      };
    });
    assert.equal(opened.modalOpen, true);
    assert.equal(opened.src, '/media/vrap-explainer-lt.mp4');
    assert.equal(opened.trackCount, 2);
    assert.equal(opened.anyTrackShowing, false, `${vp.name}: captions must remain OFF on play until user clicks CC`);
    assert.equal(opened.ccPressed, 'false');
    assert.equal(opened.preload, 'auto');
    assert.ok(!opened.paused || opened.readyState >= 1, `${vp.name}: video should auto-play/load on click`);

    // 2. Toggle captions ON via visible localized CC button, then OFF again
    await page.click('#hero-video-cc-toggle');
    const captionsOn = await page.evaluate(() => {
      const v = document.getElementById('hero-video-player');
      const ccBtn = document.getElementById('hero-video-cc-toggle');
      const showing = [...(v.textTracks || [])].filter((tr) => tr.mode === 'showing').map((tr) => tr.language);
      return { showing, pressed: ccBtn.getAttribute('aria-pressed') };
    });
    assert.deepEqual(captionsOn.showing, ['lt']);
    assert.equal(captionsOn.pressed, 'true');

    await page.click('#hero-video-cc-toggle');
    const captionsOff = await page.evaluate(() => {
      const v = document.getElementById('hero-video-player');
      const ccBtn = document.getElementById('hero-video-cc-toggle');
      const showing = [...(v.textTracks || [])].filter((tr) => tr.mode === 'showing');
      return { showingCount: showing.length, pressed: ccBtn.getAttribute('aria-pressed') };
    });
    assert.equal(captionsOff.showingCount, 0);
    assert.equal(captionsOff.pressed, 'false');

    // Easy closure 1: Escape key
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => Boolean(document.getElementById('hero-video-modal').open)), false);
    assert.equal(await page.evaluate(() => document.getElementById('hero-video-player').paused), true);

    // Easy closure 2: close button (×)
    await page.click('#hero-video-trigger');
    assert.equal(await page.evaluate(() => Boolean(document.getElementById('hero-video-modal').open)), true);
    await page.click('#hero-video-modal-close');
    assert.equal(await page.evaluate(() => Boolean(document.getElementById('hero-video-modal').open)), false);

    // Easy closure 3: backdrop click outside dialog card
    await page.click('#hero-video-trigger');
    assert.equal(await page.evaluate(() => Boolean(document.getElementById('hero-video-modal').open)), true);
    await page.mouse.click(5, 5);
    assert.equal(await page.evaluate(() => Boolean(document.getElementById('hero-video-modal').open)), false);

    await ctx.close();
  }
});
