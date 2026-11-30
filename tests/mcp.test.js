import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import express from 'express';
import Database from 'better-sqlite3';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { initSchema, openDatabase } from '../src/db/schema.js';
import { normalizeText } from '../src/utils/normalize.js';
import { createMcpHttpRouter } from '../src/mcp/server.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function seedMcpTestDb(db) {
  db.prepare(`
    INSERT INTO agencies (agency_id, agency_name, agency_url, agency_timezone, agency_lang, agency_phone, agency_email)
    VALUES ('VRAP', 'SĮ Vilniaus rajono autobusų parkas', 'https://www.vrap.lt', 'Europe/Vilnius', 'lt', '+370 5 237 1837', 'info@vrap.lt')
  `).run();

  db.prepare(`
    INSERT INTO corridors (slug, title_lt, title_json, route_numbers_json, source_url)
    VALUES ('nemencines-kryptis', 'Nemenčinės kryptis', '{"lt":"Nemenčinės kryptis","en":"Nemenčinė Corridor"}', '["144","146"]', 'https://www.vrap.lt/nemencines-kryptis/')
  `).run();

  db.prepare(`
    INSERT INTO routes (route_id, agency_id, route_short_name, route_long_name, corridor_slug, norm_name)
    VALUES ('R144', 'VRAP', '144', 'Nemenčinė – Vilnius', 'nemencines-kryptis', '144 nemencine vilnius')
  `).run();

  const insertStop = db.prepare(`
    INSERT INTO stops (stop_id, stop_name, norm_name, stop_lat, stop_lon)
    VALUES (?, ?, ?, ?, ?)
  `);
  const insertStopFts = db.prepare(`
    INSERT INTO stops_fts (stop_id, stop_name, norm_name)
    VALUES (?, ?, ?)
  `);
  const stops = [
    ['NEM_1', 'Nemenčinė', 54.8475, 25.4712],
    ['NEM_2', 'Nemenčinė', 54.8478, 25.4716],
    ['STO_1', 'Stotis', 54.6703, 25.2845]
  ];
  for (const [id, name, lat, lon] of stops) {
    const norm = normalizeText(name);
    insertStop.run(id, name, norm, lat, lon);
    insertStopFts.run(id, name, norm);
  }

  db.prepare(`
    INSERT INTO rc_addresses (rc_id, kind, label, norm_label, municipality, lat, lon, nearest_stop_id, nearest_stop_dist_m)
    VALUES ('RC_1', 'street', 'Švenčionių g., Nemenčinė', ?, 'Vilniaus r. sav.', 54.848, 25.472, 'NEM_1', 80)
  `).run(normalizeText('Švenčionių g., Nemenčinė'));
  db.prepare(`
    INSERT INTO rc_addresses_fts (rc_id, label, norm_label)
    VALUES ('RC_1', 'Švenčionių g., Nemenčinė', ?)
  `).run(normalizeText('Švenčionių g., Nemenčinė'));

  db.prepare(`
    INSERT INTO calendar (service_id, monday, tuesday, wednesday, thursday, friday, saturday, sunday, start_date, end_date)
    VALUES ('WD', 1, 1, 1, 1, 1, 1, 1, '20250101', '20271231')
  `).run();

  db.prepare(`
    INSERT INTO trips (trip_id, route_id, service_id, trip_headsign, direction_id)
    VALUES ('T144_0800', 'R144', 'WD', 'Stotis', 0)
  `).run();

  db.prepare(`
    INSERT INTO stop_times (trip_id, arrival_sec, departure_sec, stop_id, stop_sequence)
    VALUES ('T144_0800', 28800, 28800, 'NEM_1', 1),
           ('T144_0800', 31500, 31500, 'STO_1', 2)
  `).run();

  db.prepare(`
    INSERT INTO tariff_rules (code, effective_from, decision_ref, rate_per_km_eur, min_suburban_eur, city_flat_eur, student_no_min, description_lt)
    VALUES ('T3-410', '2025-02-01', 'T3-410', 0.09, 1.00, 1.00, 1, 'VRAP tarifas')
  `).run();

  db.prepare(`
    INSERT INTO monthly_passes (route_label, pass_type, price_full_eur, price_50_eur, price_80_eur, notes_lt)
    VALUES ('Nemenčinė – Vilnius', 'workdays', 48.0, 24.0, 9.6, 'Darbo dienomis')
  `).run();

  db.prepare(`
    INSERT INTO site_pages (slug, category, title_lt, summary_lt, body_html_lt, plain_text_lt, updated_at)
    VALUES ('kontaktai', 'contacts', 'Kontaktai', 'VRAP kontaktai', '<p>Švenčionių g. 112</p>', 'Švenčionių g. 112', '2026-01-01T00:00:00Z')
  `).run();

  const insertMcpAnn = db.prepare(`
    INSERT INTO announcements (slug, published_at, updated_at, title_lt, summary_lt, body_html_lt, severity, affected_routes_json, affected_corridor, is_active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);
  insertMcpAnn.run('test-info', '2026-03-01T10:00:00Z', '2026-03-01T10:00:00Z', 'Tvarkaraščio informacija', 'Maršrutas 144 važiuoja įprastai', '<p>Įprastas grafikas</p>', 'info', '["144"]', 'nemencines-kryptis');
  insertMcpAnn.run('test-174-leaked', '2026-03-02T10:00:00Z', '2026-03-02T10:00:00Z', 'KEIČIASI 174 MARŠRUTO TVARKARAŠTIS', '174 tvarkaraštis', '<p>174</p>', 'schedule_change', '["174"]', 'nemencines-kryptis');
  insertMcpAnn.run('test-nemencine-corridor-disruption', '2026-03-03T10:00:00Z', '2026-03-03T10:00:00Z', 'DĖL GALIMŲ NEMENČINĖS KRYPTIES AUTOBUSŲ VĖLAVIMŲ', 'Kelio darbai visų Nemenčinės krypties maršrutų reisams', '<p>Vėlavimai</p>', 'disruption', '[]', 'nemencines-kryptis');

  db.prepare(`
    INSERT INTO data_contradictions (id, category, title, vrap_lt_evidence, gtfs_evidence, decision_taken, resolution_status, detected_at)
    VALUES ('C-1', 'tariffs', 'Minimalus tarifas', '0.70 EUR post', 'T3-410 1.00 EUR', 'Use T3-410 1.00 EUR', 'resolved_autonomously', '2026-03-01T00:00:00Z')
  `).run();
}

async function startMcpTestServer(writeToken) {
  const db = new Database(':memory:');
  initSchema(db);
  seedMcpTestDb(db);

  const app = express();
  app.use('/mcp', createMcpHttpRouter(db, { writeToken }));

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    db,
    baseUrl,
    mcpUrl: `${baseUrl}/mcp`,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      db.close();
    }
  };
}

async function postJsonRpc(url, payload, extraHeaders = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...extraHeaders
    },
    body: JSON.stringify(payload)
  });
  const body = await res.json();
  return { status: res.status, headers: res.headers, body };
}

test('MCP HTTP: two consecutive initialize calls both succeed (no singleton 500) + GET/DELETE 405 + DNS rebinding 403', async () => {
  const writeToken = crypto.randomBytes(24).toString('hex');
  const srv = await startMcpTestServer(writeToken);
  try {
    const initReq = (id) => ({
      jsonrpc: '2.0',
      id,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'test-client', version: '1.0.0' }
      }
    });

    const first = await postJsonRpc(srv.mcpUrl, initReq(1));
    assert.equal(first.status, 200);
    assert.equal(first.body.result?.serverInfo?.name, 'vrap-transit-mcp');

    const second = await postJsonRpc(srv.mcpUrl, initReq(2));
    assert.equal(second.status, 200);
    assert.equal(second.body.result?.serverInfo?.name, 'vrap-transit-mcp');

    const getRes = await fetch(srv.mcpUrl, { method: 'GET' });
    assert.equal(getRes.status, 405);

    const delRes = await fetch(srv.mcpUrl, { method: 'DELETE' });
    assert.equal(delRes.status, 405);

    const evilOrigin = await fetch(srv.mcpUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
    });
    assert.equal(evilOrigin.status, 403);
  } finally {
    await srv.close();
  }
});

test('MCP HTTP: lists 15 tools, 6 resources, 4 prompts, and runs public read tools without token', async () => {
  const writeToken = crypto.randomBytes(24).toString('hex');
  const srv = await startMcpTestServer(writeToken);
  const client = new Client({ name: 'vrap-test-sdk-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(srv.mcpUrl));
  try {
    await client.connect(transport);

    const toolsRes = await client.listTools();
    assert.equal(toolsRes.tools.length, 15);

    const resourcesRes = await client.listResources();
    assert.equal(resourcesRes.resources.length, 6);

    const promptsRes = await client.listPrompts();
    assert.equal(promptsRes.prompts.length, 4);

    // Read tool 1: search_stops (diacritic-folded)
    const stopsRes = await client.callTool({ name: 'search_stops', arguments: { query: 'nemencine' } });
    assert.equal(stopsRes.isError, undefined);
    const stopsData = JSON.parse(stopsRes.content[0].text);
    assert.equal(stopsData.stops[0].stopName, 'Nemenčinė');

    // Read tool 2: get_data_contradictions
    const contraRes = await client.callTool({ name: 'get_data_contradictions', arguments: {} });
    const contraData = JSON.parse(contraRes.content[0].text);
    assert.equal(contraData.count, 1);
    assert.equal(contraData.contradictions[0].id, 'C-1');

    // Read tool 3: plan_journey
    const planRes = await client.callTool({
      name: 'plan_journey',
      arguments: { from: 'Nemenčinė', to: 'Stotis', date: '2026-03-04', timeHm: '07:30' }
    });
    const planData = JSON.parse(planRes.content[0].text);
    assert.equal(planData.ok, true);
    assert.equal(planData.itineraries.length, 1);
    assert.equal(planData.itineraries[0].legs[0].routeShortName, '144');

    // Read tool 4: get_stop_departures & get_route_details & get_legacy_page & get_fares_and_passes
    const depRes = await client.callTool({
      name: 'get_stop_departures',
      arguments: { stopId: 'NEM_1', date: '2026-03-04', fromTimeHm: '07:00' }
    });
    const depData = JSON.parse(depRes.content[0].text);
    assert.equal(depData.ok, true);
    assert.equal(depData.departures[0].departureHm, '08:00');
    assert.equal(depData.fallbackApplied, false);

    // Late-night get_stop_departures falls back to tomorrow
    const lateDepRes = await client.callTool({
      name: 'get_stop_departures',
      arguments: { stopId: 'NEM_1', date: '2026-03-04', fromTimeHm: '23:55' }
    });
    const lateDepData = JSON.parse(lateDepRes.content[0].text);
    assert.equal(lateDepData.ok, true);
    assert.equal(lateDepData.fallbackApplied, true);
    assert.equal(lateDepData.fallbackDaysAhead, 1);
    assert.equal(lateDepData.date, '2026-03-05');
    assert.equal(lateDepData.fromTimeHm, '00:00');
    assert.equal(lateDepData.requestedDate, '2026-03-04');
    assert.equal(lateDepData.requestedFromTimeHm, '23:55');
    assert.equal(lateDepData.departures[0].departureHm, '08:00');
    assert.deepEqual(lateDepData.warnings, ['next_day_fallback']);

    const routeRes = await client.callTool({ name: 'get_route_details', arguments: { routeId: '144' } });
    const routeData = JSON.parse(routeRes.content[0].text);
    assert.equal(routeData.ok, true);
    assert.equal(routeData.directions[0].stops.length, 2);
    const annSlugs = routeData.activeAnnouncements.map((a) => a.slug).sort();
    assert.deepEqual(annSlugs, ['test-info', 'test-nemencine-corridor-disruption']);

    const pageRes = await client.callTool({ name: 'get_legacy_page', arguments: { slug: 'kontaktai' } });
    const pageData = JSON.parse(pageRes.content[0].text);
    assert.equal(pageData.ok, true);
    assert.equal(pageData.page.slug, 'kontaktai');

    const faresRes = await client.callTool({ name: 'get_fares_and_passes', arguments: {} });
    const faresData = JSON.parse(faresRes.content[0].text);
    assert.equal(faresData.tariffRules[0].code, 'T3-410');

    // Resource read check
    const agencyRes = await client.readResource({ uri: 'vrap://agency/info' });
    const agencyJson = JSON.parse(agencyRes.contents[0].text);
    assert.equal(agencyJson.agencies[0].agency_id, 'VRAP');

    // Prompt get check
    const promptRes = await client.getPrompt({
      name: 'plan_passenger_trip',
      arguments: { from: 'Nemenčinė', to: 'Stotis' }
    });
    assert.ok(promptRes.messages[0].content.text.includes('Nemenčinė'));
  } finally {
    await transport.close();
    await srv.close();
  }
});

test('MCP HTTP: write tools reject missing/wrong Bearer token, succeed with valid token, sanitize HTML, and log to mcp_audit_log', async () => {
  const writeToken = crypto.randomBytes(24).toString('hex');
  const srv = await startMcpTestServer(writeToken);
  try {
    // 1. Unauthorized publish_announcement -> 401 + audit entry
    const unauthPub = await postJsonRpc(srv.mcpUrl, {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'publish_announcement',
        arguments: {
          titleLt: 'Test',
          summaryLt: 'Summary',
          bodyHtmlLt: '<p>Hi</p>',
          severity: 'info',
          actor: 'bad-actor'
        }
      }
    });
    assert.equal(unauthPub.status, 401);

    // 2. Unauthorized set_emergency_mode -> 401
    const unauthEmerg = await postJsonRpc(
      srv.mcpUrl,
      {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: {
          name: 'set_emergency_mode',
          arguments: { mode: 'readonly', actor: 'bad-actor' }
        }
      },
      { Authorization: 'Bearer wrong-token' }
    );
    assert.equal(unauthEmerg.status, 401);

    // 3. Authorized publish_announcement -> sanitizes XSS + updates announcements + announcements_fts + audit log
    const authHeader = { Authorization: `Bearer ${writeToken}` };
    const pubOk = await postJsonRpc(
      srv.mcpUrl,
      {
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: {
          name: 'publish_announcement',
          arguments: {
            slug: 'roadworks-144',
            titleLt: 'Kelio darbai 144',
            summaryLt: 'Laikini pakeitimai',
            bodyHtmlLt: '<p>Darbai</p><script>alert(1)</script><a href="javascript:evil()">bad</a>',
            severity: 'disruption',
            affectedRoutes: ['144'],
            actor: 'ops-engineer'
          }
        }
      },
      authHeader
    );
    assert.equal(pubOk.status, 200);
    const pubPayload = JSON.parse(pubOk.body.result.content[0].text);
    assert.equal(pubPayload.ok, true);
    assert.ok(!pubPayload.bodyHtmlLt.includes('<script>'));
    assert.ok(!pubPayload.bodyHtmlLt.includes('javascript:'));

    const ftsHit = srv.db
      .prepare("SELECT slug FROM announcements_fts WHERE announcements_fts MATCH 'kelio'")
      .get();
    assert.equal(ftsHit.slug, 'roadworks-144');

    // 4. Authorized set_emergency_mode -> readonly blocks other writes, then normal restores
    const setReadonly = await postJsonRpc(
      srv.mcpUrl,
      {
        jsonrpc: '2.0',
        id: 13,
        method: 'tools/call',
        params: {
          name: 'set_emergency_mode',
          arguments: { mode: 'readonly', bannerText: 'Readonly drill', reason: 'test', actor: 'ops-engineer' }
        }
      },
      authHeader
    );
    assert.equal(setReadonly.status, 200);
    assert.equal(JSON.parse(setReadonly.body.result.content[0].text).status.mode, 'readonly');

    const blockedOverride = await postJsonRpc(
      srv.mcpUrl,
      {
        jsonrpc: '2.0',
        id: 14,
        method: 'tools/call',
        params: {
          name: 'upsert_timetable_override',
          arguments: { routeShortName: '144', noteLt: 'Should fail in readonly', actor: 'ops-engineer' }
        }
      },
      authHeader
    );
    assert.equal(blockedOverride.body.result.isError, true);
    assert.ok(blockedOverride.body.result.content[0].text.includes('emergency_readonly'));

    const restoreNormal = await postJsonRpc(
      srv.mcpUrl,
      {
        jsonrpc: '2.0',
        id: 15,
        method: 'tools/call',
        params: {
          name: 'set_emergency_mode',
          arguments: { mode: 'normal', bannerText: '', reason: 'resolved', actor: 'ops-engineer' }
        }
      },
      authHeader
    );
    assert.equal(restoreNormal.status, 200);
    assert.equal(JSON.parse(restoreNormal.body.result.content[0].text).status.mode, 'normal');

    // 5. Authorized trigger_gtfs_resync (dryRun=true)
    const resyncDry = await postJsonRpc(
      srv.mcpUrl,
      {
        jsonrpc: '2.0',
        id: 16,
        method: 'tools/call',
        params: { name: 'trigger_gtfs_resync', arguments: { dryRun: true, actor: 'ops-engineer' } }
      },
      authHeader
    );
    assert.equal(JSON.parse(resyncDry.body.result.content[0].text).dryRun, true);

    const auditRows = srv.db.prepare('SELECT tool_name, actor, outcome FROM mcp_audit_log ORDER BY id ASC').all();
    assert.ok(auditRows.some((r) => r.tool_name === 'publish_announcement' && r.outcome === 'denied_401'));
    assert.ok(auditRows.some((r) => r.tool_name === 'set_emergency_mode' && r.outcome === 'denied_401'));
    assert.ok(auditRows.some((r) => r.tool_name === 'publish_announcement' && r.outcome === 'ok'));
    assert.ok(auditRows.some((r) => r.tool_name === 'upsert_timetable_override' && r.outcome === 'error:emergency_readonly'));
  } finally {
    await srv.close();
  }
});

test('MCP stdio: bin/vrap-mcp.js initializes, lists 15 tools, and serves reads cleanly without stdout pollution', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vrap-mcp-stdio-'));
  const dbPath = path.join(tmpDir, 'vrap.sqlite');
  const db = openDatabase(dbPath);
  seedMcpTestDb(db);
  db.close();

  const client = new Client({ name: 'stdio-smoke-client', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(PROJECT_ROOT, 'bin/vrap-mcp.js')],
    env: {
      ...process.env,
      VRAP_DB_PATH: dbPath
    }
  });

  try {
    await client.connect(transport);
    const toolsRes = await client.listTools();
    assert.equal(toolsRes.tools.length, 15);

    const res = await client.callTool({ name: 'get_fares_and_passes', arguments: {} });
    const parsed = JSON.parse(res.content[0].text);
    assert.equal(parsed.tariffRules[0].code, 'T3-410');
  } finally {
    await transport.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
