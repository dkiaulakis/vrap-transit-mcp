import express from 'express';
import { z } from 'zod';
import { getEmergencyStatus } from '../services/emergencyService.js';
import { searchPlaces, searchPlacesWithExternal, liveRcFallback } from '../services/addressService.js';
import { planJourneyWithFallback, activeServiceIdsForDate, addDaysIso } from '../services/plannerEngine.js';
import { matchRouteAnnouncements } from '../services/announcementMatcher.js';
import { computeRouteBeforeAfterMap, resolveCanonicalRoute } from '../services/announcementEnricher.js';
import { getLostFoundTicket, submitLostFoundTicket } from '../services/lostFoundService.js';
import {
  createRateLimiter,
  createContactBurstLimiter,
  verifyLostFoundSubmission,
  isSameOriginBrowserPost,
  generateSyntheticRefCode,
} from '../services/formSpamShield.js';
import { formatSecToHm, getVilniusNow, haversineKm, naturalRouteSort, normalizeText, parseShapeCoords } from '../utils/normalize.js';
import { computeStopBearings } from '../utils/geo.js';
import { generateQrSvg } from '../views/qr.js';

export function parseViaInput(rawVia, rawStopovers) {
  if (rawVia === undefined || rawVia === null || rawVia === '') return [];
  const stopoversArr = Array.isArray(rawStopovers)
    ? rawStopovers
    : rawStopovers !== undefined && rawStopovers !== null && rawStopovers !== ''
      ? [rawStopovers]
      : [];

  let items = [];
  if (Array.isArray(rawVia)) {
    items = rawVia;
  } else if (typeof rawVia === 'string') {
    const trimmed = rawVia.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        items = Array.isArray(parsed) ? parsed : [];
      } catch {
        throw new Error('Invalid JSON in via parameter');
      }
    } else {
      items = trimmed.split(';').map((s) => s.trim()).filter(Boolean);
    }
  } else {
    throw new Error('Invalid via format');
  }

  return items
    .map((item, idx) => {
      if (item && typeof item === 'object') {
        const query = String(item.query || item.name || item.stopId || item.rcId || item.jaKodas || '').trim();
        const stopoverMin = Number(item.stopoverMin ?? stopoversArr[idx] ?? 0);
        return {
          query: item.stopId ? `stop:${item.stopId}` : item.rcId ? `rc:${item.rcId}` : item.jaKodas ? `jar:${item.jaKodas}` : query,
          stopoverMin,
        };
      }
      const str = String(item || '').trim();
      const colonMatch = str.match(/^(.*?):(0|15|30|60)$/);
      if (
        colonMatch &&
        !str.startsWith('stop:') &&
        !str.startsWith('rc:') &&
        !str.startsWith('coord:') &&
        !str.startsWith('poi:') &&
        !str.startsWith('jar:')
      ) {
        return {
          query: colonMatch[1].trim(),
          stopoverMin: Number(colonMatch[2]),
        };
      }
      return {
        query: str,
        stopoverMin: Number(stopoversArr[idx] ?? 0),
      };
    })
    .filter((v) => v.query.length > 0);
}

const ViaItemSchema = z.object({
  query: z.string().trim().min(1).max(200),
  stopoverMin: z.coerce.number().int().refine((v) => [0, 15, 30, 60].includes(v), {
    message: 'stopoverMin must be 0, 15, 30, or 60',
  }),
});

const PlanInputSchema = z.object({
  from: z.string().trim().min(1, 'from is required').max(200),
  to: z.string().trim().min(1, 'to is required').max(200),
  via: z.array(ViaItemSchema).max(3).default([]),
  mode: z.enum(['depart_at', 'arrive_by']).default('depart_at'),
  date: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  timeHm: z
    .string()
    .trim()
    .regex(/^\d{1,2}:\d{2}$/)
    .optional(),
  walkRadiusM: z.coerce.number().int().min(0).max(3000).default(1000),
  limit: z.coerce.number().int().min(1).max(20).default(5),
});

export function getRouteDetailData(db, routeIdOrShort) {
  const key = String(routeIdOrShort || '').trim();
  if (!key) return null;

  const resolved = resolveCanonicalRoute(db, key);
  let route = resolved?.primary || null;

  if (!route) {
    route = db
      .prepare(
        `SELECT route_id, agency_id, route_short_name, route_long_name, route_type,
                route_color, route_text_color, corridor_slug, norm_name
         FROM routes WHERE UPPER(route_short_name) = UPPER(?) LIMIT 1`,
      )
      .get(key);
  }
  if (!route) return null;

  const corridor = route.corridor_slug
    ? db
        .prepare(
          'SELECT slug, wp_page_id, title_lt, title_json, route_numbers_json, source_url, raw_notes_lt FROM corridors WHERE slug = ?',
        )
        .get(route.corridor_slug)
    : null;

  const repTrips = db
    .prepare(
      `SELECT t.trip_id, t.direction_id, t.trip_headsign, t.shape_id,
              COALESCE(c.start_date, '') AS start_date,
              COUNT(st.stop_sequence) AS stop_cnt
       FROM trips t
       LEFT JOIN calendar c ON c.service_id = t.service_id
       JOIN stop_times st ON st.trip_id = t.trip_id
       WHERE t.route_id = ?
       GROUP BY t.trip_id
       ORDER BY start_date DESC, t.direction_id ASC, stop_cnt DESC`,
    )
    .all(route.route_id);

  const latestStart = repTrips.reduce((mx, row) => (row.start_date > mx ? row.start_date : mx), '');
  const byDir = new Map();
  const shapeIds = new Set();
  for (const tRow of repTrips) {
    if (tRow.shape_id && (!latestStart || !tRow.start_date || tRow.start_date === latestStart)) {
      shapeIds.add(tRow.shape_id);
    }
    const dir = Number(tRow.direction_id ?? 0);
    if (!byDir.has(dir)) {
      if (tRow.shape_id) shapeIds.add(tRow.shape_id);
      const stops = db
        .prepare(
          `SELECT s.stop_id, s.stop_name, s.norm_name, s.stop_lat, s.stop_lon, s.wheelchair_boarding,
                  st.stop_sequence, st.arrival_sec, st.departure_sec
           FROM stop_times st
           JOIN stops s ON s.stop_id = st.stop_id
           WHERE st.trip_id = ?
           ORDER BY st.stop_sequence ASC`,
        )
        .all(tRow.trip_id);
      byDir.set(dir, {
        directionId: dir,
        tripId: tRow.trip_id,
        headsign: tRow.trip_headsign || route.route_long_name,
        stops,
      });
    }
  }

  const shapes = [];
  const shapeStmt = db.prepare('SELECT shape_id, points_json FROM shapes WHERE shape_id = ?');
  for (const sid of shapeIds) {
    const sRow = shapeStmt.get(sid);
    if (!sRow) continue;
    const coords = parseShapeCoords(sRow.points_json);
    if (coords.length >= 2) {
      shapes.push({
        type: 'Feature',
        properties: { shapeId: sid, routeId: route.route_id, routeShortName: route.route_short_name },
        geometry: { type: 'LineString', coordinates: coords },
      });
    }
  }

  const isCityRoute = route.agency_id === 'judu_vilnius';
  const shortHint = String(route.route_short_name || '').trim();
  const legacyCharts = isCityRoute
    ? []
    : db
        .prepare(
          `SELECT id, corridor_slug, route_hint, stop_label, norm_label, image_url, matched_stop_id, effective_hint
           FROM vrap_legacy_charts
           WHERE UPPER(COALESCE(route_hint, '')) = UPPER(?)
              OR (corridor_slug = ? AND image_url LIKE ?)
           ORDER BY stop_label ASC
           LIMIT 60`,
        )
        .all(shortHint, route.corridor_slug || '', `%${shortHint}%`);

  const activeAnns = isCityRoute
    ? []
    : matchRouteAnnouncements(
        route,
        db
          .prepare(
            `SELECT id, wp_post_id, slug, published_at, updated_at, title_lt, summary_lt, body_html_lt,
                    severity, affected_routes_json, affected_corridor, is_active, effective_from,
                    effective_until, source_url, translations_json
             FROM announcements
             WHERE is_active = 1
             ORDER BY published_at DESC`,
          )
          .all(),
      );

  const changeComparison = isCityRoute
    ? null
    : computeRouteBeforeAfterMap(db, route.route_id, { enforceDateRelevance: false });

  return {
    route,
    corridor,
    directions: Array.from(byDir.values()),
    shapesGeoJson: { type: 'FeatureCollection', features: shapes },
    legacyCharts,
    announcements: activeAnns,
    changeComparison,
  };
}

function summarizeHeadsignLabel(raw) {
  return String(raw || '')
    .replace(/\s+per\s+.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildNearbyStopsData(db, stop, siblings) {
  const geoRows = db
    .prepare(
      `SELECT stop_id, stop_name, norm_name, stop_lat, stop_lon
       FROM stops
       WHERE stop_lat BETWEEN ? AND ?
         AND stop_lon BETWEEN ? AND ?`,
    )
    .all(stop.stop_lat - 0.012, stop.stop_lat + 0.012, stop.stop_lon - 0.022, stop.stop_lon + 0.022);

  const merged = new Map();
  for (const s of siblings) {
    merged.set(s.stop_id, {
      ...s,
      norm_name: stop.norm_name,
      distanceM: Math.round(haversineKm(stop.stop_lat, stop.stop_lon, s.stop_lat, s.stop_lon) * 1000),
      isCurrent: s.stop_id === stop.stop_id,
      isSameName: true,
    });
  }
  for (const g of geoRows) {
    if (merged.has(g.stop_id)) continue;
    const distKm = haversineKm(stop.stop_lat, stop.stop_lon, g.stop_lat, g.stop_lon);
    if (distKm > 1.2) continue;
    merged.set(g.stop_id, {
      stop_id: g.stop_id,
      stop_name: g.stop_name,
      norm_name: g.norm_name,
      stop_lat: g.stop_lat,
      stop_lon: g.stop_lon,
      distanceM: Math.round(distKm * 1000),
      isCurrent: g.stop_id === stop.stop_id,
      isSameName: g.norm_name === stop.norm_name,
    });
  }

  const ordered = Array.from(merged.values())
    .sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      if (a.isSameName !== b.isSameName) return a.isSameName ? -1 : 1;
      return a.distanceM - b.distanceM || a.stop_name.localeCompare(b.stop_name);
    })
    .slice(0, 20);

  if (ordered.length === 0) return [];

  const ids = ordered.map((s) => s.stop_id);
  const placeholders = ids.map(() => '?').join(',');
  const metaRows = db
    .prepare(
      `SELECT DISTINCT st.stop_id, r.route_short_name,
              COALESCE(NULLIF(t.trip_headsign, ''), r.route_long_name) AS headsign
       FROM stop_times st
       JOIN trips t ON t.trip_id = st.trip_id
       JOIN routes r ON r.route_id = t.route_id
       WHERE st.stop_id IN (${placeholders})`,
    )
    .all(...ids);

  const byStop = new Map();
  for (const row of metaRows) {
    let entry = byStop.get(row.stop_id);
    if (!entry) {
      entry = { routeSet: new Set(), dirs: [] };
      byStop.set(row.stop_id, entry);
    }
    if (row.route_short_name) entry.routeSet.add(row.route_short_name);
    const concise = summarizeHeadsignLabel(row.headsign);
    if (concise && !entry.dirs.includes(concise)) entry.dirs.push(concise);
  }

  const bearingsMap = computeStopBearings(db, ids);
  return ordered.map((s) => {
    const info = byStop.get(s.stop_id);
    const bearingInfo = bearingsMap.get(s.stop_id);
    const routes = info
      ? Array.from(info.routeSet)
          .map((r) => ({ route_short_name: r }))
          .sort(naturalRouteSort)
          .map((r) => r.route_short_name)
      : [];
    const filteredDirs = info
      ? info.dirs.filter((d) => normalizeText(d) !== normalizeText(s.stop_name))
      : [];
    const dirsToShow = filteredDirs.length > 0 ? filteredDirs : info?.dirs || [];
    const directionSummary = dirsToShow.length > 0 ? `→ ${dirsToShow.slice(0, 3).join(', ')}` : '';
    return {
      stop_id: s.stop_id,
      stop_name: s.stop_name,
      stop_lat: s.stop_lat,
      stop_lon: s.stop_lon,
      distanceM: s.distanceM,
      isCurrent: s.isCurrent,
      isSameName: s.isSameName,
      routes,
      directionSummary,
      bearingDeg: bearingInfo ? bearingInfo.bearingDeg : null,
      nextStopName: bearingInfo?.nextStopName || null,
    };
  });
}

export function getStopDetailData(db, stopId, dateParam) {
  const stop = db
    .prepare(
      'SELECT stop_id, stop_name, norm_name, stop_lat, stop_lon, stop_desc, stop_url, wheelchair_boarding FROM stops WHERE stop_id = ?',
    )
    .get(String(stopId || '').trim());
  if (!stop) return null;

  const siblings = db
    .prepare('SELECT stop_id, stop_name, stop_lat, stop_lon FROM stops WHERE norm_name = ? ORDER BY stop_id ASC')
    .all(stop.norm_name);

  const nearbyStops = buildNearbyStopsData(db, stop, siblings);
  const currentMeta = nearbyStops.find((s) => s.isCurrent);
  if (currentMeta) {
    stop.routes = currentMeta.routes;
    stop.directionSummary = currentMeta.directionSummary;
    stop.bearingDeg = currentMeta.bearingDeg;
    stop.nextStopName = currentMeta.nextStopName;
  } else {
    const bearingInfo = computeStopBearings(db, [stop.stop_id]).get(stop.stop_id);
    stop.bearingDeg = bearingInfo ? bearingInfo.bearingDeg : null;
    stop.nextStopName = bearingInfo?.nextStopName || null;
  }

  const now = getVilniusNow();
  let dateStr = now.dateStr;
  if (dateParam && /^\d{4}-\d{2}-\d{2}$/.test(String(dateParam).trim())) {
    dateStr = String(dateParam).trim();
  }

  const allStopDeps = db
    .prepare(
      `SELECT st.trip_id, st.arrival_sec, st.departure_sec, st.stop_sequence,
              t.route_id, t.service_id, t.trip_headsign, t.direction_id, t.wheelchair_accessible, t.bikes_allowed,
              r.route_short_name, r.route_long_name, r.route_color, r.route_text_color
       FROM stop_times st
       JOIN trips t ON t.trip_id = st.trip_id
       JOIN routes r ON r.route_id = t.route_id
       WHERE st.stop_id = ?
       ORDER BY st.departure_sec ASC`,
    )
    .all(stop.stop_id);

  const filterDepsForDate = (candDateStr) => {
    let activeServices = [];
    try {
      activeServices = activeServiceIdsForDate(db, candDateStr);
    } catch {
      activeServices = [];
    }
    if (activeServices.length === 0) return [];
    const serviceSet = new Set(activeServices);
    return allStopDeps
      .filter((row) => serviceSet.has(row.service_id))
      .map((row) => ({
        tripId: row.trip_id,
        routeId: row.route_id,
        routeShortName: row.route_short_name,
        routeLongName: row.route_long_name,
        routeColor: row.route_color,
        routeTextColor: row.route_text_color,
        directionId: row.direction_id,
        headsign: row.trip_headsign || row.route_long_name,
        arrivalHm: formatSecToHm(row.arrival_sec),
        departureHm: formatSecToHm(row.departure_sec),
        departureSec: row.departure_sec,
        wheelchairAccessible: row.wheelchair_accessible === 1,
        bikesAllowed: row.bikes_allowed === 1,
      }));
  };

  let effectiveDateStr = dateStr;
  let fallbackApplied = false;
  let fallbackDaysAhead = 0;
  let departures = filterDepsForDate(dateStr);

  if (departures.length === 0 && allStopDeps.length > 0) {
    for (let d = 1; d <= 7; d += 1) {
      const nextDateStr = addDaysIso(dateStr, d);
      const nextDeps = filterDepsForDate(nextDateStr);
      if (nextDeps.length > 0) {
        departures = nextDeps;
        effectiveDateStr = nextDateStr;
        fallbackApplied = true;
        fallbackDaysAhead = d;
        break;
      }
    }
  }

  // Enrich each nearby stop with up to 3 upcoming departures on effectiveDateStr in one batched query
  if (nearbyStops.length > 0) {
    let effServices = [];
    try {
      effServices = activeServiceIdsForDate(db, effectiveDateStr);
    } catch {
      effServices = [];
    }
    const minSec = effectiveDateStr === now.dateStr && !dateParam ? now.seconds : 0;
    if (effServices.length > 0) {
      const nIds = nearbyStops.map((s) => s.stop_id);
      const nPh = nIds.map(() => '?').join(',');
      const sPh = effServices.map(() => '?').join(',');
      const nRows = db
        .prepare(
          `SELECT st.stop_id, st.departure_sec, r.route_short_name, r.route_color
           FROM stop_times st
           JOIN trips t ON t.trip_id = st.trip_id
           JOIN routes r ON r.route_id = t.route_id
           WHERE st.stop_id IN (${nPh})
             AND t.service_id IN (${sPh})
             AND COALESCE(st.pickup_type, 0) != 1
           ORDER BY st.departure_sec ASC`,
        )
        .all(...nIds, ...effServices);
      const allByStop = new Map();
      const upcomingByStop = new Map();
      for (const nr of nRows) {
        if (!allByStop.has(nr.stop_id)) allByStop.set(nr.stop_id, []);
        if (allByStop.get(nr.stop_id).length < 4) {
          allByStop.get(nr.stop_id).push({
            routeShortName: nr.route_short_name,
            routeColor: nr.route_color || '0E4D44',
            departureHm: formatSecToHm(nr.departure_sec),
          });
        }
        if (nr.departure_sec >= minSec) {
          if (!upcomingByStop.has(nr.stop_id)) upcomingByStop.set(nr.stop_id, []);
          if (upcomingByStop.get(nr.stop_id).length < 4) {
            upcomingByStop.get(nr.stop_id).push({
              routeShortName: nr.route_short_name,
              routeColor: nr.route_color || '0E4D44',
              departureHm: formatSecToHm(nr.departure_sec),
            });
          }
        }
      }
      for (const ns of nearbyStops) {
        const up = upcomingByStop.get(ns.stop_id);
        ns.nextDepartures = up && up.length > 0 ? up : allByStop.get(ns.stop_id) || [];
      }
    } else {
      for (const ns of nearbyStops) ns.nextDepartures = [];
    }
  }

  const groupMap = new Map();
  for (const dep of departures) {
    const key = `${dep.routeId}::${dep.directionId}::${dep.headsign}`;
    if (!groupMap.has(key)) {
      groupMap.set(key, {
        routeId: dep.routeId,
        routeShortName: dep.routeShortName,
        routeLongName: dep.routeLongName,
        routeColor: dep.routeColor,
        directionId: dep.directionId,
        headsign: dep.headsign,
        departures: [],
      });
    }
    groupMap.get(key).departures.push(dep);
  }

  const groupedDepartures = Array.from(groupMap.values()).sort((a, b) =>
    naturalRouteSort({ route_short_name: a.routeShortName }, { route_short_name: b.routeShortName }),
  );

  const routeShorts = new Set(departures.map((d) => d.routeShortName));
  const overrides = db
    .prepare(
      `SELECT id, route_short_name, stop_name_pattern, day_type, old_time_hm, new_time_hm, note_lt, note_translations_json, updated_at
       FROM timetable_overrides
       WHERE is_active = 1`,
    )
    .all()
    .filter((o) => routeShorts.has(o.route_short_name));

  const legacyCharts = db
    .prepare(
      `SELECT id, corridor_slug, route_hint, stop_label, norm_label, image_url, matched_stop_id, effective_hint
       FROM vrap_legacy_charts
       WHERE matched_stop_id = ? OR norm_label = ? OR norm_label LIKE ?
       LIMIT 20`,
    )
    .all(stop.stop_id, stop.norm_name, `%${stop.norm_name}%`);

  return {
    stop,
    siblings,
    nearbyStops,
    date: effectiveDateStr,
    requestedDate: dateStr,
    fallbackApplied,
    fallbackDaysAhead,
    departures,
    groupedDepartures,
    overrides,
    legacyCharts,
  };
}

/**
 * Create the JSON REST API router mounted at `/api`.
 */
export function createApiRouter(db, opts = {}) {
  const router = express.Router();
  const baseUrl = String(opts.baseUrl || process.env.VRAP_BASE_URL || 'https://vrap.mpro.site').replace(/\/+$/, '');

  const placesLimiter = createRateLimiter(opts.placesRateLimit || { windowMs: 60_000, max: 120 });
  const lostFoundLimiter = opts.lostFoundLimiter || createRateLimiter(opts.lostFoundRateLimit || { windowMs: 600_000, max: 15 });
  const contactLimiter = opts.contactLimiter || createContactBurstLimiter(opts.contactRateLimit || { windowMs: 3_600_000, max: 3 });

  router.get('/health', (_req, res) => {
    const emergency = getEmergencyStatus(db);
    const counts = {
      routes: db.prepare("SELECT COUNT(*) AS c FROM routes WHERE COALESCE(agency_id, '53') != 'judu_vilnius'").get().c,
      cityConnectorRoutes: db.prepare("SELECT COUNT(*) AS c FROM routes WHERE agency_id = 'judu_vilnius'").get().c,
      stops: db.prepare('SELECT COUNT(*) AS c FROM stops').get().c,
      announcements: db.prepare('SELECT COUNT(*) AS c FROM announcements').get().c,
      rcAddresses: db.prepare('SELECT COUNT(*) AS c FROM rc_addresses').get().c,
      jarEntities: db.prepare('SELECT COUNT(*) AS c FROM jar_entities').get().c,
      legacyCharts: db.prepare('SELECT COUNT(*) AS c FROM vrap_legacy_charts').get().c,
    };
    let dataUpdatedAt = '';
    try {
      const syncRow = db.prepare('SELECT MAX(started_at) AS d FROM sync_runs').get();
      const annRow = db.prepare('SELECT MAX(updated_at) AS d FROM announcements').get();
      const pageRow = db.prepare('SELECT MAX(updated_at) AS d FROM site_pages').get();
      const dates = [syncRow?.d, annRow?.d, pageRow?.d]
        .filter((d) => /^\d{4}-\d{2}-\d{2}/.test(String(d || '')))
        .map((d) => String(d).slice(0, 10))
        .sort();
      if (dates.length > 0) dataUpdatedAt = dates[dates.length - 1];
    } catch {
      // ignore fallback
    }
    if (!dataUpdatedAt) dataUpdatedAt = new Date().toISOString().slice(0, 10);
    const runtimeEnv = opts.env || process.env;
    const dataRefreshCadence =
      String(runtimeEnv.VRAP_DATA_REFRESH_CADENCE || '').trim().toLowerCase() === 'daily' ? 'daily' : 'periodic';
    return res.status(200).json({
      ok: true,
      status: 'ok',
      emergency,
      counts,
      dataUpdatedAt,
      dataRefreshCadence,
      timestamp: new Date().toISOString(),
    });
  });

  router.get('/emergency/status', (_req, res) => {
    return res.status(200).json(getEmergencyStatus(db));
  });

  router.get('/places/search', placesLimiter, async (req, res) => {
    const q = String(req.query.q || '').trim();
    const limit = Math.max(1, Math.min(Number.parseInt(String(req.query.limit || '12'), 10) || 12, 50));
    if (!q) {
      return res.status(200).json({ ok: true, query: '', results: [] });
    }
    const combined = await searchPlacesWithExternal(db, q, { limit, fetchFn: opts.fetchFn });
    return res.status(200).json({ ok: true, query: q, results: combined });
  });

  router.get('/addresses/search', placesLimiter, async (req, res) => {
    const q = String(req.query.q || '').trim();
    const limit = Math.max(1, Math.min(Number.parseInt(String(req.query.limit || '12'), 10) || 12, 50));
    if (!q) {
      return res.status(200).json({ ok: true, query: '', results: [] });
    }
    const localRc = searchPlaces(db, q, { limit: 30 }).filter((p) => p.source === 'rc');
    let results = localRc.slice(0, limit);
    if (results.length === 0 && q.length >= 3) {
      results = await liveRcFallback(q, { db, limit, fetchFn: opts.fetchFn });
    }
    return res.status(200).json({ ok: true, query: q, results });
  });

  async function handlePlanRequest(req, res) {
    const src = req.method === 'POST' ? req.body || {} : req.query || {};
    let viaParsed = [];
    try {
      viaParsed = parseViaInput(src.via, src.viaStopover);
    } catch (err) {
      return res.status(400).json({ ok: false, error: 'validation_error', message: err.message });
    }

    const rawCandidate = {
      from: src.fromId || src.from,
      to: src.toId || src.to,
      via: viaParsed,
      mode: src.mode || 'depart_at',
      date: src.date ? String(src.date).trim() : undefined,
      timeHm: src.timeHm ? String(src.timeHm).trim() : undefined,
      walkRadiusM: src.walkRadiusM ?? 1000,
      limit: src.limit ?? 5,
    };

    const parsed = PlanInputSchema.safeParse(rawCandidate);
    if (!parsed.success) {
      return res.status(400).json({
        ok: false,
        error: 'validation_error',
        issues: parsed.error.issues,
      });
    }

    try {
      const result = await planJourneyWithFallback(db, parsed.data, { fetchFn: opts.fetchFn });
      return res.status(200).json(result);
    } catch (err) {
      return res.status(400).json({ ok: false, error: 'planning_error', message: err.message });
    }
  }

  router.get('/plan', handlePlanRequest);
  router.post('/plan', handlePlanRequest);

  router.get('/routes', (req, res) => {
    const corridor = String(req.query.corridor || '').trim();
    const q = String(req.query.q || '').trim();
    const normQ = normalizeText(q);
    const includeCity = req.query.includeCity === '1' || req.query.includeCity === 'true';

    const corridors = db
      .prepare('SELECT slug, wp_page_id, title_lt, title_json, route_numbers_json, source_url, raw_notes_lt FROM corridors ORDER BY slug ASC')
      .all();

    const routes = db
      .prepare(
        `SELECT route_id, agency_id, route_short_name, route_long_name, route_type,
                route_color, route_text_color, corridor_slug, norm_name
         FROM routes
         WHERE (? = 1 OR COALESCE(agency_id, '53') != 'judu_vilnius')
           AND (? = '' OR corridor_slug = ?)
           AND (? = '' OR norm_name LIKE ? OR UPPER(route_short_name) LIKE UPPER(?))`,
      )
      .all(includeCity ? 1 : 0, corridor, corridor, q, `%${normQ}%`, `%${q}%`)
      .sort(naturalRouteSort);

    return res.status(200).json({ ok: true, corridors, routes, count: routes.length });
  });

  router.get('/routes/:routeId', (req, res) => {
    const detail = getRouteDetailData(db, req.params.routeId);
    if (!detail) {
      return res.status(404).json({ ok: false, error: 'route_not_found' });
    }
    return res.status(200).json({ ok: true, ...detail });
  });

  router.get('/stops/:stopId/qr.svg', (req, res) => {
    const stop = db
      .prepare('SELECT stop_id, stop_name FROM stops WHERE stop_id = ?')
      .get(String(req.params.stopId || '').trim());
    if (!stop) {
      return res.status(404).type('text/plain').send('Stop not found');
    }
    const lang = String(req.query.lang || 'lt').trim().toLowerCase();
    const safeLang = ['lt', 'en', 'ru', 'pl', 'de', 'fr', 'es', 'it'].includes(lang) ? lang : 'lt';
    const targetUrl = `${baseUrl}/${safeLang}/stop/${encodeURIComponent(stop.stop_id)}`;
    const svg = generateQrSvg(targetUrl, { label: `QR code for ${stop.stop_name}`, size: 240 });
    return res.status(200).type('image/svg+xml; charset=utf-8').send(svg);
  });

  router.get('/stops/:stopId', (req, res) => {
    const detail = getStopDetailData(db, req.params.stopId, req.query.date);
    if (!detail) {
      return res.status(404).json({ ok: false, error: 'stop_not_found' });
    }
    return res.status(200).json({
      ok: true,
      ...detail,
      qrSvgUrl: `/api/stops/${encodeURIComponent(detail.stop.stop_id)}/qr.svg`,
    });
  });

  router.get('/announcements', (req, res) => {
    const activeParam = String(req.query.active || '').trim().toLowerCase();
    const severity = String(req.query.severity || '').trim();
    const corridor = String(req.query.corridor || '').trim();
    const routeFilter = String(req.query.route || '').trim().toUpperCase();
    const q = String(req.query.q || '').trim().toLowerCase();

    const activeFlag = activeParam === '1' || activeParam === 'true' ? 1 : activeParam === '0' || activeParam === 'false' ? 0 : -1;

    let rows = db
      .prepare(
        `SELECT id, wp_post_id, slug, published_at, updated_at, title_lt, summary_lt, body_html_lt,
                severity, affected_routes_json, affected_corridor, is_active, effective_from,
                effective_until, source_url, translations_json, created_by
         FROM announcements
         WHERE (? = -1 OR is_active = ?)
           AND (? = '' OR severity = ?)
           AND (? = '' OR affected_corridor = ?)
         ORDER BY published_at DESC`,
      )
      .all(activeFlag, activeFlag, severity, severity, corridor, corridor);

    if (routeFilter) {
      rows = rows.filter((r) => {
        try {
          const arr = JSON.parse(r.affected_routes_json || '[]').map((x) => String(x).toUpperCase());
          return arr.includes(routeFilter);
        } catch {
          return false;
        }
      });
    }

    if (q) {
      rows = rows.filter(
        (r) =>
          String(r.title_lt || '').toLowerCase().includes(q) ||
          String(r.summary_lt || '').toLowerCase().includes(q) ||
          String(r.affected_routes_json || '').toLowerCase().includes(q),
      );
    }

    return res.status(200).json({ ok: true, announcements: rows, count: rows.length });
  });

  router.get('/info', (_req, res) => {
    const pages = db.prepare('SELECT * FROM site_pages ORDER BY category ASC, slug ASC').all();
    const monthlyPasses = db.prepare('SELECT * FROM monthly_passes ORDER BY id ASC').all();
    const tariffRules = db.prepare('SELECT * FROM tariff_rules ORDER BY effective_from DESC').all();
    const contradictions = db.prepare('SELECT * FROM data_contradictions ORDER BY id ASC').all();
    const auditMeta = db.prepare('SELECT * FROM site_audit_meta ORDER BY key ASC').all();
    return res.status(200).json({
      ok: true,
      pages,
      monthlyPasses,
      tariffRules,
      contradictions,
      auditMeta,
    });
  });

  router.get('/passes', (_req, res) => {
    const monthlyPasses = db.prepare('SELECT * FROM monthly_passes ORDER BY id ASC').all();
    const tariffRules = db.prepare('SELECT * FROM tariff_rules ORDER BY effective_from DESC').all();
    return res.status(200).json({ ok: true, monthlyPasses, tariffRules });
  });

  router.post('/lost-found', lostFoundLimiter, async (req, res) => {
    if (!isSameOriginBrowserPost(req)) {
      return res.status(403).json({ ok: false, error: 'cross_origin_forbidden' });
    }
    const body = req.body || {};
    const shield = verifyLostFoundSubmission(body, { env: opts.env || process.env });
    if (!shield.allow) {
      return res.status(200).json({
        ok: true,
        ticket: {
          refCode: generateSyntheticRefCode(),
          status: 'submitted',
          emailStatus: 'recorded',
          itemCategory: String(body.itemCategory || 'other'),
          lostDate: String(body.lostDate || getVilniusNow().dateStr),
        },
      });
    }

    const burst = contactLimiter.check(body);
    if (!burst.allowed) {
      return res.status(429).json({
        ok: false,
        error: 'rate_limit_exceeded',
        retryAfterSec: burst.retryAfterSec,
      });
    }

    try {
      const result = await submitLostFoundTicket(db, body, {
        clientIp: req.ip || req.socket?.remoteAddress || '',
        env: opts.env || process.env,
        sendMailFn: opts.sendMailFn,
      });
      return res.status(201).json({
        ok: true,
        ticket: result.ticket,
        deduplicated: result.deduplicated,
      });
    } catch (err) {
      if (err?.name === 'ZodError') {
        return res.status(400).json({
          ok: false,
          error: 'validation_error',
          issues: err.issues,
          message: err.issues.map((i) => i.message).join('; '),
        });
      }
      return res.status(400).json({ ok: false, error: 'lost_found_error', message: err.message });
    }
  });

  router.get('/lost-found/:refCode', (req, res) => {
    const ticket = getLostFoundTicket(db, req.params.refCode);
    if (!ticket) {
      return res.status(404).json({ ok: false, error: 'not_found' });
    }
    return res.status(200).json({ ok: true, ticket });
  });

  return router;
}
