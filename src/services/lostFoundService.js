import crypto from 'crypto';
import { z } from 'zod';
import { getVilniusNow } from '../utils/normalize.js';
import { dispatchLostFoundEmail } from './lostFoundMailer.js';

const WEEKDAY_ORDER = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const WEEKDAY_LABELS = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday'
};

const DISPATCH_WINDOWS = [
  { startMin: 4 * 60 + 30, endMin: 9 * 60, label: '04:30', closeLabel: '09:00' },
  { startMin: 17 * 60, endMin: 22 * 60 + 45, label: '17:00', closeLabel: '22:45' }
];

const OFFICE_WINDOWS = [
  { startMin: 8 * 60, endMin: 12 * 60, label: '08:00', closeLabel: '12:00' },
  { startMin: 13 * 60, endMin: 17 * 60, label: '13:00', closeLabel: '17:00' }
];

const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const PrivacyConsentSchema = z
  .union([z.boolean(), z.string(), z.number()])
  .optional()
  .refine(
    (val) => val === true || val === 1 || /^(?:1|true|on|yes)$/i.test(String(val ?? '').trim()),
    { message: 'Privacy policy acknowledgment (privacyConsent) is required' },
  );

const LostFoundPayloadSchema = z
  .object({
    itemCategory: z.string().trim().min(1).max(80),
    lostDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'lostDate must be YYYY-MM-DD'),
    description: z.string().trim().min(8, 'description must be at least 8 characters').max(2000),
    routeHint: z.string().trim().max(80).optional().nullable(),
    directionHint: z.string().trim().max(160).optional().nullable(),
    lostTimeApprox: z.string().trim().max(40).optional().nullable(),
    contactName: z.string().trim().max(120).optional().nullable(),
    contactPhone: z.string().trim().max(40).optional().nullable(),
    contactEmail: z
      .string()
      .trim()
      .email('Invalid contactEmail')
      .max(160)
      .optional()
      .or(z.literal(''))
      .nullable(),
    privacyConsent: PrivacyConsentSchema,
    lang: z.string().trim().min(2).max(10).optional().default('lt')
  })
  .refine(
    (data) => Boolean((data.contactPhone && data.contactPhone.length > 0) || (data.contactEmail && data.contactEmail.length > 0)),
    {
      message: 'At least one reply channel (contactPhone or contactEmail) is required',
      path: ['contactPhone']
    }
  );

function evaluateChannelWindow(weekdayShort, minOfDay, windows, isOpenDayFn) {
  const todayOpen = isOpenDayFn(weekdayShort);
  if (todayOpen) {
    const active = windows.find((w) => minOfDay >= w.startMin && minOfDay < w.endMin);
    if (active) {
      return { openNow: true, nextOpenLabel: `Open until ${active.closeLabel}` };
    }
    const laterToday = windows.find((w) => minOfDay < w.startMin);
    if (laterToday) {
      return { openNow: false, nextOpenLabel: `Today ${laterToday.label}` };
    }
  }

  const startIdx = WEEKDAY_ORDER.indexOf(weekdayShort);
  for (let offset = 1; offset <= 7; offset += 1) {
    const nextDay = WEEKDAY_ORDER[(startIdx + offset) % 7];
    if (isOpenDayFn(nextDay)) {
      const dayLabel = offset === 1 ? 'Tomorrow' : WEEKDAY_LABELS[nextDay];
      return { openNow: false, nextOpenLabel: `${dayLabel} ${windows[0].label}` };
    }
  }
  return { openNow: false, nextOpenLabel: windows[0].label };
}

function generateRefCode(db) {
  const checkStmt = db.prepare('SELECT 1 FROM lost_found_tickets WHERE ref_code = ?');
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const bytes = crypto.randomBytes(6);
    let suffix = '';
    for (let i = 0; i < 6; i += 1) {
      suffix += REF_ALPHABET[bytes[i] % REF_ALPHABET.length];
    }
    const code = `VRAP-LF-${suffix}`;
    if (!checkStmt.get(code)) return code;
  }
  throw new Error('Failed to generate unique lost-found reference code');
}

/**
 * Compute live Europe/Vilnius availability for VRAP dispatch and office phone lines,
 * plus honest depot shift-end guidance.
 */
export function getContactAvailability(nowDate = new Date()) {
  const now = getVilniusNow(nowDate);
  const [hh, mm] = now.timeHm.split(':').map((n) => Number.parseInt(n, 10));
  const minOfDay = hh * 60 + mm;

  const dispatchEval = evaluateChannelWindow(now.weekdayShort, minOfDay, DISPATCH_WINDOWS, () => true);
  const officeEval = evaluateChannelWindow(
    now.weekdayShort,
    minOfDay,
    OFFICE_WINDOWS,
    (day) => day !== 'sat' && day !== 'sun'
  );

  return {
    timezone: 'Europe/Vilnius',
    checkedAt: `${now.dateStr} ${now.timeHm}`,
    weekday: now.weekdayShort,
    dispatch: {
      phone: '+370 5 237 1837',
      days: 'daily',
      hours: ['04:30–09:00', '17:00–22:45'],
      openNow: dispatchEval.openNow,
      nextOpenLabel: dispatchEval.nextOpenLabel
    },
    office: {
      phone: '+370 5 238 1047',
      days: 'mon-fri',
      hours: ['08:00–12:00', '13:00–17:00'],
      openNow: officeEval.openNow,
      nextOpenLabel: officeEval.nextOpenLabel
    },
    email: 'info@vrap.lt',
    depotAddress: 'Švenčionių g. 112, Nemenčinė, Vilniaus r.',
    guidance:
      'Items found on buses remain with the driver until the end of the shift and are then handed in at the Švenčionių g. 112, Nemenčinė, Vilniaus r. depot.',
    guidanceLt:
      'Autobusuose rasti daiktai lieka pas vairuotoją iki pamainos pabaigos, o vėliau perduodami į Švenčionių g. 112, Nemenčinė, Vilniaus r. autobusų parką.'
  };
}

function computePayloadHash(parsed) {
  const norm = [
    String(parsed.itemCategory || '').toLowerCase(),
    String(parsed.lostDate || ''),
    String(parsed.routeHint || '').toLowerCase().trim(),
    String(parsed.description || '').toLowerCase().replace(/\s+/g, ' ').trim(),
    String(parsed.contactPhone || '').replace(/[^\d+]/g, ''),
    String(parsed.contactEmail || '').toLowerCase().trim(),
  ].join('|');
  return crypto.createHash('sha256').update(norm).digest('hex').slice(0, 32);
}

function hashClientIp(ip) {
  const raw = String(ip || '').trim();
  if (!raw) return null;
  return crypto.createHash('sha256').update(`vrap-lf-ip:${raw}`).digest('hex').slice(0, 20);
}

/**
 * Purge passenger contact PII and IP hashes from Lost & Found rows older than retentionDays (default 14 days)
 * to uphold GDPR Art. 5(1)(e) storage limitation while preserving anonymized aggregate counts/ref status.
 */
export function purgeExpiredLostFoundPii(db, retentionDays = 14) {
  const days = Math.max(1, Number.parseInt(String(retentionDays), 10) || 14);
  const res = db
    .prepare(
      `UPDATE lost_found_tickets
       SET contact_name = NULL,
           contact_phone = NULL,
           contact_email = NULL,
           client_ip_hash = NULL
       WHERE created_at < datetime('now', '-' || ? || ' days')
         AND (contact_name IS NOT NULL OR contact_phone IS NOT NULL OR contact_email IS NOT NULL OR client_ip_hash IS NOT NULL)`,
    )
    .run(days);
  return Number(res?.changes || 0);
}

/**
 * Validate and persist a new Lost & Found ticket with a unique VRAP-LF-XXXXXX ref code.
 * Deduplicates identical submissions within a 15-minute window to protect both DB and inbox.
 */
export function createLostFoundTicket(db, payload, opts = {}) {
  try {
    purgeExpiredLostFoundPii(db, 14);
  } catch {
    // non-fatal on read-only DB during tests
  }
  const parsed = LostFoundPayloadSchema.parse(payload);
  const payloadHash = computePayloadHash(parsed);

  const existing = db
    .prepare(`
      SELECT ref_code, item_category, route_hint, direction_hint,
             lost_date, lost_time_approx, description,
             contact_name, contact_phone, contact_email, lang, status,
             email_status, created_at
      FROM lost_found_tickets
      WHERE payload_hash = ?
        AND created_at >= datetime('now', '-15 minutes')
      ORDER BY id DESC
      LIMIT 1
    `)
    .get(payloadHash);

  if (existing) {
    return {
      refCode: existing.ref_code,
      status: existing.status,
      emailStatus: existing.email_status || 'not_configured',
      itemCategory: existing.item_category,
      routeHint: existing.route_hint,
      directionHint: existing.direction_hint,
      lostDate: existing.lost_date,
      lostTimeApprox: existing.lost_time_approx,
      description: existing.description,
      contactName: existing.contact_name,
      contactPhone: existing.contact_phone,
      contactEmail: existing.contact_email,
      lang: existing.lang,
      createdAt: existing.created_at,
      deduplicated: true,
    };
  }

  const refCode = generateRefCode(db);
  const createdAt = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const ipHash = hashClientIp(opts.clientIp);

  db.prepare(`
    INSERT INTO lost_found_tickets (
      ref_code, item_category, route_hint, direction_hint,
      lost_date, lost_time_approx, description,
      contact_name, contact_phone, contact_email, lang, status,
      email_status, payload_hash, client_ip_hash, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'submitted', 'not_configured', ?, ?, ?)
  `).run(
    refCode,
    parsed.itemCategory,
    parsed.routeHint || null,
    parsed.directionHint || null,
    parsed.lostDate,
    parsed.lostTimeApprox || null,
    parsed.description,
    parsed.contactName || null,
    parsed.contactPhone || null,
    parsed.contactEmail || null,
    parsed.lang,
    payloadHash,
    ipHash,
    createdAt
  );

  return {
    refCode,
    status: 'submitted',
    emailStatus: 'not_configured',
    itemCategory: parsed.itemCategory,
    routeHint: parsed.routeHint || null,
    directionHint: parsed.directionHint || null,
    lostDate: parsed.lostDate,
    lostTimeApprox: parsed.lostTimeApprox || null,
    description: parsed.description,
    contactName: parsed.contactName || null,
    contactPhone: parsed.contactPhone || null,
    contactEmail: parsed.contactEmail || null,
    lang: parsed.lang,
    createdAt,
    deduplicated: false,
  };
}

/**
 * Strip internal PII fields before returning a Lost & Found ticket in HTTP/API responses.
 */
export function toPublicLostFoundTicket(ticket) {
  if (!ticket) return null;
  return {
    refCode: ticket.refCode,
    status: ticket.status,
    emailStatus: ticket.emailStatus || 'not_configured',
    itemCategory: ticket.itemCategory,
    routeHint: ticket.routeHint || null,
    directionHint: ticket.directionHint || null,
    lostDate: ticket.lostDate,
    lostTimeApprox: ticket.lostTimeApprox || null,
    description: ticket.description,
    lang: ticket.lang,
    createdAt: ticket.createdAt,
    deduplicated: Boolean(ticket.deduplicated),
  };
}

/**
 * Validate, deduplicate, persist, and dispatch dispatch-office email via the C85 mailer.
 */
export async function submitLostFoundTicket(db, payload, opts = {}) {
  const internalTicket = createLostFoundTicket(db, payload, opts);
  if (internalTicket.deduplicated) {
    return {
      ticket: toPublicLostFoundTicket(internalTicket),
      deduplicated: true,
      delivery: {
        sent: false,
        status: internalTicket.emailStatus || 'recorded',
        reason: 'deduplicated',
      },
    };
  }

  const delivery = await dispatchLostFoundEmail(db, internalTicket, opts);
  return {
    ticket: toPublicLostFoundTicket({ ...internalTicket, emailStatus: delivery.status }),
    deduplicated: false,
    delivery,
  };
}

/**
 * Build a 1-tap pre-filled `mailto:info@vrap.lt` fallback link for a submitted ticket.
 */
export function buildLostFoundMailtoHref(ticket, lang = 'lt') {
  if (!ticket || !ticket.refCode) return 'mailto:info@vrap.lt';
  const subject = `VRAP Radiniai ${ticket.refCode} (${ticket.itemCategory || ''}, ${ticket.lostDate || ''})`;
  const body = [
    `Ref: ${ticket.refCode}`,
    `Item: ${ticket.itemCategory || '-'}`,
    `Route: ${ticket.routeHint || '-'} (${ticket.directionHint || '-'})`,
    `Date: ${ticket.lostDate || '-'} ${ticket.lostTimeApprox || ''}`.trim(),
    `Portal language: ${lang}`,
    '',
    String(ticket.description || '').slice(0, 600),
  ].join('\n');
  return `mailto:info@vrap.lt?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/**
 * Fetch a safe public status view of a Lost & Found ticket by refCode (PII redacted).
 */
export function getLostFoundTicket(db, refCode) {
  const normalized = String(refCode || '').trim().toUpperCase();
  if (!normalized) return null;

  const row = db
    .prepare(`
      SELECT ref_code, item_category, route_hint, direction_hint,
             lost_date, lost_time_approx, description,
             contact_phone, contact_email, lang, status, email_status, created_at
      FROM lost_found_tickets
      WHERE ref_code = ?
    `)
    .get(normalized);

  if (!row) return null;

  return {
    refCode: row.ref_code,
    status: row.status,
    emailStatus: row.email_status || 'not_configured',
    itemCategory: row.item_category,
    routeHint: row.route_hint,
    directionHint: row.direction_hint,
    lostDate: row.lost_date,
    lostTimeApprox: row.lost_time_approx,
    description: row.description,
    lang: row.lang,
    createdAt: row.created_at,
    hasPhoneContact: Boolean(row.contact_phone),
    hasEmailContact: Boolean(row.contact_email)
  };
}
