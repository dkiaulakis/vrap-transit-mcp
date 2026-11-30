import { performance } from 'perf_hooks';
import { pathToFileURL } from 'url';
import { openDatabase } from '../src/db/schema.js';
import { ingestVrap } from './ingest-vrap.mjs';
import { ingestGtfs } from './ingest-gtfs.mjs';
import { ingestRcAddresses } from './ingest-rc-addresses.mjs';
import { ingestJarBusinesses } from './ingest-jar-businesses.mjs';
import { auditContradictions } from './audit-contradictions.mjs';

const REQUIRED_MINIMUMS = [
  ['routes', 130],
  ['stops', 1900],
  ['trips', 1500],
  ['stop_times', 25000],
  ['vrap_legacy_charts', 480],
  ['site_pages', 20],
  ['announcements', 70],
  ['rc_addresses', 1000],
  ['data_contradictions', 5]
];

function benchmarkFts(db, table, queryExpr) {
  const sql = `SELECT * FROM ${table} WHERE ${table} MATCH ? LIMIT 10`;
  const stmt = db.prepare(sql);
  // Warm up page cache once
  stmt.all(queryExpr);
  const runs = 5;
  const latencies = [];
  let rows = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    rows = stmt.all(queryExpr);
    latencies.push(performance.now() - t0);
  }
  const avgMs = latencies.reduce((a, b) => a + b, 0) / runs;
  const minMs = Math.min(...latencies);
  const maxMs = Math.max(...latencies);
  return {
    query: queryExpr,
    hits: rows.length,
    avgMs: Number(avgMs.toFixed(3)),
    minMs: Number(minMs.toFixed(3)),
    maxMs: Number(maxMs.toFixed(3))
  };
}

export async function runAll(opts = {}) {
  const db = openDatabase();
  const tStart = performance.now();
  try {
    console.log('[1/4] Ingesting vrap.lt WordPress pages, corridors, charts, fares, posts...');
    const vrapStats = await ingestVrap(db);
    console.log('      -> vrap:', JSON.stringify(vrapStats));

    console.log('[2/4] Ingesting VilniausR.zip GTFS feed...');
    const gtfsStats = await ingestGtfs(db, { force: Boolean(opts.force) });
    console.log('      -> gtfs:', JSON.stringify(gtfsStats));

    console.log('[3/5] Ingesting Registrų Centras Spinta addresses & geometries...');
    const rcStats = await ingestRcAddresses(db);
    console.log('      -> rc:', JSON.stringify(rcStats));

    console.log('[4/5] Ingesting Registrų Centras JAR active Vilnius businesses...');
    try {
      const jarStats = await ingestJarBusinesses(db);
      console.log('      -> jar:', JSON.stringify(jarStats));
    } catch (jarErr) {
      console.warn('      -> jar skipped (non-fatal):', jarErr?.message || jarErr);
    }

    console.log('[5/5] Running OCR + programmatic contradiction audit...');
    const auditRes = await auditContradictions(db);
    console.log('      -> audit:', JSON.stringify({
      contradictionsCount: auditRes.contradictionsCount,
      overridesCount: auditRes.overridesCount,
      ocrTargets: auditRes.ocrResults.length
    }));

    const tables = [
      'agencies', 'corridors', 'routes', 'stops', 'calendar', 'calendar_dates',
      'trips', 'stop_times', 'shapes', 'vrap_legacy_charts', 'rc_addresses', 'jar_entities',
      'announcements', 'site_pages', 'monthly_passes', 'tariff_rules',
      'timetable_overrides', 'data_contradictions', 'site_audit_meta', 'sync_runs'
    ];
    const counts = {};
    for (const tbl of tables) {
      counts[tbl] = db.prepare(`SELECT COUNT(*) AS c FROM ${tbl}`).get().c;
    }

    const ftsBenchmarks = {
      stops_fts_nemencine: benchmarkFts(db, 'stops_fts', 'nemencin*'),
      stops_fts_maisiagala: benchmarkFts(db, 'stops_fts', 'maisiagal*'),
      rc_addresses_fts_baznycios: benchmarkFts(db, 'rc_addresses_fts', 'baznycios*'),
      rc_addresses_fts_svencioniu: benchmarkFts(db, 'rc_addresses_fts', 'svencioniu*')
    };

    const monthlyPasses = db.prepare('SELECT id, route_label, pass_type, price_full_eur, price_50_eur, price_80_eur, notes_lt FROM monthly_passes ORDER BY id').all();

    console.log('\n=== TABLE COUNTS ===');
    console.log(JSON.stringify(counts, null, 2));

    console.log('\n=== FTS5 BENCHMARK LATENCIES (ms) ===');
    console.log(JSON.stringify(ftsBenchmarks, null, 2));

    console.log('\n=== MONTHLY PASSES (VERBATIM) ===');
    console.log(JSON.stringify(monthlyPasses, null, 2));

    console.log('\n=== OCR COMPARISON SUMMARY ===');
    console.log(JSON.stringify(auditRes.ocrResults, null, 2));

    const failures = [];
    for (const [tbl, min] of REQUIRED_MINIMUMS) {
      if ((counts[tbl] ?? 0) < min) {
        failures.push(`${tbl}: got ${counts[tbl] ?? 0}, expected >= ${min}`);
      }
    }

    const totalSec = ((performance.now() - tStart) / 1000).toFixed(2);
    console.log(`\nTotal pipeline duration: ${totalSec}s`);

    if (failures.length > 0) {
      console.error('MINIMUM THRESHOLD FAILURES:\n - ' + failures.join('\n - '));
      process.exitCode = 1;
    } else {
      console.log('ALL MINIMUM THRESHOLDS PASSED.');
    }

    return { counts, ftsBenchmarks, monthlyPasses, ocrResults: auditRes.ocrResults, failures };
  } finally {
    db.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const force = process.argv.includes('--force');
  await runAll({ force });
}
