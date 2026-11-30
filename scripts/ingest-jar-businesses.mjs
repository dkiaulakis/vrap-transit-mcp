import readline from 'node:readline';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { openDatabase } from '../src/db/schema.js';
import { normalizeText } from '../src/utils/normalize.js';

export const JAR_CSV_URL = 'https://www.registrucentras.lt/aduomenys/?byla=JAR_IREGISTRUOTI.csv';

const DEFAULT_TIMEOUT_MS = 120_000;
const BATCH_SIZE = 2000;

/**
 * Remove CSV outer quotes, collapsed double quotes, and Lithuanian decorative quote marks
 * from Registrų Centras JAR entity names (e.g. `"""Paysera LT"", UAB"` -> `Paysera LT, UAB`).
 */
export function cleanJarCompanyName(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    s = s.slice(1, -1);
  }
  s = s.replace(/""+/g, '"');
  s = s.replace(/["„“”«»]/g, '');
  s = s.replace(/\s+,/g, ',').replace(/\s+/g, ' ').trim();
  return s;
}

/**
 * Parse a Vilnius City or Vilnius District address string from JAR_IREGISTRUOTI.csv.
 */
export function parseVilniusJarAddress(rawAddress) {
  const address = cleanJarCompanyName(rawAddress);
  if (!address) {
    return { isVilniusRegion: false, address: '', municipality: '', street: null, houseNr: null, postalCode: null };
  }

  let municipality = '';
  if (/^(Vilnius\s*,|Vilniaus\s+m\.)/i.test(address)) {
    municipality = 'Vilniaus m. sav.';
  } else if (/^Vilniaus\s+r\./i.test(address)) {
    municipality = 'Vilniaus r. sav.';
  } else {
    return { isVilniusRegion: false, address, municipality: '', street: null, houseNr: null, postalCode: null };
  }

  const parts = address.split(',').map((p) => p.trim()).filter(Boolean);
  let postalCode = null;
  if (parts.length > 0 && /^LT-\d{5}$/i.test(parts[parts.length - 1])) {
    postalCode = parts.pop().toUpperCase();
  }

  let street = null;
  let houseNr = null;
  if (parts.length >= 2) {
    const tail = parts[parts.length - 1];
    const streetHouseMatch = tail.match(
      /^(.+?(?:\b(?:g\.|pr\.|al\.|pl\.|skg\.|kel\.|tak\.|aklg\.|a\.|skv\.|mt\.)))\s+(\d+[A-Za-z0-9\-\/]*)$/i
    );
    if (streetHouseMatch) {
      street = streetHouseMatch[1].trim();
      houseNr = streetHouseMatch[2].trim();
    } else if (/\b(?:g\.|pr\.|al\.|pl\.|skg\.|kel\.|tak\.|aklg\.|a\.|skv\.|mt\.)\b/i.test(tail)) {
      street = tail;
    } else {
      const genericHouseMatch = tail.match(/^(.+?)\s+(\d+[A-Za-z]?(?:-\d+[A-Za-z]?)?)$/);
      if (genericHouseMatch && !/\b(?:sen\.|sav\.|m\.|k\.|vs\.|mstl\.)\b/i.test(genericHouseMatch[1])) {
        street = genericHouseMatch[1].trim();
        houseNr = genericHouseMatch[2].trim();
      }
    }
  }

  return {
    isVilniusRegion: true,
    address,
    municipality,
    street,
    houseNr,
    postalCode
  };
}

function splitPipeFields(line) {
  if (!line.includes('"')) return line.split('|');
  const fields = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '""';
        i += 1;
      } else {
        inQuotes = !inQuotes;
        current += ch;
      }
    } else if (ch === '|' && !inQuotes) {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

/**
 * Parse one pipe-delimited line from JAR_IREGISTRUOTI.csv.
 * Columns: ja_kodas|ja_pavadinimas|adresas|ja_reg_data|form_kodas|form_pavadinimas|stat_kodas|stat_pavadinimas|stat_data_nuo|formavimo_data
 */
export function parseJarCsvLine(line) {
  const cleanLine = String(line || '').replace(/^\uFEFF/, '').replace(/\r$/, '');
  if (!cleanLine) return null;
  const cols = splitPipeFields(cleanLine);
  if (cols.length < 7) return null;

  const jaKodas = cols[0].trim();
  if (!/^\d{6,12}$/.test(jaKodas)) return null;

  const name = cleanJarCompanyName(cols[1]);
  if (!name) return null;

  const statusCode = String(cols[6] || '').trim();
  const isActive = statusCode === '0';
  const addrInfo = parseVilniusJarAddress(cols[2]);

  return {
    jaKodas,
    name,
    address: addrInfo.address,
    municipality: addrInfo.municipality,
    street: addrInfo.street,
    houseNr: addrInfo.houseNr,
    postalCode: addrInfo.postalCode,
    isActive,
    isVilniusRegion: addrInfo.isVilniusRegion
  };
}

/**
 * Stream Registrų Centras JAR_IREGISTRUOTI.csv and atomically refresh active Vilnius City + District
 * entities into `jar_entities` + `jar_entities_fts`, preserving cached geocoded coordinates.
 */
export async function ingestJarBusinesses(db, opts = {}) {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const url = opts.url || JAR_CSV_URL;
  const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
  const fetchFn = opts.fetchFn || globalThis.fetch;

  let inputStream = opts.stream || null;
  let controller = null;
  let timer = null;

  if (!inputStream) {
    controller = new AbortController();
    timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetchFn(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'VRAP-Transit-Ingestor/1.0 (https://vrap.mpro.site)',
        Accept: 'text/csv,text/plain,*/*'
      }
    });
    if (!res || !res.ok || !res.body) {
      clearTimeout(timer);
      throw new Error(`HTTP ${res?.status || 'ERR'} fetching JAR CSV from ${url}`);
    }
    inputStream = typeof res.body.getReader === 'function' ? Readable.fromWeb(res.body) : res.body;
  }

  // Preserve previously geocoded coordinates across daily refreshes
  const cachedCoords = new Map();
  for (const row of db.prepare('SELECT ja_kodas, lat, lon, nearest_stop_id, nearest_stop_dist_m FROM jar_entities WHERE lat IS NOT NULL AND lon IS NOT NULL').all()) {
    cachedCoords.set(row.ja_kodas, row);
  }

  // Build quick lookup from existing rc_addresses building coordinates when present
  const rcBuildingByNorm = new Map();
  for (const row of db.prepare("SELECT norm_label, lat, lon, nearest_stop_id, nearest_stop_dist_m FROM rc_addresses WHERE kind = 'building'").all()) {
    if (!rcBuildingByNorm.has(row.norm_label)) rcBuildingByNorm.set(row.norm_label, row);
  }

  let totalLines = 0;
  let activeVilniusCount = 0;
  let vilniusCityCount = 0;
  let vilniusDistrictCount = 0;
  let batch = [];

  db.exec(`
    CREATE TEMP TABLE IF NOT EXISTS _jar_stage (
      ja_kodas TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      norm_name TEXT NOT NULL,
      address TEXT NOT NULL,
      norm_address TEXT NOT NULL,
      municipality TEXT NOT NULL,
      street TEXT,
      house_nr TEXT,
      postal_code TEXT,
      lat REAL,
      lon REAL,
      nearest_stop_id TEXT,
      nearest_stop_dist_m INTEGER,
      updated_at TEXT NOT NULL
    );
    DELETE FROM _jar_stage;
  `);

  const insertStage = db.prepare(`
    INSERT OR REPLACE INTO _jar_stage (
      ja_kodas, name, norm_name, address, norm_address, municipality,
      street, house_nr, postal_code, lat, lon, nearest_stop_id, nearest_stop_dist_m, updated_at
    ) VALUES (
      @ja_kodas, @name, @norm_name, @address, @norm_address, @municipality,
      @street, @house_nr, @postal_code, @lat, @lon, @nearest_stop_id, @nearest_stop_dist_m, @updated_at
    )
  `);

  const flushBatch = db.transaction((rows) => {
    for (const r of rows) insertStage.run(r);
  });

  try {
    const rl = readline.createInterface({ input: inputStream, crlfDelay: Infinity });
    for await (const line of rl) {
      totalLines += 1;
      const parsed = parseJarCsvLine(line);
      if (!parsed || !parsed.isActive || !parsed.isVilniusRegion) continue;

      activeVilniusCount += 1;
      if (parsed.municipality === 'Vilniaus m. sav.') vilniusCityCount += 1;
      else vilniusDistrictCount += 1;

      const normName = normalizeText(parsed.name);
      const normAddress = normalizeText(parsed.address);
      if (!normName) continue;

      const prev = cachedCoords.get(parsed.jaKodas);
      const bldMatch = !prev && parsed.street && parsed.houseNr
        ? rcBuildingByNorm.get(normalizeText(`${parsed.street} ${parsed.houseNr}`))
        : null;
      const geo = prev || bldMatch || null;

      batch.push({
        ja_kodas: parsed.jaKodas,
        name: parsed.name,
        norm_name: normName,
        address: parsed.address,
        norm_address: normAddress,
        municipality: parsed.municipality,
        street: parsed.street,
        house_nr: parsed.houseNr,
        postal_code: parsed.postalCode,
        lat: geo?.lat ?? null,
        lon: geo?.lon ?? null,
        nearest_stop_id: geo?.nearest_stop_id ?? null,
        nearest_stop_dist_m: geo?.nearest_stop_dist_m ?? null,
        updated_at: startedAt
      });

      if (batch.length >= BATCH_SIZE) {
        flushBatch(batch);
        batch = [];
      }
    }
    if (batch.length > 0) {
      flushBatch(batch);
      batch = [];
    }
  } finally {
    if (timer) clearTimeout(timer);
  }

  const swapTx = db.transaction(() => {
    db.prepare('DELETE FROM jar_entities').run();
    db.prepare(`
      INSERT INTO jar_entities (
        ja_kodas, name, norm_name, address, norm_address, municipality,
        street, house_nr, postal_code, lat, lon, nearest_stop_id, nearest_stop_dist_m, updated_at
      )
      SELECT
        ja_kodas, name, norm_name, address, norm_address, municipality,
        street, house_nr, postal_code, lat, lon, nearest_stop_id, nearest_stop_dist_m, updated_at
      FROM _jar_stage
    `).run();

    db.prepare('DELETE FROM jar_entities_fts').run();
    db.prepare(`
      INSERT INTO jar_entities_fts (ja_kodas, name, norm_name, address)
      SELECT ja_kodas, name, norm_name, address FROM jar_entities
    `).run();

    db.exec('DROP TABLE IF EXISTS _jar_stage');

    const stats = {
      totalCsvLines: totalLines,
      activeVilniusTotal: activeVilniusCount,
      vilniusCity: vilniusCityCount,
      vilniusDistrict: vilniusDistrictCount,
      cachedCoordsPreserved: cachedCoords.size
    };

    db.prepare(`
      INSERT INTO sync_runs (source, status, stats_json, duration_ms, started_at)
      VALUES (?, ?, ?, ?, ?)
    `).run('rc_jar', 'ok', JSON.stringify(stats), Date.now() - t0, startedAt);

    return stats;
  });

  return swapTx();
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = openDatabase();
  try {
    const stats = await ingestJarBusinesses(db);
    console.log('ingest-jar-businesses complete:', JSON.stringify(stats, null, 2));
  } finally {
    db.close();
  }
}
