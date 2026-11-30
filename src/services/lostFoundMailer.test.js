import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import Database from 'better-sqlite3';
import { initSchema } from '../db/schema.js';
import { sendSmtpMail } from './smtpClient.js';
import {
  resolveLostFoundEmailConfig,
  decideLostFoundEmailDelivery,
  composeLostFoundEmail,
  dispatchLostFoundEmail,
} from './lostFoundMailer.js';

function createMemDb() {
  const db = new Database(':memory:');
  initSchema(db);
  return db;
}

test('lostFoundMailer: decideLostFoundEmailDelivery enforces C85 fail-closed rules', () => {
  // Shield rejected -> never sends
  assert.deepEqual(
    decideLostFoundEmailDelivery({
      shieldAllow: false,
      config: { mode: 'live', liveApproved: true, smtpHost: 'smtp-relay', smtpFrom: 'darius@kiaulakis.lt', officialTo: 'info@vrap.lt' },
    }).allowed,
    false
  );

  // Record / dryRun / isTest NEVER send
  const recordVerdict = decideLostFoundEmailDelivery({
    shieldAllow: true,
    config: { mode: 'record', smtpHost: 'smtp-relay', smtpFrom: 'darius@kiaulakis.lt', officialTo: 'info@vrap.lt' },
  });
  assert.equal(recordVerdict.allowed, false);
  assert.equal(recordVerdict.status, 'recorded');

  const dryRunVerdict = decideLostFoundEmailDelivery({
    shieldAllow: true,
    dryRun: true,
    config: { mode: 'redirect', redirectTo: 'darius@kiaulakis.lt', smtpHost: 'smtp-relay', smtpFrom: 'darius@kiaulakis.lt', officialTo: 'info@vrap.lt' },
  });
  assert.equal(dryRunVerdict.allowed, false);
  assert.equal(dryRunVerdict.status, 'recorded');

  const isTestVerdict = decideLostFoundEmailDelivery({
    shieldAllow: true,
    isTest: true,
    config: { mode: 'live', liveApproved: true, smtpHost: 'smtp-relay', smtpFrom: 'darius@kiaulakis.lt', officialTo: 'info@vrap.lt' },
  });
  assert.equal(isTestVerdict.allowed, false);
  assert.equal(isTestVerdict.status, 'recorded');

  // Live mode WITHOUT explicit approval fails CLOSED
  const unapprovedLive = decideLostFoundEmailDelivery({
    shieldAllow: true,
    config: { mode: 'live', liveApproved: false, smtpHost: 'smtp-relay', smtpFrom: 'darius@kiaulakis.lt', officialTo: 'info@vrap.lt' },
  });
  assert.equal(unapprovedLive.allowed, false);
  assert.equal(unapprovedLive.reason, 'live_approval_required');

  // Redirect mode without redirectTo fails CLOSED
  const missingRedirect = decideLostFoundEmailDelivery({
    shieldAllow: true,
    config: { mode: 'redirect', redirectTo: '', smtpHost: 'smtp-relay', smtpFrom: 'darius@kiaulakis.lt', officialTo: 'info@vrap.lt' },
  });
  assert.equal(missingRedirect.allowed, false);
  assert.equal(missingRedirect.reason, 'redirect_recipient_missing');

  // Redirect mode with redirectTo -> sends to redirectTo, NEVER officialTo
  const validRedirect = decideLostFoundEmailDelivery({
    shieldAllow: true,
    config: {
      mode: 'redirect',
      redirectTo: 'darius@kiaulakis.lt',
      smtpHost: 'smtp-relay',
      smtpFrom: 'darius@kiaulakis.lt',
      officialTo: 'info@vrap.lt',
      maxPerHour: 20,
      maxPerDay: 80,
    },
    counters: { sentLastHour: 0, sentLastDay: 0 },
  });
  assert.equal(validRedirect.allowed, true);
  assert.equal(validRedirect.mode, 'redirect');
  assert.equal(validRedirect.recipient, 'darius@kiaulakis.lt');

  // Cap exceeded -> blocked fail-safe
  const capExceeded = decideLostFoundEmailDelivery({
    shieldAllow: true,
    config: {
      mode: 'redirect',
      redirectTo: 'darius@kiaulakis.lt',
      smtpHost: 'smtp-relay',
      smtpFrom: 'darius@kiaulakis.lt',
      officialTo: 'info@vrap.lt',
      maxPerHour: 5,
      maxPerDay: 20,
    },
    counters: { sentLastHour: 5, sentLastDay: 5 },
  });
  assert.equal(capExceeded.allowed, false);
  assert.equal(capExceeded.status, 'rate_limited');

  // Live + explicit approval -> allows info@vrap.lt
  const validLive = decideLostFoundEmailDelivery({
    shieldAllow: true,
    config: {
      mode: 'live',
      liveApproved: true,
      smtpHost: 'smtp-relay',
      smtpFrom: 'darius@kiaulakis.lt',
      officialTo: 'info@vrap.lt',
      maxPerHour: 20,
      maxPerDay: 80,
    },
    counters: { sentLastHour: 1, sentLastDay: 3 },
  });
  assert.equal(validLive.allowed, true);
  assert.equal(validLive.recipient, 'info@vrap.lt');
});

test('lostFoundMailer: composeLostFoundEmail strips CRLF injection, preserves Lithuanian UTF-8, and marks redirect mode', () => {
  const email = composeLostFoundEmail(
    {
      refCode: 'VRAP-LF-ABC123',
      itemCategory: 'bag',
      routeHint: '148\r\nBcc: attacker@evil.com',
      directionHint: 'Nemenčinė → Švenčionių g.',
      lostDate: '2026-11-30',
      lostTimeApprox: '07:45',
      description: 'Pamesta žalia kuprinė su knygomis ir raktų pakabuku.',
      contactName: 'Agnė\r\nX-Injected: bad',
      contactPhone: '+37061234567',
      contactEmail: 'agne@example.lt\r\nBcc: spam@evil.com',
      lang: 'lt',
      createdAt: '2026-11-30T06:00:00.000Z',
    },
    {
      baseUrl: 'https://vrap.mpro.site',
      mode: 'redirect',
      officialTo: 'info@vrap.lt',
    }
  );

  assert.match(email.subject, /^\[VRAP TEST -> info@vrap\.lt\]/);
  assert.ok(email.subject.includes('VRAP-LF-ABC123'));
  assert.equal(/[\r\n]/.test(email.subject), false);
  assert.equal(email.replyTo, 'agne@example.ltBcc: spam@evil.com'.replace(/Bcc:.*/i, '') || email.replyTo);
  assert.equal(/[\r\n]/.test(email.replyTo || ''), false);
  assert.equal(email.headers['X-VRAP-Ticket-Ref'], 'VRAP-LF-ABC123');
  assert.ok(email.text.includes('žalia kuprinė'));
  assert.ok(email.text.includes('https://vrap.mpro.site/lt/lost-found?ref=VRAP-LF-ABC123'));
  assert.ok(email.html.includes('VRAP-LF-ABC123'));
});

test('smtpClient + lostFoundMailer: sends real UTF-8 multipart MIME over TCP SMTP and persists email telemetry', async (t) => {
  const received = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    let inData = false;
    let dataBuf = '';
    const envelope = { mailFrom: '', rcptTo: [], data: '' };
    socket.write('220 mock-smtp.local ESMTP\r\n');

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      while (true) {
        if (!inData) {
          const idx = buffer.indexOf('\r\n');
          if (idx === -1) break;
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const upper = line.toUpperCase();
          if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
            socket.write('250-mock-smtp.local\r\n250 SIZE 10485760\r\n');
          } else if (upper.startsWith('MAIL FROM:')) {
            envelope.mailFrom = line;
            socket.write('250 2.1.0 Ok\r\n');
          } else if (upper.startsWith('RCPT TO:')) {
            envelope.rcptTo.push(line);
            socket.write('250 2.1.5 Ok\r\n');
          } else if (upper === 'DATA') {
            inData = true;
            dataBuf = '';
            socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
          } else if (upper === 'QUIT') {
            socket.write('221 2.0.0 Bye\r\n');
            socket.end();
          } else {
            socket.write('250 Ok\r\n');
          }
        } else {
          dataBuf += buffer;
          buffer = '';
          const endIdx = dataBuf.indexOf('\r\n.\r\n');
          if (endIdx !== -1) {
            envelope.data = dataBuf.slice(0, endIdx);
            received.push(envelope);
            inData = false;
            socket.write('250 2.0.0 Ok: queued as TEST123\r\n');
          } else {
            break;
          }
        }
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  t.after(() => server.close());

  const db = createMemDb();
  t.after(() => db.close());

  db.prepare(`
    INSERT INTO lost_found_tickets (
      ref_code, item_category, route_hint, direction_hint,
      lost_date, lost_time_approx, description,
      contact_name, contact_phone, contact_email, lang, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?)
  `).run(
    'VRAP-LF-MOCK99',
    'wallet',
    '174',
    'Vilnius → Nemenčinė',
    '2026-11-30',
    '08:10',
    'Mėlyna piniginė su kelionės kortele.\n.leading-dot-line',
    'Darius Test',
    '+37060000002',
    'darius@example.lt',
    'lt',
    '2026-11-30T07:00:00.000Z'
  );

  const delivery = await dispatchLostFoundEmail(
    db,
    {
      refCode: 'VRAP-LF-MOCK99',
      itemCategory: 'wallet',
      routeHint: '174',
      directionHint: 'Vilnius → Nemenčinė',
      lostDate: '2026-11-30',
      lostTimeApprox: '08:10',
      description: 'Mėlyna piniginė su kelionės kortele.\n.leading-dot-line',
      contactName: 'Darius Test',
      contactPhone: '+37060000002',
      contactEmail: 'darius@example.lt',
      lang: 'lt',
      createdAt: '2026-11-30T07:00:00.000Z',
    },
    {
      shieldAllow: true,
      env: {
        VRAP_BASE_URL: 'https://vrap.mpro.site',
        VRAP_SMTP_HOST: '127.0.0.1',
        VRAP_SMTP_PORT: String(port),
        VRAP_SMTP_SECURE: 'false',
        VRAP_SMTP_STARTTLS: 'false',
        VRAP_SMTP_FROM: 'darius@kiaulakis.lt',
        VRAP_LOST_FOUND_EMAIL_MODE: 'redirect',
        VRAP_LOST_FOUND_EMAIL_REDIRECT_TO: 'darius@kiaulakis.lt',
        VRAP_LOST_FOUND_EMAIL_TO: 'info@vrap.lt',
      },
      sendMailFn: sendSmtpMail,
    }
  );

  assert.equal(delivery.sent, true);
  assert.equal(delivery.status, 'redirected');
  assert.equal(delivery.recipient, 'darius@kiaulakis.lt');
  assert.ok(delivery.messageId);
  assert.equal(received.length, 1);
  assert.match(received[0].mailFrom, /<darius@kiaulakis\.lt>/);
  assert.match(received[0].rcptTo[0], /<darius@kiaulakis\.lt>/);
  assert.ok(received[0].data.includes('X-VRAP-Ticket-Ref: VRAP-LF-MOCK99'));
  assert.ok(received[0].data.includes('Content-Type: multipart/alternative'));

  const row = db.prepare('SELECT email_status, email_mode, email_recipient, email_message_id FROM lost_found_tickets WHERE ref_code = ?').get('VRAP-LF-MOCK99');
  assert.equal(row.email_status, 'redirected');
  assert.equal(row.email_mode, 'redirect');
  assert.equal(row.email_recipient, 'darius@kiaulakis.lt');
  assert.equal(row.email_message_id, delivery.messageId);

  const defaultCfg = resolveLostFoundEmailConfig({});
  assert.equal(defaultCfg.mode, 'record');
  assert.equal(defaultCfg.officialTo, 'info@vrap.lt');
});
