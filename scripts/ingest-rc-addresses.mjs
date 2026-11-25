import proj4 from 'proj4';
import { pathToFileURL } from 'url';
import { openDatabase } from '../src/db/schema.js';
import { haversineKm, normalizeText } from '../src/utils/normalize.js';

const SPINTA_BASE = 'https://get.data.gov.lt/datasets/gov/rc/ar';

// Official LKS-94 (EPSG:3346) definition
const EPSG_3346 = '+proj=tmerc +lat_0=0 +lon_0=24 +k=0.9998 +x_0=500000 +y_0=0 +ellps=GRS80 +units=m +no_defs';

const VILNIUS_SAV = [
  { id: '2ac95c25-faf0-4db7-aa1a-839b05509cb5', graId: '4c155c69-64c5-4a9c-892c-d9ce6e277126', name: 'Vilniaus rajono savivaldybė' },
  { id: '8e92c395-419b-4b57-8f0c-568358a80fb0', graId: 'b0f06a19-6656-492a-b329-8e682cc14455', name: 'Vilniaus miesto savivaldybė' }
];

function isValidVilniusCoord(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) && lat > 54.3 && lat < 55.2 && lon > 24.7 && lon < 25.9;
}

/** Parse WKT POLYGON/MULTIPOLYGON/LINESTRING (LKS-94 Northing, Easting) and return WGS84 midpoint/centroid. */
export function wktLks94ToWgs84(wkt) {
  if (!wkt || typeof wkt !== 'string') return null;
  // Extract first ring / line inside innermost parentheses
  const parenMatch = wkt.match(/\(([^()]+)\)/);
  if (!parenMatch) return null;
  const pairs = parenMatch[1].split(',').map((p) => p.trim().split(/\s+/).map(Number));
  const validPairs = pairs.filter((p) => p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (validPairs.length === 0) return null;

  let sumN = 0;
  let sumE = 0;
  for (const [n, e] of validPairs) {
    sumN += n;
    sumE += e;
  }
  const avgN = sumN / validPairs.length;
  const avgE = sumE / validPairs.length;

  // CRITICAL: Spinta WKT pairs are (Northing ~6050000, Easting ~580000) -> swap to [Easting, Northing]
  const [lon, lat] = proj4(EPSG_3346, 'WGS84', [avgE, avgN]);
  if (!isValidVilniusCoord(lat, lon)) return null;
  return { lat: Number(lat.toFixed(6)), lon: Number(lon.toFixed(6)) };
}

/** Extract a specific point along a WKT LINESTRING (fraction 0..1) in WGS84. */
function wktLineFractionToWgs84(wkt, fraction = 0.5) {
  if (!wkt || typeof wkt !== 'string') return null;
  const parenMatch = wkt.match(/\(([^()]+)\)/);
  if (!parenMatch) return null;
  const pairs = parenMatch[1]
    .split(',')
    .map((p) => p.trim().split(/\s+/).map(Number))
    .filter((p) => p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (pairs.length === 0) return null;
  const idx = Math.min(pairs.length - 1, Math.max(0, Math.floor((pairs.length - 1) * fraction)));
  const [n, e] = pairs[idx];
  const [lon, lat] = proj4(EPSG_3346, 'WGS84', [e, n]);
  if (!isValidVilniusCoord(lat, lon)) return null;
  return { lat: Number(lat.toFixed(6)), lon: Number(lon.toFixed(6)) };
}

async function fetchSpintaJson(url, { timeoutMs = 45000, retries = 5 } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'VRAP-Transit-Ingestor/1.0' }
      });
      if (res.status === 429 || res.status >= 500) {
        const retryAfterSec = Number.parseFloat(res.headers.get('retry-after') || '0');
        const waitMs = Math.max(retryAfterSec * 1000, 1200 * attempt);
        lastErr = new Error(`HTTP ${res.status} for ${url}`);
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }
        throw lastErr;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 1000 * attempt));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

async function fetchAllSpintaPages(baseQueryUrl, { maxPages = 50 } = {}) {
  const rows = [];
  let pageToken = null;
  for (let page = 1; page <= maxPages; page++) {
    const sep = baseQueryUrl.includes('?') ? '&' : '?';
    const url = pageToken
      ? `${baseQueryUrl}${sep}page('${pageToken}')`
      : baseQueryUrl;
    const json = await fetchSpintaJson(url);
    const data = Array.isArray(json._data) ? json._data : [];
    rows.push(...data);
    const nextToken = json._page?.next || null;
    if (!nextToken || data.length === 0) break;
    pageToken = nextToken;
  }
  return rows;
}

async function runPool(items, concurrency, fn) {
  const results = [];
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const current = idx++;
      results[current] = await fn(items[current], current);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

function buildSpatialNearestStopFinder(stops) {
  return function findNearestStop(lat, lon) {
    let bestStop = null;
    let bestDistKm = Infinity;
    // Fast bounding-box prefilter (~15 km)
    const dLat = 0.14;
    const dLon = 0.24;
    for (const s of stops) {
      if (Math.abs(s.stop_lat - lat) > dLat || Math.abs(s.stop_lon - lon) > dLon) continue;
      const d = haversineKm(lat, lon, s.stop_lat, s.stop_lon);
      if (d < bestDistKm) {
        bestDistKm = d;
        bestStop = s;
      }
    }
    if (!bestStop) {
      for (const s of stops) {
        const d = haversineKm(lat, lon, s.stop_lat, s.stop_lon);
        if (d < bestDistKm) {
          bestDistKm = d;
          bestStop = s;
        }
      }
    }
    return bestStop
      ? { stopId: bestStop.stop_id, distM: Math.round(bestDistKm * 1000) }
      : { stopId: null, distM: null };
  };
}

export async function ingestRcAddresses(db) {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();

  const stops = db.prepare('SELECT stop_id, stop_name, stop_lat, stop_lon FROM stops').all();
  const findNearestStop = buildSpatialNearestStopFinder(stops);

  // 1. Fetch Seniūnijos for Vilnius District + Vilnius City
  const seniunijaMap = new Map();
  for (const sav of VILNIUS_SAV) {
    const sens = await fetchAllSpintaPages(
      `${SPINTA_BASE}/seniunija/Seniunija?savivaldybe._id='${sav.id}'&select(_id,pavadinimas)`
    );
    for (const s of sens) {
      seniunijaMap.set(s._id, s.pavadinimas);
    }
  }

  // 2. Fetch GyvenamojiVietove + GraGyvenamojiVietove for both municipalities
  const settlementsByKodas = new Map();
  const graSettlementsById = new Map();
  const vrsGraIds = [];
  const vmiGraIds = [];

  for (const sav of VILNIUS_SAV) {
    const [gyvList, graList] = await Promise.all([
      fetchAllSpintaPages(
        `${SPINTA_BASE}/gyvenamojivietove/GyvenamojiVietove?savivaldybe._id='${sav.id}'&select(_id,gyv_kodas,pavadinimas,tipo_santrumpa,seniunija)`
      ),
      fetchAllSpintaPages(
        `${SPINTA_BASE}/gragyvenamojivietove/GraGyvenamojiVietove?savivaldybe._id='${sav.graId}'&select(_id,gyv_kodas,pavadinimas,gyv_vietoves)`
      )
    ]);

    for (const g of gyvList) {
      settlementsByKodas.set(g.gyv_kodas, {
        ...g,
        municipality: sav.name,
        seniunijaName: g.seniunija?._id ? (seniunijaMap.get(g.seniunija._id) || null) : null
      });
    }

    for (const gra of graList) {
      const coords = wktLks94ToWgs84(gra.gyv_vietoves);
      if (!coords) continue;
      const meta = settlementsByKodas.get(gra.gyv_kodas);
      const entry = {
        graId: gra._id,
        gyvKodas: gra.gyv_kodas,
        graName: gra.pavadinimas,
        settlementName: meta?.pavadinimas || gra.pavadinimas,
        tipoSantrumpa: meta?.tipo_santrumpa || '',
        municipality: meta?.municipality || sav.name,
        seniunija: meta?.seniunijaName || null,
        lat: coords.lat,
        lon: coords.lon
      };
      graSettlementsById.set(gra._id, entry);
      if (sav.id === VILNIUS_SAV[0].id) vrsGraIds.push(gra._id);
      else vmiGraIds.push(gra._id);
    }
  }

  // 3. Fetch GraGatve streets in bounded batches for Vilnius District & Vilnius City
  const allGraIds = [...vrsGraIds, ...vmiGraIds];
  const batches = [];
  const BATCH_SIZE = 35;
  for (let i = 0; i < allGraIds.length; i += BATCH_SIZE) {
    batches.push(allGraIds.slice(i, i + BATCH_SIZE));
  }

  const rawStreets = [];
  await runPool(batches, 2, async (batch) => {
    const filter = batch.map((id) => `gyvenamoji_vietove._id='${id}'`).join('|');
    const url = `${SPINTA_BASE}/gragatve/GraGatve?(${filter})&select(_id,gat_kodas,pavadinimas,gyvenamoji_vietove,gatves)`;
    const rows = await fetchAllSpintaPages(url, { maxPages: 12 });
    rawStreets.push(...rows);
    await new Promise((r) => setTimeout(r, 120));
  });

  // Also fetch Gatve text metadata for Nemenčinė + sample verification
  const nemencineSettlement = [...settlementsByKodas.values()].find((s) => s.gyv_kodas === 21949);
  const gatveMetaByKodas = new Map();
  if (nemencineSettlement?._id) {
    const nemGatves = await fetchAllSpintaPages(
      `${SPINTA_BASE}/gatve/Gatve?gyvenamoji_vietove._id='${nemencineSettlement._id}'&select(gat_kodas,pavadinimas,tipo_santrumpa)`
    );
    for (const gt of nemGatves) gatveMetaByKodas.set(gt.gat_kodas, gt);
  }

  // Prepare rows to upsert
  const addressRows = [];
  let baznyciosWkt = null;
  let svencioniuWkt = null;
  let soduWkt = null;
  let gelezinkelioWkt = null;

  for (const s of graSettlementsById.values()) {
    const label = s.tipoSantrumpa && !s.settlementName.endsWith(s.tipoSantrumpa)
      ? `${s.settlementName} ${s.tipoSantrumpa}`
      : s.graName || s.settlementName;
    const nearest = findNearestStop(s.lat, s.lon);
    addressRows.push({
      rc_id: `gyv:${s.gyvKodas}`,
      kind: 'settlement',
      label,
      norm_label: normalizeText(label),
      municipality: s.municipality,
      seniunija: s.seniunija,
      settlement: s.settlementName,
      street: null,
      house_nr: null,
      postal_code: null,
      lat: s.lat,
      lon: s.lon,
      nearest_stop_id: nearest.stopId,
      nearest_stop_dist_m: nearest.distM
    });
  }

  const seenStreetRcIds = new Set();
  for (const st of rawStreets) {
    const rcId = `gat:${st.gat_kodas}:${st._id.slice(0, 8)}`;
    if (seenStreetRcIds.has(rcId)) continue;
    seenStreetRcIds.add(rcId);

    const parent = graSettlementsById.get(st.gyvenamoji_vietove?._id);
    if (!parent) continue;
    const coords = wktLks94ToWgs84(st.gatves);
    if (!coords) continue;

    if (parent.gyvKodas === 21949 && st.pavadinimas === 'Bažnyčios g.') baznyciosWkt = st.gatves;
    if (parent.gyvKodas === 21949 && st.pavadinimas === 'Švenčionių g.') svencioniuWkt = st.gatves;
    if (parent.gyvKodas === 31003 && st.pavadinimas === 'Sodų g.') soduWkt = st.gatves;
    if (parent.gyvKodas === 31003 && st.pavadinimas === 'Geležinkelio g.') gelezinkelioWkt = st.gatves;

    const label = `${st.pavadinimas}, ${parent.settlementName}`;
    const nearest = findNearestStop(coords.lat, coords.lon);
    addressRows.push({
      rc_id: rcId,
      kind: 'street',
      label,
      norm_label: normalizeText(label),
      municipality: parent.municipality,
      seniunija: parent.seniunija,
      settlement: parent.settlementName,
      street: st.pavadinimas,
      house_nr: null,
      postal_code: null,
      lat: coords.lat,
      lon: coords.lon,
      nearest_stop_id: nearest.stopId,
      nearest_stop_dist_m: nearest.distM
    });
  }

  // Ensure key VRAP buildings + major Vilnius bus/rail hubs with RC-grounded coordinates
  const baznyciosCoords = wktLineFractionToWgs84(baznyciosWkt, 0.35) || { lat: 54.84691, lon: 25.46605 };
  const svencioniuCoords = wktLineFractionToWgs84(svencioniuWkt, 0.35) || { lat: 54.85495, lon: 25.48112 };
  const soduCoords = wktLineFractionToWgs84(soduWkt, 0.5) || { lat: 54.67026, lon: 25.28082 };
  const gelezinkelioCoords = wktLineFractionToWgs84(gelezinkelioWkt, 0.5) || { lat: 54.67048, lon: 25.28430 };

  const gtfsBusStation = stops.find((s) => /vilniaus autobus.*stotis/i.test(s.stop_name));
  const keyBuildings = [
    {
      rc_id: 'vrap:hq-baznycios-21',
      kind: 'building',
      label: 'Bažnyčios g. 21, Nemenčinė (SĮ VRAP administracija)',
      municipality: 'Vilniaus rajono savivaldybė',
      seniunija: 'Nemenčinės miesto',
      settlement: 'Nemenčinė',
      street: 'Bažnyčios g.',
      house_nr: '21',
      postal_code: 'LT-15172',
      lat: baznyciosCoords.lat,
      lon: baznyciosCoords.lon
    },
    {
      rc_id: 'vrap:depot-svencioniu-112',
      kind: 'building',
      label: 'Švenčionių g. 112, Nemenčinė (SĮ VRAP autobusų parkas)',
      municipality: 'Vilniaus rajono savivaldybė',
      seniunija: 'Nemenčinės miesto',
      settlement: 'Nemenčinė',
      street: 'Švenčionių g.',
      house_nr: '112',
      postal_code: 'LT-15168',
      lat: svencioniuCoords.lat,
      lon: svencioniuCoords.lon
    },
    {
      rc_id: 'hub:vilnius-autobus-stotis',
      kind: 'building',
      label: 'Vilniaus autobusų stotis (Sodų g. 22, Vilnius)',
      municipality: 'Vilniaus miesto savivaldybė',
      seniunija: 'Naujamiesčio',
      settlement: 'Vilnius',
      street: 'Sodų g.',
      house_nr: '22',
      postal_code: 'LT-03211',
      lat: gtfsBusStation ? gtfsBusStation.stop_lat : soduCoords.lat,
      lon: gtfsBusStation ? gtfsBusStation.stop_lon : soduCoords.lon
    },
    {
      rc_id: 'hub:vilnius-gelezinkelio-stotis',
      kind: 'building',
      label: 'Vilniaus geležinkelio stotis (Geležinkelio g. 16, Vilnius)',
      municipality: 'Vilniaus miesto savivaldybė',
      seniunija: 'Naujamiesčio',
      settlement: 'Vilnius',
      street: 'Geležinkelio g.',
      house_nr: '16',
      postal_code: 'LT-02100',
      lat: gelezinkelioCoords.lat,
      lon: gelezinkelioCoords.lon
    }
  ];

  for (const b of keyBuildings) {
    if (!isValidVilniusCoord(b.lat, b.lon)) {
      throw new Error(`Invalid coordinates for key building ${b.rc_id}: ${b.lat}, ${b.lon}`);
    }
    const nearest = findNearestStop(b.lat, b.lon);
    addressRows.push({
      ...b,
      norm_label: normalizeText(b.label),
      nearest_stop_id: nearest.stopId,
      nearest_stop_dist_m: nearest.distM
    });
  }

  const tx = db.transaction(() => {
    db.prepare('DELETE FROM rc_addresses').run();
    const ins = db.prepare(`
      INSERT INTO rc_addresses (
        rc_id, kind, label, norm_label, municipality, seniunija, settlement, street,
        house_nr, postal_code, lat, lon, nearest_stop_id, nearest_stop_dist_m
      ) VALUES (
        @rc_id, @kind, @label, @norm_label, @municipality, @seniunija, @settlement, @street,
        @house_nr, @postal_code, @lat, @lon, @nearest_stop_id, @nearest_stop_dist_m
      )
    `);
    for (const row of addressRows) {
      ins.run(row);
    }

    db.prepare('DELETE FROM rc_addresses_fts').run();
    db.prepare(`
      INSERT INTO rc_addresses_fts (rc_id, label, norm_label)
      SELECT rc_id, label, norm_label FROM rc_addresses
    `).run();

    const stats = {
      settlements: addressRows.filter((r) => r.kind === 'settlement').length,
      streets: addressRows.filter((r) => r.kind === 'street').length,
      buildings: addressRows.filter((r) => r.kind === 'building').length,
      total: addressRows.length,
      nemencineGatveVerified: gatveMetaByKodas.size
    };

    db.prepare(`
      INSERT INTO sync_runs (source, status, stats_json, duration_ms, started_at)
      VALUES (?, ?, ?, ?, ?)
    `).run('rc-spinta', 'ok', JSON.stringify(stats), Date.now() - t0, startedAt);

    return stats;
  });

  return tx();
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = openDatabase();
  try {
    const stats = await ingestRcAddresses(db);
    console.log('ingest-rc-addresses complete:', JSON.stringify(stats, null, 2));
  } finally {
    db.close();
  }
}
