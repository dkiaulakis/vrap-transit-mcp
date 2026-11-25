import crypto from 'crypto';
import { z } from 'zod';
import { getVilniusNow } from '../utils/normalize.js';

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

/**
 * Validate and persist a new Lost & Found ticket with a unique VRAP-LF-XXXXXX ref code.
 */
export function createLostFoundTicket(db, payload) {
  const parsed = LostFoundPayloadSchema.parse(payload);
  const refCode = generateRefCode(db);
  const createdAt = new Date().toISOString();

  db.prepare(`
    INSERT INTO lost_found_tickets (
      ref_code, item_category, route_hint, direction_hint,
      lost_date, lost_time_approx, description,
      contact_name, contact_phone, contact_email, lang, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?)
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
    createdAt
  );

  return {
    refCode,
    status: 'submitted',
    itemCategory: parsed.itemCategory,
    routeHint: parsed.routeHint || null,
    directionHint: parsed.directionHint || null,
    lostDate: parsed.lostDate,
    lostTimeApprox: parsed.lostTimeApprox || null,
    description: parsed.description,
    lang: parsed.lang,
    createdAt
  };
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
             contact_phone, contact_email, lang, status, created_at
      FROM lost_found_tickets
      WHERE ref_code = ?
    `)
    .get(normalized);

  if (!row) return null;

  return {
    refCode: row.ref_code,
    status: row.status,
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
