import { z } from 'zod';

export const EMERGENCY_MODES = ['normal', 'readonly', 'maintenance', 'banner'];

const SetEmergencySchema = z.object({
  mode: z.enum(EMERGENCY_MODES),
  bannerText: z.string().max(1000).optional().default(''),
  reason: z.string().max(1000).optional().default(''),
  updatedBy: z.string().min(1).max(120).optional().default('system')
});

const ALWAYS_ALLOWED_PATHS = new Set(['/api/health', '/api/emergency/status']);
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizePath(reqPath) {
  const raw = String(reqPath || '/').split('?')[0];
  return raw.length > 1 ? raw.replace(/\/+$/, '') : raw;
}

function prefersJson(req) {
  const p = normalizePath(req.path || req.originalUrl);
  if (p.startsWith('/api/')) return true;
  const accept = String(req.headers?.accept || '');
  if (accept.includes('text/html')) return false;
  if (accept.includes('application/json')) return true;
  return Boolean(req.xhr);
}

function renderMaintenanceHtml(status) {
  const detail = status.bannerText || status.reason || '';
  const detailBlock = detail ? `<p class="detail">${escapeHtml(detail)}</p>` : '';
  return `<!doctype html>
<html lang="lt">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>503 — Techninė priežiūra / Maintenance | VRAP</title>
  <style>
    body{font-family:system-ui,-apple-system,sans-serif;margin:0;padding:2rem;background:#f4f7f6;color:#102a24;display:grid;place-items:center;min-height:100vh}
    main{max-width:34rem;background:#fff;border:1px solid #d5e2de;border-radius:12px;padding:1.75rem;box-shadow:0 4px 16px rgba(0,0,0,.06)}
    h1{margin:0 0 .75rem;font-size:1.35rem;color:#005a4e}
    p{margin:.5rem 0;line-height:1.5}
    .detail{padding:.75rem;background:#eef5f3;border-radius:8px;font-weight:500}
    .muted{color:#4b635d;font-size:.92rem}
  </style>
</head>
<body>
  <main>
    <h1>Laikina techninė priežiūra / Temporary Maintenance (503)</h1>
    <p>Vilniaus rajono autobusų parko planuoklis laikinai nepasiekiamas dėl techninių darbų.</p>
    <p class="muted">The VRAP transit planner is temporarily unavailable for scheduled maintenance.</p>
    ${detailBlock}
  </main>
</body>
</html>`;
}

/**
 * Read current emergency circuit-breaker status from SQLite,
 * overlaid immediately by VRAP_EMERGENCY_MODE and VRAP_EMERGENCY_BANNER env vars.
 */
export function getEmergencyStatus(db) {
  const row = db
    .prepare('SELECT mode, banner_text, reason, updated_by, updated_at FROM emergency_state WHERE id = 1')
    .get();

  const dbMode = EMERGENCY_MODES.includes(row?.mode) ? row.mode : 'normal';
  const envModeRaw = process.env.VRAP_EMERGENCY_MODE?.trim();
  const hasValidEnvMode = Boolean(envModeRaw && EMERGENCY_MODES.includes(envModeRaw));

  const envBannerRaw = process.env.VRAP_EMERGENCY_BANNER;
  const hasEnvBanner = typeof envBannerRaw === 'string' && envBannerRaw.trim().length > 0;

  return {
    mode: hasValidEnvMode ? envModeRaw : dbMode,
    bannerText: hasEnvBanner ? envBannerRaw.trim() : (row?.banner_text ?? ''),
    reason: row?.reason ?? '',
    updatedBy: hasValidEnvMode ? 'env' : (row?.updated_by ?? 'system'),
    updatedAt: row?.updated_at ?? new Date().toISOString(),
    envOverride: hasValidEnvMode || hasEnvBanner
  };
}

/**
 * Validate and persist emergency_state (id=1) in SQLite.
 */
export function setEmergencyMode(db, input) {
  const parsed = SetEmergencySchema.parse(input);
  const updatedAt = new Date().toISOString();

  db.prepare(`
    INSERT INTO emergency_state (id, mode, banner_text, reason, updated_by, updated_at)
    VALUES (1, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      mode = excluded.mode,
      banner_text = excluded.banner_text,
      reason = excluded.reason,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  `).run(parsed.mode, parsed.bannerText, parsed.reason, parsed.updatedBy, updatedAt);

  return getEmergencyStatus(db);
}

/**
 * Guard helper for write operations (e.g. MCP write tools).
 * Throws an error with statusCode=503 when mode is 'readonly' or 'maintenance'.
 */
export function assertWritable(db) {
  const status = getEmergencyStatus(db);
  if (status.mode === 'readonly' || status.mode === 'maintenance') {
    const code = status.mode === 'readonly' ? 'emergency_readonly' : 'emergency_maintenance';
    const err = new Error(`System is in ${status.mode} emergency mode`);
    err.statusCode = 503;
    err.code = code;
    throw err;
  }
  return status;
}

/**
 * Express middleware attaching req.emergencyStatus and enforcing maintenance/readonly rules.
 */
export function emergencyMiddleware(db) {
  return function emergencyGate(req, res, next) {
    const status = getEmergencyStatus(db);
    req.emergencyStatus = status;

    const reqPath = normalizePath(req.path || req.originalUrl);
    if (ALWAYS_ALLOWED_PATHS.has(reqPath)) {
      return next();
    }

    if (status.mode === 'maintenance') {
      if (prefersJson(req)) {
        return res.status(503).json({
          error: 'emergency_maintenance',
          mode: status.mode,
          bannerText: status.bannerText,
          reason: status.reason
        });
      }
      return res.status(503).type('html').send(renderMaintenanceHtml(status));
    }

    if (status.mode === 'readonly' && MUTATING_METHODS.has(String(req.method || 'GET').toUpperCase())) {
      return res.status(503).json({
        error: 'emergency_readonly',
        mode: status.mode,
        bannerText: status.bannerText,
        reason: status.reason
      });
    }

    return next();
  };
}
