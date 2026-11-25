import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { initSchema } from '../db/schema.js';
import { normalizeText } from '../utils/normalize.js';
import {
  buildSafeFtsQuery,
  searchPlaces,
  liveRcFallback,
  clearLiveRcCache
} from './addressService.js';

function seedAddressDb() {
  const db = new Database(':memory:');
  initSchema(db);

  const insertStop = db.prepare(`
    INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon)
    VALUES (?, ?, ?, ?, ?)
  `);
  const insertStopFts = db.prepare(`
    INSERT INTO stops_fts (stop_id, stop_name, norm_name)
    VALUES (?, ?, ?)
  `);

  const stops = [
    ['S_NEM_1', 'Nemenčinė', 54.8475, 25.4712],
    ['S_NEM_2', 'Nemenčinė', 54.8479, 25.4718],
    ['S_NEM_P', 'Nemenčinės pl.', 54.731, 25.321],
    ['S_BEZ', 'Bezdonys', 54.8012, 25.5123]
  ];
  for (const [id, name, lat, lon] of stops) {
    const norm = normalizeText(name);
    insertStop.run(id, name, norm, lat, lon);
    insertStopFts.run(id, name, norm);
  }

  const insertRc = db.prepare(`
    INSERT INTO rc_addresses (
      rc_id, kind, label, norm_label, municipality, seniunija, settlement, street,
      lat, lon, nearest_stop_id, nearest_stop_dist_m
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertRcFts = db.prepare(`
    INSERT INTO rc_addresses_fts (rc_id, label, norm_label)
    VALUES (?, ?, ?)
  `);

  const rcs = [
    ['RC_NEM_S', 'settlement', 'Nemenčinė, Vilniaus r. sav.', 'Vilniaus r. sav.', 'Nemenčinės sen.', 'Nemenčinė', null, 54.8465, 25.4701, 'S_NEM_1', 130],
    ['RC_NEM_G', 'street', 'Nemenčinės g., Bezdonys', 'Vilniaus r. sav.', 'Bezdonių sen.', 'Bezdonys', 'Nemenčinės g.', 54.802, 25.513, 'S_BEZ', 110],
    ['RC_ZIR', 'street', 'Žirmūnų g., Vilnius', 'Vilniaus m. sav.', 'Žirmūnų sen.', 'Vilnius', 'Žirmūnų g.', 54.715, 25.301, 'S_NEM_P', 1800]
  ];
  for (const [id, kind, label, mun, sen, set, str, lat, lon, ns, nd] of rcs) {
    const norm = normalizeText(label);
    insertRc.run(id, kind, label, norm, mun, sen, set, str, lat, lon, ns, nd);
    insertRcFts.run(id, label, norm);
  }

  return db;
}

test('addressService: searchPlaces ranks exact/prefix matches first and groups directional stops', () => {
  const db = seedAddressDb();

  const hits = searchPlaces(db, 'Nemencine', { limit: 12 });
  assert.ok(hits.length >= 3);
  assert.equal(hits[0].source, 'stop');
  assert.equal(hits[0].label, 'Nemenčinė');
  assert.equal(hits[0].directionCount, 2);
  assert.deepEqual(hits[0].stopIds.sort(), ['S_NEM_1', 'S_NEM_2']);

  // Limit respected
  const limited = searchPlaces(db, 'Nemencine', { limit: 2 });
  assert.equal(limited.length, 2);

  // Diacritics / Cyrillic transliteration tolerance via normalizeText
  const zirmunai = searchPlaces(db, 'Zirmunu');
  assert.equal(zirmunai[0].rcId, 'RC_ZIR');

  db.close();
});

test('addressService: searchPlaces sanitizes arbitrary FTS5 operator input without throwing', () => {
  const db = seedAddressDb();
  const maliciousInputs = [
    '"Nemenčinė"* OR (AND) NOT: ^foo-bar+baz',
    '--- *** "" () :: ^^',
    'AND OR NOT NEAR',
    'Bezdonys" OR 1=1 --',
    '   ',
    ''
  ];

  for (const q of maliciousInputs) {
    assert.doesNotThrow(() => searchPlaces(db, q));
  }

  const parsed = buildSafeFtsQuery('"Nemenčinės" OR g.*');
  assert.equal(parsed.ftsQuery, '"nemencines"* "or"* "g"*');

  const safeHits = searchPlaces(db, '"Nemenčinė"* OR (NOT)');
  assert.ok(Array.isArray(safeHits));
  db.close();
});

test('addressService: liveRcFallback skips network when local rc_addresses hits exist, caches LRU, and respects timeout', async () => {
  clearLiveRcCache();
  const db = seedAddressDb();

  let fetchCalls = 0;
  const mockFetch = async () => {
    fetchCalls += 1;
    return { ok: true, json: async () => ({ _data: [] }) };
  };

  // Local DB already has Nemenčinė -> must NOT call fetchFn
  const skipped = await liveRcFallback('Nemenčinė', { db, fetchFn: mockFetch });
  assert.deepEqual(skipped, []);
  assert.equal(fetchCalls, 0);

  // Unknown settlement -> 0 local hits -> calls fetchFn
  const mockLiveFetch = async (url) => {
    fetchCalls += 1;
    if (url.includes('GyvenamojiVietove')) {
      return {
        ok: true,
        json: async () => ({
          _data: [{ _id: 'GV100', pavadinimas: 'Paberžė', savivaldybe: 'Vilniaus r. sav.', lat: 54.94, lon: 25.23 }]
        })
      };
    }
    return { ok: true, json: async () => ({ _data: [] }) };
  };

  const live1 = await liveRcFallback('Paberžė', { db, fetchFn: mockLiveFetch });
  assert.equal(live1.length, 1);
  assert.equal(live1[0].label, 'Paberžė');
  assert.equal(live1[0].source, 'rc_live');
  assert.equal(fetchCalls, 2); // 1 settlement + 1 street

  // Second call hits LRU cache -> fetchCalls stays 2
  const live2 = await liveRcFallback('Paberžė', { db, fetchFn: mockLiveFetch });
  assert.equal(live2.length, 1);
  assert.equal(fetchCalls, 2);

  // Timeout bounded fallback gracefully returns []
  const slowFetch = (_url, { signal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    });
  const timedOut = await liveRcFallback('Riešė', { db, fetchFn: slowFetch, timeoutMs: 30 });
  assert.deepEqual(timedOut, []);

  db.close();
});

test('addressService: searchPlaces ranks Vilnius hub and multi-platform terminals ahead of Vilnius Grand Resort', () => {
  const db = new Database(':memory:');
  initSchema(db);
  const insStop = db.prepare('INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon) VALUES (?, ?, ?, ?, ?)');
  const insFts = db.prepare('INSERT INTO stops_fts (stop_id, stop_name, norm_name) VALUES (?, ?, ?)');
  const rows = [
    ['VGR_1', 'Vilnius Grand Resort', 54.828, 25.131],
    ['VAS_1', 'Vilniaus autobusų stotis', 54.67, 25.281],
    ['VAS_2', 'Vilniaus autobusų stotis', 54.671, 25.282],
    ['VAS_3', 'Vilniaus autobusų stotis', 54.672, 25.283]
  ];
  for (const [id, name, lat, lon] of rows) {
    const norm = normalizeText(name);
    insStop.run(id, name, norm, lat, lon);
    insFts.run(id, name, norm);
  }

  const hits = searchPlaces(db, 'Vilnius', { limit: 5 });
  assert.equal(hits[0].kind, 'hub');
  assert.equal(hits[0].id, 'hub:vilnius');
  assert.equal(hits[1].label, 'Vilniaus autobusų stotis');
  assert.equal(hits[hits.length - 1].label, 'Vilnius Grand Resort');
  db.close();
});
