import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { promisify } from 'util';
import { openDatabase } from '../src/db/schema.js';
import { formatSecToHm } from '../src/utils/normalize.js';

const execFileAsync = promisify(execFile);

async function runTesseractOnUrl(url, tmpDir, idx) {
  const tmpFile = path.join(tmpDir, `vrap_ocr_${idx}_${Date.now()}.png`);
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'VRAP-Transit-Auditor/1.0' }
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(tmpFile, buf);
    const { stdout } = await execFileAsync('tesseract', [tmpFile, 'stdout', '-l', 'lit'], {
      timeout: 25000
    });
    return stdout.replace(/\r/g, '').trim();
  } finally {
    if (fs.existsSync(tmpFile)) {
      fs.unlinkSync(tmpFile);
    }
  }
}

function getGtfsDeparturesForStopAndRoute(db, stopPattern, routePattern, limit = 12) {
  const rows = db.prepare(`
    SELECT DISTINCT r.route_short_name, s.stop_name, st.departure_sec
    FROM stop_times st
    JOIN trips t ON t.trip_id = st.trip_id
    JOIN routes r ON r.route_id = t.route_id
    JOIN stops s ON s.stop_id = st.stop_id
    WHERE s.norm_name LIKE ? AND r.route_short_name LIKE ?
    ORDER BY st.departure_sec ASC
    LIMIT ?
  `).all(stopPattern, routePattern, limit);
  return rows.map((r) => `${r.route_short_name}@${r.stop_name}:${formatSecToHm(r.departure_sec)}`);
}

export async function auditContradictions(db) {
  const nowIso = new Date().toISOString();
  const tmpDir = os.tmpdir();

  // Select 3+ representative PNG charts from ingested vrap_legacy_charts
  const nemencineChart = db.prepare(`
    SELECT corridor_slug, stop_label, image_url FROM vrap_legacy_charts
    WHERE corridor_slug = 'nemencines-kryptis'
      AND (image_url LIKE '%ISVYKSTA-IS-NEMENCINES-scaled-new.png%' OR image_url LIKE '%Nemencine-2023%')
    ORDER BY image_url DESC LIMIT 1
  `).get();
  const nemencineOldChart = db.prepare(`
    SELECT corridor_slug, stop_label, image_url FROM vrap_legacy_charts
    WHERE corridor_slug = 'nemencines-kryptis' AND image_url LIKE '%Nemencine-2023%'
    LIMIT 1
  `).get();
  const maisiagalaChart = db.prepare(`
    SELECT corridor_slug, stop_label, image_url FROM vrap_legacy_charts
    WHERE corridor_slug = 'paberzes-kryptis' AND norm_label LIKE 'maisiagal%'
    LIMIT 1
  `).get();
  const rudninkaiChart = db.prepare(`
    SELECT corridor_slug, stop_label, image_url FROM vrap_legacy_charts
    WHERE corridor_slug = 'rudnininku-kryptis'
      AND (norm_label LIKE '%rudnink%' OR norm_label LIKE '%pagir%' OR norm_label LIKE '%vilniaus as%')
    ORDER BY CASE WHEN norm_label LIKE '%rudnink%' THEN 0 WHEN norm_label LIKE '%pagir%' THEN 1 ELSE 2 END
    LIMIT 1
  `).get();

  const ocrTargets = [
    { key: 'nemencine_2026', chart: nemencineChart, gtfsQuery: ['%nemencin%', '160%'] },
    { key: 'nemencine_2023', chart: nemencineOldChart, gtfsQuery: ['%nemencin%', '148%'] },
    { key: 'maisiagala_paberze', chart: maisiagalaChart, gtfsQuery: ['%maisiagal%', '135%'] },
    { key: 'rudninkai_corridor', chart: rudninkaiChart, gtfsQuery: ['%pagir%', '232%'] }
  ].filter((t) => t.chart?.image_url);

  const ocrResults = [];
  for (let i = 0; i < ocrTargets.length; i++) {
    const target = ocrTargets[i];
    const ocrText = await runTesseractOnUrl(target.chart.image_url, tmpDir, i);
    const gtfsTimes = getGtfsDeparturesForStopAndRoute(db, target.gtfsQuery[0], target.gtfsQuery[1], 10);
    const excerpt = ocrText.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 12).join(' | ');
    ocrResults.push({
      key: target.key,
      corridor_slug: target.chart.corridor_slug,
      stop_label: target.chart.stop_label,
      image_url: target.chart.image_url,
      ocr_excerpt: excerpt,
      ocr_times_found: [...new Set(ocrText.match(/\b\d{1,2}[.:]\d{2}\b/g) || [])].slice(0, 16),
      gtfs_sample_departures: gtfsTimes
    });
  }

  // Gather DB evidence programmatically
  const totalCharts = db.prepare('SELECT COUNT(*) AS c FROM vrap_legacy_charts').get().c;
  const oldCharts = db.prepare(`
    SELECT COUNT(*) AS c FROM vrap_legacy_charts
    WHERE image_url LIKE '%/2022/%' OR image_url LIKE '%/2023/%' OR image_url LIKE '%/2024/%'
  `).get().c;
  const gtfsCounts = {
    routes: db.prepare('SELECT COUNT(*) AS c FROM routes').get().c,
    stops: db.prepare('SELECT COUNT(*) AS c FROM stops').get().c,
    trips: db.prepare('SELECT COUNT(*) AS c FROM trips').get().c,
    stop_times: db.prepare('SELECT COUNT(*) AS c FROM stop_times').get().c
  };

  const active2026Posts = db.prepare(`
    SELECT wp_post_id, slug, published_at, title_lt, affected_routes_json
    FROM announcements WHERE published_at >= '2026-01-01'
    ORDER BY published_at DESC
  `).all();

  const monthlyPasses = db.prepare('SELECT * FROM monthly_passes ORDER BY id').all();
  const sitePagesMap = new Map(
    db.prepare('SELECT slug, title_lt, plain_text_lt, body_html_lt FROM site_pages').all().map((r) => [r.slug, r])
  );
  const demoMetaRow = db.prepare("SELECT value_json FROM site_audit_meta WHERE key = 'excluded_demo_pages'").get();
  const demoMeta = demoMetaRow ? JSON.parse(demoMetaRow.value_json) : { count: 0, slugs: [], ids: [] };

  const tvarkarasciaiPage = sitePagesMap.get('tvarkarasciai');
  const kontaktaiPage = sitePagesMap.get('kontaktai');
  const menesiniaiPage = sitePagesMap.get('menesiniai-bilietai');
  const teisinePage = sitePagesMap.get('teisine-informacija');

  const contradictions = [
    {
      id: 'contradiction-legacy-png-vs-gtfs',
      category: 'schedules_png_vs_gtfs',
      title: `Static PNG corridor timetables (${totalCharts} images, ${oldCharts} from 2022–2024) vs daily-updated GTFS`,
      vrap_lt_evidence: `Ingested ${totalCharts} unique PNG URLs across 8 corridor pages (${oldCharts} dated 2022–2024). Tesseract lit OCR evidence: ${ocrResults.map((r) => `[${r.key}: ${r.ocr_excerpt.slice(0, 180)} | times=${r.ocr_times_found.join(',')}]`).join(' ; ')}`,
      gtfs_evidence: `VilniausR.zip GTFS has ${gtfsCounts.routes} routes, ${gtfsCounts.stops} stops, ${gtfsCounts.trips} trips, ${gtfsCounts.stop_times} stop_times. Sample GTFS departures: ${ocrResults.map((r) => `${r.key}=[${r.gtfs_sample_departures.slice(0, 5).join(', ')}]`).join(' ; ')}`,
      decision_taken: 'Use VilniausR.zip GTFS + active 2026 timetable_overrides as primary schedule engine; preserve all legacy PNG charts in vrap_legacy_charts with stale-date warnings.',
      resolution_status: 'resolved_autonomously'
    },
    {
      id: 'contradiction-2026-posts-vs-static',
      category: 'operational_announcements_2026',
      title: '2026 WP operational notices (Routes 174, 232, 233, 236, 137, Rūdninkai road Nr. 202) vs static corridor pages',
      vrap_lt_evidence: `Found ${active2026Posts.length} 2026 WP posts including: ${active2026Posts.slice(0, 6).map((p) => `#${p.wp_post_id} (${p.published_at.slice(0, 10)}) ${p.title_lt} routes=${p.affected_routes_json}`).join(' | ')}.`,
      gtfs_evidence: `GTFS carries baseline trips for 174, 137, 232, 233, 236, but road Nr. 202 works delays and effective-date changes (e.g. 174 Pušų stop from 2026-12-01, 137 15:00->15:05) require explicit overlay warnings.`,
      decision_taken: 'Flagged 2026 operational posts is_active=1 and materialized structured timetable_overrides rows layered non-destructively over GTFS.',
      resolution_status: 'resolved_autonomously'
    },
    {
      id: 'contradiction-legal-entity-and-monthly-passes',
      category: 'legal_fares_contradiction',
      title: 'Entity naming (SĮ vs UAB / omitted legal form) & hidden/anomalous menesiniai-bilietai pricing',
      vrap_lt_evidence: `teisine-informacija/apie-mus use "SĮ Vilniaus rajono autobusų parkas"; menesiniai-bilietai recipient omits SĮ ("Vilniaus rajono autobusų parkas", code 302409486, Swedbank LT257300010116840083) and wraps all ${monthlyPasses.length} pass tiers in CSS-hidden elementor-hidden-desktop/tablet/mobile while showing "Informacija naujinama" and Cyrillic "Еur". Parsed tiers: ${monthlyPasses.map((m) => `${m.route_label}(${m.pass_type}): ${m.price_full_eur}/${m.price_50_eur}/${m.price_80_eur} EUR`).join('; ')}. Note NEMENČINĖ-VILNIUS workdays (42.00 EUR) vs VILNIUS-RASTINĖNAI workdays (58.00 EUR).`,
      gtfs_evidence: `GTFS agency.txt lists agency_id=53 "Vilniaus r. sav." (vrsa.lt) rather than operator "SĮ Vilniaus rajono autobusų parkas" (302409486); aktuli-informacija lists T3-410 min fare 0.70 EUR while 2026-01 VAT notice raised VAT 9%->12%.`,
      decision_taken: 'Stored verbatim monthly_passes rows without mutating source numbers, standardized public UI legal identity to SĮ Vilniaus rajono autobusų parkas (302409486), and exposed hidden-pricing & T3-410 VAT caveats in fares.',
      resolution_status: 'resolved_autonomously'
    },
    {
      id: 'contradiction-dual-addresses-and-split-phones',
      category: 'contacts_operations',
      title: 'Dual Nemenčinė addresses (Bažnyčios g. 21 admin vs Švenčionių g. 112 depot) & split phone hours',
      vrap_lt_evidence: `kontaktai lists admin Bažnyčios g. 21, Nemenčinė (LT-15172) office +370 5 238 1047 (I-V 08:00-12:00, 13:00-17:00) and Dispatch +370 5 237 1837 (I-VII 04:30-09:00, 17:00-22:45 — 8h daytime gap 09:00-17:00); depot operations/bus park sit at Švenčionių g. 112, Nemenčinė.`,
      gtfs_evidence: `GTFS agency.txt lists municipal phone 852751961 (Vilniaus r. sav.) instead of VRAP dispatch (+370 5 237 1837) or office (+370 5 238 1047). RC GraGatve confirms both Bažnyčios g. and Švenčionių g. in Nemenčinė.`,
      decision_taken: 'Registered both Bažnyčios g. 21 and Švenčionių g. 112 in rc_addresses with nearest GTFS stops and surfaced explicit split-hours & dispatch guidance for lost-and-found/delays.',
      resolution_status: 'resolved_autonomously'
    },
    {
      id: 'contradiction-empty-tvarkarasciai-and-demo-pages',
      category: 'site_hygiene_seo',
      title: `Iframe-only tvarkarasciai body & ${demoMeta.count} publicly exposed IT Security WordPress demo pages`,
      vrap_lt_evidence: `tvarkarasciai plain text length is ${tvarkarasciaiPage ? tvarkarasciaiPage.plain_text_lt.length : 0} chars (body is only <iframe src="/tvarkarastis/index.html">); WP pages API exposes ${demoMeta.count} leftover IT Security theme demo pages (parent=2267, sample slugs: ${(demoMeta.slugs || []).slice(0, 6).join(', ')}).`,
      gtfs_evidence: `Real operational data lives in VilniausR.zip GTFS (${gtfsCounts.routes} routes, ${gtfsCounts.stops} stops) and 26 authentic VRAP WP pages (${teisinePage ? 'incl. teisine-informacija' : ''}, ${kontaktaiPage ? 'kontaktai' : ''}, ${menesiniaiPage ? 'menesiniai-bilietai' : ''}).`,
      decision_taken: 'Excluded all 51 IT Security demo pages into site_audit_meta (excluded_demo_pages) and replaced empty iframe schedule index with live GTFS+FTS5 search UI.',
      resolution_status: 'resolved_autonomously'
    }
  ];

  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO site_audit_meta (key, value_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
    `).run('ocr_timetable_audit', JSON.stringify(ocrResults), nowIso);

    const upsertContra = db.prepare(`
      INSERT INTO data_contradictions (
        id, category, title, vrap_lt_evidence, gtfs_evidence, decision_taken, resolution_status, detected_at
      ) VALUES (
        @id, @category, @title, @vrap_lt_evidence, @gtfs_evidence, @decision_taken, @resolution_status, @detected_at
      )
      ON CONFLICT(id) DO UPDATE SET
        category = excluded.category,
        title = excluded.title,
        vrap_lt_evidence = excluded.vrap_lt_evidence,
        gtfs_evidence = excluded.gtfs_evidence,
        decision_taken = excluded.decision_taken,
        resolution_status = excluded.resolution_status,
        detected_at = excluded.detected_at
    `);
    for (const c of contradictions) {
      upsertContra.run({ ...c, detected_at: nowIso });
    }

    // Seed initial timetable_overrides from 2026 WP operational posts (idempotent replace for system seed)
    db.prepare("DELETE FROM timetable_overrides WHERE updated_by = 'wp-audit-seed'").run();
    const insOverride = db.prepare(`
      INSERT INTO timetable_overrides (
        route_short_name, stop_name_pattern, day_type, old_time_hm, new_time_hm,
        note_lt, note_translations_json, source_post_id, is_active, updated_at, updated_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'wp-audit-seed')
    `);

    const seedOverrides = [
      ['174', 'Pušų', 'all', null, null, 'Nuo 2026-12-01 maršrutas 174 aptarnaus naują stotelę „Pušų“ ir keisis tvarkaraštis.', '{}', 13186],
      ['232', 'Vaidotai', 'all', null, null, 'Nuo 2026-11-01 maršrutai Nr. 232, 233 ir 236 į Vaidotus nebeužsuka; galimi vėlavimai dėl kelio Nr. 202 remonto.', '{}', 13160],
      ['233', 'Vaidotai', 'all', null, null, 'Nuo 2026-11-01 maršrutas Nr. 233 į Vaidotus nebeužsuka ir stoja tik nurodytose stotelėse.', '{}', 13160],
      ['236', 'Vaidotai', 'all', null, null, 'Nuo 2026-11-01 maršrutas Nr. 236 į Vaidotus nebeužsuka (taip pat galimi vėlavimai Rūdninkų kryptyje).', '{}', 13160],
      ['137', 'Pramogų arena', 'workday', '15:00', '15:05', 'Darbo dienomis iš Pramogų arenos stotelės vietoje 15:00 išvyksta 15:05.', '{}', 13157],
      ['230', 'Vilniaus autobusų stotis', 'all', '16:25', '16:40', 'Nuo 2026-09-28 iš Vilniaus AS išvyksta 16:40 vietoje 16:25; iš Rūdninkų – 17:45.', '{}', 13153]
    ];
    for (const [routeShort, stopPat, dayType, oldHm, newHm, noteLt, transJson, postId] of seedOverrides) {
      insOverride.run(routeShort, stopPat, dayType, oldHm, newHm, noteLt, transJson, postId, nowIso);
    }
  });

  tx();

  return {
    contradictionsCount: db.prepare('SELECT COUNT(*) AS c FROM data_contradictions').get().c,
    overridesCount: db.prepare('SELECT COUNT(*) AS c FROM timetable_overrides WHERE is_active = 1').get().c,
    ocrResults
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = openDatabase();
  try {
    const res = await auditContradictions(db);
    console.log('audit-contradictions complete:', JSON.stringify(res, null, 2));
  } finally {
    db.close();
  }
}
