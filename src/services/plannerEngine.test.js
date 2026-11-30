import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { initSchema } from '../db/schema.js';
import { normalizeText } from '../utils/normalize.js';
import {
  resolvePlace,
  resolvePlaceWithFallback,
  activeServiceIdsForDate,
  addDaysIso,
  planJourney,
  planJourneyWithFallback
} from './plannerEngine.js';

function seedTransitDb() {
  const db = new Database(':memory:');
  initSchema(db);

  // Tariff T3-410
  db.prepare(`
    INSERT INTO tariff_rules (code, effective_from, decision_ref, rate_per_km_eur, min_suburban_eur, city_flat_eur, student_no_min, description_lt)
    VALUES ('T3-410', '2025-01-01', 'T3-410', 0.08, 0.90, 1.00, 1, 'VRAP tarife')
  `).run();

  // Routes
  const insertRoute = db.prepare(`
    INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, corridor_slug, norm_name)
    VALUES (?, 'VRAP', ?, ?, ?, ?)
  `);
  insertRoute.run('R122', '122', 'Nemenčinė – Vilnius', 'nemencines-kryptis', '122 nemencine vilnius');
  insertRoute.run('R125', '125', 'Bezdonys – Saulėtekis', 'bezdonių-kryptis', '125 bezdonys sauletekis');
  insertRoute.run('R101', '101', 'Saulėtekis – Stotis', 'miesto-kryptis', '101 sauletekis stotis');

  // Stops (including directional pair for Nemenčinė and walkable transfer pair at Saulėtekis <= 350m)
  const insertStop = db.prepare(`
    INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon)
    VALUES (?, ?, ?, ?, ?)
  `);
  const stops = [
    ['NEM_A', 'Nemenčinė', 54.8475, 25.4712],
    ['NEM_B', 'Nemenčinė', 54.8479, 25.4718],
    ['BEZ_1', 'Bezdonys', 54.8012, 25.5123],
    ['SAU_1', 'Saulėtekio žiedas', 54.722, 25.337],
    ['SAU_2', 'Saulėtekio st.', 54.7235, 25.3385], // ~200m walk from SAU_1
    ['ANT_1', 'Antakalnis', 54.702, 25.309],
    ['STO_1', 'Stotis', 54.6703, 25.2845],
    ['FAR_1', 'Rudamina', 54.596, 25.349] // > 3 km from Nemenčinė RC
  ];
  for (const [id, name, lat, lon] of stops) {
    insertStop.run(id, name, normalizeText(name), lat, lon);
  }

  // RC address ~450m from NEM_A -> walkMinutes >= 2 (ceil(450/75) = 6 min)
  db.prepare(`
    INSERT INTO rc_addresses (rc_id, kind, label, norm_label, municipality, lat, lon, nearest_stop_id, nearest_stop_dist_m)
    VALUES ('RC_1', 'building', 'Kalno g. 5, Nemenčinė', ?, 'Vilniaus r. sav.', 54.851, 25.475, 'NEM_B', 400)
  `).run(normalizeText('Kalno g. 5, Nemenčinė'));

  // Calendar: SVC_WD Mon-Fri, SVC_WE Sat-Sun
  const insertCal = db.prepare(`
    INSERT INTO calendar (service_id, monday, tuesday, wednesday, thursday, friday, saturday, sunday, start_date, end_date)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '20260101', '20261231')
  `);
  insertCal.run('SVC_WD', 1, 1, 1, 1, 1, 0, 0);
  insertCal.run('SVC_WE', 0, 0, 0, 0, 0, 1, 1);

  // Shapes (stored as [lat, lon] pairs, > 120 pts for downsampling test)
  const longShape = [];
  for (let i = 0; i <= 200; i += 1) {
    const t = i / 200;
    longShape.push([54.8475 + t * (54.6703 - 54.8475), 25.4712 + t * (25.2845 - 25.4712)]);
  }
  db.prepare('INSERT INTO shapes (shape_id, points_json) VALUES (?, ?)').run('SHP_122', JSON.stringify(longShape));

  const insertTrip = db.prepare(`
    INSERT INTO trips (trip_id, route_id, service_id, trip_headsign, direction_id, shape_id)
    VALUES (?, ?, ?, ?, 0, ?)
  `);
  const insertST = db.prepare(`
    INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence)
    VALUES (?, ?, ?, ?, ?)
  `);

  // Direct R122 trips (NEM_A -> BEZ_1 -> SAU_1 -> ANT_1 -> STO_1)
  // Trip 1: 07:00 -> 07:50
  insertTrip.run('T122_0700', 'R122', 'SVC_WD', 'Vilniaus stotis', 'SHP_122');
  [
    ['NEM_A', 7 * 3600, 7 * 3600, 1],
    ['BEZ_1', 7 * 3600 + 600, 7 * 3600 + 600, 2],
    ['SAU_1', 7 * 3600 + 1800, 7 * 3600 + 1800, 3],
    ['ANT_1', 7 * 3600 + 2400, 7 * 3600 + 2400, 4],
    ['STO_1', 7 * 3600 + 3000, 7 * 3600 + 3000, 5]
  ].forEach(([sid, a, d, seq]) => insertST.run('T122_0700', a, d, sid, seq));

  // Trip 2: 08:30 -> 09:20
  insertTrip.run('T122_0830', 'R122', 'SVC_WD', 'Vilniaus stotis', 'SHP_122');
  [
    ['NEM_A', 8 * 3600 + 1800, 8 * 3600 + 1800, 1],
    ['BEZ_1', 8 * 3600 + 2400, 8 * 3600 + 2400, 2],
    ['SAU_1', 9 * 3600, 9 * 3600, 3],
    ['ANT_1', 9 * 3600 + 600, 9 * 3600 + 600, 4],
    ['STO_1', 9 * 3600 + 1200, 9 * 3600 + 1200, 5]
  ].forEach(([sid, a, d, seq]) => insertST.run('T122_0830', a, d, sid, seq));

  // Transfer scenario: Bezdonys -> Saulėtekis (R125, arrives SAU_1 10:10), walk SAU_1 -> SAU_2 (~200m, 3m walk),
  // R101 departs SAU_2 at 10:20 (10m wait -> valid 4..45m!) -> arrives STO_1 at 10:40.
  // Also invalid too-short R101 at 10:12 (2m < 4m min) and too-long R101 at 11:00 (50m > 45m max) which must be skipped!
  insertTrip.run('T125_1000', 'R125', 'SVC_WD', 'Saulėtekis', null);
  insertST.run('T125_1000', 10 * 3600, 10 * 3600, 'BEZ_1', 1);
  insertST.run('T125_1000', 10 * 3600 + 600, 10 * 3600 + 600, 'SAU_1', 2);

  insertTrip.run('T101_1012', 'R101', 'SVC_WD', 'Stotis', null);
  insertST.run('T101_1012', 10 * 3600 + 720, 10 * 3600 + 720, 'SAU_2', 1);
  insertST.run('T101_1012', 10 * 3600 + 1920, 10 * 3600 + 1920, 'STO_1', 2);

  insertTrip.run('T101_1020', 'R101', 'SVC_WD', 'Stotis', null);
  insertST.run('T101_1020', 10 * 3600 + 1200, 10 * 3600 + 1200, 'SAU_2', 1);
  insertST.run('T101_1020', 10 * 3600 + 2400, 10 * 3600 + 2400, 'STO_1', 2);

  insertTrip.run('T101_1100', 'R101', 'SVC_WD', 'Stotis', null);
  insertST.run('T101_1100', 11 * 3600, 11 * 3600, 'SAU_2', 1);
  insertST.run('T101_1100', 11 * 3600 + 1200, 11 * 3600 + 1200, 'STO_1', 2);

  // Via-stop test trips (later afternoon):
  // NEM_A 14:00 -> BEZ_1 14:10; then after 15m stopover (>=14:25), BEZ_1 14:30 -> SAU_1 14:45 -> ANT_1 14:55 -> STO_1 15:05
  insertTrip.run('T122_1400', 'R122', 'SVC_WD', 'Vilniaus stotis', 'SHP_122');
  insertST.run('T122_1400', 14 * 3600, 14 * 3600, 'NEM_A', 1);
  insertST.run('T122_1400', 14 * 3600 + 600, 14 * 3600 + 600, 'BEZ_1', 2);

  insertTrip.run('T122_1430', 'R122', 'SVC_WD', 'Vilniaus stotis', 'SHP_122');
  insertST.run('T122_1430', 14 * 3600 + 1800, 14 * 3600 + 1800, 'BEZ_1', 1);
  insertST.run('T122_1430', 14 * 3600 + 2700, 14 * 3600 + 2700, 'SAU_1', 2);
  insertST.run('T122_1430', 14 * 3600 + 3300, 14 * 3600 + 3300, 'ANT_1', 3);
  insertST.run('T122_1430', 14 * 3600 + 3900, 14 * 3600 + 3900, 'STO_1', 4);

  // Announcements: one active matching route 122, same-corridor alerts for 174 & single-trip Reisas, one inactive, one active for unrelated route
  const insertAnn = db.prepare(`
    INSERT INTO announcements (slug, published_at, updated_at, title_lt, summary_lt, body_html_lt, severity, affected_routes_json, affected_corridor, is_active)
    VALUES (?, '2026-11-20', '2026-11-20', ?, ?, '<p>Info</p>', ?, ?, ?, ?)
  `);
  insertAnn.run('ann-122', '122 maršruto pakeitimai', 'Remontas', 'disruption', '["122"]', 'nemencines-kryptis', 1);
  insertAnn.run('ann-174-same-corridor', 'KEIČIASI 174 MARŠRUTO TVARKARAŠTIS', '174 maršrutas', 'schedule_change', '["174"]', 'nemencines-kryptis', 1);
  insertAnn.run('ann-single-trip-pailge', 'Reisas, anksčiau išvykdavęs iš Nemenčinės 06:35 val., bus sutrumpintas iki Pailgės st.', '', 'schedule_change', '[]', 'nemencines-kryptis', 1);
  insertAnn.run('ann-122-old', 'Senas pranešimas', 'Neaktualus', 'disruption', '["122"]', 'nemencines-kryptis', 0);
  insertAnn.run('ann-999', '999 maršrutas', 'Kitas', 'disruption', '["999"]', null, 1);

  // Timetable override: active for 122 on workday
  db.prepare(`
    INSERT INTO timetable_overrides (route_short_name, day_type, old_time_hm, new_time_hm, note_lt, is_active, updated_at)
    VALUES ('122', 'workday', '07:00', '07:02', 'Laikinas išvykimo perkėlimas', 1, '2026-11-24T00:00:00Z')
  `).run();

  return db;
}

test('plannerEngine: resolvePlace groups directional stops and resolves RC addresses with walkable boarding stops <= 3.0 km', () => {
  const db = seedTransitDb();

  const stopPlace = resolvePlace(db, 'Nemencine');
  assert.ok(stopPlace);
  assert.equal(stopPlace.kind, 'stop');
  assert.deepEqual(stopPlace.stopIds.sort(), ['NEM_A', 'NEM_B']);

  const rcPlace = resolvePlace(db, 'rc:RC_1');
  assert.ok(rcPlace);
  assert.equal(rcPlace.kind, 'rc');
  assert.equal(rcPlace.nearest_stop_id, 'NEM_B');
  assert.ok(rcPlace.boardingStops.length >= 2);
  assert.ok(rcPlace.boardingStops.every((s) => s.distanceKm <= 3.0));
  assert.ok(rcPlace.boardingStops.every((s) => s.walkMinutes >= 2));
  assert.ok(!rcPlace.stopIds.includes('FAR_1'));

  assert.equal(resolvePlace(db, 'NonExistentStopXYZ'), null);
  db.close();
});

test('plannerEngine: activeServiceIdsForDate evaluates calendar + calendar_dates exceptions for YYYY-MM-DD and YYYYMMDD', () => {
  const db = seedTransitDb();

  // 2026-11-24 is Tuesday -> SVC_WD
  assert.deepEqual(activeServiceIdsForDate(db, '2026-11-24'), ['SVC_WD']);
  assert.deepEqual(activeServiceIdsForDate(db, '20261124'), ['SVC_WD']);

  // 2026-11-28 is Saturday -> SVC_WE
  assert.deepEqual(activeServiceIdsForDate(db, '2026-11-28'), ['SVC_WE']);

  // Add exception: holiday on Tuesday removes SVC_WD and adds SVC_WE
  db.prepare("INSERT INTO calendar_dates (service_id, date, exception_type) VALUES ('SVC_WD', '20261124', 2)").run();
  db.prepare("INSERT INTO calendar_dates (service_id, date, exception_type) VALUES ('SVC_WE', '20261124', 1)").run();
  assert.deepEqual(activeServiceIdsForDate(db, '2026-11-24'), ['SVC_WE']);

  db.close();
});

test('plannerEngine: planJourney direct trip attaches T3-410 fare, active announcements, overrides, and downsampled GeoJSON shape', () => {
  const db = seedTransitDb();

  const res = planJourney(db, {
    from: 'stop:NEM_A',
    to: 'stop:STO_1',
    mode: 'depart_at',
    date: '2026-11-24',
    timeHm: '06:50'
  });

  assert.equal(res.ok, true);
  assert.ok(res.itineraries.length >= 2);

  const first = res.itineraries[0];
  assert.equal(first.departureHm, '07:00');
  assert.equal(first.arrivalHm, '07:50');
  assert.equal(first.transfers, 0);

  // Fare check (distance ~25 km * 0.08 = ~2.00 EUR > 0.90 min)
  assert.equal(first.fare.tariffCode, 'T3-410');
  assert.equal(first.fare.rate_per_km_eur, 0.08);
  assert.equal(first.fare.min_suburban_eur, 0.9);
  assert.equal(first.fare.city_flat_eur, 1.0);
  assert.ok(first.fare.full > 1.0);
  assert.equal(first.fare.discount50, Math.round(first.fare.full * 0.5 * 100) / 100);
  assert.equal(first.fare.discount80, Math.round(first.fare.full * 0.2 * 100) / 100);
  assert.ok(first.fare.student > 0);

  // Active announcement & override attached (only matching route 122 and active)
  assert.deepEqual(first.alerts.map((a) => a.slug), ['ann-122']);
  assert.equal(first.overrides.length, 1);
  assert.equal(first.overrides[0].newTimeHm, '07:02');

  // Downsampled GeoJSON LineString in [lon, lat] order
  const busLeg = first.legs.find((l) => l.mode === 'bus');
  assert.equal(busLeg.shapeGeoJson.type, 'LineString');
  assert.ok(busLeg.shapeGeoJson.coordinates.length <= 120);
  assert.ok(busLeg.shapeGeoJson.coordinates.length >= 2);
  // First coordinate lon (~25.47) < 30, lat (~54.84) > 50
  assert.ok(busLeg.shapeGeoJson.coordinates[0][0] < 30);
  assert.ok(busLeg.shapeGeoJson.coordinates[0][1] > 50);

  db.close();
});

test('plannerEngine: planJourney 1-transfer respects 4-45 min transfer buffer and walkable <= 350m stop transfer', () => {
  const db = seedTransitDb();

  // From Bezdonys -> Stotis at 09:50: T125_1000 arrives SAU_1 10:10,
  // T101_1012 (2m < 4m) and T101_1100 (50m > 45m) must be skipped, T101_1020 (10m) must match!
  const res = planJourney(db, {
    from: 'stop:BEZ_1',
    to: 'stop:STO_1',
    mode: 'depart_at',
    date: '2026-11-24',
    timeHm: '09:50'
  });

  assert.equal(res.ok, true);
  assert.ok(res.itineraries.length >= 1);
  const it = res.itineraries[0];
  assert.equal(it.transfers, 1);
  assert.equal(it.departureHm, '10:00');
  assert.equal(it.arrivalHm, '10:40');
  const transferLeg = it.legs.find((l) => l.mode === 'transfer');
  assert.ok(transferLeg);
  assert.equal(transferLeg.fromStopId, 'SAU_1');
  assert.equal(transferLeg.toStopId, 'SAU_2');
  assert.equal(transferLeg.durationMin, 10);

  const usedTrips = res.itineraries.flatMap((i) => i.legs.filter((l) => l.mode === 'bus').map((l) => l.tripId));
  assert.ok(!usedTrips.includes('T101_1012'));
  assert.ok(!usedTrips.includes('T101_1100'));

  db.close();
});

test('plannerEngine: planJourney supports arrive_by mode and 0..3 via stops with stopoverMin', () => {
  const db = seedTransitDb();

  // arrive_by 09:30 -> picks 08:30-09:20 (latest arriving <= 09:30) rather than 07:00-07:50
  const arriveRes = planJourney(db, {
    from: 'stop:NEM_A',
    to: 'stop:STO_1',
    mode: 'arrive_by',
    date: '2026-11-24',
    timeHm: '09:30'
  });
  assert.equal(arriveRes.ok, true);
  assert.equal(arriveRes.itineraries[0].departureHm, '08:30');
  assert.equal(arriveRes.itineraries[0].arrivalHm, '09:20');

  // Via stop with 15 min stopover: NEM_A 14:00 -> BEZ_1 14:10, stopover >=15m, BEZ_1 14:30 -> STO_1 15:05
  const viaDepart = planJourney(db, {
    from: 'stop:NEM_A',
    to: 'stop:STO_1',
    via: [{ query: 'stop:BEZ_1', stopoverMin: 15 }],
    mode: 'depart_at',
    date: '2026-11-24',
    timeHm: '13:50'
  });
  assert.equal(viaDepart.ok, true);
  assert.ok(viaDepart.itineraries.length >= 1);
  assert.equal(viaDepart.itineraries[0].departureHm, '14:00');
  assert.equal(viaDepart.itineraries[0].arrivalHm, '15:05');
  assert.ok(viaDepart.itineraries[0].legs.some((l) => l.mode === 'stopover' && l.requestedStopoverMin === 15));

  // arrive_by with 3 via stops (stopoverMin: 0)
  const viaArrive3 = planJourney(db, {
    from: 'stop:NEM_A',
    to: 'stop:STO_1',
    via: [
      { query: 'stop:BEZ_1', stopoverMin: 0 },
      { query: 'stop:SAU_1', stopoverMin: 0 },
      { query: 'stop:ANT_1', stopoverMin: 0 }
    ],
    mode: 'arrive_by',
    date: '2026-11-24',
    timeHm: '15:10'
  });
  assert.equal(viaArrive3.ok, true);
  assert.ok(viaArrive3.itineraries.length >= 1);
  assert.equal(viaArrive3.itineraries[0].arrivalHm, '15:05');

  // > 3 via stops rejected
  assert.throws(
    () =>
      planJourney(db, {
        from: 'stop:NEM_A',
        to: 'stop:STO_1',
        via: ['stop:BEZ_1', 'stop:SAU_1', 'stop:ANT_1', 'stop:BEZ_1']
      }),
    /at most 3/
  );

  // RC origin planning includes walk leg
  const rcPlan = planJourney(db, {
    from: 'rc:RC_1',
    to: 'stop:STO_1',
    mode: 'depart_at',
    date: '2026-11-24',
    timeHm: '06:40'
  });
  assert.equal(rcPlan.ok, true);
  assert.ok(rcPlan.itineraries.length >= 1);
  assert.equal(rcPlan.itineraries[0].legs[0].mode, 'walk');
  assert.ok(rcPlan.itineraries[0].legs[0].durationMin >= 2);

  // Default date & timeHm when omitted
  const defaultNowPlan = planJourney(db, {
    from: 'stop:NEM_A',
    to: 'stop:STO_1'
  });
  assert.equal(defaultNowPlan.ok, true);
  assert.match(defaultNowPlan.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(defaultNowPlan.timeHm, /^\d{2}:\d{2}$/);

  db.close();
});

test('plannerEngine: Vilnius city aliases resolve to virtual multi-hub anchor ahead of resort prefix', () => {
  const db = new Database(':memory:');
  initSchema(db);
  db.prepare(`
    INSERT INTO tariff_rules (code, effective_from, decision_ref, rate_per_km_eur, min_suburban_eur, city_flat_eur, student_no_min, description_lt)
    VALUES ('T3-410', '2025-01-01', 'T3-410', 0.08, 0.90, 1.00, 1, 'VRAP')
  `).run();
  const insStop = db.prepare('INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon) VALUES (?, ?, ?, ?, ?)');
  insStop.run('NEM_1', 'Nemenčinė', 'nemencine', 54.8475, 25.4712);
  insStop.run('ANT_Z', 'Antakalnio žiedas', 'antakalnio ziedas', 54.715, 25.318);
  insStop.run('VGR_1', 'Vilnius Grand Resort', 'vilnius grand resort', 54.828, 25.131);
  insStop.run('VAS_1', 'Vilniaus autobusų stotis', 'vilniaus autobusu stotis', 54.67, 25.281);

  db.prepare(`INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, norm_name) VALUES ('R171', 'VRAP', '171', 'Vilnius (Antakalnis) - Nemenčinė', '171 antakalnis nemencine')`).run();
  db.prepare(`INSERT INTO calendar (service_id, monday, tuesday, wednesday, thursday, friday, saturday, sunday, start_date, end_date) VALUES ('S1', 1,1,1,1,1,1,1, '20260101', '20271231')`).run();
  db.prepare(`INSERT INTO trips (trip_id, route_id, service_id, trip_headsign, direction_id) VALUES ('T171', 'R171', 'S1', 'Antakalnis', 0)`).run();
  db.prepare(`INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence) VALUES ('T171', 25200, 25200, 'NEM_1', 1)`).run();
  db.prepare(`INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence) VALUES ('T171', 27000, 27000, 'ANT_Z', 2)`).run();

  for (const q of ['Vilnius', 'Wilno', 'вильнюс', 'hub:vilnius']) {
    const resolved = resolvePlace(db, q);
    assert.ok(resolved);
    assert.equal(resolved.kind, 'hub');
    assert.equal(resolved.id, 'hub:vilnius');
    assert.ok(resolved.stopIds.includes('ANT_Z'));
    assert.ok(resolved.stopIds.includes('VAS_1'));
    assert.ok(!resolved.stopIds.includes('VGR_1'));
  }

  const res = planJourney(db, { from: 'Nemenčinė', to: 'Vilnius', date: '2026-11-24', timeHm: '06:30' });
  assert.equal(res.itineraries.length, 1);
  assert.equal(res.itineraries[0].legs[0].toName, 'Antakalnio žiedas');
  db.close();
});

test('plannerEngine: arrive_by meet-in-the-middle finds VRAP->JUDU intermodal transfer beyond 250 later arrivals with VRAP-only fare', () => {
  const db = new Database(':memory:');
  initSchema(db);
  db.prepare(`
    INSERT INTO tariff_rules (code, effective_from, decision_ref, rate_per_km_eur, min_suburban_eur, city_flat_eur, student_no_min, description_lt)
    VALUES ('T3-410', '2025-01-01', 'T3-410', 0.08, 0.90, 1.00, 1, 'VRAP')
  `).run();

  const insStop = db.prepare('INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon) VALUES (?, ?, ?, ?, ?)');
  insStop.run('53_V0106', 'Nemenčinėlė', 'nemencinele', 54.864, 25.302);
  insStop.run('53_0802', 'Pramogų arena', 'pramogu arena', 54.716, 25.2869);
  insStop.run('judu_5861', 'Pramogų arena', 'pramogu arena', 54.7162, 25.2869);
  insStop.run('judu_MID', 'Konstitucijos pr.', 'konstitucijos pr', 54.696, 25.272);
  insStop.run('53_1810', 'Spaudos rūmai', 'spaudos rumai', 54.7036, 25.2232);
  insStop.run('judu_6597', 'Spaudos rūmai', 'spaudos rumai', 54.7036, 25.2235);

  const insRoute = db.prepare(`INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, corridor_slug, norm_name) VALUES (?, ?, ?, ?, ?, ?)`);
  insRoute.run('R145', '53', '145', 'Vilnius - Nemenčinėlė', 'nemencines-kryptis', '145 vilnius nemencinele');
  insRoute.run('judu_7', 'judu_vilnius', '7', 'Šiaurės miestelis - Lazdynai', 'vilnius-city-judu', '7 siaures miestelis lazdynai');

  db.prepare(`INSERT INTO calendar (service_id, monday, tuesday, wednesday, thursday, friday, saturday, sunday, start_date, end_date) VALUES ('S_ALL', 1,1,1,1,1,1,1, '20260101', '20271231')`).run();

  const insTrip = db.prepare(`INSERT INTO trips (trip_id, route_id, service_id, trip_headsign, direction_id) VALUES (?, ?, 'S_ALL', ?, 0)`);
  const insSt = db.prepare(`INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence) VALUES (?, ?, ?, ?, ?)`);

  // VRAP leg 1: 07:32 Nemenčinėlė -> 08:14 Pramogų arena
  insTrip.run('T_145', 'R145', 'Vilnius');
  insSt.run('T_145', 27120, 27120, '53_V0106', 1);
  insSt.run('T_145', 29640, 29640, '53_0802', 2);

  // Target valid JUDU leg 2: 08:25 Pramogų arena (judu_5861) -> 08:42 Spaudos rūmai (judu_6597)
  insTrip.run('judu_T7_VALID', 'judu_7', 'Spaudos rūmai');
  insSt.run('judu_T7_VALID', 30300, 30300, 'judu_5861', 1);
  insSt.run('judu_T7_VALID', 31320, 31320, 'judu_6597', 2);

  // Add >260 later JUDU trips from unrelated stop reaching Spaudos rūmai before 10:00 (08:45..09:59)
  // so naive LIMIT 250 in arrive_by never reaches 08:42 judu_T7_VALID.
  for (let i = 0; i < 270; i += 1) {
    const depSec = 31500 + (i % 4500);
    const tid = `judu_NOISE_${i}`;
    insTrip.run(tid, 'judu_7', 'Lazdynai');
    insSt.run(tid, depSec, depSec, 'judu_MID', 1);
    insSt.run(tid, depSec + 60, depSec + 60, 'judu_6597', 2);
  }

  const res = planJourney(db, {
    from: 'stop:53_V0106',
    to: 'stop:53_1810',
    mode: 'arrive_by',
    date: '2026-11-25',
    timeHm: '10:00'
  });

  assert.equal(res.ok, true);
  assert.ok(res.itineraries.length >= 1, 'Expected intermodal VRAP->JUDU itinerary beyond 250 later trips');
  const it = res.itineraries[0];
  assert.equal(it.transfers, 1);
  assert.equal(it.includesCityConnector, true);
  const busLegs = it.legs.filter((l) => l.mode === 'bus');
  assert.equal(busLegs.length, 2);
  assert.equal(busLegs[0].routeShortName, '145');
  assert.equal(busLegs[0].isCityConnector, false);
  assert.equal(busLegs[1].routeShortName, '7');
  assert.equal(busLegs[1].isCityConnector, true);
  assert.equal(busLegs[1].separateTicket, true);
  assert.equal(busLegs[1].fare.full, 0);
  // Total itinerary fare includes only VRAP leg 1 (city flat / separate ticket not added)
  assert.equal(it.fare.full, busLegs[0].fare.full);

  db.close();
});

test('plannerEngine: exposes routeType/vehicleKind=trolleybus for route_type=800 and avoids reversed shape loops', () => {
  const db = new Database(':memory:');
  initSchema(db);

  const insStop = db.prepare(`INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon) VALUES (?, ?, ?, ?, ?)`);
  insStop.run('judu_A', 'Stotis', 'stotis', 54.6708, 25.2840);
  insStop.run('judu_B', 'Taraso Ševčenkos', 'taraso sevcenkos', 54.6780, 25.2650);
  insStop.run('judu_C', 'Spaudos rūmai', 'spaudos rumai', 54.7036, 25.2235);

  db.prepare(`INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, route_type, corridor_slug, norm_name) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run('judu_trol_7', 'judu_vilnius', '7', 'Stotis - Justiniškės', 800, 'vilnius-city-judu', '7 stotis justiniskes');

  db.prepare(`INSERT INTO calendar (service_id, monday, tuesday, wednesday, thursday, friday, saturday, sunday, start_date, end_date) VALUES ('S_ALL', 1,1,1,1,1,1,1, '20260101', '20271231')`).run();

  // Reverse-ordered shape points so rawCoords[i0] would exceed rawCoords[i1] unless sliced forward
  db.prepare(`INSERT INTO shapes (shape_id, points_json) VALUES (?, ?)`)
    .run('SH_REV', JSON.stringify([
      [54.7036, 25.2235],
      [54.6900, 25.2400],
      [54.6780, 25.2650],
      [54.6708, 25.2840],
    ]));

  db.prepare(`INSERT INTO trips (trip_id, route_id, service_id, trip_headsign, direction_id, shape_id) VALUES (?, ?, 'S_ALL', ?, 0, ?)`)
    .run('T_TROL_7', 'judu_trol_7', 'Justiniškės', 'SH_REV');

  const insSt = db.prepare(`INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence) VALUES (?, ?, ?, ?, ?)`);
  insSt.run('T_TROL_7', 30600, 30600, 'judu_A', 1);
  insSt.run('T_TROL_7', 31020, 31020, 'judu_B', 2);
  insSt.run('T_TROL_7', 31500, 31500, 'judu_C', 3);

  const res = planJourney(db, {
    from: 'stop:judu_A',
    to: 'stop:judu_C',
    mode: 'depart_at',
    date: '2026-11-25',
    timeHm: '08:00',
  });

  assert.equal(res.ok, true);
  assert.equal(res.itineraries.length, 1);
  const leg = res.itineraries[0].legs[0];
  assert.equal(leg.routeType, 800);
  assert.equal(leg.vehicleKind, 'trolleybus');
  // Forward fallback produces A -> B -> C (3 coordinates starting near lon 25.2840 and ending near lon 25.2235), not C -> A
  assert.equal(leg.shapeGeoJson.coordinates.length, 3);
  assert.equal(leg.shapeGeoJson.coordinates[0][0], 25.2840);
  assert.equal(leg.shapeGeoJson.coordinates[2][0], 25.2235);

  db.close();
});

test('plannerEngine: addDaysIso rolls across month and year boundaries cleanly', () => {
  assert.equal(addDaysIso('2026-11-30', 1), '2026-12-01');
  assert.equal(addDaysIso('2026-12-31', 1), '2027-01-01');
  assert.equal(addDaysIso('20261124', 2), '2026-11-26');
});

test('plannerEngine: late-night depart_at, early arrive_by, and weekend gaps fall back to next operating day', () => {
  const db = seedTransitDb();

  // 1. Late-night 22:59 on 2026-11-24 (no buses after 22:59) -> falls back to tomorrow 2026-11-25 from 00:00
  const lateRes = planJourney(db, {
    from: 'stop:NEM_A',
    to: 'stop:STO_1',
    mode: 'depart_at',
    date: '2026-11-24',
    timeHm: '22:59'
  });
  assert.equal(lateRes.ok, true);
  assert.equal(lateRes.fallbackApplied, true);
  assert.equal(lateRes.fallbackDaysAhead, 1);
  assert.equal(lateRes.date, '2026-11-25');
  assert.equal(lateRes.timeHm, '00:00');
  assert.equal(lateRes.requestedDate, '2026-11-24');
  assert.equal(lateRes.requestedTimeHm, '22:59');
  assert.deepEqual(lateRes.warnings, ['next_day_fallback']);
  assert.ok(lateRes.itineraries.length >= 1);
  assert.equal(lateRes.itineraries[0].departureHm, '07:00');

  // 2. Multi-day weekend gap: Saturday 2026-11-28 (no workday service) -> +2 days to Monday 2026-11-30
  const weekendRes = planJourney(db, {
    from: 'stop:NEM_A',
    to: 'stop:STO_1',
    mode: 'depart_at',
    date: '2026-11-28',
    timeHm: '10:00'
  });
  assert.equal(weekendRes.ok, true);
  assert.equal(weekendRes.fallbackApplied, true);
  assert.equal(weekendRes.fallbackDaysAhead, 2);
  assert.equal(weekendRes.date, '2026-11-30');
  assert.equal(weekendRes.timeHm, '00:00');
  assert.ok(weekendRes.itineraries.length >= 1);

  // 3. Early arrive_by (05:00 < first arrival 07:50 on any day) falls back to tomorrow earliest depart_at 00:00
  const earlyArriveRes = planJourney(db, {
    from: 'stop:NEM_A',
    to: 'stop:STO_1',
    mode: 'arrive_by',
    date: '2026-11-24',
    timeHm: '05:00'
  });
  assert.equal(earlyArriveRes.ok, true);
  assert.equal(earlyArriveRes.fallbackApplied, true);
  assert.equal(earlyArriveRes.fallbackDaysAhead, 1);
  assert.equal(earlyArriveRes.date, '2026-11-25');
  assert.equal(earlyArriveRes.timeHm, '00:00');
  assert.ok(earlyArriveRes.itineraries.length >= 1);

  // 4. allowNextDayFallback: false disables fallback for strict same-day callers
  const strictRes = planJourney(db, {
    from: 'stop:NEM_A',
    to: 'stop:STO_1',
    mode: 'depart_at',
    date: '2026-11-24',
    timeHm: '22:59',
    allowNextDayFallback: false
  });
  assert.equal(strictRes.ok, true);
  assert.equal(strictRes.fallbackApplied, false);
  assert.equal(strictRes.fallbackDaysAhead, 0);
  assert.equal(strictRes.itineraries.length, 0);

  // 5. Truly disconnected stops never invent fallback results
  const unreachableRes = planJourney(db, {
    from: 'stop:FAR_1',
    to: 'stop:STO_1',
    mode: 'depart_at',
    date: '2026-11-24',
    timeHm: '22:59'
  });
  assert.equal(unreachableRes.ok, true);
  assert.equal(unreachableRes.fallbackApplied, false);
  assert.equal(unreachableRes.fallbackDaysAhead, 0);
  assert.equal(unreachableRes.itineraries.length, 0);

  db.close();
});

function seedNemencineleRealismDb() {
  const db = new Database(':memory:');
  initSchema(db);
  db.prepare(`
    INSERT INTO tariff_rules (code, effective_from, decision_ref, rate_per_km_eur, min_suburban_eur, city_flat_eur, student_no_min, description_lt)
    VALUES ('T3-410', '2025-01-01', 'T3-410', 0.08, 0.90, 1.00, 1, 'VRAP')
  `).run();

  const insStop = db.prepare('INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon) VALUES (?, ?, ?, ?, ?)');
  const stops = [
    ['53_V0109', 'Nemenčinėlė', 54.86419, 25.30156],
    ['53_V0108', 'Nemenčinėlė', 54.86575, 25.29114], // ~690 m from 53_V0109
    ['53_V5174', 'Nemenčinėlis', 54.865698, 25.291192], // ~686 m from 53_V0109, ~7 m from 53_V0108
    ['53_V5848', 'Pranciškonys', 54.873211, 25.307767], // ~1080 m from 53_V0109
    ['53_RAU', 'Raudondvaris', 54.845, 25.275],
    ['53_RIE', 'Riešė', 54.812, 25.252],
    ['53_SAN', 'Molėtų plentas', 54.756, 25.278],
    ['judu_SAN', 'Santariškės', 54.7555, 25.2785], // ~70m transfer walk
    ['53_JER', 'Jeruzalė', 54.742, 25.280],
    ['judu_JER', 'Jeruzalė', 54.7422, 25.2802], // ~25m transfer walk
    ['53_0802', 'Pramogų arena', 54.716, 25.2869],
    ['judu_5131', 'Pramogų arena', 54.7161, 25.2870],
    ['53_0915', 'Žalgirio st.', 54.706, 25.285],
    ['judu_6597', 'Spaudos rūmai', 54.7036, 25.2235]
  ];
  for (const [id, name, lat, lon] of stops) {
    insStop.run(id, name, normalizeText(name), lat, lon);
  }

  db.prepare(`
    INSERT INTO rc_addresses (rc_id, kind, label, norm_label, municipality, seniunija, settlement, lat, lon, nearest_stop_id, nearest_stop_dist_m)
    VALUES ('gyv:21950', 'settlement', 'Nemenčinėlė k.', ?, 'Vilniaus r. sav.', 'Riešės', 'Nemenčinėlė', 54.865378, 25.294978, '53_V0108', 250)
  `).run(normalizeText('Nemenčinėlė k.'));

  const insRoute = db.prepare(`INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, corridor_slug, norm_name) VALUES (?, ?, ?, ?, ?, ?)`);
  insRoute.run('R144', '53', '144', 'Vilnius - Nemenčinė', 'nemencines-kryptis', '144');
  insRoute.run('R144_2', '53', '144-2', 'Vilnius - Nemenčinė', 'nemencines-kryptis', '144 2');
  insRoute.run('R145', '53', '145', 'Vilnius - Nemenčinėlė', 'nemencines-kryptis', '145');
  insRoute.run('R132', '53', '132', 'Vilnius - Paberžė', 'nemencines-kryptis', '132');
  insRoute.run('R132_2', '53', '132-2', 'Vilnius - Paberžė', 'nemencines-kryptis', '132 2');
  insRoute.run('R133_3', '53', '133-3', 'Vilnius - Riešė', 'nemencines-kryptis', '133 3');
  insRoute.run('R130_2', '53', '130-2', 'Vilnius - Riešė', 'nemencines-kryptis', '130 2');
  insRoute.run('J55', 'judu_vilnius', '55', 'Santariškės - Lazdynai', 'vilnius-city-judu', '55');
  insRoute.run('J2G', 'judu_vilnius', '2G', 'Santariškės - Stotis', 'vilnius-city-judu', '2g');
  insRoute.run('J7', 'judu_vilnius', '7', 'Šiaurės miestelis - Lazdynai', 'vilnius-city-judu', '7');

  db.prepare(`INSERT INTO calendar (service_id, monday, tuesday, wednesday, thursday, friday, saturday, sunday, start_date, end_date) VALUES ('S_WD', 1,1,1,1,1,0,0, '20260101', '20271231')`).run();
  const insTrip = db.prepare(`INSERT INTO trips (trip_id, route_id, service_id, trip_headsign, direction_id) VALUES (?, ?, 'S_WD', ?, 0)`);
  const insSt = db.prepare(`INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence) VALUES (?, ?, ?, ?, ?)`);
  const sec = (hm) => { const [h, m] = hm.split(':').map(Number); return h * 3600 + m * 60; };

  // 144 (06:10 -> 06:45 Pramogų arena) & mirror 144-2 (06:10 -> 06:45) + unique 144-2 (09:00 -> 09:35)
  insTrip.run('T144_0610', 'R144', 'Vilnius');
  [['53_V0108', '06:10'], ['53_0802', '06:45'], ['53_0915', '06:50']].forEach(([sid, t], i) => insSt.run('T144_0610', sec(t), sec(t), sid, i + 1));

  insTrip.run('T144_2_0610', 'R144_2', 'Vilnius');
  [['53_V5174', '06:10'], ['53_0802', '06:45']].forEach(([sid, t], i) => insSt.run('T144_2_0610', sec(t), sec(t), sid, i + 1));

  insTrip.run('T144_2_0900', 'R144_2', 'Vilnius');
  [['53_V5174', '09:00'], ['53_0802', '09:35']].forEach(([sid, t], i) => insSt.run('T144_2_0900', sec(t), sec(t), sid, i + 1));

  // Pranciškonys > 1km: 132 (06:30 -> 07:05)
  insTrip.run('T132_0630', 'R132', 'Vilnius');
  [['53_V5848', '06:30'], ['53_0802', '07:05']].forEach(([sid, t], i) => insSt.run('T132_0630', sec(t), sec(t), sid, i + 1));

  // 145 (07:32 from 53_V0109 -> Raudondvaris -> Riešė -> Santariškės -> Jeruzalė -> Pramogų arena 08:14 -> Žalgirio 08:20)
  insTrip.run('T145_0732', 'R145', 'Vilnius');
  [
    ['53_V0109', '07:32'], ['53_RAU', '07:37'], ['53_RIE', '07:42'],
    ['53_SAN', '08:04'], ['53_JER', '08:08'], ['53_0802', '08:14'], ['53_0915', '08:20']
  ].forEach(([sid, t], i) => insSt.run('T145_0732', sec(t), sec(t), sid, i + 1));

  // 133-3 (2 min faster transfer slop off 145) & 130-2 (slower transfer slop off 145)
  insTrip.run('T133_0753', 'R133_3', 'Vilnius');
  [['53_RAU', '07:53'], ['53_RIE', '07:54'], ['53_0802', '08:12']].forEach(([sid, t], i) => insSt.run('T133_0753', sec(t), sec(t), sid, i + 1));

  insTrip.run('T130_0759', 'R130_2', 'Vilnius');
  [['53_RAU', '07:59'], ['53_RIE', '08:02'], ['53_JER', '08:16'], ['53_0802', '08:22']].forEach(([sid, t], i) => insSt.run('T130_0759', sec(t), sec(t), sid, i + 1));

  // 132-2 passes both 53_V0109 (08:11) and 53_V0108 (08:13) -> Pramogų arena 08:35
  insTrip.run('T132_0811', 'R132_2', 'Vilnius');
  [['53_V0109', '08:11'], ['53_V0108', '08:13'], ['53_0802', '08:35']].forEach(([sid, t], i) => insSt.run('T132_0811', sec(t), sec(t), sid, i + 1));

  // City JUDU legs to Spaudos rūmai:
  insTrip.run('TJ55_0814', 'J55', 'Lazdynai');
  [['judu_SAN', '08:14'], ['judu_JER', '08:17'], ['judu_6597', '08:44']].forEach(([sid, t], i) => insSt.run('TJ55_0814', sec(t), sec(t), sid, i + 1));

  insTrip.run('TJ2G_0817', 'J2G', 'Stotis');
  [['judu_SAN', '08:17'], ['judu_JER', '08:21'], ['judu_6597', '08:45']].forEach(([sid, t], i) => insSt.run('TJ2G_0817', sec(t), sec(t), sid, i + 1));

  insTrip.run('TJ2G_0827', 'J2G', 'Stotis');
  [['judu_SAN', '08:27'], ['judu_JER', '08:31'], ['judu_6597', '08:54']].forEach(([sid, t], i) => insSt.run('TJ2G_0827', sec(t), sec(t), sid, i + 1));

  insTrip.run('TJ7_0842', 'J7', 'Lazdynai');
  [['judu_5131', '08:42'], ['judu_6597', '08:59']].forEach(([sid, t], i) => insSt.run('TJ7_0842', sec(t), sec(t), sid, i + 1));

  return db;
}

test('plannerEngine: selectable walkRadiusM combines nearby stops, resolves LT genitives, eliminates slop/mirrors/duplicates, and returns nearbyOriginStops', () => {
  const db = seedNemencineleRealismDb();

  // 1. Lithuanian genitive resolution
  const rcResolved = resolvePlace(db, 'Nemenčinėlės k.');
  assert.ok(rcResolved);
  assert.equal(rcResolved.kind, 'rc');
  assert.equal(rcResolved.label, 'Nemenčinėlė k.');

  // 2. Default 1000m radius from stop:53_V0109 to hub:vilnius
  const plan1k = planJourney(db, {
    from: 'stop:53_V0109',
    to: 'hub:vilnius',
    mode: 'depart_at',
    date: '2026-11-30',
    timeHm: '06:00',
    walkRadiusM: 1000,
    limit: 10,
  });
  assert.equal(plan1k.ok, true);
  assert.equal(plan1k.walkRadiusM, 1000);

  const signatures = plan1k.itineraries.map((it) => ({
    dep: it.departureHm,
    arr: it.arrivalHm,
    tr: it.transfers,
    routes: it.legs.filter((l) => l.mode === 'bus').map((l) => l.routeShortName),
    boardStop: it.legs.find((l) => l.mode === 'bus')?.fromStopId,
  }));

  // 06:10 mirror 144 & 144-2 collapsed into canonical 144 (only once!), and same-trip hub 06:45 vs 06:50 only once!
  const dep0610 = signatures.filter((s) => s.arr === '06:45' || s.arr === '06:50');
  assert.equal(dep0610.length, 1, `Expected 1 collapsed itinerary around 06:10->06:45, got ${JSON.stringify(dep0610)}`);
  assert.deepEqual(dep0610[0].routes, ['144']);

  // Direct 145 (07:32->08:14), 132-2 (08:11->08:35 from closer 53_V0109), and unique nearby 144-2 (09:00->09:35) all present!
  assert.ok(signatures.some((s) => s.routes[0] === '145' && s.tr === 0 && s.arr === '08:14'));
  const s132 = signatures.filter((s) => s.routes[0] === '132-2');
  assert.equal(s132.length, 1);
  assert.equal(s132[0].boardStop, '53_V0109');
  assert.ok(signatures.some((s) => s.routes[0] === '144-2' && s.dep >= '08:45' && s.arr === '09:35'));

  // Zero irrational transfer slop off 145 onto 133-3 (08:12, saves 2m) or 130-2 (08:22, slower)
  assert.ok(!signatures.some((s) => s.routes.includes('133-3')), `Irrational 133-3 transfer must be pruned: ${JSON.stringify(signatures)}`);
  assert.ok(!signatures.some((s) => s.routes.includes('130-2')), `Slower 130-2 transfer must be pruned: ${JSON.stringify(signatures)}`);

  // Pranciškonys (~1080m) must NOT be included at 1000m
  assert.ok(!signatures.some((s) => s.routes.includes('132')));

  // nearbyOriginStops contains stops within 1000m with nextDepartures, excluding Pranciškonys (>1km)
  assert.ok(Array.isArray(plan1k.nearbyOriginStops));
  assert.ok(plan1k.nearbyOriginStops.some((s) => s.stopId === '53_V0108' && s.nextDepartures.length > 0));
  assert.ok(plan1k.nearbyOriginStops.some((s) => s.stopId === '53_V5174' && s.nextDepartures.length > 0));
  assert.ok(!plan1k.nearbyOriginStops.some((s) => s.stopId === '53_V5848'));

  // 3. walkRadiusM: 0 excludes remote stops (06:10, 09:00) while keeping 53_V0109 (07:32, 08:11)
  const plan0 = planJourney(db, {
    from: 'stop:53_V0109',
    to: 'hub:vilnius',
    mode: 'depart_at',
    date: '2026-11-30',
    timeHm: '06:00',
    walkRadiusM: 0,
    limit: 10,
  });
  const routes0 = plan0.itineraries.map((it) => it.legs.find((l) => l.mode === 'bus')?.routeShortName);
  assert.ok(routes0.includes('145') && routes0.includes('132-2'));
  assert.ok(!routes0.includes('144') && !routes0.includes('144-2'), `walkRadiusM:0 must exclude 690m stops: ${JSON.stringify(routes0)}`);
  assert.ok(plan0.nearbyOriginStops.some((s) => s.stopId === '53_V0108'), 'walkRadiusM:0 still lists 1km nearby stops as suggestions');

  // 4. walkRadiusM: 1500 includes Pranciškonys 132 (06:30)
  const plan15 = planJourney(db, {
    from: 'stop:53_V0109',
    to: 'hub:vilnius',
    mode: 'depart_at',
    date: '2026-11-30',
    timeHm: '06:00',
    walkRadiusM: 1500,
    limit: 10,
  });
  assert.ok(plan15.itineraries.some((it) => it.legs.some((l) => l.routeShortName === '132')));

  // 5. Anti-slop & Pareto dominance on transfers (Nemenčinėlė -> Spaudos rūmai)
  const planSp = planJourney(db, {
    from: 'stop:53_V0109',
    to: 'stop:judu_6597',
    mode: 'depart_at',
    date: '2026-11-30',
    timeHm: '07:00',
    walkRadiusM: 500,
    limit: 10,
  });
  const spSigs = planSp.itineraries.map((it) => ({
    dep: it.departureHm,
    arr: it.arrivalHm,
    routes: it.legs.filter((l) => l.mode === 'bus').map((l) => l.routeShortName).join('->'),
  }));
  // Each (trip1, trip2) collapsed to 1 transfer stop; Pareto frontier keeps 145->55 (08:44) & 132-2->7 (08:59),
  // pruning dominated 145->2G (08:45, 08:54) and 145->7 (07:32->08:59, 87m)
  assert.equal(spSigs.filter((s) => s.routes === '145->55').length, 1, `Duplicate 145->55 transfer stops not collapsed: ${JSON.stringify(spSigs)}`);
  assert.ok(!spSigs.some((s) => s.arr === '08:54'), `Dominated 08:54 must be pruned: ${JSON.stringify(spSigs)}`);
  assert.ok(!spSigs.some((s) => s.dep === '07:32' && s.arr === '08:59'), `Dominated 07:32->08:59 must be pruned: ${JSON.stringify(spSigs)}`);
  assert.ok(spSigs.some((s) => s.dep === '08:11' && s.arr === '08:59'));

  db.close();
});

test('plannerEngine: resolvePlace supports coord:/jar: + resolvePlaceWithFallback/planJourneyWithFallback resolve external POIs & cache JAR coords', async () => {
  const db = seedTransitDb();

  // Add stops & trip connecting Nemenčinė -> Pilaitės pr. near Paysera (54.699148, 25.213819)
  db.prepare('INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon) VALUES (?, ?, ?, ?, ?)').run(
    'PIL_1',
    'Pilaitės pr.',
    normalizeText('Pilaitės pr.'),
    54.7002,
    25.2142
  );
  db.prepare('INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence) VALUES (?, ?, ?, ?, ?)').run(
    'T122_0700',
    7 * 3600 + 3600,
    7 * 3600 + 3600,
    'PIL_1',
    6
  );

  // Sync coord: resolution inside Vilnius bbox
  const poiPlace = resolvePlace(db, 'coord:54.699148,25.213819|Paysera — Pilaitės pr. 16', { walkRadiusM: 1000 });
  assert.ok(poiPlace);
  assert.equal(poiPlace.kind, 'poi');
  assert.equal(poiPlace.label, 'Paysera — Pilaitės pr. 16');
  assert.ok(poiPlace.stopIds.includes('PIL_1'));

  // Reject out-of-bounds coord:
  assert.equal(resolvePlace(db, 'coord:40.7128,-74.0060|NYC'), null);

  // Sync jar: returns null when lat/lon NULL, returns place when lat/lon present
  db.prepare(`
    INSERT INTO jar_entities (ja_kodas, name, norm_name, address, norm_address, municipality, street, house_nr, postal_code, updated_at)
    VALUES ('300060819', 'Paysera LT, UAB', 'paysera lt uab', 'Vilnius, Pilaitės pr. 16, LT-04352', 'vilnius pilaites pr 16 lt 04352', 'Vilniaus m. sav.', 'Pilaitės pr.', '16', 'LT-04352', '2026-11-30T00:00:00Z')
  `).run();
  assert.equal(resolvePlace(db, 'jar:300060819'), null);

  let photonCalls = 0;
  const mockFetch = async () => {
    photonCalls += 1;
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

  // Async JAR resolution geocodes once via Photon and caches coordinates back to jar_entities
  const jarResolved = await resolvePlaceWithFallback(db, 'jar:300060819', { fetchFn: mockFetch, walkRadiusM: 1000 });
  assert.ok(jarResolved);
  assert.equal(jarResolved.kind, 'business');
  assert.ok(jarResolved.stopIds.includes('PIL_1'));
  const cachedRow = db.prepare('SELECT lat, lon, nearest_stop_id FROM jar_entities WHERE ja_kodas = ?').get('300060819');
  assert.ok(Number.isFinite(cachedRow.lat) && Math.abs(cachedRow.lat - 54.6991484) < 1e-4);
  assert.equal(cachedRow.nearest_stop_id, 'PIL_1');

  // Sync jar: now succeeds immediately without network
  const jarSyncAfter = resolvePlace(db, 'jar:300060819', { walkRadiusM: 1000 });
  assert.ok(jarSyncAfter);
  assert.equal(jarSyncAfter.id, 'jar:300060819');

  // Async planJourneyWithFallback for local RC address -> plain-text external POI 'Paysera'
  const plan = await planJourneyWithFallback(
    db,
    {
      from: 'Kalno g. 5, Nemenčinė',
      to: 'Paysera',
      mode: 'depart_at',
      date: '2026-11-30',
      timeHm: '06:45',
      walkRadiusM: 1000,
      limit: 5
    },
    { fetchFn: mockFetch }
  );
  assert.equal(plan.ok, true);
  assert.equal(plan.to.kind, 'poi');
  assert.ok(plan.to.label.includes('Paysera'));
  assert.ok(plan.itineraries.length >= 1);
  assert.ok(photonCalls >= 1);

  db.close();
});
