const CORRIDOR_WIDE_TEXT_RE =
  /(?:krypties|visų\s+(?:\S+\s+)?maršrut|visi\s+(?:\S+\s+)?maršrut|visuose\s+(?:\S+\s+)?maršrut|apribojim\w*\s+vykstant)/i;
const SINGLE_TRIP_TITLE_RE = /^\s*reisas\b/i;

/**
 * Strip GTFS variant suffixes (-2, -3) and trailing punctuation (230.) while preserving letter suffixes (101A).
 */
export function normalizeRouteCode(code) {
  return String(code || '')
    .trim()
    .toUpperCase()
    .replace(/-\d+$/, '')
    .replace(/\.+$/, '')
    .trim();
}

/**
 * Parse affected route codes from either a normalized array or raw affected_routes_json text.
 */
export function parseAffectedRoutes(raw) {
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x || '').trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw || '[]');
      return Array.isArray(parsed) ? parsed.map((x) => String(x || '').trim()).filter(Boolean) : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * True only for announcements that genuinely apply to an entire corridor rather than a single trip or listed routes.
 */
export function isCorridorWideAnnouncement(ann) {
  if (!ann) return false;
  const routes = parseAffectedRoutes(ann.affectedRoutes ?? ann.affected_routes_json);
  if (routes.length > 0) return false;

  const corridor = String(ann.affectedCorridor ?? ann.affected_corridor ?? '').trim();
  if (!corridor) return false;

  const title = String(ann.titleLt ?? ann.title_lt ?? '');
  const summary = String(ann.summaryLt ?? ann.summary_lt ?? '');
  const text = `${title} ${summary}`;

  if (CORRIDOR_WIDE_TEXT_RE.test(text)) return true;

  const severity = String(ann.severity || '').trim().toLowerCase();
  return severity === 'disruption' && !SINGLE_TRIP_TITLE_RE.test(title);
}

/**
 * Match active announcements to a specific route without leaking route-scoped or single-trip alerts corridor-wide.
 */
export function matchRouteAnnouncements(route, announcements) {
  if (!route || !Array.isArray(announcements) || announcements.length === 0) return [];

  const routeId = String(route.route_id ?? route.routeId ?? '').trim().toUpperCase();
  const shortRaw = String(route.route_short_name ?? route.routeShortName ?? '').trim().toUpperCase();
  const shortNorm = normalizeRouteCode(shortRaw);
  const corridorSlug = String(route.corridor_slug ?? route.corridorSlug ?? '').trim().toLowerCase();

  return announcements.filter((ann) => {
    const affectedRoutes = parseAffectedRoutes(ann?.affectedRoutes ?? ann?.affected_routes_json);
    if (affectedRoutes.length > 0) {
      return affectedRoutes.some((code) => {
        const upper = code.toUpperCase();
        const norm = normalizeRouteCode(upper);
        return (
          (routeId && upper === routeId) ||
          (shortRaw && upper === shortRaw) ||
          (shortNorm && norm === shortNorm)
        );
      });
    }

    const annCorridor = String(ann?.affectedCorridor ?? ann?.affected_corridor ?? '').trim().toLowerCase();
    return Boolean(corridorSlug && annCorridor && annCorridor === corridorSlug && isCorridorWideAnnouncement(ann));
  });
}
