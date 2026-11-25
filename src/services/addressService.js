import proj4 from 'proj4';
import { normalizeText } from '../utils/normalize.js';

const LKS94_PROJ =
  '+proj=tmerc +lat_0=0 +lon_0=24 +k=0.9998 +x_0=500000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs';

const RC_SETTLEMENT_ENDPOINT =
  'https://get.data.gov.lt/datasets/gov/rc/ar/gyvenamojivietove/GyvenamojiVietove';
const RC_STREET_ENDPOINT =
  'https://get.data.gov.lt/datasets/gov/rc/ar/gatve/Gatve';

const CACHE_MAX_ENTRIES = 200;
const CACHE_TTL_MS = 15 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 2500;

const liveRcCache = new Map();

const KIND_WEIGHT = {
  hub: -1,
  stop: 0,
  settlement: 1,
  street: 2,
  building: 3
};

const VILNIUS_QUERY_RE = /^(?:vilni|wiln|вильн)/i;

/** Clear the in-memory live RC fallback LRU cache (useful for testing). */
export function clearLiveRcCache() {
  liveRcCache.clear();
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

function scorePlaceMatch(normLabel, normQuery, tokens, kind, directionCount = 1) {
  let matchTier = 3;
  if (normLabel === normQuery) {
    matchTier = 0;
  } else if (normLabel.startsWith(normQuery)) {
    matchTier = 1;
  } else {
    const words = normLabel.split(' ');
    if (tokens.every((tok) => words.some((w) => w.startsWith(tok)))) {
      matchTier = 2;
    }
  }
  const kindRank = KIND_WEIGHT[kind] ?? 4;
  return [matchTier, kindRank, -Math.min(directionCount || 1, 999), normLabel.length, normLabel];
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
      directionCount: group.length
    });
  }
  return out;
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

function lruGet(key) {
  const entry = liveRcCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    liveRcCache.delete(key);
    return null;
  }
  // Refresh LRU recency
  liveRcCache.delete(key);
  liveRcCache.set(key, entry);
  return entry.value;
}

function lruSet(key, value) {
  if (liveRcCache.has(key)) {
    liveRcCache.delete(key);
  } else if (liveRcCache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = liveRcCache.keys().next().value;
    if (oldestKey !== undefined) liveRcCache.delete(oldestKey);
  }
  liveRcCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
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
  const cached = lruGet(cacheKey);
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

  lruSet(cacheKey, combined);
  return combined;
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
  const stopRows = queryLocalStops(db, stopFts, isVilniusStem ? 'vilni' : norm, fetchWindow);
  const rcRows = queryLocalRc(db, ftsQuery, norm, fetchWindow);

  const groupedStops = groupStopRows(stopRows);
  const mappedRc = rcRows.map(mapRcRow);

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
      scorePlaceMatch(a.normLabel, a.kind === 'hub' ? 'vilnius' : rankNorm, rankTokens, a.kind, a.directionCount),
      scorePlaceMatch(b.normLabel, b.kind === 'hub' ? 'vilnius' : rankNorm, rankTokens, b.kind, b.directionCount)
    )
  );

  return all.slice(0, limit);
}
