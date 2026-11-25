import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { initSchema } from '../db/schema.js';
import {
  EMERGENCY_MODES,
  getEmergencyStatus,
  setEmergencyMode,
  assertWritable,
  emergencyMiddleware
} from './emergencyService.js';

function createMemDb() {
  const db = new Database(':memory:');
  initSchema(db);
  return db;
}

function mockRes() {
  const res = {
    statusCode: 200,
    contentType: null,
    body: null,
    jsonBody: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    type(t) {
      this.contentType = t;
      return this;
    },
    json(obj) {
      this.contentType = 'application/json';
      this.jsonBody = obj;
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    }
  };
  return res;
}

test('emergencyService: defaults to normal and persists valid mode changes', () => {
  const db = createMemDb();
  const initial = getEmergencyStatus(db);
  assert.equal(initial.mode, 'normal');
  assert.equal(initial.envOverride, false);

  for (const mode of EMERGENCY_MODES) {
    const updated = setEmergencyMode(db, {
      mode,
      bannerText: `Notice for ${mode}`,
      reason: 'drill',
      updatedBy: 'ops-test'
    });
    assert.equal(updated.mode, mode);
    assert.equal(updated.bannerText, `Notice for ${mode}`);
    assert.equal(updated.updatedBy, 'ops-test');
    assert.ok(Date.parse(updated.updatedAt) > 0);
  }

  assert.throws(() => setEmergencyMode(db, { mode: 'invalid_mode' }), /Invalid enum value/);
  db.close();
});

test('emergencyService: env kill-switch VRAP_EMERGENCY_MODE and VRAP_EMERGENCY_BANNER immediately override DB', () => {
  const db = createMemDb();
  setEmergencyMode(db, { mode: 'normal', bannerText: 'db banner', reason: 'ok', updatedBy: 'admin' });

  const prevMode = process.env.VRAP_EMERGENCY_MODE;
  const prevBanner = process.env.VRAP_EMERGENCY_BANNER;
  try {
    process.env.VRAP_EMERGENCY_MODE = 'maintenance';
    process.env.VRAP_EMERGENCY_BANNER = 'Env kill switch active';
    const status = getEmergencyStatus(db);
    assert.equal(status.mode, 'maintenance');
    assert.equal(status.bannerText, 'Env kill switch active');
    assert.equal(status.envOverride, true);
    assert.equal(status.updatedBy, 'env');
  } finally {
    if (prevMode === undefined) delete process.env.VRAP_EMERGENCY_MODE;
    else process.env.VRAP_EMERGENCY_MODE = prevMode;
    if (prevBanner === undefined) delete process.env.VRAP_EMERGENCY_BANNER;
    else process.env.VRAP_EMERGENCY_BANNER = prevBanner;
  }
  db.close();
});

test('emergencyService: assertWritable enforces readonly and maintenance modes', () => {
  const db = createMemDb();
  setEmergencyMode(db, { mode: 'banner', bannerText: 'Heads up' });
  assert.equal(assertWritable(db).mode, 'banner');

  setEmergencyMode(db, { mode: 'readonly', reason: 'audit' });
  assert.throws(() => assertWritable(db), (err) => err.statusCode === 503 && err.code === 'emergency_readonly');

  setEmergencyMode(db, { mode: 'maintenance', reason: 'upgrade' });
  assert.throws(() => assertWritable(db), (err) => err.statusCode === 503 && err.code === 'emergency_maintenance');
  db.close();
});

test('emergencyMiddleware: maintenance returns 503 for pages/APIs but keeps health and status 200', () => {
  const db = createMemDb();
  setEmergencyMode(db, {
    mode: 'maintenance',
    bannerText: 'Upgrading <script>alert(1)</script>',
    reason: 'planned'
  });
  const mw = emergencyMiddleware(db);

  // /api/health always allowed
  let nextCalled = false;
  const reqHealth = { path: '/api/health', method: 'GET', headers: {} };
  mw(reqHealth, mockRes(), () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true);
  assert.equal(reqHealth.emergencyStatus.mode, 'maintenance');

  // /api/emergency/status always allowed
  nextCalled = false;
  mw({ path: '/api/emergency/status', method: 'GET', headers: {} }, mockRes(), () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true);

  // API request returns 503 JSON
  const apiRes = mockRes();
  mw({ path: '/api/plan', method: 'GET', headers: { accept: 'application/json' } }, apiRes, () => {
    assert.fail('Should not call next in maintenance mode');
  });
  assert.equal(apiRes.statusCode, 503);
  assert.equal(apiRes.jsonBody.error, 'emergency_maintenance');

  // HTML page request returns 503 escaped bilingual HTML
  const htmlRes = mockRes();
  mw({ path: '/', method: 'GET', headers: { accept: 'text/html' } }, htmlRes, () => {
    assert.fail('Should not call next in maintenance mode');
  });
  assert.equal(htmlRes.statusCode, 503);
  assert.equal(htmlRes.contentType, 'html');
  assert.match(htmlRes.body, /503/);
  assert.doesNotMatch(htmlRes.body, /<script>/);
  assert.match(htmlRes.body, /&lt;script&gt;/);
  db.close();
});

test('emergencyMiddleware: readonly allows GET and blocks mutating endpoints with 503 emergency_readonly', () => {
  const db = createMemDb();
  setEmergencyMode(db, { mode: 'readonly', reason: 'read-only lock' });
  const mw = emergencyMiddleware(db);

  let getPassed = false;
  mw({ path: '/api/plan', method: 'GET', headers: {} }, mockRes(), () => {
    getPassed = true;
  });
  assert.equal(getPassed, true);

  for (const method of ['POST', 'PUT', 'DELETE']) {
    const res = mockRes();
    mw({ path: '/api/lost-found', method, headers: {} }, res, () => {
      assert.fail(`Should block ${method} in readonly mode`);
    });
    assert.equal(res.statusCode, 503);
    assert.deepEqual(res.jsonBody.error, 'emergency_readonly');
  }
  db.close();
});
