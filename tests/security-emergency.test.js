import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import Database from 'better-sqlite3';
import { initSchema } from '../src/db/schema.js';
import { createApp } from '../src/server.js';
import { setEmergencyMode } from '../src/services/emergencyService.js';
import { runSecurityAudit } from '../scripts/security-audit.mjs';

test('Security & Emergency: full createApp(db) passes OWASP audit, emergency modes, and MCP recovery', async () => {
  const db = new Database(':memory:');
  initSchema(db);
  const writeToken = crypto.randomBytes(24).toString('hex');
  const app = createApp(db, { writeToken });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Full OWASP security audit passes cleanly (including CSP, SQLi, XSS, path traversal, 413, MCP 401/403, rate limit 429)
    const audit = await runSecurityAudit(baseUrl, { writeToken });
    assert.equal(audit.ok, true, `Security audit failed: ${JSON.stringify(audit.checks, null, 2)}`);

    // 2. Switch to maintenance mode via MCP and verify HTTP pages/APIs return 503 while /api/health & /api/emergency/status stay 200
    const setMaint = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${writeToken}`
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'set_emergency_mode',
          arguments: { mode: 'maintenance', bannerText: 'Scheduled DB upgrade', reason: 'test' }
        }
      })
    });
    assert.equal(setMaint.status, 200);

    const homeMaint = await fetch(`${baseUrl}/`, { headers: { Accept: 'text/html' } });
    assert.equal(homeMaint.status, 503);
    const homeHtml = await homeMaint.text();
    assert.ok(homeHtml.includes('Scheduled DB upgrade'));

    const healthMaint = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthMaint.status, 200);

    const statusMaint = await fetch(`${baseUrl}/api/emergency/status`);
    assert.equal(statusMaint.status, 200);

    // 3. Recover back to normal via MCP even while maintenance mode is active!
    const recover = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${writeToken}`
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'set_emergency_mode',
          arguments: { mode: 'normal', bannerText: '', reason: 'recovered' }
        }
      })
    });
    assert.equal(recover.status, 200);
    const recoverData = JSON.parse((await recover.json()).result.content[0].text);
    assert.equal(recoverData.status.mode, 'normal');

    const homeOk = await fetch(`${baseUrl}/`);
    assert.equal(homeOk.status, 200);

    // 4. Verify readonly mode blocks mutating /api/* POST with 503 while keeping GET /api/places/search 200
    setEmergencyMode(db, { mode: 'readonly', reason: 'readonly drill', updatedBy: 'ops' });
    const getSearch = await fetch(`${baseUrl}/api/places/search?q=vilnius`);
    assert.equal(getSearch.status, 200);

    const postBlocked = await fetch(`${baseUrl}/api/lost-found`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    assert.equal(postBlocked.status, 503);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
