import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { initSchema } from '../db/schema.js';
import {
  getContactAvailability,
  createLostFoundTicket,
  getLostFoundTicket,
  purgeExpiredLostFoundPii,
  submitLostFoundTicket,
  buildLostFoundMailtoHref,
} from './lostFoundService.js';

function createMemDb() {
  const db = new Database(':memory:');
  initSchema(db);
  return db;
}

test('lostFoundService: getContactAvailability computes Europe/Vilnius windows accurately for weekday and weekend', () => {
  // 2026-11-24 is Tuesday (winter UTC+2 in Europe/Vilnius).
  // 06:30 UTC = 08:30 Vilnius -> dispatch open (04:30-09:00), office open (08:00-12:00)
  const tueMorning = getContactAvailability(new Date('2026-11-24T06:30:00Z'));
  assert.equal(tueMorning.weekday, 'tue');
  assert.equal(tueMorning.dispatch.phone, '+370 5 237 1837');
  assert.equal(tueMorning.dispatch.openNow, true);
  assert.equal(tueMorning.office.phone, '+370 5 238 1047');
  assert.equal(tueMorning.office.openNow, true);
  assert.equal(tueMorning.email, 'info@vrap.lt');
  assert.match(tueMorning.guidance, /Švenčionių g\. 112/);

  // 10:15 UTC = 12:15 Vilnius -> dispatch closed (next Today 17:00), office lunch break (next Today 13:00)
  const tueLunch = getContactAvailability(new Date('2026-11-24T10:15:00Z'));
  assert.equal(tueLunch.dispatch.openNow, false);
  assert.equal(tueLunch.dispatch.nextOpenLabel, 'Today 17:00');
  assert.equal(tueLunch.office.openNow, false);
  assert.equal(tueLunch.office.nextOpenLabel, 'Today 13:00');

  // 17:00 UTC = 19:00 Vilnius -> dispatch open (17:00-22:45), office closed (next Tomorrow 08:00)
  const tueEvening = getContactAvailability(new Date('2026-11-24T17:00:00Z'));
  assert.equal(tueEvening.dispatch.openNow, true);
  assert.equal(tueEvening.office.openNow, false);
  assert.equal(tueEvening.office.nextOpenLabel, 'Tomorrow 08:00');

  // 2026-11-28 is Saturday. 16:00 UTC = 18:00 Vilnius -> dispatch open, office closed until Monday 08:00
  const satEvening = getContactAvailability(new Date('2026-11-28T16:00:00Z'));
  assert.equal(satEvening.weekday, 'sat');
  assert.equal(satEvening.dispatch.openNow, true);
  assert.equal(satEvening.office.openNow, false);
  assert.equal(satEvening.office.nextOpenLabel, 'Monday 08:00');
});

test('lostFoundService: createLostFoundTicket validates payload, privacyConsent, and generates unique VRAP-LF-XXXXXX', () => {
  const db = createMemDb();

  // Missing privacy consent must fail validation
  assert.throws(
    () =>
      createLostFoundTicket(db, {
        itemCategory: 'bag',
        lostDate: '2026-11-24',
        description: 'Black backpack left on rear seat',
        contactPhone: '+37060000001'
      }),
    /privacy/i
  );

  // Missing reply channel
  assert.throws(
    () =>
      createLostFoundTicket(db, {
        itemCategory: 'bag',
        lostDate: '2026-11-24',
        description: 'Black backpack left on rear seat',
        privacyConsent: true
      }),
    /At least one reply channel/
  );

  // Description too short (< 8 chars)
  assert.throws(
    () =>
      createLostFoundTicket(db, {
        itemCategory: 'keys',
        lostDate: '2026-11-24',
        description: 'keys',
        contactPhone: '+37060000001',
        privacyConsent: true
      }),
    /at least 8/
  );

  const created = createLostFoundTicket(db, {
    itemCategory: 'wallet',
    lostDate: '2026-11-24',
    lostTimeApprox: '08:15',
    routeHint: '122',
    directionHint: 'Nemenčinė → Vilnius',
    description: 'Brown leather wallet near the middle door',
    contactName: 'Jonas',
    contactPhone: '+37061234567',
    contactEmail: 'jonas@example.lt',
    privacyConsent: '1',
    lang: 'lt'
  });

  assert.match(created.refCode, /^VRAP-LF-[A-Z0-9]{6}$/);
  assert.equal(created.status, 'submitted');

  const view = getLostFoundTicket(db, created.refCode.toLowerCase());
  assert.ok(view);
  assert.equal(view.refCode, created.refCode);
  assert.equal(view.itemCategory, 'wallet');
  assert.equal(view.hasPhoneContact, true);
  assert.equal(view.hasEmailContact, true);
  assert.equal(view.contactPhone, undefined);
  assert.equal(view.contactEmail, undefined);

  assert.equal(getLostFoundTicket(db, 'VRAP-LF-000000'), null);
  db.close();
});

test('lostFoundService: submitLostFoundTicket deduplicates rapid double-submits, dispatches via C85 mailer once, and builds mailto fallback', async () => {
  const db = createMemDb();
  let sendCount = 0;
  const mockSend = async () => {
    sendCount += 1;
    return { messageId: `<msg-${sendCount}@vrap.mpro.site>` };
  };

  const payload = {
    itemCategory: 'bag',
    lostDate: '2026-11-30',
    routeHint: '148',
    description: 'Pilka kuprinė su nešiojamuoju kompiuteriu ant galinės sėdynės',
    contactName: 'Rasa',
    contactEmail: 'rasa@example.lt',
    privacyConsent: true,
    lang: 'lt',
  };

  const env = {
    VRAP_SMTP_HOST: 'smtp-relay',
    VRAP_SMTP_PORT: '25',
    VRAP_SMTP_FROM: 'darius@kiaulakis.lt',
    VRAP_LOST_FOUND_EMAIL_MODE: 'redirect',
    VRAP_LOST_FOUND_EMAIL_REDIRECT_TO: 'darius@kiaulakis.lt',
    VRAP_LOST_FOUND_EMAIL_TO: 'info@vrap.lt',
  };

  const first = await submitLostFoundTicket(db, payload, { env, sendMailFn: mockSend });
  assert.equal(first.deduplicated, false);
  assert.equal(first.ticket.emailStatus, 'redirected');
  assert.equal(sendCount, 1);

  const second = await submitLostFoundTicket(db, payload, { env, sendMailFn: mockSend });
  assert.equal(second.deduplicated, true);
  assert.equal(second.ticket.refCode, first.ticket.refCode);
  assert.equal(sendCount, 1, 'Duplicate submission within 15 min must not re-send email');

  const safeView = getLostFoundTicket(db, first.ticket.refCode);
  assert.equal(safeView.emailStatus, 'redirected');
  assert.equal(safeView.emailRecipient, undefined);

  const mailto = buildLostFoundMailtoHref(first.ticket, 'lt');
  assert.ok(mailto.startsWith('mailto:info@vrap.lt?'));
  assert.ok(mailto.includes(encodeURIComponent(first.ticket.refCode)));
  db.close();
});

test('lostFoundService: purgeExpiredLostFoundPii scrubs PII older than retention days while preserving fresh tickets', () => {
  const db = createMemDb();
  const fresh = createLostFoundTicket(db, {
    itemCategory: 'phone',
    lostDate: '2026-11-30',
    description: 'Black smartphone in matte case',
    contactName: 'Tomas',
    contactPhone: '+37061111111',
    contactEmail: 'tomas@example.lt',
    privacyConsent: true,
    lang: 'lt',
  });
  const old = createLostFoundTicket(db, {
    itemCategory: 'keys',
    lostDate: '2026-10-01',
    description: 'Set of three house keys',
    contactName: 'Ona',
    contactPhone: '+37062222222',
    contactEmail: 'ona@example.lt',
    privacyConsent: true,
    lang: 'lt',
  }, { clientIp: '203.0.113.10' });

  db.prepare(`UPDATE lost_found_tickets SET created_at = datetime('now', '-20 days') WHERE ref_code = ?`).run(old.refCode);
  const purged = purgeExpiredLostFoundPii(db, 14);
  assert.equal(purged, 1);

  const oldRow = db.prepare('SELECT contact_name, contact_phone, contact_email, client_ip_hash FROM lost_found_tickets WHERE ref_code = ?').get(old.refCode);
  assert.equal(oldRow.contact_name, null);
  assert.equal(oldRow.contact_phone, null);
  assert.equal(oldRow.contact_email, null);
  assert.equal(oldRow.client_ip_hash, null);

  const freshRow = db.prepare('SELECT contact_phone, contact_email FROM lost_found_tickets WHERE ref_code = ?').get(fresh.refCode);
  assert.equal(freshRow.contact_phone, '+37061111111');
  assert.equal(freshRow.contact_email, 'tomas@example.lt');
  db.close();
});
