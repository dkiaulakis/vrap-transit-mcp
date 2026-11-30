import crypto from 'node:crypto';

export const DEFAULT_SHIELD_CONFIG = Object.freeze({
  agentTrapName: 'lf_robot_verify',
  honeypotName: 'lf_company_website',
  tokenName: 'lf_form_token',
  timestampName: 'lf_form_loaded_at',
  minFillSeconds: 2,
  maxAgeSeconds: 86400,
  maxUrls: 1,
});

const EPHEMERAL_SIGNING_KEY = crypto.randomBytes(32).toString('hex');

export function resolveFormSigningKey(env = process.env) {
  const configured = String(env?.VRAP_FORM_SIGNING_SECRET || '').trim();
  return configured || EPHEMERAL_SIGNING_KEY;
}

/**
 * Shared IP fixed-window rate limiter returning Express middleware.
 */
export function createRateLimiter({ windowMs, max }) {
  const hits = new Map();
  return function rateLimitMiddleware(req, res, next) {
    const now = Date.now();
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const entry = hits.get(ip);
    if (!entry || now > entry.resetAt) {
      if (hits.size > 5000) {
        for (const [k, v] of hits.entries()) {
          if (now > v.resetAt) hits.delete(k);
        }
      }
      hits.set(ip, { count: 1, resetAt: now + windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      return res.status(429).json({
        ok: false,
        error: 'rate_limit_exceeded',
        retryAfterSec: Math.ceil((entry.resetAt - now) / 1000),
      });
    }
    return next();
  };
}

/**
 * Per-contact (email / phone) burst limiter preventing inbox flooding across rotating IPs.
 */
export function createContactBurstLimiter({ windowMs = 60 * 60_000, max = 3, nowFn = () => Date.now() } = {}) {
  const hits = new Map();

  function normalizeContactKeys(payload) {
    const keys = [];
    const email = String(payload?.contactEmail || '').trim().toLowerCase();
    if (email && email.includes('@')) {
      keys.push(`email:${email}`);
    }
    const phoneDigits = String(payload?.contactPhone || '').replace(/[^\d+]/g, '');
    if (phoneDigits.length >= 6) {
      keys.push(`phone:${phoneDigits}`);
    }
    return keys;
  }

  return {
    check(payload) {
      const keys = normalizeContactKeys(payload);
      if (keys.length === 0) return { allowed: true, retryAfterSec: 0 };
      const now = nowFn();
      if (hits.size > 5000) {
        for (const [k, v] of hits.entries()) {
          if (now > v.resetAt) hits.delete(k);
        }
      }

      for (const k of keys) {
        const entry = hits.get(k);
        if (entry && now <= entry.resetAt && entry.count >= max) {
          return {
            allowed: false,
            retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
          };
        }
      }

      for (const k of keys) {
        const entry = hits.get(k);
        if (!entry || now > entry.resetAt) {
          hits.set(k, { count: 1, resetAt: now + windowMs });
        } else {
          entry.count += 1;
        }
      }
      return { allowed: true, retryAfterSec: 0 };
    },
  };
}

/**
 * Sign a form render timestamp using HMAC-SHA256 so SSR bots cannot forge elapsed fill times.
 */
export function signFormToken({ key = resolveFormSigningKey(), nowSec = Math.floor(Date.now() / 1000) } = {}) {
  const ts = Math.floor(Number(nowSec));
  const mac = crypto.createHmac('sha256', String(key)).update(String(ts)).digest('hex').slice(0, 32);
  return `${ts}.${mac}`;
}

/**
 * Verify a signed form render token for authenticity, age bounds, and minimum human fill time.
 */
export function verifyFormToken(
  token,
  {
    key = resolveFormSigningKey(),
    nowSec = Math.floor(Date.now() / 1000),
    minFillSeconds = DEFAULT_SHIELD_CONFIG.minFillSeconds,
    maxAgeSeconds = DEFAULT_SHIELD_CONFIG.maxAgeSeconds,
  } = {}
) {
  const raw = String(token || '').trim();
  const dotIdx = raw.indexOf('.');
  if (dotIdx <= 0) return { valid: false, reason: 'invalid_form_token' };
  const tsStr = raw.slice(0, dotIdx);
  const sigHex = raw.slice(dotIdx + 1);
  if (!/^\d{9,13}$/.test(tsStr) || !/^[0-9a-f]{32}$/i.test(sigHex)) {
    return { valid: false, reason: 'invalid_form_token' };
  }

  const expectedMac = crypto.createHmac('sha256', String(key)).update(tsStr).digest('hex').slice(0, 32);
  const actualBuf = Buffer.from(sigHex.toLowerCase(), 'utf8');
  const expectedBuf = Buffer.from(expectedMac.toLowerCase(), 'utf8');
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return { valid: false, reason: 'invalid_form_token' };
  }

  const issuedSec = Number.parseInt(tsStr, 10);
  const currentSec = Math.floor(Number(nowSec));
  const elapsedSec = currentSec - issuedSec;
  if (elapsedSec < 0 || elapsedSec < minFillSeconds) {
    return { valid: false, reason: 'submitted_too_fast', elapsedSec };
  }
  if (elapsedSec > maxAgeSeconds) {
    return { valid: false, reason: 'expired_form_token', elapsedSec };
  }

  return { valid: true, reason: 'clean', elapsedSec };
}

function hasFilledField(payload, name) {
  if (!payload || typeof payload !== 'object' || !Object.prototype.hasOwnProperty.call(payload, name)) {
    return false;
  }
  const val = payload[name];
  if (val === undefined || val === null) return false;
  return String(val).trim() !== '';
}

function hasSpamLinks(payload, maxUrls = DEFAULT_SHIELD_CONFIG.maxUrls) {
  const combined = [
    payload?.description,
    payload?.contactName,
    payload?.routeHint,
    payload?.directionHint,
  ]
    .filter(Boolean)
    .join('\n');

  if (/\[url\s*=|\[link\s*=|<\s*a\s+href=/i.test(combined)) {
    return true;
  }
  const urlMatches = combined.match(/(?:https?:\/\/|www\.)\S+/gi) || [];
  return urlMatches.length > maxUrls;
}

/**
 * Multi-layer zero-CAPTCHA Lost & Found submission check:
 * 1) AI/agent verification trap (`lf_robot_verify`)
 * 2) Classic honeypot (`lf_company_website`)
 * 3) HMAC-signed render token + minimum 2s fill time (`lf_form_token`, `lf_form_loaded_at`)
 * 4) URL / BBCode link-spam filter (`maxUrls: 1`)
 */
export function verifyLostFoundSubmission(payload, opts = {}) {
  const body = payload && typeof payload === 'object' ? payload : {};
  const cfg = { ...DEFAULT_SHIELD_CONFIG, ...opts };
  const sinkhole = (reason) => ({
    allow: false,
    action: 'sinkhole',
    sendEmail: false,
    storeTicket: false,
    reason,
    httpStatus: 200,
  });

  if (hasFilledField(body, cfg.agentTrapName)) {
    return sinkhole('agent_trap_filled');
  }
  if (hasFilledField(body, cfg.honeypotName)) {
    return sinkhole('honeypot_filled');
  }

  const nowSec = Number.isFinite(Number(opts.nowSec))
    ? Math.floor(Number(opts.nowSec))
    : Math.floor(Date.now() / 1000);
  const key = opts.key || resolveFormSigningKey(opts.env);

  if (hasFilledField(body, cfg.tokenName)) {
    const check = verifyFormToken(body[cfg.tokenName], {
      key,
      nowSec,
      minFillSeconds: cfg.minFillSeconds,
      maxAgeSeconds: cfg.maxAgeSeconds,
    });
    if (!check.valid) {
      return sinkhole(check.reason);
    }
  } else if (hasFilledField(body, cfg.timestampName)) {
    const renderedSec = Number(body[cfg.timestampName]);
    if (Number.isFinite(renderedSec) && renderedSec > 0 && nowSec >= renderedSec) {
      if (nowSec - renderedSec < cfg.minFillSeconds) {
        return sinkhole('submitted_too_fast');
      }
    }
  }

  if (hasSpamLinks(body, cfg.maxUrls)) {
    return sinkhole('spam_links');
  }

  return {
    allow: true,
    action: 'allow',
    sendEmail: true,
    storeTicket: true,
    reason: 'clean',
    httpStatus: 200,
  };
}

/**
 * Reject cross-origin browser form/AJAX POSTs when an Origin header is supplied by a browser.
 * Direct non-browser API clients without Origin remain unaffected.
 */
export function isSameOriginBrowserPost(req) {
  const origin = String(req?.headers?.origin || '').trim();
  if (!origin || origin === 'null') return true;
  const hostHeader = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').trim().toLowerCase();
  if (!hostHeader) return true;
  try {
    const parsedOrigin = new URL(origin);
    return parsedOrigin.host.toLowerCase() === hostHeader;
  } catch {
    return false;
  }
}

/**
 * Generate a realistic synthetic VRAP-LF reference code for sinkholed bot responses (without DB writes).
 */
export function generateSyntheticRefCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(6);
  let suffix = '';
  for (let i = 0; i < 6; i += 1) {
    suffix += alphabet[bytes[i] % alphabet.length];
  }
  return `VRAP-LF-${suffix}`;
}
