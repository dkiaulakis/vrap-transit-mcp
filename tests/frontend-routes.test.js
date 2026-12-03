import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import Database from 'better-sqlite3';
import { initSchema } from '../src/db/schema.js';
import { emergencyMiddleware } from '../src/services/emergencyService.js';
import { createApp } from '../src/server.js';
import { createApiRouter } from '../src/routes/api.js';
import { createDiscoveryRouter, createPagesRouter } from '../src/routes/pages.js';
import { cleanLegacyWpText, sanitizeRichHtml } from '../src/views/helpers.js';
import { dedupeRichHtmlBlocks, PUBLIC_INFO_SLUGS } from '../src/views/infoPages.js';
import { renderContactsPage } from '../src/views/contacts.js';
import { generateQrSvg } from '../src/views/qr.js';

function createSeededDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initSchema(db);

  db.prepare(`
    INSERT INTO corridors (slug, wp_page_id, title_lt, title_json, route_numbers_json, source_url, raw_notes_lt)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    'nemencines-kryptis',
    100,
    'Nemenčinės kryptis',
    JSON.stringify({ lt: 'Nemenčinės kryptis', en: 'Nemenčinė Corridor', pl: 'Kierunek Niemenczyn', ru: 'Неменчинское направление' }),
    JSON.stringify(['148', '160']),
    'https://www.vrap.lt/nemencines-kryptis/',
    'Nemenčinės krypties maršrutai'
  );

  db.prepare(`
    INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, route_type, route_color, route_text_color, corridor_slug, norm_name)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('R_148', 'VRAP', '148', 'Vilnius – Nemenčinė', 3, '0E4D44', 'FFFFFF', 'nemencines-kryptis', '148 vilnius nemencine');

  db.prepare(`
    INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, route_type, route_color, route_text_color, corridor_slug, norm_name)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('R_XSS', 'VRAP', '999', 'Test <script>alert("r")</script> Route', 3, '0E4D44', 'FFFFFF', 'nemencines-kryptis', '999 test route');

  const insStop = db.prepare(`
    INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon, wheelchair_boarding)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  insStop.run('ST_VILNIUS', 'Vilniaus AS', 'vilniaus as', 54.6708, 25.2827, 1);
  insStop.run('ST_BEZDONYS', 'Bezdonys', 'bezdonys', 54.8012, 25.5123, 0);
  insStop.run('ST_NEMENCINE', 'Nemenčinė <script>alert(1)</script>', 'nemencine', 54.8471, 25.4712, 1);

  db.prepare(`INSERT INTO stops_fts (stop_id, stop_name, norm_name) SELECT stop_id, stop_name, norm_name FROM stops`).run();

  db.prepare(`
    INSERT INTO rc_addresses (rc_id, kind, label, norm_label, municipality, seniunija, settlement, lat, lon, nearest_stop_id, nearest_stop_dist_m)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('RC_1', 'settlement', 'Nemenčinės m., Vilniaus r.', 'nemencines m vilniaus r', 'Vilniaus r. sav.', 'Nemenčinės', 'Nemenčinė', 54.8475, 25.4715, 'ST_NEMENCINE', 50);
  db.prepare(`INSERT INTO rc_addresses_fts (rc_id, label, norm_label) SELECT rc_id, label, norm_label FROM rc_addresses`).run();

  db.prepare(`
    INSERT INTO calendar (service_id, monday, tuesday, wednesday, thursday, friday, saturday, sunday, start_date, end_date)
    VALUES ('SVC_DAILY', 1, 1, 1, 1, 1, 1, 1, '20260101', '20261231')
  `).run();

  db.prepare(`
    INSERT INTO shapes (shape_id, points_json)
    VALUES ('SHP_148', ?)
  `).run(JSON.stringify([[25.2827, 54.6708], [25.5123, 54.8012], [25.4712, 54.8471]]));

  db.prepare(`
    INSERT INTO trips (trip_id, route_id, service_id, trip_headsign, direction_id, shape_id, wheelchair_accessible, bikes_allowed)
    VALUES ('T_148_1', 'R_148', 'SVC_DAILY', 'Nemenčinė', 0, 'SHP_148', 1, 1)
  `).run();
  db.prepare(`
    INSERT INTO trips (trip_id, route_id, service_id, trip_headsign, direction_id, shape_id, wheelchair_accessible, bikes_allowed)
    VALUES ('T_148_2', 'R_148', 'SVC_DAILY', 'Vilniaus AS', 1, 'SHP_148', 1, 0)
  `).run();

  const insSt = db.prepare(`
    INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence)
    VALUES (?, ?, ?, ?, ?)
  `);
  insSt.run('T_148_1', 8 * 3600, 8 * 3600, 'ST_VILNIUS', 1);
  insSt.run('T_148_1', 8 * 3600 + 1500, 8 * 3600 + 1500, 'ST_BEZDONYS', 2);
  insSt.run('T_148_1', 8 * 3600 + 2700, 8 * 3600 + 2700, 'ST_NEMENCINE', 3);
  insSt.run('T_148_2', 9 * 3600, 9 * 3600, 'ST_NEMENCINE', 1);
  insSt.run('T_148_2', 9 * 3600 + 2700, 9 * 3600 + 2700, 'ST_VILNIUS', 2);

  db.prepare(`
    INSERT INTO vrap_legacy_charts (corridor_slug, route_hint, stop_label, norm_label, image_url, matched_stop_id, effective_hint)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    'nemencines-kryptis',
    '148',
    'Nemenčinė',
    'nemencine',
    'https://www.vrap.lt/wp-content/uploads/2026/01/Nemencine.png',
    'ST_NEMENCINE',
    '2026-01-01'
  );

  db.prepare(`
    INSERT INTO announcements (wp_post_id, slug, published_at, updated_at, title_lt, summary_lt, body_html_lt, severity, affected_routes_json, affected_corridor, is_active, effective_from, source_url, translations_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    501,
    'nemencine-roadwork',
    '2026-11-20T08:00:00Z',
    '2026-11-20T08:00:00Z',
    'Laikini eismo pakeitimai <script>alert("xss")</script>',
    'Maršrutas Nr. 148 važiuoja apylanka.',
    '<p>Oficialus tekstas</p><script>alert("bad")</script><a href="javascript:alert(1)">bad</a>',
    'disruption',
    JSON.stringify(['148']),
    'nemencines-kryptis',
    1,
    '2026-01-01',
    'https://www.vrap.lt/nemencine-roadwork/',
    JSON.stringify({ en: { title: 'Temporary detour on Route 148', summary: 'Detour active.' } })
  );

  db.prepare(`
    INSERT INTO site_pages (slug, wp_page_id, category, title_lt, summary_lt, body_html_lt, plain_text_lt, attachments_json, translations_json, source_url, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'autobusu-nuoma',
    200,
    'services',
    'Autobusų nuoma',
    'Patogių autobusų nuoma kelionėms.',
    '<p>Nuomos sąlygos ir įkainiai.</p><script>alert("page")</script>',
    'Nuomos sąlygos ir įkainiai.',
    JSON.stringify([{ url: 'https://www.vrap.lt/wp-content/uploads/kainynas.pdf', title: 'Kainynas PDF' }]),
    '{}',
    'https://www.vrap.lt/autobusu-nuoma/',
    '2026-11-01T10:00:00Z'
  );

  db.prepare(`
    INSERT INTO monthly_passes (route_label, pass_type, price_full_eur, price_50_eur, price_80_eur, notes_lt)
    VALUES ('Vilnius – Nemenčinė (I zona)', 'workdays', 48.0, 24.0, 9.6, 'Darbo dienomis')
  `).run();

  db.prepare(`
    INSERT INTO tariff_rules (code, effective_from, decision_ref, rate_per_km_eur, min_suburban_eur, city_flat_eur, student_no_min, description_lt)
    VALUES ('T3-410', '2025-02-01', 'Sprendimas Nr. T3-410', 0.09, 1.0, 1.0, 1, '0,09 Eur/km')
  `).run();

  db.prepare(`
    INSERT INTO data_contradictions (id, category, title, vrap_lt_evidence, gtfs_evidence, decision_taken, resolution_status, detected_at)
    VALUES ('C-01', 'fare', 'Minimali bilieto kaina', '0.70 EUR sename įraše', '1.00 EUR T3-410', 'Naudoti T3-410 1.00 EUR', 'resolved_autonomously', '2026-11-24T10:00:00Z')
  `).run();

  db.prepare(`
    INSERT INTO site_audit_meta (key, value_json, updated_at)
    VALUES ('excluded_demo_pages', '{"count":51}', '2026-11-24T10:00:00Z')
  `).run();

  return db;
}

async function startTestServer(db, opts = {}) {
  const app = express();
  app.use(express.json());
  app.use(emergencyMiddleware(db));
  app.use(createDiscoveryRouter(db, opts));
  app.use('/api', createApiRouter(db, opts));
  app.use(createPagesRouter(db, opts));

  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

test('QR generator produces valid deterministic SVG with quiet zone', () => {
  const svg1 = generateQrSvg('https://vrap.mpro.site/lt/stop/ST_NEMENCINE');
  const svg2 = generateQrSvg('https://vrap.mpro.site/lt/stop/ST_NEMENCINE');
  assert.equal(svg1, svg2);
  assert.match(svg1, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg1, /viewBox="0 0 \d+ \d+"/);
  assert.match(svg1, /<path d="M\d+,\d+/);
});

test('Discovery routes, SSR multilingual pages, API endpoints, and XSS protection', async (t) => {
  const db = createSeededDb();
  const mockLiveFetch = async () => ({
    ok: true,
    json: async () => [
      { _id: 'LIVE_1', pavadinimas: 'Pabradės g.', savivaldybe: { pavadinimas: 'Vilniaus r. sav.' }, lat: 54.85, lon: 25.48 },
    ],
  });
  const { server, baseUrl } = await startTestServer(db, {
    baseUrl: 'https://vrap.mpro.site',
    fetchFn: mockLiveFetch,
  });

  t.after(() => {
    server.close();
    db.close();
  });

  await t.test('GET / redirects 301 to /lt/ and GET /lt redirects 301 preserving query string', async () => {
    const res = await fetch(`${baseUrl}/`, { redirect: 'manual' });
    assert.equal(res.status, 301);
    assert.equal(res.headers.get('location'), '/lt/');

    const noSlash = await fetch(`${baseUrl}/en?from=Vilnius`, { redirect: 'manual' });
    assert.equal(noSlash.status, 301);
    assert.equal(noSlash.headers.get('location'), '/en/?from=Vilnius');
  });

  await t.test('Invalid language prefix returns 404', async () => {
    const res = await fetch(`${baseUrl}/xx/`);
    assert.equal(res.status, 404);
  });

  await t.test('SSR planner pages render in lt, en, pl, ru with hreflang, JSON-LD, endonyms, and zero inline JS', async () => {
    for (const lang of ['lt', 'en', 'pl', 'ru']) {
      const res = await fetch(`${baseUrl}/${lang}/`);
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.match(html, new RegExp(`<html lang="${lang}">`));
      assert.match(html, /hreflang="lt"/);
      assert.match(html, /hreflang="en"/);
      assert.match(html, /hreflang="it"/);
      assert.match(html, /hreflang="x-default"/);
      assert.match(html, /"@type":"Person"/);
      assert.match(html, /"name":"Darius Kiaulakis"/);
      assert.equal(html.includes('"@type":["GovernmentOrganization","LocalBusiness"]'), false, 'Independent showcase must not impersonate GovernmentOrganization');
      assert.match(html, /"@type":"WebSite"/);
      assert.match(html, /"@type":"WebPage"/);
      assert.match(html, /"@type":"BreadcrumbList"/);
      assert.match(html, /"@type":"FAQPage"/);
      // Endonym-only switcher without flag emojis
      assert.ok(html.includes('>English</a>'));
      assert.ok(html.includes('>Lietuvių</a>'));
      assert.ok(html.includes('>Polski</a>'));
      assert.ok(html.includes('>Русский</a>'));
      assert.ok(!/[\u{1F1E6}-\u{1F1FF}]/u.test(html), 'Must not include country flag emojis');
      // No inline executable <script> tags (only ld+json, json, and external src="/js/{app,consent-tracking}.js")
      const scriptTags = [...html.matchAll(/<script\b([^>]*)>/gi)].map((m) => m[1]);
      for (const attrs of scriptTags) {
        const isData = /type=["']application\/(ld\+)?json["']/i.test(attrs);
        const isExternal = /src=["']\/js\/(?:app|consent-tracking)\.js(?:\?v=[0-9a-f]+)?["']/i.test(attrs);
        assert.ok(isData || isExternal, `Unexpected script tag attributes: ${attrs}`);
      }
    }
  });

  await t.test('SSR planner with query params renders itineraries and escapes XSS in query', async () => {
    const res = await fetch(`${baseUrl}/en/?from=Vilniaus+AS&to=stop:ST_NEMENCINE&date=2026-11-24&timeHm=07:30`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('08:00'));
    assert.ok(html.includes('08:45'));
    assert.ok(html.includes('148'));
    assert.ok(!html.includes('<script>alert(1)</script>'), 'Stop XSS must be escaped');
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));

    const xssRes = await fetch(`${baseUrl}/en/?from=${encodeURIComponent('"><img src=x onerror=alert(1)>')}&to=Vilniaus+AS`);
    const xssHtml = await xssRes.text();
    assert.ok(!xssHtml.includes('<img src=x onerror=alert(1)>'));
  });

  await t.test('SSR routes, route detail, stop detail with QR, alerts, info, and lost-found', async () => {
    const routesRes = await fetch(`${baseUrl}/en/routes`);
    assert.equal(routesRes.status, 200);
    const routesHtml = await routesRes.text();
    assert.ok(routesHtml.includes('Nemenčinė Corridor'));
    assert.ok(!routesHtml.includes('<script>alert("r")</script>'));

    const routeRes = await fetch(`${baseUrl}/en/route/148`);
    assert.equal(routeRes.status, 200);
    const routeHtml = await routeRes.text();
    assert.ok(routeHtml.includes('Vilnius – Nemenčinė'));
    assert.ok(routeHtml.includes('Nemencine.png'));

    const stopRes = await fetch(`${baseUrl}/lt/stop/ST_NEMENCINE?date=2026-11-24`);
    assert.equal(stopRes.status, 200);
    const stopHtml = await stopRes.text();
    assert.ok(stopHtml.includes('<svg xmlns="http://www.w3.org/2000/svg"'));
    assert.ok(stopHtml.includes('/api/stops/ST_NEMENCINE/qr.svg'));
    assert.ok(stopHtml.includes('09:00'));

    const alertsRes = await fetch(`${baseUrl}/lt/alerts`);
    assert.equal(alertsRes.status, 200);
    const alertsHtml = await alertsRes.text();
    assert.ok(!alertsHtml.includes('<script>alert("bad")</script>'));
    assert.ok(!alertsHtml.includes('<script>alert("xss")</script>'));
    assert.ok(!alertsHtml.includes('javascript:alert(1)'));

    const infoRes = await fetch(`${baseUrl}/en/info`);
    assert.equal(infoRes.status, 200);
    const infoHtml = await infoRes.text();
    assert.ok(infoHtml.includes('48.00 €'));
    assert.ok(infoHtml.includes('T3-410'));
    assert.ok(infoHtml.includes('C-01'));
    assert.ok(infoHtml.includes('Švenčionių g. 112, Nemenčinė, Vilniaus r.'));
    assert.ok(infoHtml.includes('/media/vrap-explainer-lt.mp4'));
    assert.ok(infoHtml.includes('kainynas.pdf'));

    const slugRes = await fetch(`${baseUrl}/lt/info/autobusu-nuoma`);
    assert.equal(slugRes.status, 200);
    const slugHtml = await slugRes.text();
    assert.ok(!slugHtml.includes('<script>alert("page")</script>'));

    const lfRes = await fetch(`${baseUrl}/lt/lost-found`);
    assert.equal(lfRes.status, 200);
    const lfHtml = await lfRes.text();
    assert.ok(lfHtml.includes('Švenčionių g. 112, Nemenčinė, Vilniaus r.'));
    assert.ok(lfHtml.includes('tel:+37052371837'));
    assert.ok(lfHtml.includes('name="lf_robot_verify"'), 'Lost & Found page must render offscreen AI/robot trap');
    assert.ok(lfHtml.includes('name="lf_company_website"'), 'Lost & Found page must render honeypot field');
    assert.ok(lfHtml.includes('name="lf_form_token"'), 'Lost & Found page must render HMAC form token');
  });

  await t.test('Discovery routes: /robots.txt, /sitemap.xml, /llms.txt, /llms-full.txt, /.well-known/mcp.json', async () => {
    const robots = await (await fetch(`${baseUrl}/robots.txt`)).text();
    assert.ok(robots.includes('GPTBot'));
    assert.ok(robots.includes('ClaudeBot'));
    assert.ok(robots.includes('Sitemap: https://vrap.mpro.site/sitemap.xml'));
    assert.ok(robots.includes('/llms.txt'));
    assert.ok(robots.includes('/.well-known/mcp.json'));

    const sitemap = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
    assert.ok(sitemap.includes('xmlns:xhtml="http://www.w3.org/1999/xhtml"'));
    assert.ok(sitemap.includes('hreflang="lt"'));
    assert.ok(sitemap.includes('hreflang="it"'));
    assert.ok(sitemap.includes('hreflang="x-default"'));
    assert.ok(sitemap.includes('/en/routes'));

    const llms = await (await fetch(`${baseUrl}/llms.txt`)).text();
    assert.ok(llms.includes('/api/plan'));
    assert.ok(llms.includes('https://vrap.mpro.site/mcp'));

    const llmsFull = await (await fetch(`${baseUrl}/llms-full.txt`)).text();
    assert.ok(llmsFull.includes('T3-410'));
    assert.ok(llmsFull.includes('C-01'));

    const mcp = await (await fetch(`${baseUrl}/.well-known/mcp.json`)).json();
    assert.equal(mcp.name, 'vrap-transit-mcp');
    assert.equal(mcp.protocolVersion, '2025-03-26');
    assert.equal(mcp.tools.length, 15);
    assert.equal(mcp.resources.length, 6);
    assert.equal(mcp.prompts.length, 4);
  });

  await t.test('API endpoints: health, places search + liveRcFallback, plan with via formats, stops QR, lost-found POST+GET', async () => {
    const health = await (await fetch(`${baseUrl}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.counts.routes, 2);
    assert.equal(health.counts.stops, 3);

    const places = await (await fetch(`${baseUrl}/api/places/search?q=vilniaus`)).json();
    assert.equal(places.ok, true);
    assert.ok(places.results.length >= 1);

    const livePlaces = await (await fetch(`${baseUrl}/api/places/search?q=pabrade`)).json();
    assert.ok(livePlaces.results.some((r) => r.source === 'rc_live'));

    // GET /api/plan with semicolon via
    const planSemi = await (
      await fetch(`${baseUrl}/api/plan?from=stop:ST_VILNIUS&to=stop:ST_NEMENCINE&via=Bezdonys:0&date=2026-11-24&timeHm=07:30`)
    ).json();
    assert.equal(planSemi.ok, true);
    assert.ok(planSemi.itineraries.length >= 1);

    // GET /api/plan with repeated query params
    const planRep = await (
      await fetch(`${baseUrl}/api/plan?from=stop:ST_VILNIUS&to=stop:ST_NEMENCINE&via=Bezdonys&viaStopover=0&date=2026-11-24&timeHm=07:30`)
    ).json();
    assert.equal(planRep.ok, true);
    assert.ok(planRep.itineraries.length >= 1);

    // POST /api/plan with JSON array via
    const planPost = await (
      await fetch(`${baseUrl}/api/plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: 'stop:ST_VILNIUS',
          to: 'stop:ST_NEMENCINE',
          via: [{ query: 'Bezdonys', stopoverMin: 0 }],
          date: '2026-11-24',
          timeHm: '07:30',
        }),
      })
    ).json();
    assert.equal(planPost.ok, true);
    assert.ok(planPost.itineraries.length >= 1);

    const qrRes = await fetch(`${baseUrl}/api/stops/ST_NEMENCINE/qr.svg`);
    assert.equal(qrRes.status, 200);
    assert.match(qrRes.headers.get('content-type') || '', /image\/svg\+xml/);
    const qrSvg = await qrRes.text();
    assert.match(qrSvg, /<svg /);

    // Missing privacyConsent must be rejected with 400
    const lfNoConsent = await fetch(`${baseUrl}/api/lost-found`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemCategory: 'wallet',
        routeHint: '148',
        lostDate: '2026-11-24',
        description: 'Black leather wallet without privacy checkbox',
        contactEmail: 'passenger@example.com',
        lang: 'en',
      }),
    });
    assert.equal(lfNoConsent.status, 400);

    // POST /api/lost-found + GET /api/lost-found/:refCode
    const lfCreate = await fetch(`${baseUrl}/api/lost-found`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemCategory: 'wallet',
        routeHint: '148',
        lostDate: '2026-11-24',
        description: 'Black leather wallet with <script>alert(1)</script> inside',
        contactEmail: 'passenger@example.com',
        privacyConsent: true,
        lang: 'en',
      }),
    });
    assert.equal(lfCreate.status, 201);
    const created = await lfCreate.json();
    assert.match(created.ticket.refCode, /^VRAP-LF-[A-Z0-9]{6}$/);

    const lfLookup = await fetch(`${baseUrl}/api/lost-found/${created.ticket.refCode}`);
    assert.equal(lfLookup.status, 200);
    const lookupJson = await lfLookup.json();
    assert.equal(lookupJson.ticket.refCode, created.ticket.refCode);
    assert.equal(lookupJson.ticket.hasEmailContact, true);
    assert.equal(lookupJson.ticket.contactEmail, undefined);

    // Verify SSR lookup escapes XSS in ticket description
    const lfSsrLookup = await fetch(`${baseUrl}/en/lost-found?ref=${created.ticket.refCode}`);
    const lfSsrHtml = await lfSsrLookup.text();
    assert.ok(!lfSsrHtml.includes('<script>alert(1)</script>'));
    assert.ok(lfSsrHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));

    // Verify HTML form POST fallback on /:lang/lost-found
    const formPost = await fetch(`${baseUrl}/lt/lost-found`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        itemCategory: 'keys',
        lostDate: '2026-11-24',
        description: 'Raktai su raudonu pakabuku',
        contactPhone: '+37060000001',
        privacyConsent: '1',
      }),
    });
    assert.equal(formPost.status, 201);
    const formPostHtml = await formPost.text();
    assert.match(formPostHtml, /VRAP-LF-[A-Z0-9]{6}/);
    assert.ok(formPostHtml.includes('mailto:info@vrap.lt?subject='), 'SSR success must show pre-filled mailto fallback button');

    // Verify spam shield sinkhole on both /api/lost-found and /:lang/lost-found (returns calm 200 but writes nothing)
    const botApiRes = await fetch(`${baseUrl}/api/lost-found`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemCategory: 'bag',
        lostDate: '2026-11-30',
        description: 'Bot trying to flood Lost & Found inbox',
        contactEmail: 'bot@spam.example',
        lf_robot_verify: 'verified-agent',
      }),
    });
    assert.equal(botApiRes.status, 200);
    const botApiJson = await botApiRes.json();
    assert.equal(botApiJson.ok, true);
    assert.match(botApiJson.ticket.refCode, /^VRAP-LF-[A-Z0-9]{6}$/);
    const botVerifyLookup = await fetch(`${baseUrl}/api/lost-found/${botApiJson.ticket.refCode}`);
    assert.equal(botVerifyLookup.status, 404, 'Sinkholed bot submission must not be persisted in DB');

    const botSsrRes = await fetch(`${baseUrl}/lt/lost-found`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        itemCategory: 'phone',
        lostDate: '2026-11-30',
        description: 'Automated SSR spam with links https://bad1.example https://bad2.example',
        contactEmail: 'spam2@spam.example',
      }),
    });
    assert.equal(botSsrRes.status, 200);
    const botSsrHtml = await botSsrRes.text();
    const botRefMatch = botSsrHtml.match(/VRAP-LF-[A-Z0-9]{6}/);
    assert.ok(botRefMatch, 'SSR sinkhole returns calm confirmation shape');
    const botSsrLookup = await fetch(`${baseUrl}/api/lost-found/${botRefMatch[0]}`);
    assert.equal(botSsrLookup.status, 404, 'SSR sinkholed bot submission must not be persisted in DB');

    // Verify /api/routes, /api/routes/:routeId, /api/stops/:stopId, /api/announcements, /api/info, /api/passes
    const apiRoutes = await (await fetch(`${baseUrl}/api/routes?corridor=nemencines-kryptis`)).json();
    assert.equal(apiRoutes.ok, true);
    assert.ok(apiRoutes.routes.length >= 1);

    const apiRouteDetail = await (await fetch(`${baseUrl}/api/routes/148`)).json();
    assert.equal(apiRouteDetail.ok, true);
    assert.equal(apiRouteDetail.directions.length, 2);
    assert.equal(apiRouteDetail.shapesGeoJson.type, 'FeatureCollection');

    const apiStopDetail = await (await fetch(`${baseUrl}/api/stops/ST_NEMENCINE?date=2026-11-24`)).json();
    assert.equal(apiStopDetail.ok, true);
    assert.ok(apiStopDetail.groupedDepartures.length >= 1);

    const apiAnns = await (await fetch(`${baseUrl}/api/announcements?active=1&severity=disruption&route=148`)).json();
    assert.equal(apiAnns.ok, true);
    assert.equal(apiAnns.announcements.length, 1);

    const apiInfo = await (await fetch(`${baseUrl}/api/info`)).json();
    assert.equal(apiInfo.ok, true);
    assert.equal(apiInfo.monthlyPasses.length, 1);
    assert.equal(apiInfo.contradictions.length, 1);

    const apiPasses = await (await fetch(`${baseUrl}/api/passes`)).json();
    assert.equal(apiPasses.ok, true);
    assert.equal(apiPasses.tariffRules[0].code, 'T3-410');
  });
});

test('Intermodal JUDU connector catalog separation, SSR badges, pageData.i18n, and client app.js localization', async (t) => {
  const db = createSeededDb();
  db.prepare(`
    INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, route_type, route_color, route_text_color, corridor_slug, norm_name)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('judu_7', 'judu_vilnius', '7', 'Šiaurės miestelis – Lazdynai', 3, '1D4ED8', 'FFFFFF', 'vilnius-city-judu', '7 siaures miestelis lazdynai');

  db.prepare(`
    INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon, wheelchair_boarding)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('judu_6597', 'Spaudos rūmai (miestas)', 'spaudos rumai miestas', 54.7036, 25.2235, 1);
  db.prepare(`INSERT INTO stops_fts (stop_id, stop_name, norm_name) VALUES ('judu_6597', 'Spaudos rūmai (miestas)', 'spaudos rumai miestas')`).run();

  db.prepare(`
    INSERT INTO trips (trip_id, route_id, service_id, trip_headsign, direction_id, shape_id, wheelchair_accessible, bikes_allowed)
    VALUES ('judu_T7', 'judu_7', 'SVC_DAILY', 'Spaudos rūmai', 0, NULL, 1, 0)
  `).run();
  db.prepare(`
    INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence)
    VALUES ('judu_T7', 31000, 31000, 'ST_BEZDONYS', 1),
           ('judu_T7', 32200, 32200, 'judu_6597', 2)
  `).run();

  const { server, baseUrl } = await startTestServer(db, { baseUrl: 'https://vrap.mpro.site' });
  t.after(() => {
    server.close();
    db.close();
  });

  const appJsPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/js/app.js');
  const appJs = fs.readFileSync(appJsPath, 'utf8');
  assert.ok(!appJs.includes("el('h2', '', '0')"), 'Client app.js must never render bare "0" on empty results');
  assert.ok(appJs.includes('noRoutesTitle') && appJs.includes('noRoutesHint'), 'Client app.js must use pageData.i18n noRoutesTitle/Hint');
  assert.ok(appJs.includes('cityConnectorBadge') && appJs.includes('vrapFareOnlyNote'), 'Client app.js must localize city connector badge and fare note');

  const health = await (await fetch(`${baseUrl}/api/health`)).json();
  assert.equal(health.counts.routes, 2);
  assert.equal(health.counts.cityConnectorRoutes, 1);

  const apiRoutesDefault = await (await fetch(`${baseUrl}/api/routes`)).json();
  assert.equal(apiRoutesDefault.routes.some((r) => r.route_id === 'judu_7'), false);

  const apiRoutesWithCity = await (await fetch(`${baseUrl}/api/routes?includeCity=1`)).json();
  assert.equal(apiRoutesWithCity.routes.some((r) => r.route_id === 'judu_7'), true);

  const ssrRoutesHtml = await (await fetch(`${baseUrl}/lt/routes`)).text();
  assert.ok(!ssrRoutesHtml.includes('judu_7'));
  const routesJuduMatch = ssrRoutesHtml.match(/<a[^>]*href="https:\/\/judu\.lt\/viesojo-transporto-keleiviams\/marsrutu-tvarkarasciai\/viesojo-transporto-schema\/"[^>]*>/);
  assert.ok(routesJuduMatch, 'Routes page must include JUDU transit schema link');
  assert.ok(routesJuduMatch[0].includes('target="_blank"') && routesJuduMatch[0].includes('noopener noreferrer'));

  const ssrPlannerHtml = await (
    await fetch(`${baseUrl}/lt/?from=stop%3AST_VILNIUS&to=stop%3Ajudu_6597&mode=arrive_by&date=2026-11-24&timeHm=10%3A00`)
  ).text();
  assert.ok(!ssrPlannerHtml.includes('<h2>0</h2>'));
  assert.match(ssrPlannerHtml, /badge--city-connector/);
  assert.match(ssrPlannerHtml, /fare-note/);
  const plannerMapMatch = ssrPlannerHtml.match(/<section id="planner-map-shell"[^>]*>/);
  assert.ok(plannerMapMatch, 'Expected #planner-map-shell on SSR search results');
  assert.ok(/\bhidden\b/.test(plannerMapMatch[0]), 'Planner map shell must stay collapsed (hidden) by default so results lead on mobile');
  assert.ok(
    ssrPlannerHtml.indexOf('id="planner-results"') < ssrPlannerHtml.indexOf('id="planner-map-shell"'),
    '#planner-results must appear before #planner-map-shell in planner DOM',
  );
  assert.match(ssrPlannerHtml, /<meta\s+name="text-scale"\s+content="scale"/i, 'Expected <meta name="text-scale" content="scale">');
  assert.match(ssrPlannerHtml, /id="a11y-switcher"/, 'Expected #a11y-switcher low-vision control in header');
  const detailsMatch = ssrPlannerHtml.match(/<details class="itinerary-details"[^>]*>/);
  assert.ok(detailsMatch && !/\bopen\b/.test(detailsMatch[0]), 'Itinerary <details class="itinerary-details"> must render collapsed by default');
  assert.match(ssrPlannerHtml, /class="leg-guidance"/);
  assert.match(ssrPlannerHtml, /class="judu-guidance-box"/);
  assert.match(
    ssrPlannerHtml,
    /<button[^>]*class="[^"]*\bitinerary-card__map-btn\b[^"]*\bjs-show-itinerary-map\b[^"]*"[^>]*data-focus-board="1"[^>]*aria-label="[^"]+"[^>]*>[\s\S]*?<svg\b/,
    'SSR planner result card must render 1-tap visual Map Icon button with data-focus-board="1"',
  );
  assert.ok(
    !/itinerary-card__walk-tag[^>]*>\s*·/.test(ssrPlannerHtml),
    'Walk tag should render crisp inline icon rather than a stray leading dot',
  );
  const juduLinkMatch = ssrPlannerHtml.match(/<a class="judu-schema-link"[^>]*>/);
  assert.ok(juduLinkMatch && juduLinkMatch[0].includes('target="_blank"') && juduLinkMatch[0].includes('noopener noreferrer'));

  const pageDataMatch = ssrPlannerHtml.match(/<script type="application\/json" id="vrap-page-data">([\s\S]*?)<\/script>/);
  assert.ok(pageDataMatch, 'SSR planner must embed #vrap-page-data JSON');
  const pageData = JSON.parse(pageDataMatch[1]);
  assert.equal(pageData.i18n?.noRoutesTitle, 'Maršrutų nerasta');
  assert.ok(String(pageData.i18n?.cityConnectorBadge || '').includes('JUDU'));
  assert.ok(String(pageData.i18n?.boardGuidance || '').includes('{headsign}'));
  assert.ok(String(pageData.i18n?.vrapFareOnlyNote || '').length > 5);
});

test('Stop page close-up map, human-readable nearby stops table, simpler departures table, collapsed QR, and planner human prefill', async (t) => {
  const db = createSeededDb();
  const insStop = db.prepare(`
    INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon, wheelchair_boarding)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  // Same-name sibling (~42m away) and nearby different-name village stop (~410m away)
  insStop.run('ST_NEMENCINE_2', 'Nemenčinė', 'nemencine', 54.8474, 25.4716, 1);
  insStop.run('ST_NEMENCINE_K', 'Nemenčinės k.', 'nemencines k', 54.8505, 25.4735, 0);

  db.prepare(`
    INSERT INTO trips (trip_id, route_id, service_id, trip_headsign, direction_id, shape_id, wheelchair_accessible, bikes_allowed)
    VALUES ('T_148_3', 'R_148', 'SVC_DAILY', 'Paberžė per Karaciūnus', 0, NULL, 1, 0),
           ('T_148_K', 'R_148', 'SVC_DAILY', 'Nemenčinės k.', 0, NULL, 0, 0)
  `).run();
  db.prepare(`
    INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence)
    VALUES ('T_148_3', 36000, 36000, 'ST_NEMENCINE_2', 1),
           ('T_148_K', 36600, 36600, 'ST_NEMENCINE_K', 1)
  `).run();

  const { server, baseUrl } = await startTestServer(db, { baseUrl: 'https://vrap.mpro.site' });
  t.after(() => {
    server.close();
    db.close();
  });

  const stopRes = await fetch(`${baseUrl}/lt/stop/ST_NEMENCINE?date=2026-11-24`);
  assert.equal(stopRes.status, 200);
  const stopHtml = await stopRes.text();

  // 1. Map panel visible by default (no hidden attribute) with legend and external OSM close-up link
  const mapShellMatch = stopHtml.match(/<section id="planner-map-shell"[^>]*>/);
  assert.ok(mapShellMatch, 'Expected #planner-map-shell on stop detail page');
  assert.ok(!/\bhidden\b/.test(mapShellMatch[0]), 'Stop map shell must be visible by default without hidden');
  assert.ok(stopHtml.includes('map-legend'), 'Stop map must render marker legend');
  assert.ok(stopHtml.includes('https://www.openstreetmap.org/?mlat=54.8471'), 'Stop map must include OpenStreetMap link');

  // 2. pageData.nearbyStops includes current stop, same-name sibling, and nearby village stop
  const stopDataMatch = stopHtml.match(/<script type="application\/json" id="vrap-page-data">([\s\S]*?)<\/script>/);
  assert.ok(stopDataMatch, 'Stop page must embed #vrap-page-data JSON');
  const stopPageData = JSON.parse(stopDataMatch[1]);
  assert.ok(Array.isArray(stopPageData.nearbyStops), 'pageData.nearbyStops must be an array');
  assert.ok(stopPageData.nearbyStops.length >= 3);
  const curEntry = stopPageData.nearbyStops.find((s) => s.stop_id === 'ST_NEMENCINE');
  const sibEntry = stopPageData.nearbyStops.find((s) => s.stop_id === 'ST_NEMENCINE_2');
  const kEntry = stopPageData.nearbyStops.find((s) => s.stop_id === 'ST_NEMENCINE_K');
  assert.equal(curEntry?.isCurrent, true);
  assert.equal(sibEntry?.isSameName, true);
  assert.ok(kEntry && kEntry.distanceM > 0 && kEntry.stop_name === 'Nemenčinės k.');
  assert.ok(String(sibEntry?.directionSummary || '').includes('Paberžė'));
  assert.ok(Array.isArray(sibEntry?.routes) && sibEntry.routes.includes('148'));
  assert.ok(String(kEntry?.url || '').includes('/lt/stop/ST_NEMENCINE_K'));

  // 3. Nearby stops table replaces raw (ST_NEMENCINE) pills
  assert.match(stopHtml, /class="data-table nearby-stops-table"/);
  assert.ok(!stopHtml.includes('(ST_NEMENCINE)'), 'Stop page must not display raw GTFS stop codes like (ST_NEMENCINE)');
  assert.ok(stopHtml.includes('Nemenčinės k.'), 'Nearby stops table must list Nemenčinės k.');

  // 4. Simpler departures table renders route 148 and 09:00
  assert.match(stopHtml, /class="data-table departures-table"/);
  assert.ok(stopHtml.includes('09:00'));

  // 5. QR poster is collapsed inside <details class="card qr-poster-collapse"> without open attribute
  const qrDetailsMatch = stopHtml.match(/<details class="card qr-poster-collapse"[^>]*>/);
  assert.ok(qrDetailsMatch, 'QR poster must be inside collapsed <details class="card qr-poster-collapse">');
  assert.ok(!/\bopen\b/.test(qrDetailsMatch[0]), 'QR poster <details> must be collapsed by default');
  assert.ok(stopHtml.includes('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(stopHtml.includes('/api/stops/ST_NEMENCINE/qr.svg'));

  // 6. Single-endpoint planner links resolve human-readable stop names while keeping hidden stop:ID
  const fromOnlyHtml = await (await fetch(`${baseUrl}/lt/?from=stop%3AST_VILNIUS`)).text();
  assert.match(fromOnlyHtml, /id="from-input"[^>]*value="Vilniaus AS"/);
  assert.match(fromOnlyHtml, /id="from-id"[^>]*value="stop:ST_VILNIUS"/);
  assert.ok(!/id="from-input"[^>]*value="stop:ST_VILNIUS"/.test(fromOnlyHtml));

  const toOnlyHtml = await (await fetch(`${baseUrl}/lt/?to=stop%3AST_VILNIUS`)).text();
  assert.match(toOnlyHtml, /id="to-input"[^>]*value="Vilniaus AS"/);
  assert.match(toOnlyHtml, /id="to-id"[^>]*value="stop:ST_VILNIUS"/);
  assert.ok(!/id="to-input"[^>]*value="stop:ST_VILNIUS"/.test(toOnlyHtml));
});

test('Winter visual UX, animated bus strip, AI/DI guide (/lt/ai), /skill.md, and new-window MCP links', async (t) => {
  const db = createSeededDb();
  const { server, baseUrl } = await startTestServer(db, { baseUrl: 'https://vrap.mpro.site' });
  t.after(() => {
    server.close();
    db.close();
  });

  // 1. /skill.md serves public Markdown instructions for AI assistants (POST /mcp + GET REST fallback)
  const skillRes = await fetch(`${baseUrl}/skill.md`);
  assert.equal(skillRes.status, 200);
  assert.match(skillRes.headers.get('content-type') || '', /text\/markdown/);
  const skillText = await skillRes.text();
  assert.match(skillText, /^---\nname: vrap-vilnius-district-transit/);
  assert.ok(skillText.includes('POST https://vrap.mpro.site/mcp'));
  assert.ok(skillText.includes('plan_journey'));
  assert.ok(skillText.includes('/api/places/search'));
  assert.ok(skillText.includes('Nemenčinėlė'));

  // 2. /lt/ai renders non-technical Lithuanian DI Skill copy/paste guide + new-window technical links
  const aiLtRes = await fetch(`${baseUrl}/lt/ai`);
  assert.equal(aiLtRes.status, 200);
  const aiLtHtml = await aiLtRes.text();
  assert.ok(aiLtHtml.includes('DI įgūdis ir MCP ryšys'));
  assert.ok(!aiLtHtml.includes('Kūrėjams'));
  assert.ok(aiLtHtml.includes('/assets/themes/christmas/ai-assistant.webp'));
  assert.ok(aiLtHtml.includes('id="ai-skill-code"'));
  assert.ok(aiLtHtml.includes('id="ai-mcp-url"'));
  assert.ok(aiLtHtml.includes('id="ai-mcp-config"'));
  assert.ok(aiLtHtml.includes('js-copy-target'));
  assert.ok(aiLtHtml.includes('js-copy-text'));
  for (const href of ['/skill.md', '/.well-known/mcp.json', '/llms.txt', '/llms-full.txt']) {
    const linkMatch = aiLtHtml.match(new RegExp(`<a[^>]*href="${href.replace('.', '\\.')}"[^>]*>`));
    assert.ok(linkMatch, `Expected technical link ${href} on /lt/ai`);
    assert.ok(linkMatch[0].includes('target="_blank"'), `${href} must open in a new window`);
    assert.ok(linkMatch[0].includes('rel="noopener noreferrer"'), `${href} must include noopener noreferrer`);
  }

  // 3. /en/ai and lost-found winter illustration work cleanly
  const aiEnRes = await fetch(`${baseUrl}/en/ai`);
  assert.equal(aiEnRes.status, 200);
  const aiEnHtml = await aiEnRes.text();
  assert.ok(aiEnHtml.includes('AI Assistant Skill'));

  const lfRes = await fetch(`${baseUrl}/lt/lost-found`);
  assert.equal(lfRes.status, 200);
  const lfHtml = await lfRes.text();
  assert.ok(lfHtml.includes('/assets/themes/christmas/lost-found.webp'));

  // 4. Homepage /lt/ has winter illustrations, snow canvas/toggle, bus strip, quick chips, footer DI link, and zero inline scripts
  const homeRes = await fetch(`${baseUrl}/lt/`);
  assert.equal(homeRes.status, 200);
  const homeHtml = await homeRes.text();
  assert.ok(homeHtml.includes('/assets/themes/christmas/bus-hero.webp'));
  assert.ok(homeHtml.includes('id="winter-snow-canvas"'));
  assert.ok(homeHtml.includes('id="snow-toggle-btn"'));
  assert.ok(homeHtml.includes('class="winter-bus-btn"'));
  assert.ok(homeHtml.includes('js-quick-route'));
  assert.ok(homeHtml.includes('/lt/ai'));
  assert.ok(homeHtml.includes('DI asistentams'));
  assert.ok(!homeHtml.includes('Kūrėjams'));

  for (const rawFooterHref of ['/skill.md', '/llms.txt', '/.well-known/mcp.json']) {
    const m = homeHtml.match(new RegExp(`<a[^>]*href="${rawFooterHref.replace('.', '\\.')}"[^>]*>`));
    assert.ok(m, `Expected footer link ${rawFooterHref}`);
    assert.ok(m[0].includes('target="_blank"'), `Footer ${rawFooterHref} must open in new window`);
    assert.ok(m[0].includes('noopener noreferrer'), `Footer ${rawFooterHref} must set rel="noopener noreferrer"`);
  }

  const scriptTags = [...homeHtml.matchAll(/<script\b([^>]*)>/gi)].map((m) => m[1]);
  for (const attrs of scriptTags) {
    assert.ok(
      /type=["']application\/(ld\+)?json["']/i.test(attrs) || /src=["']\/js\/(?:app|consent-tracking)\.js(?:\?v=[0-9a-f]+)?["']/i.test(attrs),
      `Unexpected inline script on homepage: ${attrs}`,
    );
  }

  // 5. Discovery routes advertise /skill.md and /lt/ai
  const robots = await (await fetch(`${baseUrl}/robots.txt`)).text();
  assert.ok(robots.includes('/skill.md'));
  const sitemap = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
  assert.ok(sitemap.includes('/lt/ai'));
  const mcpJson = await (await fetch(`${baseUrl}/.well-known/mcp.json`)).json();
  assert.equal(mcpJson.skillUrl, 'https://vrap.mpro.site/skill.md');
  assert.equal(mcpJson.humanGuideUrl, 'https://vrap.mpro.site/lt/ai');
});

test('Info hygiene sanitizer, governance filtering, cross-origin media headers, alerts, and planner map toggle UI', async (t) => {
  // 1. Helpers strip WP shortcodes, MS Word Style Definitions, Elementor wrappers, Cyrillic Еur, and empty spacers
  const rawSummary =
    '[vc_row][vc_column][volcanno_heading heading_style=”custom-heading-02″ title=”AUTOBUSŲ NUOMA” title_size=”h1″][/vc_column][/vc_row] Normal 0 19 false false false LT X-NONE X-NONE /* Style Definitions */ table.MsoNormalTable {mso-style-name:"Įprastoji lentelė";} Skelbimas 42,00 \u0415ur&nbsp;galutinis';
  const cleanedSummary = cleanLegacyWpText(rawSummary);
  assert.ok(!cleanedSummary.includes('[vc_row]'));
  assert.ok(!cleanedSummary.includes('[volcanno_heading'));
  assert.ok(!cleanedSummary.includes('Style Definitions'));
  assert.ok(!cleanedSummary.includes('Normal 0 19'));
  assert.ok(!cleanedSummary.includes('\u0415ur'));
  assert.ok(cleanedSummary.includes('42,00 Eur galutinis'));

  // Truncated MS Word summary without closing brace (as seen in aukcionai)
  const truncatedWord = cleanLegacyWpText(
    'AUKCIONAI Skelbimas apie viešąjį prekių aukcioną. Normal 0 19 false false false LT X-NONE X-NONE /* Style Definitions */ table.MsoNormalTable {mso-style-name:"Įprastoji lentelė"; mso-style-parent:""',
  );
  assert.equal(truncatedWord, 'AUKCIONAI Skelbimas apie viešąjį prekių aukcioną.');

  const dirtyHtml =
    '<p>[vc_row][vc_column][vc_column_text]</p><p>&nbsp;</p><div class="elementor-hidden-desktop"><p>Tikras tekstas 58,00 \u0415ur</p></div><style>.foo{color:red}</style><script>alert(1)</script>';
  const cleanedHtml = sanitizeRichHtml(dirtyHtml);
  assert.ok(!cleanedHtml.includes('[vc_row]'));
  assert.ok(!cleanedHtml.includes('elementor-hidden-desktop'));
  assert.ok(!cleanedHtml.includes('<p>&nbsp;</p>'));
  assert.ok(!cleanedHtml.includes('<script>'));
  assert.ok(!cleanedHtml.includes('\u0415ur'));
  assert.ok(cleanedHtml.includes('Tikras tekstas 58,00 Eur'));

  // 2. Seed dirty WP pages, excluded corridor pages, hidden monthly passes, and LT contradiction localization
  const db = createSeededDb();
  const insPage = db.prepare(`
    INSERT OR REPLACE INTO site_pages (slug, wp_page_id, category, title_lt, summary_lt, body_html_lt, plain_text_lt, attachments_json, translations_json, source_url, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insPage.run('apie-mus', 201, 'about', 'APIE MUS', '[vc_row][vc_column] Apie įmonę', '<p>[vc_row]</p><p>\u00a0</p><p>Įmonės veikla</p>', 'Įmonės veikla', '[]', '{}', 'https://www.vrap.lt/apie-mus/', '2026-11-01T10:00:00Z');
  insPage.run('autobusu-nuoma-naujas', 202, 'services', 'Autobusų nuoma naujas', '[volcanno_heading title=”NUOMA”]', '<p>[vc_row]Nuoma</p>', 'Nuoma', '[]', '{}', 'https://www.vrap.lt/autobusu-nuoma-naujas/', '2026-11-01T10:00:00Z');
  insPage.run('isuzu-turquoise-2016-m', 203, 'services', 'ISUZU TURQUOISE 2016 m', 'ISUZU TURQUOISE 2016 m', '<p>ISUZU TURQUOISE 2016 m</p>', 'ISUZU', '[]', '{}', 'https://www.vrap.lt/isuzu/', '2026-11-01T10:00:00Z');
  insPage.run('nemencines-kryptis', 204, 'services', 'NEMENČINĖS KRYPTIS', 'Krypčių tvarkaraščiai', '<p>Kryptis</p>', 'Kryptis', '[]', '{}', 'https://www.vrap.lt/nemencines-kryptis/', '2026-11-01T10:00:00Z');
  insPage.run('home-it-security', 205, 'about', 'Vilniaus rajono autobusų parkas', 'Demo pradžia', '<p>Demo</p>', 'Demo', '[]', '{}', 'https://www.vrap.lt/', '2026-11-01T10:00:00Z');
  insPage.run('tvarkarasciai', 206, 'services', 'TVARKARAŠČIAI', 'Tuščias iframe', '<iframe></iframe>', '', '[]', '{}', 'https://www.vrap.lt/tvarkarasciai/', '2026-11-01T10:00:00Z');

  db.prepare(`
    INSERT INTO monthly_passes (route_label, pass_type, price_full_eur, price_50_eur, price_80_eur, notes_lt)
    VALUES ('NEMENČINĖ-VILNIUS', 'workdays', 42.0, 21.0, 8.4, 'Pastaba: puslapio HTML šis blokas paslėptas klasėmis elementor-hidden-desktop/tablet/mobile | Šaltinyje „\u0415ur“ užrašyta su kirilicos raide Е.')
  `).run();

  const fullApp = createApp(db, { baseUrl: 'https://vrap.mpro.site' });
  const srv = await new Promise((resolve) => {
    const s = fullApp.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      resolve({ server: s, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });

  t.after(() => {
    srv.server.close();
    db.close();
  });

  // 3. Cross-origin headers on /media/* and /assets/* ONLY; /api/health retains same-origin CORP
  const logoRes = await fetch(`${srv.baseUrl}/assets/vrap-logo.png`);
  assert.equal(logoRes.status, 200);
  assert.equal(logoRes.headers.get('cross-origin-resource-policy'), 'cross-origin');
  assert.equal(logoRes.headers.get('access-control-allow-origin'), '*');

  const mp4Res = await fetch(`${srv.baseUrl}/media/vrap-explainer-lt.mp4`, { method: 'HEAD' });
  assert.equal(mp4Res.status, 200);
  assert.equal(mp4Res.headers.get('cross-origin-resource-policy'), 'cross-origin');
  assert.equal(mp4Res.headers.get('access-control-allow-origin'), '*');

  const apiHealthRes = await fetch(`${srv.baseUrl}/api/health`);
  assert.equal(apiHealthRes.status, 200);
  assert.equal(apiHealthRes.headers.get('cross-origin-resource-policy'), 'same-origin');

  // 4. /lt/info excludes corridor/stub/demo pages, localizes labels, strips WP/Word noise, uses winter poster
  const infoLtHtml = await (await fetch(`${srv.baseUrl}/lt/info`)).text();
  assert.ok(!infoLtHtml.includes('[vc_row]'));
  assert.ok(!infoLtHtml.includes('elementor-hidden'));
  assert.ok(!infoLtHtml.includes('Audit metadata:'));
  assert.ok(!infoLtHtml.includes('resolved_autonomously'));
  assert.ok(!infoLtHtml.includes('id="page-nemencines-kryptis"'));
  assert.ok(!infoLtHtml.includes('id="page-home-it-security"'));
  assert.ok(!infoLtHtml.includes('id="page-tvarkarasciai"'));
  assert.ok(!infoLtHtml.includes('id="page-autobusu-nuoma-naujas"'));
  assert.ok(!infoLtHtml.includes('id="page-isuzu-turquoise-2016-m"'));
  assert.ok(infoLtHtml.includes('id="page-apie-mus"'));
  assert.ok(infoLtHtml.includes('poster="/assets/themes/christmas/bus-hero.webp"'));
  assert.ok(infoLtHtml.includes('302409486'));
  assert.ok(infoLtHtml.includes('LT257300010116840083'));
  assert.ok(infoLtHtml.includes('Išspręsta'));

  // 5. /lt/alerts uses dedicated alert labels (not info.legacyPagesHeading or trailing genitive hack)
  const alertsLtHtml = await (await fetch(`${srv.baseUrl}/lt/alerts`)).text();
  assert.ok(alertsLtHtml.includes('Skaityti visą pranešimą'));
  assert.ok(alertsLtHtml.includes('Tik aktyvūs (1)'));
  assert.ok(!alertsLtHtml.includes('Išsaugoti informaciniai puslapiai'));

  // 6. SSR planner with itineraries keeps map collapsed on initial load with mapToggleShow on #toggle-map-btn
  const planLtHtml = await (
    await fetch(`${srv.baseUrl}/lt/?from=stop:ST_VILNIUS&to=stop:ST_NEMENCINE&date=2026-11-24&timeHm=07:30`)
  ).text();
  const toggleBtnMatch = planLtHtml.match(/<button[^>]*id="toggle-map-btn"[^>]*>([\s\S]*?)<\/button>/);
  assert.ok(toggleBtnMatch, 'Expected #toggle-map-btn on planner page');
  assert.ok(toggleBtnMatch[0].includes('aria-expanded="false"'));
  assert.equal(toggleBtnMatch[1].trim(), 'Rodyti žemėlapį');
});

test('Expandable/collapsible top announcement carousel replaces permanent close button across single and multi-alert states', async (t) => {
  const db = createSeededDb();
  const app = createApp(db, { baseUrl: 'https://vrap.mpro.site' });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      resolve({ server: s, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });

  t.after(() => {
    srv.server.close();
    db.close();
  });

  // 1. Single active announcement: collapsible/expandable toggle without prev/next arrows or × dismiss
  const singleHtml = await (await fetch(`${srv.baseUrl}/lt/`)).text();
  assert.ok(singleHtml.includes('id="slim-top-alert"'));
  assert.ok(singleHtml.includes('data-alert-count="1"'));
  assert.ok(singleHtml.includes('data-toggle-alert-bar'));
  assert.ok(singleHtml.includes('data-alert-collapsed'));
  assert.ok(!singleHtml.includes('data-dismiss-alert'));
  assert.ok(!singleHtml.includes('data-alert-prev'));
  assert.ok(!singleHtml.includes('data-alert-next'));

  // 2. Insert 2 more active alerts (disruption + fare) -> 3 total, ordered disruption -> schedule_change -> fare
  const insAlert = db.prepare(`
    INSERT INTO announcements (
      wp_post_id, slug, published_at, updated_at, title_lt, summary_lt, body_html_lt,
      severity, affected_routes_json, affected_corridor, is_active, effective_from,
      effective_until, source_url, translations_json, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NULL, ?, '{}', 'test')
  `);
  insAlert.run(
    9001,
    'test-rudninkai-disruption',
    '2026-11-24T12:00:00Z',
    '2026-11-24T12:00:00Z',
    'Rūdninkų krypties vėlavimai',
    'Remonto darbai.',
    '<p>Vėluoja.</p>',
    'disruption',
    '["148"]',
    'nemencines-kryptis',
    '2026-11-24',
    'https://www.vrap.lt/a',
  );
  insAlert.run(
    9002,
    'test-fare-notice',
    '2026-11-23T10:00:00Z',
    '2026-11-23T10:00:00Z',
    'Nauja mėnesinių bilietų tvarka',
    'Tarifų naujiena.',
    '<p>Bilietai.</p>',
    'fare',
    '[]',
    '',
    '2026-11-23',
    'https://www.vrap.lt/b',
  );

  const multiHtml = await (await fetch(`${srv.baseUrl}/lt/`)).text();
  assert.ok(multiHtml.includes('data-alert-count="3"'));
  assert.ok(multiHtml.includes('data-autoplay-ms="6000"'));
  assert.ok(multiHtml.includes('data-alert-track'));
  assert.ok(multiHtml.includes('data-alert-prev'));
  assert.ok(multiHtml.includes('data-alert-next'));
  assert.ok(multiHtml.includes('data-alert-counter'));
  assert.ok(multiHtml.includes('1 / 3'));
  assert.ok(multiHtml.includes('/lt/alerts#alert-test-rudninkai-disruption'));
  assert.ok(multiHtml.includes('/lt/alerts#alert-test-fare-notice'));
  assert.ok(!multiHtml.includes('data-dismiss-alert'));

  // Disruption badge appears before fare badge inside carousel slides
  assert.ok(
    multiHtml.indexOf('Rūdninkų krypties vėlavimai') < multiHtml.indexOf('Nauja mėnesinių bilietų tvarka'),
  );

  // Collapsed bar also exposes disruption status dot & translated count
  assert.ok(multiHtml.includes('top-notice__collapsed-dot is-disruption'));
  assert.ok(multiHtml.includes('Aktyvūs pranešimai (3)'));

  // Zero inline scripts
  for (const m of multiHtml.matchAll(/<script\b([^>]*)>/gi)) {
    assert.ok(/application\/(ld\+)?json|src="\/js\/(?:app|consent-tracking)\.js(?:\?v=[0-9a-f]+)?"/i.test(m[1]), `Unexpected inline script: ${m[1]}`);
  }

  // 3. /lt/alerts cards include id="alert-<slug>" anchors for carousel deep links
  const alertsHtml = await (await fetch(`${srv.baseUrl}/lt/alerts`)).text();
  assert.ok(alertsHtml.includes('id="alert-test-rudninkai-disruption"'));
  assert.ok(alertsHtml.includes('id="alert-test-fare-notice"'));
});

test('Contacts page, legacy vrap.lt redirects, and all 13 adapted original info pages', async (t) => {
  const db = createSeededDb();
  const insPage = db.prepare(`
    INSERT OR REPLACE INTO site_pages (slug, wp_page_id, category, title_lt, summary_lt, body_html_lt, plain_text_lt, attachments_json, translations_json, source_url, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const extraSlugs = [
    ...PUBLIC_INFO_SLUGS,
    'kontaktai',
    'tvarkarasciai',
    'autobusu-nuoma-naujas',
    'isuzu-turquoise-2016-m',
    'home-it-security',
  ];
  let idx = 500;
  for (const slug of extraSlugs) {
    idx += 1;
    const bodyHtml =
      slug === 'korupcijos-prevencija'
        ? '<p>Pranesimai apie korupcija.</p><p>Pranesimai apie korupcija.</p><p>Pazeidimus fiksuoja atsakingas asmuo.</p>'
        : `<p>${slug} turinys.</p>`;
    insPage.run(
      slug,
      idx,
      slug === 'menesiniai-bilietai' || slug === 'aktuali-informacija' || slug === 'teisine-informacija' || slug === 'keleiviu-kontrole'
        ? 'tariffs'
        : slug === 'autobusu-nuoma' || slug === 'patalpu-nuoma'
          ? 'services'
          : 'about',
      slug.toUpperCase(),
      `Santrauka ${slug}`,
      bodyHtml,
      `${slug} tekstas`,
      '[]',
      '{}',
      `https://www.vrap.lt/${slug}/`,
      '2026-11-24T10:00:00Z',
    );
  }

  db.prepare(`
    INSERT INTO monthly_passes (route_label, pass_type, price_full_eur, price_50_eur, price_80_eur, notes_lt)
    VALUES ('NEMENČINĖ-VILNIUS', 'workdays', 42.0, 21.0, 8.4, 'Pastaba testui')
  `).run();

  const app = createApp(db, { baseUrl: 'https://vrap.mpro.site' });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      resolve({ server: s, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });

  t.after(() => {
    srv.server.close();
    db.close();
  });

  // 1. /lt/contacts and /en/contacts return 200 with both locations, requisites, map, and nav/footer links
  for (const lang of ['lt', 'en']) {
    const res = await fetch(`${srv.baseUrl}/${lang}/contacts`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('+370 5 237 1837'));
    assert.ok(html.includes('+370 5 238 1047'));
    assert.ok(html.includes('info@vrap.lt'));
    assert.ok(html.includes('302409486'));
    assert.ok(html.includes('LT257300010116840083'));
    assert.ok(html.includes('Bažnyčios g. 21'));
    assert.ok(html.includes('Švenčionių g. 112'));
    assert.ok(html.includes('id="planner-map"'));
    assert.ok(html.includes('id="vrap-page-data"'));
    assert.ok(html.includes(`href="/${lang}/contacts"`));
    for (const m of html.matchAll(/<script\b([^>]*)>/gi)) {
      assert.ok(/application\/(ld\+)?json|src="\/js\/(?:app|consent-tracking)\.js(?:\?v=[0-9a-f]+)?"/i.test(m[1]), `Unexpected inline script: ${m[1]}`);
    }
  }

  // 2. Legacy language-prefixed and root-level vrap.lt redirects (with and without trailing slash)
  for (const p of ['/lt/kontaktai', '/lt/info/kontaktai']) {
    const res = await fetch(`${srv.baseUrl}${p}`, { redirect: 'manual' });
    assert.equal(res.status, 301, `Expected 301 for ${p}`);
    assert.equal(res.headers.get('location'), '/lt/contacts');
  }

  const rootRedirectCases = [
    ['/kontaktai', '/lt/contacts'],
    ['/kontaktai/', '/lt/contacts'],
    ['/tvarkarasciai', '/lt/routes'],
    ['/tvarkarasciai/', '/lt/routes'],
    ['/apie-mus', '/lt/info/apie-mus'],
    ['/apie-mus/', '/lt/info/apie-mus'],
    ['/apie-mus/veikla', '/lt/info/veikla'],
    ['/apie-mus/viesieji-pirkimai', '/lt/info/viesieji-pirkimai'],
    ['/apie-mus/karjera', '/lt/info/karjera'],
    ['/apie-mus/aukcionai', '/lt/info/aukcionai'],
    ['/autobusu-nuoma', '/lt/info/autobusu-nuoma'],
    ['/autobusu-nuoma/', '/lt/info/autobusu-nuoma'],
    ['/patalpu-nuoma', '/lt/info/patalpu-nuoma'],
    ['/menesiniai-bilietai', '/lt/info/menesiniai-bilietai'],
    ['/aktuali-informacija', '/lt/info/aktuali-informacija'],
    ['/keleiviu-kontrole', '/lt/info/keleiviu-kontrole'],
    ['/korupcijos-prevencija', '/lt/info/korupcijos-prevencija'],
    ['/teisine-informacija', '/lt/info/teisine-informacija'],
    ['/veiklos-sritys', '/lt/info/veiklos-sritys'],
  ];
  for (const [legacyPath, expectedLocation] of rootRedirectCases) {
    const res = await fetch(`${srv.baseUrl}${legacyPath}`, { redirect: 'manual' });
    assert.equal(res.status, 302, `Expected 302 for ${legacyPath}`);
    assert.equal(res.headers.get('location'), expectedLocation, `Unexpected location for ${legacyPath}`);
  }

  // 3. All 13 adapted /lt/info/<slug> pages render HTTP 200 with structured UI and zero inline JS
  assert.equal(PUBLIC_INFO_SLUGS.length, 13);
  for (const slug of PUBLIC_INFO_SLUGS) {
    const res = await fetch(`${srv.baseUrl}/lt/info/${slug}`);
    assert.equal(res.status, 200, `Expected 200 for /lt/info/${slug}`);
    const html = await res.text();
    assert.ok(html.includes('site-footer__nav'));
    assert.ok(html.includes('site-footer__more'));
    for (const m of html.matchAll(/<script\b([^>]*)>/gi)) {
      assert.ok(/application\/(ld\+)?json|src="\/js\/(?:app|consent-tracking)\.js(?:\?v=[0-9a-f]+)?"/i.test(m[1]), `Unexpected inline script on ${slug}: ${m[1]}`);
    }
    if (slug === 'autobusu-nuoma') {
      assert.ok(html.includes('SETRA 315'));
      assert.ok(html.includes('VOLVO B10-400'));
      assert.ok(html.includes('ISUZU NOVO'));
    } else if (slug === 'veiklos-sritys') {
      assert.ok(html.includes('08-077-K-0009'));
      assert.ok(html.includes('08-009-K-0011'));
      assert.ok(html.includes('08-019-T-0005'));
    } else if (slug === 'menesiniai-bilietai') {
      assert.ok(html.includes('302409486'));
      assert.ok(html.includes('LT257300010116840083'));
      assert.ok(html.includes('NEMENČINĖ-VILNIUS'));
    } else if (slug === 'korupcijos-prevencija') {
      const deduped = dedupeRichHtmlBlocks('<p>Dup block.</p><p>Dup block.</p><p>Unique.</p>');
      assert.equal(deduped.split('Dup block.').length - 1, 1);
      assert.equal(deduped.split('Unique.').length - 1, 1);
      assert.ok(html.includes('reporting-channels-grid'));
      assert.ok(html.includes('Bažnyčios g. 21'));
      assert.ok(html.includes('+370 5 238 1047'));
      assert.ok(html.includes('info@vrap.lt'));
    } else if (slug === 'aukcionai') {
      assert.ok(html.includes('aukcionai-bank-wrap'));
      assert.ok(html.includes('LT257300010116840083'));
    }
  }

  // 4. /lt/info directory links /lt/contacts and all 13 slugs while excluding stub/demo/deprecated slugs
  const infoHtml = await (await fetch(`${srv.baseUrl}/lt/info`)).text();
  assert.ok(infoHtml.includes('id="sec-directory"'));
  assert.ok(infoHtml.includes('/lt/contacts'));
  for (const slug of PUBLIC_INFO_SLUGS) {
    assert.ok(infoHtml.includes(`/lt/info/${slug}`), `Missing directory link for ${slug}`);
  }
  for (const hiddenSlug of ['tvarkarasciai', 'autobusu-nuoma-naujas', 'isuzu-turquoise-2016-m', 'home-it-security']) {
    assert.ok(!infoHtml.includes(`/lt/info/${hiddenSlug}`), `Hidden slug leaked in /lt/info: ${hiddenSlug}`);
  }

  // 5. /sitemap.xml lists /lt/contacts and all 13 public info pages, excluding kontaktai and tvarkarasciai
  const sitemapXml = await (await fetch(`${srv.baseUrl}/sitemap.xml`)).text();
  assert.ok(sitemapXml.includes('/lt/contacts'));
  for (const slug of PUBLIC_INFO_SLUGS) {
    assert.ok(sitemapXml.includes(`/lt/info/${slug}`), `Missing sitemap entry for ${slug}`);
  }
  assert.ok(!sitemapXml.includes('/lt/info/kontaktai'));
  assert.ok(!sitemapXml.includes('/lt/info/tvarkarasciai'));
});

test('Mobile header utility link, Contacts openNow status, snow z-index, and touch-safe bus animation', async (t) => {
  const db = createSeededDb();
  const app = createApp(db, { baseUrl: 'https://vrap.mpro.site' });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      resolve({ server: s, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });

  t.after(() => {
    srv.server.close();
    db.close();
  });

  // 1. Mobile header utility link in SSR layout points to /<lang>/lost-found
  for (const lang of ['lt', 'en']) {
    const html = await (await fetch(`${srv.baseUrl}/${lang}/`)).text();
    assert.match(html, new RegExp(`class="mobile-header-util[^"]*"\\s+href="/${lang}/lost-found"`));
  }

  // 2. renderContactsPage reads availability.dispatch.openNow and availability.office.openNow
  const openContactsHtml = renderContactsPage({
    lang: 'lt',
    availability: { dispatch: { openNow: true }, office: { openNow: true } },
  });
  assert.equal((openContactsHtml.match(/class="status-pill is-open"/g) || []).length, 4);
  assert.ok(!openContactsHtml.includes('status-pill is-closed'));

  // 3. app.css contains mobile snow layering, touch-safe bus hover guard, and container-type query
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const css = fs.readFileSync(path.join(__dirname, '../public/css/app.css'), 'utf8');
  assert.match(css, /\.winter-snow-canvas\s*\{[\s\S]*?z-index:\s*3;/);
  assert.match(css, /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)\s*\{\s*\.winter-bus-btn:hover\s*\{\s*animation-play-state:\s*paused;\s*\}/);
  assert.match(css, /\.winter-bus-scene\s*\{[\s\S]*?container-type:\s*inline-size;/);
});

test('Next-day fallback renders banner and itineraries in SSR, /api/plan, client JS, and stop detail page', async (t) => {
  const db = createSeededDb();

  // Add a weekday-only service & stop to test multi-day stop fallback (Saturday -> Monday)
  db.prepare(`
    INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon, wheelchair_boarding)
    VALUES ('ST_WD_ONLY', 'Darbo dienų st.', 'darbo dienu st', 54.82, 25.49, 0)
  `).run();
  db.prepare(`INSERT INTO stops_fts (stop_id, stop_name, norm_name) VALUES ('ST_WD_ONLY', 'Darbo dienų st.', 'darbo dienu st')`).run();
  db.prepare(`
    INSERT INTO calendar (service_id, monday, tuesday, wednesday, thursday, friday, saturday, sunday, start_date, end_date)
    VALUES ('SVC_WD', 1, 1, 1, 1, 1, 0, 0, '20260101', '20261231')
  `).run();
  db.prepare(`
    INSERT INTO trips (trip_id, route_id, service_id, trip_headsign, direction_id, shape_id, wheelchair_accessible, bikes_allowed)
    VALUES ('T_148_WD', 'R_148', 'SVC_WD', 'Vilniaus AS', 1, 'SHP_148', 1, 0)
  `).run();
  db.prepare(`
    INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence)
    VALUES ('T_148_WD', 25200, 25200, 'ST_WD_ONLY', 1),
           ('T_148_WD', 27000, 27000, 'ST_VILNIUS', 2)
  `).run();

  const app = createApp(db, { baseUrl: 'https://vrap.mpro.site' });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      resolve({ server: s, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });

  t.after(() => {
    srv.server.close();
    db.close();
  });

  // 1. Late-night SSR planner page falls back to tomorrow cleanly
  const ssrLtRes = await fetch(`${srv.baseUrl}/lt/?from=stop%3AST_VILNIUS&to=stop%3AST_NEMENCINE&mode=depart_at&date=2026-11-24&timeHm=23%3A55`);
  assert.equal(ssrLtRes.status, 200);
  const ssrLtHtml = await ssrLtRes.text();
  assert.ok(ssrLtHtml.includes('fallback-date-banner'));
  assert.ok(ssrLtHtml.includes('2026-11-25'));
  assert.ok(ssrLtHtml.includes('itinerary-card'));
  assert.ok(!ssrLtHtml.includes('card empty-state'));
  assert.ok(!/<h2>\s*Maršrutų nerasta\s*<\/h2>/.test(ssrLtHtml));

  const ssrEnRes = await fetch(`${srv.baseUrl}/en/?from=stop%3AST_VILNIUS&to=stop%3AST_NEMENCINE&mode=depart_at&date=2026-11-24&timeHm=23%3A55`);
  assert.equal(ssrEnRes.status, 200);
  const ssrEnHtml = await ssrEnRes.text();
  assert.ok(ssrEnHtml.includes("Showing tomorrow&#39;s departures (2026-11-25)") || ssrEnHtml.includes("Showing tomorrow's departures (2026-11-25)"));

  // 2. JSON /api/plan exposes fallback metadata and itineraries
  const apiRes = await fetch(`${srv.baseUrl}/api/plan?from=stop%3AST_VILNIUS&to=stop%3AST_NEMENCINE&mode=depart_at&date=2026-11-24&timeHm=23%3A55`);
  assert.equal(apiRes.status, 200);
  const apiJson = await apiRes.json();
  assert.equal(apiJson.fallbackApplied, true);
  assert.equal(apiJson.fallbackDaysAhead, 1);
  assert.equal(apiJson.date, '2026-11-25');
  assert.equal(apiJson.requestedDate, '2026-11-24');
  assert.equal(apiJson.requestedTimeHm, '23:55');
  assert.ok(apiJson.itineraries.length >= 1);

  // 3. Stop detail on inactive Saturday (2026-11-28) falls back to Monday (2026-11-30)
  const stopRes = await fetch(`${srv.baseUrl}/lt/stop/ST_WD_ONLY?date=2026-11-28`);
  assert.equal(stopRes.status, 200);
  const stopHtml = await stopRes.text();
  assert.ok(stopHtml.includes('fallback-date-banner'));
  assert.ok(stopHtml.includes('2026-11-30'));
  assert.ok(stopHtml.includes('07:00'));

  const stopApiJson = await (await fetch(`${srv.baseUrl}/api/stops/ST_WD_ONLY?date=2026-11-28`)).json();
  assert.equal(stopApiJson.fallbackApplied, true);
  assert.equal(stopApiJson.fallbackDaysAhead, 2);
  assert.equal(stopApiJson.date, '2026-11-30');
  assert.equal(stopApiJson.requestedDate, '2026-11-28');

  // 4. Client app.js + CSS contain fallback banner support
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const appJs = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
  assert.ok(appJs.includes('fallback-date-banner') && appJs.includes('nextDayTomorrowTitle'));
  const css = fs.readFileSync(path.join(__dirname, '../public/css/app.css'), 'utf8');
  assert.ok(css.includes('.fallback-date-banner'));
});

test('Samsung/stale-cache hardening: versioned assets, critical carousel CSS, reduced-motion autoplay still rotates', async (t) => {
  const db = createSeededDb();
  const app = createApp(db, { baseUrl: 'https://vrap.mpro.site' });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => {
      resolve({ server: s, baseUrl: `http://127.0.0.1:${s.address().port}` });
    });
  });
  t.after(() => {
    srv.server.close();
    db.close();
  });

  const html = await (await fetch(`${srv.baseUrl}/lt/`)).text();
  // Cache-busted asset URLs so a phone holding a 7-day cached pre-carousel app.css/app.js refetches
  assert.match(html, /href="\/css\/app\.css\?v=[0-9a-f]{10}"/);
  assert.match(html, /src="\/js\/app\.js\?v=[0-9a-f]{10}"/);
  // Versioned URL must still be served
  const cssUrl = html.match(/href="(\/css\/app\.css\?v=[0-9a-f]{10})"/)[1];
  const cssRes = await fetch(`${srv.baseUrl}${cssUrl}`);
  assert.equal(cssRes.status, 200);
  // Critical inline carousel structure so even a stale stylesheet renders one row
  const critical = html.match(/<style id="critical-carousel">([\s\S]*?)<\/style>/);
  assert.ok(critical, 'Expected inline #critical-carousel style');
  assert.ok(critical[1].includes('.top-notice__track') && critical[1].includes('display:flex'));
  assert.ok(critical[1].includes('.top-notice__slide') && critical[1].includes('flex:0 0 100%'));
  assert.ok(critical[1].includes('.top-notice__viewport') && critical[1].includes('overflow:hidden'));
  // Critical style must come before the external stylesheet link
  assert.ok(html.indexOf('id="critical-carousel"') < html.indexOf('/css/app.css?v='));

  // Samsung "remove animations" => prefers-reduced-motion; carousel must still auto-rotate (instant swap)
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const appJs = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
  const startFn = appJs.match(/function startAutoplay\(\) \{([\s\S]*?)\n    \}/);
  assert.ok(startFn, 'startAutoplay not found');
  assert.ok(!startFn[1].includes('prefersReducedMotion'), 'autoplay must not be disabled by reduced motion');
});

test('Mobile announcement banner stays compact: no wrapped controls row at <=520px', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const css = fs.readFileSync(path.join(__dirname, '../public/css/app.css'), 'utf8');
  const m = css.match(/@media \(max-width: 520px\) \{([\s\S]*?)\n\}\r?\n/);
  assert.ok(m, 'Expected @media (max-width: 520px) block');
  const block = m[1];
  assert.ok(!/flex-wrap:\s*wrap/.test(block), 'banner inner must not wrap controls onto a second row');
  assert.ok(!/flex:\s*1 0 100%/.test(block), 'viewport must not force a full-width row');
  assert.ok(/\.top-notice__nav--prev\s*\{[^}]*display:\s*none/.test(block), 'prev arrow hidden on small phones');
});

test('Static CSS/JS cache policy: unversioned URL always revalidates, versioned URL is immutable', async (t) => {
  const db = createSeededDb();
  const app = createApp(db, { baseUrl: 'https://vrap.mpro.site' });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve({ server: s, baseUrl: `http://127.0.0.1:${s.address().port}` }));
  });
  t.after(() => {
    srv.server.close();
    db.close();
  });
  for (const file of ['/css/app.css', '/js/app.js']) {
    const bare = await fetch(`${srv.baseUrl}${file}`);
    assert.equal(bare.status, 200);
    assert.equal(bare.headers.get('cache-control'), 'no-cache', `${file} unversioned must revalidate (a phone cached it for 7 days before)`);
    const versioned = await fetch(`${srv.baseUrl}${file}?v=abc1234567`);
    assert.equal(versioned.status, 200);
    assert.equal(versioned.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  }
});

test('PWA manifest, service worker, offline shell, localized EN footer, walkRadiusM controls, nearby panel, and map focus toolbar', async (t) => {
  const db = createSeededDb();
  const app = createApp(db, { baseUrl: 'https://vrap.mpro.site' });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve({ server: s, baseUrl: `http://127.0.0.1:${s.address().port}` }));
  });
  t.after(() => {
    srv.server.close();
    db.close();
  });

  // 1. Dynamic /manifest.webmanifest across languages
  const manLtRes = await fetch(`${srv.baseUrl}/manifest.webmanifest?lang=lt`);
  assert.equal(manLtRes.status, 200);
  assert.match(manLtRes.headers.get('content-type') || '', /application\/manifest\+json/i);
  const manLt = await manLtRes.json();
  assert.equal(manLt.display, 'standalone');
  assert.equal(manLt.orientation, 'any');
  assert.equal(manLt.start_url, '/lt/?source=pwa');
  assert.ok(Array.isArray(manLt.icons) && manLt.icons.length >= 3);
  assert.ok(manLt.icons.some((i) => i.sizes === '192x192' && i.src === '/assets/icon-192.png'));
  assert.ok(manLt.icons.some((i) => i.sizes === '512x512' && i.purpose === 'any'));
  assert.ok(manLt.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));
  assert.ok(Array.isArray(manLt.shortcuts) && manLt.shortcuts.length >= 4);
  assert.ok(Array.isArray(manLt.screenshots) && manLt.screenshots.length >= 2);
  assert.ok(manLt.screenshots.some((s) => s.form_factor === 'narrow' && s.sizes === '375x812' && s.src === '/assets/screenshot-mobile.png'));
  assert.ok(manLt.screenshots.some((s) => s.form_factor === 'wide' && s.sizes === '1280x900' && s.src === '/assets/screenshot-desktop.png'));
  for (const shot of ['/assets/screenshot-mobile.png', '/assets/screenshot-desktop.png']) {
    const shotRes = await fetch(`${srv.baseUrl}${shot}`);
    assert.equal(shotRes.status, 200, `${shot} must be served for Richer Install UI`);
  }

  const manEnRes = await fetch(`${srv.baseUrl}/manifest.webmanifest?lang=en`);
  assert.equal(manEnRes.status, 200);
  const manEn = await manEnRes.json();
  assert.equal(manEn.start_url, '/en/?source=pwa');

  // 2. Service worker served with no-cache and Scope /
  const swRes = await fetch(`${srv.baseUrl}/sw.js`);
  assert.equal(swRes.status, 200);
  assert.equal(swRes.headers.get('cache-control'), 'no-cache');
  assert.equal(swRes.headers.get('service-worker-allowed'), '/');
  const swBody = await swRes.text();
  assert.ok(swBody.includes("'/api/'") && swBody.includes('/offline.html'));

  // 3. Offline page & assetlinks
  const offRes = await fetch(`${srv.baseUrl}/offline.html`);
  assert.equal(offRes.status, 200);
  const offHtml = await offRes.text();
  assert.ok(!/<script\b/i.test(offHtml), 'offline.html must stay script-free');

  const assetLinksRes = await fetch(`${srv.baseUrl}/.well-known/assetlinks.json`);
  assert.equal(assetLinksRes.status, 200);
  assert.ok(Array.isArray(await assetLinksRes.json()));

  // 4. EN footer is localized (no leftover Lithuanian strings in /en/ footer), and floating PWA install bar sits outside <footer>
  const enHtml = await (await fetch(`${srv.baseUrl}/en/`)).text();
  assert.ok(enHtml.includes('href="/manifest.webmanifest?lang=en"'));
  assert.ok(enHtml.includes('apple-touch-icon'));
  for (const leakedLt of ['Mėnesiniai bilietai', 'Autobusų nuoma', 'Korupcijos prevencija', 'Viešieji pirkimai']) {
    assert.ok(!enHtml.includes(leakedLt), `EN footer leaked untranslated Lithuanian string: ${leakedLt}`);
  }
  assert.ok(enHtml.includes('Monthly passes'));
  assert.ok(enHtml.includes('id="pwa-reopen-btn"'));
  assert.ok(enHtml.includes('footer-util-btn'));
  assert.ok(enHtml.includes('href="/en/privacy"'));
  assert.ok(enHtml.includes('href="/en/terms"'));
  assert.match(enHtml, /class="site-footer__freshness"[\s\S]*?<time datetime="\d{4}-\d{2}-\d{2}">/);
  assert.ok(enHtml.includes('data-ios-hint="'));
  assert.ok(enHtml.includes('data-android-hint="'));
  assert.ok(enHtml.includes('data-desktop-hint="'));
  assert.ok(enHtml.includes('data-inapp-hint="'));
  const mainCloseIdx = enHtml.indexOf('</main>');
  const pwaCardIdx = enHtml.indexOf('id="pwa-install-card"');
  const footerOpenIdx = enHtml.indexOf('<footer class="site-footer"');
  assert.ok(mainCloseIdx > 0 && pwaCardIdx > mainCloseIdx && footerOpenIdx > pwaCardIdx, 'PWA install bar must live right after </main> before <footer>');

  // 5. Planner SSR renders walkRadiusM control, nearby-stops panel, map focus controls, and stop focus buttons
  const planHtml = await (
    await fetch(`${srv.baseUrl}/lt/?from=stop:ST_VILNIUS&to=stop:ST_NEMENCINE&date=2026-11-24&timeHm=07:30&walkRadiusM=1000`)
  ).text();
  assert.ok(planHtml.includes('id="walk-radius-select"'));
  assert.ok(planHtml.includes('id="map-focus-controls"'));
  assert.ok(planHtml.includes('id="map-focus-board"'));
  assert.ok(planHtml.includes('id="nearby-stops-panel"'));
  assert.ok(planHtml.includes('js-focus-stop-map'));
  // Still zero inline scripts
  for (const m of planHtml.matchAll(/<script\b([^>]*)>/gi)) {
    assert.ok(/application\/(ld\+)?json|src="\/js\/(?:app|consent-tracking)\.js(?:\?v=[0-9a-f]+)?"/i.test(m[1]), `Unexpected inline script: ${m[1]}`);
  }
});

test('Route detail and planner never leak unrelated route 174 or single-trip notices across the same corridor, and inline chips deep-link', async (t) => {
  const db = createSeededDb();
  const ins = db.prepare(`
    INSERT INTO announcements (
      wp_post_id, slug, published_at, updated_at, title_lt, summary_lt, body_html_lt,
      severity, affected_routes_json, affected_corridor, is_active, effective_from,
      effective_until, source_url, translations_json, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, '2026-01-01', NULL, ?, '{}', 'test')
  `);
  ins.run(
    9101,
    'keiciasi-174-marsruto-tvarkarastis',
    '2026-11-25T10:00:00Z',
    '2026-11-25T10:00:00Z',
    'KEIČIASI 174 MARŠRUTO TVARKARAŠTIS',
    '174 tvarkaraštis',
    '<p>174</p>',
    'schedule_change',
    '["174"]',
    'nemencines-kryptis',
    'https://www.vrap.lt/174',
  );
  ins.run(
    9102,
    'reisas-pailge',
    '2026-11-24T10:00:00Z',
    '2026-11-24T10:00:00Z',
    'Reisas, anksčiau išvykdavęs iš Nemenčinės 06:35 val., bus sutrumpintas iki Pailgės st.',
    '',
    '',
    'schedule_change',
    '[]',
    'nemencines-kryptis',
    'https://www.vrap.lt/reisas',
  );

  const app = createApp(db, { baseUrl: 'https://vrap.mpro.site' });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve({ server: s, baseUrl: `http://127.0.0.1:${s.address().port}` }));
  });
  t.after(() => {
    srv.server.close();
    db.close();
  });

  const routeDetail = await (await fetch(`${srv.baseUrl}/api/routes/148`)).json();
  assert.equal(routeDetail.ok, true);
  assert.deepEqual(
    routeDetail.announcements.map((a) => a.slug),
    ['nemencine-roadwork'],
  );

  const planRes = await (await fetch(`${srv.baseUrl}/api/plan?from=stop:ST_VILNIUS&to=stop:ST_NEMENCINE&date=2026-11-24&timeHm=07:30`)).json();
  assert.equal(planRes.ok, true);
  assert.deepEqual(
    planRes.itineraries[0].alerts.map((a) => a.slug),
    ['nemencine-roadwork'],
  );

  const planHtml = await (await fetch(`${srv.baseUrl}/lt/?from=stop:ST_VILNIUS&to=stop:ST_NEMENCINE&date=2026-11-24&timeHm=07:30`)).text();
  const mainStart = planHtml.indexOf('<main');
  assert.ok(mainStart > 0);
  const mainHtml = planHtml.slice(mainStart);
  assert.ok(mainHtml.includes('/lt/alerts#alert-nemencine-roadwork'));
  assert.ok(!mainHtml.includes('KEIČIASI 174 MARŠRUTO TVARKARAŠTIS'));
  assert.ok(!mainHtml.includes('Pailgės st.'));
});

test('External Photon POI + JAR business fallback works across /api/places/search, /api/plan, and SSR /:lang/', async (t) => {
  const db = createSeededDb();
  const insStop = db.prepare('INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon, wheelchair_boarding) VALUES (?, ?, ?, ?, ?, 1)');
  insStop.run('ST_PILAITE', 'Pilaitės pr.', 'pilaites pr', 54.7005, 25.2145);
  db.prepare('INSERT INTO stops_fts (stop_id, stop_name, norm_name) VALUES (?, ?, ?)').run('ST_PILAITE', 'Pilaitės pr.', 'pilaites pr');
  db.prepare('INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence) VALUES (?, ?, ?, ?, ?)').run(
    'T_148_1',
    8 * 3600 + 3600,
    8 * 3600 + 3600,
    'ST_PILAITE',
    4,
  );

  const photonMockFetch = async (url) => {
    if (String(url).includes('photon.komoot.io')) {
      return {
        ok: true,
        json: async () => ({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [25.2138191, 54.6991484] },
              properties: {
                countrycode: 'LT',
                city: 'Vilnius',
                street: 'Pilaitės pr.',
                housenumber: '16',
                name: 'Paysera',
                osm_key: 'amenity',
                osm_value: 'bank',
              },
            },
          ],
        }),
      };
    }
    return { ok: true, json: async () => ({ _data: [] }) };
  };

  const app = createApp(db, { baseUrl: 'https://vrap.mpro.site', fetchFn: photonMockFetch });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve({ server: s, baseUrl: `http://127.0.0.1:${s.address().port}` }));
  });
  t.after(() => {
    srv.server.close();
    db.close();
  });

  const searchRes = await (await fetch(`${srv.baseUrl}/api/places/search?q=Paysera&limit=8`)).json();
  assert.equal(searchRes.ok, true);
  assert.ok(searchRes.results.length >= 1);
  assert.equal(searchRes.results[0].label, 'Paysera');
  assert.equal(searchRes.results[0].subtitle, 'Pilaitės pr. 16, Vilnius');
  assert.ok(searchRes.results[0].id.startsWith('coord:'));

  const planRes = await (
    await fetch(`${srv.baseUrl}/api/plan?from=stop:ST_VILNIUS&to=Paysera&date=2026-11-24&timeHm=07:30`)
  ).json();
  assert.equal(planRes.ok, true);
  assert.ok(planRes.to?.label?.includes('Paysera'));
  assert.ok(planRes.itineraries.length >= 1);

  const ssrRes = await fetch(`${srv.baseUrl}/lt/?from=stop:ST_VILNIUS&to=Paysera&date=2026-11-24&timeHm=07:30`);
  assert.equal(ssrRes.status, 200);
  const html = await ssrRes.text();
  assert.ok(html.includes('Paysera'));
});

test('Expandable fullscreen map button (#expand-map-btn) & i18n keys render on planner, route, stop, and contacts pages', async (t) => {
  const db = createSeededDb();
  const app = createApp(db, { baseUrl: 'https://vrap.mpro.site' });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve({ server: s, baseUrl: `http://127.0.0.1:${s.address().port}` }));
  });
  t.after(() => {
    srv.server.close();
    db.close();
  });

  const paths = [
    '/lt/?from=stop:ST_VILNIUS&to=stop:ST_NEMENCINE&date=2026-11-24&timeHm=07:30',
    '/lt/route/148',
    '/lt/stop/ST_NEMENCINE',
    '/lt/contacts',
  ];

  for (const p of paths) {
    const res = await fetch(`${srv.baseUrl}${p}`);
    assert.equal(res.status, 200, `${p} must return HTTP 200`);
    const html = await res.text();
    assert.ok(html.includes('id="expand-map-btn"'), `${p} missing #expand-map-btn`);
    assert.ok(html.includes('Padidinti žemėlapį'), `${p} missing localized expand label`);
    assert.ok(html.includes('"mapExpand"'), `${p} missing pageData.i18n.mapExpand`);
    assert.ok(html.includes('"mapReduce"'), `${p} missing pageData.i18n.mapReduce`);
  }
});

test('Language switcher displays universal globe SVG, ISO code + endonym aria-label, and code pills across languages', async (t) => {
  const db = createSeededDb();
  const app = createApp(db, { baseUrl: 'https://vrap.mpro.site' });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve({ server: s, baseUrl: `http://127.0.0.1:${s.address().port}` }));
  });
  t.after(() => {
    srv.server.close();
    db.close();
  });

  const ltHtml = await (await fetch(`${srv.baseUrl}/lt/`)).text();
  assert.ok(ltHtml.includes('class="lang-switcher__globe"'), 'Expected .lang-switcher__globe SVG');
  assert.ok(ltHtml.includes('<span class="lang-switcher__code">LT</span>'), 'Expected compact LT code badge');
  assert.ok(ltHtml.includes('<span class="lang-switcher__label">Lietuvių</span>'), 'Expected Lietuvių endonym label');
  assert.ok(ltHtml.includes('Lietuvių, LT'), 'Expected aria-label to include both endonym and ISO code');
  assert.ok(ltHtml.includes('<span class="lang-option__code" aria-hidden="true">EN</span>English</a>'));

  const esHtml = await (await fetch(`${srv.baseUrl}/es/`)).text();
  assert.ok(esHtml.includes('class="lang-switcher__globe"'));
  assert.ok(esHtml.includes('<span class="lang-switcher__code">ES</span>'));
  assert.ok(esHtml.includes('Español, ES'));
});

test('Enriched alerts & routes expose direct timetable links, Before/After maps, effective dates, and source citations', async (t) => {
  const db = createSeededDb();

  db.prepare(
    `INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, route_type, route_color, route_text_color, corridor_slug, norm_name)
     VALUES (?, '53', ?, ?, 3, '00137F', 'FFFFFF', 'nemencines-kryptis', ?)`,
  ).run('53_3806', '174', 'Vilnius (Antakalnio ž.) – Bezdonys (senoji)', '174 old');
  db.prepare(
    `INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, route_type, route_color, route_text_color, corridor_slug, norm_name)
     VALUES (?, '53', ?, ?, 3, '00137F', 'FFFFFF', 'nemencines-kryptis', ?)`,
  ).run('53_24374', '174-2', 'Vilnius (Antakalnis) - Balžio g. - Bezdonys', '174-2 canonical');
  db.prepare(
    `INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, route_type, route_color, route_text_color, corridor_slug, norm_name)
     VALUES (?, '53', ?, ?, 3, '00137F', 'FFFFFF', 'nemencines-kryptis', ?)`,
  ).run('53_24345', '232-2', 'Vilnius - Skurbutėnai', '232-2 canonical');
  db.prepare(
    `INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, route_type, route_color, route_text_color, corridor_slug, norm_name)
     VALUES (?, '53', ?, ?, 3, '00137F', 'FFFFFF', 'nemencines-kryptis', ?)`,
  ).run('53_24361', '137', 'Vilnius (Pramogų arena) - Barskūnai', '137 canonical');

  const insStop = db.prepare(
    `INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon, wheelchair_boarding) VALUES (?, ?, ?, ?, ?, 0)`,
  );
  insStop.run('ST_ANT_174', 'Antakalnio žiedas', 'antakalnio ziedas', 54.7161, 25.3177);
  insStop.run('ST_BAJ_174', 'Bajorai', 'bajorai', 54.7975, 25.4561);
  insStop.run('ST_VAID_232', 'Vaidotai', 'vaidotai', 54.5987, 25.1763);
  insStop.run('ST_PAG_232', 'Pirmieji Pagiriai', 'pirmieji pagiriai', 54.5812, 25.2051);
  insStop.run('ST_PRAM_137', 'Pramogų arena', 'pramogu arena', 54.7141, 25.2762);

  const insCal = db.prepare(
    `INSERT INTO calendar (service_id, monday, tuesday, wednesday, thursday, friday, saturday, sunday, start_date, end_date)
     VALUES (?, 1, 1, 1, 1, 1, 1, 1, ?, ?)`,
  );
  insCal.run('CAL_174_OLD', '20150701', '20300630');
  insCal.run('CAL_174_NEW', '20260901', '20271231');
  insCal.run('CAL_232_OLD', '20260301', '20271109');
  insCal.run('CAL_232_NEW', '20261110', '20271231');

  const insShape = db.prepare(`INSERT INTO shapes (shape_id, points_json) VALUES (?, ?)`);
  insShape.run('SHP_174_N', JSON.stringify([[25.3177, 54.7161], [25.4561, 54.7975], [25.5123, 54.8012]]));
  insShape.run('SHP_232_O', JSON.stringify([[25.2827, 54.6708], [25.1763, 54.5987], [25.1951, 54.5212]]));
  insShape.run('SHP_232_N', JSON.stringify([[25.2827, 54.6708], [25.2051, 54.5812], [25.1951, 54.5212]]));

  const insTrip = db.prepare(
    `INSERT INTO trips (trip_id, route_id, service_id, trip_headsign, direction_id, shape_id) VALUES (?, ?, ?, ?, 0, ?)`,
  );
  insTrip.run('T_174_O', '53_3806', 'CAL_174_OLD', 'Bezdonys', 'SHP_174_N');
  insTrip.run('T_174_N', '53_24374', 'CAL_174_NEW', 'Bezdonys', 'SHP_174_N');
  insTrip.run('T_232_O', '53_24345', 'CAL_232_OLD', 'Skurbutėnai', 'SHP_232_O');
  insTrip.run('T_232_N', '53_24345', 'CAL_232_NEW', 'Skurbutėnai', 'SHP_232_N');
  insTrip.run('T_137_N', '53_24361', 'CAL_174_NEW', 'Barskūnai', 'SHP_174_N');

  const insSt = db.prepare(
    `INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence) VALUES (?, ?, ?, ?, ?)`,
  );
  insSt.run('T_174_O', 3600, 3600, 'ST_ANT_174', 1);
  insSt.run('T_174_O', 4800, 4800, 'ST_BEZDONYS', 2);
  insSt.run('T_174_N', 3600, 3600, 'ST_ANT_174', 1);
  insSt.run('T_174_N', 4200, 4200, 'ST_BAJ_174', 2);
  insSt.run('T_174_N', 4800, 4800, 'ST_BEZDONYS', 3);

  insSt.run('T_232_O', 3600, 3600, 'ST_VILNIUS', 1);
  insSt.run('T_232_O', 4200, 4200, 'ST_VAID_232', 2);
  insSt.run('T_232_N', 3600, 3600, 'ST_VILNIUS', 1);
  insSt.run('T_232_N', 4200, 4200, 'ST_PAG_232', 2);
  insSt.run('T_137_N', 3600, 3600, 'ST_PRAM_137', 1);

  const insAnn = db.prepare(`
    INSERT INTO announcements (
      wp_post_id, slug, published_at, updated_at, title_lt, summary_lt, body_html_lt,
      severity, affected_routes_json, affected_corridor, is_active, effective_from,
      effective_until, source_url, translations_json, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'schedule_change', ?, 'nemencines-kryptis', 1, ?, NULL, ?, '{}', 'test')
  `);
  insAnn.run(
    13186,
    'keiciasi-174-marsruto-tvarkarastis',
    '2026-11-20T14:44:18Z',
    '2026-11-20T14:44:20Z',
    'KEIČIASI 174 MARŠRUTO TVARKARAŠTIS',
    'Informuojame, kad nuo 2026 m. gruodžio 1 d. keičiasi 174 maršruto tvarkaraštis.',
    '<p>Informuojame, kad <strong>nuo 2026 m. gruodžio 1 d.</strong> keičiasi 174 maršruto tvarkaraštis.</p><p><strong>Maršrute atsiranda nauja stotelė „Pušų“.</strong></p>',
    JSON.stringify(['174']),
    '2026-11-20',
    'https://www.vrap.lt/keiciasi-174-marsruto-tvarkarastis/',
  );
  insAnn.run(
    13160,
    'vaidotai-232-pakeitimai',
    '2026-10-22T13:54:56Z',
    '2026-10-22T13:54:58Z',
    'Nuo 2026 m. lapkričio 1 d. keičiasi 232 maršrutas',
    'Nuo nurodytos datos autobusai į Vaidotus nebeužsuks.',
    '<p>Nuo 2026 m. lapkričio 1 d. į Vaidotus nebeužsuks.</p>',
    JSON.stringify(['232']),
    '2026-11-01',
    'https://www.vrap.lt/vaidotai-232/',
  );
  insAnn.run(
    13157,
    '137-laiko-pakeitimai',
    '2026-10-16T04:43:59Z',
    '2026-10-16T04:44:01Z',
    'INFORMACIJA KELEIVIAMS DĖL 137 MARŠRUTO TVARKARAŠČIO PAKEITIMŲ',
    'Keičiami 137 maršruto išvykimo laikai.',
    '<p>Iš Pramogų arenos stotelės vietoje 15.00 val. autobusas išvyks 15.05 val.</p>',
    JSON.stringify(['137']),
    '2026-10-16',
    'https://www.vrap.lt/137-pakeitimai/',
  );

  const app = createApp(db, { baseUrl: 'https://vrap.mpro.site' });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve({ server: s, baseUrl: `http://127.0.0.1:${s.address().port}` }));
  });
  t.after(() => {
    srv.server.close();
    db.close();
  });

  const alertsHtml = await (await fetch(`${srv.baseUrl}/lt/alerts`)).text();
  assert.ok(alertsHtml.includes('2026-12-01'), 'Expected parsed Lithuanian effective date 2026-12-01');
  assert.ok(alertsHtml.includes('/lt/route/53_24374'), 'Expected direct link to canonical 53_24374 route');
  assert.ok(alertsHtml.includes('174 maršrutas ir tvarkaraštis'), 'Expected passenger-friendly 174 timetable CTA');
  assert.ok(alertsHtml.includes('alert-diff-list'), 'Expected scannable Before/After diff list');
  assert.ok(alertsHtml.includes('Pušų'), 'Expected new Pušų stop on 174 diff');
  assert.ok(alertsHtml.includes('Vaidotai'), 'Expected removed Vaidotai stop on 232 diff');
  assert.ok(alertsHtml.includes('15:00') && alertsHtml.includes('15:05'), 'Expected time shift on 137 diff');
  assert.ok(alertsHtml.includes('js-open-alert-map'), 'Expected interactive alert map triggers');
  assert.ok(alertsHtml.includes('Žemėlapis: prieš ir po'), 'Expected Before/After map CTA');
  assert.ok(alertsHtml.includes('Originalus pranešimas (vrap.lt)'), 'Expected secondary vrap.lt citation link');
  assert.ok(alertsHtml.includes('alert-portal-bridge'), 'Expected portal bridge links inside expanded notice');
  assert.ok(alertsHtml.includes('"page":"alerts"') && alertsHtml.includes('"alertMaps"'), 'Expected alerts pageData payload');

  const route174Html = await (await fetch(`${srv.baseUrl}/lt/route/174`)).text();
  assert.ok(route174Html.includes('53_24374'), 'Expected /lt/route/174 to resolve canonical 2026 variant 53_24374');
  assert.ok(route174Html.includes('Bajorai'), 'Expected active 174-2 stops');
  assert.ok(route174Html.includes('js-route-compare-map'), 'Expected route comparison map trigger');
  assert.ok(route174Html.includes('/lt/alerts#alert-keiciasi-174-marsruto-tvarkarastis'), 'Expected link back to full alert');

  const route232Html = await (await fetch(`${srv.baseUrl}/lt/route/232`)).text();
  assert.ok(route232Html.includes('"hasBeforeAfterDiff":true'), 'Expected Before/After diff flag in route 232 pageData');
});

test('SEO/GEO metadata, WCAG captions & focusable tables, IndexNow, CSP & GDPR/GPC consent shell', async (t) => {
  const db = createSeededDb();
  const sampleKey = '32f70fa38a94cf5dd86598f16922fd33';
  const syntheticPhKey = 'phc_' + 'ab12'.repeat(8);
  const trackingConfig = {
    gtmId: 'GTM-TEST999',
    ga4Id: 'G-TEST99999',
    matomoUrl: 'https://analytics.mainstreampro.cloud',
    matomoSiteId: '16',
    posthogHost: 'https://analytics.mainstreampro.cloud/ph',
    posthogKey: syntheticPhKey,
    clarityId: 'claritytest1',
    gscVerification: 'gsc_token_sample_1234567890',
    bingVerification: 'BINGTOKENSAMPLE123456',
    indexNowKey: sampleKey,
    enabled: true,
  };
  const app = createApp(db, { baseUrl: 'https://vrap.mpro.site', trackingConfig });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve({ server: s, baseUrl: `http://127.0.0.1:${s.address().port}` }));
  });
  t.after(() => {
    srv.server.close();
    db.close();
  });

  const homeRes = await fetch(`${srv.baseUrl}/lt/`);
  assert.equal(homeRes.status, 200);
  const csp = homeRes.headers.get('content-security-policy') || '';
  assert.ok(csp.includes('https://analytics.mainstreampro.cloud'), 'CSP must allow Matomo & PostHog host');
  assert.ok(csp.includes('https://www.googletagmanager.com'), 'CSP must allow GTM');
  assert.ok(csp.includes('https://www.clarity.ms'), 'CSP must allow Clarity');
  assert.equal(homeRes.headers.get('x-frame-options'), 'DENY');
  assert.match(homeRes.headers.get('permissions-policy') || '', /geolocation=\(self\)/);

  const homeHtml = await homeRes.text();
  assert.match(homeHtml, /name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1"/);
  assert.match(homeHtml, /name="google-site-verification" content="gsc_token_sample_1234567890"/);
  assert.match(homeHtml, /name="msvalidate\.01" content="BINGTOKENSAMPLE123456"/);
  assert.match(homeHtml, /property="og:image" content="https:\/\/vrap\.mpro\.site\/assets\/themes\/christmas\/og-share\.png"/);
  assert.match(homeHtml, /name="twitter:card" content="summary_large_image"/);
  assert.match(homeHtml, /<link rel="preload" as="image" href="\/assets\/themes\/christmas\/bus-hero\.webp"/);
  assert.match(homeHtml, /<source srcset="\/assets\/vrap-logo\.webp" type="image\/webp">/);
  assert.match(homeHtml, /id="vrap-cookie-consent"/);
  assert.match(homeHtml, /id="vrap-consent-reopen"/);
  assert.match(homeHtml, /id="vrap-consent-reject"[^>]*class="[^"]*vrap-consent__btn--equal/);
  assert.match(homeHtml, /id="vrap-consent-accept"[^>]*class="[^"]*vrap-consent__btn--equal/);
  assert.match(homeHtml, /href="\/lt\/privacy"/);
  assert.match(homeHtml, /href="\/lt\/terms"/);
  // Pre-ticked non-essential checkboxes are forbidden, and marketing toggle is removed
  assert.match(homeHtml, /<input type="checkbox" id="vrap-consent-functional">/);
  assert.match(homeHtml, /<input type="checkbox" id="vrap-consent-analytics">/);
  assert.equal(homeHtml.includes('id="vrap-consent-marketing"'), false, 'Ad-free showcase must not render marketing cookie checkbox');
  assert.ok(!/id="vrap-consent-(?:functional|analytics)"[^>]*checked/i.test(homeHtml));

  // Sec-GPC: 1 sets data-gpc="1" on root <html>
  const gpcRes = await fetch(`${srv.baseUrl}/lt/`, { headers: { 'Sec-GPC': '1' } });
  const gpcHtml = await gpcRes.text();
  assert.match(gpcHtml, /<html lang="lt" data-gpc="1">/);

  // IndexNow verification route serves exact key text/plain
  const inRes = await fetch(`${srv.baseUrl}/${sampleKey}.txt`);
  assert.equal(inRes.status, 200);
  assert.equal(await inRes.text(), sampleKey);

  // Sitemap carries <lastmod> dates
  const smXml = await (await fetch(`${srv.baseUrl}/sitemap.xml`)).text();
  assert.match(smXml, /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/);

  // Info page has video <track>, transcript, VideoObject, and keyboard-focusable .table-scroll
  const infoHtml = await (await fetch(`${srv.baseUrl}/lt/info`)).text();
  assert.match(infoHtml, /<track kind="captions" srclang="lt"/);
  assert.match(infoHtml, /<track kind="subtitles" srclang="en"/);
  assert.match(infoHtml, /class="video-transcript"/);
  assert.match(infoHtml, /"@type":"VideoObject"/);
  assert.match(infoHtml, /<div class="card table-scroll" tabindex="0" role="region"/);
});

test('every SSR page across all 8 locales and offline.html renders localized creator attribution links', async (t) => {
  const db = createSeededDb();
  const app = createApp(db, { baseUrl: 'https://vrap.mpro.site' });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve({ server: s, baseUrl: `http://127.0.0.1:${s.address().port}` }));
  });
  t.after(() => {
    srv.server.close();
    db.close();
  });

  const expectedPrefixes = {
    lt: 'Sukūrė',
    en: 'Created by',
    ru: 'Создал',
    pl: 'Stworzył',
    de: 'Erstellt von',
    fr: 'Créé par',
    es: 'Creado por',
    it: 'Creato da',
  };

  const paths = [
    ...Object.keys(expectedPrefixes).map((lang) => ({ lang, path: `/${lang}/` })),
    { lang: 'lt', path: '/lt/routes' },
    { lang: 'lt', path: '/lt/alerts' },
    { lang: 'lt', path: '/lt/lost-found' },
    { lang: 'lt', path: '/lt/info' },
    { lang: 'lt', path: '/lt/contacts' },
    { lang: 'lt', path: '/lt/ai' },
    { lang: 'en', path: '/en/routes' },
  ];

  for (const entry of paths) {
    const res = await fetch(`${srv.baseUrl}${entry.path}`);
    assert.equal(res.status, 200, `${entry.path} must return HTTP 200`);
    const html = await res.text();
    const creditMatch = html.match(/<p class="site-footer__credit">([\s\S]*?)<\/p>/);
    assert.ok(creditMatch, `${entry.path} must render <p class="site-footer__credit"> in footer`);
    const creditHtml = creditMatch[1];
    assert.ok(
      creditHtml.includes(expectedPrefixes[entry.lang]),
      `${entry.path} must localize footer credit prefix "${expectedPrefixes[entry.lang]}", got: ${creditHtml}`,
    );
    assert.ok(creditHtml.includes('href="mailto:Darius@Kiaulakis.lt"'), `${entry.path} missing mailto:Darius@Kiaulakis.lt`);
    assert.ok(creditHtml.includes('Darius@Kiaulakis.lt</a>'), `${entry.path} missing Darius@Kiaulakis.lt text`);
    assert.ok(
      creditHtml.includes('href="https://mpro.site" target="_blank" rel="noopener noreferrer"'),
      `${entry.path} missing https://mpro.site link`,
    );
    assert.ok(creditHtml.includes('MPRO.site'), `${entry.path} missing MPRO.site label`);
    assert.ok(
      creditHtml.includes('href="https://previd.io" target="_blank" rel="noopener noreferrer"'),
      `${entry.path} missing https://previd.io link`,
    );
    assert.ok(creditHtml.includes('PreVid.io'), `${entry.path} missing PreVid.io label`);
  }

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const offlineHtml = fs.readFileSync(path.join(__dirname, '../public/offline.html'), 'utf8');
  assert.ok(offlineHtml.includes('href="mailto:Darius@Kiaulakis.lt"'), 'offline.html missing Darius@Kiaulakis.lt mailto');
  assert.ok(offlineHtml.includes('href="https://mpro.site" target="_blank" rel="noopener noreferrer"'), 'offline.html missing mpro.site');
  assert.ok(offlineHtml.includes('href="https://previd.io" target="_blank" rel="noopener noreferrer"'), 'offline.html missing previd.io');
});

test('homepage winter bus hero image wraps a clickable modal trigger with 60%-transparent white play button and lazy video modal', async (t) => {
  const db = createSeededDb();
  const app = createApp(db, { baseUrl: 'https://vrap.mpro.site' });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve({ server: s, baseUrl: `http://127.0.0.1:${s.address().port}` }));
  });
  t.after(() => {
    srv.server.close();
    db.close();
  });

  for (const lang of ['lt', 'en']) {
    const res = await fetch(`${srv.baseUrl}/${lang}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(
      html,
      /<a[\s\S]*?href="\/media\/vrap-explainer-lt\.mp4"[\s\S]*?id="hero-video-trigger"[\s\S]*?data-video-src="\/media\/vrap-explainer-lt\.mp4"[\s\S]*?<img src="\/assets\/themes\/christmas\/bus-hero\.webp"[\s\S]*?class="hero-art-card__play-badge"/,
      `/${lang}/ homepage bus hero card must render clickable video modal trigger with play overlay`,
    );
    assert.match(html, /<dialog id="hero-video-modal" class="video-modal" aria-labelledby="hero-video-modal-title">/);
    assert.match(html, /id="hero-video-modal-close"/);
    assert.match(html, /id="hero-video-cc-toggle"[\s\S]*?data-video-cc-toggle="hero-video-player"[\s\S]*?aria-pressed="false"/);
    assert.match(html, /data-video-modal-close/);

    const playerMatch = html.match(/<video id="hero-video-player"[^>]*>([\s\S]*?)<\/video>/);
    assert.ok(playerMatch, `/${lang}/ missing #hero-video-player`);
    assert.match(playerMatch[0], /preload="none"/);
    assert.match(playerMatch[1], /<source src="\/media\/vrap-explainer-lt\.mp4" type="video\/mp4">/);
    assert.match(playerMatch[1], /srclang="lt"/);
    assert.match(playerMatch[1], /srclang="en"/);
    assert.equal(/\bdefault\b/i.test(playerMatch[1]), false, `/${lang}/ hero video captions must default OFF`);

    const infoRes = await fetch(`${srv.baseUrl}/${lang}/info`);
    assert.equal(infoRes.status, 200);
    const infoHtml = await infoRes.text();
    const infoVideoMatch = infoHtml.match(/<video id="info-explainer-video"[^>]*>([\s\S]*?)<\/video>/);
    assert.ok(infoVideoMatch, `/${lang}/info missing #info-explainer-video`);
    assert.equal(/\bdefault\b/i.test(infoVideoMatch[1]), false, `/${lang}/info explainer captions must default OFF`);
    assert.match(infoHtml, /id="info-video-cc-toggle"[\s\S]*?data-video-cc-toggle="info-explainer-video"[\s\S]*?aria-pressed="false"/);
  }

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const css = fs.readFileSync(path.join(__dirname, '../public/css/app.css'), 'utf8');
  assert.match(css, /\.hero-art-card__play-badge[\s\S]*?rgba\(255,\s*255,\s*255,\s*0\.4\)/);
  assert.match(css, /dialog\.video-modal:not\(\[open\]\)\s*\{\s*display:\s*none\s*!important;/);
});

test('LT/EU legal compliance: /privacy & /terms across 8 locales, non-affiliation, personal-account zero-PII disclosure, Lost & Found redirect notice, and compact footer', async (t) => {
  const db = createSeededDb();
  const app = createApp(db, {
    baseUrl: 'https://vrap.mpro.site',
    env: {
      VRAP_LOST_FOUND_EMAIL_MODE: 'redirect',
      VRAP_LOST_FOUND_EMAIL_REDIRECT_TO: 'darius@kiaulakis.lt',
      VRAP_LOST_FOUND_EMAIL_TO: 'info@vrap.lt',
      VRAP_SMTP_HOST: 'smtp-relay',
      VRAP_SMTP_FROM: 'darius@kiaulakis.lt',
      VRAP_DATA_REFRESH_CADENCE: 'daily',
      VRAP_MATOMO_URL: 'https://analytics.mainstreampro.cloud',
      VRAP_MATOMO_SITE_ID: '16',
    },
    sendMailFn: async () => ({ messageId: '<redirect-test@vrap.mpro.site>' }),
  });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve({ server: s, baseUrl: `http://127.0.0.1:${s.address().port}` }));
  });
  t.after(() => {
    srv.server.close();
    db.close();
  });

  // 1. No header/llms official impersonation claims
  for (const lang of ['lt', 'en']) {
    const html = await (await fetch(`${srv.baseUrl}/${lang}/`)).text();
    assert.equal(html.includes('Oficialus portalas'), false);
    assert.equal(html.includes('Official portal ·'), false);
    assert.match(html, /class="brand__badge"[^>]*>([^<]+)</);
    assert.doesNotMatch(html, /class="brand__badge"[^>]*>[^<]*vrap\.mpro\.site/);
    assert.match(html, /class="site-footer__freshness"[\s\S]*?<time datetime="\d{4}-\d{2}-\d{2}">/);
  }

  const llms = await (await fetch(`${srv.baseUrl}/llms.txt`)).text();
  assert.equal(llms.includes('Official multilingual public transit journey planner'), false);
  assert.match(llms, /independent/i);

  // 2. All 8 locales serve /privacy and /terms HTTP 200 with required disclosures
  for (const lang of ['lt', 'en', 'pl', 'ru', 'de', 'fr', 'es', 'it']) {
    const privRes = await fetch(`${srv.baseUrl}/${lang}/privacy`);
    assert.equal(privRes.status, 200, `/${lang}/privacy must return 200`);
    const privHtml = await privRes.text();
    assert.ok(privHtml.includes('Darius Kiaulakis'), `/${lang}/privacy missing controller`);
    assert.ok(privHtml.includes('darius@kiaulakis.lt'), `/${lang}/privacy missing darius@kiaulakis.lt disclosure`);
    assert.ok(privHtml.includes('vdai.lrv.lt'), `/${lang}/privacy missing VDAI link`);
    assert.ok(privHtml.includes('2016/679'), `/${lang}/privacy missing GDPR reference`);
    assert.ok(privHtml.includes('2024/1689'), `/${lang}/privacy missing AI Act reference`);

    const termsRes = await fetch(`${srv.baseUrl}/${lang}/terms`);
    assert.equal(termsRes.status, 200, `/${lang}/terms must return 200`);
    const termsHtml = await termsRes.text();
    assert.ok(termsHtml.includes('https://www.vrap.lt'), `/${lang}/terms missing official vrap.lt link`);
    assert.ok(termsHtml.includes('Darius Kiaulakis'), `/${lang}/terms missing owner scope`);
  }

  // 3. Sitemap includes /privacy and /terms
  const smXml = await (await fetch(`${srv.baseUrl}/sitemap.xml`)).text();
  assert.ok(smXml.includes('https://vrap.mpro.site/lt/privacy'));
  assert.ok(smXml.includes('https://vrap.mpro.site/en/terms'));

  // 4. Lost & Found page discloses darius@kiaulakis.lt routing, requires #lf-privacy-consent, and shows honest redirected note
  const lfRes = await fetch(`${srv.baseUrl}/lt/lost-found`);
  const lfHtml = await lfRes.text();
  assert.ok(lfHtml.includes('class="card notice-box lf-showcase-notice"'));
  assert.ok(lfHtml.includes('darius@kiaulakis.lt'));
  assert.match(lfHtml, /<input[^>]+type="checkbox"[^>]+id="lf-privacy-consent"[^>]+required/);
  assert.ok(!/id="lf-privacy-consent"[^>]*checked/i.test(lfHtml));
  assert.ok(lfHtml.includes('href="/lt/privacy"'));

  const redirPost = await fetch(`${srv.baseUrl}/api/lost-found`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      itemCategory: 'bag',
      lostDate: '2026-11-30',
      description: 'Mėlyna kuprinė su dokumentais 148 maršrute',
      contactEmail: 'keleivis@example.lt',
      privacyConsent: true,
      lang: 'lt',
    }),
  });
  assert.equal(redirPost.status, 201);
  const redirJson = await redirPost.json();
  assert.equal(redirJson.ticket.emailStatus, 'redirected');

  // SSR POST confirmation must not falsely claim municipal dispatch delivery in redirect mode
  const redirSsrPost = await fetch(`${srv.baseUrl}/lt/lost-found`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      itemCategory: 'keys',
      lostDate: '2026-11-30',
      description: 'Sidabriniai raktai su odiniu pakabuku 122 autobuse',
      contactPhone: '+37061234569',
      privacyConsent: '1',
    }),
  });
  assert.equal(redirSsrPost.status, 201);
  const redirSsrHtml = await redirSsrPost.text();
  assert.equal(redirSsrHtml.includes('Pranešimas taip pat išsiųstas autobusų parko dispečerinei'), false);
  assert.ok(redirSsrHtml.includes('darius@kiaulakis.lt'));

  // 5. /api/health exposes dataUpdatedAt and dataRefreshCadence
  const health = await (await fetch(`${srv.baseUrl}/api/health`)).json();
  assert.match(health.dataUpdatedAt || '', /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(health.dataRefreshCadence, 'daily');
});

