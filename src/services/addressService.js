import proj4 from 'proj4';
import {
  expandLithuanianQueryVariants,
  haversineKm,
  naturalRouteSort,
  normalizeText
} from '../utils/normalize.js';

const LKS94_PROJ =
  '+proj=tmerc +lat_0=0 +lon_0=24 +k=0.9998 +x_0=500000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs';

const RC_SETTLEMENT_ENDPOINT =
  'https://get.data.gov.lt/datasets/gov/rc/ar/gyvenamojivietove/GyvenamojiVietove';
const RC_STREET_ENDPOINT =
  'https://get.data.gov.lt/datasets/gov/rc/ar/gatve/Gatve';
const PHOTON_ENDPOINT = 'https://photon.komoot.io/api/';

export const VILNIUS_BBOX = {
  minLon: 24.5,
  minLat: 54.3,
  maxLon: 26.05,
  maxLat: 55.25
};
const VILNIUS_CENTER = { lat: 54.6872, lon: 25.2797 };
const MAX_POI_STOP_DIST_M = 15_000;

const CACHE_MAX_ENTRIES = 200;
const CACHE_TTL_MS = 15 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 2500;

const liveRcCache = new Map();
const livePoiCache = new Map();

const KIND_WEIGHT = {
  hub: -1,
  stop: 0,
  settlement: 1,
  street: 2,
  building: 3,
  poi: 4,
  business: 5
};

const VILNIUS_QUERY_RE = /^(?:vilni|wiln|вильн)/i;

/** Clear the in-memory live POI cache (useful for testing). */
export function clearLivePoiCache() {
  livePoiCache.clear();
}

/** Clear the in-memory live RC and POI LRU caches (useful for testing). */
export function clearLiveRcCache() {
  liveRcCache.clear();
  livePoiCache.clear();
}

/** Check whether WGS84 coordinates fall strictly within the Vilnius City + District bounding box. */
export function isWithinVilniusBbox(lat, lon) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= VILNIUS_BBOX.minLat &&
    lat <= VILNIUS_BBOX.maxLat &&
    lon >= VILNIUS_BBOX.minLon &&
    lon <= VILNIUS_BBOX.maxLon
  );
}

/** Encode external coordinates + safe display label into a compact coord place identifier. */
export function buildCoordPlaceId(lat, lon, label) {
  const safeLabel = String(label || '')
    .replace(/[|\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return `coord:${Number(lat).toFixed(6)},${Number(lon).toFixed(6)}|${safeLabel}`;
}

/**
 * Sanitize arbitrary user query into safe FTS5 prefix MATCH expression.
 * Strips all FTS5 operators/syntax so malformed input never throws an FTS syntax error.
 */
export function buildSafeFtsQuery(query) {
  const norm = normalizeText(query);
  if (!norm) return { norm: '', tokens: [], ftsQuery: '' };
  const tokens = norm.split(/\s+/).filter((t) => /^[a-z0-9]+$/.test(t));
  if (tokens.length === 0) return { norm: '', tokens: [], ftsQuery: '' };
  const ftsQuery = tokens.map((t) => `"${t}"*`).join(' ');
  return { norm, tokens, ftsQuery };
}

function computeMatchTier(normLabel, normQuery, tokens) {
  if (normLabel === normQuery) return 0;
  if (normLabel.startsWith(normQuery)) return 1;
  const words = normLabel.split(' ');
  if (tokens.length > 0 && tokens.every((tok) => words.some((w) => w.startsWith(tok)))) {
    return 2;
  }
  return 3;
}

function scorePlaceMatch(normLabel, normQuery, tokens, kind, directionCount = 1, variantSpecs = []) {
  let matchTier = computeMatchTier(normLabel, normQuery, tokens);
  let viaVariant = 0;
  if (matchTier === 3 && variantSpecs.length > 0) {
    for (const v of variantSpecs) {
      const vt = computeMatchTier(normLabel, v.norm, v.tokens);
      if (vt < matchTier) {
        matchTier = vt;
        viaVariant = 1;
        if (matchTier === 0) break;
      }
    }
  }
  const kindRank = KIND_WEIGHT[kind] ?? 4;
  return [matchTier, viaVariant, kindRank, -Math.min(directionCount || 1, 999), normLabel.length, normLabel];
}

function compareRankTuples(a, b) {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return 0;
}

function groupStopRows(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = row.norm_name;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  const out = [];
  for (const group of groups.values()) {
    const primary = group[0];
    const lat = group.reduce((acc, s) => acc + s.stop_lat, 0) / group.length;
    const lon = group.reduce((acc, s) => acc + s.stop_lon, 0) / group.length;
    let spreadM = 0;
    if (group.length > 1) {
      for (let i = 0; i < group.length; i += 1) {
        for (let j = i + 1; j < group.length; j += 1) {
          const dm = Math.round(
            haversineKm(group[i].stop_lat, group[i].stop_lon, group[j].stop_lat, group[j].stop_lon) * 1000
          );
          if (dm > spreadM) spreadM = dm;
        }
      }
    }
    out.push({
      source: 'stop',
      id: `stop:${primary.stop_id}`,
      stopId: primary.stop_id,
      stopIds: group.map((s) => s.stop_id),
      kind: 'stop',
      label: primary.stop_name,
      normLabel: primary.norm_name,
      lat,
      lon,
      directionCount: group.length,
      spreadM,
      routes: []
    });
  }
  return out;
}

function dedupeRcResults(items) {
  const bestByKey = new Map();
  for (const item of items) {
    const key = `${item.kind}:${item.normLabel}`;
    const prev = bestByKey.get(key);
    if (!prev) {
      bestByKey.set(key, item);
      continue;
    }
    const prevDist = prev.nearestStopDistM ?? Number.POSITIVE_INFINITY;
    const curDist = item.nearestStopDistM ?? Number.POSITIVE_INFINITY;
    if (curDist < prevDist) {
      bestByKey.set(key, item);
    }
  }
  return Array.from(bestByKey.values());
}

function attachRoutesToStopResults(db, results) {
  const stopItems = results.filter((r) => r.source === 'stop' && Array.isArray(r.stopIds) && r.stopIds.length > 0);
  if (stopItems.length === 0) return results;

  const allStopIds = Array.from(new Set(stopItems.flatMap((s) => s.stopIds)));
  if (allStopIds.length === 0) return results;

  const placeholders = allStopIds.map(() => '?').join(',');
  const rows = db
    .prepare(`
      SELECT DISTINCT st.stop_id, r.route_short_name
      FROM stop_times st
      JOIN trips t ON t.trip_id = st.trip_id
      JOIN routes r ON r.route_id = t.route_id
      WHERE st.stop_id IN (${placeholders})
    `)
    .all(...allStopIds);

  const byStopId = new Map();
  for (const row of rows) {
    if (!row.route_short_name) continue;
    if (!byStopId.has(row.stop_id)) byStopId.set(row.stop_id, new Set());
    byStopId.get(row.stop_id).add(row.route_short_name);
  }

  for (const item of stopItems) {
    const combined = new Set();
    for (const sid of item.stopIds) {
      const set = byStopId.get(sid);
      if (set) {
        for (const rShort of set) combined.add(rShort);
      }
    }
    item.routes = Array.from(combined).sort(naturalRouteSort).slice(0, 6);
  }
  return results;
}

function mapRcRow(row) {
  return {
    source: 'rc',
    id: `rc:${row.rc_id}`,
    rcId: row.rc_id,
    kind: row.kind,
    label: row.label,
    normLabel: row.norm_label,
    municipality: row.municipality,
    seniunija: row.seniunija || null,
    settlement: row.settlement || null,
    street: row.street || null,
    houseNr: row.house_nr || null,
    postalCode: row.postal_code || null,
    lat: row.lat,
    lon: row.lon,
    nearestStopId: row.nearest_stop_id || null,
    nearestStopDistM: row.nearest_stop_dist_m ?? null
  };
}

function queryLocalStops(db, ftsQuery, norm, fetchLimit) {
  const ftsRows = db
    .prepare(`
      SELECT s.stop_id, s.stop_name, s.norm_name, s.stop_lat, s.stop_lon
      FROM stops_fts f
      JOIN stops s ON s.stop_id = f.stop_id
      WHERE stops_fts MATCH ?
      LIMIT ?
    `)
    .all(ftsQuery, fetchLimit);

  if (ftsRows.length > 0) return ftsRows;

  return db
    .prepare(`
      SELECT stop_id, stop_name, norm_name, stop_lat, stop_lon
      FROM stops
      WHERE norm_name LIKE ?
      LIMIT ?
    `)
    .all(`%${norm}%`, fetchLimit);
}

function queryLocalRc(db, ftsQuery, norm, fetchLimit) {
  const ftsRows = db
    .prepare(`
      SELECT r.rc_id, r.kind, r.label, r.norm_label, r.municipality, r.seniunija,
             r.settlement, r.street, r.house_nr, r.postal_code, r.lat, r.lon,
             r.nearest_stop_id, r.nearest_stop_dist_m
      FROM rc_addresses_fts f
      JOIN rc_addresses r ON r.rc_id = f.rc_id
      WHERE rc_addresses_fts MATCH ?
      LIMIT ?
    `)
    .all(ftsQuery, fetchLimit);

  if (ftsRows.length > 0) return ftsRows;

  return db
    .prepare(`
      SELECT rc_id, kind, label, norm_label, municipality, seniunija,
             settlement, street, house_nr, postal_code, lat, lon,
             nearest_stop_id, nearest_stop_dist_m
      FROM rc_addresses
      WHERE norm_label LIKE ?
      LIMIT ?
    `)
    .all(`%${norm}%`, fetchLimit);
}

function lruGetFrom(cacheMap, key) {
  const entry = cacheMap.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cacheMap.delete(key);
    return null;
  }
  cacheMap.delete(key);
  cacheMap.set(key, entry);
  return entry.value;
}

function lruSetInto(cacheMap, key, value) {
  if (cacheMap.has(key)) {
    cacheMap.delete(key);
  } else if (cacheMap.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = cacheMap.keys().next().value;
    if (oldestKey !== undefined) cacheMap.delete(oldestKey);
  }
  cacheMap.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

function findNearestStopForCoords(db, lat, lon) {
  if (!db || !isWithinVilniusBbox(lat, lon)) return null;
  const latDelta = 0.14;
  const lonDelta = 0.24;
  let rows = [];
  try {
    rows = db
      .prepare(`
        SELECT stop_id, stop_lat, stop_lon
        FROM stops
        WHERE stop_lat BETWEEN ? AND ?
          AND stop_lon BETWEEN ? AND ?
      `)
      .all(lat - latDelta, lat + latDelta, lon - lonDelta, lon + lonDelta);
  } catch {
    return null;
  }
  if (rows.length === 0) {
    try {
      const anyStop = db.prepare('SELECT 1 FROM stops LIMIT 1').get();
      if (anyStop) return { stopId: null, distM: null, tooFar: true };
    } catch {
      // ignore if stops missing
    }
    return null;
  }
  let bestStopId = null;
  let bestKm = Infinity;
  for (const s of rows) {
    const km = haversineKm(lat, lon, s.stop_lat, s.stop_lon);
    if (km < bestKm) {
      bestKm = km;
      bestStopId = s.stop_id;
    }
  }
  const distM = Math.round(bestKm * 1000);
  if (distM > MAX_POI_STOP_DIST_M) {
    return { stopId: bestStopId, distM, tooFar: true };
  }
  return { stopId: bestStopId, distM, tooFar: false };
}

function extractCoordinates(item) {
  if (Number.isFinite(item.lat) && Number.isFinite(item.lon)) {
    return { lat: item.lat, lon: item.lon };
  }
  const x = Number(item.koord_x ?? item.x);
  const y = Number(item.koord_y ?? item.y);
  if (Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) > 1000 && Math.abs(y) > 1000) {
    const [lon, lat] = proj4(LKS94_PROJ, 'WGS84', [y > 1000000 ? x : y, y > 1000000 ? y : x]);
    return { lat, lon };
  }
  return { lat: null, lon: null };
}

function normalizeLiveRcItem(item, kind) {
  const name = item.pavadinimas || item.name || item.label || '';
  const municipality =
    item.savivaldybe?.pavadinimas || item.savivaldybe || item.municipality || 'Vilniaus r. sav.';
  const rawId = item._id || item.kodas || item.gyv_kodas || item.gat_kodas || normalizeText(name);
  const label = kind === 'street' && item.gyvenviete
    ? `${name}, ${item.gyvenviete?.pavadinimas || item.gyvenviete}`
    : String(name);
  const { lat, lon } = extractCoordinates(item);
  return {
    source: 'rc_live',
    id: `rc:${rawId}`,
    rcId: String(rawId),
    kind,
    label,
    normLabel: normalizeText(label),
    municipality: String(municipality),
    lat,
    lon
  };
}

async function fetchJsonWithTimeout(url, fetchFn, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' }
    });
    if (!res || !res.ok) return [];
    const data = await res.json();
    if (Array.isArray(data)) return data;
    if (Array.isArray(data?._data)) return data._data;
    return [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Bounded (default 2.5s) live Registrų Centras API fallback.
 * Only queries external endpoints when local rc_addresses returns 0 hits.
 * Uses an in-memory LRU cache (max 200 entries, 15-minute TTL).
 */
export async function liveRcFallback(query, opts = {}) {
  const { norm, tokens, ftsQuery } = buildSafeFtsQuery(query);
  if (!norm) return [];

  const {
    db = null,
    fetchFn = globalThis.fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    limit = 8,
    skipLocalCheck = false
  } = opts;

  if (db && !skipLocalCheck) {
    const localHits = queryLocalRc(db, ftsQuery, norm, 1);
    if (localHits.length > 0) return [];
  }

  const cacheKey = `${norm}:${limit}`;
  const cached = lruGetFrom(liveRcCache, cacheKey);
  if (cached) return cached;

  if (typeof fetchFn !== 'function') return [];

  const encoded = encodeURIComponent(String(query).trim());
  const settlementUrl = `${RC_SETTLEMENT_ENDPOINT}?pavadinimas__contains=${encoded}&limit=${limit}`;
  const streetUrl = `${RC_STREET_ENDPOINT}?pavadinimas__contains=${encoded}&limit=${limit}`;

  const [settlements, streets] = await Promise.all([
    fetchJsonWithTimeout(settlementUrl, fetchFn, timeoutMs),
    fetchJsonWithTimeout(streetUrl, fetchFn, timeoutMs)
  ]);

  const combined = [
    ...settlements.map((item) => normalizeLiveRcItem(item, 'settlement')),
    ...streets.map((item) => normalizeLiveRcItem(item, 'street'))
  ]
    .filter((item) => item.label && item.normLabel)
    .sort((a, b) =>
      compareRankTuples(
        scorePlaceMatch(a.normLabel, norm, tokens, a.kind),
        scorePlaceMatch(b.normLabel, norm, tokens, b.kind)
      )
    )
    .slice(0, limit);

  lruSetInto(liveRcCache, cacheKey, combined);
  return combined;
}

function normalizePhotonFeature(feature) {
  const coords = feature?.geometry?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const lon = Number(coords[0]);
  const lat = Number(coords[1]);
  if (!isWithinVilniusBbox(lat, lon)) return null;

  const props = feature?.properties || {};
  const countryCode = String(props.countrycode || '').trim().toUpperCase();
  if (countryCode && countryCode !== 'LT') return null;

  const rawName = String(props.name || '').trim();
  const street = String(props.street || '').trim();
  const houseNr = String(props.housenumber || '').trim();
  const city = String(props.city || props.town || props.village || props.municipality || props.county || '').trim();
  const streetAddr = street ? (houseNr ? `${street} ${houseNr}` : street) : '';

  let label = rawName;
  let kind = 'poi';
  let subtitleParts = [];

  if (!label && streetAddr) {
    label = streetAddr;
    kind = houseNr ? 'building' : 'street';
    if (city && city !== label) subtitleParts.push(city);
  } else if (label) {
    if (props.osm_key === 'highway' && !houseNr && !street) {
      kind = 'street';
    } else if (props.osm_key === 'place' && !streetAddr) {
      kind = 'settlement';
    } else {
      kind = 'poi';
    }
    if (streetAddr && normalizeText(streetAddr) !== normalizeText(label)) {
      subtitleParts.push(streetAddr);
    }
    if (city && normalizeText(city) !== normalizeText(label)) {
      subtitleParts.push(city);
    }
  } else {
    return null;
  }

  const subtitle = subtitleParts.join(', ');
  const idLabel =
    streetAddr && !label.includes(streetAddr)
      ? `${label} — ${streetAddr}${city ? `, ${city}` : ''}`
      : subtitle
        ? `${label}, ${subtitle}`
        : label;

  return {
    source: 'osm_photon',
    id: buildCoordPlaceId(lat, lon, idLabel),
    kind,
    label,
    normLabel: normalizeText(label),
    subtitle: subtitle || null,
    municipality: city || 'Vilniaus regionas',
    street: street || null,
    houseNr: houseNr || null,
    lat,
    lon
  };
}

/**
 * Bounded (default 2.5s) live OpenStreetMap Photon POI/business/house-number geocoder
 * strictly constrained to the Vilnius City + District bounding box and LT countrycode.
 */
export async function livePoiFallback(query, opts = {}) {
  const { norm, tokens } = buildSafeFtsQuery(query);
  if (!norm) return [];

  const {
    db = null,
    fetchFn = globalThis.fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    limit = 8
  } = opts;

  if (typeof fetchFn !== 'function') return [];

  const cacheKey = `${norm}:${limit}`;
  let baseItems = lruGetFrom(livePoiCache, cacheKey);

  if (!baseItems) {
    const fetchLimit = Math.max(limit * 2, 12);
    const bboxParam = `${VILNIUS_BBOX.minLon},${VILNIUS_BBOX.minLat},${VILNIUS_BBOX.maxLon},${VILNIUS_BBOX.maxLat}`;
    const url =
      `${PHOTON_ENDPOINT}?q=${encodeURIComponent(String(query).trim())}` +
      `&bbox=${bboxParam}&lat=${VILNIUS_CENTER.lat}&lon=${VILNIUS_CENTER.lon}&limit=${fetchLimit}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(url, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'VRAP-Transit-Planner/1.0 (https://vrap.mpro.site)'
        }
      });
      if (!res || !res.ok) return [];
      const data = await res.json();
      const features = Array.isArray(data?.features) ? data.features : [];
      const deduped = new Map();
      for (const feat of features) {
        const item = normalizePhotonFeature(feat);
        if (!item) continue;
        const key = `${item.normLabel}|${normalizeText(item.subtitle || '')}`;
        if (!deduped.has(key)) deduped.set(key, item);
      }
      baseItems = Array.from(deduped.values())
        .sort((a, b) =>
          compareRankTuples(
            scorePlaceMatch(a.normLabel, norm, tokens, a.kind),
            scorePlaceMatch(b.normLabel, norm, tokens, b.kind)
          )
        )
        .slice(0, Math.max(limit, 8));
      lruSetInto(livePoiCache, cacheKey, baseItems);
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  const enriched = [];
  for (const item of baseItems) {
    const nearest = findNearestStopForCoords(db, item.lat, item.lon);
    if (nearest?.tooFar) continue;
    enriched.push({
      ...item,
      nearestStopId: nearest?.stopId || null,
      nearestStopDistM: nearest?.distM ?? null
    });
    if (enriched.length >= limit) break;
  }
  return enriched;
}

/**
 * Search local active Vilnius City + District Registrų Centras JAR business entities (jar_entities_fts).
 */
export function searchJarEntities(db, query, opts = {}) {
  if (!db) return [];
  const limit = Math.max(1, Math.min(Number(opts.limit) || 6, 30));
  const { norm, tokens, ftsQuery } = buildSafeFtsQuery(query);
  if (!norm || !ftsQuery) return [];

  const fetchWindow = Math.max(limit * 4, 24);
  let rows = [];
  try {
    rows = db
      .prepare(`
        SELECT j.ja_kodas, j.name, j.norm_name, j.address, j.norm_address, j.municipality,
               j.street, j.house_nr, j.postal_code, j.lat, j.lon,
               j.nearest_stop_id, j.nearest_stop_dist_m
        FROM jar_entities_fts f
        JOIN jar_entities j ON j.ja_kodas = f.ja_kodas
        WHERE jar_entities_fts MATCH ?
        LIMIT ?
      `)
      .all(ftsQuery, fetchWindow);

    if (rows.length === 0) {
      rows = db
        .prepare(`
          SELECT ja_kodas, name, norm_name, address, norm_address, municipality,
                 street, house_nr, postal_code, lat, lon,
                 nearest_stop_id, nearest_stop_dist_m
          FROM jar_entities
          WHERE norm_name LIKE ?
          LIMIT ?
        `)
        .all(`%${norm}%`, fetchWindow);
    }
  } catch {
    return [];
  }

  return rows
    .map((r) => ({
      source: 'jar',
      id: `jar:${r.ja_kodas}`,
      jaKodas: r.ja_kodas,
      kind: 'business',
      label: r.name,
      normLabel: r.norm_name,
      subtitle: r.address,
      municipality: r.municipality,
      street: r.street || null,
      houseNr: r.house_nr || null,
      postalCode: r.postal_code || null,
      lat: Number.isFinite(r.lat) ? r.lat : null,
      lon: Number.isFinite(r.lon) ? r.lon : null,
      nearestStopId: r.nearest_stop_id || null,
      nearestStopDistM: r.nearest_stop_dist_m ?? null
    }))
    .sort((a, b) =>
      compareRankTuples(
        scorePlaceMatch(a.normLabel, norm, tokens, 'business'),
        scorePlaceMatch(b.normLabel, norm, tokens, 'business')
      )
    )
    .slice(0, limit);
}

/**
 * Unified fast search across stops (stops_fts) and rc_addresses (rc_addresses_fts),
 * ranked with exact/prefix matches first and sanitized against FTS5 operator syntax.
 */
export function searchPlaces(db, query, opts = {}) {
  const limit = Math.max(1, Math.min(Number(opts.limit) || 12, 50));
  const rawQuery = String(query || '').trim();
  const { norm, tokens, ftsQuery } = buildSafeFtsQuery(query);
  if (!ftsQuery) return [];

  const isVilniusStem = VILNIUS_QUERY_RE.test(norm) || VILNIUS_QUERY_RE.test(rawQuery);
  const stopFts = isVilniusStem ? '"vilni"*' : ftsQuery;

  const fetchWindow = Math.max(limit * 4, 40);
  const stopMap = new Map();
  const rcMap = new Map();
  for (const r of queryLocalStops(db, stopFts, isVilniusStem ? 'vilni' : norm, fetchWindow)) {
    if (!stopMap.has(r.stop_id)) stopMap.set(r.stop_id, r);
  }
  for (const r of queryLocalRc(db, ftsQuery, norm, fetchWindow)) {
    if (!rcMap.has(r.rc_id)) rcMap.set(r.rc_id, r);
  }

  const variantSpecs = [];
  if (!isVilniusStem && norm.length >= 4 && (stopMap.size === 0 || rcMap.size === 0 || stopMap.size + rcMap.size < limit)) {
    const seenFts = new Set([ftsQuery]);
    for (const variant of expandLithuanianQueryVariants(norm)) {
      const parsed = buildSafeFtsQuery(variant);
      if (!parsed.ftsQuery || seenFts.has(parsed.ftsQuery)) continue;
      seenFts.add(parsed.ftsQuery);
      variantSpecs.push(parsed);

      if (stopMap.size < limit) {
        for (const r of queryLocalStops(db, parsed.ftsQuery, parsed.norm, fetchWindow)) {
          if (!stopMap.has(r.stop_id)) stopMap.set(r.stop_id, r);
        }
      }
      if (rcMap.size < limit) {
        for (const r of queryLocalRc(db, parsed.ftsQuery, parsed.norm, fetchWindow)) {
          if (!rcMap.has(r.rc_id)) rcMap.set(r.rc_id, r);
        }
      }
      if (stopMap.size > 0 && rcMap.size > 0 && stopMap.size + rcMap.size >= limit * 2) {
        break;
      }
    }
  }

  const groupedStops = groupStopRows(Array.from(stopMap.values()));
  const mappedRc = dedupeRcResults(Array.from(rcMap.values()).map(mapRcRow));

  const hasHubStop = isVilniusStem
    && db.prepare("SELECT 1 FROM stops WHERE norm_name IN ('vilniaus autobusu stotis', 'antakalnio ziedas', 'pramogu arena') LIMIT 1").get();
  const virtualHub = hasHubStop
    ? [{
        source: 'hub',
        id: 'hub:vilnius',
        stopId: null,
        stopIds: [],
        kind: 'hub',
        label: 'Vilnius (Stotis, Antakalnis, Spaudos rūmai, Pramogų arena)',
        normLabel: 'vilnius',
        lat: 54.6872,
        lon: 25.2797,
        directionCount: 999
      }]
    : [];

  const all = [...virtualHub, ...groupedStops, ...mappedRc];
  const rankNorm = isVilniusStem ? 'vilnia' : norm;
  const rankTokens = isVilniusStem ? ['vilni'] : tokens;
  all.sort((a, b) =>
    compareRankTuples(
      scorePlaceMatch(a.normLabel, a.kind === 'hub' ? 'vilnius' : rankNorm, rankTokens, a.kind, a.directionCount, variantSpecs),
      scorePlaceMatch(b.normLabel, b.kind === 'hub' ? 'vilnius' : rankNorm, rankTokens, b.kind, b.directionCount, variantSpecs)
    )
  );

  return attachRoutesToStopResults(db, all.slice(0, limit));
}

function dedupeLocalStops(rawLocal, limit) {
  const seenNormStops = new Set();
  const out = [];
  for (const item of rawLocal) {
    if (item.source === 'stop') {
      const normKey = item.normLabel || normalizeText(item.label || '');
      if (seenNormStops.has(normKey)) continue;
      seenNormStops.add(normKey);
      const preferredStopId =
        (Array.isArray(item.stopIds) && item.stopIds.find((id) => !String(id).startsWith('judu_'))) ||
        item.stopId;
      out.push({
        ...item,
        stopId: preferredStopId,
        id: `stop:${preferredStopId}`
      });
    } else {
      out.push(item);
    }
    if (out.length >= limit) break;
  }
  return out;
}

function isDuplicateJarAgainstExternal(jarItem, externalItems) {
  const jarStreet = normalizeText(jarItem.street || '');
  const jarHouse = normalizeText(jarItem.houseNr || '');
  const jarToks = jarItem.normLabel.split(' ').filter(Boolean);
  const jarFirstTok = jarToks[0] || '';
  for (const ext of externalItems) {
    if (ext.normLabel === jarItem.normLabel && normalizeText(ext.subtitle || '') === normalizeText(jarItem.subtitle || '')) {
      return true;
    }
    const extStreet = normalizeText(ext.street || '');
    const extHouse = normalizeText(ext.houseNr || '');
    const extFirstTok = (ext.normLabel || '').split(' ').filter(Boolean)[0] || '';
    if (
      jarStreet &&
      jarHouse &&
      extStreet === jarStreet &&
      extHouse === jarHouse &&
      jarFirstTok.length >= 3 &&
      jarFirstTok === extFirstTok
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Unified async place search across local stops/RC, local JAR businesses, and live bounded
 * external fallbacks (OSM Photon Vilnius bbox + RC Spinta).
 */
export async function searchPlacesWithExternal(db, query, opts = {}) {
  const q = String(query || '').trim();
  const limit = Math.max(1, Math.min(Number(opts.limit) || 12, 50));
  if (!q) return [];

  const { norm, tokens } = buildSafeFtsQuery(q);
  const rawLocal = searchPlaces(db, q, { limit: Math.max(limit * 2, 20) });
  const local = dedupeLocalStops(rawLocal, limit);

  const variantSpecs = norm.length >= 4
    ? expandLithuanianQueryVariants(norm).map((v) => buildSafeFtsQuery(v)).filter((v) => v.norm)
    : [];
  const hasStrongLocalMatch = local.some((item) => {
    if (computeMatchTier(item.normLabel || '', norm, tokens) <= 1) return true;
    return variantSpecs.some((v) => computeMatchTier(item.normLabel || '', v.norm, v.tokens) <= 1);
  });

  const hasDigit = /\d/.test(q);
  const hasRc = local.some((p) => p.source === 'rc' || p.source === 'rc_live');
  const jarHits = searchJarEntities(db, q, { limit: Math.min(limit, 6) });

  let poiResults = [];
  if (q.length >= 3 && opts.enableLiveExternal !== false && (!hasStrongLocalMatch || hasDigit || local.length === 0)) {
    poiResults = await livePoiFallback(q, { db, limit: Math.min(limit, 8), fetchFn: opts.fetchFn });
  }

  let rcLiveResults = [];
  if (!hasRc && poiResults.length === 0 && q.length >= 3 && opts.enableLiveExternal !== false) {
    rcLiveResults = await liveRcFallback(q, { db, limit: Math.min(limit, 8), fetchFn: opts.fetchFn });
  }

  const dedupedJar = jarHits.filter((j) => !isDuplicateJarAgainstExternal(j, poiResults));

  let merged;
  if (hasDigit && poiResults.length > 0) {
    const exactBuildings = poiResults.filter((p) => p.kind === 'building');
    const otherPois = poiResults.filter((p) => p.kind !== 'building');
    merged = [...exactBuildings, ...local, ...otherPois, ...dedupedJar, ...rcLiveResults];
  } else {
    merged = [...local, ...poiResults, ...dedupedJar, ...rcLiveResults];
  }

  return merged.slice(0, limit);
}
