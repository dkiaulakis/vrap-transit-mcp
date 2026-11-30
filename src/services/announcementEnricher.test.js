import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { initSchema } from '../db/schema.js';
import {
  computeRouteBeforeAfterMap,
  enrichAnnouncement,
  extractTextChanges,
  parseLithuanianEffectiveDate,
  resolveCanonicalRoute,
} from './announcementEnricher.js';
import { getRouteDetailData } from '../routes/api.js';

function createDiffTestDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initSchema(db);

  db.prepare(
    `INSERT INTO corridors (slug, wp_page_id, title_lt, title_json, route_numbers_json, source_url, raw_notes_lt)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    'nemencines-kryptis',
    100,
    'Nemenčinės kryptis',
    JSON.stringify({ lt: 'Nemenčinės kryptis', en: 'Nemenčinė Corridor' }),
    JSON.stringify(['174']),
    'https://www.vrap.lt/nemencines-kryptis/',
    '',
  );

  db.prepare(
    `INSERT INTO corridors (slug, wp_page_id, title_lt, title_json, route_numbers_json, source_url, raw_notes_lt)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    'rudnininku-kryptis',
    101,
    'Rūdninkų kryptis',
    JSON.stringify({ lt: 'Rūdninkų kryptis', en: 'Rūdninkai Corridor' }),
    JSON.stringify(['232', '236']),
    'https://www.vrap.lt/rudnininku-kryptis/',
    '',
  );

  // Route 174: stale 2015 variant vs canonical 2026 variant
  db.prepare(
    `INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, route_type, route_color, route_text_color, corridor_slug, norm_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run('53_3806', '53', '174', 'Vilnius (Antakalnio ž.) – Bezdonys (senoji)', 3, '005A4E', 'FFFFFF', 'nemencines-kryptis', '174 old');
  db.prepare(
    `INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, route_type, route_color, route_text_color, corridor_slug, norm_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run('53_24374', '53', '174-2', 'Vilnius (Antakalnis) - Balžio g. - Bezdonys', 3, '00137F', 'FFFFFF', 'nemencines-kryptis', '174-2 new');

  // Route 232-2 with temporal Before/After split (pre-20261110 Vaidotai loop vs post-20261110 Pagiriai direct)
  db.prepare(
    `INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, route_type, route_color, route_text_color, corridor_slug, norm_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run('53_24345', '53', '232-2', 'Vilnius - Skurbutėnai', 3, '00137F', 'FFFFFF', 'rudnininku-kryptis', '232-2');

  const insStop = db.prepare(
    `INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon, wheelchair_boarding)
     VALUES (?, ?, ?, ?, ?, 0)`,
  );
  // 174 stops
  insStop.run('ST_ANT', 'Antakalnio žiedas', 'antakalnio ziedas', 54.7161, 25.3177);
  insStop.run('ST_BAJORAI', 'Bajorai', 'bajorai', 54.7975, 25.4561);
  insStop.run('ST_BEZ', 'Bezdonys', 'bezdonys', 54.8012, 25.5123);
  // 232 stops
  insStop.run('ST_VAS', 'Vilniaus autobusų stotis', 'vilniaus autobusu stotis', 54.6708, 25.2827);
  insStop.run('ST_VAIDOTAI', 'Vaidotai', 'vaidotai', 54.5987, 25.1763);
  insStop.run('ST_PAGIRIAI', 'Pirmieji Pagiriai', 'pirmieji pagiriai', 54.5812, 25.2051);
  insStop.run('ST_SKURB', 'Skurbutėnai', 'skurbutenai', 54.5212, 25.1951);

  db.prepare(`INSERT INTO stops_fts (stop_id, stop_name, norm_name) SELECT stop_id, stop_name, norm_name FROM stops`).run();

  const insCal = db.prepare(
    `INSERT INTO calendar (service_id, monday, tuesday, wednesday, thursday, friday, saturday, sunday, start_date, end_date)
     VALUES (?, 1, 1, 1, 1, 1, 1, 1, ?, ?)`,
  );
  insCal.run('CAL_OLD_174', '20150701', '20300630');
  insCal.run('CAL_NEW_174', '20260901', '20271231');
  insCal.run('CAL_232_BEFORE', '20260301', '20271109');
  insCal.run('CAL_232_AFTER', '20261110', '20271231');

  const insShape = db.prepare(`INSERT INTO shapes (shape_id, points_json) VALUES (?, ?)`);
  insShape.run('SHP_174_OLD', JSON.stringify([[25.3177, 54.7161], [25.5123, 54.8012]]));
  insShape.run('SHP_174_NEW', JSON.stringify([[25.3177, 54.7161], [25.4561, 54.7975], [25.5123, 54.8012]]));
  insShape.run('SHP_232_BEFORE', JSON.stringify([[25.2827, 54.6708], [25.1763, 54.5987], [25.1951, 54.5212]]));
  insShape.run('SHP_232_AFTER', JSON.stringify([[25.2827, 54.6708], [25.2051, 54.5812], [25.1951, 54.5212]]));

  const insTrip = db.prepare(
    `INSERT INTO trips (trip_id, route_id, service_id, trip_headsign, direction_id, shape_id)
     VALUES (?, ?, ?, ?, 0, ?)`,
  );
  insTrip.run('T_174_OLD', '53_3806', 'CAL_OLD_174', 'Bezdonys', 'SHP_174_OLD');
  insTrip.run('T_174_NEW', '53_24374', 'CAL_NEW_174', 'Bezdonys', 'SHP_174_NEW');
  insTrip.run('T_232_BEFORE', '53_24345', 'CAL_232_BEFORE', 'Skurbutėnai', 'SHP_232_BEFORE');
  insTrip.run('T_232_AFTER', '53_24345', 'CAL_232_AFTER', 'Skurbutėnai', 'SHP_232_AFTER');

  const insSt = db.prepare(
    `INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence)
     VALUES (?, ?, ?, ?, ?)`,
  );
  insSt.run('T_174_OLD', 3600, 3600, 'ST_ANT', 1);
  insSt.run('T_174_OLD', 4800, 4800, 'ST_BEZ', 2);
  insSt.run('T_174_NEW', 3600, 3600, 'ST_ANT', 1);
  insSt.run('T_174_NEW', 4200, 4200, 'ST_BAJORAI', 2);
  insSt.run('T_174_NEW', 4800, 4800, 'ST_BEZ', 3);

  insSt.run('T_232_BEFORE', 3600, 3600, 'ST_VAS', 1);
  insSt.run('T_232_BEFORE', 4200, 4200, 'ST_VAIDOTAI', 2);
  insSt.run('T_232_BEFORE', 4800, 4800, 'ST_SKURB', 3);

  insSt.run('T_232_AFTER', 3600, 3600, 'ST_VAS', 1);
  insSt.run('T_232_AFTER', 4200, 4200, 'ST_PAGIRIAI', 2);
  insSt.run('T_232_AFTER', 4800, 4800, 'ST_SKURB', 3);

  return db;
}

test('parseLithuanianEffectiveDate extracts exact YYYY-MM-DD dates from LT phrases', () => {
  assert.equal(
    parseLithuanianEffectiveDate('Informuojame, kad nuo 2026 m. gruodžio 1 d. keičiasi 174 maršruto tvarkaraštis.', '2026'),
    '2026-12-01',
  );
  assert.equal(
    parseLithuanianEffectiveDate('Nuo vasario 1 d. išvyks 06:55 val.', '2026'),
    '2026-02-01',
  );
  assert.equal(
    parseLithuanianEffectiveDate('Nuo 2025-12-01 dienos įtrauktos dvi stotelės.', '2025'),
    '2025-12-01',
  );
});

test('resolveCanonicalRoute & getRouteDetailData prefer active 2026 variant over legacy 2015 variant', () => {
  const db = createDiffTestDb();
  try {
    const resolved = resolveCanonicalRoute(db, '174');
    assert.equal(resolved.primary.route_id, '53_24374');
    assert.equal(resolved.previous.route_id, '53_3806');

    const detail = getRouteDetailData(db, '174');
    assert.equal(detail.route.route_id, '53_24374');
    assert.equal(detail.route.route_short_name, '174-2');

    // Explicit legacy route_id still works if linked directly
    const legacyDetail = getRouteDetailData(db, '53_3806');
    assert.equal(legacyDetail.route.route_id, '53_3806');
  } finally {
    db.close();
  }
});

test('extractTextChanges extracts Before->After departure times and named stop changes', () => {
  const c137 = extractTextChanges(
    'INFORMACIJA KELEIVIAMS DĖL 137 MARŠRUTO TVARKARAŠČIO PAKEITIMŲ',
    '<p>Iš Pramogų arenos stotelės vietoje 15.00 val. autobusas išvyks 15.05 val.</p><p>Iš Medžiukų stotelės vietoje 16.00 val. išvyks 16.05 val.</p>',
  );
  assert.deepEqual(c137.timeChanges, [
    { kind: 'time', before: '15:00', after: '15:05', stopHint: 'Pramogų arenos' },
    { kind: 'time', before: '16:00', after: '16:05', stopHint: 'Medžiukų' },
  ]);

  const c230 = extractTextChanges(
    'KEIČIASI 230 IR 236 MARŠRUTŲ TVARKARAŠČIAI',
    '<p>iš Vilniaus autobusų stoties autobusas išvyks 16:40 val. vietoje 16:25 val.; iš Rūdninkų – 17:45 val. vietoje 17:30 val.</p>',
  );
  assert.equal(c230.timeChanges[0].before, '16:25');
  assert.equal(c230.timeChanges[0].after, '16:40');
  assert.equal(c230.timeChanges[1].before, '17:30');
  assert.equal(c230.timeChanges[1].after, '17:45');

  const c174 = extractTextChanges(
    'KEIČIASI 174 MARŠRUTO TVARKARAŠTIS',
    '<p>Maršrute atsiranda nauja stotelė „Pušų“.</p>',
  );
  assert.deepEqual(c174.addedStops, ['Pušų']);
  assert.equal(c174.hasSpatialChange, true);
});

test('computeRouteBeforeAfterMap & enrichAnnouncement expose temporal Before/After shapes and honest pending stops', () => {
  const db = createDiffTestDb();
  try {
    const cmp232 = computeRouteBeforeAfterMap(db, '232');
    assert.equal(cmp232.hasBeforeAfterDiff, true);
    assert.equal(cmp232.comparisonSource, 'temporal_split');
    assert.equal(cmp232.beforeFeatures.length, 1);
    assert.equal(cmp232.afterFeatures.length, 1);
    assert.ok(cmp232.changedStops.some((s) => s.kind === 'removed' && s.stopName === 'Vaidotai'));
    assert.ok(cmp232.changedStops.some((s) => s.kind === 'added' && s.stopName === 'Pirmieji Pagiriai'));

    const ann174 = enrichAnnouncement(
      db,
      {
        wp_post_id: 13186,
        slug: 'keiciasi-174-marsruto-tvarkarastis',
        published_at: '2026-11-20T14:44:18Z',
        title_lt: 'KEIČIASI 174 MARŠRUTO TVARKARAŠTIS',
        summary_lt: 'Nuo 2026 m. gruodžio 1 d. keičiasi 174 maršruto tvarkaraštis.',
        body_html_lt: '<p>Nuo 2026 m. gruodžio 1 d. Maršrute atsiranda nauja stotelė „Pušų“.</p>',
        severity: 'schedule_change',
        affected_routes_json: '["174"]',
        affected_corridor: 'nemencines-kryptis',
        is_active: 1,
        effective_from: '2026-11-20',
        source_url: 'https://www.vrap.lt/keiciasi-174-marsruto-tvarkarastis/',
      },
      'lt',
    );
    assert.equal(ann174.effective_from, '2026-12-01');
    assert.equal(ann174.routes[0].routeId, '53_24374');
    assert.equal(ann174.routes[0].routeUrl, '/lt/route/53_24374');
    assert.equal(ann174.hasMapGeometry, true);
    assert.equal(ann174.mapData.pendingStopNames.length, 1);
    assert.deepEqual(ann174.mapData.pendingStopNames, ['Pušų']);
    assert.equal(ann174.changes[0].kind, 'stop_added');
    assert.equal(ann174.changes[0].label, 'Pušų');
    assert.equal(ann174.sourceUrl, 'https://www.vrap.lt/keiciasi-174-marsruto-tvarkarastis/');

    // Cross-route deduplication: shared Vaidotai stop across 232 & 236 emits ONE pin, and stop existing on 233 is NOT flagged pending
    db.prepare(
      `INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, route_type, route_color, route_text_color, corridor_slug, norm_name)
       VALUES ('53_24341', '53', '236', 'Vilnius - Merešlėnai', 3, '00137F', 'FFFFFF', 'rudnininku-kryptis', '236')`,
    ).run();
    db.prepare(
      `INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, route_type, route_color, route_text_color, corridor_slug, norm_name)
       VALUES ('53_24346', '53', '233-2', 'Vilnius - Pagiriai', 3, '00137F', 'FFFFFF', 'rudnininku-kryptis', '233')`,
    ).run();
    db.prepare(
      `INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon, wheelchair_boarding)
       VALUES ('ST_MEL', 'Melekonys', 'melekonys', 54.5686, 25.2178, 0)`,
    ).run();
    db.prepare(
      `INSERT INTO trips (trip_id, route_id, service_id, trip_headsign, direction_id, shape_id) VALUES
       ('T_236_O', '53_24341', 'CAL_232_BEFORE', 'Merešlėnai', 0, 'SHP_232_BEFORE'),
       ('T_236_N', '53_24341', 'CAL_232_AFTER', 'Merešlėnai', 0, 'SHP_232_AFTER'),
       ('T_233_N', '53_24346', 'CAL_232_AFTER', 'Pagiriai', 0, 'SHP_232_AFTER')`,
    ).run();
    db.prepare(
      `INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence) VALUES
       ('T_236_O', 3600, 3600, 'ST_VAS', 1), ('T_236_O', 4200, 4200, 'ST_VAIDOTAI', 2),
       ('T_236_N', 3600, 3600, 'ST_VAS', 1), ('T_236_N', 4200, 4200, 'ST_PAGIRIAI', 2),
       ('T_233_N', 3600, 3600, 'ST_VAS', 1), ('T_233_N', 4200, 4200, 'ST_MEL', 2)`,
    ).run();
    const annMulti = enrichAnnouncement(
      db,
      {
        wp_post_id: 13160,
        slug: 'multi-232-233-236',
        published_at: '2026-10-22T13:54:56Z',
        title_lt: 'Keičiasi 232, 233 ir 236 tvarkaraščiai',
        summary_lt: 'Į Vaidotus nebeužsuks.',
        body_html_lt: '<p>Į Vaidotus nebeužsuks. 233 maršruto autobusas sustos tik stotelėje „Melekonys“.</p>',
        severity: 'schedule_change',
        affected_routes_json: JSON.stringify(['232', '233', '236']),
        affected_corridor: 'rudnininku-kryptis',
        is_active: 1,
        effective_from: '2026-11-01',
        source_url: 'https://www.vrap.lt/232-233-236/',
      },
      'lt',
    );
    assert.deepEqual(annMulti.mapData.pendingStopNames, [], 'Melekonys already exists on route 233 and must not be marked pending');
    const vaidPins = annMulti.mapData.changedStops.filter((s) => s.kind === 'removed' && s.stopName === 'Vaidotai');
    assert.equal(vaidPins.length, 1, 'Shared Vaidotai stop across 232 and 236 must be deduplicated to one map pin');
  } finally {
    db.close();
  }
});
