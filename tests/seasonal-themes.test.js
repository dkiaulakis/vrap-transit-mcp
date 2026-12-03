import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { initSchema } from '../src/db/schema.js';
import { createApp } from '../src/server.js';
import { resolveTheme, isValidThemeId, serializeThemeStyle, DEFAULT_THEME_ID } from '../src/themes/registry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '../public');

function createSeededDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initSchema(db);
  db.prepare(
    "INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon, wheelchair_boarding) VALUES ('ST_1', 'Nemenčinė', 'nemencine', 54.8475, 25.4694, 0)",
  ).run();
  db.prepare(
    "INSERT INTO tariff_rules (code, effective_from, decision_ref, rate_per_km_eur, min_suburban_eur, city_flat_eur, description_lt) VALUES ('T3-410', '2025-11-01', 'T3-410', 0.09, 1.0, 1.0, 'Tarifas')",
  ).run();
  return db;
}

test('seasonal theme registry resolves defaults, env overrides, query overrides, and invalid fallbacks cleanly', () => {
  assert.equal(DEFAULT_THEME_ID, 'christmas');
  assert.equal(isValidThemeId('christmas'), true);
  assert.equal(isValidThemeId('spring'), true);
  assert.equal(isValidThemeId('nope'), false);

  const dflt = resolveTheme({});
  assert.equal(dflt.id, 'christmas');
  assert.equal(dflt.effects.snow, true);
  assert.equal(dflt.assets.busHero, '/assets/themes/christmas/bus-hero.webp');

  const envAutumn = resolveTheme({ env: { VRAP_THEME: 'autumn' } });
  assert.equal(envAutumn.id, 'autumn');
  assert.equal(envAutumn.effects.snow, false);
  assert.match(serializeThemeStyle(envAutumn), /--theme-brand-primary:#7C2D12/);

  const queryOverride = resolveTheme({ queryTheme: 'spring', envTheme: 'autumn' });
  assert.equal(queryOverride.id, 'spring');
  assert.equal(queryOverride.effects.snow, false);

  const fallback = resolveTheme({ queryTheme: 'invalid-season', envTheme: 'also-invalid' });
  assert.equal(fallback.id, 'christmas');
});

test('SSR planner and layout switch body theme attributes, badge copy, snowfall canvas, and theme assets without hardcoded breakage', async (t) => {
  const db = createSeededDb();
  const app = createApp(db, { baseUrl: 'https://vrap.mpro.site' });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve({ server: s, baseUrl: `http://127.0.0.1:${s.address().port}` }));
  });
  t.after(() => {
    srv.server.close();
    db.close();
  });

  const defHtml = await (await fetch(`${srv.baseUrl}/lt/`)).text();
  assert.match(defHtml, /<body[^>]*data-theme="christmas"[^>]*class="theme-christmas"/);
  assert.ok(defHtml.includes('/assets/themes/christmas/bus-hero.webp'));
  assert.ok(defHtml.includes('id="winter-snow-canvas"'));
  assert.ok(defHtml.includes('Kalėdų sezonas'));

  const springHtml = await (await fetch(`${srv.baseUrl}/lt/?theme=spring`)).text();
  assert.match(springHtml, /<body[^>]*data-theme="spring"[^>]*class="theme-spring"/);
  assert.equal(springHtml.includes('id="winter-snow-canvas"'), false, 'Spring theme must omit snowfall canvas');
  assert.ok(springHtml.includes('Pavasario sezonas'));

  const winterHtml = await (await fetch(`${srv.baseUrl}/lt/?theme=winter`)).text();
  assert.match(winterHtml, /<body[^>]*data-theme="winter"[^>]*class="theme-winter"/);
  assert.ok(winterHtml.includes('/assets/winter-bus-hero.webp'));
  assert.ok(winterHtml.includes('id="winter-snow-canvas"'));
  assert.ok(winterHtml.includes('Žiemos sezonas'));

  for (const relPath of [
    'assets/vrap-logo.png',
    'assets/vrap-logo.webp',
  ]) {
    assert.equal(fs.existsSync(path.join(PUBLIC_DIR, relPath)), true, `Missing asset ${relPath}`);
  }
});
