import { t } from '../i18n/index.js';
import {
  cleanLegacyWpText,
  contrastTextForHex,
  escapeHtml,
  formatCleanSummary,
  pickCorridorTitle,
  pickTranslatedRecord,
  renderAlertChangesHtml,
  renderExpandMapButton,
  renderMapCompareToolbar,
} from './helpers.js';
import { renderArrowRightSvg, renderExternalArrowSvg } from './illustrations.js';
import { JUDU_SCHEMA_URL } from './planner.js';
import { generateQrSvg } from './qr.js';

export function renderRoutesListPage({ lang, corridors = [], routes = [], activeCorridor = '', q = '' }) {
  const corridorCards = corridors
    .map((c) => {
      const isSelected = activeCorridor === c.slug;
      let nums = [];
      try {
        nums = JSON.parse(c.route_numbers_json || '[]');
      } catch {
        nums = [];
      }
      const href = isSelected
        ? `/${escapeHtml(lang)}/routes`
        : `/${escapeHtml(lang)}/routes?corridor=${encodeURIComponent(c.slug)}`;
      return `<a class="card corridor-card${isSelected ? ' is-selected' : ''}" href="${href}"${isSelected ? ' aria-current="true"' : ''}>
        <h3>${escapeHtml(pickCorridorTitle(c, lang))}</h3>
        <p class="corridor-card__nums tabular-nums">${escapeHtml(nums.join(', '))}</p>
      </a>`;
    })
    .join('');

  const routeRows = routes
    .map((r) => {
      const bg = /^[0-9a-fA-F]{6}$/.test(String(r.route_color || '')) ? `#${r.route_color}` : '#0E4D44';
      const fg = contrastTextForHex(bg);
      return `<a class="card route-row js-route-row" href="/${escapeHtml(lang)}/route/${encodeURIComponent(r.route_id)}" data-search="${escapeHtml(`${r.route_short_name} ${r.route_long_name}`.toLowerCase())}">
        <span class="route-pill route-pill--lg tabular-nums" style="background:${escapeHtml(bg)};color:${escapeHtml(fg)}">${escapeHtml(r.route_short_name)}</span>
        <span class="route-row__name">${escapeHtml(r.route_long_name)}</span>
        <span class="route-row__chevron" aria-hidden="true">${renderArrowRightSvg()}</span>
      </a>`;
    })
    .join('');

  return `<div class="container">
    <header class="page-head">
      <h1>${escapeHtml(t(lang, 'routes.title'))}</h1>
      <p class="page-head__sub">${escapeHtml(t(lang, 'routes.subtitle'))}</p>
    </header>

    <form class="filter-bar" action="/${escapeHtml(lang)}/routes" method="get">
      ${activeCorridor ? `<input type="hidden" name="corridor" value="${escapeHtml(activeCorridor)}">` : ''}
      <label class="sr-only" for="routes-search">${escapeHtml(t(lang, 'routes.searchPlaceholder'))}</label>
      <input id="routes-search" class="input js-route-filter" type="search" name="q" value="${escapeHtml(q)}" placeholder="${escapeHtml(t(lang, 'routes.searchPlaceholder'))}">
      <button type="submit" class="btn btn--primary">${escapeHtml(t(lang, 'planner.searchBtn'))}</button>
      ${activeCorridor || q ? `<a class="btn btn--ghost" href="/${escapeHtml(lang)}/routes">${escapeHtml(t(lang, 'planner.clearBtn'))}</a>` : ''}
    </form>

    <section class="section">
      <h2>${escapeHtml(t(lang, 'routes.corridorsHeading'))}</h2>
      <div class="corridor-grid">${corridorCards}</div>
    </section>

    <section class="section">
      <div class="section-head">
        <h2>${escapeHtml(t(lang, 'routes.allRoutesHeading'))}</h2>
        <span class="tabular-nums" id="routes-count-label">${escapeHtml(routes.length)}</span>
      </div>
      <div class="routes-grid" id="routes-grid">
        ${routeRows || `<p class="card empty-state">${escapeHtml(t(lang, 'routes.routeNotFound'))}</p>`}
      </div>
    </section>

    <section class="section">
      <div class="card judu-routes-callout">
        <p class="muted-note">${escapeHtml(t(lang, 'planner.juduGuidanceHint'))}</p>
        <a class="btn btn--secondary" href="${escapeHtml(JUDU_SCHEMA_URL)}" target="_blank" rel="noopener noreferrer">
          <span>${escapeHtml(t(lang, 'planner.juduSchemaLink'))}</span>${renderExternalArrowSvg()}
        </a>
      </div>
    </section>
  </div>`;
}

export function renderRouteDetailPage({
  lang,
  route,
  corridor = null,
  directions = [],
  legacyCharts = [],
  announcements = [],
  changeComparison = null,
}) {
  if (!route) {
    return `<div class="container"><div class="card empty-state"><h1>${escapeHtml(t(lang, 'routes.routeNotFound'))}</h1><a class="btn btn--primary" href="/${escapeHtml(lang)}/routes">${escapeHtml(t(lang, 'common.back'))}</a></div></div>`;
  }

  const bg = /^[0-9a-fA-F]{6}$/.test(String(route.route_color || '')) ? `#${route.route_color}` : '#0E4D44';
  const fg = contrastTextForHex(bg);
  const hasCompareDiff = Boolean(changeComparison?.hasBeforeAfterDiff);

  const annHtml =
    announcements.length > 0
      ? `<section class="section">
          <h2>${escapeHtml(t(lang, 'alerts.title'))}</h2>
          <div class="stack">
            ${announcements
              .map((a) => {
                const tr = pickTranslatedRecord(a, lang);
                const cleanTitle = a.title || cleanLegacyWpText(tr.title || a.title_lt);
                const cleanSummary = a.summary || formatCleanSummary(cleanLegacyWpText(tr.summary || a.summary_lt), cleanTitle, 240);
                const sourceUrl = a.sourceUrl || (/^https?:\/\//i.test(String(a.source_url || '')) ? String(a.source_url).trim() : '');
                const cardHasDiff = Boolean(a.hasBeforeAfterDiff || hasCompareDiff);
                const diffHtml = renderAlertChangesHtml(lang, a.changes || [], { limit: 4 });
                return `<article class="card alert-card alert-card--${escapeHtml(a.severity || 'info')}">
                  <div class="alert-card__meta">
                    <span class="badge badge--${escapeHtml(a.severity || 'info')}">${escapeHtml(t(lang, `alerts.severities.${a.severity || 'info'}`))}</span>
                    ${
                      a.effective_from
                        ? `<span class="badge badge--effective tabular-nums">${escapeHtml(t(lang, 'alerts.effectiveFrom'))}: ${escapeHtml(a.effective_from)}</span>`
                        : ''
                    }
                  </div>
                  <h3>${escapeHtml(cleanTitle)}</h3>
                  <p>${escapeHtml(cleanSummary)}</p>
                  ${diffHtml}
                  <div class="alert-card__actions">
                    <button type="button" class="btn btn--secondary btn--sm js-route-compare-map" data-compare="${cardHasDiff ? '1' : '0'}">${escapeHtml(cardHasDiff ? t(lang, 'alerts.compareBeforeAfterMap') : t(lang, 'alerts.openRouteMap'))}</button>
                    <a class="btn btn--ghost btn--sm" href="/${escapeHtml(lang)}/alerts#alert-${escapeHtml(a.slug)}">${escapeHtml(t(lang, 'alerts.fullNoticeLink'))}</a>
                    ${
                      sourceUrl
                        ? `<a class="alert-source-link" href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t(lang, 'alerts.originalSourceLink'))} <span aria-hidden="true">↗</span></a>`
                        : ''
                    }
                  </div>
                </article>`;
              })
              .join('')}
          </div>
        </section>`
      : '';

  const directionsHtml = directions
    .map((dir) => {
      const dirTitle =
        Number(dir.directionId) === 1
          ? t(lang, 'routes.directionInbound')
          : t(lang, 'routes.directionOutbound');
      const stopsHtml = dir.stops
        .map(
          (s, idx) => `<li class="stop-seq__item">
            <span class="stop-seq__num tabular-nums">${idx + 1}</span>
            <a class="stop-seq__link" href="/${escapeHtml(lang)}/stop/${encodeURIComponent(s.stop_id)}">${escapeHtml(s.stop_name)}</a>
          </li>`,
        )
        .join('');
      return `<article class="card direction-card">
        <h3>${escapeHtml(dirTitle)}${dir.headsign ? ` — ${escapeHtml(dir.headsign)}` : ''}</h3>
        <p class="muted-note">${escapeHtml(t(lang, 'routes.stopsCount', { count: dir.stops.length }))}</p>
        <ol class="stop-seq">${stopsHtml}</ol>
      </article>`;
    })
    .join('');

  const legacyHtml =
    legacyCharts.length > 0
      ? `<section class="section">
          <h2>${escapeHtml(t(lang, 'routes.timetableArchiveLink'))}</h2>
          <p class="muted-note">${escapeHtml(t(lang, 'routes.legacyPngNotice'))}</p>
          <ul class="legacy-list">
            ${legacyCharts
              .map(
                (c) => `<li><a href="${escapeHtml(c.image_url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.stop_label)}${c.effective_hint ? ` (${escapeHtml(c.effective_hint)})` : ''}</a></li>`,
              )
              .join('')}
          </ul>
        </section>`
      : '';

  return `<div class="container">
    <nav class="breadcrumb" aria-label="${escapeHtml(t(lang, 'nav.breadcrumbAria'))}">
      <a href="/${escapeHtml(lang)}/routes">${escapeHtml(t(lang, 'nav.routes'))}</a>
      ${corridor ? ` / <a href="/${escapeHtml(lang)}/routes?corridor=${encodeURIComponent(corridor.slug)}">${escapeHtml(pickCorridorTitle(corridor, lang))}</a>` : ''}
      / <span aria-current="page">${escapeHtml(route.route_short_name)}</span>
    </nav>

    <header class="page-head route-detail-head">
      <span class="route-pill route-pill--xl tabular-nums" style="background:${escapeHtml(bg)};color:${escapeHtml(fg)}">${escapeHtml(route.route_short_name)}</span>
      <div>
        <h1>${escapeHtml(route.route_long_name)}</h1>
        ${route.agency_id === 'judu_vilnius'
          ? `<p class="page-head__sub"><span class="badge badge--city-connector">${escapeHtml(t(lang, 'planner.cityConnectorBadge'))}</span></p><p class="fare-note">${escapeHtml(t(lang, 'planner.citySeparateTicketNote'))}</p>`
          : corridor
            ? `<p class="page-head__sub">${escapeHtml(pickCorridorTitle(corridor, lang))}</p>`
            : ''}
      </div>
      <button type="button" id="toggle-map-btn" class="btn btn--secondary" aria-expanded="false" aria-controls="planner-map-shell">
        ${escapeHtml(t(lang, 'routes.viewOnMap'))}
      </button>
    </header>

    <div id="route-map"></div>
    <section id="planner-map-shell" class="card map-shell" hidden>
      <div class="map-shell__bar">
        <strong>${escapeHtml(t(lang, 'planner.mapAttributionNote'))}</strong>
        <div class="map-shell__actions">
          ${renderExpandMapButton(t(lang, 'planner.mapExpand'))}
          <button type="button" id="hide-map-btn" class="btn btn--ghost btn--sm">${escapeHtml(t(lang, 'planner.mapToggleHide'))}</button>
        </div>
      </div>
      ${renderMapCompareToolbar(lang, { hasDiff: hasCompareDiff, pendingStopNames: changeComparison?.pendingStopNames || [] })}
      <div id="planner-map" class="map-canvas" role="region" aria-label="Route map"></div>
    </section>

    ${annHtml}

    <section class="section">
      <div class="directions-grid">${directionsHtml}</div>
    </section>

    ${legacyHtml}
  </div>`;
}

export function renderStopDetailPage({
  lang,
  stop,
  siblings = [],
  nearbyStops = [],
  dateStr,
  requestedDate = dateStr,
  fallbackApplied = false,
  fallbackDaysAhead = 0,
  groupedDepartures = [],
  overrides = [],
  legacyCharts = [],
  baseUrl = 'https://vrap.mpro.site',
}) {
  if (!stop) {
    return `<div class="container"><div class="card empty-state"><h1>${escapeHtml(t(lang, 'routes.stopNotFound'))}</h1><a class="btn btn--primary" href="/${escapeHtml(lang)}/routes">${escapeHtml(t(lang, 'common.back'))}</a></div></div>`;
  }

  const origin = String(baseUrl || 'https://vrap.mpro.site').replace(/\/+$/, '');
  const canonicalStopUrl = `${origin}/${lang}/stop/${encodeURIComponent(stop.stop_id)}`;
  const osmHref = `https://www.openstreetmap.org/?mlat=${encodeURIComponent(stop.stop_lat.toFixed(6))}&mlon=${encodeURIComponent(stop.stop_lon.toFixed(6))}#map=17/${encodeURIComponent(stop.stop_lat.toFixed(5))}/${encodeURIComponent(stop.stop_lon.toFixed(5))}`;
  const qrSvg = generateQrSvg(canonicalStopUrl, {
    label: `${t(lang, 'routes.qrPosterHeading')}: ${stop.stop_name}`,
    size: 200,
  });

  const platformList =
    nearbyStops.length > 0
      ? nearbyStops
      : siblings.map((s) => ({
          ...s,
          distanceM: 0,
          isCurrent: s.stop_id === stop.stop_id,
          isSameName: true,
          routes: stop.routes || [],
          directionSummary: s.stop_id === stop.stop_id ? stop.directionSummary || '' : '',
        }));

  const nearbyStopsHtml =
    platformList.length > 1
      ? `<section class="section">
          <div class="section-head">
            <h2>${escapeHtml(t(lang, 'routes.nearbyStopsHeading'))}</h2>
            <span class="tabular-nums">${escapeHtml(platformList.length)}</span>
          </div>
          <p class="muted-note">${escapeHtml(t(lang, 'routes.nearbyStopsHint'))}</p>
          <div class="card table-scroll" tabindex="0" role="region" aria-label="${escapeHtml(t(lang, 'routes.nearbyStopsHeading'))}">
            <table class="data-table nearby-stops-table">
              <thead>
                <tr>
                  <th>${escapeHtml(t(lang, 'routes.colStop'))}</th>
                  <th>${escapeHtml(t(lang, 'routes.colDirection'))}</th>
                  <th>${escapeHtml(t(lang, 'routes.colRoutes'))}</th>
                  <th>${escapeHtml(t(lang, 'routes.colNextDepartures'))}</th>
                  <th>${escapeHtml(t(lang, 'routes.colDistance'))}</th>
                </tr>
              </thead>
              <tbody>
                ${platformList
                  .map((s) => {
                    const routePills =
                      Array.isArray(s.routes) && s.routes.length > 0
                        ? `<div class="nearby-routes">${s.routes
                            .map((r) => `<span class="route-pill route-pill--sm">${escapeHtml(r)}</span>`)
                            .join('')}</div>`
                        : '<span class="muted-note">—</span>';
                    const nextDepPills =
                      Array.isArray(s.nextDepartures) && s.nextDepartures.length > 0
                        ? `<div class="nearby-dep-list">${s.nextDepartures
                            .map((d) => {
                              const bg = /^[0-9a-fA-F]{6}$/.test(String(d.routeColor || '')) ? `#${d.routeColor}` : '#0E4D44';
                              const fg = contrastTextForHex(bg);
                              return `<span class="nearby-dep-pill">
                                <span class="route-pill route-pill--sm" style="background:${escapeHtml(bg)};color:${escapeHtml(fg)}">${escapeHtml(d.routeShortName)}</span>
                                <span class="tabular-nums">${escapeHtml(d.departureHm)}</span>
                              </span>`;
                            })
                            .join('')}</div>`
                        : '<span class="muted-note">—</span>';
                    const stopHref = `/${escapeHtml(lang)}/stop/${encodeURIComponent(s.stop_id)}`;
                    const planFromHref = `/${escapeHtml(lang)}/?fromId=${encodeURIComponent(`stop:${s.stop_id}`)}&from=${encodeURIComponent(s.stop_name)}`;
                    const focusBtn =
                      Number.isFinite(Number(s.stop_lat)) && Number.isFinite(Number(s.stop_lon))
                        ? `<button type="button" class="focus-stop-btn js-focus-stop-map" data-stop-id="${escapeHtml(s.stop_id)}" data-stop-name="${escapeHtml(s.stop_name)}" data-lat="${escapeHtml(s.stop_lat)}" data-lon="${escapeHtml(s.stop_lon)}">⌖ ${escapeHtml(t(lang, 'routes.locateOnMap'))}</button>`
                        : '';
                    return `<tr class="${s.isCurrent ? 'is-current' : ''}">
                      <td>
                        <div class="nearby-stop-name">
                          <a href="${stopHref}"${s.isCurrent ? ' aria-current="page"' : ''}><strong>${escapeHtml(s.stop_name)}</strong></a>
                          ${s.isCurrent ? `<span class="badge badge--direct">${escapeHtml(t(lang, 'routes.currentStopBadge'))}</span>` : ''}
                        </div>
                      </td>
                      <td>${escapeHtml(s.directionSummary || '—')}</td>
                      <td>${routePills}</td>
                      <td>${nextDepPills}</td>
                      <td class="tabular-nums">
                        <div class="nearby-dist-cell">
                          <span>${escapeHtml(s.distanceM ?? 0)} m</span>
                          ${focusBtn}
                          <a class="nearby-plan-link" href="${planFromHref}">${escapeHtml(t(lang, 'nav.plan'))}</a>
                        </div>
                      </td>
                    </tr>`;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>
        </section>`
      : '';

  const stopFallbackVars = {
    date: dateStr || '',
    requestedDate: requestedDate || dateStr || '',
  };
  const stopIsTomorrow = Number(fallbackDaysAhead) === 1;
  const stopFallbackHtml =
    fallbackApplied && groupedDepartures.length > 0
      ? `<div class="card fallback-date-banner" role="status">
          <div class="fallback-date-banner__head">
            <span class="fallback-date-banner__badge">${escapeHtml(t(lang, stopIsTomorrow ? 'routes.nextDayStopTomorrowTitle' : 'routes.nextDayStopFutureTitle', stopFallbackVars))}</span>
          </div>
          <p class="fallback-date-banner__body">${escapeHtml(t(lang, stopIsTomorrow ? 'routes.nextDayStopTomorrowBody' : 'routes.nextDayStopFutureBody', stopFallbackVars))}</p>
        </div>`
      : '';

  const departuresHtml =
    groupedDepartures.length > 0
      ? `<div class="card table-scroll" tabindex="0" role="region" aria-label="${escapeHtml(t(lang, 'routes.colDepartures'))}">
          <table class="data-table departures-table">
            <thead>
              <tr>
                <th>${escapeHtml(t(lang, 'routes.colRoutes'))}</th>
                <th>${escapeHtml(t(lang, 'routes.colDirection'))}</th>
                <th>${escapeHtml(t(lang, 'routes.colDepartures'))}</th>
              </tr>
            </thead>
            <tbody>
              ${groupedDepartures
                .map((g) => {
                  const bg = /^[0-9a-fA-F]{6}$/.test(String(g.routeColor || '')) ? `#${g.routeColor}` : '#0E4D44';
                  const fg = contrastTextForHex(bg);
                  const times = g.departures
                    .map((d) => `<span class="dep-time tabular-nums">${escapeHtml(d.departureHm)}</span>`)
                    .join('');
                  return `<tr>
                    <td><a class="route-pill" style="background:${escapeHtml(bg)};color:${escapeHtml(fg)}" href="/${escapeHtml(lang)}/route/${encodeURIComponent(g.routeId)}">${escapeHtml(g.routeShortName)}</a></td>
                    <td><strong>${escapeHtml(g.headsign || g.routeLongName)}</strong></td>
                    <td><div class="dep-times">${times}</div></td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>`
      : `<p class="card empty-state">${escapeHtml(t(lang, 'routes.noDeparturesToday'))}</p>`;

  const overridesHtml =
    overrides.length > 0
      ? `<div class="stack">
          ${overrides
            .map(
              (o) => `<div class="inline-alert-chip inline-alert-chip--schedule_change">
                <strong>${escapeHtml(o.route_short_name)}</strong>: ${escapeHtml(t(lang, 'routes.overrideNotice'))} — ${escapeHtml(o.note_lt)}
              </div>`,
            )
            .join('')}
        </div>`
      : '';

  const legacyHtml =
    legacyCharts.length > 0
      ? `<section class="section">
          <h2>${escapeHtml(t(lang, 'routes.timetableArchiveLink'))}</h2>
          <p class="muted-note">${escapeHtml(t(lang, 'routes.legacyPngNotice'))}</p>
          <ul class="legacy-list">
            ${legacyCharts
              .map(
                (c) => `<li><a href="${escapeHtml(c.image_url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.stop_label)}${c.route_hint ? ` · ${escapeHtml(c.route_hint)}` : ''}</a></li>`,
              )
              .join('')}
          </ul>
        </section>`
      : '';

  const subtitleParts = [];
  if (stop.directionSummary) subtitleParts.push(stop.directionSummary);
  if (Array.isArray(stop.routes) && stop.routes.length > 0) {
    subtitleParts.push(`${t(lang, 'routes.colRoutes')}: ${stop.routes.join(', ')}`);
  }
  if (stop.wheelchair_boarding === 1) subtitleParts.push(t(lang, 'planner.wheelchairAccessible'));

  const planFromStopUrl = `/${escapeHtml(lang)}/?fromId=${encodeURIComponent(`stop:${stop.stop_id}`)}&from=${encodeURIComponent(stop.stop_name)}`;
  const planToStopUrl = `/${escapeHtml(lang)}/?toId=${encodeURIComponent(`stop:${stop.stop_id}`)}&to=${encodeURIComponent(stop.stop_name)}`;

  return `<div class="container">
    <nav class="breadcrumb" aria-label="${escapeHtml(t(lang, 'nav.breadcrumbAria'))}">
      <a href="/${escapeHtml(lang)}/routes">${escapeHtml(t(lang, 'nav.routes'))}</a> /
      <span aria-current="page">${escapeHtml(stop.stop_name)}</span>
    </nav>

    <header class="page-head">
      <div>
        <h1>${escapeHtml(stop.stop_name)}</h1>
        ${subtitleParts.length > 0 ? `<p class="page-head__sub">${escapeHtml(subtitleParts.join(' · '))}</p>` : ''}
      </div>
      <div class="stop-head-actions">
        <a class="btn btn--primary" href="${planFromStopUrl}">${escapeHtml(t(lang, 'routes.planFromHere'))}</a>
        <a class="btn btn--secondary" href="${planToStopUrl}">${escapeHtml(t(lang, 'routes.planToHere'))}</a>
      </div>
    </header>

    <section id="planner-map-shell" class="card map-shell stop-map-panel">
      <div class="map-shell__bar">
        <strong>${escapeHtml(t(lang, 'routes.stopMapHeading'))}</strong>
        <div class="map-shell__actions">
          ${platformList.length > 1 ? `<button type="button" id="fit-nearby-btn" class="btn btn--ghost btn--sm">${escapeHtml(t(lang, 'routes.fitNearbyStops'))}</button>` : ''}
          <a class="btn btn--secondary btn--sm map-shell__ext-link" href="${escapeHtml(osmHref)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t(lang, 'routes.openExternalMap'))}</a>
          ${renderExpandMapButton(t(lang, 'planner.mapExpand'))}
        </div>
      </div>
      <div id="planner-map" class="map-canvas" role="region" aria-label="${escapeHtml(t(lang, 'routes.stopMapHeading'))}"></div>
      <div class="map-legend">
        <span class="map-legend__item"><span class="map-legend__dot map-legend__dot--current" aria-hidden="true"></span>${escapeHtml(t(lang, 'routes.legendCurrent'))}</span>
        <span class="map-legend__item"><span class="map-legend__dot map-legend__dot--same" aria-hidden="true"></span>${escapeHtml(t(lang, 'routes.legendSameName'))}</span>
        <span class="map-legend__item"><span class="map-legend__dot map-legend__dot--nearby" aria-hidden="true"></span>${escapeHtml(t(lang, 'routes.legendNearby'))}</span>
        <span class="map-legend__item"><span class="map-legend__arrow" aria-hidden="true">➤</span>${escapeHtml(t(lang, 'planner.mapLegendDirection'))}</span>
      </div>
      <p class="muted-note map-shell__meta">${escapeHtml(t(lang, 'planner.mapAttributionNote'))} · <span class="tabular-nums">${escapeHtml(stop.stop_lat.toFixed(5))}, ${escapeHtml(stop.stop_lon.toFixed(5))}</span></p>
    </section>

    ${nearbyStopsHtml}

    <div class="stop-layout">
      <section class="stop-board">
        <div class="section-head">
          <h2>${escapeHtml(t(lang, 'routes.stopBoardHeading'))}</h2>
          <form class="date-inline" action="/${escapeHtml(lang)}/stop/${encodeURIComponent(stop.stop_id)}" method="get">
            <label class="sr-only" for="stop-date">${escapeHtml(t(lang, 'planner.dateLabel'))}</label>
            <input id="stop-date" class="input input--compact tabular-nums" type="date" name="date" value="${escapeHtml(dateStr)}">
            <button type="submit" class="btn btn--secondary btn--sm">${escapeHtml(t(lang, 'common.save'))}</button>
          </form>
        </div>
        ${stopFallbackHtml}
        ${overridesHtml}
        ${departuresHtml}
      </section>

      <details class="card qr-poster-collapse">
        <summary class="qr-poster-collapse__summary">${escapeHtml(t(lang, 'routes.qrPosterToggle'))}</summary>
        <div class="qr-poster">
          <h2>${escapeHtml(t(lang, 'routes.qrPosterHeading'))}</h2>
          <p class="muted-note">${escapeHtml(t(lang, 'routes.qrPosterNote'))}</p>
          <div class="qr-poster__svg">${qrSvg}</div>
          <div class="qr-poster__actions">
            <a class="btn btn--primary" href="/api/stops/${encodeURIComponent(stop.stop_id)}/qr.svg?lang=${encodeURIComponent(lang)}" download="vrap-stop-${escapeHtml(stop.stop_id)}.svg">${escapeHtml(t(lang, 'routes.downloadSvg'))}</a>
            <button type="button" class="btn btn--secondary js-copy-link" data-copy-url="${escapeHtml(canonicalStopUrl)}" data-copied-label="${escapeHtml(t(lang, 'routes.copiedConfirm'))}">${escapeHtml(t(lang, 'routes.copyStopLink'))}</button>
          </div>
          <p class="muted-note tabular-nums">GTFS ID: ${escapeHtml(stop.stop_id)}</p>
        </div>
      </details>
    </div>

    ${legacyHtml}
  </div>`;
}
