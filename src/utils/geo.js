/**
 * Geographic helpers for GTFS stop travel-direction bearings and coordinates.
 * Separated into src/utils/geo.js so route, planner, and unit-test callers share one source of truth.
 */

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const STOP_BATCH_SIZE = 200;

/**
 * Compute initial compass bearing in degrees [0..359] from (lat1, lon1) to (lat2, lon2).
 * Returns null if coordinates are non-finite or virtually identical (< ~0.01 m).
 */
export function computeBearingDeg(lat1, lon1, lat2, lon2) {
  const aLat = Number(lat1);
  const aLon = Number(lon1);
  const bLat = Number(lat2);
  const bLon = Number(lon2);
  if (
    !Number.isFinite(aLat) ||
    !Number.isFinite(aLon) ||
    !Number.isFinite(bLat) ||
    !Number.isFinite(bLon)
  ) {
    return null;
  }
  if (Math.abs(aLat - bLat) < 1e-7 && Math.abs(aLon - bLon) < 1e-7) {
    return null;
  }

  const phi1 = aLat * DEG_TO_RAD;
  const phi2 = bLat * DEG_TO_RAD;
  const dLambda = (bLon - aLon) * DEG_TO_RAD;
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  const deg = ((Math.atan2(y, x) * RAD_TO_DEG) % 360 + 360) % 360;
  return Math.round(deg) % 360;
}

/**
 * Compute dominant outward travel bearing and next stop name for a list of GTFS stop IDs.
 * Uses dominant (stop_id -> immediate next stop_id) transitions; falls back to (prev -> stop_id)
 * for terminal stops where no downstream stop exists.
 */
export function computeStopBearings(db, stopIds) {
  const result = new Map();
  if (!db || !Array.isArray(stopIds) || stopIds.length === 0) return result;

  const uniqueIds = Array.from(new Set(stopIds.map((id) => String(id || '').trim()).filter(Boolean)));
  if (uniqueIds.length === 0) return result;

  const unresolved = [];
  for (let i = 0; i < uniqueIds.length; i += STOP_BATCH_SIZE) {
    const batch = uniqueIds.slice(i, i + STOP_BATCH_SIZE);
    const placeholders = batch.map(() => '?').join(',');
    const nextRows = db
      .prepare(
        `SELECT st1.stop_id AS stop_id,
                s1.stop_lat AS lat1,
                s1.stop_lon AS lon1,
                s2.stop_name AS next_stop_name,
                s2.stop_lat AS lat2,
                s2.stop_lon AS lon2,
                COUNT(*) AS cnt
         FROM stop_times st1
         JOIN stops s1 ON s1.stop_id = st1.stop_id
         JOIN stop_times st2 ON st2.trip_id = st1.trip_id
           AND st2.stop_sequence = (
             SELECT MIN(st3.stop_sequence)
             FROM stop_times st3
             WHERE st3.trip_id = st1.trip_id AND st3.stop_sequence > st1.stop_sequence
           )
         JOIN stops s2 ON s2.stop_id = st2.stop_id
         WHERE st1.stop_id IN (${placeholders})
         GROUP BY st1.stop_id, st2.stop_id
         ORDER BY st1.stop_id, cnt DESC`
      )
      .all(...batch);

    for (const row of nextRows) {
      if (result.has(row.stop_id)) continue;
      const bearingDeg = computeBearingDeg(row.lat1, row.lon1, row.lat2, row.lon2);
      if (bearingDeg === null) continue;
      result.set(row.stop_id, {
        bearingDeg,
        nextStopName: row.next_stop_name || null,
      });
    }

    for (const id of batch) {
      if (!result.has(id)) unresolved.push(id);
    }
  }

  for (let i = 0; i < unresolved.length; i += STOP_BATCH_SIZE) {
    const batch = unresolved.slice(i, i + STOP_BATCH_SIZE);
    const placeholders = batch.map(() => '?').join(',');
    const prevRows = db
      .prepare(
        `SELECT st1.stop_id AS stop_id,
                s1.stop_lat AS lat1,
                s1.stop_lon AS lon1,
                s0.stop_lat AS lat0,
                s0.stop_lon AS lon0,
                COUNT(*) AS cnt
         FROM stop_times st1
         JOIN stops s1 ON s1.stop_id = st1.stop_id
         JOIN stop_times st0 ON st0.trip_id = st1.trip_id
           AND st0.stop_sequence = (
             SELECT MAX(st3.stop_sequence)
             FROM stop_times st3
             WHERE st3.trip_id = st1.trip_id AND st3.stop_sequence < st1.stop_sequence
           )
         JOIN stops s0 ON s0.stop_id = st0.stop_id
         WHERE st1.stop_id IN (${placeholders})
         GROUP BY st1.stop_id, st0.stop_id
         ORDER BY st1.stop_id, cnt DESC`
      )
      .all(...batch);

    for (const row of prevRows) {
      if (result.has(row.stop_id)) continue;
      const bearingDeg = computeBearingDeg(row.lat0, row.lon0, row.lat1, row.lon1);
      if (bearingDeg === null) continue;
      result.set(row.stop_id, {
        bearingDeg,
        nextStopName: null,
      });
    }
  }

  return result;
}
