import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import express from 'express';
import sanitizeHtml from 'sanitize-html';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { normalizeText, parseGtfsTimeSec, formatSecToHm, getVilniusNow } from '../utils/normalize.js';
import { planJourney, activeServiceIdsForDate, addDaysIso } from '../services/plannerEngine.js';
import { searchPlaces, liveRcFallback, buildSafeFtsQuery } from '../services/addressService.js';
import { getEmergencyStatus, setEmergencyMode, assertWritable } from '../services/emergencyService.js';
import { getContactAvailability } from '../services/lostFoundService.js';

const execFileAsync = promisify(execFile);

const SERVER_INFO = {
  name: 'vrap-transit-mcp',
  version: '1.0.0'
};

const DEFAULT_ALLOWED_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'vrap.mpro.site']);

const WRITE_TOOL_NAMES = new Set([
  'publish_announcement',
  'upsert_timetable_override',
  'update_site_page',
  'set_emergency_mode',
  'trigger_gtfs_resync'
]);

const SANITIZE_OPTIONS = {
  allowedTags: [
    'p', 'br', 'strong', 'b', 'em', 'i', 'u', 'ul', 'ol', 'li',
    'h2', 'h3', 'h4', 'blockquote', 'a', 'table', 'thead', 'tbody', 'tr', 'th', 'td'
  ],
  allowedAttributes: {
    a: ['href', 'title', 'target', 'rel']
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  transformTags: {
    a: sanitizeHtml.simpleTransform('a', { rel: 'noopener noreferrer' })
  }
};

function sanitizeBodyHtml(html) {
  return sanitizeHtml(String(html || ''), SANITIZE_OPTIONS).trim();
}

function stripHtmlTags(html) {
  return sanitizeHtml(String(html || ''), { allowedTags: [], allowedAttributes: {} })
    .replace(/\s+/g, ' ')
    .trim();
}

function jsonTextResult(payload, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {})
  };
}

function safeJsonParse(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function sha256Digest(val) {
  return crypto.createHash('sha256').update(String(val ?? ''), 'utf8').digest();
}

export function verifyBearerToken(headers, expectedToken) {
  if (typeof expectedToken !== 'string' || expectedToken.length === 0) {
    return false;
  }
  const authHeader = String(headers?.authorization || headers?.Authorization || '').trim();
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  if (!match) return false;
  const provided = match[1].trim();
  if (!provided) return false;
  return crypto.timingSafeEqual(sha256Digest(provided), sha256Digest(expectedToken));
}

function stripBrackets(hostname) {
  return String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
}

function parseHostHeader(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  let hostname;
  let rest;
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    if (end < 0) return null;
    hostname = s.slice(1, end);
    rest = s.slice(end + 1);
  } else {
    const parts = s.split(':');
    if (parts.length > 2) return null;
    hostname = parts[0];
    rest = parts.length === 2 ? `:${parts[1]}` : '';
  }
  if (rest !== '' && !/^:\d+$/.test(rest)) return null;
  return { hostname: hostname.toLowerCase(), port: rest ? Number(rest.slice(1)) : null };
}

function parseOriginHostname(raw) {
  try {
    const u = new URL(String(raw));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return stripBrackets(u.hostname);
  } catch {
    return null;
  }
}

function buildAllowedHostSet(opts = {}) {
  const allowed = new Set(DEFAULT_ALLOWED_HOSTS);
  const envHosts = process.env.VRAP_ALLOWED_HOSTS;
  const extra = [
    ...(Array.isArray(opts.allowedHosts) ? opts.allowedHosts : []),
    ...(typeof envHosts === 'string' ? envHosts.split(',') : [])
  ];
  for (const raw of extra) {
    const cleaned = String(raw || '').trim();
    if (!cleaned) continue;
    const parsed = parseHostHeader(cleaned);
    if (parsed?.hostname) {
      allowed.add(stripBrackets(parsed.hostname));
    }
  }
  return allowed;
}

export function checkMcpHostOrigin(headers, opts = {}) {
  const allowedHosts = buildAllowedHostSet(opts);
  const rawHost = headers?.host ?? headers?.Host;
  const parsedHost = parseHostHeader(rawHost);
  if (!parsedHost || !allowedHosts.has(stripBrackets(parsedHost.hostname))) {
    return { ok: false, status: 403, error: 'Forbidden Host header for MCP endpoint' };
  }

  const rawOrigin = headers?.origin ?? headers?.Origin;
  const origin = String(rawOrigin == null ? '' : rawOrigin).trim();
  if (origin === '') {
    return { ok: true };
  }

  const originHost = parseOriginHostname(origin);
  if (originHost && allowedHosts.has(originHost)) {
    return { ok: true };
  }
  if (Array.isArray(opts.allowedOrigins) && opts.allowedOrigins.includes(origin)) {
    return { ok: true };
  }
  return { ok: false, status: 403, error: 'Forbidden Origin header for MCP endpoint' };
}

function summarizeArgs(args) {
  try {
    const copy = {};
    for (const [k, v] of Object.entries(args || {})) {
      if (typeof v === 'string' && v.length > 120) {
        copy[k] = `${v.slice(0, 117)}...`;
      } else {
        copy[k] = v;
      }
    }
    const serialized = JSON.stringify(copy);
    return serialized.length > 500 ? `${serialized.slice(0, 497)}...` : serialized;
  } catch {
    return '{}';
  }
}

function logMcpAudit(db, toolName, actor, args, outcome) {
  try {
    db.prepare(`
      INSERT INTO mcp_audit_log (tool_name, actor, args_summary, outcome, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      String(toolName || 'unknown'),
      String(actor || 'anonymous'),
      summarizeArgs(args),
      String(outcome || 'unknown'),
      new Date().toISOString()
    );
  } catch (err) {
    console.error('[vrap-mcp] audit log failed:', err?.message || err);
  }
}

function queryStopsByQuery(db, query, limit) {
  const { norm, ftsQuery } = buildSafeFtsQuery(query);
  if (!norm) return [];
  const fetchWindow = Math.max(limit * 4, 40);

  let rows = [];
  if (ftsQuery) {
    rows = db
      .prepare(`
        SELECT s.stop_id, s.stop_name, s.norm_name, s.stop_lat, s.stop_lon, s.stop_desc, s.wheelchair_boarding
        FROM stops_fts f
        JOIN stops s ON s.stop_id = f.stop_id
        WHERE stops_fts MATCH ?
        LIMIT ?
      `)
      .all(ftsQuery, fetchWindow);
  }
  if (rows.length === 0) {
    rows = db
      .prepare(`
        SELECT stop_id, stop_name, norm_name, stop_lat, stop_lon, stop_desc, wheelchair_boarding
        FROM stops
        WHERE norm_name LIKE ?
        LIMIT ?
      `)
      .all(`%${norm}%`, fetchWindow);
  }

  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.norm_name)) groups.set(r.norm_name, []);
    groups.get(r.norm_name).push(r);
  }

  const results = [];
  for (const group of groups.values()) {
    const primary = group[0];
    const lat = group.reduce((acc, s) => acc + s.stop_lat, 0) / group.length;
    const lon = group.reduce((acc, s) => acc + s.stop_lon, 0) / group.length;
    const rank =
      primary.norm_name === norm ? 0 : primary.norm_name.startsWith(norm) ? 1 : 2;
    results.push({
      rank,
      stopId: primary.stop_id,
      stopIds: group.map((s) => s.stop_id),
      stopName: primary.stop_name,
      normName: primary.norm_name,
      lat,
      lon,
      directionCount: group.length,
      wheelchairBoarding: primary.wheelchair_boarding
    });
  }

  results.sort((a, b) => a.rank - b.rank || a.stopName.length - b.stopName.length || a.stopName.localeCompare(b.stopName));
  return results.slice(0, limit).map(({ rank: _rank, ...rest }) => rest);
}

function getStopDeparturesData(db, { stopId, date, fromTimeHm, limit = 20 }) {
  const cleanId = String(stopId || '').replace(/^stop:/, '').trim();
  const stop = db
    .prepare('SELECT stop_id, stop_name, norm_name, stop_lat, stop_lon FROM stops WHERE stop_id = ?')
    .get(cleanId);
  if (!stop) {
    return { ok: false, error: 'stop_not_found', stopId: cleanId };
  }

  const now = getVilniusNow();
  const effectiveDate = date || now.dateStr;
  const effectiveTimeHm = fromTimeHm || now.timeHm;
  const fromSec = parseGtfsTimeSec(effectiveTimeHm);
  if (fromSec == null) {
    return { ok: false, error: 'invalid_time', timeHm: effectiveTimeHm };
  }

  const queryStopRowsForDate = (candDate, candFromSec) => {
    const activeServices = activeServiceIdsForDate(db, candDate);
    if (activeServices.length === 0) return { activeCount: 0, rows: [] };
    const placeholders = activeServices.map(() => '?').join(',');
    const rows = db
      .prepare(`
        SELECT st.trip_id, st.arrival_sec, st.departure_sec, st.stop_sequence,
               t.route_id, t.trip_headsign, t.direction_id,
               r.route_short_name, r.route_long_name, r.route_color, r.corridor_slug
        FROM stop_times st
        JOIN trips t ON t.trip_id = st.trip_id
        JOIN routes r ON r.route_id = t.route_id
        WHERE st.stop_id = ?
          AND st.departure_sec >= ?
          AND t.service_id IN (${placeholders})
        ORDER BY st.departure_sec ASC
        LIMIT ?
      `)
      .all(stop.stop_id, candFromSec, ...activeServices, limit);
    return { activeCount: activeServices.length, rows };
  };

  let resultDate = effectiveDate;
  let resultTimeHm = effectiveTimeHm;
  let fallbackApplied = false;
  let fallbackDaysAhead = 0;
  const warnings = [];

  const initialRes = queryStopRowsForDate(effectiveDate, fromSec);
  let rows = initialRes.rows;

  if (rows.length === 0) {
    for (let d = 1; d <= 7; d += 1) {
      const nextDate = addDaysIso(effectiveDate, d);
      const nextRes = queryStopRowsForDate(nextDate, 0);
      if (nextRes.rows.length > 0) {
        rows = nextRes.rows;
        resultDate = nextDate;
        resultTimeHm = '00:00';
        fallbackApplied = true;
        fallbackDaysAhead = d;
        warnings.push('next_day_fallback');
        break;
      }
    }
  }

  if (rows.length === 0 && initialRes.activeCount === 0) {
    warnings.push('no_active_services');
  }

  const overrides = db
    .prepare(`
      SELECT id, route_short_name, stop_name_pattern, day_type, old_time_hm, new_time_hm, note_lt
      FROM timetable_overrides
      WHERE is_active = 1
    `)
    .all();

  const departures = rows.map((row) => {
    const depHm = formatSecToHm(row.departure_sec);
    const matchingOverrides = overrides.filter((ov) => {
      if (ov.route_short_name !== row.route_short_name) return false;
      if (ov.stop_name_pattern) {
        const pat = normalizeText(ov.stop_name_pattern);
        if (pat && !stop.norm_name.includes(pat)) return false;
      }
      if (ov.old_time_hm && ov.old_time_hm !== depHm) return false;
      return true;
    });
    return {
      tripId: row.trip_id,
      routeId: row.route_id,
      routeShortName: row.route_short_name,
      routeLongName: row.route_long_name,
      corridorSlug: row.corridor_slug || null,
      headsign: row.trip_headsign || row.route_long_name,
      directionId: row.direction_id,
      departureHm: depHm,
      arrivalHm: formatSecToHm(row.arrival_sec),
      departureSec: row.departure_sec,
      overrides: matchingOverrides
    };
  });

  return {
    ok: true,
    stop: {
      stopId: stop.stop_id,
      stopName: stop.stop_name,
      lat: stop.stop_lat,
      lon: stop.stop_lon
    },
    date: resultDate,
    fromTimeHm: resultTimeHm,
    requestedDate: effectiveDate,
    requestedFromTimeHm: effectiveTimeHm,
    fallbackApplied,
    fallbackDaysAhead,
    departures,
    warnings
  };
}

function getRouteDetailsData(db, routeId) {
  const key = String(routeId || '').trim();
  const route =
    db.prepare('SELECT * FROM routes WHERE route_id = ?').get(key) ||
    db.prepare('SELECT * FROM routes WHERE UPPER(route_short_name) = UPPER(?) LIMIT 1').get(key);

  if (!route) {
    return { ok: false, error: 'route_not_found', routeId: key };
  }

  const corridor = route.corridor_slug
    ? db.prepare('SELECT slug, title_lt, title_json, source_url FROM corridors WHERE slug = ?').get(route.corridor_slug)
    : null;

  const repTrips = db
    .prepare(`
      SELECT t.trip_id, t.direction_id, t.trip_headsign, COUNT(st.stop_id) AS stop_count
      FROM trips t
      JOIN stop_times st ON st.trip_id = t.trip_id
      WHERE t.route_id = ?
      GROUP BY t.trip_id
      ORDER BY t.direction_id ASC, stop_count DESC
    `)
    .all(route.route_id);

  const byDirection = new Map();
  for (const t of repTrips) {
    if (!byDirection.has(t.direction_id)) {
      const stops = db
        .prepare(`
          SELECT s.stop_id, s.stop_name, s.stop_lat, s.stop_lon, st.stop_sequence,
                 st.arrival_sec, st.departure_sec
          FROM stop_times st
          JOIN stops s ON s.stop_id = st.stop_id
          WHERE st.trip_id = ?
          ORDER BY st.stop_sequence ASC
        `)
        .all(t.trip_id)
        .map((s) => ({
          stopId: s.stop_id,
          stopName: s.stop_name,
          lat: s.stop_lat,
          lon: s.stop_lon,
          sequence: s.stop_sequence,
          sampleDepartureHm: formatSecToHm(s.departure_sec)
        }));
      byDirection.set(t.direction_id, {
        directionId: t.direction_id,
        headsign: t.trip_headsign || route.route_long_name,
        representativeTripId: t.trip_id,
        stops
      });
    }
  }

  const announcements = db
    .prepare(`
      SELECT slug, title_lt, summary_lt, severity, affected_routes_json, effective_from, effective_until, published_at
      FROM announcements
      WHERE is_active = 1
      ORDER BY published_at DESC
    `)
    .all()
    .filter((a) => {
      const routesList = safeJsonParse(a.affected_routes_json, []);
      return routesList.includes(route.route_short_name) || a.affected_corridor === route.corridor_slug;
    });

  const overrides = db
    .prepare(`
      SELECT id, stop_name_pattern, day_type, old_time_hm, new_time_hm, note_lt, updated_at, updated_by
      FROM timetable_overrides
      WHERE is_active = 1 AND route_short_name = ?
    `)
    .all(route.route_short_name);

  const legacyCharts = db
    .prepare(`
      SELECT stop_label, route_hint, image_url, effective_hint
      FROM vrap_legacy_charts
      WHERE route_hint = ? OR (corridor_slug = ? AND route_hint IS NULL)
      LIMIT 30
    `)
    .all(route.route_short_name, route.corridor_slug || '');

  return {
    ok: true,
    route: {
      routeId: route.route_id,
      routeShortName: route.route_short_name,
      routeLongName: route.route_long_name,
      routeType: route.route_type,
      routeColor: route.route_color,
      routeTextColor: route.route_text_color,
      corridorSlug: route.corridor_slug || null
    },
    corridor: corridor
      ? {
          slug: corridor.slug,
          titleLt: corridor.title_lt,
          titles: safeJsonParse(corridor.title_json, {}),
          sourceUrl: corridor.source_url
        }
      : null,
    directions: Array.from(byDirection.values()),
    activeAnnouncements: announcements,
    activeOverrides: overrides,
    legacyCharts
  };
}

function listAnnouncementsData(db, { activeOnly = true, severity, corridorSlug, routeShortName, limit = 20 }) {
  const clauses = [];
  const params = [];
  if (activeOnly) clauses.push('is_active = 1');
  if (severity) {
    clauses.push('severity = ?');
    params.push(severity);
  }
  if (corridorSlug) {
    clauses.push('affected_corridor = ?');
    params.push(corridorSlug);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const fetchLimit = routeShortName ? Math.max(limit * 4, 100) : limit;
  const rows = db
    .prepare(`
      SELECT slug, published_at, updated_at, title_lt, summary_lt, body_html_lt, severity,
             affected_routes_json, affected_corridor, is_active, effective_from, effective_until,
             source_url, translations_json, created_by
      FROM announcements
      ${where}
      ORDER BY published_at DESC
      LIMIT ?
    `)
    .all(...params, fetchLimit);

  const filtered = routeShortName
    ? rows.filter((r) => safeJsonParse(r.affected_routes_json, []).includes(routeShortName))
    : rows;

  return filtered.slice(0, limit).map((r) => ({
    slug: r.slug,
    titleLt: r.title_lt,
    summaryLt: r.summary_lt,
    bodyHtmlLt: r.body_html_lt,
    severity: r.severity,
    affectedRoutes: safeJsonParse(r.affected_routes_json, []),
    affectedCorridor: r.affected_corridor,
    isActive: Boolean(r.is_active),
    publishedAt: r.published_at,
    updatedAt: r.updated_at,
    effectiveFrom: r.effective_from,
    effectiveUntil: r.effective_until,
    sourceUrl: r.source_url,
    translations: safeJsonParse(r.translations_json, {}),
    createdBy: r.created_by
  }));
}

function getFaresAndPassesData(db, routeFilter) {
  const tariffs = db.prepare('SELECT * FROM tariff_rules ORDER BY effective_from DESC').all();
  const passes = routeFilter
    ? db
        .prepare('SELECT * FROM monthly_passes WHERE LOWER(route_label) LIKE ? ORDER BY id ASC')
        .all(`%${String(routeFilter).toLowerCase()}%`)
    : db.prepare('SELECT * FROM monthly_passes ORDER BY id ASC').all();

  return {
    tariffRules: tariffs,
    monthlyPasses: passes
  };
}

function registerReadTools(server, db) {
  server.registerTool(
    'plan_journey',
    {
      description: 'Plan a VRAP public transit journey across GTFS stops and Registrų Centras addresses (supports depart_at/arrive_by, selectable nearby-stop walkRadiusM up to 3000m, and 0..3 via stops).',
      inputSchema: {
        from: z.string().min(1).max(200),
        to: z.string().min(1).max(200),
        via: z
          .array(
            z.union([
              z.string().min(1).max(200),
              z.object({
                query: z.string().min(1).max(200),
                stopoverMin: z.number().int().optional()
              })
            ])
          )
          .max(3)
          .optional(),
        mode: z.enum(['depart_at', 'arrive_by']).optional().default('depart_at'),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$|^\d{8}$/).optional(),
        timeHm: z.string().regex(/^\d{1,2}:\d{2}(:\d{2})?$/).optional(),
        walkRadiusM: z.number().int().min(0).max(3000).optional().default(1000),
        limit: z.number().int().min(1).max(20).optional().default(5)
      }
    },
    async (args) => {
      try {
        const res = planJourney(db, args);
        return jsonTextResult(res);
      } catch (err) {
        return jsonTextResult({ ok: false, error: err?.message || String(err) }, true);
      }
    }
  );

  server.registerTool(
    'search_stops',
    {
      description: 'Search GTFS bus stops by name (Lithuanian/diacritic/ASCII/Cyrillic-insensitive FTS5).',
      inputSchema: {
        query: z.string().min(1).max(200),
        limit: z.number().int().min(1).max(50).optional().default(12)
      }
    },
    async ({ query, limit = 12 }) => {
      const stops = queryStopsByQuery(db, query, limit);
      return jsonTextResult({ query, count: stops.length, stops });
    }
  );

  server.registerTool(
    'search_addresses',
    {
      description: 'Search Vilnius District stops and Registrų Centras addresses/streets/settlements with live RC fallback when local hits are absent.',
      inputSchema: {
        query: z.string().min(1).max(200),
        limit: z.number().int().min(1).max(50).optional().default(12)
      }
    },
    async ({ query, limit = 12 }) => {
      const local = searchPlaces(db, query, { limit });
      const hasLocalRc = local.some((item) => item.source === 'rc');
      let liveFallback = [];
      if (!hasLocalRc) {
        liveFallback = await liveRcFallback(query, { db, limit: Math.min(limit, 8) });
      }
      const results = [...local, ...liveFallback].slice(0, limit);
      return jsonTextResult({ query, count: results.length, results });
    }
  );

  server.registerTool(
    'get_stop_departures',
    {
      description: 'Get upcoming GTFS departures for a stopId on a given date and time, including active overrides.',
      inputSchema: {
        stopId: z.string().min(1).max(100),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$|^\d{8}$/).optional(),
        fromTimeHm: z.string().regex(/^\d{1,2}:\d{2}(:\d{2})?$/).optional(),
        limit: z.number().int().min(1).max(100).optional().default(20)
      }
    },
    async (args) => {
      try {
        const data = getStopDeparturesData(db, args);
        return jsonTextResult(data, !data.ok);
      } catch (err) {
        return jsonTextResult({ ok: false, error: err?.message || String(err) }, true);
      }
    }
  );

  server.registerTool(
    'list_routes',
    {
      description: 'List VRAP bus routes and corridors, optionally filtered by corridorSlug, search query, or includeCity.',
      inputSchema: {
        corridorSlug: z.string().max(120).optional(),
        query: z.string().max(200).optional(),
        includeCity: z.boolean().optional()
      }
    },
    async ({ corridorSlug, query, includeCity = false }) => {
      const corridors = db
        .prepare('SELECT slug, title_lt, title_json, route_numbers_json, source_url FROM corridors ORDER BY slug ASC')
        .all()
        .map((c) => ({
          slug: c.slug,
          titleLt: c.title_lt,
          titles: safeJsonParse(c.title_json, {}),
          routeNumbers: safeJsonParse(c.route_numbers_json, []),
          sourceUrl: c.source_url
        }));

      const clauses = includeCity ? [] : ["COALESCE(agency_id, '53') != 'judu_vilnius'"];
      const params = [];
      if (corridorSlug) {
        clauses.push('corridor_slug = ?');
        params.push(corridorSlug);
      }
      if (query) {
        const norm = normalizeText(query);
        if (norm) {
          clauses.push('(norm_name LIKE ? OR LOWER(route_short_name) LIKE ?)');
          params.push(`%${norm}%`, `%${String(query).trim().toLowerCase()}%`);
        }
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const routes = db
        .prepare(`SELECT route_id, route_short_name, route_long_name, route_color, corridor_slug FROM routes ${where} ORDER BY route_short_name ASC`)
        .all(...params);

      return jsonTextResult({ count: routes.length, routes, corridors });
    }
  );

  server.registerTool(
    'get_route_details',
    {
      description: 'Get full route details, directional stop sequences, active announcements, timetable overrides, and legacy charts.',
      inputSchema: {
        routeId: z.string().min(1).max(120)
      }
    },
    async ({ routeId }) => {
      const details = getRouteDetailsData(db, routeId);
      return jsonTextResult(details, !details.ok);
    }
  );

  server.registerTool(
    'list_announcements',
    {
      description: 'List VRAP service announcements, schedule changes, fare notices, and disruptions.',
      inputSchema: {
        activeOnly: z.boolean().optional().default(true),
        severity: z.enum(['disruption', 'schedule_change', 'fare', 'info']).optional(),
        corridorSlug: z.string().max(120).optional(),
        routeShortName: z.string().max(40).optional(),
        limit: z.number().int().min(1).max(100).optional().default(20)
      }
    },
    async (args) => {
      const announcements = listAnnouncementsData(db, args);
      return jsonTextResult({ count: announcements.length, announcements });
    }
  );

  server.registerTool(
    'get_fares_and_passes',
    {
      description: 'Get current VRAP tariff rules (Decision T3-410) and monthly pass pricing tables.',
      inputSchema: {
        routeFilter: z.string().max(120).optional()
      }
    },
    async ({ routeFilter }) => {
      return jsonTextResult(getFaresAndPassesData(db, routeFilter));
    }
  );

  server.registerTool(
    'get_legacy_page',
    {
      description: 'Retrieve preserved official vrap.lt non-timetable page content by slug (e.g., kontaktai, menesiniai-bilietai, teisine-informacija).',
      inputSchema: {
        slug: z.string().min(1).max(160)
      }
    },
    async ({ slug }) => {
      const row = db.prepare('SELECT * FROM site_pages WHERE slug = ?').get(slug.trim());
      if (!row) {
        const slugs = db.prepare('SELECT slug, category, title_lt FROM site_pages ORDER BY slug ASC').all();
        return jsonTextResult({ ok: false, error: 'page_not_found', slug, availablePages: slugs }, true);
      }
      return jsonTextResult({
        ok: true,
        page: {
          slug: row.slug,
          category: row.category,
          titleLt: row.title_lt,
          summaryLt: row.summary_lt,
          bodyHtmlLt: row.body_html_lt,
          plainTextLt: row.plain_text_lt,
          attachments: safeJsonParse(row.attachments_json, []),
          translations: safeJsonParse(row.translations_json, {}),
          sourceUrl: row.source_url,
          updatedAt: row.updated_at
        }
      });
    }
  );

  server.registerTool(
    'get_data_contradictions',
    {
      description: 'List detected data/timing contradictions between legacy vrap.lt pages and GTFS feed plus CTO resolutions.',
      inputSchema: {
        category: z.string().max(120).optional()
      }
    },
    async ({ category }) => {
      const rows = category
        ? db.prepare('SELECT * FROM data_contradictions WHERE category = ? ORDER BY detected_at DESC').all(category)
        : db.prepare('SELECT * FROM data_contradictions ORDER BY detected_at DESC').all();
      return jsonTextResult({ count: rows.length, contradictions: rows });
    }
  );
}

function guardWriteCall(db, toolName, args, authContext) {
  const actor = args?.actor || 'mcp-operator';
  if (!authContext?.authorized) {
    logMcpAudit(db, toolName, actor, args, 'denied_unauthorized');
    return {
      ok: false,
      response: jsonTextResult(
        {
          ok: false,
          statusCode: 401,
          error: 'unauthorized',
          message: 'Bearer token authorization required for MCP write tools.'
        },
        true
      )
    };
  }
  return { ok: true, actor };
}

function registerWriteTools(server, db, authContext) {
  server.registerTool(
    'publish_announcement',
    {
      description: 'Bearer-protected write tool: publish or update a VRAP service announcement with HTML sanitization and FTS5 indexing.',
      inputSchema: {
        slug: z.string().regex(/^[a-z0-9-]+$/).max(140).optional(),
        titleLt: z.string().min(3).max(300),
        summaryLt: z.string().min(3).max(600),
        bodyHtmlLt: z.string().min(1).max(30000),
        severity: z.enum(['disruption', 'schedule_change', 'fare', 'info']).default('info'),
        affectedRoutes: z.array(z.string().max(40)).max(50).optional().default([]),
        affectedCorridor: z.string().max(120).optional().nullable(),
        effectiveFrom: z.string().max(40).optional().nullable(),
        effectiveUntil: z.string().max(40).optional().nullable(),
        translationsJson: z.union([z.string(), z.record(z.any())]).optional().default('{}'),
        actor: z.string().min(1).max(120).optional().default('mcp-operator')
      }
    },
    async (args) => {
      const gate = guardWriteCall(db, 'publish_announcement', args, authContext);
      if (!gate.ok) return gate.response;

      try {
        assertWritable(db);
        const nowIso = new Date().toISOString();
        const slug =
          args.slug ||
          `${normalizeText(args.titleLt).replace(/\s+/g, '-').slice(0, 60) || 'announcement'}-${Date.now().toString(36)}`;
        const cleanHtml = sanitizeBodyHtml(args.bodyHtmlLt);
        const translationsStr =
          typeof args.translationsJson === 'string'
            ? args.translationsJson
            : JSON.stringify(args.translationsJson || {});
        const routesJson = JSON.stringify(args.affectedRoutes || []);

        const tx = db.transaction(() => {
          db.prepare(`
            INSERT INTO announcements (
              slug, published_at, updated_at, title_lt, summary_lt, body_html_lt,
              severity, affected_routes_json, affected_corridor, is_active,
              effective_from, effective_until, translations_json, created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
            ON CONFLICT(slug) DO UPDATE SET
              updated_at = excluded.updated_at,
              title_lt = excluded.title_lt,
              summary_lt = excluded.summary_lt,
              body_html_lt = excluded.body_html_lt,
              severity = excluded.severity,
              affected_routes_json = excluded.affected_routes_json,
              affected_corridor = excluded.affected_corridor,
              is_active = 1,
              effective_from = excluded.effective_from,
              effective_until = excluded.effective_until,
              translations_json = excluded.translations_json,
              created_by = excluded.created_by
          `).run(
            slug,
            nowIso,
            nowIso,
            args.titleLt,
            args.summaryLt,
            cleanHtml,
            args.severity,
            routesJson,
            args.affectedCorridor || null,
            args.effectiveFrom || null,
            args.effectiveUntil || null,
            translationsStr,
            gate.actor
          );

          db.prepare('DELETE FROM announcements_fts WHERE slug = ?').run(slug);
          db.prepare(`
            INSERT INTO announcements_fts (slug, title_lt, summary_lt, affected_routes_json)
            VALUES (?, ?, ?, ?)
          `).run(slug, args.titleLt, args.summaryLt, routesJson);
        });
        tx();

        logMcpAudit(db, 'publish_announcement', gate.actor, { slug, severity: args.severity }, 'ok');
        return jsonTextResult({ ok: true, slug, bodyHtmlLt: cleanHtml, updatedAt: nowIso });
      } catch (err) {
        logMcpAudit(db, 'publish_announcement', gate.actor, args, `error:${err?.code || err?.message}`);
        return jsonTextResult({ ok: false, error: err?.code || 'write_failed', message: err?.message || String(err) }, true);
      }
    }
  );

  server.registerTool(
    'upsert_timetable_override',
    {
      description: 'Bearer-protected write tool: create or update a non-destructive timetable override layered over GTFS.',
      inputSchema: {
        routeShortName: z.string().min(1).max(40),
        stopNamePattern: z.string().max(160).optional().nullable(),
        dayType: z.enum(['workday', 'saturday', 'sunday', 'all']).optional().default('all'),
        oldTimeHm: z.string().regex(/^\d{1,2}:\d{2}$/).optional().nullable(),
        newTimeHm: z.string().regex(/^\d{1,2}:\d{2}$/).optional().nullable(),
        noteLt: z.string().min(1).max(1000),
        actor: z.string().min(1).max(120).optional().default('mcp-operator')
      }
    },
    async (args) => {
      const gate = guardWriteCall(db, 'upsert_timetable_override', args, authContext);
      if (!gate.ok) return gate.response;

      try {
        assertWritable(db);
        const nowIso = new Date().toISOString();
        const existing = db
          .prepare(`
            SELECT id FROM timetable_overrides
            WHERE route_short_name = ?
              AND COALESCE(stop_name_pattern, '') = ?
              AND day_type = ?
              AND COALESCE(old_time_hm, '') = ?
            LIMIT 1
          `)
          .get(
            args.routeShortName,
            args.stopNamePattern || '',
            args.dayType,
            args.oldTimeHm || ''
          );

        let overrideId;
        if (existing) {
          db.prepare(`
            UPDATE timetable_overrides
            SET new_time_hm = ?, note_lt = ?, is_active = 1, updated_at = ?, updated_by = ?
            WHERE id = ?
          `).run(args.newTimeHm || null, args.noteLt, nowIso, gate.actor, existing.id);
          overrideId = existing.id;
        } else {
          const info = db
            .prepare(`
              INSERT INTO timetable_overrides (
                route_short_name, stop_name_pattern, day_type, old_time_hm, new_time_hm,
                note_lt, is_active, updated_at, updated_by
              ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
            `)
            .run(
              args.routeShortName,
              args.stopNamePattern || null,
              args.dayType,
              args.oldTimeHm || null,
              args.newTimeHm || null,
              args.noteLt,
              nowIso,
              gate.actor
            );
          overrideId = Number(info.lastInsertRowid);
        }

        logMcpAudit(db, 'upsert_timetable_override', gate.actor, { overrideId, routeShortName: args.routeShortName }, 'ok');
        return jsonTextResult({ ok: true, id: overrideId, routeShortName: args.routeShortName, updatedAt: nowIso });
      } catch (err) {
        logMcpAudit(db, 'upsert_timetable_override', gate.actor, args, `error:${err?.code || err?.message}`);
        return jsonTextResult({ ok: false, error: err?.code || 'write_failed', message: err?.message || String(err) }, true);
      }
    }
  );

  server.registerTool(
    'update_site_page',
    {
      description: 'Bearer-protected write tool: update a preserved site page with HTML sanitization.',
      inputSchema: {
        slug: z.string().regex(/^[a-z0-9-]+$/).min(1).max(160),
        titleLt: z.string().min(1).max(300),
        summaryLt: z.string().min(1).max(600),
        bodyHtmlLt: z.string().min(1).max(100000),
        translationsJson: z.union([z.string(), z.record(z.any())]).optional().default('{}'),
        actor: z.string().min(1).max(120).optional().default('mcp-operator')
      }
    },
    async (args) => {
      const gate = guardWriteCall(db, 'update_site_page', args, authContext);
      if (!gate.ok) return gate.response;

      try {
        assertWritable(db);
        const nowIso = new Date().toISOString();
        const cleanHtml = sanitizeBodyHtml(args.bodyHtmlLt);
        const plainText = stripHtmlTags(cleanHtml);
        const translationsStr =
          typeof args.translationsJson === 'string'
            ? args.translationsJson
            : JSON.stringify(args.translationsJson || {});

        db.prepare(`
          INSERT INTO site_pages (slug, category, title_lt, summary_lt, body_html_lt, plain_text_lt, translations_json, updated_at)
          VALUES (?, 'about', ?, ?, ?, ?, ?, ?)
          ON CONFLICT(slug) DO UPDATE SET
            title_lt = excluded.title_lt,
            summary_lt = excluded.summary_lt,
            body_html_lt = excluded.body_html_lt,
            plain_text_lt = excluded.plain_text_lt,
            translations_json = excluded.translations_json,
            updated_at = excluded.updated_at
        `).run(args.slug, args.titleLt, args.summaryLt, cleanHtml, plainText, translationsStr, nowIso);

        logMcpAudit(db, 'update_site_page', gate.actor, { slug: args.slug }, 'ok');
        return jsonTextResult({ ok: true, slug: args.slug, bodyHtmlLt: cleanHtml, updatedAt: nowIso });
      } catch (err) {
        logMcpAudit(db, 'update_site_page', gate.actor, args, `error:${err?.code || err?.message}`);
        return jsonTextResult({ ok: false, error: err?.code || 'write_failed', message: err?.message || String(err) }, true);
      }
    }
  );

  server.registerTool(
    'set_emergency_mode',
    {
      description: 'Bearer-protected write tool: switch runtime emergency mode (normal | readonly | maintenance | banner). Bypasses readonly/maintenance write lock for recovery.',
      inputSchema: {
        mode: z.enum(['normal', 'readonly', 'maintenance', 'banner']),
        bannerText: z.string().max(1000).optional().default(''),
        reason: z.string().max(1000).optional().default(''),
        actor: z.string().min(1).max(120).optional().default('mcp-operator')
      }
    },
    async (args) => {
      const gate = guardWriteCall(db, 'set_emergency_mode', args, authContext);
      if (!gate.ok) return gate.response;

      try {
        const status = setEmergencyMode(db, {
          mode: args.mode,
          bannerText: args.bannerText,
          reason: args.reason,
          updatedBy: gate.actor
        });
        logMcpAudit(db, 'set_emergency_mode', gate.actor, { mode: args.mode }, 'ok');
        return jsonTextResult({ ok: true, status });
      } catch (err) {
        logMcpAudit(db, 'set_emergency_mode', gate.actor, args, `error:${err?.message}`);
        return jsonTextResult({ ok: false, error: 'invalid_emergency_mode', message: err?.message || String(err) }, true);
      }
    }
  );

  server.registerTool(
    'trigger_gtfs_resync',
    {
      description: 'Bearer-protected write tool: inspect GTFS sync state (dryRun=true) or execute safe shell-free GTFS re-ingestion.',
      inputSchema: {
        dryRun: z.boolean().optional().default(true),
        actor: z.string().min(1).max(120).optional().default('mcp-operator')
      }
    },
    async (args) => {
      const gate = guardWriteCall(db, 'trigger_gtfs_resync', args, authContext);
      if (!gate.ok) return gate.response;

      try {
        assertWritable(db);
        const lastRun = db
          .prepare("SELECT * FROM sync_runs WHERE source LIKE 'gtfs%' ORDER BY id DESC LIMIT 1")
          .get();

        if (args.dryRun) {
          logMcpAudit(db, 'trigger_gtfs_resync', gate.actor, { dryRun: true }, 'ok_dry_run');
          return jsonTextResult({
            ok: true,
            dryRun: true,
            lastRun: lastRun || null,
            counts: {
              routes: db.prepare('SELECT COUNT(*) AS c FROM routes').get().c,
              stops: db.prepare('SELECT COUNT(*) AS c FROM stops').get().c,
              trips: db.prepare('SELECT COUNT(*) AS c FROM trips').get().c
            }
          });
        }

        const scriptPath = fileURLToPath(new URL('../../scripts/ingest-gtfs.mjs', import.meta.url));
        const { stdout } = await execFileAsync(process.execPath, [scriptPath], {
          timeout: 60000,
          maxBuffer: 1024 * 1024
        });
        logMcpAudit(db, 'trigger_gtfs_resync', gate.actor, { dryRun: false }, 'ok');
        return jsonTextResult({ ok: true, dryRun: false, output: stdout.trim().slice(0, 2000) });
      } catch (err) {
        logMcpAudit(db, 'trigger_gtfs_resync', gate.actor, args, `error:${err?.code || err?.message}`);
        return jsonTextResult({ ok: false, error: err?.code || 'resync_failed', message: err?.message || String(err) }, true);
      }
    }
  );
}

function registerResources(server, db) {
  const jsonResource = (uri, payload) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: 'application/json',
        text: JSON.stringify(payload, null, 2)
      }
    ]
  });

  server.registerResource(
    'agency-info',
    'vrap://agency/info',
    { title: 'VRAP Agency Info', description: 'SĮ Vilniaus rajono autobusų parkas agency metadata & live contact hours', mimeType: 'application/json' },
    async (uri) => {
      const agencies = db.prepare('SELECT * FROM agencies').all();
      return jsonResource(uri, { agencies, contacts: getContactAvailability() });
    }
  );

  server.registerResource(
    'routes-index',
    'vrap://routes/index',
    { title: 'VRAP Routes & Corridors Index', description: 'All VRAP corridors and GTFS bus routes', mimeType: 'application/json' },
    async (uri) => {
      const corridors = db.prepare('SELECT slug, title_lt, route_numbers_json FROM corridors ORDER BY slug ASC').all();
      const routes = db
        .prepare("SELECT route_id, route_short_name, route_long_name, corridor_slug FROM routes WHERE COALESCE(agency_id, '53') != 'judu_vilnius' ORDER BY route_short_name ASC")
        .all();
      return jsonResource(uri, { corridors, routes });
    }
  );

  server.registerResource(
    'active-announcements',
    'vrap://announcements/active',
    { title: 'Active VRAP Announcements', description: 'Currently active service disruptions, schedule changes, and fare notices', mimeType: 'application/json' },
    async (uri) => {
      return jsonResource(uri, { announcements: listAnnouncementsData(db, { activeOnly: true, limit: 50 }) });
    }
  );

  server.registerResource(
    'current-fares',
    'vrap://fares/current',
    { title: 'Current VRAP Fares & Monthly Passes', description: 'Decision T3-410 tariff rules and monthly pass prices', mimeType: 'application/json' },
    async (uri) => {
      return jsonResource(uri, getFaresAndPassesData(db));
    }
  );

  server.registerResource(
    'all-contradictions',
    'vrap://contradictions/all',
    { title: 'VRAP Data Contradictions Ledger', description: 'Detected contradictions between legacy vrap.lt pages and GTFS feed with CTO resolutions', mimeType: 'application/json' },
    async (uri) => {
      const contradictions = db.prepare('SELECT * FROM data_contradictions ORDER BY detected_at DESC').all();
      return jsonResource(uri, { contradictions });
    }
  );

  server.registerResource(
    'emergency-status',
    'vrap://emergency/status',
    { title: 'VRAP Emergency Circuit-Breaker Status', description: 'Current runtime emergency mode and banner state', mimeType: 'application/json' },
    async (uri) => {
      return jsonResource(uri, getEmergencyStatus(db));
    }
  );
}

function registerPrompts(server) {
  server.registerPrompt(
    'plan_passenger_trip',
    {
      title: 'Plan Passenger Trip',
      description: 'Guide an assistant to plan a door-to-door or stop-to-stop VRAP transit trip using live tools.',
      argsSchema: {
        from: z.string(),
        to: z.string(),
        language: z.string().optional(),
        timePreference: z.string().optional()
      }
    },
    async ({ from, to, language = 'lt', timePreference = 'now' }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Plan a VRAP bus journey from "${from}" to "${to}" (${timePreference}). Respond in language "${language}". First call search_addresses/search_stops if ambiguous, then call plan_journey, and check list_announcements for any active disruptions on the recommended routes.`
          }
        }
      ]
    })
  );

  server.registerPrompt(
    'draft_disruption_announcement',
    {
      title: 'Draft Disruption Announcement',
      description: 'Prepare a structured Lithuanian + translated disruption announcement for VRAP operators.',
      argsSchema: {
        routeShortName: z.string(),
        reason: z.string(),
        effectiveFrom: z.string().optional(),
        severity: z.string().optional()
      }
    },
    async ({ routeShortName, reason, effectiveFrom = 'today', severity = 'disruption' }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Inspect route ${routeShortName} with get_route_details, then draft a clear Lithuanian announcement (severity=${severity}, effectiveFrom=${effectiveFrom}) explaining: ${reason}. Include concise translations (en/pl/ru) before calling publish_announcement.`
          }
        }
      ]
    })
  );

  server.registerPrompt(
    'handle_lost_item_case',
    {
      title: 'Handle Lost Item Case',
      description: 'Triage a passenger lost-and-found inquiry with live VRAP dispatch/office hours and depot guidance.',
      argsSchema: {
        itemDescription: z.string(),
        routeHint: z.string().optional(),
        lostDate: z.string().optional()
      }
    },
    async ({ itemDescription, routeHint = 'unknown', lostDate = 'recent' }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Help a passenger locate a lost item ("${itemDescription}", route "${routeHint}", date "${lostDate}"). Read vrap://agency/info for live Europe/Vilnius dispatch (+370 5 237 1837) and office (+370 5 238 1047) hours, explain that found items stay with the driver until shift end before transfer to Švenčionių g. 112, Nemenčinė depot, and direct them to /lost-found to submit a ticket.`
          }
        }
      ]
    })
  );

  server.registerPrompt(
    'audit_timetable_change',
    {
      title: 'Audit Timetable Change',
      description: 'Compare a claimed timetable change against GTFS, legacy vrap.lt charts, and contradiction ledger.',
      argsSchema: {
        routeShortName: z.string(),
        sourceClaim: z.string()
      }
    },
    async ({ routeShortName, sourceClaim }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Audit timetable claim for route ${routeShortName}: "${sourceClaim}". Inspect get_route_details, get_data_contradictions, and list_announcements; determine whether a non-destructive upsert_timetable_override is warranted.`
          }
        }
      ]
    })
  );
}

/**
 * Create a fresh McpServer instance wired to the provided SQLite db.
 * Must be called per stateless HTTP request or once for a stdio process.
 */
export function createVrapMcpServer(db, opts = {}) {
  const server = new McpServer(SERVER_INFO);
  const authContext = {
    authorized: Boolean(opts.isStdioAuthorized || opts.isAuthorized)
  };

  registerReadTools(server, db);
  registerWriteTools(server, db, authContext);
  registerResources(server, db);
  registerPrompts(server);

  return server;
}

function findUnauthorizedWriteCall(body) {
  const messages = Array.isArray(body) ? body : body && typeof body === 'object' ? [body] : [];
  for (const msg of messages) {
    if (msg?.method === 'tools/call') {
      const toolName = msg?.params?.name;
      if (WRITE_TOOL_NAMES.has(toolName)) {
        return {
          id: msg.id ?? null,
          toolName,
          actor: msg?.params?.arguments?.actor || 'http-anonymous',
          args: msg?.params?.arguments || {}
        };
      }
    }
  }
  return null;
}

/**
 * Create an Express router serving stateless Streamable HTTP MCP 2.0 at '/'.
 * Enforces Host/Origin DNS rebinding protection, 405 on GET/DELETE, and Bearer auth on write tools.
 */
export function createMcpHttpRouter(db, opts = {}) {
  const router = express.Router();

  router.use((req, res, next) => {
    const verdict = checkMcpHostOrigin(req.headers, opts);
    if (!verdict.ok) {
      return res.status(verdict.status).json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32000, message: verdict.error }
      });
    }
    return next();
  });

  router.use(express.json({ limit: '512kb' }));

  router.get('/', (_req, res) => {
    res.status(405).set('Allow', 'POST').json({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32000, message: 'Method not allowed. Stateless MCP endpoint supports POST only.' }
    });
  });

  router.delete('/', (_req, res) => {
    res.status(405).set('Allow', 'POST').json({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32000, message: 'Method not allowed. Stateless MCP endpoint has no sessions to delete.' }
    });
  });

  router.post('/', async (req, res) => {
    const expectedToken = opts.writeToken !== undefined ? opts.writeToken : process.env.VRAP_MCP_WRITE_TOKEN;
    const isAuthorized = verifyBearerToken(req.headers, expectedToken);

    const deniedCall = !isAuthorized ? findUnauthorizedWriteCall(req.body) : null;
    if (deniedCall) {
      logMcpAudit(db, deniedCall.toolName, deniedCall.actor, deniedCall.args, 'denied_401');
      return res.status(401).json({
        jsonrpc: '2.0',
        id: deniedCall.id,
        error: { code: -32001, message: 'Unauthorized: valid Authorization: Bearer token required for write tools.' }
      });
    }

    const server = createVrapMcpServer(db, { isAuthorized });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true
    });

    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      Promise.resolve(transport.close()).catch(() => {});
      Promise.resolve(server.close()).catch(() => {});
    };
    res.on('close', cleanup);

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error('[vrap-mcp] HTTP transport error:', err?.message || err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          id: req.body?.id ?? null,
          error: { code: -32603, message: 'Internal MCP transport error' }
        });
      }
    } finally {
      cleanup();
    }
  });

  return router;
}
