import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { initSchema } from '../db/schema.js';
import { computeBearingDeg, computeStopBearings } from './geo.js';

test('computeBearingDeg computes cardinal compass headings and rejects identical/invalid points', () => {
  const east = computeBearingDeg(54.86535, 25.29263, 54.86535, 25.31);
  assert.ok(east !== null && Math.abs(east - 90) <= 2, `Expected ~90° East, got ${east}`);

  const west = computeBearingDeg(54.86535, 25.31, 54.86535, 25.29263);
  assert.ok(west !== null && Math.abs(west - 270) <= 2, `Expected ~270° West, got ${west}`);

  const north = computeBearingDeg(54.86, 25.29, 54.87, 25.29);
  assert.ok(north !== null && (north <= 2 || north >= 358), `Expected ~0° North, got ${north}`);

  const south = computeBearingDeg(54.87, 25.29, 54.86, 25.29);
  assert.ok(south !== null && Math.abs(south - 180) <= 2, `Expected ~180° South, got ${south}`);

  assert.equal(computeBearingDeg(54.86, 25.29, 54.86, 25.29), null);
  assert.equal(computeBearingDeg(NaN, 25.29, 54.87, 25.29), null);
});

test('computeStopBearings computes dominant next-stop bearing and terminal previous-stop fallback', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initSchema(db);

  db.prepare(`
    INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, route_type, route_color, route_text_color, corridor_slug, norm_name)
    VALUES ('R1', 'VRAP', '144', 'Vilnius – Nemenčinėlė', 3, '0E4D44', 'FFFFFF', '', '144')
  `).run();
  db.prepare(`
    INSERT INTO calendar (service_id, monday, tuesday, wednesday, thursday, friday, saturday, sunday, start_date, end_date)
    VALUES ('S1', 1, 1, 1, 1, 1, 1, 1, '20260101', '20261231')
  `).run();

  const insStop = db.prepare(`
    INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon, wheelchair_boarding)
    VALUES (?, ?, ?, ?, ?, 0)
  `);
  insStop.run('ST_A', 'Stop A', 'stop a', 54.86535, 25.29263);
  insStop.run('ST_B', 'Stop B (East)', 'stop b', 54.86535, 25.30263);
  insStop.run('ST_C', 'Stop C (South)', 'stop c', 54.85535, 25.30263);
  insStop.run('ST_ISOLATED', 'Isolated', 'isolated', 54.9, 25.4);

  db.prepare(`
    INSERT INTO trips (trip_id, route_id, service_id, trip_headsign, direction_id, shape_id, wheelchair_accessible, bikes_allowed)
    VALUES ('T1', 'R1', 'SVC', 'Stop C', 0, NULL, 0, 0),
           ('T2', 'R1', 'SVC', 'Stop C', 0, NULL, 0, 0)
  `);
  // Insert with valid FK service_id 'S1'
  db.prepare(`
    INSERT INTO trips (trip_id, route_id, service_id, trip_headsign, direction_id, shape_id, wheelchair_accessible, bikes_allowed)
    VALUES ('T1', 'R1', 'S1', 'Stop C', 0, NULL, 0, 0),
           ('T2', 'R1', 'S1', 'Stop C', 0, NULL, 0, 0)
  `).run();

  const insSt = db.prepare(`
    INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence)
    VALUES (?, ?, ?, ?, ?)
  `);
  insSt.run('T1', 3600, 3600, 'ST_A', 1);
  insSt.run('T1', 3700, 3700, 'ST_B', 2);
  insSt.run('T1', 3800, 3800, 'ST_C', 3);
  insSt.run('T2', 4600, 4600, 'ST_A', 1);
  insSt.run('T2', 4700, 4700, 'ST_B', 2);
  insSt.run('T2', 4800, 4800, 'ST_C', 3);

  const map = computeStopBearings(db, ['ST_A', 'ST_B', 'ST_C', 'ST_ISOLATED']);
  const aInfo = map.get('ST_A');
  const bInfo = map.get('ST_B');
  const cInfo = map.get('ST_C');

  assert.ok(aInfo && Math.abs(aInfo.bearingDeg - 90) <= 2, `ST_A should point East (~90°), got ${aInfo?.bearingDeg}`);
  assert.equal(aInfo.nextStopName, 'Stop B (East)');
  assert.ok(bInfo && Math.abs(bInfo.bearingDeg - 180) <= 2, `ST_B should point South (~180°), got ${bInfo?.bearingDeg}`);
  assert.equal(bInfo.nextStopName, 'Stop C (South)');
  assert.ok(cInfo && Math.abs(cInfo.bearingDeg - 180) <= 2, `Terminal ST_C should inherit prev->current South (~180°), got ${cInfo?.bearingDeg}`);
  assert.equal(map.get('ST_ISOLATED') || null, null);
  db.close();
});
