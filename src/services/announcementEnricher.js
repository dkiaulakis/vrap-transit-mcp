import {
  downsampleCoords,
  haversineKm,
  normalizeText,
  parseLithuanianEffectiveDate,
  parseShapeCoords,
} from '../utils/normalize.js';
import { cleanLegacyWpText, formatCleanSummary, parseJsonSafe, pickCorridorTitle, pickTranslatedRecord } from '../views/helpers.js';
import { normalizeRouteCode, parseAffectedRoutes } from './announcementMatcher.js';

export { parseLithuanianEffectiveDate };

const MAX_MAP_ROUTES_PER_ALERT = 4;
const MAX_CORRIDOR_LINKS_PER_ALERT = 6;
const STOP_PROXIMITY_SAME_KM = 0.15;
const STOP_RELOCATION_MIN_KM = 0.2;
const STOP_RELOCATION_MAX_KM = 3.0;

const ROUTE_STATS_SELECT = `
  SELECT r.route_id, r.agency_id, r.route_short_name, r.route_long_name, r.route_type,
         r.route_color, r.route_text_color, r.corridor_slug, r.norm_name,
         COALESCE(MAX(c.start_date), '') AS max_start_date,
         COALESCE(MIN(c.start_date), '') AS min_start_date,
         COALESCE(MAX(c.end_date), '') AS max_end_date,
         COUNT(DISTINCT t.trip_id) AS trip_count
  FROM routes r
  LEFT JOIN trips t ON t.route_id = r.route_id
  LEFT JOIN calendar c ON c.service_id = t.service_id`;

function stripHtmlTags(html) {
  return cleanLegacyWpText(
    String(html || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|li|tr|div|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  );
}

function normalizeHmToken(raw) {
  const m = String(raw || '').trim().replace('.', ':').match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hh = Number.parseInt(m[1], 10);
  const mm = Number.parseInt(m[2], 10);
  if (hh < 0 || hh > 29 || mm < 0 || mm > 59) return null;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function canonicalStopKey(name) {
  return normalizeText(name)
    .replace(/\b(?:stoteleje|stoteles|stotele|st|s\s*b|sb)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanStopPhrase(raw) {
  return String(raw || '')
    .replace(/[„“"'«»]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[,.;:\s]+|[,.;:\s]+$/g, '')
    .replace(/\s+(?:stotelėje|stotelės|stotelę|stotelė|st\.?)$/i, '')
    .trim();
}

function gtfsYmdToIso(ymd) {
  const s = String(ymd || '').trim();
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function daysBetweenIso(aIso, bIso) {
  if (!aIso || !bIso) return Infinity;
  const da = Date.parse(`${aIso.slice(0, 10)}T00:00:00Z`);
  const db = Date.parse(`${bIso.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(da) && Number.isFinite(db) ? Math.abs(da - db) / 86400000 : Infinity;
}

function queryRouteVariants(db, key) {
  const norm = normalizeRouteCode(key);
  if (!norm) return [];
  const rows = db
    .prepare(
      `${ROUTE_STATS_SELECT}
       WHERE COALESCE(r.agency_id, '53') != 'judu_vilnius'
         AND (UPPER(r.route_short_name) = UPPER(?) OR UPPER(r.route_short_name) LIKE UPPER(?) OR UPPER(r.route_short_name) = UPPER(?))
       GROUP BY r.route_id`,
    )
    .all(norm, `${norm}-%`, `${norm}.`)
    .filter((r) => normalizeRouteCode(r.route_short_name) === norm);

  return rows.sort((a, b) => {
    const aRecent = a.max_start_date >= '20260101' ? 1 : 0;
    const bRecent = b.max_start_date >= '20260101' ? 1 : 0;
    if (aRecent !== bRecent) return bRecent - aRecent;
    if (a.max_start_date !== b.max_start_date) return b.max_start_date.localeCompare(a.max_start_date);
    if ((a.trip_count || 0) !== (b.trip_count || 0)) return (b.trip_count || 0) - (a.trip_count || 0);
    const aExact = a.route_short_name.toUpperCase() === norm ? 1 : 0;
    const bExact = b.route_short_name.toUpperCase() === norm ? 1 : 0;
    return aExact !== bExact ? bExact - aExact : String(a.route_id).localeCompare(String(b.route_id));
  });
}

/**
 * Resolve a route code (e.g. "174") or route_id ("53_24374") to its active canonical primary variant
 * plus earlier distinct variant when available for Before/After comparison.
 */
export function resolveCanonicalRoute(db, shortCodeOrId) {
  const key = String(shortCodeOrId || '').trim();
  if (!key) return null;

  const exact = db.prepare(`${ROUTE_STATS_SELECT} WHERE r.route_id = ? GROUP BY r.route_id`).get(key);
  if (exact) {
    const ordered = exact.agency_id === 'judu_vilnius' ? [exact] : queryRouteVariants(db, exact.route_short_name);
    const list = ordered.length > 0 ? ordered : [exact];
    const previous =
      list.find((v) => v.route_id !== exact.route_id && v.max_start_date !== exact.max_start_date) ||
      list.find((v) => v.route_id !== exact.route_id) ||
      null;
    return { primary: exact, previous, variants: list };
  }

  const variants = queryRouteVariants(db, key);
  if (variants.length === 0) return null;
  const primary = variants[0];
  const previous =
    variants.slice().reverse().find((v) => v.route_id !== primary.route_id && v.max_start_date !== primary.max_start_date) ||
    (variants.length > 1 ? variants[variants.length - 1] : null);
  return { primary, previous, variants };
}

/**
 * Extract structured time shifts and stop/route modifications from Lithuanian transit announcement copy.
 */
export function extractTextChanges(titleLt, bodyHtmlOrPlain) {
  const title = cleanLegacyWpText(titleLt);
  const fullText = `${title}. ${stripHtmlTags(bodyHtmlOrPlain)}`.trim();

  const timeChanges = [];
  const seenTimes = new Set();
  const pushTime = (beforeRaw, afterRaw, stopHint = '') => {
    const before = normalizeHmToken(beforeRaw);
    const after = normalizeHmToken(afterRaw);
    if (!before || !after || before === after) return;
    const key = `${before}->${after}`;
    if (seenTimes.has(key)) return;
    seenTimes.add(key);
    timeChanges.push({ kind: 'time', before, after, stopHint: cleanStopPhrase(stopHint) });
  };

  for (const m of fullText.matchAll(
    /(?:iš\s+([^,.\n]{3,45}?)\s+)?vietoje\s+(\d{1,2}[:.]\d{2})\s*(?:val\.?)?[^.\n]{0,55}?\b(?:išvyks|važiuos|atvyks)\s+(\d{1,2}[:.]\d{2})\s*(?:val\.?)?/gi,
  )) pushTime(m[2], m[3], m[1] || '');

  for (const m of fullText.matchAll(
    /(?:iš\s+([^–—\-\n,;.]{3,45}?)\s+(?:autobusas\s+išvyks\s+|[–—\-]\s*)?)(\d{1,2}[:.]\d{2})\s*(?:val\.?)?\s+vietoje\s+(\d{1,2}[:.]\d{2})\s*(?:val\.?)?/gi,
  )) pushTime(m[3], m[2], m[1] || '');

  for (const m of fullText.matchAll(
    /anksčiau\s+(?:išvykdav\w*|atvykdav\w*)[^.\n]*?\b(\d{1,2}[:.]\d{2})\s*(?:val\.?)?[^.\n]*?\b(?:išvyks|atvyks)[^.\n]*?\b(\d{1,2}[:.]\d{2})\s*(?:val\.?)?/gi,
  )) pushTime(m[1], m[2], '');

  const addedStops = [];
  const removedStops = [];
  const relocatedStops = [];
  const affectedStops = [];
  const seenStops = new Set();

  const pushStopMention = (targetArr, kind, rawName) => {
    const cleaned = cleanStopPhrase(rawName);
    const norm = canonicalStopKey(cleaned);
    if (!cleaned || cleaned.length < 3 || !norm || /^(nauja|si|sios|visu|kitu|laikin)$/i.test(norm)) return;
    const dedupKey = `${kind}:${norm}`;
    if (seenStops.has(dedupKey)) return;
    seenStops.add(dedupKey);
    targetArr.push(cleaned);
    affectedStops.push({ kind, name: cleaned, norm });
  };

  for (const re of [
    /nauj[aą]\s+stotel[ėe]\s+[„"']([^„"']{2,50})[“"']/gi,
    /pradės\s+stoti\s+(?:naujai\s+įrengtoje\s+)?[„"']?([A-ZĄČĘĖĮŠŲŪŽ][^.,;\n]{2,45}?)[“"']?\s+stotel/gi,
    /papildomai\s+stos\s+[„"']?([A-ZĄČĘĖĮŠŲŪŽ][^.,;\n]{2,45}?)[“"']?\s+stotel/gi,
    /\bstos\s+[„"']{1,2}([^„"'\n]{2,45})[“"']{1,2}\s+stotel/gi,
    /sustos\s+tik\s+stotelėje\s+[„"']([^„"']{2,45})[“"']/gi,
    /užvažiuos\s+į\s+(?:[A-ZĄČĘĖĮŠŲŪŽa-ząčęėįšųūž\s]+?\s+)?stotel[ęe]\s+[„"']{1,2}([^„"'\n]{2,45})[“"']{1,2}/gi,
  ]) for (const m of fullText.matchAll(re)) pushStopMention(addedStops, 'added', m[1]);

  for (const re of [
    /([A-ZĄČĘĖĮŠŲŪŽ][^.,;\n]{2,40}?)\s+stotelė\s+panaikinama/gi,
    /į\s+([A-ZĄČĘĖĮŠŲŪŽ][a-ząčęėįšųūžA-Z\s-]{2,35}?)\s+nebeužsuks/gi,
  ]) for (const m of fullText.matchAll(re)) pushStopMention(removedStops, 'removed', m[1]);

  for (const m of fullText.matchAll(/([A-ZĄČĘĖĮŠŲŪŽ][^.,;\n]{2,40}?)\s+stotelė\s+perkelta/gi)) {
    pushStopMention(relocatedStops, 'relocated', m[1]);
  }
  for (const m of fullText.matchAll(/stotel(?:ėje|ėse)\s+([A-ZĄČĘĖĮŠŲŪŽ„"][^.\n]{2,50}?)(?=[.,;\n]|$)/gi)) {
    if (!/\b(?:vietoje|laikai|autobus)\b/i.test(m[1])) pushStopMention(affectedStops, 'mentioned', m[1]);
  }

  const isNewRoute = /naujas\s+maršrutas|pradedamas\s+vykdyti/i.test(fullText);
  const hasSpatialChange = Boolean(
    addedStops.length || removedStops.length || relocatedStops.length || isNewRoute ||
      /(nebeužsuks|užvažiuos|sutrumpintas|perkelta|panaikinama|stotelėse|remonto darbuose|nauja stotelė|pradės stoti|papildomai stos|bus nukreip)/i.test(fullText),
  );

  return {
    timeChanges,
    addedStops,
    removedStops,
    relocatedStops,
    affectedStops: affectedStops.map((s) => s.name),
    stopMentions: [...new Set([...addedStops, ...removedStops, ...relocatedStops, ...affectedStops.map((s) => s.name)])],
    isNewRoute,
    hasSpatialChange,
  };
}

function getPeriodTripSets(db, routeId) {
  return db
    .prepare(
      `SELECT t.trip_id, t.direction_id, t.shape_id, t.trip_headsign,
              COALESCE(c.start_date, '') AS start_date, COALESCE(c.end_date, '') AS end_date,
              COUNT(st.stop_sequence) AS stop_count
       FROM trips t LEFT JOIN calendar c ON c.service_id = t.service_id
       JOIN stop_times st ON st.trip_id = t.trip_id
       WHERE t.route_id = ? GROUP BY t.trip_id
       ORDER BY start_date DESC, t.direction_id ASC, stop_count DESC`,
    )
    .all(routeId);
}

function getStopsForTripIds(db, tripIds) {
  if (!tripIds?.length) return [];
  const ph = tripIds.map(() => '?').join(', ');
  return db
    .prepare(
      `SELECT s.stop_id, s.stop_name, s.norm_name, s.stop_lat, s.stop_lon, t.direction_id, MIN(st.stop_sequence) AS stop_seq
       FROM stop_times st JOIN trips t ON t.trip_id = st.trip_id JOIN stops s ON s.stop_id = st.stop_id
       WHERE st.trip_id IN (${ph}) GROUP BY s.stop_id ORDER BY t.direction_id ASC, stop_seq ASC`,
    )
    .all(...tripIds);
}

function pickRepTripsByDirection(tripRows) {
  const byDir = new Map();
  for (const row of tripRows) {
    const dir = Number(row.direction_id ?? 0);
    if (!byDir.has(dir)) byDir.set(dir, row);
  }
  return Array.from(byDir.values());
}

function buildFeaturesFromShapes(db, shapeIds, properties, shapeCache) {
  const features = [];
  const stmt = db.prepare('SELECT points_json FROM shapes WHERE shape_id = ?');
  const seen = new Set();
  for (const sid of shapeIds) {
    if (!sid || seen.has(sid)) continue;
    seen.add(sid);
    if (!shapeCache.has(sid)) {
      const sRow = stmt.get(sid);
      shapeCache.set(sid, sRow ? parseShapeCoords(sRow.points_json) : []);
    }
    const coords = downsampleCoords(shapeCache.get(sid) || []);
    if (coords.length >= 2) features.push({ type: 'Feature', properties: { ...properties, shapeId: sid }, geometry: { type: 'LineString', coordinates: coords } });
  }
  return features;
}

function isSamePhysicalStop(stopA, stopsList) {
  const keyA = canonicalStopKey(stopA.stop_name);
  return stopsList.find((stopB) => {
    const distKm = haversineKm(stopA.stop_lat, stopA.stop_lon, stopB.stop_lat, stopB.stop_lon);
    if (distKm <= STOP_PROXIMITY_SAME_KM) return true;
    const keyB = canonicalStopKey(stopB.stop_name);
    return keyA && keyB && keyA === keyB && distKm < STOP_RELOCATION_MIN_KM;
  });
}

function diffStopSets(beforeStops, afterStops, routeShortName) {
  const added = [];
  const removed = [];
  const relocated = [];
  for (const aStop of afterStops) {
    if (isSamePhysicalStop(aStop, beforeStops)) continue;
    const sameNameMoved = beforeStops.find((bStop) => {
      const ka = canonicalStopKey(aStop.stop_name);
      const kb = canonicalStopKey(bStop.stop_name);
      if (!ka || ka !== kb) return false;
      const dist = haversineKm(aStop.stop_lat, aStop.stop_lon, bStop.stop_lat, bStop.stop_lon);
      return dist >= STOP_RELOCATION_MIN_KM && dist <= STOP_RELOCATION_MAX_KM;
    });
    if (sameNameMoved) {
      relocated.push({
        kind: 'relocated', stopId: aStop.stop_id, stopName: aStop.stop_name, lat: aStop.stop_lat, lon: aStop.stop_lon,
        oldLat: sameNameMoved.stop_lat, oldLon: sameNameMoved.stop_lon, oldStopId: sameNameMoved.stop_id, routeShortName,
      });
    } else {
      added.push({ kind: 'added', stopId: aStop.stop_id, stopName: aStop.stop_name, lat: aStop.stop_lat, lon: aStop.stop_lon, routeShortName });
    }
  }
  for (const bStop of beforeStops) {
    if (!isSamePhysicalStop(bStop, afterStops) && !relocated.some((r) => r.oldStopId === bStop.stop_id)) {
      removed.push({ kind: 'removed', stopId: bStop.stop_id, stopName: bStop.stop_name, lat: bStop.stop_lat, lon: bStop.stop_lon, routeShortName });
    }
  }
  const dedup = (items) => {
    const out = [];
    const seen = new Set();
    for (const item of items) {
      const k = `${item.kind}:${canonicalStopKey(item.stopName)}`;
      if (!seen.has(k)) { seen.add(k); out.push(item); }
    }
    return out;
  };
  return { added: dedup(added), removed: dedup(removed), relocated: dedup(relocated) };
}

function buildFallbackCoordsFeature(stops, properties) {
  const coords = downsampleCoords(
    stops.filter((s) => Number.isFinite(s.stop_lon) && Number.isFinite(s.stop_lat)).map((s) => [s.stop_lon, s.stop_lat]),
  );
  return coords.length >= 2 ? [{ type: 'Feature', properties, geometry: { type: 'LineString', coordinates: coords } }] : [];
}

function findPendingStopNames(textChanges, activeStops, changedStops) {
  if (!textChanges?.addedStops?.length) return [];
  const allKnownKeys = new Set([...activeStops.map((s) => canonicalStopKey(s.stop_name)), ...changedStops.map((s) => canonicalStopKey(s.stopName))]);
  return textChanges.addedStops.filter((name) => {
    const k = canonicalStopKey(name);
    if (!k) return false;
    for (const known of allKnownKeys) {
      if (known && (known.includes(k) || k.includes(known))) return false;
    }
    return true;
  });
}

function summarizeBaseStops(stops) {
  const seen = new Set();
  const out = [];
  for (const s of stops) {
    if (!seen.has(s.stop_id)) {
      seen.add(s.stop_id);
      out.push({ stopId: s.stop_id, stopName: s.stop_name, lat: s.stop_lat, lon: s.stop_lon });
    }
  }
  return out.slice(0, 65);
}

function buildComparePair(db, oldRep, newRep, displayShort, shapeCache) {
  const newStopRows = getStopsForTripIds(db, newRep.map((t) => t.trip_id));
  const oldStopRows = getStopsForTripIds(db, oldRep.map((t) => t.trip_id));
  const stopDiff = diffStopSets(oldStopRows, newStopRows, displayShort);
  let afterFeatures = buildFeaturesFromShapes(db, newRep.map((t) => t.shape_id), { kind: 'after', color: '#0E4D44', routeShortName: displayShort }, shapeCache);
  let beforeFeatures = buildFeaturesFromShapes(db, oldRep.map((t) => t.shape_id), { kind: 'before', color: '#B41F24', routeShortName: displayShort }, shapeCache);
  if (afterFeatures.length === 0) afterFeatures = buildFallbackCoordsFeature(newStopRows, { kind: 'after', color: '#0E4D44', routeShortName: displayShort });
  if (beforeFeatures.length === 0) beforeFeatures = buildFallbackCoordsFeature(oldStopRows, { kind: 'before', color: '#B41F24', routeShortName: displayShort });
  return { newStopRows, oldStopRows, stopDiff, afterFeatures, beforeFeatures };
}

/**
 * Compute authentic GTFS Before vs. After geometries & stop diffs for a route (either temporal calendar splits
 * inside the active route_id, or previous vs. canonical variant when matching real route changes).
 */
export function computeRouteBeforeAfterMap(db, routeCodeOrId, { anchorDate = null, textChanges = null, enforceDateRelevance = false } = {}) {
  const resolved = resolveCanonicalRoute(db, routeCodeOrId);
  if (!resolved?.primary) return null;

  const { primary, previous } = resolved;
  const displayShort = normalizeRouteCode(primary.route_short_name) || primary.route_short_name;
  const shapeCache = new Map();
  const primaryTrips = getPeriodTripSets(db, primary.route_id);
  const startDates = [...new Set(primaryTrips.map((t) => t.start_date).filter(Boolean))].sort();

  let beforeFeatures = [];
  let afterFeatures = [];
  let afterStops = [];
  let changedStops = [];
  let hasBeforeAfterDiff = false;
  let comparisonSource = 'current';

  // 1. Temporal split inside primary.route_id (e.g. 232-2 & 236 before/after 2026-11-10)
  if (startDates.length >= 2) {
    const latestStart = startDates[startDates.length - 1];
    const latestIso = gtfsYmdToIso(latestStart);
    const dateRelevant =
      !enforceDateRelevance ||
      (Boolean(textChanges?.hasSpatialChange) && (!anchorDate || daysBetweenIso(latestIso, anchorDate) <= 25));

    const newerTrips = primaryTrips.filter((t) => t.start_date === latestStart);
    const olderTrips = primaryTrips.filter((t) => t.start_date && t.start_date < latestStart);

    if (dateRelevant && newerTrips.length > 0 && olderTrips.length > 0) {
      const newerRep = pickRepTripsByDirection(newerTrips);
      const olderRep = pickRepTripsByDirection(olderTrips);
      const newerShapes = new Set(newerTrips.map((t) => t.shape_id).filter(Boolean));
      const olderShapes = new Set(olderTrips.map((t) => t.shape_id).filter(Boolean));
      const pair = buildComparePair(db, olderRep, newerRep, displayShort, shapeCache);
      const shapeDiff = [...newerShapes].some((s) => !olderShapes.has(s)) || [...olderShapes].some((s) => !newerShapes.has(s));

      if (shapeDiff || pair.stopDiff.added.length || pair.stopDiff.removed.length || pair.stopDiff.relocated.length) {
        afterFeatures = pair.afterFeatures;
        beforeFeatures = pair.beforeFeatures;
        afterStops = pair.newStopRows;
        changedStops = [...pair.stopDiff.added, ...pair.stopDiff.removed, ...pair.stopDiff.relocated];
        hasBeforeAfterDiff = beforeFeatures.length > 0 && afterFeatures.length > 0;
        comparisonSource = 'temporal_split';
      }
    }
  }

  // 2. Legacy-vs-current route variant comparison (e.g. 132 vs 132-2, 172 vs 172-2, 174 vs 174-2)
  if (!hasBeforeAfterDiff && previous && previous.route_id !== primary.route_id) {
    const prevTrips = getPeriodTripSets(db, previous.route_id);
    if (prevTrips.length > 0 && primaryTrips.length > 0) {
      const pair = buildComparePair(db, pickRepTripsByDirection(prevTrips), pickRepTripsByDirection(primaryTrips), displayShort, shapeCache);
      const changedAll = [...pair.stopDiff.added, ...pair.stopDiff.removed, ...pair.stopDiff.relocated];
      const mentionKeys = (textChanges?.stopMentions || []).map((n) => canonicalStopKey(n)).filter(Boolean);
      const mentionsRealDiff = mentionKeys.length > 0 && changedAll.some((c) => {
        const ck = canonicalStopKey(c.stopName);
        return mentionKeys.some((mk) => ck.includes(mk) || mk.includes(ck));
      });
      const primaryCalIso = gtfsYmdToIso(primary.min_start_date || primary.max_start_date);
      const dateMatchesVariant = !enforceDateRelevance || !anchorDate || daysBetweenIso(primaryCalIso, anchorDate) <= 35;
      const allowVariantCompare =
        changedAll.length > 0 &&
        (mentionsRealDiff || (!enforceDateRelevance && (pair.stopDiff.removed.length > 0 || pair.stopDiff.relocated.length > 0)));

      if (allowVariantCompare && (mentionsRealDiff || dateMatchesVariant)) {
        afterFeatures = pair.afterFeatures;
        beforeFeatures = pair.beforeFeatures;
        afterStops = pair.newStopRows;
        changedStops = changedAll;
        hasBeforeAfterDiff = beforeFeatures.length > 0 && afterFeatures.length > 0;
        comparisonSource = 'variant_diff';
      }
    }
  }

  // 3. Single active geometry fallback
  if (!hasBeforeAfterDiff) {
    const repTrips = pickRepTripsByDirection(primaryTrips);
    const activeStopRows = getStopsForTripIds(db, repTrips.map((t) => t.trip_id));
    afterStops = activeStopRows;
    afterFeatures = buildFeaturesFromShapes(db, repTrips.map((t) => t.shape_id), { kind: 'after', color: '#0E4D44', routeShortName: displayShort }, shapeCache);
    if (afterFeatures.length === 0) {
      afterFeatures = buildFallbackCoordsFeature(activeStopRows, { kind: 'after', color: '#0E4D44', routeShortName: displayShort });
    }
  }

  return {
    routeId: primary.route_id,
    routeShortName: displayShort,
    routeLongName: primary.route_long_name,
    previousRouteId: previous?.route_id || null,
    comparisonSource,
    hasBeforeAfterDiff,
    beforeFeatures,
    afterFeatures,
    stops: summarizeBaseStops(afterStops),
    changedStops,
    pendingStopNames: findPendingStopNames(textChanges, afterStops, changedStops),
  };
}

function buildCombinedAlertChanges(db, ann, lang, textChanges, comparisons) {
  const changes = [];
  const seen = new Set();
  const pushChange = (item) => {
    const sig = `${item.kind}:${item.route || ''}:${item.before || ''}:${item.after || ''}:${canonicalStopKey(item.label || '')}`;
    if (!seen.has(sig)) { seen.add(sig); changes.push(item); }
  };

  if (ann.wp_post_id) {
    const overrides = db
      .prepare('SELECT route_short_name, stop_name_pattern, old_time_hm, new_time_hm FROM timetable_overrides WHERE source_post_id = ? AND is_active = 1 ORDER BY id ASC')
      .all(ann.wp_post_id);
    for (const ov of overrides) {
      if (ov.old_time_hm && ov.new_time_hm) {
        pushChange({ kind: 'time', route: ov.route_short_name, before: ov.old_time_hm, after: ov.new_time_hm, label: ov.stop_name_pattern || '' });
      }
    }
  }
  for (const tc of textChanges.timeChanges) {
    pushChange({ kind: 'time', route: '', before: tc.before, after: tc.after, label: tc.stopHint || '' });
  }
  for (const cmp of comparisons) {
    for (const cs of cmp.changedStops) {
      const kind = cs.kind === 'added' ? 'stop_added' : cs.kind === 'removed' ? 'stop_removed' : 'stop_relocated';
      pushChange({
        kind, route: cmp.routeShortName, before: kind === 'stop_removed' ? cs.stopName : '', after: kind !== 'stop_removed' ? cs.stopName : '',
        label: cs.stopName, stopId: cs.stopId, stopUrl: `/${lang}/stop/${encodeURIComponent(cs.stopId)}`,
      });
    }
  }
  const hasStop = (name) => {
    const k = canonicalStopKey(name);
    return changes.some((c) => {
      const ck = canonicalStopKey(c.label || c.after || c.before);
      return ck && (ck.includes(k) || k.includes(ck));
    });
  };
  for (const s of textChanges.addedStops) if (!hasStop(s)) pushChange({ kind: 'stop_added', route: '', before: '', after: s, label: s });
  for (const s of textChanges.removedStops) if (!hasStop(s)) pushChange({ kind: 'stop_removed', route: '', before: s, after: '', label: s });
  for (const s of textChanges.relocatedStops) if (!hasStop(s)) pushChange({ kind: 'stop_relocated', route: '', before: s, after: s, label: s });

  return changes.slice(0, 8);
}

/**
 * Enrich a database announcement row with clean effective dates, canonical VRAP portal links,
 * structured Before->After diffs, corridor routes, and combined Before/After map geometry.
 */
export function enrichAnnouncement(db, ann, lang = 'lt') {
  const tr = pickTranslatedRecord(ann, lang);
  const title = cleanLegacyWpText(tr.title || ann.title_lt);
  const summary = formatCleanSummary(tr.summary || ann.summary_lt, title, 280);
  const bodyRaw = tr.bodyHtml || ann.body_html_lt || '';
  const textChanges = extractTextChanges(ann.title_lt || title, ann.body_html_lt || bodyRaw);

  const parsedEffective =
    ann.effective_from && ann.effective_from !== String(ann.published_at || '').slice(0, 10)
      ? ann.effective_from
      : parseLithuanianEffectiveDate(`${ann.title_lt || ''} ${stripHtmlTags(ann.body_html_lt)}`, String(ann.published_at || '').slice(0, 4)) ||
        ann.effective_from ||
        null;

  const anchorDate = parsedEffective || String(ann.published_at || '').slice(0, 10) || null;
  const rawRouteCodes = parseAffectedRoutes(ann.affected_routes ?? ann.affected_routes_json);
  const routes = [];
  const comparisons = [];
  const seenRouteIds = new Set();

  for (const code of rawRouteCodes) {
    const resolved = resolveCanonicalRoute(db, code);
    if (!resolved?.primary || seenRouteIds.has(resolved.primary.route_id)) continue;
    seenRouteIds.add(resolved.primary.route_id);
    const p = resolved.primary;
    let cmp = null;
    if (comparisons.length < MAX_MAP_ROUTES_PER_ALERT) {
      cmp = computeRouteBeforeAfterMap(db, p.route_id, { anchorDate, textChanges, enforceDateRelevance: true });
      if (cmp) comparisons.push(cmp);
    }
    const hasCompareDiff = Boolean(cmp?.hasBeforeAfterDiff);
    const displayName = normalizeRouteCode(p.route_short_name) || String(code);
    routes.push({
      code: String(code), routeId: p.route_id, shortName: displayName, longName: p.route_long_name,
      routeColor: p.route_color || '0E4D44', hasCompareDiff,
      routeUrl: `/${lang}/route/${encodeURIComponent(p.route_id)}`,
      mapUrl: `/${lang}/route/${encodeURIComponent(p.route_id)}?map=1${hasCompareDiff ? '&compare=1' : ''}#route-map`,
    });
  }

  let corridor = null;
  if (ann.affected_corridor) {
    const corRow = db.prepare('SELECT slug, title_lt, title_json, route_numbers_json FROM corridors WHERE slug = ?').get(ann.affected_corridor);
    if (corRow) {
      const corNums = parseJsonSafe(corRow.route_numbers_json, []);
      corridor = {
        slug: corRow.slug,
        title: pickCorridorTitle(corRow, lang),
        url: `/${lang}/routes?corridor=${encodeURIComponent(corRow.slug)}`,
        routeCodes: Array.isArray(corNums) ? corNums.slice(0, MAX_CORRIDOR_LINKS_PER_ALERT) : [],
      };
      if (routes.length === 0 && comparisons.length === 0) {
        for (const corCode of corridor.routeCodes.slice(0, 3)) {
          const cmp = computeRouteBeforeAfterMap(db, corCode, { anchorDate, textChanges, enforceDateRelevance: true });
          if (cmp) comparisons.push(cmp);
        }
      }
    }
  }

  const combinedBefore = [];
  const combinedAfter = [];
  const combinedStops = [];
  const combinedChanged = [];
  const seenBaseStops = new Set();
  const seenChangedKeys = new Set();
  for (const cmp of comparisons) {
    combinedBefore.push(...cmp.beforeFeatures);
    combinedAfter.push(...cmp.afterFeatures);
    for (const cs of cmp.changedStops) {
      const ck = `${cs.kind}:${canonicalStopKey(cs.stopName)}`;
      if (!seenChangedKeys.has(ck)) {
        seenChangedKeys.add(ck);
        combinedChanged.push(cs);
      }
    }
    for (const s of cmp.stops) if (!seenBaseStops.has(s.stopId)) { seenBaseStops.add(s.stopId); combinedStops.push(s); }
  }
  const combinedPending = findPendingStopNames(
    textChanges,
    combinedStops.map((s) => ({ stop_name: s.stopName })),
    combinedChanged,
  );

  const hasMapGeometry = combinedBefore.length > 0 || combinedAfter.length > 0;
  const hasBeforeAfterDiff = comparisons.some((c) => c.hasBeforeAfterDiff);
  const primaryRoute = routes[0] || null;
  const mapData = hasMapGeometry
    ? {
        slug: ann.slug, title, hasBeforeAfterDiff, beforeFeatures: combinedBefore, afterFeatures: combinedAfter,
        stops: combinedStops.slice(0, 90), changedStops: combinedChanged.slice(0, 24), pendingStopNames: combinedPending,
        primaryRouteUrl: primaryRoute?.routeUrl || (corridor ? corridor.url : null), primaryRouteShort: primaryRoute?.shortName || null,
      }
    : null;

  const changes = buildCombinedAlertChanges(db, ann, lang, textChanges, comparisons);
  const rawSourceUrl = String(ann.source_url || '').trim();
  const sourceUrl = /^https?:\/\//i.test(rawSourceUrl) ? rawSourceUrl : null;
  const stopLinks = [];
  const seenStopUrl = new Set();
  for (const ch of changes) {
    if (ch.stopId && ch.stopUrl && !seenStopUrl.has(ch.stopUrl)) {
      seenStopUrl.add(ch.stopUrl);
      stopLinks.push({ stopId: ch.stopId, stopName: ch.label || ch.after || ch.before, stopUrl: ch.stopUrl, kind: ch.kind });
    }
  }

  return {
    ...ann, effective_from: parsedEffective, title, summary, bodyHtml: bodyRaw, routes, corridor,
    changes, stopLinks: stopLinks.slice(0, 8), hasBeforeAfterDiff, hasMapGeometry, mapData, sourceUrl,
  };
}

/** Batch-enrich a list of announcement records for SSR views. */
export function enrichAnnouncementsList(db, announcements = [], lang = 'lt') {
  return announcements.map((ann) => enrichAnnouncement(db, ann, lang));
}
