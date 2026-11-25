import { t } from '../i18n/index.js';
import { cleanLegacyWpText, escapeHtml, parseJsonSafe, pickTranslatedRecord, sanitizeRichHtml } from './helpers.js';

const SEVERITIES = ['all', 'disruption', 'schedule_change', 'fare', 'info'];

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
          .map((a) => {
            const tr = pickTranslatedRecord(a, lang);
            const summaryClean = cleanLegacyWpText(tr.summary);
            const routes = parseJsonSafe(a.affected_routes_json, []);
            const bodySafe = sanitizeRichHtml(tr.bodyHtml);
            const sevKey = a.severity || 'info';
            return `<article id="alert-${escapeHtml(a.slug)}" class="card alert-card alert-card--${escapeHtml(sevKey)}">
              <div class="alert-card__meta">
                <span class="badge badge--${escapeHtml(sevKey)}">${escapeHtml(t(lang, `alerts.severities.${sevKey}`))}</span>
                ${a.is_active ? `<span class="badge badge--direct">${escapeHtml(t(lang, 'alerts.activeBadge'))}</span>` : ''}
                <time class="tabular-nums" datetime="${escapeHtml(a.published_at)}">${escapeHtml(String(a.published_at || '').slice(0, 10))}</time>
              </div>
              <h2>${escapeHtml(tr.title)}</h2>
              <p>${escapeHtml(summaryClean)}</p>
              ${
                Array.isArray(routes) && routes.length > 0
                  ? `<div class="alert-card__routes">
                      <span>${escapeHtml(t(lang, 'alerts.affectedRoutes'))}:</span>
                      ${routes
                        .map(
                          (rn) =>
                            `<a class="route-pill" href="/${escapeHtml(lang)}/route/${encodeURIComponent(String(rn))}">${escapeHtml(String(rn))}</a>`,
                        )
                        .join('')}
                    </div>`
                  : ''
              }
              ${
                a.effective_from || a.effective_until
                  ? `<p class="muted-note tabular-nums">
                      ${a.effective_from ? `${escapeHtml(t(lang, 'alerts.effectiveFrom'))}: ${escapeHtml(a.effective_from)}` : ''}
                      ${a.effective_until ? ` · ${escapeHtml(t(lang, 'alerts.effectiveUntil'))}: ${escapeHtml(a.effective_until)}` : ''}
                    </p>`
                  : ''
              }
              ${
                bodySafe
                  ? `<details class="alert-card__body">
                      <summary>${escapeHtml(t(lang, 'alerts.readFullNotice'))}</summary>
                      <div class="rich-html">${bodySafe}</div>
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
