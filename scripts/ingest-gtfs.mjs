import AdmZip from 'adm-zip';
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { openDatabase } from '../src/db/schema.js';
import { normalizeText, parseGtfsTimeSec } from '../src/utils/normalize.js';

const GTFS_URL = 'https://www.visimarsrutai.lt/gtfs/VilniausR.zip';
const RAW_ZIP_PATH = fileURLToPath(new URL('../data/raw/VilniausR.zip', import.meta.url));
const JUDU_GTFS_URL = 'https://www.stops.lt/vilnius/vilnius/gtfs.zip';
const JUDU_RAW_ZIP_PATH = fileURLToPath(new URL('../data/raw/judu_vilnius_gtfs.zip', import.meta.url));
const MAX_CACHE_AGE_MS = 12 * 3600 * 1000;

const CORRIDOR_ROUTE_PREFIXES = {
  'nemencines-kryptis': ['144', '146', '148', '149', '154', '157', '158', '160', '163', '171', '172', '173', '174'],
  'paberzes-kryptis': ['117', '118', '122', '124', '127', '130', '132', '133', '135', '137'],
  'rudnininku-kryptis': ['225', '226', '227', '230', '232', '233', '236'],
  'rukainiu-kryptis': ['175', '179', '196', '200', '204', '206'],
  'sumsko-kryptis': ['186', '188'],
  'turgieliu-kryptis': ['211', '212', '217', '221'],
  'cekoniskiu-kryptis': ['101', '108', '110'],
  'vilnius-vaduvos-mazieji-lygainiai': ['232', '233', '236']
};

function mapRouteToCorridor(shortName, longName) {
  const shortNorm = String(shortName || '').trim().toUpperCase();
  const baseNum = shortNorm.replace(/[^0-9].*$/, '');
  const longNorm = normalizeText(longName || '');

  // Keyword override for Vaduvos / Lygainiai
  if (/(lygain|vaduv|traku voke|guopst)/.test(longNorm)) {
    return 'vilnius-vaduvos-mazieji-lygainiai';
  }

  for (const [corridor, nums] of Object.entries(CORRIDOR_ROUTE_PREFIXES)) {
    if (nums.includes(baseNum)) return corridor;
  }

  if (/(nemencin|bezdon|buivydz|suzion|karaciun)/.test(longNorm)) return 'nemencines-kryptis';
  if (/(paberz|maisiagal|riese|giedraic|kernave|sirvint)/.test(longNorm)) return 'paberzes-kryptis';
  if (/(rudnink|skurbuten|pagiri|vaidot|salinink|prudi)/.test(longNorm)) return 'rudnininku-kryptis';
  if (/(rukain|lavorisk|medinink|kalvel)/.test(longNorm)) return 'rukainiu-kryptis';
  if (/(sumsk|kyvisk|veliuci)/.test(longNorm)) return 'sumsko-kryptis';
  if (/(turgel|tabarisk|rudamin|akmenisk)/.test(longNorm)) return 'turgieliu-kryptis';
  if (/(cekonisk|rastinen|suder|zujun|spaudos)/.test(longNorm)) return 'cekoniskiu-kryptis';
  return null;
}

/** Parse RFC-4180 CSV text (handles BOM, quoted commas/newlines, escaped ""). */
export function parseCsv(text) {
  if (!text) return [];
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  if (rows.length === 0) return [];
  const headers = rows[0].map((h) => h.trim());
  const out = [];
  for (let r = 1; r < rows.length; r++) {
    const vals = rows[r];
    if (vals.length === 1 && vals[0] === '') continue;
    const obj = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = vals[c] !== undefined ? vals[c] : '';
    }
    out.push(obj);
  }
  return out;
}

async function ensureFeedZip(url, destPath, force = false) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  if (!force && fs.existsSync(destPath)) {
    const stat = fs.statSync(destPath);
    if (Date.now() - stat.mtimeMs < MAX_CACHE_AGE_MS && stat.size > 100_000) {
      return { path: destPath, cached: true };
    }
  }

  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'VRAP-Transit-Ingestor/1.0' }
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${url}`);
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(destPath, buf);
      return { path: destPath, cached: false };
    } catch (err) {
      lastErr = err;
      if (attempt < 3) await new Promise((r) => setTimeout(r, 500 * attempt));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

function readZipCsv(zip, filename) {
  const entry = zip.getEntry(filename);
  if (!entry) return [];
  return parseCsv(entry.getData().toString('utf8'));
}

function prepareStatements(db) {
  return {
    insAgency: db.prepare(`
      INSERT OR REPLACE INTO agencies (agency_id, agency_name, agency_url, agency_timezone, agency_lang, agency_phone, agency_email)
      VALUES (@agency_id, @agency_name, @agency_url, @agency_timezone, @agency_lang, @agency_phone, @agency_email)
    `),
    insRoute: db.prepare(`
      INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, route_type, route_color, route_text_color, corridor_slug, norm_name)
      VALUES (@route_id, @agency_id, @route_short_name, @route_long_name, @route_type, @route_color, @route_text_color, @corridor_slug, @norm_name)
    `),
    insStop: db.prepare(`
      INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon, stop_desc, stop_url, wheelchair_boarding)
      VALUES (@stop_id, @stop_name, @norm_name, @stop_lat, @stop_lon, @stop_desc, @stop_url, @wheelchair_boarding)
    `),
    insCal: db.prepare(`
      INSERT OR REPLACE INTO calendar (service_id, monday, tuesday, wednesday, thursday, friday, saturday, sunday, start_date, end_date)
      VALUES (@service_id, @monday, @tuesday, @wednesday, @thursday, @friday, @saturday, @sunday, @start_date, @end_date)
    `),
    insCalDate: db.prepare(`
      INSERT OR REPLACE INTO calendar_dates (service_id, date, exception_type)
      VALUES (@service_id, @date, @exception_type)
    `),
    insTrip: db.prepare(`
      INSERT INTO trips (trip_id, route_id, service_id, trip_short_name, trip_headsign, direction_id, shape_id, wheelchair_accessible, bikes_allowed)
      VALUES (@trip_id, @route_id, @service_id, @trip_short_name, @trip_headsign, @direction_id, @shape_id, @wheelchair_accessible, @bikes_allowed)
    `),
    insStopTime: db.prepare(`
      INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence, pickup_type, drop_off_type)
      VALUES (@trip_id, @arrival_sec, @departure_sec, @stop_id, @stop_sequence, @pickup_type, @drop_off_type)
    `),
    insShape: db.prepare('INSERT INTO shapes (shape_id, points_json) VALUES (?, ?)')
  };
}

function loadFeedTables(zipPath, shapeSampleStep) {
  const zip = new AdmZip(zipPath);
  const agencies = readZipCsv(zip, 'agency.txt');
  const routes = readZipCsv(zip, 'routes.txt');
  const stops = readZipCsv(zip, 'stops.txt');
  const calendar = readZipCsv(zip, 'calendar.txt');
  const calendarDates = readZipCsv(zip, 'calendar_dates.txt');
  const trips = readZipCsv(zip, 'trips.txt');
  const stopTimes = readZipCsv(zip, 'stop_times.txt');
  const rawShapes = readZipCsv(zip, 'shapes.txt');

  const shapeBuckets = new Map();
  for (const pt of rawShapes) {
    if (!pt.shape_id) continue;
    let arr = shapeBuckets.get(pt.shape_id);
    if (!arr) {
      arr = [];
      shapeBuckets.set(pt.shape_id, arr);
    }
    arr.push([
      Number.parseInt(pt.shape_pt_sequence, 10) || 0,
      Number.parseFloat(pt.shape_pt_lat),
      Number.parseFloat(pt.shape_pt_lon)
    ]);
  }
  const downsampledShapes = [];
  for (const [shapeId, pts] of shapeBuckets.entries()) {
    pts.sort((a, b) => a[0] - b[0]);
    const sampled = [];
    for (let i = 0; i < pts.length; i++) {
      if (i === 0 || i === pts.length - 1 || i % shapeSampleStep === 0) {
        sampled.push([Number(pts[i][1].toFixed(6)), Number(pts[i][2].toFixed(6))]);
      }
    }
    downsampledShapes.push({ shape_id: shapeId, points_json: JSON.stringify(sampled) });
  }

  return { agencies, routes, stops, calendar, calendarDates, trips, stopTimes, downsampledShapes };
}

function insertFeedData(stmts, parsed, { prefix = '', agencyIdOverride = null, corridorSlugOverride = null }) {
  const { agencies, routes, stops, calendar, calendarDates, trips, stopTimes, downsampledShapes } = parsed;

  for (const a of agencies) {
    stmts.insAgency.run({
      agency_id: agencyIdOverride || a.agency_id,
      agency_name: a.agency_name,
      agency_url: a.agency_url || null,
      agency_timezone: a.agency_timezone || null,
      agency_lang: a.agency_lang || null,
      agency_phone: a.agency_phone || null,
      agency_email: a.agency_email || null
    });
  }

  for (const r of routes) {
    const longClean = String(r.route_long_name || '').replace(/\s+null$/i, '').trim();
    const corridor = corridorSlugOverride || mapRouteToCorridor(r.route_short_name, longClean);
    stmts.insRoute.run({
      route_id: `${prefix}${r.route_id}`,
      agency_id: agencyIdOverride || r.agency_id || null,
      route_short_name: r.route_short_name,
      route_long_name: longClean,
      route_type: Number.parseInt(r.route_type, 10) || 3,
      route_color: r.route_color || (prefix ? '1D4ED8' : '005A4E'),
      route_text_color: r.route_text_color || 'FFFFFF',
      corridor_slug: corridor,
      norm_name: normalizeText(`${r.route_short_name} ${longClean}`)
    });
  }

  let insertedStops = 0;
  for (const s of stops) {
    const lat = Number.parseFloat(s.stop_lat);
    const lon = Number.parseFloat(s.stop_lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    stmts.insStop.run({
      stop_id: `${prefix}${s.stop_id}`,
      stop_name: s.stop_name,
      norm_name: normalizeText(s.stop_name),
      stop_lat: lat,
      stop_lon: lon,
      stop_desc: s.stop_desc || null,
      stop_url: s.stop_url || null,
      wheelchair_boarding: Number.parseInt(s.wheelchair_boarding, 10) || 0
    });
    insertedStops++;
  }

  for (const c of calendar) {
    stmts.insCal.run({
      service_id: `${prefix}${c.service_id}`,
      monday: Number.parseInt(c.monday, 10) || 0,
      tuesday: Number.parseInt(c.tuesday, 10) || 0,
      wednesday: Number.parseInt(c.wednesday, 10) || 0,
      thursday: Number.parseInt(c.thursday, 10) || 0,
      friday: Number.parseInt(c.friday, 10) || 0,
      saturday: Number.parseInt(c.saturday, 10) || 0,
      sunday: Number.parseInt(c.sunday, 10) || 0,
      start_date: c.start_date,
      end_date: c.end_date
    });
  }

  for (const cd of calendarDates) {
    stmts.insCalDate.run({
      service_id: `${prefix}${cd.service_id}`,
      date: cd.date,
      exception_type: Number.parseInt(cd.exception_type, 10) || 1
    });
  }

  for (const t of trips) {
    stmts.insTrip.run({
      trip_id: `${prefix}${t.trip_id}`,
      route_id: `${prefix}${t.route_id}`,
      service_id: `${prefix}${t.service_id}`,
      trip_short_name: t.trip_short_name || null,
      trip_headsign: t.trip_headsign || null,
      direction_id: Number.parseInt(t.direction_id, 10) || 0,
      shape_id: t.shape_id ? `${prefix}${t.shape_id}` : null,
      wheelchair_accessible: Number.parseInt(t.wheelchair_accessible, 10) || 0,
      bikes_allowed: Number.parseInt(t.bikes_allowed, 10) || 0
    });
  }

  let insertedStopTimes = 0;
  for (const st of stopTimes) {
    const arrSec = parseGtfsTimeSec(st.arrival_time);
    const depSec = parseGtfsTimeSec(st.departure_time);
    if (arrSec == null || depSec == null) continue;
    stmts.insStopTime.run({
      trip_id: `${prefix}${st.trip_id}`,
      arrival_sec: arrSec,
      departure_sec: depSec,
      stop_id: `${prefix}${st.stop_id}`,
      stop_sequence: Number.parseInt(st.stop_sequence, 10) || 0,
      pickup_type: Number.parseInt(st.pickup_type, 10) || 0,
      drop_off_type: Number.parseInt(st.drop_off_type, 10) || 0
    });
    insertedStopTimes++;
  }

  for (const sh of downsampledShapes) {
    stmts.insShape.run(`${prefix}${sh.shape_id}`, sh.points_json);
  }

  return {
    agencies: agencies.length,
    routes: routes.length,
    stops: insertedStops,
    calendar: calendar.length,
    calendarDates: calendarDates.length,
    trips: trips.length,
    stopTimes: insertedStopTimes,
    shapes: downsampledShapes.length
  };
}

export async function ingestGtfs(db, opts = {}) {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const force = Boolean(opts.force);
  const includeJudu = opts.includeJudu !== false;

  const vrapZip = await ensureFeedZip(GTFS_URL, RAW_ZIP_PATH, force);
  const vrapParsed = loadFeedTables(vrapZip.path, 4);

  let juduZip = null;
  let juduParsed = null;
  if (includeJudu) {
    const tJuduStart = Date.now();
    juduZip = await ensureFeedZip(JUDU_GTFS_URL, JUDU_RAW_ZIP_PATH, force);
    juduParsed = {
      startedAt: new Date(tJuduStart).toISOString(),
      t0: tJuduStart,
      parsed: loadFeedTables(juduZip.path, 8)
    };
  }

  const stmts = prepareStatements(db);

  const tx = db.transaction(() => {
    db.prepare('DELETE FROM stop_times').run();
    db.prepare('DELETE FROM trips').run();
    db.prepare('DELETE FROM calendar_dates').run();
    db.prepare('DELETE FROM calendar').run();
    db.prepare('DELETE FROM shapes').run();
    db.prepare('DELETE FROM stops').run();
    db.prepare('DELETE FROM routes').run();
    db.prepare('DELETE FROM agencies').run();

    const vrapCounts = insertFeedData(stmts, vrapParsed, { prefix: '' });

    let juduCounts = null;
    if (juduParsed) {
      juduCounts = insertFeedData(stmts, juduParsed.parsed, {
        prefix: 'judu_',
        agencyIdOverride: 'judu_vilnius',
        corridorSlugOverride: 'vilnius-city-judu'
      });
    }

    db.prepare('DELETE FROM stops_fts').run();
    db.prepare('INSERT INTO stops_fts (stop_id, stop_name, norm_name) SELECT stop_id, stop_name, norm_name FROM stops').run();

    // Match vrap_legacy_charts.matched_stop_id against VRAP stops only (exclude JUDU connectors)
    const vrapStops = db.prepare("SELECT stop_id, norm_name FROM stops WHERE stop_id NOT LIKE 'judu_%'").all();
    const exactStopMap = new Map();
    for (const s of vrapStops) {
      if (!exactStopMap.has(s.norm_name)) exactStopMap.set(s.norm_name, s.stop_id);
    }

    const charts = db.prepare('SELECT id, norm_label FROM vrap_legacy_charts').all();
    const updChart = db.prepare('UPDATE vrap_legacy_charts SET matched_stop_id = ? WHERE id = ?');
    let matchedCharts = 0;
    for (const ch of charts) {
      const cleaned = ch.norm_label
        .replace(/\bnuo\s+20\d{2}.*$/, '')
        .replace(/\bst$/, '')
        .replace(/[0-9]+$/, '')
        .trim();
      let stopId = exactStopMap.get(ch.norm_label) || exactStopMap.get(cleaned) || null;
      if (!stopId && cleaned.length >= 4) {
        const hit = vrapStops.find((s) => s.norm_name.startsWith(cleaned) || cleaned.startsWith(s.norm_name));
        if (hit) stopId = hit.stop_id;
      }
      if (!stopId && cleaned.length >= 4) {
        const firstWord = cleaned.split(' ')[0];
        if (firstWord.length >= 4) {
          const hit = vrapStops.find((s) => s.norm_name.includes(firstWord));
          if (hit) stopId = hit.stop_id;
        }
      }
      if (stopId) {
        updChart.run(stopId, ch.id);
        matchedCharts++;
      }
    }

    const stats = {
      cachedZip: vrapZip.cached,
      ...vrapCounts,
      matchedLegacyCharts: matchedCharts,
      judu: juduCounts ? { cachedZip: juduZip.cached, ...juduCounts } : null
    };

    db.prepare(`
      INSERT INTO sync_runs (source, status, stats_json, duration_ms, started_at)
      VALUES (?, ?, ?, ?, ?)
    `).run('gtfs-vilniaus-r', 'ok', JSON.stringify(stats), Date.now() - t0, startedAt);

    if (juduCounts) {
      db.prepare(`
        INSERT INTO sync_runs (source, status, stats_json, duration_ms, started_at)
        VALUES (?, ?, ?, ?, ?)
      `).run('gtfs_judu_vilnius', 'ok', JSON.stringify({ cachedZip: juduZip.cached, ...juduCounts }), Date.now() - t0, startedAt);
    }

    return stats;
  });

  return tx();
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const force = process.argv.includes('--force');
  const db = openDatabase();
  try {
    const stats = await ingestGtfs(db, { force });
    console.log('ingest-gtfs complete:', JSON.stringify(stats, null, 2));
  } finally {
    db.close();
  }
}
