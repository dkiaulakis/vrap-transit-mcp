import {
  expandLithuanianQueryVariants,
  normalizeText,
  naturalRouteSort,
  parseGtfsTimeSec,
  formatSecToHm,
  haversineKm,
  getVilniusNow
} from '../utils/normalize.js';
import { computeStopBearings } from '../utils/geo.js';
import { matchRouteAnnouncements } from './announcementMatcher.js';
import {
  buildCoordPlaceId,
  isWithinVilniusBbox,
  livePoiFallback,
  liveRcFallback,
  searchJarEntities
} from './addressService.js';

const WALK_SPEED_M_PER_MIN = 75; // 4.5 km/h
const MIN_RC_WALK_MIN = 2;
const DEFAULT_WALK_RADIUS_M = 1000;
const MAX_WALK_RADIUS_M = 3000;
const SAME_STOP_ZERO_WALK_KM = 0.15;
const MAX_NEARBY_BOARDING_STOPS = 18;
const MAX_RC_STOP_RADIUS_KM = 3.0;
const MAX_RC_BOARDING_STOPS = 12;
const MIN_TRANSFER_SEC = 4 * 60; // 4 min
const MAX_TRANSFER_SEC = 45 * 60; // 45 min
const MAX_TRANSFER_WALK_KM = 0.35; // 350 m
const MAX_VIA_STOPS = 3;
const VALID_STOPOVER_MINS = new Set([0, 15, 30, 60]);
const MAX_SHAPE_POINTS = 120;
const CITY_CONNECTOR_AGENCY_ID = 'judu_vilnius';
const INTERMODAL_RANK_PENALTY_SEC = 180;
const MIN_TRANSFER_TIME_SAVING_SEC = 10 * 60;
const TRANSFER_RANK_PENALTY_SEC = 8 * 60;
const MIRROR_ROUTE_DIST_KM = 0.12;
const MIRROR_TIME_TOLERANCE_SEC = 120;
const NEARBY_JUDU_STOP_RADIUS_KM = 0.30;
const MAX_FALLBACK_LOOKAHEAD_DAYS = 7;

/** Clamp requested walking radius (in meters) to [0..3000], defaulting to 1000 m. */
export function normalizeWalkRadiusM(raw) {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_WALK_RADIUS_M;
  const num = Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_WALK_RADIUS_M;
  return Math.max(0, Math.min(MAX_WALK_RADIUS_M, Math.round(num)));
}

const DEFAULT_TARIFF_RULE = {
  code: 'T3-410',
  rate_per_km_eur: 0.08,
  min_suburban_eur: 0.9,
  city_flat_eur: 1.0,
  student_no_min: 1
};

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function calcWalkMinutes(distKm, enforceMinTwo = false) {
  const raw = Math.ceil((distKm * 1000) / WALK_SPEED_M_PER_MIN);
  return enforceMinTwo ? Math.max(MIN_RC_WALK_MIN, raw) : raw;
}

function parseYmdTuple(dateStr) {
  const clean = String(dateStr || '').trim();
  let y;
  let m;
  let d;
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    [y, m, d] = clean.split('-').map((v) => Number.parseInt(v, 10));
  } else if (/^\d{8}$/.test(clean)) {
    y = Number.parseInt(clean.slice(0, 4), 10);
    m = Number.parseInt(clean.slice(4, 6), 10);
    d = Number.parseInt(clean.slice(6, 8), 10);
  } else {
    throw new Error(`Invalid date format: ${dateStr}`);
  }
  return [y, m, d];
}

/**
 * Shift a YYYY-MM-DD or YYYYMMDD calendar date by `deltaDays` in UTC and return YYYY-MM-DD.
 */
export function addDaysIso(dateStr, deltaDays = 0) {
  const [y, m, d] = parseYmdTuple(dateStr);
  const dt = new Date(Date.UTC(y, m - 1, d + Number(deltaDays || 0)));
  const ny = String(dt.getUTCFullYear()).padStart(4, '0');
  const nm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const nd = String(dt.getUTCDate()).padStart(2, '0');
  return `${ny}-${nm}-${nd}`;
}

function parseDateParts(dateStr) {
  const [y, m, d] = parseYmdTuple(dateStr);
  const yyyymmdd = `${String(y).padStart(4, '0')}${String(m).padStart(2, '0')}${String(d).padStart(2, '0')}`;
  const yyyyMmDd = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const utcDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const weekdayCols = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const weekdayCol = weekdayCols[utcDay];
  const dayType = utcDay === 6 ? 'saturday' : utcDay === 0 ? 'sunday' : 'workday';
  return { yyyymmdd, yyyyMmDd, weekdayCol, dayType };
}

function attachNearbyWalkableStops(db, place, opts = {}) {
  if (!place || !Array.isArray(place.boardingStops) || place.boardingStops.length === 0) return place;
  const radiusKm = normalizeWalkRadiusM(opts.walkRadiusM) / 1000;
  const queryRadiusKm = Math.max(radiusKm, NEARBY_JUDU_STOP_RADIUS_KM);
  const anchorLat = Number.isFinite(place.lat) ? place.lat : place.boardingStops[0].lat;
  const anchorLon = Number.isFinite(place.lon) ? place.lon : place.boardingStops[0].lon;
  const anchorStopId = opts.anchorStopId || null;

  // Keep only same-name platforms within walk radius (or adjacent <= 150 m when anchored to a specific platform).
  // For plain-name stop queries (no specific stop:<id>), keep all same-name platforms with real walk estimates.
  const keptPrimary = [];
  for (const bs of place.boardingStops) {
    const distKm = bs.stopId === anchorStopId ? 0 : haversineKm(anchorLat, anchorLon, bs.lat, bs.lon);
    const distanceM = Math.round(distKm * 1000);
    const isAdjacent = distKm <= SAME_STOP_ZERO_WALK_KM;
    const withinUserRadius = distKm <= Math.max(radiusKm, SAME_STOP_ZERO_WALK_KM);
    if (anchorStopId && !withinUserRadius) continue;
    if (!anchorStopId && radiusKm > 0 && distKm > Math.max(radiusKm, 0.85)) continue;
    const walkMinutes = anchorStopId
      ? (isAdjacent ? 0 : calcWalkMinutes(distKm, false))
      : (distKm <= 0.45 ? 0 : calcWalkMinutes(distKm, false));
    keptPrimary.push({
      ...bs,
      distanceKm: round2(distKm),
      distanceM,
      walkMinutes,
      walkSec: walkMinutes * 60,
      isNearbyAlternate: !isAdjacent && (Boolean(anchorStopId) || distKm > 0.45)
    });
  }

  const primaryIds = new Set(keptPrimary.map((s) => s.stopId));
  const latDelta = queryRadiusKm / 111.0 + 0.002;
  const lonDelta = queryRadiusKm / (111.0 * Math.max(0.2, Math.cos((anchorLat * Math.PI) / 180))) + 0.003;
  const nearbyRows = db
    .prepare(`
      SELECT stop_id, stop_name, norm_name, stop_lat, stop_lon
      FROM stops
      WHERE stop_lat BETWEEN ? AND ?
        AND stop_lon BETWEEN ? AND ?
    `)
    .all(anchorLat - latDelta, anchorLat + latDelta, anchorLon - lonDelta, anchorLon + lonDelta);

  const nearbyStopsToAdd = [];
  for (const s of nearbyRows) {
    if (primaryIds.has(s.stop_id)) continue;
    const distKm = haversineKm(anchorLat, anchorLon, s.stop_lat, s.stop_lon);
    const isJudu = String(s.stop_id).startsWith('judu_');
    const maxAllowedKm = isJudu ? Math.max(radiusKm, NEARBY_JUDU_STOP_RADIUS_KM) : radiusKm;
    if (distKm > maxAllowedKm + 1e-6) continue;
    if (s.norm_name === place.normName && anchorStopId && distKm > SAME_STOP_ZERO_WALK_KM && distKm > radiusKm) {
      continue;
    }
    const isZeroWalk = distKm <= SAME_STOP_ZERO_WALK_KM && s.norm_name === place.normName;
    const walkMinutes = isZeroWalk ? 0 : calcWalkMinutes(distKm, false);
    nearbyStopsToAdd.push({
      raw: s,
      boarding: {
        stopId: s.stop_id,
        stopName: s.stop_name,
        normName: s.norm_name,
        lat: s.stop_lat,
        lon: s.stop_lon,
        distanceKm: round2(distKm),
        distanceM: Math.round(distKm * 1000),
        walkMinutes,
        walkSec: walkMinutes * 60,
        isNearbyAlternate: !isZeroWalk
      }
    });
  }

  nearbyStopsToAdd.sort((a, b) => a.boarding.distanceM - b.boarding.distanceM);
  const cappedNearby = nearbyStopsToAdd.slice(0, Math.max(0, MAX_NEARBY_BOARDING_STOPS - keptPrimary.length));

  const finalBoarding = [...keptPrimary, ...cappedNearby.map((n) => n.boarding)];
  finalBoarding.sort((a, b) => a.distanceM - b.distanceM);

  place.boardingStops = finalBoarding;
  place.stopIds = finalBoarding.map((s) => s.stopId);
  if (Array.isArray(place.stops)) {
    const keptSet = new Set(place.stopIds);
    const byId = new Map(place.stops.filter((s) => keptSet.has(s.stop_id)).map((s) => [s.stop_id, s]));
    for (const n of cappedNearby) {
      if (!byId.has(n.raw.stop_id)) byId.set(n.raw.stop_id, n.raw);
    }
    place.stops = Array.from(byId.values());
  }
  return place;
}

function buildPlaceFromStopGroup(stopsGroup, anchorStop = null) {
  const primary = anchorStop || stopsGroup[0];
  const lat = anchorStop
    ? anchorStop.stop_lat
    : stopsGroup.reduce((s, r) => s + r.stop_lat, 0) / stopsGroup.length;
  const lon = anchorStop
    ? anchorStop.stop_lon
    : stopsGroup.reduce((s, r) => s + r.stop_lon, 0) / stopsGroup.length;
  return {
    kind: 'stop',
    id: `stop:${primary.stop_id}`,
    stopId: primary.stop_id,
    label: primary.stop_name,
    normName: primary.norm_name,
    lat,
    lon,
    stopIds: stopsGroup.map((s) => s.stop_id),
    stops: stopsGroup,
    boardingStops: stopsGroup.map((s) => ({
      stopId: s.stop_id,
      stopName: s.stop_name,
      normName: s.norm_name,
      lat: s.stop_lat,
      lon: s.stop_lon,
      distanceKm: 0,
      distanceM: 0,
      walkMinutes: 0,
      walkSec: 0
    }))
  };
}

function buildPlaceFromCoords(db, spec, opts = {}) {
  const lat = Number(spec?.lat);
  const lon = Number(spec?.lon);
  if (!isWithinVilniusBbox(lat, lon)) return null;

  const requestedRadiusM = normalizeWalkRadiusM(opts.walkRadiusM);
  const effectiveRadiusKm = requestedRadiusM > 0 ? Math.min(MAX_RC_STOP_RADIUS_KM, Math.max(requestedRadiusM / 1000, 0.5)) : 0.6;
  const searchRadiusKm = MAX_RC_STOP_RADIUS_KM;
  const latDelta = searchRadiusKm / 111.0 + 0.005;
  const lonDelta = searchRadiusKm / (111.0 * Math.max(0.2, Math.cos((lat * Math.PI) / 180))) + 0.005;

  const nearbyStops = db
    .prepare(`
      SELECT stop_id, stop_name, norm_name, stop_lat, stop_lon
      FROM stops
      WHERE stop_lat BETWEEN ? AND ?
        AND stop_lon BETWEEN ? AND ?
    `)
    .all(lat - latDelta, lat + latDelta, lon - lonDelta, lon + lonDelta);

  const measured = nearbyStops
    .map((s) => {
      const distanceKm = haversineKm(lat, lon, s.stop_lat, s.stop_lon);
      const walkMinutes = calcWalkMinutes(distanceKm, true);
      return {
        stopId: s.stop_id,
        stopName: s.stop_name,
        normName: s.norm_name,
        lat: s.stop_lat,
        lon: s.stop_lon,
        distanceKm: round2(distanceKm),
        distanceM: Math.round(distanceKm * 1000),
        walkMinutes,
        walkSec: walkMinutes * 60
      };
    })
    .filter((s) => s.distanceKm <= searchRadiusKm)
    .sort((a, b) => a.distanceM - b.distanceM);

  const withinRadius = measured.filter((s) => s.distanceKm <= effectiveRadiusKm + 1e-6);
  const candidates = (withinRadius.length > 0 ? withinRadius : measured.slice(0, 4)).slice(0, MAX_RC_BOARDING_STOPS);

  const nearestId = spec.nearestStopId || candidates[0]?.stopId || null;
  const label = String(spec.label || `${lat.toFixed(5)}, ${lon.toFixed(5)}`).trim();

  return {
    kind: spec.kind || 'poi',
    id: spec.id || buildCoordPlaceId(lat, lon, label),
    ...(spec.rcId ? { rcId: spec.rcId, rcKind: spec.rcKind } : {}),
    ...(spec.jaKodas ? { jaKodas: spec.jaKodas } : {}),
    label,
    normName: spec.normName || normalizeText(label),
    municipality: spec.municipality || 'Vilniaus regionas',
    lat,
    lon,
    nearest_stop_id: nearestId,
    nearestStopId: nearestId,
    stopIds: candidates.map((c) => c.stopId),
    boardingStops: candidates
  };
}

function buildPlaceFromRc(db, rcRow, opts = {}) {
  return buildPlaceFromCoords(
    db,
    {
      kind: 'rc',
      id: `rc:${rcRow.rc_id}`,
      rcId: rcRow.rc_id,
      rcKind: rcRow.kind,
      label: rcRow.label,
      normName: rcRow.norm_label,
      municipality: rcRow.municipality,
      lat: rcRow.lat,
      lon: rcRow.lon,
      nearestStopId: rcRow.nearest_stop_id
    },
    opts
  );
}

const VILNIUS_CITY_ALIASES = new Set([
  'vilnius',
  'vilniaus',
  'vilniuje',
  'vilnius centras',
  'vilnius center',
  'vilnius city',
  'wilno',
  'вильнюс'
]);

const VILNIUS_HUB_STOP_NORMS = [
  'vilniaus autobusu stotis',
  'stotis (p)',
  'antakalnio ziedas',
  'antakalnio transporto mazgas',
  'pramogu arena',
  'seskines poliklinika',
  'spaudos rumai',
  'zalgirio st.',
  'zalgirio stotele',
  'gelezinkelio stotis',
  'naujoji vilnia',
  'naujosios vilnios ziedas'
];

function isVilniusCityQuery(raw, norm) {
  const rawLower = String(raw || '').trim().toLowerCase();
  return VILNIUS_CITY_ALIASES.has(norm) || rawLower === 'вильнюс' || rawLower === 'hub:vilnius';
}

function resolveVilniusCityHub(db) {
  const placeholders = VILNIUS_HUB_STOP_NORMS.map(() => '?').join(', ');
  const hubStops = db
    .prepare(
      `SELECT stop_id, stop_name, norm_name, stop_lat, stop_lon FROM stops WHERE norm_name IN (${placeholders})`,
    )
    .all(...VILNIUS_HUB_STOP_NORMS);
  if (hubStops.length === 0) return null;
  return {
    kind: 'hub',
    id: 'hub:vilnius',
    stopId: hubStops[0].stop_id,
    label: 'Vilnius',
    normName: 'vilnius',
    lat: 54.6872,
    lon: 25.2797,
    stopIds: hubStops.map((s) => s.stop_id),
    stops: hubStops,
    boardingStops: hubStops.map((s) => ({
      stopId: s.stop_id,
      stopName: s.stop_name,
      normName: s.norm_name,
      lat: s.stop_lat,
      lon: s.stop_lon,
      distanceKm: 0,
      distanceM: 0,
      walkMinutes: 0,
      walkSec: 0
    }))
  };
}

function lookupStopsByNorm(db, norm) {
  const exact = db
    .prepare('SELECT stop_id, stop_name, norm_name, stop_lat, stop_lon FROM stops WHERE norm_name = ?')
    .all(norm);
  if (exact.length > 0) return exact;

  const prefix = db
    .prepare('SELECT stop_id, stop_name, norm_name, stop_lat, stop_lon FROM stops WHERE norm_name LIKE ? LIMIT 20')
    .all(`${norm}%`);
  if (prefix.length > 0) {
    const firstNorm = prefix[0].norm_name;
    return db
      .prepare('SELECT stop_id, stop_name, norm_name, stop_lat, stop_lon FROM stops WHERE norm_name = ?')
      .all(firstNorm);
  }
  return [];
}

function lookupRcByNorm(db, norm) {
  const exact = db
    .prepare('SELECT * FROM rc_addresses WHERE norm_label = ? LIMIT 1')
    .get(norm);
  if (exact) return exact;

  return db
    .prepare('SELECT * FROM rc_addresses WHERE norm_label LIKE ? ORDER BY length(norm_label) ASC LIMIT 1')
    .get(`${norm}%`);
}

function resolvePlainPlaceByNorm(db, norm, walkRadiusM) {
  const exactStop = db
    .prepare('SELECT stop_id, stop_name, norm_name, stop_lat, stop_lon FROM stops WHERE norm_name = ?')
    .all(norm);
  if (exactStop.length > 0) return attachNearbyWalkableStops(db, buildPlaceFromStopGroup(exactStop), { walkRadiusM });

  const exactRc = db.prepare('SELECT * FROM rc_addresses WHERE norm_label = ? LIMIT 1').get(norm);
  if (exactRc) return buildPlaceFromRc(db, exactRc, { walkRadiusM });

  const prefixStops = lookupStopsByNorm(db, norm);
  if (prefixStops.length > 0) return attachNearbyWalkableStops(db, buildPlaceFromStopGroup(prefixStops), { walkRadiusM });

  const prefixRc = lookupRcByNorm(db, norm);
  if (prefixRc) return buildPlaceFromRc(db, prefixRc, { walkRadiusM });

  return null;
}

/**
 * Resolve a place query or object ('stop:<id>', 'rc:<id>', plain text, or { stopId/rcId/query })
 * across GTFS stops (grouped across directions by norm_name) and RC addresses.
 */
export function resolvePlace(db, queryOrObj, opts = {}) {
  if (!queryOrObj) return null;
  const walkRadiusM = normalizeWalkRadiusM(opts.walkRadiusM);

  if (typeof queryOrObj === 'object') {
    if (queryOrObj.stopId || (queryOrObj.type === 'stop' && queryOrObj.id)) {
      return resolvePlace(db, `stop:${queryOrObj.stopId || queryOrObj.id}`, opts);
    }
    if (queryOrObj.rcId || (queryOrObj.type === 'rc' && queryOrObj.id)) {
      return resolvePlace(db, `rc:${queryOrObj.rcId || queryOrObj.id}`, opts);
    }
    if (Number.isFinite(Number(queryOrObj.lat)) && Number.isFinite(Number(queryOrObj.lon))) {
      return buildPlaceFromCoords(
        db,
        {
          id: queryOrObj.id,
          kind: queryOrObj.kind || 'poi',
          label: queryOrObj.label || queryOrObj.name,
          lat: Number(queryOrObj.lat),
          lon: Number(queryOrObj.lon),
          municipality: queryOrObj.municipality
        },
        opts
      );
    }
    if (typeof queryOrObj.query === 'string') {
      return resolvePlace(db, queryOrObj.query, opts);
    }
    if (typeof queryOrObj.name === 'string') {
      return resolvePlace(db, queryOrObj.name, opts);
    }
    return null;
  }

  const raw = String(queryOrObj).trim();
  if (!raw) return null;

  if (raw.startsWith('coord:') || raw.startsWith('poi:')) {
    const match = /^(?:coord|poi):(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:\|(.*))?$/.exec(raw);
    if (!match) return null;
    const lat = Number(match[1]);
    const lon = Number(match[2]);
    if (!isWithinVilniusBbox(lat, lon)) return null;
    const cleanLabel = String(match[3] || '')
      .replace(/[\u0000-\u001F\u007F]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    return buildPlaceFromCoords(
      db,
      {
        id: buildCoordPlaceId(lat, lon, cleanLabel || `${lat.toFixed(5)}, ${lon.toFixed(5)}`),
        kind: 'poi',
        label: cleanLabel || `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
        lat,
        lon
      },
      opts
    );
  }

  if (raw.startsWith('jar:')) {
    const jaKodas = raw.slice(4).trim();
    if (!/^\d{6,12}$/.test(jaKodas)) return null;
    try {
      const row = db.prepare('SELECT * FROM jar_entities WHERE ja_kodas = ?').get(jaKodas);
      if (row && Number.isFinite(row.lat) && Number.isFinite(row.lon)) {
        return buildPlaceFromCoords(
          db,
          {
            id: `jar:${row.ja_kodas}`,
            jaKodas: row.ja_kodas,
            kind: 'business',
            label: `${row.name} — ${row.address}`,
            normName: row.norm_name,
            municipality: row.municipality,
            lat: row.lat,
            lon: row.lon,
            nearestStopId: row.nearest_stop_id
          },
          opts
        );
      }
    } catch {
      return null;
    }
    return null;
  }

  if (raw.startsWith('stop:')) {
    const stopId = raw.slice(5).trim();
    const row = db
      .prepare('SELECT stop_id, stop_name, norm_name, stop_lat, stop_lon FROM stops WHERE stop_id = ?')
      .get(stopId);
    if (!row) return null;
    const grouped = db
      .prepare('SELECT stop_id, stop_name, norm_name, stop_lat, stop_lon FROM stops WHERE norm_name = ?')
      .all(row.norm_name);
    const orderedGroup = grouped.length > 0 ? [row, ...grouped.filter((g) => g.stop_id !== row.stop_id)] : [row];
    return attachNearbyWalkableStops(
      db,
      buildPlaceFromStopGroup(orderedGroup, row),
      { walkRadiusM, anchorStopId: row.stop_id }
    );
  }

  if (raw === 'hub:vilnius') {
    const hub = resolveVilniusCityHub(db);
    if (hub) return hub;
  }

  if (raw.startsWith('rc:')) {
    const rcId = raw.slice(3).trim();
    const row = db.prepare('SELECT * FROM rc_addresses WHERE rc_id = ?').get(rcId);
    return row ? buildPlaceFromRc(db, row, { walkRadiusM }) : null;
  }

  const norm = normalizeText(raw);
  if (!norm) return null;

  // Prefer exact stop match, then Vilnius city multi-hub anchor, then exact RC, then prefix
  const exactStop = db
    .prepare('SELECT stop_id, stop_name, norm_name, stop_lat, stop_lon FROM stops WHERE norm_name = ?')
    .all(norm);
  if (exactStop.length > 0) return attachNearbyWalkableStops(db, buildPlaceFromStopGroup(exactStop), { walkRadiusM });

  if (isVilniusCityQuery(raw, norm)) {
    const hub = resolveVilniusCityHub(db);
    if (hub) return hub;
  }

  const primaryHit = resolvePlainPlaceByNorm(db, norm, walkRadiusM);
  if (primaryHit) return primaryHit;

  for (const variant of expandLithuanianQueryVariants(norm)) {
    const variantHit = resolvePlainPlaceByNorm(db, variant, walkRadiusM);
    if (variantHit) return variantHit;
  }

  const subStop = db
    .prepare('SELECT stop_id, stop_name, norm_name, stop_lat, stop_lon FROM stops WHERE norm_name LIKE ? LIMIT 1')
    .get(`%${norm}%`);
  if (subStop) {
    const grouped = db
      .prepare('SELECT stop_id, stop_name, norm_name, stop_lat, stop_lon FROM stops WHERE norm_name = ?')
      .all(subStop.norm_name);
    return attachNearbyWalkableStops(db, buildPlaceFromStopGroup(grouped.length > 0 ? grouped : [subStop]), { walkRadiusM });
  }

  const subRc = db
    .prepare('SELECT * FROM rc_addresses WHERE norm_label LIKE ? ORDER BY length(norm_label) ASC LIMIT 1')
    .get(`%${norm}%`);
  return subRc ? buildPlaceFromRc(db, subRc, { walkRadiusM }) : null;
}

/**
 * Compute active GTFS service_id list for a given date (YYYY-MM-DD or YYYYMMDD),
 * combining calendar weekday/date-range rules and calendar_dates exceptions.
 */
export function activeServiceIdsForDate(db, dateStr) {
  const { yyyymmdd, yyyyMmDd, weekdayCol } = parseDateParts(dateStr);
  const active = new Set();

  const baseRows = db
    .prepare(`
      SELECT service_id
      FROM calendar
      WHERE ${weekdayCol} = 1
        AND REPLACE(start_date, '-', '') <= ?
        AND REPLACE(end_date, '-', '') >= ?
    `)
    .all(yyyymmdd, yyyymmdd);

  for (const row of baseRows) {
    active.add(row.service_id);
  }

  const exceptions = db
    .prepare('SELECT service_id, exception_type FROM calendar_dates WHERE date IN (?, ?)')
    .all(yyyymmdd, yyyyMmDd);

  for (const ex of exceptions) {
    if (ex.exception_type === 1) {
      active.add(ex.service_id);
    } else if (ex.exception_type === 2) {
      active.delete(ex.service_id);
    }
  }

  return Array.from(active);
}

function loadStopsIndex(db) {
  const rows = db.prepare('SELECT stop_id, stop_name, norm_name, stop_lat, stop_lon FROM stops').all();
  const byId = new Map();
  const byNorm = new Map();
  for (const s of rows) {
    byId.set(s.stop_id, s);
    if (!byNorm.has(s.norm_name)) byNorm.set(s.norm_name, []);
    byNorm.get(s.norm_name).push(s);
  }
  return { rows, byId, byNorm };
}

function getTransferPartners(stop, stopsIndex) {
  const partners = [];
  const seen = new Set();

  const sameName = stopsIndex.byNorm.get(stop.norm_name) || [];
  for (const s of sameName) {
    seen.add(s.stop_id);
    const distKm = s.stop_id === stop.stop_id ? 0 : haversineKm(stop.stop_lat, stop.stop_lon, s.stop_lat, s.stop_lon);
    partners.push({
      stop: s,
      distKm,
      walkSec: s.stop_id === stop.stop_id ? 0 : calcWalkMinutes(distKm, false) * 60
    });
  }

  for (const s of stopsIndex.rows) {
    if (seen.has(s.stop_id)) continue;
    if (Math.abs(s.stop_lat - stop.stop_lat) > 0.004 || Math.abs(s.stop_lon - stop.stop_lon) > 0.007) {
      continue;
    }
    const distKm = haversineKm(stop.stop_lat, stop.stop_lon, s.stop_lat, s.stop_lon);
    if (distKm <= MAX_TRANSFER_WALK_KM) {
      seen.add(s.stop_id);
      partners.push({
        stop: s,
        distKm,
        walkSec: calcWalkMinutes(distKm, false) * 60
      });
    }
  }
  return partners;
}

function buildPlaceholders(arr) {
  return arr.map(() => '?').join(',');
}

function findDirectSegmentCandidates(db, fromPlace, toPlace, activeServices, targetSec, mode, maxCandidates = 20) {
  if (fromPlace.boardingStops.length === 0 || toPlace.boardingStops.length === 0) return [];
  const fromMap = new Map(fromPlace.boardingStops.map((s) => [s.stopId, s]));
  const toMap = new Map(toPlace.boardingStops.map((s) => [s.stopId, s]));
  const fromIds = Array.from(fromMap.keys());
  const toIds = Array.from(toMap.keys());

  const minWalkStart = Math.min(...fromPlace.boardingStops.map((s) => s.walkSec));
  const minWalkEnd = Math.min(...toPlace.boardingStops.map((s) => s.walkSec));

  const timeFilter =
    mode === 'depart_at'
      ? 'AND a.departure_sec >= ?'
      : 'AND b.arrival_sec <= ?';
  const timeBound =
    mode === 'depart_at'
      ? targetSec + minWalkStart
      : targetSec - minWalkEnd;
  const orderClause =
    mode === 'depart_at'
      ? 'ORDER BY b.arrival_sec ASC, a.departure_sec DESC'
      : 'ORDER BY b.arrival_sec DESC, a.departure_sec DESC';

  const sql = `
    SELECT
      t.trip_id, t.route_id, t.service_id, t.trip_headsign, t.direction_id, t.shape_id,
      r.agency_id, r.route_type, r.route_short_name, r.route_long_name, r.route_color, r.route_text_color, r.corridor_slug,
      a.stop_id AS from_stop_id, a.stop_sequence AS from_seq, a.departure_sec,
      b.stop_id AS to_stop_id, b.stop_sequence AS to_seq, b.arrival_sec
    FROM stop_times a
    JOIN stop_times b ON a.trip_id = b.trip_id AND a.stop_sequence < b.stop_sequence
    JOIN trips t ON t.trip_id = a.trip_id
    JOIN routes r ON r.route_id = t.route_id
    WHERE a.stop_id IN (${buildPlaceholders(fromIds)})
      AND b.stop_id IN (${buildPlaceholders(toIds)})
      AND t.service_id IN (${buildPlaceholders(activeServices)})
      AND COALESCE(a.pickup_type, 0) != 1
      AND COALESCE(b.drop_off_type, 0) != 1
      ${timeFilter}
    ${orderClause}
    LIMIT ?
  `;

  const sqlLimit = Math.max(maxCandidates * 16, 200);
  const rows = db.prepare(sql).all(...fromIds, ...toIds, ...activeServices, timeBound, sqlLimit);
  const bestByTrip = new Map();

  for (const row of rows) {
    const startWalk = fromMap.get(row.from_stop_id);
    const endWalk = toMap.get(row.to_stop_id);
    if (!startWalk || !endWalk) continue;

    const itineraryStartSec = row.departure_sec - startWalk.walkSec;
    const itineraryEndSec = row.arrival_sec + endWalk.walkSec;

    if (mode === 'depart_at' && itineraryStartSec < targetSec) continue;
    if (mode === 'arrive_by' && itineraryEndSec > targetSec) continue;

    const cand = {
      transfers: 0,
      startSec: itineraryStartSec,
      endSec: itineraryEndSec,
      startWalk,
      endWalk,
      transitLegs: [row],
      transferInfo: null
    };
    const prev = bestByTrip.get(row.trip_id);
    if (!prev) {
      bestByTrip.set(row.trip_id, cand);
      continue;
    }
    const candBetter =
      mode === 'depart_at'
        ? cand.endSec < prev.endSec ||
          (cand.endSec === prev.endSec &&
            (cand.startWalk.distanceM + cand.endWalk.distanceM < prev.startWalk.distanceM + prev.endWalk.distanceM ||
              (cand.startWalk.distanceM + cand.endWalk.distanceM === prev.startWalk.distanceM + prev.endWalk.distanceM &&
                cand.startSec > prev.startSec)))
        : cand.startSec > prev.startSec ||
          (cand.startSec === prev.startSec &&
            (cand.startWalk.distanceM + cand.endWalk.distanceM < prev.startWalk.distanceM + prev.endWalk.distanceM ||
              (cand.startWalk.distanceM + cand.endWalk.distanceM === prev.startWalk.distanceM + prev.endWalk.distanceM &&
                cand.endSec < prev.endSec)));
    if (candBetter) bestByTrip.set(row.trip_id, cand);
  }

  return Array.from(bestByTrip.values());
}

function countWindowStopTimes(db, stopIds, activeServices, minSec, maxSec, col) {
  const row = db
    .prepare(`
      SELECT COUNT(*) AS cnt
      FROM stop_times st
      JOIN trips t ON t.trip_id = st.trip_id
      WHERE st.stop_id IN (${buildPlaceholders(stopIds)})
        AND t.service_id IN (${buildPlaceholders(activeServices)})
        AND st.${col} BETWEEN ? AND ?
    `)
    .get(...stopIds, ...activeServices, minSec, maxSec);
  return row ? row.cnt : 0;
}

function isIntermodalSegment(seg) {
  return seg.transitLegs.some((l) => l.agency_id === CITY_CONNECTOR_AGENCY_ID);
}

function findOneTransferSegmentCandidates(
  db,
  fromPlace,
  toPlace,
  activeServices,
  targetSec,
  mode,
  stopsIndex,
  maxCandidates = 15
) {
  if (fromPlace.boardingStops.length === 0 || toPlace.boardingStops.length === 0) return [];
  const fromMap = new Map(fromPlace.boardingStops.map((s) => [s.stopId, s]));
  const toMap = new Map(toPlace.boardingStops.map((s) => [s.stopId, s]));
  const fromIds = Array.from(fromMap.keys());
  const toIds = Array.from(toMap.keys());

  const fromNorms = new Set(fromPlace.boardingStops.map((s) => s.normName));
  const toNorms = new Set(toPlace.boardingStops.map((s) => s.normName));

  const minWalkStart = Math.min(...fromPlace.boardingStops.map((s) => s.walkSec));
  const minWalkEnd = Math.min(...toPlace.boardingStops.map((s) => s.walkSec));
  const minSec = mode === 'arrive_by' ? Math.max(0, targetSec - 6 * 3600) : targetSec + minWalkStart;
  const maxSec = mode === 'arrive_by' ? targetSec - minWalkEnd : targetSec + minWalkStart + 8 * 3600;
  if (minSec > maxSec) return [];

  const fromCount = countWindowStopTimes(db, fromIds, activeServices, minSec, maxSec, 'departure_sec');
  const toCount = countWindowStopTimes(db, toIds, activeServices, minSec, maxSec, 'arrival_sec');
  if (fromCount === 0 || toCount === 0) return [];

  const orderDir = mode === 'arrive_by' ? 'DESC' : 'ASC';
  const results = [];

  if (fromCount <= toCount) {
    // Expand sparse/smaller origin side first, then batch-join destination side
    const maxDep1 = Math.max(minSec, maxSec - MIN_TRANSFER_SEC);
    const seedLeg1 = db
      .prepare(`
        SELECT t.trip_id, t.route_id, t.service_id, t.trip_headsign, t.direction_id, t.shape_id,
               r.agency_id, r.route_type, r.route_short_name, r.route_long_name, r.route_color, r.route_text_color, r.corridor_slug,
               a.stop_id AS from_stop_id, a.stop_sequence AS from_seq, a.departure_sec
        FROM stop_times a
        JOIN trips t ON t.trip_id = a.trip_id
        JOIN routes r ON r.route_id = t.route_id
        WHERE a.stop_id IN (${buildPlaceholders(fromIds)})
          AND t.service_id IN (${buildPlaceholders(activeServices)})
          AND a.departure_sec BETWEEN ? AND ?
          AND COALESCE(a.pickup_type, 0) != 1
        ORDER BY a.departure_sec ${orderDir}
        LIMIT 180
      `)
      .all(...fromIds, ...activeServices, minSec, maxDep1);

    if (seedLeg1.length === 0) return [];

    const seedByTrip = new Map();
    const tripIds = [];
    for (const s of seedLeg1) {
      const startWalk = fromMap.get(s.from_stop_id);
      if (!startWalk) continue;
      if (mode === 'depart_at' && s.departure_sec - startWalk.walkSec < targetSec) continue;
      if (!seedByTrip.has(s.trip_id)) {
        seedByTrip.set(s.trip_id, []);
        tripIds.push(s.trip_id);
      }
      seedByTrip.get(s.trip_id).push(s);
    }
    if (tripIds.length === 0) return [];

    const downstreamX = db
      .prepare(`
        SELECT x.trip_id, x.stop_id AS to_stop_id, x.stop_sequence AS to_seq, x.arrival_sec
        FROM stop_times x
        WHERE x.trip_id IN (${buildPlaceholders(tripIds)})
          AND x.arrival_sec <= ?
          AND COALESCE(x.drop_off_type, 0) != 1
      `)
      .all(...tripIds, maxSec - MIN_TRANSFER_SEC);

    const partnerMap = new Map();
    let globalMinDep2 = Infinity;
    let globalMaxDep2 = -Infinity;

    for (const x of downstreamX) {
      const xStop = stopsIndex.byId.get(x.to_stop_id);
      if (!xStop || fromNorms.has(xStop.norm_name) || toNorms.has(xStop.norm_name)) continue;
      const seeds = seedByTrip.get(x.trip_id);
      if (!seeds) continue;

      const partners = getTransferPartners(xStop, stopsIndex);
      if (partners.length === 0) continue;

      for (const seed of seeds) {
        if (x.to_seq <= seed.from_seq) continue;
        const l1 = { ...seed, to_stop_id: x.to_stop_id, to_seq: x.to_seq, arrival_sec: x.arrival_sec };
        for (const p of partners) {
          const minDep2 = l1.arrival_sec + Math.max(MIN_TRANSFER_SEC, p.walkSec);
          const maxDep2 = Math.min(l1.arrival_sec + MAX_TRANSFER_SEC, mode === 'arrive_by' ? maxSec - 30 : Infinity);
          if (minDep2 > maxDep2) continue;
          if (!partnerMap.has(p.stop.stop_id)) partnerMap.set(p.stop.stop_id, []);
          partnerMap.get(p.stop.stop_id).push({ l1, xStop, partner: p, minDep2, maxDep2 });
          if (minDep2 < globalMinDep2) globalMinDep2 = minDep2;
          if (maxDep2 > globalMaxDep2) globalMaxDep2 = maxDep2;
        }
      }
    }

    const candidateYIds = Array.from(partnerMap.keys());
    if (candidateYIds.length === 0) return [];

    const arrCeiling = mode === 'arrive_by' ? maxSec : globalMaxDep2 + 3 * 3600;
    const chunkSize = 400;
    const leg2StmtCache = [];
    for (let k = 0; k < candidateYIds.length; k += chunkSize) {
      const chunk = candidateYIds.slice(k, k + chunkSize);
      const rows = db
        .prepare(`
          SELECT
            t.trip_id, t.route_id, t.service_id, t.trip_headsign, t.direction_id, t.shape_id,
            r.agency_id, r.route_type, r.route_short_name, r.route_long_name, r.route_color, r.route_text_color, r.corridor_slug,
            y.stop_id AS from_stop_id, y.stop_sequence AS from_seq, y.departure_sec,
            b.stop_id AS to_stop_id, b.stop_sequence AS to_seq, b.arrival_sec
          FROM stop_times y
          JOIN stop_times b ON b.trip_id = y.trip_id AND b.stop_sequence > y.stop_sequence
          JOIN trips t ON t.trip_id = y.trip_id
          JOIN routes r ON r.route_id = t.route_id
          WHERE y.stop_id IN (${buildPlaceholders(chunk)})
            AND b.stop_id IN (${buildPlaceholders(toIds)})
            AND t.service_id IN (${buildPlaceholders(activeServices)})
            AND y.departure_sec BETWEEN ? AND ?
            AND b.arrival_sec <= ?
            AND COALESCE(y.pickup_type, 0) != 1
            AND COALESCE(b.drop_off_type, 0) != 1
          ORDER BY b.arrival_sec ${orderDir}, y.departure_sec ${orderDir}
          LIMIT 2000
        `)
        .all(...chunk, ...toIds, ...activeServices, globalMinDep2, globalMaxDep2, arrCeiling);
      leg2StmtCache.push(...rows);
    }

    for (const l2 of leg2StmtCache) {
      const endWalk = toMap.get(l2.to_stop_id);
      if (!endWalk) continue;
      if (mode === 'arrive_by' && l2.arrival_sec + endWalk.walkSec > targetSec) continue;
      const matches = partnerMap.get(l2.from_stop_id);
      if (!matches) continue;

      for (const m of matches) {
        if (l2.trip_id === m.l1.trip_id) continue;
        if (l2.departure_sec < m.minDep2 || l2.departure_sec > m.maxDep2) continue;
        const startWalk = fromMap.get(m.l1.from_stop_id);
        if (!startWalk) continue;
        results.push({
          transfers: 1,
          startSec: m.l1.departure_sec - startWalk.walkSec,
          endSec: l2.arrival_sec + endWalk.walkSec,
          startWalk,
          endWalk,
          transitLegs: [m.l1, l2],
          transferInfo: {
            fromStop: m.xStop,
            toStop: m.partner.stop,
            waitSec: l2.departure_sec - m.l1.arrival_sec,
            walkSec: m.partner.walkSec,
            distanceM: Math.round(m.partner.distKm * 1000)
          }
        });
      }
    }
  } else {
    // Destination side is smaller: expand destination arrivals first, then batch-join origin legs
    const minArr2 = minSec + MIN_TRANSFER_SEC;
    const seedLeg2 = db
      .prepare(`
        SELECT t.trip_id, t.route_id, t.service_id, t.trip_headsign, t.direction_id, t.shape_id,
               r.agency_id, r.route_type, r.route_short_name, r.route_long_name, r.route_color, r.route_text_color, r.corridor_slug,
               b.stop_id AS to_stop_id, b.stop_sequence AS to_seq, b.arrival_sec
        FROM stop_times b
        JOIN trips t ON t.trip_id = b.trip_id
        JOIN routes r ON r.route_id = t.route_id
        WHERE b.stop_id IN (${buildPlaceholders(toIds)})
          AND t.service_id IN (${buildPlaceholders(activeServices)})
          AND b.arrival_sec BETWEEN ? AND ?
          AND COALESCE(b.drop_off_type, 0) != 1
        ORDER BY b.arrival_sec ${orderDir}
        LIMIT 180
      `)
      .all(...toIds, ...activeServices, minArr2, maxSec);

    if (seedLeg2.length === 0) return [];

    const seedByTrip = new Map();
    const tripIds = [];
    for (const s of seedLeg2) {
      const endWalk = toMap.get(s.to_stop_id);
      if (!endWalk) continue;
      if (mode === 'arrive_by' && s.arrival_sec + endWalk.walkSec > targetSec) continue;
      if (!seedByTrip.has(s.trip_id)) {
        seedByTrip.set(s.trip_id, []);
        tripIds.push(s.trip_id);
      }
      seedByTrip.get(s.trip_id).push(s);
    }
    if (tripIds.length === 0) return [];

    const upstreamY = db
      .prepare(`
        SELECT y.trip_id, y.stop_id AS from_stop_id, y.stop_sequence AS from_seq, y.departure_sec
        FROM stop_times y
        WHERE y.trip_id IN (${buildPlaceholders(tripIds)})
          AND y.departure_sec >= ?
          AND COALESCE(y.pickup_type, 0) != 1
      `)
      .all(...tripIds, minSec + MIN_TRANSFER_SEC);

    const partnerMap = new Map();
    let globalMinArr1 = Infinity;
    let globalMaxArr1 = -Infinity;

    for (const y of upstreamY) {
      const yStop = stopsIndex.byId.get(y.from_stop_id);
      if (!yStop || fromNorms.has(yStop.norm_name) || toNorms.has(yStop.norm_name)) continue;
      const seeds = seedByTrip.get(y.trip_id);
      if (!seeds) continue;

      const partners = getTransferPartners(yStop, stopsIndex);
      if (partners.length === 0) continue;

      for (const seed of seeds) {
        if (y.from_seq >= seed.to_seq) continue;
        const l2 = { ...seed, from_stop_id: y.from_stop_id, from_seq: y.from_seq, departure_sec: y.departure_sec };
        for (const p of partners) {
          const minArr1 = Math.max(minSec, l2.departure_sec - MAX_TRANSFER_SEC);
          const maxArr1 = l2.departure_sec - Math.max(MIN_TRANSFER_SEC, p.walkSec);
          if (minArr1 > maxArr1) continue;
          if (!partnerMap.has(p.stop.stop_id)) partnerMap.set(p.stop.stop_id, []);
          partnerMap.get(p.stop.stop_id).push({ l2, yStop, partner: p, minArr1, maxArr1 });
          if (minArr1 < globalMinArr1) globalMinArr1 = minArr1;
          if (maxArr1 > globalMaxArr1) globalMaxArr1 = maxArr1;
        }
      }
    }

    const candidateXIds = Array.from(partnerMap.keys());
    if (candidateXIds.length === 0) return [];

    const chunkSize = 400;
    const leg1Rows = [];
    for (let k = 0; k < candidateXIds.length; k += chunkSize) {
      const chunk = candidateXIds.slice(k, k + chunkSize);
      const rows = db
        .prepare(`
          SELECT
            t.trip_id, t.route_id, t.service_id, t.trip_headsign, t.direction_id, t.shape_id,
            r.agency_id, r.route_type, r.route_short_name, r.route_long_name, r.route_color, r.route_text_color, r.corridor_slug,
            a.stop_id AS from_stop_id, a.stop_sequence AS from_seq, a.departure_sec,
            x.stop_id AS to_stop_id, x.stop_sequence AS to_seq, x.arrival_sec
          FROM stop_times a
          JOIN stop_times x ON x.trip_id = a.trip_id AND x.stop_sequence > a.stop_sequence
          JOIN trips t ON t.trip_id = a.trip_id
          JOIN routes r ON r.route_id = t.route_id
          WHERE a.stop_id IN (${buildPlaceholders(fromIds)})
            AND x.stop_id IN (${buildPlaceholders(chunk)})
            AND t.service_id IN (${buildPlaceholders(activeServices)})
            AND a.departure_sec >= ?
            AND x.arrival_sec BETWEEN ? AND ?
            AND COALESCE(a.pickup_type, 0) != 1
            AND COALESCE(x.drop_off_type, 0) != 1
          ORDER BY a.departure_sec ${orderDir}
          LIMIT 2000
        `)
        .all(...fromIds, ...chunk, ...activeServices, minSec, globalMinArr1, globalMaxArr1);
      leg1Rows.push(...rows);
    }

    for (const l1 of leg1Rows) {
      const startWalk = fromMap.get(l1.from_stop_id);
      if (!startWalk) continue;
      if (mode === 'depart_at' && l1.departure_sec - startWalk.walkSec < targetSec) continue;
      const matches = partnerMap.get(l1.to_stop_id);
      if (!matches) continue;

      for (const m of matches) {
        if (l1.trip_id === m.l2.trip_id) continue;
        if (l1.arrival_sec < m.minArr1 || l1.arrival_sec > m.maxArr1) continue;
        const endWalk = toMap.get(m.l2.to_stop_id);
        if (!endWalk) continue;
        results.push({
          transfers: 1,
          startSec: l1.departure_sec - startWalk.walkSec,
          endSec: m.l2.arrival_sec + endWalk.walkSec,
          startWalk,
          endWalk,
          transitLegs: [l1, m.l2],
          transferInfo: {
            fromStop: m.partner.stop,
            toStop: m.yStop,
            waitSec: m.l2.departure_sec - l1.arrival_sec,
            walkSec: m.partner.walkSec,
            distanceM: Math.round(m.partner.distKm * 1000)
          }
        });
      }
    }
  }

  return sortAndDedupeSegmentCandidates(results, mode, maxCandidates * 3, stopsIndex);
}

function baseRouteKey(shortName) {
  return String(shortName || '')
    .replace(/-\d+$/, '')
    .trim()
    .toUpperCase();
}

function hasVariantSuffix(shortName) {
  return /-\d+$/.test(String(shortName || '').trim());
}

function describeSegmentCandidate(seg, stopsIndex) {
  const firstLeg = seg.transitLegs[0];
  const lastLeg = seg.transitLegs[seg.transitLegs.length - 1];
  const fStop = stopsIndex?.byId?.get(firstLeg?.from_stop_id);
  const lStop = stopsIndex?.byId?.get(lastLeg?.to_stop_id);
  const startWalkM = seg.startWalk?.distanceM || 0;
  const endWalkM = seg.endWalk?.distanceM || 0;
  const xferWalkM = seg.transferInfo?.distanceM || 0;
  const totalWalkM = startWalkM + endWalkM + xferWalkM;
  const xferSameStop = seg.transferInfo
    ? seg.transferInfo.fromStop?.norm_name === seg.transferInfo.toStop?.norm_name
    : true;
  return {
    raw: seg,
    transfers: seg.transfers || 0,
    startSec: seg.startSec,
    endSec: seg.endSec,
    startWalkM,
    startWalkSec: seg.startWalk?.walkSec || 0,
    endWalkSec: seg.endWalk?.walkSec || 0,
    totalWalkM,
    xferSameStop,
    waitSec: seg.transferInfo?.waitSec || 0,
    intermodal: isIntermodalSegment(seg),
    tripKey: seg.transitLegs.map((l) => l.trip_id).join('>'),
    firstTripId: firstLeg?.trip_id || '',
    secondRouteKey: seg.transitLegs[1] ? baseRouteKey(seg.transitLegs[1].route_short_name) : '',
    baseRoutes: seg.transitLegs.map((l) => baseRouteKey(l.route_short_name)).join('>'),
    hasSuffixScore: seg.transitLegs.reduce((acc, l) => acc + (hasVariantSuffix(l.route_short_name) ? 1 : 0), 0),
    firstDepSec: firstLeg?.departure_sec ?? seg.startSec,
    lastArrSec: lastLeg?.arrival_sec ?? seg.endSec,
    firstLat: seg.startWalk?.lat ?? fStop?.stop_lat ?? null,
    firstLon: seg.startWalk?.lon ?? fStop?.stop_lon ?? null,
    lastLat: seg.endWalk?.lat ?? lStop?.stop_lat ?? null,
    lastLon: seg.endWalk?.lon ?? lStop?.stop_lon ?? null,
  };
}

function describeItinerary(itin) {
  const busLegs = (itin.legs || []).filter((l) => l.mode === 'bus');
  const firstBus = busLegs[0];
  const lastBus = busLegs[busLegs.length - 1];
  const firstStop = firstBus?.stops?.[0];
  const lastStop = lastBus?.stops?.[lastBus.stops.length - 1];
  const walkLegs = (itin.legs || []).filter((l) => l.mode === 'walk' || l.mode === 'transfer');
  const totalWalkM = walkLegs.reduce((acc, l) => acc + Math.round((l.distanceKm || 0) * 1000), 0);
  const startWalkM = itin.boardingStopMeta?.distanceM || 0;
  return {
    raw: itin,
    transfers: itin.transfers || 0,
    startSec: itin.departureSec,
    endSec: itin.arrivalSec,
    startWalkM,
    startWalkSec: (itin.boardingStopMeta?.walkMinutes || 0) * 60,
    endWalkSec: 0,
    totalWalkM,
    xferSameStop: true,
    waitSec: 0,
    intermodal: Boolean(itin.includesCityConnector),
    tripKey: busLegs.map((l) => l.tripId).join('>'),
    firstTripId: firstBus?.tripId || '',
    secondRouteKey: busLegs[1] ? baseRouteKey(busLegs[1].routeShortName) : '',
    baseRoutes: busLegs.map((l) => baseRouteKey(l.routeShortName)).join('>'),
    hasSuffixScore: busLegs.reduce((acc, l) => acc + (hasVariantSuffix(l.routeShortName) ? 1 : 0), 0),
    firstDepSec: firstBus?.departureSec ?? itin.departureSec,
    lastArrSec: lastBus?.arrivalSec ?? itin.arrivalSec,
    firstLat: itin.boardingStopMeta?.lat ?? firstStop?.lat ?? null,
    firstLon: itin.boardingStopMeta?.lon ?? firstStop?.lon ?? null,
    lastLat: itin.alightingStopMeta?.lat ?? lastStop?.lat ?? null,
    lastLon: itin.alightingStopMeta?.lon ?? lastStop?.lon ?? null,
  };
}

function computeDescCost(d, mode) {
  const anchor = mode === 'depart_at' ? d.endSec : -d.startSec;
  const xferPen = d.transfers * TRANSFER_RANK_PENALTY_SEC;
  const interPen = d.intermodal ? INTERMODAL_RANK_PENALTY_SEC : 0;
  const walkPen = Math.round(d.totalWalkM * 0.45);
  return anchor + xferPen + interPen + walkPen;
}

function isBetterSameTripCandidate(cand, prev, mode) {
  if (mode === 'depart_at' && cand.endSec !== prev.endSec) return cand.endSec < prev.endSec;
  if (mode === 'arrive_by' && cand.startSec !== prev.startSec) return cand.startSec > prev.startSec;
  if (cand.totalWalkM !== prev.totalWalkM) return cand.totalWalkM < prev.totalWalkM;
  if (cand.xferSameStop !== prev.xferSameStop) return cand.xferSameStop;
  const idealWait = 7 * 60;
  return Math.abs(cand.waitSec - idealWait) < Math.abs(prev.waitSec - idealWait);
}

function isMirrorPair(a, b) {
  if (a.transfers !== b.transfers || a.baseRoutes !== b.baseRoutes) return false;
  if (Math.abs(a.firstDepSec - b.firstDepSec) > MIRROR_TIME_TOLERANCE_SEC) return false;
  if (Math.abs(a.lastArrSec - b.lastArrSec) > MIRROR_TIME_TOLERANCE_SEC) return false;
  if (a.firstLat == null || b.firstLat == null || a.lastLat == null || b.lastLat == null) return false;
  return (
    haversineKm(a.firstLat, a.firstLon, b.firstLat, b.firstLon) <= MIRROR_ROUTE_DIST_KM &&
    haversineKm(a.lastLat, a.lastLon, b.lastLat, b.lastLon) <= MIRROR_ROUTE_DIST_KM
  );
}

function isBetterMirrorRepresentative(cand, prev, mode) {
  if (cand.hasSuffixScore !== prev.hasSuffixScore) return cand.hasSuffixScore < prev.hasSuffixScore;
  if (cand.totalWalkM !== prev.totalWalkM) return cand.totalWalkM < prev.totalWalkM;
  return mode === 'depart_at' ? cand.endSec < prev.endSec : cand.startSec > prev.startSec;
}

function doesParetoDominate(a, b, aIdx, bIdx, mode) {
  if (a.transfers < b.transfers) {
    return a.startSec >= b.startSec - 120 && a.endSec <= b.endSec + MIN_TRANSFER_TIME_SAVING_SEC;
  }
  if (a.transfers > b.transfers) return false;
  if (a.startSec < b.startSec || a.endSec > b.endSec) return false;
  // Never let a >150m remote-stop departure prune a 0m door-step direct bus unless it actually arrives earlier
  if (a.transfers === 0 && b.transfers === 0 && a.startWalkM > 150 && b.startWalkM <= 150 && a.endSec >= b.endSec) {
    return false;
  }
  if (a.startSec > b.startSec || a.endSec < b.endSec) return true;
  if (a.totalWalkM !== b.totalWalkM) return a.totalWalkM < b.totalWalkM;
  const costA = computeDescCost(a, mode);
  const costB = computeDescCost(b, mode);
  if (costA !== costB) return costA < costB;
  return aIdx < bIdx;
}

function pruneAndRankDescriptors(descriptors, mode, limit) {
  if (descriptors.length === 0) return [];

  // 1. Collapse exact same-trip / same-(trip1,trip2) variants to the single best stop pair
  const bestByTrip = new Map();
  for (const d of descriptors) {
    const prev = bestByTrip.get(d.tripKey);
    if (!prev || isBetterSameTripCandidate(d, prev, mode)) {
      bestByTrip.set(d.tripKey, d);
    }
  }
  let pool = Array.from(bestByTrip.values());

  // 2. Prune irrational transfers off a direct trip and cap 1-transfer branching per origin trip
  const bestDirectByFirstTrip = new Map();
  for (const d of pool) {
    if (d.transfers === 0 && d.firstTripId) {
      const prev = bestDirectByFirstTrip.get(d.firstTripId);
      if (!prev || (mode === 'depart_at' ? d.endSec < prev.endSec : d.startSec > prev.startSec)) {
        bestDirectByFirstTrip.set(d.firstTripId, d);
      }
    }
  }
  pool = pool.filter((d) => {
    if (d.transfers > 0 && d.firstTripId) {
      const direct = bestDirectByFirstTrip.get(d.firstTripId);
      if (direct) {
        if (mode === 'depart_at' && direct.endSec <= d.endSec + MIN_TRANSFER_TIME_SAVING_SEC) return false;
        if (mode === 'arrive_by' && direct.startSec >= d.startSec - MIN_TRANSFER_TIME_SAVING_SEC) return false;
      }
    }
    return true;
  });

  // 3. Sort before mirror & Pareto pruning so best representatives come first
  pool.sort((a, b) => {
    const c = computeDescCost(a, mode) - computeDescCost(b, mode);
    if (c !== 0) return c;
    if (a.transfers !== b.transfers) return a.transfers - b.transfers;
    return mode === 'depart_at' ? b.startSec - a.startSec : a.endSec - b.endSec;
  });

  // 4. Collapse GTFS route-variant mirrors (e.g. 144 vs 144-2 at identical spot & time)
  const demirrored = [];
  for (const d of pool) {
    const matchIdx = demirrored.findIndex((k) => isMirrorPair(k, d));
    if (matchIdx < 0) {
      demirrored.push(d);
    } else if (isBetterMirrorRepresentative(d, demirrored[matchIdx], mode)) {
      demirrored[matchIdx] = d;
    }
  }

  // 5. General Pareto time-rationality pruning
  const rational = demirrored.filter(
    (b, bIdx) => !demirrored.some((a, aIdx) => aIdx !== bIdx && doesParetoDominate(a, b, aIdx, bIdx, mode))
  );

  // 6. Cap >2 transfer branches on the same firstTripId to at most 2 distinct second routes
  const kept = [];
  const xferRoutesByFirstTrip = new Map();
  for (const d of rational) {
    if (d.transfers > 0 && d.firstTripId) {
      let seenSecond = xferRoutesByFirstTrip.get(d.firstTripId);
      if (!seenSecond) {
        seenSecond = new Set();
        xferRoutesByFirstTrip.set(d.firstTripId, seenSecond);
      }
      if (!seenSecond.has(d.secondRouteKey) && seenSecond.size >= 2) continue;
      seenSecond.add(d.secondRouteKey);
    }
    kept.push(d.raw);
    if (kept.length >= limit) break;
  }

  return kept;
}

function sortAndDedupeSegmentCandidates(candidates, mode, limit = 12, stopsIndex = null) {
  const descriptors = candidates.map((c) => describeSegmentCandidate(c, stopsIndex));
  return pruneAndRankDescriptors(descriptors, mode, limit);
}

function findSegmentCandidates(db, fromPlace, toPlace, activeServices, targetSec, mode, stopsIndex, limit = 12) {
  const direct = findDirectSegmentCandidates(db, fromPlace, toPlace, activeServices, targetSec, mode, limit);
  const oneTransfer = findOneTransferSegmentCandidates(
    db,
    fromPlace,
    toPlace,
    activeServices,
    targetSec,
    mode,
    stopsIndex,
    limit
  );
  return sortAndDedupeSegmentCandidates([...direct, ...oneTransfer], mode, limit, stopsIndex);
}

function getTripStopSequence(db, tripId, fromSeq, toSeq) {
  return db
    .prepare(`
      SELECT st.stop_id, st.stop_sequence, st.arrival_sec, st.departure_sec,
             s.stop_name, s.norm_name, s.stop_lat, s.stop_lon
      FROM stop_times st
      JOIN stops s ON s.stop_id = st.stop_id
      WHERE st.trip_id = ?
        AND st.stop_sequence BETWEEN ? AND ?
      ORDER BY st.stop_sequence ASC
    `)
    .all(tripId, fromSeq, toSeq);
}

function parseShapeCoords(pointsJson) {
  try {
    const raw = JSON.parse(pointsJson);
    if (!Array.isArray(raw)) return [];
    return raw
      .map((pt) => {
        if (Array.isArray(pt) && pt.length >= 2) {
          const a = Number(pt[0]);
          const b = Number(pt[1]);
          if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
          // Auto-detect [lat, lon] vs [lon, lat] around Lithuania (~54N, ~25E)
          return Math.abs(a) > 40 && Math.abs(b) < 40 ? [b, a] : [a, b];
        }
        if (pt && typeof pt === 'object') {
          const lat = Number(pt.lat ?? pt.shape_pt_lat);
          const lon = Number(pt.lon ?? pt.shape_pt_lon);
          if (Number.isFinite(lat) && Number.isFinite(lon)) return [lon, lat];
        }
        return null;
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function closestCoordIdx(coords, targetLat, targetLon, startIdx = 0) {
  let bestIdx = Math.max(0, Math.min(startIdx, coords.length - 1));
  let bestDist = Infinity;
  for (let i = bestIdx; i < coords.length; i += 1) {
    const [lon, lat] = coords[i];
    const d = (lat - targetLat) ** 2 + (lon - targetLon) ** 2;
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function downsampleCoords(coords, maxPoints = MAX_SHAPE_POINTS) {
  if (coords.length <= maxPoints) return coords;
  const out = [coords[0]];
  const step = (coords.length - 1) / (maxPoints - 1);
  for (let i = 1; i < maxPoints - 1; i += 1) {
    out.push(coords[Math.round(i * step)]);
  }
  out.push(coords[coords.length - 1]);
  return out;
}

function buildLegShapeAndDistance(db, legRow, tripStops, shapeCache) {
  let stopSeqDistKm = 0;
  for (let i = 1; i < tripStops.length; i += 1) {
    stopSeqDistKm += haversineKm(
      tripStops[i - 1].stop_lat,
      tripStops[i - 1].stop_lon,
      tripStops[i].stop_lat,
      tripStops[i].stop_lon
    );
  }

  let coords = null;
  if (legRow.shape_id) {
    if (!shapeCache.has(legRow.shape_id)) {
      const row = db.prepare('SELECT points_json FROM shapes WHERE shape_id = ?').get(legRow.shape_id);
      shapeCache.set(legRow.shape_id, row ? parseShapeCoords(row.points_json) : null);
    }
    const rawCoords = shapeCache.get(legRow.shape_id);
    if (rawCoords && rawCoords.length >= 2 && tripStops.length >= 2) {
      const startStop = tripStops[0];
      const endStop = tripStops[tripStops.length - 1];
      const i0 = closestCoordIdx(rawCoords, startStop.stop_lat, startStop.stop_lon, 0);
      const i1 = closestCoordIdx(rawCoords, endStop.stop_lat, endStop.stop_lon, i0);
      if (i1 > i0) {
        coords = downsampleCoords(rawCoords.slice(i0, i1 + 1));
      }
    }
  }

  if (!coords || coords.length < 2) {
    coords = downsampleCoords(tripStops.map((s) => [s.stop_lon, s.stop_lat]));
  }

  const shapeGeoJson = {
    type: 'LineString',
    coordinates: coords
  };

  return {
    distanceKm: round2(stopSeqDistKm),
    shapeGeoJson
  };
}

function loadTariffRule(db) {
  const row = db
    .prepare('SELECT * FROM tariff_rules ORDER BY effective_from DESC LIMIT 1')
    .get();
  return row || DEFAULT_TARIFF_RULE;
}

function computeLegFare(distanceKm, rule, isCity = false) {
  const rawKmFare = round2(distanceKm * rule.rate_per_km_eur);
  const full = isCity ? round2(rule.city_flat_eur) : round2(Math.max(rule.min_suburban_eur, rawKmFare));
  const discount50 = round2(full * 0.5);
  const discount80 = round2(full * 0.2);
  const studentBase = !isCity && rule.student_no_min ? rawKmFare : full;
  const student = round2(studentBase * 0.5);

  return {
    tariffCode: rule.code,
    distanceKm: round2(distanceKm),
    rate_per_km_eur: rule.rate_per_km_eur,
    min_suburban_eur: rule.min_suburban_eur,
    city_flat_eur: rule.city_flat_eur,
    full,
    discount50,
    discount80,
    student
  };
}

function loadActiveAnnouncements(db, yyyyMmDd) {
  return db
    .prepare(`
      SELECT id, slug, published_at, title_lt, summary_lt, severity,
             affected_routes_json, affected_corridor, effective_from, effective_until,
             source_url, translations_json
      FROM announcements
      WHERE is_active = 1
        AND (effective_from IS NULL OR effective_from = '' OR effective_from <= ?)
        AND (effective_until IS NULL OR effective_until = '' OR effective_until >= ?)
      ORDER BY published_at DESC
    `)
    .all(yyyyMmDd, yyyyMmDd)
    .map((a) => {
      let affectedRoutes = [];
      let translations = {};
      try {
        affectedRoutes = JSON.parse(a.affected_routes_json || '[]');
      } catch {
        affectedRoutes = [];
      }
      try {
        translations = JSON.parse(a.translations_json || '{}');
      } catch {
        translations = {};
      }
      return {
        slug: a.slug,
        severity: a.severity,
        titleLt: a.title_lt,
        summaryLt: a.summary_lt,
        affectedRoutes: Array.isArray(affectedRoutes) ? affectedRoutes.map(String) : [],
        affectedCorridor: a.affected_corridor || null,
        effectiveFrom: a.effective_from || null,
        effectiveUntil: a.effective_until || null,
        sourceUrl: a.source_url || null,
        translations
      };
    });
}

function loadActiveOverrides(db, dayType) {
  return db
    .prepare(`
      SELECT id, route_short_name, stop_name_pattern, day_type, old_time_hm, new_time_hm,
             note_lt, note_translations_json, updated_at
      FROM timetable_overrides
      WHERE is_active = 1
        AND (day_type = 'all' OR day_type = ?)
    `)
    .all(dayType)
    .map((o) => {
      let noteTranslations = {};
      try {
        noteTranslations = JSON.parse(o.note_translations_json || '{}');
      } catch {
        noteTranslations = {};
      }
      return {
        id: o.id,
        routeShortName: o.route_short_name,
        stopNamePattern: o.stop_name_pattern || null,
        dayType: o.day_type,
        oldTimeHm: o.old_time_hm || null,
        newTimeHm: o.new_time_hm || null,
        noteLt: o.note_lt,
        noteTranslations,
        updatedAt: o.updated_at
      };
    });
}

function matchLegAnnouncements(legRow, activeAnnouncements) {
  return matchRouteAnnouncements(legRow, activeAnnouncements);
}

function matchLegOverrides(legRow, tripStops, activeOverrides) {
  const stopNamesNorm = tripStops.map((s) => s.norm_name);
  const depHm = formatSecToHm(legRow.departure_sec);
  return activeOverrides.filter((ov) => {
    if (ov.routeShortName !== legRow.route_short_name) return false;
    if (ov.stopNamePattern) {
      const patNorm = normalizeText(ov.stopNamePattern);
      if (patNorm && !stopNamesNorm.some((sn) => sn.includes(patNorm))) return false;
    }
    if (ov.oldTimeHm && ov.oldTimeHm !== depHm) return false;
    return true;
  });
}

function expandSegmentIntoLegs(db, seg, fromPlace, toPlace, stopsIndex, shapeCache, tariffRule, activeAnnouncements, activeOverrides) {
  const legs = [];

  if (seg.startWalk.walkMinutes > 0) {
    const walkStart = seg.transitLegs[0].departure_sec - seg.startWalk.walkSec;
    legs.push({
      mode: 'walk',
      fromName: fromPlace.label,
      toName: seg.startWalk.stopName,
      fromStopId: null,
      toStopId: seg.startWalk.stopId,
      departureSec: walkStart,
      arrivalSec: seg.transitLegs[0].departure_sec,
      departureHm: formatSecToHm(walkStart),
      arrivalHm: formatSecToHm(seg.transitLegs[0].departure_sec),
      durationMin: seg.startWalk.walkMinutes,
      distanceKm: seg.startWalk.distanceKm,
      shapeGeoJson: {
        type: 'LineString',
        coordinates: [
          [fromPlace.lon, fromPlace.lat],
          [seg.startWalk.lon, seg.startWalk.lat]
        ]
      }
    });
  }

  for (let idx = 0; idx < seg.transitLegs.length; idx += 1) {
    const row = seg.transitLegs[idx];
    const tripStops = getTripStopSequence(db, row.trip_id, row.from_seq, row.to_seq);
    const fromStop = stopsIndex.byId.get(row.from_stop_id);
    const toStop = stopsIndex.byId.get(row.to_stop_id);
    const { distanceKm, shapeGeoJson } = buildLegShapeAndDistance(db, row, tripStops, shapeCache);
    const isCityConnector = row.agency_id === CITY_CONNECTOR_AGENCY_ID;
    const fare = isCityConnector
      ? {
          tariffCode: 'JUDU_SEPARATE',
          distanceKm: round2(distanceKm),
          rate_per_km_eur: 0,
          min_suburban_eur: 0,
          city_flat_eur: 0,
          full: 0,
          discount50: 0,
          discount80: 0,
          student: 0,
          separateTicket: true
        }
      : computeLegFare(distanceKm, tariffRule, row.corridor_slug === 'city');
    const alerts = isCityConnector ? [] : matchLegAnnouncements(row, activeAnnouncements);
    const overrides = isCityConnector ? [] : matchLegOverrides(row, tripStops, activeOverrides);

    legs.push({
      mode: 'bus',
      agencyId: row.agency_id || '53',
      routeType: Number(row.route_type ?? 3),
      vehicleKind: Number(row.route_type) === 800 ? 'trolleybus' : 'bus',
      isCityConnector,
      separateTicket: isCityConnector,
      tripId: row.trip_id,
      routeId: row.route_id,
      routeShortName: row.route_short_name,
      routeLongName: row.route_long_name,
      routeColor: row.route_color,
      routeTextColor: row.route_text_color,
      corridorSlug: row.corridor_slug || null,
      headsign: row.trip_headsign || row.route_long_name,
      fromStopId: row.from_stop_id,
      fromName: fromStop?.stop_name || row.from_stop_id,
      toStopId: row.to_stop_id,
      toName: toStop?.stop_name || row.to_stop_id,
      departureSec: row.departure_sec,
      arrivalSec: row.arrival_sec,
      departureHm: formatSecToHm(row.departure_sec),
      arrivalHm: formatSecToHm(row.arrival_sec),
      durationMin: Math.max(1, Math.round((row.arrival_sec - row.departure_sec) / 60)),
      intermediateStopsCount: Math.max(0, tripStops.length - 2),
      stops: tripStops.map((s) => ({
        stopId: s.stop_id,
        stopName: s.stop_name,
        arrivalHm: formatSecToHm(s.arrival_sec),
        departureHm: formatSecToHm(s.departure_sec),
        lat: s.stop_lat,
        lon: s.stop_lon
      })),
      distanceKm,
      fare,
      alerts,
      overrides,
      shapeGeoJson
    });

    if (idx === 0 && seg.transferInfo) {
      const ti = seg.transferInfo;
      legs.push({
        mode: 'transfer',
        fromName: ti.fromStop.stop_name,
        toName: ti.toStop.stop_name,
        fromStopId: ti.fromStop.stop_id,
        toStopId: ti.toStop.stop_id,
        departureSec: row.arrival_sec,
        arrivalSec: seg.transitLegs[1].departure_sec,
        departureHm: formatSecToHm(row.arrival_sec),
        arrivalHm: formatSecToHm(seg.transitLegs[1].departure_sec),
        durationMin: Math.round(ti.waitSec / 60),
        walkMinutes: Math.round(ti.walkSec / 60),
        distanceKm: round2(ti.distanceM / 1000),
        shapeGeoJson: {
          type: 'LineString',
          coordinates: [
            [ti.fromStop.stop_lon, ti.fromStop.stop_lat],
            [ti.toStop.stop_lon, ti.toStop.stop_lat]
          ]
        }
      });
    }
  }

  if (seg.endWalk.walkMinutes > 0) {
    const lastBus = seg.transitLegs[seg.transitLegs.length - 1];
    const walkEnd = lastBus.arrival_sec + seg.endWalk.walkSec;
    legs.push({
      mode: 'walk',
      fromName: seg.endWalk.stopName,
      toName: toPlace.label,
      fromStopId: seg.endWalk.stopId,
      toStopId: null,
      departureSec: lastBus.arrival_sec,
      arrivalSec: walkEnd,
      departureHm: formatSecToHm(lastBus.arrival_sec),
      arrivalHm: formatSecToHm(walkEnd),
      durationMin: seg.endWalk.walkMinutes,
      distanceKm: seg.endWalk.distanceKm,
      shapeGeoJson: {
        type: 'LineString',
        coordinates: [
          [seg.endWalk.lon, seg.endWalk.lat],
          [toPlace.lon, toPlace.lat]
        ]
      }
    });
  }

  return legs;
}

function assembleItinerary(
  db,
  segmentEntries,
  waypoints,
  stopsIndex,
  shapeCache,
  tariffRule,
  activeAnnouncements,
  activeOverrides
) {
  const allLegs = [];
  let totalTransfers = 0;

  for (let i = 0; i < segmentEntries.length; i += 1) {
    const { seg, stopoverMin } = segmentEntries[i];
    totalTransfers += seg.transfers;
    const expanded = expandSegmentIntoLegs(
      db,
      seg,
      waypoints[i],
      waypoints[i + 1],
      stopsIndex,
      shapeCache,
      tariffRule,
      activeAnnouncements,
      activeOverrides
    );
    allLegs.push(...expanded);

    if (i < segmentEntries.length - 1 && stopoverMin > 0) {
      const nextSeg = segmentEntries[i + 1].seg;
      allLegs.push({
        mode: 'stopover',
        placeName: waypoints[i + 1].label,
        departureSec: seg.endSec,
        arrivalSec: nextSeg.startSec,
        departureHm: formatSecToHm(seg.endSec),
        arrivalHm: formatSecToHm(nextSeg.startSec),
        durationMin: Math.round((nextSeg.startSec - seg.endSec) / 60),
        requestedStopoverMin: stopoverMin
      });
    }
  }

  const busLegs = allLegs.filter((l) => l.mode === 'bus');
  const includesCityConnector = busLegs.some((l) => l.isCityConnector);
  const startSec = allLegs[0].departureSec;
  const endSec = allLegs[allLegs.length - 1].arrivalSec;

  const totalDistanceKm = round2(busLegs.reduce((acc, l) => acc + l.distanceKm, 0));
  const fare = {
    tariffCode: tariffRule.code,
    distanceKm: totalDistanceKm,
    rate_per_km_eur: tariffRule.rate_per_km_eur,
    min_suburban_eur: tariffRule.min_suburban_eur,
    city_flat_eur: tariffRule.city_flat_eur,
    full: round2(busLegs.reduce((acc, l) => acc + l.fare.full, 0)),
    discount50: round2(busLegs.reduce((acc, l) => acc + l.fare.discount50, 0)),
    discount80: round2(busLegs.reduce((acc, l) => acc + l.fare.discount80, 0)),
    student: round2(busLegs.reduce((acc, l) => acc + l.fare.student, 0)),
    separateCityTicket: includesCityConnector
  };

  const alertMap = new Map();
  const overrideMap = new Map();
  for (const leg of busLegs) {
    for (const a of leg.alerts) alertMap.set(a.slug, a);
    for (const o of leg.overrides) overrideMap.set(o.id, o);
  }

  const firstSegStartWalk = segmentEntries[0]?.seg?.startWalk;
  const firstBusLeg = busLegs[0];
  const lastBusLeg = busLegs[busLegs.length - 1];
  const boardingStopMeta = firstBusLeg
    ? {
        stopId: firstBusLeg.fromStopId,
        stopName: firstBusLeg.fromName,
        lat: firstSegStartWalk?.lat ?? firstBusLeg.stops?.[0]?.lat ?? null,
        lon: firstSegStartWalk?.lon ?? firstBusLeg.stops?.[0]?.lon ?? null,
        distanceM: firstSegStartWalk?.distanceM ?? 0,
        walkMinutes: firstSegStartWalk?.walkMinutes ?? 0,
        isNearbyAlternate: Boolean(firstSegStartWalk?.isNearbyAlternate)
      }
    : null;
  const alightingStopMeta = lastBusLeg
    ? {
        stopId: lastBusLeg.toStopId,
        stopName: lastBusLeg.toName,
        lat: lastBusLeg.stops?.[lastBusLeg.stops.length - 1]?.lat ?? null,
        lon: lastBusLeg.stops?.[lastBusLeg.stops.length - 1]?.lon ?? null
      }
    : null;

  return {
    departureSec: startSec,
    arrivalSec: endSec,
    departureHm: formatSecToHm(startSec),
    arrivalHm: formatSecToHm(endSec),
    durationMin: Math.max(1, Math.round((endSec - startSec) / 60)),
    transfers: totalTransfers + Math.max(0, segmentEntries.length - 1),
    includesCityConnector,
    distanceKm: totalDistanceKm,
    fare,
    boardingStopMeta,
    alightingStopMeta,
    alerts: Array.from(alertMap.values()),
    overrides: Array.from(overrideMap.values()),
    legs: allLegs
  };
}

function searchMultiLegDepartAt(db, waypoints, stopoverMins, activeServices, targetSec, stopsIndex, beamWidth = 10) {
  let chains = [{ segments: [], currentSec: targetSec }];

  for (let i = 0; i < waypoints.length - 1; i += 1) {
    const nextChains = [];
    for (const chain of chains) {
      const candidates = findSegmentCandidates(
        db,
        waypoints[i],
        waypoints[i + 1],
        activeServices,
        chain.currentSec,
        'depart_at',
        stopsIndex,
        beamWidth
      );
      for (const seg of candidates) {
        const stopoverMin = i < stopoverMins.length ? stopoverMins[i] : 0;
        nextChains.push({
          segments: [...chain.segments, { seg, stopoverMin }],
          currentSec: seg.endSec + stopoverMin * 60
        });
      }
    }
    nextChains.sort((a, b) => a.currentSec - b.currentSec);
    chains = nextChains.slice(0, beamWidth);
    if (chains.length === 0) return [];
  }

  return chains.map((c) => c.segments);
}

function searchMultiLegArriveBy(db, waypoints, stopoverMins, activeServices, targetSec, stopsIndex, beamWidth = 10) {
  let chains = [{ segments: [], requiredArrivalSec: targetSec }];

  for (let i = waypoints.length - 2; i >= 0; i -= 1) {
    const nextChains = [];
    for (const chain of chains) {
      const candidates = findSegmentCandidates(
        db,
        waypoints[i],
        waypoints[i + 1],
        activeServices,
        chain.requiredArrivalSec,
        'arrive_by',
        stopsIndex,
        beamWidth
      );
      for (const seg of candidates) {
        const stopoverMin = i > 0 ? stopoverMins[i - 1] : 0;
        nextChains.push({
          segments: [{ seg, stopoverMin: i < stopoverMins.length ? stopoverMins[i] : 0 }, ...chain.segments],
          requiredArrivalSec: seg.startSec - stopoverMin * 60
        });
      }
    }
    nextChains.sort((a, b) => b.requiredArrivalSec - a.requiredArrivalSec);
    chains = nextChains.slice(0, beamWidth);
    if (chains.length === 0) return [];
  }

  return chains.map((c) => c.segments);
}

function buildNearbyOriginStops(db, fromPlace, activeServices, targetSec, walkRadiusM, toPlace = null) {
  if (!fromPlace || fromPlace.kind === 'hub' || !Number.isFinite(fromPlace.lat) || !Number.isFinite(fromPlace.lon)) {
    return [];
  }
  const suggestRadiusM = walkRadiusM > 0 ? walkRadiusM : DEFAULT_WALK_RADIUS_M;
  const radiusKm = suggestRadiusM / 1000;
  const latDelta = radiusKm / 111.0 + 0.002;
  const lonDelta = radiusKm / (111.0 * Math.max(0.2, Math.cos((fromPlace.lat * Math.PI) / 180))) + 0.003;

  const candidates = db
    .prepare(`
      SELECT stop_id, stop_name, norm_name, stop_lat, stop_lon
      FROM stops
      WHERE stop_lat BETWEEN ? AND ?
        AND stop_lon BETWEEN ? AND ?
    `)
    .all(fromPlace.lat - latDelta, fromPlace.lat + latDelta, fromPlace.lon - lonDelta, fromPlace.lon + lonDelta)
    .map((s) => {
      const distKm = haversineKm(fromPlace.lat, fromPlace.lon, s.stop_lat, s.stop_lon);
      const distanceM = Math.round(distKm * 1000);
      const isSelected = fromPlace.kind === 'stop' && fromPlace.stopId === s.stop_id;
      const walkMinutes = isSelected ? 0 : calcWalkMinutes(distKm, false);
      return {
        stopId: s.stop_id,
        stopName: s.stop_name,
        normName: s.norm_name,
        lat: s.stop_lat,
        lon: s.stop_lon,
        distanceM,
        walkMinutes,
        isSelected,
        routes: [],
        directionSummary: '',
        nextDepartures: []
      };
    })
    .filter((s) => s.distanceM <= suggestRadiusM)
    .sort((a, b) => (a.isSelected !== b.isSelected ? (a.isSelected ? -1 : 1) : a.distanceM - b.distanceM || a.stopName.localeCompare(b.stopName)))
    .slice(0, 12);

  if (candidates.length === 0 || !Array.isArray(activeServices) || activeServices.length === 0) {
    return candidates;
  }

  const stopIds = candidates.map((c) => c.stopId);
  const depRows = db
    .prepare(`
      SELECT st.stop_id, st.trip_id, st.departure_sec, st.stop_sequence,
             r.route_short_name, r.route_color,
             COALESCE(NULLIF(t.trip_headsign, ''), r.route_long_name) AS headsign
      FROM stop_times st
      JOIN trips t ON t.trip_id = st.trip_id
      JOIN routes r ON r.route_id = t.route_id
      WHERE st.stop_id IN (${buildPlaceholders(stopIds)})
        AND t.service_id IN (${buildPlaceholders(activeServices)})
        AND COALESCE(st.pickup_type, 0) != 1
      ORDER BY st.departure_sec ASC
    `)
    .all(...stopIds, ...activeServices);

  const byStop = new Map(candidates.map((c) => [c.stopId, c]));
  const routeSets = new Map(candidates.map((c) => [c.stopId, new Set()]));
  const dirsMap = new Map(candidates.map((c) => [c.stopId, []]));
  const rawUpcoming = new Map(candidates.map((c) => [c.stopId, []]));
  const mirrorSeen = new Map(candidates.map((c) => [c.stopId, new Set()]));

  for (const row of depRows) {
    const rSet = routeSets.get(row.stop_id);
    if (rSet && row.route_short_name) rSet.add(row.route_short_name);
    const dirs = dirsMap.get(row.stop_id);
    const conciseDir = String(row.headsign || '').replace(/\s+per\s+.*$/i, '').trim();
    if (dirs && conciseDir && !dirs.includes(conciseDir)) dirs.push(conciseDir);

    if (row.departure_sec < targetSec) continue;
    const list = rawUpcoming.get(row.stop_id);
    if (!list || list.length >= 4) continue;
    const mKey = `${baseRouteKey(row.route_short_name)}@${Math.round(row.departure_sec / 60)}`;
    const mSet = mirrorSeen.get(row.stop_id);
    if (mSet.has(mKey)) continue;
    mSet.add(mKey);
    list.push({
      tripId: row.trip_id,
      stopSeq: row.stop_sequence,
      routeShortName: row.route_short_name,
      routeColor: row.route_color || '0E4D44',
      departureHm: formatSecToHm(row.departure_sec),
      departureSec: row.departure_sec,
      headsign: conciseDir || row.headsign || '',
      servesDestination: false
    });
  }

  // Flag suggested departures that directly serve any stop at the destination
  const destStopIds = Array.isArray(toPlace?.stopIds) ? toPlace.stopIds : [];
  const allUpcomingTrips = Array.from(new Set(candidates.flatMap((c) => rawUpcoming.get(c.stopId).map((d) => d.tripId))));
  if (destStopIds.length > 0 && allUpcomingTrips.length > 0) {
    const matches = db
      .prepare(`
        SELECT trip_id, MAX(stop_sequence) AS max_seq
        FROM stop_times
        WHERE trip_id IN (${buildPlaceholders(allUpcomingTrips)})
          AND stop_id IN (${buildPlaceholders(destStopIds)})
        GROUP BY trip_id
      `)
      .all(...allUpcomingTrips, ...destStopIds);
    const destSeqByTrip = new Map(matches.map((m) => [m.trip_id, m.max_seq]));
    for (const stopId of stopIds) {
      for (const dep of rawUpcoming.get(stopId)) {
        const destSeq = destSeqByTrip.get(dep.tripId);
        if (destSeq != null && destSeq > dep.stopSeq) {
          dep.servesDestination = true;
        }
      }
    }
  }

  const bearingsMap = computeStopBearings(db, stopIds);
  for (const c of candidates) {
    c.routes = Array.from(routeSets.get(c.stopId) || []).sort(naturalRouteSort).slice(0, 8);
    const dirs = dirsMap.get(c.stopId) || [];
    c.directionSummary = dirs.length > 0 ? `→ ${dirs.slice(0, 3).join(', ')}` : '';
    const bearingInfo = bearingsMap.get(c.stopId);
    c.bearingDeg = bearingInfo ? bearingInfo.bearingDeg : null;
    c.nextStopName = bearingInfo?.nextStopName || null;
    c.nextDepartures = (rawUpcoming.get(c.stopId) || []).map(({ tripId: _t, stopSeq: _s, departureSec: _ds, ...rest }) => rest);
    byStop.set(c.stopId, c);
  }
  return candidates;
}

/**
 * Plan door-to-door or stop-to-stop transit journeys across GTFS + RC addresses.
 * Supports 0..3 via stops with stopoverMin in {0, 15, 30, 60}, depart_at & arrive_by modes,
 * selectable nearby-stop walking radius (default 1000m), direct & 1-transfer connections,
 * anti-slop Pareto/mirror pruning, T3-410 fares, active announcements, overrides, and shapes.
 */
export function planJourney(db, options) {
  const {
    from,
    to,
    via = [],
    mode = 'depart_at',
    date,
    timeHm,
    limit = 5,
    walkRadiusM: rawWalkRadiusM,
    allowNextDayFallback = true
  } = options || {};

  if (mode !== 'depart_at' && mode !== 'arrive_by') {
    throw new Error(`Invalid planning mode: ${mode}`);
  }
  if (!Array.isArray(via) || via.length > MAX_VIA_STOPS) {
    throw new Error(`via must be an array of at most ${MAX_VIA_STOPS} stops`);
  }

  const walkRadiusM = normalizeWalkRadiusM(rawWalkRadiusM);
  const now = getVilniusNow();
  const effectiveDate = date || now.dateStr;
  const effectiveTimeHm = timeHm || now.timeHm;
  const targetSec = parseGtfsTimeSec(effectiveTimeHm);
  if (targetSec == null) {
    throw new Error(`Invalid timeHm: ${effectiveTimeHm}`);
  }

  const normalizedVia = via.map((v) => {
    const item = typeof v === 'string' ? { query: v, stopoverMin: 0 } : v;
    const stopoverMin = item?.stopoverMin ?? 0;
    if (!VALID_STOPOVER_MINS.has(stopoverMin)) {
      throw new Error(`Invalid stopoverMin: ${stopoverMin}. Expected 0, 15, 30, or 60.`);
    }
    return { query: item?.query, stopoverMin };
  });

  const fromPlace = resolvePlace(db, from, { walkRadiusM });
  if (!fromPlace) {
    return { ok: false, error: 'place_not_found', unresolvedField: 'from', walkRadiusM, nearbyOriginStops: [], itineraries: [] };
  }
  const viaPlaces = [];
  for (let i = 0; i < normalizedVia.length; i += 1) {
    const vp = resolvePlace(db, normalizedVia[i].query, { walkRadiusM: Math.min(walkRadiusM, 500) });
    if (!vp) {
      return { ok: false, error: 'place_not_found', unresolvedField: `via[${i}]`, walkRadiusM, nearbyOriginStops: [], itineraries: [] };
    }
    viaPlaces.push(vp);
  }
  const toPlace = resolvePlace(db, to, { walkRadiusM: Math.min(walkRadiusM, 600) });
  if (!toPlace) {
    return { ok: false, error: 'place_not_found', unresolvedField: 'to', walkRadiusM, nearbyOriginStops: [], itineraries: [] };
  }

  const { yyyyMmDd } = parseDateParts(effectiveDate);
  const waypoints = [fromPlace, ...viaPlaces, toPlace];
  const stopoverMins = normalizedVia.map((v) => v.stopoverMin);
  const stopsIndex = loadStopsIndex(db);
  const maxItineraries = Math.max(1, Math.min(Number(limit) || 5, 20));
  const beamWidth = Math.max(8, maxItineraries * 3);
  const shapeCache = new Map();
  const tariffRule = loadTariffRule(db);

  let initialActiveServices = [];
  let effectiveActiveServices = [];
  const searchForDate = (candidateDate, searchMode, searchTargetSec) => {
    const { yyyyMmDd: candYmd, dayType: candDayType } = parseDateParts(candidateDate);
    const activeServices = activeServiceIdsForDate(db, candYmd);
    if (candYmd === yyyyMmDd) {
      initialActiveServices = activeServices;
    }
    if (activeServices.length === 0) return [];

    const rawChains =
      searchMode === 'depart_at'
        ? searchMultiLegDepartAt(db, waypoints, stopoverMins, activeServices, searchTargetSec, stopsIndex, beamWidth)
        : searchMultiLegArriveBy(db, waypoints, stopoverMins, activeServices, searchTargetSec, stopsIndex, beamWidth);

    if (rawChains.length === 0) return [];

    effectiveActiveServices = activeServices;
    const activeAnnouncements = loadActiveAnnouncements(db, candYmd);
    const activeOverrides = loadActiveOverrides(db, candDayType);

    const assembled = rawChains.map((segs) =>
      assembleItinerary(
        db,
        segs,
        waypoints,
        stopsIndex,
        shapeCache,
        tariffRule,
        activeAnnouncements,
        activeOverrides
      )
    );
    return pruneAndRankDescriptors(
      assembled.map(describeItinerary),
      searchMode,
      maxItineraries
    );
  };

  let itineraries = searchForDate(yyyyMmDd, mode, targetSec);
  let effectiveResultDate = yyyyMmDd;
  let effectiveResultTimeHm = effectiveTimeHm;
  let fallbackApplied = false;
  let fallbackDaysAhead = 0;
  const warnings = [];

  if (itineraries.length === 0 && allowNextDayFallback !== false) {
    if (mode === 'depart_at') {
      for (let d = 1; d <= MAX_FALLBACK_LOOKAHEAD_DAYS; d += 1) {
        const nextDate = addDaysIso(yyyyMmDd, d);
        const candItins = searchForDate(nextDate, 'depart_at', 0);
        if (candItins.length > 0) {
          itineraries = candItins;
          effectiveResultDate = nextDate;
          effectiveResultTimeHm = '00:00';
          fallbackApplied = true;
          fallbackDaysAhead = d;
          warnings.push('next_day_fallback');
          break;
        }
      }
    } else {
      for (let d = 1; d <= MAX_FALLBACK_LOOKAHEAD_DAYS; d += 1) {
        const nextDate = addDaysIso(yyyyMmDd, d);
        const candItins = searchForDate(nextDate, 'arrive_by', targetSec);
        if (candItins.length > 0) {
          itineraries = candItins;
          effectiveResultDate = nextDate;
          effectiveResultTimeHm = effectiveTimeHm;
          fallbackApplied = true;
          fallbackDaysAhead = d;
          warnings.push('next_day_fallback');
          break;
        }
      }
      if (itineraries.length === 0) {
        for (let d = 1; d <= MAX_FALLBACK_LOOKAHEAD_DAYS; d += 1) {
          const nextDate = addDaysIso(yyyyMmDd, d);
          const candItins = searchForDate(nextDate, 'depart_at', 0);
          if (candItins.length > 0) {
            itineraries = candItins;
            effectiveResultDate = nextDate;
            effectiveResultTimeHm = '00:00';
            fallbackApplied = true;
            fallbackDaysAhead = d;
            warnings.push('next_day_fallback');
            break;
          }
        }
      }
    }
  }

  if (itineraries.length === 0 && initialActiveServices.length === 0) {
    warnings.push('no_active_services');
  }

  const nearbyServices = effectiveActiveServices.length > 0 ? effectiveActiveServices : initialActiveServices;
  const nearbyTargetSec = parseGtfsTimeSec(effectiveResultTimeHm) ?? 0;
  const nearbyOriginStops = buildNearbyOriginStops(
    db,
    fromPlace,
    nearbyServices,
    nearbyTargetSec,
    walkRadiusM,
    toPlace
  );

  return {
    ok: true,
    mode,
    walkRadiusM,
    date: effectiveResultDate,
    timeHm: effectiveResultTimeHm,
    requestedDate: yyyyMmDd,
    requestedTimeHm: effectiveTimeHm,
    fallbackApplied,
    fallbackDaysAhead,
    from: fromPlace,
    via: viaPlaces,
    to: toPlace,
    nearbyOriginStops,
    itineraries,
    warnings
  };
}

function buildDisplayLabelFromExternal(hit) {
  if (!hit) return '';
  const base = String(hit.label || '').trim();
  const sub = String(hit.subtitle || '').trim();
  if (sub && !base.toLowerCase().includes(sub.toLowerCase())) {
    return `${base} — ${sub}`;
  }
  return base;
}

/**
 * Resolve any place query asynchronously: first uses synchronous local DB resolution,
 * then lazily geocodes uncached `jar:<ja_kodas>` entities, or falls back to bounded live
 * OSM Photon POI/house lookup, local `jar_entities`, and live RC Spinta endpoints.
 */
export async function resolvePlaceWithFallback(db, queryOrObj, opts = {}) {
  const syncHit = resolvePlace(db, queryOrObj, opts);
  if (syncHit) return syncHit;

  if (!queryOrObj) return null;
  const raw =
    typeof queryOrObj === 'object'
      ? String(queryOrObj.query || queryOrObj.name || queryOrObj.label || '').trim()
      : String(queryOrObj).trim();
  if (!raw || raw.startsWith('stop:') || raw.startsWith('rc:') || raw.startsWith('coord:') || raw.startsWith('poi:')) {
    return null;
  }

  const walkRadiusM = normalizeWalkRadiusM(opts.walkRadiusM);

  if (raw.startsWith('jar:')) {
    const jaKodas = raw.slice(4).trim();
    if (!/^\d{6,12}$/.test(jaKodas)) return null;
    let row = null;
    try {
      row = db.prepare('SELECT * FROM jar_entities WHERE ja_kodas = ?').get(jaKodas);
    } catch {
      return null;
    }
    if (!row) return null;

    const cleanAddr = String(row.address || '')
      .replace(/,\s*LT-\d{5}\b/gi, '')
      .replace(/^Vilniaus\s+r\.\s+sav\.,\s*(?:[^,]+sen\.,\s*)?/i, '')
      .trim();
    const hits = await livePoiFallback(cleanAddr || row.address, {
      db,
      limit: 3,
      fetchFn: opts.fetchFn
    });
    const best = hits.find((h) => Number.isFinite(h.lat) && Number.isFinite(h.lon) && isWithinVilniusBbox(h.lat, h.lon));
    if (best) {
      const place = buildPlaceFromCoords(
        db,
        {
          id: `jar:${row.ja_kodas}`,
          jaKodas: row.ja_kodas,
          kind: 'business',
          label: `${row.name} — ${row.address}`,
          normName: row.norm_name,
          municipality: row.municipality,
          lat: best.lat,
          lon: best.lon,
          nearestStopId: best.nearestStopId
        },
        { walkRadiusM }
      );
      if (place) {
        try {
          db.prepare(
            'UPDATE jar_entities SET lat = ?, lon = ?, nearest_stop_id = ?, nearest_stop_dist_m = ? WHERE ja_kodas = ?'
          ).run(
            best.lat,
            best.lon,
            place.nearestStopId || best.nearestStopId || null,
            best.nearestStopDistM ?? place.boardingStops[0]?.distanceM ?? null,
            row.ja_kodas
          );
        } catch {
          // ignore read-only DB errors
        }
        return place;
      }
    }
    return row.street ? resolvePlace(db, row.street, { walkRadiusM }) : null;
  }

  if (raw.length < 3) return null;

  const poiHits = await livePoiFallback(raw, { db, limit: 5, fetchFn: opts.fetchFn });
  const bestPoi = poiHits.find((h) => Number.isFinite(h.lat) && Number.isFinite(h.lon) && isWithinVilniusBbox(h.lat, h.lon));
  if (bestPoi) {
    const label = buildDisplayLabelFromExternal(bestPoi);
    return buildPlaceFromCoords(
      db,
      {
        id: buildCoordPlaceId(bestPoi.lat, bestPoi.lon, label),
        kind: bestPoi.kind || 'poi',
        label,
        municipality: bestPoi.municipality,
        lat: bestPoi.lat,
        lon: bestPoi.lon,
        nearestStopId: bestPoi.nearestStopId
      },
      { walkRadiusM }
    );
  }

  const jarHits = searchJarEntities(db, raw, { limit: 3 });
  for (const jarItem of jarHits) {
    const resolvedJar = await resolvePlaceWithFallback(db, `jar:${jarItem.jaKodas}`, {
      walkRadiusM,
      fetchFn: opts.fetchFn
    });
    if (resolvedJar) return resolvedJar;
  }

  const rcHits = await liveRcFallback(raw, { db, limit: 3, fetchFn: opts.fetchFn });
  const bestRc = rcHits.find((h) => Number.isFinite(h.lat) && Number.isFinite(h.lon) && isWithinVilniusBbox(h.lat, h.lon));
  if (bestRc) {
    return buildPlaceFromCoords(
      db,
      {
        id: buildCoordPlaceId(bestRc.lat, bestRc.lon, bestRc.label),
        kind: bestRc.kind || 'settlement',
        label: bestRc.label,
        municipality: bestRc.municipality,
        lat: bestRc.lat,
        lon: bestRc.lon
      },
      { walkRadiusM }
    );
  }

  return null;
}

function toPlannerInputArg(place, originalInput) {
  if (!place) return originalInput;
  if (place.id === 'hub:vilnius') return 'hub:vilnius';
  if (place.kind === 'stop' && place.stopId) return `stop:${place.stopId}`;
  if (place.kind === 'rc' && place.rcId) return `rc:${place.rcId}`;
  return buildCoordPlaceId(place.lat, place.lon, place.label);
}

/**
 * Async journey planner wrapper supporting live OSM Photon POIs, house numbers,
 * and Registrų Centras JAR business entities alongside local GTFS/RC data.
 */
export async function planJourneyWithFallback(db, params = {}, opts = {}) {
  const walkRadiusM = normalizeWalkRadiusM(params.walkRadiusM);
  const fromPlace = await resolvePlaceWithFallback(db, params.from, { walkRadiusM, fetchFn: opts.fetchFn });
  if (!fromPlace) {
    return { ok: false, error: 'place_not_found', unresolvedField: 'from', walkRadiusM, nearbyOriginStops: [], itineraries: [] };
  }

  const rawVia = Array.isArray(params.via) ? params.via : [];
  const resolvedVia = [];
  for (let i = 0; i < rawVia.length; i += 1) {
    const item = typeof rawVia[i] === 'string' ? { query: rawVia[i], stopoverMin: 0 } : rawVia[i];
    const vp = await resolvePlaceWithFallback(db, item?.query, {
      walkRadiusM: Math.min(walkRadiusM, 500),
      fetchFn: opts.fetchFn
    });
    if (!vp) {
      return { ok: false, error: 'place_not_found', unresolvedField: `via[${i}]`, walkRadiusM, nearbyOriginStops: [], itineraries: [] };
    }
    resolvedVia.push({ query: toPlannerInputArg(vp, item?.query), stopoverMin: Number(item?.stopoverMin ?? 0) });
  }

  const toPlace = await resolvePlaceWithFallback(db, params.to, {
    walkRadiusM: Math.min(walkRadiusM, 600),
    fetchFn: opts.fetchFn
  });
  if (!toPlace) {
    return { ok: false, error: 'place_not_found', unresolvedField: 'to', walkRadiusM, nearbyOriginStops: [], itineraries: [] };
  }

  const res = planJourney(db, {
    ...params,
    from: toPlannerInputArg(fromPlace, params.from),
    via: resolvedVia,
    to: toPlannerInputArg(toPlace, params.to)
  });

  if (res?.ok && (fromPlace.kind === 'business' || toPlace.kind === 'business')) {
    if (fromPlace.kind === 'business') res.from = fromPlace;
    if (toPlace.kind === 'business') res.to = toPlace;
  }
  return res;
}
