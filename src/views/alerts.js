import { t } from '../i18n/index.js';
import {
  cleanLegacyWpText,
  contrastTextForHex,
  escapeHtml,
  formatCleanSummary,
  parseJsonSafe,
  pickTranslatedRecord,
  renderAlertChangesHtml,
  renderAlertPortalBridge,
  renderExpandMapButton,
  renderMapCompareToolbar,
  sanitizeRichHtml,
} from './helpers.js';

const SEVERITIES = ['all', 'disruption', 'schedule_change', 'fare', 'info'];

function normalizeAlertItem(lang, a) {
  if (Array.isArray(a.routes) && Array.isArray(a.changes)) {
    return a;
  }
  const tr = pickTranslatedRecord(a, lang);
  const title = cleanLegacyWpText(tr.title || a.title_lt);
  const routeCodes = parseJsonSafe(a.affected_routes_json, []);
  const routes = Array.isArray(routeCodes)
    ? routeCodes.map((rn) => ({
        code: String(rn),
        routeId: String(rn),
        shortName: String(rn),
        routeColor: '0E4D44',
        hasCompareDiff: false,
        routeUrl: `/${lang}/route/${encodeURIComponent(String(rn))}`,
        mapUrl: `/${lang}/route/${encodeURIComponent(String(rn))}?map=1#route-map`,
      }))
    : [];
  const rawSrc = String(a.source_url || '').trim();
  const sourceUrl = /^https?:\/\//i.test(rawSrc) ? rawSrc : null;
  return {
    ...a,
    title,
    summary: formatCleanSummary(cleanLegacyWpText(tr.summary), title, 280),
    bodyHtml: tr.bodyHtml || '',
    routes,
    corridor: null,
    changes: [],
    stopLinks: [],
    hasBeforeAfterDiff: false,
    hasMapGeometry: false,
    mapData: null,
    sourceUrl,
  };
}

export function renderAlertsPage({
  lang,
  announcements = [],
  activeCount = 0,
  filters = {},
}) {
  const activeOnly = filters.active === '1' || filters.active === 'true';
  const severity = SEVERITIES.includes(filters.severity) ? filters.severity : 'all';
  const q = filters.q || '';

  const filterChips = SEVERITIES.map((sev) => {
    const label = sev === 'all' ? t(lang, 'alerts.viewAll') : t(lang, `alerts.severities.${sev}`);
    const params = new URLSearchParams();
    if (sev !== 'all') params.set('severity', sev);
    if (activeOnly) params.set('active', '1');
    if (q) params.set('q', q);
    const qs = params.toString();
    const href = `/${escapeHtml(lang)}/alerts${qs ? `?${escapeHtml(qs)}` : ''}`;
    const isSel = severity === sev;
    return `<a class="chip${isSel ? ' is-active' : ''}" href="${href}"${isSel ? ' aria-current="true"' : ''}>${escapeHtml(label)}</a>`;
  }).join('');

  const cardsHtml =
    announcements.length > 0
      ? announcements
          .map((raw) => {
            const a = normalizeAlertItem(lang, raw);
            const bodySafe = sanitizeRichHtml(a.bodyHtml);
            const sevKey = a.severity || 'info';
            const routes = a.routes || [];

            const routesHtml =
              routes.length > 0
                ? `<div class="alert-card__routes">
                    <span class="alert-card__routes-label">${escapeHtml(t(lang, 'alerts.affectedRoutes'))}:</span>
                    ${routes
                      .map((r) => {
                        const bg = /^[0-9a-fA-F]{6}$/.test(String(r.routeColor || '')) ? `#${r.routeColor}` : '#0E4D44';
                        const fg = contrastTextForHex(bg);
                        return `<a class="route-pill tabular-nums" style="background:${escapeHtml(bg)};color:${escapeHtml(fg)}" href="${escapeHtml(r.routeUrl)}">${escapeHtml(r.shortName)}</a>`;
                      })
                      .join('')}
                  </div>`
                : a.corridor
                  ? `<div class="alert-card__routes">
                      <a class="chip alert-corridor-chip" href="${escapeHtml(a.corridor.url)}">${escapeHtml(t(lang, 'alerts.viewCorridorRoutes', { corridor: a.corridor.title }))}</a>
                    </div>`
                  : '';

            const primaryActionsHtml = [];
            if (routes.length > 0 && routes.length <= 2) {
              for (const r of routes) {
                primaryActionsHtml.push(
                  `<a class="btn btn--primary btn--sm" href="${escapeHtml(r.routeUrl)}">${escapeHtml(t(lang, 'alerts.openRouteTimetable', { route: r.shortName }))}</a>`,
                );
              }
            }
            if (a.hasMapGeometry) {
              const mapLabel = a.hasBeforeAfterDiff
                ? t(lang, 'alerts.compareBeforeAfterMap')
                : t(lang, 'alerts.openRouteMap');
              primaryActionsHtml.push(
                `<button type="button" class="btn btn--secondary btn--sm js-open-alert-map" data-alert-slug="${escapeHtml(a.slug)}">${escapeHtml(mapLabel)}</button>`,
              );
            } else if (routes[0]) {
              primaryActionsHtml.push(
                `<a class="btn btn--secondary btn--sm" href="${escapeHtml(routes[0].mapUrl)}">${escapeHtml(t(lang, 'alerts.openRouteMap'))}</a>`,
              );
            }
            if (a.sourceUrl) {
              primaryActionsHtml.push(
                `<a class="alert-source-link" href="${escapeHtml(a.sourceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t(lang, 'alerts.originalSourceLink'))} <span aria-hidden="true">↗</span></a>`,
              );
            }

            const diffHtml = renderAlertChangesHtml(lang, a.changes, { limit: 4 });
            const portalBridgeHtml = renderAlertPortalBridge(lang, a);

            return `<article id="alert-${escapeHtml(a.slug)}" class="card alert-card alert-card--${escapeHtml(sevKey)}">
              <div class="alert-card__meta">
                <span class="badge badge--${escapeHtml(sevKey)}">${escapeHtml(t(lang, `alerts.severities.${sevKey}`))}</span>
                ${a.is_active ? `<span class="badge badge--direct">${escapeHtml(t(lang, 'alerts.activeBadge'))}</span>` : ''}
                ${
                  a.effective_from
                    ? `<span class="badge badge--effective tabular-nums">${escapeHtml(t(lang, 'alerts.effectiveFrom'))}: ${escapeHtml(a.effective_from)}</span>`
                    : ''
                }
                <time class="tabular-nums" datetime="${escapeHtml(a.published_at)}">${escapeHtml(t(lang, 'alerts.publishedAt'))}: ${escapeHtml(String(a.published_at || '').slice(0, 10))}</time>
              </div>
              <h2>${escapeHtml(a.title)}</h2>
              <p>${escapeHtml(a.summary)}</p>
              ${diffHtml}
              ${routesHtml}
              ${
                a.effective_until
                  ? `<p class="muted-note tabular-nums">${escapeHtml(t(lang, 'alerts.effectiveUntil'))}: ${escapeHtml(a.effective_until)}</p>`
                  : ''
              }
              ${
                primaryActionsHtml.length > 0
                  ? `<div class="alert-card__actions">${primaryActionsHtml.join('')}</div>`
                  : ''
              }
              ${
                bodySafe || portalBridgeHtml
                  ? `<details class="alert-card__body">
                      <summary>${escapeHtml(t(lang, 'alerts.readFullNotice'))}</summary>
                      ${bodySafe ? `<div class="rich-html">${bodySafe}</div>` : ''}
                      ${portalBridgeHtml}
                    </details>`
                  : ''
              }
            </article>`;
          })
          .join('')
      : `<div class="card empty-state"><p>${escapeHtml(t(lang, 'alerts.noActiveAlerts'))}</p></div>`;

  return `<div class="container">
    <header class="page-head">
      <div>
        <h1>${escapeHtml(t(lang, 'alerts.title'))}</h1>
        <p class="page-head__sub">${escapeHtml(t(lang, 'alerts.subtitle'))}</p>
      </div>
      <div class="page-head__badges">
        <span class="badge badge--direct">${escapeHtml(t(lang, 'alerts.popupFreeBadge'))}</span>
        <span class="badge">${escapeHtml(t(lang, 'alerts.activeCount', { count: activeCount }))}</span>
      </div>
    </header>

    <section id="planner-map-shell" class="card map-shell alert-map-shell" hidden>
      <div class="map-shell__bar">
        <strong id="alert-map-title">${escapeHtml(t(lang, 'alerts.openRouteMap'))}</strong>
        <div class="map-shell__actions">
          <a id="alert-map-route-link" class="btn btn--primary btn--sm" href="#" hidden>${escapeHtml(t(lang, 'alerts.openRouteTimetable', { route: '' }).trim())}</a>
          ${renderExpandMapButton(t(lang, 'planner.mapExpand'))}
          <button type="button" id="hide-map-btn" class="btn btn--ghost btn--sm">${escapeHtml(t(lang, 'planner.mapToggleHide'))}</button>
        </div>
      </div>
      ${renderMapCompareToolbar(lang)}
      <div id="planner-map" class="map-canvas" role="region" aria-label="${escapeHtml(t(lang, 'alerts.openRouteMap'))}"></div>
    </section>

    <form class="filter-bar" action="/${escapeHtml(lang)}/alerts" method="get">
      ${severity !== 'all' ? `<input type="hidden" name="severity" value="${escapeHtml(severity)}">` : ''}
      <label class="sr-only" for="alerts-q">${escapeHtml(t(lang, 'routes.searchPlaceholder'))}</label>
      <input id="alerts-q" class="input" type="search" name="q" value="${escapeHtml(q)}" placeholder="${escapeHtml(t(lang, 'routes.searchPlaceholder'))}">
      <label class="checkbox-pill">
        <input type="checkbox" name="active" value="1"${activeOnly ? ' checked' : ''}>
        <span>${escapeHtml(t(lang, 'alerts.activeOnlyFilter', { count: activeCount }))}</span>
      </label>
      <button type="submit" class="btn btn--primary">${escapeHtml(t(lang, 'planner.searchBtn'))}</button>
    </form>

    <div class="chip-bar" role="navigation" aria-label="${escapeHtml(t(lang, 'alerts.title'))}">
      ${filterChips}
    </div>

    <section class="section stack">
      ${cardsHtml}
    </section>
  </div>`;
}
