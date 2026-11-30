import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { initSchema } from '../db/schema.js';
import { normalizeText } from '../utils/normalize.js';
import {
  buildSafeFtsQuery,
  searchPlaces,
  liveRcFallback,
  clearLiveRcCache,
  livePoiFallback,
  clearLivePoiCache,
  searchJarEntities,
  searchPlacesWithExternal
} from './addressService.js';
import { cleanJarCompanyName, parseJarCsvLine } from '../../scripts/ingest-jar-businesses.mjs';
import { expandLithuanianQueryVariants } from '../utils/normalize.js';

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

test('addressService: Lithuanian inflection expansion matches Nemenčinėlės k. / Riešės k. without duplicate RC rows and enriches routes + spreadM', () => {
  const variants = expandLithuanianQueryVariants('nemencineles k');
  assert.ok(variants.includes('nemencinele k'), `Expected nemencinele k in ${JSON.stringify(variants)}`);
  assert.ok(variants.includes('nemencinele'), `Expected nemencinele in ${JSON.stringify(variants)}`);

  const db = new Database(':memory:');
  initSchema(db);
  const insStop = db.prepare('INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon) VALUES (?, ?, ?, ?, ?)');
  const insStopFts = db.prepare('INSERT INTO stops_fts (stop_id, stop_name, norm_name) VALUES (?, ?, ?)');
  const insRc = db.prepare(`
    INSERT INTO rc_addresses (
      rc_id, kind, label, norm_label, municipality, seniunija, settlement, street,
      lat, lon, nearest_stop_id, nearest_stop_dist_m
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insRcFts = db.prepare('INSERT INTO rc_addresses_fts (rc_id, label, norm_label) VALUES (?, ?, ?)');

  const stopRows = [
    ['53_V0108', 'Nemenčinėlė', 54.86575, 25.29114],
    ['53_V0109', 'Nemenčinėlė', 54.86419, 25.30156],
    ['53_V0243', 'Riešė', 54.812, 25.252],
  ];
  for (const [id, name, lat, lon] of stopRows) {
    const norm = normalizeText(name);
    insStop.run(id, name, norm, lat, lon);
    insStopFts.run(id, name, norm);
  }

  const rcRows = [
    ['rc_nem_1', 'settlement', 'Nemenčinėlė k.', 'Vilniaus r. sav.', 'Riešės', 'Nemenčinėlė', null, 54.865378, 25.294978, '53_V0108', 250],
    ['rc_nem_dup', 'settlement', 'Nemenčinėlė k.', 'Vilniaus r. sav.', 'Riešės', 'Nemenčinėlė', null, 54.865378, 25.294978, '53_V0108', 420],
    ['rc_rie_1', 'settlement', 'Riešė k.', 'Vilniaus r. sav.', 'Riešės', 'Riešė', null, 54.811, 25.251, '53_V0243', 140],
  ];
  for (const [id, kind, label, mun, sen, set, str, lat, lon, ns, nd] of rcRows) {
    const norm = normalizeText(label);
    insRc.run(id, kind, label, norm, mun, sen, set, str, lat, lon, ns, nd);
    insRcFts.run(id, label, norm);
  }

  db.prepare(`INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, norm_name) VALUES ('R145', '53', '145', 'Vilnius - Nemenčinėlė', '145')`).run();
  db.prepare(`INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, norm_name) VALUES ('R144', '53', '144', 'Vilnius - Nemenčinė', '144')`).run();
  db.prepare(`INSERT INTO calendar (service_id, monday, tuesday, wednesday, thursday, friday, saturday, sunday, start_date, end_date) VALUES ('S1', 1,1,1,1,1,1,1, '20260101', '20271231')`).run();
  db.prepare(`INSERT INTO trips (trip_id, route_id, service_id) VALUES ('T145', 'R145', 'S1'), ('T144', 'R144', 'S1')`).run();
  db.prepare(`INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence) VALUES ('T145', 27120, 27120, '53_V0109', 1), ('T144', 22200, 22200, '53_V0108', 1)`).run();

  const nemHits = searchPlaces(db, 'Nemenčinėlės k.', { limit: 12 });
  assert.ok(nemHits.some((h) => h.source === 'rc' && h.label === 'Nemenčinėlė k.'), 'Should find RC settlement Nemenčinėlė k.');
  const stopHit = nemHits.find((h) => h.source === 'stop' && h.label === 'Nemenčinėlė');
  assert.ok(stopHit, 'Should find stop Nemenčinėlė from Nemenčinėlės k.');
  assert.deepEqual([...stopHit.routes].sort(), ['144', '145']);
  assert.ok(stopHit.spreadM >= 600, `Expected spreadM >= 600, got ${stopHit.spreadM}`);

  // No duplicate (source, normLabel, kind)
  const seenKeys = new Set();
  for (const h of nemHits) {
    const key = `${h.source}:${h.kind}:${h.normLabel}`;
    assert.equal(seenKeys.has(key), false, `Duplicate entry emitted: ${key}`);
    seenKeys.add(key);
  }
  const keptRc = nemHits.find((h) => h.source === 'rc' && h.label === 'Nemenčinėlė k.');
  assert.equal(keptRc.rcId, 'rc_nem_1');

  const rieseHits = searchPlaces(db, 'Riešės k.', { limit: 12 });
  assert.ok(rieseHits.some((h) => h.source === 'rc' && h.label === 'Riešė k.'), 'Should find Riešė k. from Riešės k.');

  db.close();
});

test('addressService: livePoiFallback parses Photon GeoJSON, enforces Vilnius bbox + countrycode, caches LRU, and respects timeout', async () => {
  clearLiveRcCache();
  clearLivePoiCache();
  const db = seedAddressDb();
  db.prepare('INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon) VALUES (?, ?, ?, ?, ?)').run(
    'S_PIL_1',
    'Pilaitės pr.',
    normalizeText('Pilaitės pr.'),
    54.7001,
    25.2145
  );

  let fetchCalls = 0;
  const mockFetch = async () => {
    fetchCalls += 1;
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
              osm_value: 'bank'
            }
          },
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [25.99, 54.5] },
            properties: {
              countrycode: 'BY',
              city: 'Oshmyany',
              name: 'Paysera Foreign'
            }
          },
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [23.9, 54.9] },
            properties: {
              countrycode: 'LT',
              city: 'Kaunas',
              name: 'Paysera Kaunas'
            }
          }
        ]
      })
    };
  };

  const hits1 = await livePoiFallback('Paysera', { db, fetchFn: mockFetch, limit: 5 });
  assert.equal(hits1.length, 1);
  assert.equal(hits1[0].source, 'osm_photon');
  assert.equal(hits1[0].kind, 'poi');
  assert.equal(hits1[0].label, 'Paysera');
  assert.equal(hits1[0].subtitle, 'Pilaitės pr. 16, Vilnius');
  assert.ok(hits1[0].id.startsWith('coord:54.699148,25.213819|Paysera'));
  assert.equal(hits1[0].lat, 54.6991484);
  assert.equal(hits1[0].lon, 25.2138191);
  assert.ok(Number.isFinite(hits1[0].nearestStopDistM) && hits1[0].nearestStopDistM < 300);
  assert.equal(fetchCalls, 1);

  const hits2 = await livePoiFallback('Paysera', { db, fetchFn: mockFetch, limit: 5 });
  assert.equal(hits2.length, 1);
  assert.equal(fetchCalls, 1);

  const slowFetch = (_url, { signal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    });
  const timedOut = await livePoiFallback('TimeoutQuery', { db, fetchFn: slowFetch, timeoutMs: 30 });
  assert.deepEqual(timedOut, []);

  db.close();
});

test('addressService: searchJarEntities + searchPlacesWithExternal merge local stops/RC, Photon POIs, and JAR entities cleanly', async () => {
  clearLiveRcCache();
  clearLivePoiCache();
  const db = seedAddressDb();
  db.prepare('INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon) VALUES (?, ?, ?, ?, ?)').run(
    'S_NEM_K_1',
    'Nemenčinėlė',
    'nemencinele',
    54.8657,
    25.2911
  );
  db.prepare('INSERT INTO stops_fts (stop_id, stop_name, norm_name) VALUES (?, ?, ?)').run('S_NEM_K_1', 'Nemenčinėlė', 'nemencinele');
  db.prepare(`
    INSERT INTO rc_addresses (rc_id, kind, label, norm_label, municipality, seniunija, settlement, lat, lon, nearest_stop_id, nearest_stop_dist_m)
    VALUES ('RC_NEM_K', 'settlement', 'Nemenčinėlė k.', ?, 'Vilniaus r. sav.', 'Riešės', 'Nemenčinėlė', 54.865378, 25.294978, 'S_NEM_K_1', 150)
  `).run(normalizeText('Nemenčinėlė k.'));
  db.prepare('INSERT INTO rc_addresses_fts (rc_id, label, norm_label) VALUES (?, ?, ?)').run(
    'RC_NEM_K',
    'Nemenčinėlė k.',
    normalizeText('Nemenčinėlė k.')
  );
  db.prepare(`
    INSERT INTO rc_addresses (rc_id, kind, label, norm_label, municipality, seniunija, settlement, street, lat, lon, nearest_stop_id, nearest_stop_dist_m)
    VALUES ('RC_PIL_G', 'street', 'Pilaitės pr., Vilnius', ?, 'Vilniaus m. sav.', 'Pilaitės', 'Vilnius', 'Pilaitės pr.', 54.7001, 25.2145, 'S_NEM_P', 500)
  `).run(normalizeText('Pilaitės pr., Vilnius'));
  db.prepare('INSERT INTO rc_addresses_fts (rc_id, label, norm_label) VALUES (?, ?, ?)').run(
    'RC_PIL_G',
    'Pilaitės pr., Vilnius',
    normalizeText('Pilaitės pr., Vilnius')
  );

  const insJar = db.prepare(`
    INSERT INTO jar_entities (ja_kodas, name, norm_name, address, norm_address, municipality, street, house_nr, postal_code, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '2026-11-30T00:00:00Z')
  `);
  const insJarFts = db.prepare('INSERT INTO jar_entities_fts (ja_kodas, name, norm_name, address) VALUES (?, ?, ?, ?)');
  insJar.run(
    '300060819',
    'Paysera LT, UAB',
    normalizeText('Paysera LT, UAB'),
    'Vilnius, Pilaitės pr. 16, LT-04352',
    normalizeText('Vilnius, Pilaitės pr. 16, LT-04352'),
    'Vilniaus m. sav.',
    'Pilaitės pr.',
    '16',
    'LT-04352'
  );
  insJarFts.run('300060819', 'Paysera LT, UAB', normalizeText('Paysera LT, UAB'), 'Vilnius, Pilaitės pr. 16, LT-04352');

  insJar.run(
    '309999999',
    'Paysera Baltics, UAB',
    normalizeText('Paysera Baltics, UAB'),
    'Vilnius, Gedimino pr. 1, LT-01103',
    normalizeText('Vilnius, Gedimino pr. 1, LT-01103'),
    'Vilniaus m. sav.',
    'Gedimino pr.',
    '1',
    'LT-01103'
  );
  insJarFts.run('309999999', 'Paysera Baltics, UAB', normalizeText('Paysera Baltics, UAB'), 'Vilnius, Gedimino pr. 1, LT-01103');

  const jarHits = searchJarEntities(db, 'Paysera', { limit: 6 });
  assert.equal(jarHits.length, 2);
  assert.equal(jarHits[0].id, 'jar:300060819');
  assert.equal(jarHits[0].source, 'jar');
  assert.equal(jarHits[0].kind, 'business');
  assert.equal(jarHits[0].subtitle, 'Vilnius, Pilaitės pr. 16, LT-04352');

  let fetchCalls = 0;
  const mockFetch = async (url) => {
    fetchCalls += 1;
    if (String(url).includes('Pilait')) {
      return {
        ok: true,
        json: async () => ({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [25.2138191, 54.6991484] },
              properties: { countrycode: 'LT', city: 'Vilnius', street: 'Pilaitės pr.', housenumber: '16' }
            }
          ]
        })
      };
    }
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
              osm_value: 'bank'
            }
          }
        ]
      })
    };
  };

  // Strong local settlement hit -> skips Photon, ranks Nemenčinėlė k. #1
  const nemResults = await searchPlacesWithExternal(db, 'Nemenčinėlė k', { fetchFn: mockFetch, limit: 8 });
  assert.equal(fetchCalls, 0);
  assert.equal(nemResults[0].label, 'Nemenčinėlė k.');

  // Brand name 'Paysera' -> calls Photon, merges Photon POI + distinct JAR business
  const payResults = await searchPlacesWithExternal(db, 'Paysera', { fetchFn: mockFetch, limit: 8 });
  assert.equal(fetchCalls, 1);
  assert.equal(payResults[0].source, 'osm_photon');
  assert.equal(payResults[0].label, 'Paysera');
  assert.ok(payResults.some((r) => r.source === 'jar' && r.id === 'jar:309999999'));

  // Query containing house number 'Pilaitės pr. 16' -> triggers Photon even though Pilaitės pr. street is local
  const houseResults = await searchPlacesWithExternal(db, 'Pilaitės pr. 16', { fetchFn: mockFetch, limit: 8 });
  assert.equal(fetchCalls, 2);
  assert.ok(houseResults.some((r) => r.source === 'osm_photon' && r.kind === 'building' && /16/.test(r.label)));

  db.close();
});

test('ingest-jar-businesses: parses JAR_IREGISTRUOTI.csv rows cleanly and filters active Vilnius entities', () => {
  assert.equal(cleanJarCompanyName('"""Paysera LT"", UAB"'), 'Paysera LT, UAB');

  const payseraRow = parseJarCsvLine(
    '300060819|"""Paysera LT"", UAB"|Vilnius, Pilaitės pr. 16, LT-04352|2004-10-13|310|Uždaroji akcinė bendrovė|0|Teisinis stat neįregistruotas|2004-10-13|2026-11-30'
  );
  assert.deepEqual(payseraRow, {
    jaKodas: '300060819',
    name: 'Paysera LT, UAB',
    address: 'Vilnius, Pilaitės pr. 16, LT-04352',
    municipality: 'Vilniaus m. sav.',
    street: 'Pilaitės pr.',
    houseNr: '16',
    postalCode: 'LT-04352',
    isActive: true,
    isVilniusRegion: true
  });

  const districtRow = parseJarCsvLine(
    '123456789|Nemenčinės UAB|Vilniaus r. sav., Nemenčinės sen., Nemenčinė, Švenčionių g. 44, LT-15168|2010-01-01|310|UAB|0|Teisinis stat neįregistruotas|2010-01-01|2026-11-30'
  );
  assert.equal(districtRow.municipality, 'Vilniaus r. sav.');
  assert.equal(districtRow.street, 'Švenčionių g.');
  assert.equal(districtRow.houseNr, '44');
  assert.equal(districtRow.isVilniusRegion, true);

  const inactiveRow = parseJarCsvLine(
    '111222333|Bankrotas, UAB|Vilnius, Gedimino pr. 1, LT-01103|2000-01-01|310|UAB|3|Likviduojama|2020-01-01|2026-11-30'
  );
  assert.equal(inactiveRow.isActive, false);

  const kaunasRow = parseJarCsvLine(
    '444555666|Kauno UAB|Kaunas, Laisvės al. 1, LT-44001|2015-01-01|310|UAB|0|Teisinis stat neįregistruotas|2015-01-01|2026-11-30'
  );
  assert.equal(kaunasRow.isVilniusRegion, false);
});
