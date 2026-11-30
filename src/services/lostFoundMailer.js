import { sendSmtpMail } from './smtpClient.js';

const OFFICIAL_VRAP_EMAIL = 'info@vrap.lt';
const VALID_MODES = new Set(['record', 'redirect', 'live']);

function cleanHeaderText(v, maxLen = 160) {
  return String(v ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function extractCleanReplyEmail(rawEmail) {
  const firstLine = String(rawEmail ?? '').split(/[\r\n]/)[0].trim();
  if (!firstLine) return '';
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(firstLine)) return '';
  return firstLine;
}

/**
 * Resolve Lost & Found email delivery settings from environment.
 * Defaults fail CLOSED to `mode = 'record'` unless explicitly configured.
 */
export function resolveLostFoundEmailConfig(env = process.env) {
  const rawMode = String(env?.VRAP_LOST_FOUND_EMAIL_MODE || 'record').trim().toLowerCase();
  const mode = VALID_MODES.has(rawMode) ? rawMode : 'record';

  return {
    mode,
    liveApproved: String(env?.VRAP_LOST_FOUND_EMAIL_LIVE_APPROVED || '') === '1',
    smtpHost: String(env?.VRAP_SMTP_HOST || '').trim(),
    smtpPort: Number.parseInt(String(env?.VRAP_SMTP_PORT || '25'), 10) || 25,
    smtpSecure: String(env?.VRAP_SMTP_SECURE || 'false').toLowerCase() === 'true',
    smtpStarttls: String(env?.VRAP_SMTP_STARTTLS || 'false').toLowerCase() === 'true',
    smtpUser: String(env?.VRAP_SMTP_USER || '').trim(),
    smtpPass: String(env?.VRAP_SMTP_PASS || '').trim(),
    smtpFrom: String(env?.VRAP_SMTP_FROM || '').trim(),
    officialTo: String(env?.VRAP_LOST_FOUND_EMAIL_TO || OFFICIAL_VRAP_EMAIL).trim() || OFFICIAL_VRAP_EMAIL,
    redirectTo: String(env?.VRAP_LOST_FOUND_EMAIL_REDIRECT_TO || '').trim(),
    baseUrl: String(env?.VRAP_BASE_URL || 'https://vrap.mpro.site').replace(/\/+$/, ''),
    maxPerHour: Number.parseInt(String(env?.VRAP_LOST_FOUND_EMAIL_MAX_PER_HOUR || '20'), 10) || 20,
    maxPerDay: Number.parseInt(String(env?.VRAP_LOST_FOUND_EMAIL_MAX_PER_DAY || '80'), 10) || 80,
  };
}

/**
 * C85 Bounded Outbound Autonomy gate for Lost & Found dispatch notifications.
 * Fail CLOSED everywhere:
 * - sinkholed / dryRun / isTest never send
 * - mode='record' records locally only
 * - mode='live' requires BOTH smtp config AND explicit `liveApproved === true`
 * - mode='redirect' requires explicit `redirectTo` and never reaches `officialTo`
 */
export function decideLostFoundEmailDelivery({
  shieldAllow = true,
  dryRun = false,
  isTest = false,
  config,
  counters = { sentLastHour: 0, sentLastDay: 0 },
} = {}) {
  const cfg = config || resolveLostFoundEmailConfig({});

  if (!shieldAllow) {
    return { allowed: false, status: 'sinkholed', mode: cfg.mode, recipient: null, reason: 'spam_shield_blocked' };
  }
  if (dryRun || isTest || cfg.mode === 'record') {
    return { allowed: false, status: 'recorded', mode: 'record', recipient: null, reason: dryRun || isTest ? 'dry_run_or_test' : 'record_mode' };
  }
  if (!cfg.smtpHost || !cfg.smtpFrom) {
    return { allowed: false, status: 'not_configured', mode: cfg.mode, recipient: null, reason: 'smtp_not_configured' };
  }

  let recipient = '';
  if (cfg.mode === 'live') {
    if (!cfg.liveApproved) {
      return { allowed: false, status: 'ceo_gate_blocked', mode: 'live', recipient: null, reason: 'live_approval_required' };
    }
    recipient = cfg.officialTo || OFFICIAL_VRAP_EMAIL;
  } else if (cfg.mode === 'redirect') {
    if (!cfg.redirectTo) {
      return { allowed: false, status: 'ceo_gate_blocked', mode: 'redirect', recipient: null, reason: 'redirect_recipient_missing' };
    }
    recipient = cfg.redirectTo;
  } else {
    return { allowed: false, status: 'ceo_gate_blocked', mode: cfg.mode, recipient: null, reason: 'unknown_mode' };
  }

  const sentHour = Number(counters?.sentLastHour ?? Number.POSITIVE_INFINITY);
  const sentDay = Number(counters?.sentLastDay ?? Number.POSITIVE_INFINITY);
  if (!Number.isFinite(sentHour) || !Number.isFinite(sentDay)) {
    return { allowed: false, status: 'ceo_gate_blocked', mode: cfg.mode, recipient: null, reason: 'counters_unavailable' };
  }
  if (sentHour >= cfg.maxPerHour || sentDay >= cfg.maxPerDay) {
    return { allowed: false, status: 'rate_limited', mode: cfg.mode, recipient: null, reason: 'outbound_cap_exceeded' };
  }

  return {
    allowed: true,
    status: cfg.mode === 'redirect' ? 'redirected' : 'sent',
    mode: cfg.mode,
    recipient,
    reason: 'allowed',
  };
}

/**
 * Compose a structured Lithuanian/bilingual email for VRAP dispatchers with C85 test banner in redirect mode.
 */
export function composeLostFoundEmail(ticket, opts = {}) {
  const baseUrl = String(opts.baseUrl || 'https://vrap.mpro.site').replace(/\/+$/, '');
  const mode = String(opts.mode || 'record');
  const officialTo = cleanHeaderText(opts.officialTo || OFFICIAL_VRAP_EMAIL, 120);

  const safeRef = cleanHeaderText(ticket.refCode, 40);
  const safeCat = cleanHeaderText(ticket.itemCategory, 40);
  const safeRoute = cleanHeaderText(ticket.routeHint || '-', 60);
  const safeDirection = cleanHeaderText(ticket.directionHint || '-', 120);
  const safeDate = cleanHeaderText(ticket.lostDate, 20);
  const safeTime = cleanHeaderText(ticket.lostTimeApprox || '-', 20);
  const safeName = cleanHeaderText(ticket.contactName || '-', 100);
  const safePhone = cleanHeaderText(ticket.contactPhone || '-', 40);
  const safeEmail = extractCleanReplyEmail(ticket.contactEmail);
  const safeLang = cleanHeaderText(ticket.lang || 'lt', 10) || 'lt';

  const statusUrl = `${baseUrl}/${encodeURIComponent(safeLang)}/lost-found?ref=${encodeURIComponent(safeRef)}`;
  const prefix = mode === 'redirect' ? `[VRAP TEST -> ${officialTo}] ` : '';
  const subject = cleanHeaderText(
    `${prefix}VRAP Radiniai ${safeRef}: ${safeCat}${safeRoute !== '-' ? ` (${safeRoute} maršr.)` : ''} — ${safeDate}`,
    180
  );

  const redirectNote =
    mode === 'redirect'
      ? `SAVESITE NOTICE (C85 REDIRECT MODE): This test notification for ${officialTo} was safely routed here instead of the municipal inbox.\n\n`
      : '';

  const text = [
    redirectNote,
    `Pamesto daikto pranešimas / Lost & Found Report (${safeRef})`,
    '==================================================',
    `Registracijos kodas / Ref: ${safeRef}`,
    `Kategorija / Category: ${safeCat}`,
    `Maršrutas / Route: ${safeRoute}`,
    `Kryptis / Direction: ${safeDirection}`,
    `Data ir laikas / Date & Time: ${safeDate} ${safeTime}`,
    `Keleivio vardas / Name: ${safeName}`,
    `Telefonas / Phone: ${safePhone}`,
    `El. paštas / Email: ${safeEmail || '-'}`,
    `Portalas (kalba): ${safeLang}`,
    '',
    'Aprašymas / Description:',
    String(ticket.description || '').trim(),
    '',
    `Patikrinti būseną / Portal status: ${statusUrl}`,
  ]
    .filter((line) => line !== undefined)
    .join('\n');

  const redirectBannerHtml =
    mode === 'redirect'
      ? `<p style="padding:10px 12px;background:#fef3c7;border:1px solid #d97706;border-radius:6px;color:#78350f;"><strong>C85 REDIRECT TEST:</strong> Intended inbox <code>${escapeHtml(officialTo)}</code> was safely redirected here.</p>`
      : '';

  const html = `<!doctype html><html lang="lt"><body style="font-family:system-ui,-apple-system,sans-serif;color:#111827;line-height:1.5;">
${redirectBannerHtml}
<h2>Pamesto daikto pranešimas · <code>${escapeHtml(safeRef)}</code></h2>
<table style="border-collapse:collapse;width:100%;max-width:600px;">
  <tr><td style="padding:4px 8px;font-weight:700;">Kategorija</td><td style="padding:4px 8px;">${escapeHtml(safeCat)}</td></tr>
  <tr><td style="padding:4px 8px;font-weight:700;">Maršrutas</td><td style="padding:4px 8px;">${escapeHtml(safeRoute)} (${escapeHtml(safeDirection)})</td></tr>
  <tr><td style="padding:4px 8px;font-weight:700;">Data / Laikas</td><td style="padding:4px 8px;">${escapeHtml(safeDate)} ${escapeHtml(safeTime)}</td></tr>
  <tr><td style="padding:4px 8px;font-weight:700;">Keleivis</td><td style="padding:4px 8px;">${escapeHtml(safeName)}</td></tr>
  <tr><td style="padding:4px 8px;font-weight:700;">Telefonas</td><td style="padding:4px 8px;">${escapeHtml(safePhone)}</td></tr>
  <tr><td style="padding:4px 8px;font-weight:700;">El. paštas</td><td style="padding:4px 8px;">${escapeHtml(safeEmail || '-')}</td></tr>
</table>
<h3>Aprašymas</h3>
<p style="white-space:pre-wrap;padding:10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;">${escapeHtml(ticket.description || '')}</p>
<p><a href="${escapeHtml(statusUrl)}">Patikrinti būseną portale (${escapeHtml(safeRef)})</a></p>
</body></html>`;

  return {
    subject,
    text,
    html,
    ...(safeEmail ? { replyTo: safeEmail } : {}),
    headers: {
      'X-VRAP-Ticket-Ref': safeRef,
      'X-VRAP-Delivery-Mode': mode,
    },
  };
}

function readEmailSendCounters(db) {
  const hourRow = db
    .prepare(
      `SELECT COUNT(*) AS c FROM lost_found_tickets
       WHERE email_sent_at IS NOT NULL
         AND email_status IN ('sent', 'redirected')
         AND email_sent_at >= datetime('now', '-1 hour')`
    )
    .get();
  const dayRow = db
    .prepare(
      `SELECT COUNT(*) AS c FROM lost_found_tickets
       WHERE email_sent_at IS NOT NULL
         AND email_status IN ('sent', 'redirected')
         AND email_sent_at >= datetime('now', '-24 hours')`
    )
    .get();
  return {
    sentLastHour: Number(hourRow?.c || 0),
    sentLastDay: Number(dayRow?.c || 0),
  };
}

/**
 * Evaluate C85 gate, send via SMTP only when allowed, and record email status on the ticket row.
 * Never throws so the ticket stays durably stored even if SMTP is unreachable.
 */
export async function dispatchLostFoundEmail(db, ticket, opts = {}) {
  const cfg = opts.config || resolveLostFoundEmailConfig(opts.env || process.env);
  const shieldAllow = opts.shieldAllow !== false;
  const dryRun = Boolean(opts.dryRun);
  const isTest = Boolean(opts.isTest);
  const counters = opts.counters || readEmailSendCounters(db);

  const verdict = decideLostFoundEmailDelivery({
    shieldAllow,
    dryRun,
    isTest,
    config: cfg,
    counters,
  });

  if (dryRun || isTest || !verdict.allowed || verdict.mode === 'record') {
    db.prepare(
      `UPDATE lost_found_tickets
       SET email_status = ?, email_mode = ?, email_error = ?
       WHERE ref_code = ?`
    ).run(verdict.status, verdict.mode, verdict.allowed ? null : verdict.reason, ticket.refCode);

    return {
      sent: false,
      status: verdict.status,
      mode: verdict.mode,
      recipient: null,
      reason: verdict.reason,
      messageId: null,
    };
  }

  const email = composeLostFoundEmail(ticket, {
    baseUrl: cfg.baseUrl,
    mode: verdict.mode,
    officialTo: cfg.officialTo,
  });
  const sendMail = typeof opts.sendMailFn === 'function' ? opts.sendMailFn : sendSmtpMail;
  const smtpTransport = { sendMail };

  try {
    if (!verdict.allowed || dryRun || isTest) {
      return { sent: false, status: 'recorded', mode: verdict.mode, recipient: null, reason: 'gated', messageId: null };
    }
    const res = await smtpTransport.sendMail({
      host: cfg.smtpHost,
      port: cfg.smtpPort,
      secure: cfg.smtpSecure,
      starttls: cfg.smtpStarttls,
      user: cfg.smtpUser,
      pass: cfg.smtpPass,
      from: cfg.smtpFrom,
      to: verdict.recipient,
      replyTo: email.replyTo,
      subject: email.subject,
      text: email.text,
      html: email.html,
      headers: email.headers,
    });
    const sentAt = new Date().toISOString().replace('T', ' ').slice(0, 19);
    db.prepare(
      `UPDATE lost_found_tickets
       SET email_status = ?, email_mode = ?, email_recipient = ?, email_message_id = ?, email_sent_at = ?, email_error = NULL
       WHERE ref_code = ?`
    ).run(verdict.status, verdict.mode, verdict.recipient, res.messageId || null, sentAt, ticket.refCode);

    return {
      sent: true,
      status: verdict.status,
      mode: verdict.mode,
      recipient: verdict.recipient,
      reason: 'delivered',
      messageId: res.messageId || null,
    };
  } catch (err) {
    const errMsg = String(err?.message || err).slice(0, 240);
    db.prepare(
      `UPDATE lost_found_tickets
       SET email_status = 'failed', email_mode = ?, email_error = ?
       WHERE ref_code = ?`
    ).run(verdict.mode, errMsg, ticket.refCode);

    return {
      sent: false,
      status: 'failed',
      mode: verdict.mode,
      recipient: null,
      reason: 'smtp_send_failed',
      error: errMsg,
      messageId: null,
    };
  }
}
