import { t } from '../i18n/index.js';
import { normalizeWalkRadiusM } from '../services/plannerEngine.js';
import { resolveTheme } from '../themes/registry.js';
import { contrastTextForHex, escapeHtml, formatEur, pickCorridorTitle, renderExpandMapButton } from './helpers.js';
import {
  renderArrowRightSvg,
  renderAssistantIconSvg,
  renderCloseSvg,
  renderExternalArrowSvg,
  renderMapPinSvg,
  renderSeasonIconSvg,
  renderSnowflakeSvg,
  renderSwapArrowsSvg,
  renderWalkSvg,
  renderWinterBusTrack,
} from './illustrations.js';

export const JUDU_SCHEMA_URL =
  'https://judu.lt/viesojo-transporto-keleiviams/marsrutu-tvarkarasciai/viesojo-transporto-schema/';

const QUICK_ROUTES = [
  { label: 'Nemenčinėlė → Vilnius', from: 'Nemenčinėlė', fromId: 'stop:53_V0109', to: 'Vilnius' },
  { label: 'Nemenčinė → Vilnius', from: 'Nemenčinė', fromId: '', to: 'Vilnius' },
  { label: 'Rudamina → Vilnius', from: 'Rudamina', fromId: '', to: 'Vilnius' },
  { label: 'Maišiagala → Vilnius', from: 'Maišiagala', fromId: '', to: 'Vilnius' },
  { label: 'Riešė → Vilnius', from: 'Riešė', fromId: '', to: 'Vilnius' },
];

/** Build visible FAQ pairs used both in HTML AnswerCapsule and FAQPage JSON-LD. */
export function buildPlannerFaq(lang, tariffRule = null) {
  const rate = tariffRule ? Number(tariffRule.rate_per_km_eur).toFixed(2) : '0.09';
  const minSub = tariffRule ? Number(tariffRule.min_suburban_eur).toFixed(2) : '1.00';
  const cityFlat = tariffRule ? Number(tariffRule.city_flat_eur).toFixed(2) : '1.00';
  const ensureQ = (s) => (/\?\s*$/.test(String(s || '')) ? String(s).trim() : `${String(s).trim()}?`);

  return [
    {
      q: t(lang, 'planner.faqOverviewQ'),
      a: t(lang, 'planner.faqOverviewA'),
    },
    {
      q: ensureQ(`${t(lang, 'planner.estimatedFare')} — ${t(lang, 'info.t3410Title')}`),
      a: `${rate} € / km (${t(lang, 'info.tariffHeaders.minSuburban')}: ${minSub} €, ${t(lang, 'info.tariffHeaders.cityFlat')}: ${cityFlat} €). ${t(lang, 'planner.halfFare')} / ${t(lang, 'planner.discount80')} / ${t(lang, 'planner.studentFare')}.`,
    },
    {
      q: ensureQ(t(lang, 'lostFound.title')),
      a: `${t(lang, 'lostFound.honestDriverNote')} ${t(lang, 'info.dispatchHeading')}: +370 5 237 1837 (${t(lang, 'info.dispatchHours')}). ${t(lang, 'info.officeHeading')}: +370 5 238 1047 (${t(lang, 'info.officeHours')}).`,
    },
    {
      q: t(lang, 'planner.faqAddrQ'),
      a: t(lang, 'planner.faqAddrA'),
    },
    {
      q: t(lang, 'planner.faqQrQ'),
      a: t(lang, 'planner.faqQrA'),
    },
    {
      q: t(lang, 'planner.faqAccessQ'),
      a: t(lang, 'planner.faqAccessA'),
    },
    {
      q: t(lang, 'planner.faqIndependentQ'),
      a: t(lang, 'planner.faqIndependentA'),
    },
    {
      q: t(lang, 'planner.faqPrivacyFreshnessQ'),
      a: t(lang, 'planner.faqPrivacyFreshnessA'),
    },
  ];
}

export function buildPlannerFaqSchema(lang, tariffRule = null) {
  const faqs = buildPlannerFaq(lang, tariffRule);
  return {
    '@type': 'FAQPage',
    mainEntity: faqs.map((item) => ({
      '@type': 'Question',
      name: item.q,
      acceptedAnswer: {
        '@type': 'Answer',
        text: item.a,
      },
    })),
  };
}

function renderItineraryCard(lang, itin, index) {
  const busLegs = itin.legs.filter((l) => l.mode === 'bus');
  const routeBadges = busLegs
    .map((l) => {
      const bg = /^[0-9a-fA-F]{6}$/.test(String(l.routeColor || '')) ? `#${l.routeColor}` : '#0E4D44';
      const fg = contrastTextForHex(bg);
      return `<span class="route-pill" style="background:${escapeHtml(bg)};color:${escapeHtml(fg)}">${escapeHtml(l.routeShortName)}</span>`;
    })
    .join('<span class="route-arrow" aria-hidden="true">→</span>');

  const transferBadge =
    itin.transfers === 0
      ? `<span class="badge badge--direct">${escapeHtml(t(lang, 'planner.directBadge'))}</span>`
      : `<span class="badge badge--transfer">${escapeHtml(t(lang, 'planner.transfersBadge', { count: itin.transfers }))}</span>`;
  const cityConnectorCardBadge = itin.includesCityConnector
    ? `<span class="badge badge--city-connector">${escapeHtml(t(lang, 'planner.cityConnectorBadge'))}</span>`
    : '';
  const nearbyBoardingBadge = itin.boardingStopMeta?.isNearbyAlternate
    ? `<span class="badge badge--nearby">${escapeHtml(
        t(lang, 'planner.nearbyBoardingBadge', {
          meters: itin.boardingStopMeta.distanceM ?? 0,
          minutes: itin.boardingStopMeta.walkMinutes ?? 0,
        }),
      )}</span>`
    : '';

  const inlineAlertsHtml =
    (itin.alerts && itin.alerts.length > 0) || (itin.overrides && itin.overrides.length > 0)
      ? `<div class="itinerary-alerts">
          ${(itin.alerts || [])
            .map(
              (a) =>
                `<a class="inline-alert-chip inline-alert-chip--${escapeHtml(a.severity || 'info')}" href="/${escapeHtml(lang)}/alerts#alert-${escapeHtml(a.slug)}">${escapeHtml(t(lang, 'planner.inlineAlertTitle'))}: ${escapeHtml((a.translations?.[lang]?.title) || a.titleLt)}</a>`,
            )
            .join('')}
          ${(itin.overrides || [])
            .map(
              (o) =>
                `<span class="inline-alert-chip inline-alert-chip--schedule_change">${escapeHtml(t(lang, 'routes.overrideNotice'))}: ${escapeHtml((o.noteTranslations?.[lang]) || o.noteLt)}</span>`,
            )
            .join('')}
        </div>`
      : '';

  const legsHtml = itin.legs
    .map((leg) => {
      if (leg.mode === 'walk') {
        const meters = Math.round((leg.distanceKm || 0) * 1000);
        return `<li class="leg-item leg-item--walk">
          <span class="leg-time tabular-nums">${escapeHtml(leg.departureHm)}–${escapeHtml(leg.arrivalHm)}</span>
          <span class="leg-desc">${escapeHtml(t(lang, 'planner.walkLeg', { minutes: leg.durationMin, meters }))}: ${escapeHtml(leg.fromName)} → ${escapeHtml(leg.toName)}</span>
        </li>`;
      }
      if (leg.mode === 'transfer') {
        const meters = Math.round((leg.distanceKm || 0) * 1000);
        const guidance =
          leg.fromName === leg.toName && Number(leg.distanceKm || 0) < 0.04
            ? t(lang, 'planner.transferSameStopGuidance', { from: leg.fromName, minutes: leg.durationMin })
            : t(lang, 'planner.transferGuidance', {
                from: leg.fromName,
                to: leg.toName,
                meters,
                minutes: leg.durationMin,
              });
        return `<li class="leg-item leg-item--transfer">
          <span class="leg-time tabular-nums">${escapeHtml(leg.departureHm)}–${escapeHtml(leg.arrivalHm)}</span>
          <span class="leg-desc">${escapeHtml(t(lang, 'planner.transferLabel'))}: ${escapeHtml(leg.fromName)} → ${escapeHtml(leg.toName)} (${escapeHtml(leg.durationMin)} ${escapeHtml(t(lang, 'planner.minsUnit'))})</span>
          <p class="leg-guidance">${escapeHtml(guidance)}</p>
        </li>`;
      }
      if (leg.mode === 'stopover') {
        return `<li class="leg-item leg-item--stopover">
          <span class="leg-time tabular-nums">${escapeHtml(leg.departureHm)}–${escapeHtml(leg.arrivalHm)}</span>
          <span class="leg-desc">${escapeHtml(t(lang, 'planner.stopoverAt', { stop: leg.placeName, minutes: leg.durationMin }))}</span>
        </li>`;
      }
      const bg = /^[0-9a-fA-F]{6}$/.test(String(leg.routeColor || '')) ? `#${leg.routeColor}` : '#0E4D44';
      const fg = contrastTextForHex(bg);
      const rideLabel =
        leg.vehicleKind === 'trolleybus'
          ? t(lang, 'planner.rideTrolleybusLeg', { route: leg.routeShortName })
          : t(lang, 'planner.rideLeg', { route: leg.routeShortName });
      const stopsCountLeg = Math.max(1, (Array.isArray(leg.stops) ? leg.stops.length : 2) - 1);
      const boardText = t(lang, 'planner.boardGuidance', {
        from: leg.fromName,
        headsign: leg.headsign || leg.toName,
        stops: stopsCountLeg,
        to: leg.toName,
      });
      const stopsDetails =
        Array.isArray(leg.stops) && leg.stops.length > 0
          ? `<details class="leg-stops">
              <summary>${escapeHtml(t(lang, 'planner.stopsCount', { count: leg.stops.length }))}</summary>
              <ol class="leg-stops__list">
                ${leg.stops
                  .map(
                    (s) =>
                      `<li><a href="/${escapeHtml(lang)}/stop/${encodeURIComponent(s.stopId)}">${escapeHtml(s.stopName)}</a> <span class="tabular-nums">${escapeHtml(s.departureHm)}</span></li>`,
                  )
                  .join('')}
              </ol>
            </details>`
          : '';
      const firstStop = Array.isArray(leg.stops) && leg.stops.length > 0 ? leg.stops[0] : null;
      const lastStop = Array.isArray(leg.stops) && leg.stops.length > 0 ? leg.stops[leg.stops.length - 1] : null;
      const boardFocusBtn =
        Number.isFinite(Number(firstStop?.lat)) && Number.isFinite(Number(firstStop?.lon))
          ? `<button type="button" class="focus-stop-btn js-focus-stop-map" data-itinerary-index="${index}" data-role="board" data-stop-id="${escapeHtml(leg.fromStopId)}" data-stop-name="${escapeHtml(leg.fromName)}" data-lat="${escapeHtml(firstStop.lat)}" data-lon="${escapeHtml(firstStop.lon)}" aria-label="${escapeHtml(t(lang, 'planner.locateStopBtn'))}: ${escapeHtml(leg.fromName)}" title="${escapeHtml(t(lang, 'planner.locateStopBtn'))}">⌖ ${escapeHtml(t(lang, 'routes.locateOnMap'))}</button>`
          : '';
      const alightFocusBtn =
        Number.isFinite(Number(lastStop?.lat)) && Number.isFinite(Number(lastStop?.lon))
          ? `<button type="button" class="focus-stop-btn js-focus-stop-map" data-itinerary-index="${index}" data-role="alight" data-stop-id="${escapeHtml(leg.toStopId)}" data-stop-name="${escapeHtml(leg.toName)}" data-lat="${escapeHtml(lastStop.lat)}" data-lon="${escapeHtml(lastStop.lon)}" aria-label="${escapeHtml(t(lang, 'planner.locateStopBtn'))}: ${escapeHtml(leg.toName)}" title="${escapeHtml(t(lang, 'planner.locateStopBtn'))}">⌖</button>`
          : '';
      return `<li class="leg-item leg-item--bus">
        <div class="leg-bus-head">
          <span class="leg-time tabular-nums">${escapeHtml(leg.departureHm)}–${escapeHtml(leg.arrivalHm)}</span>
          <a class="route-pill" style="background:${escapeHtml(bg)};color:${escapeHtml(fg)}" href="/${escapeHtml(lang)}/route/${encodeURIComponent(leg.routeId)}">${escapeHtml(rideLabel)}</a>
          ${leg.isCityConnector ? `<span class="badge badge--city-connector">${escapeHtml(t(lang, 'planner.cityConnectorBadge'))}</span>` : ''}
          <span class="leg-headsign">${escapeHtml(leg.headsign || leg.routeLongName)}</span>
        </div>
        <p class="leg-guidance">${escapeHtml(boardText)}</p>
        <div class="leg-endpoints">
          <span class="leg-endpoint-pair">
            <a href="/${escapeHtml(lang)}/stop/${encodeURIComponent(leg.fromStopId)}">${escapeHtml(leg.fromName)}</a>
            ${boardFocusBtn}
          </span>
          <span aria-hidden="true">→</span>
          <span class="leg-endpoint-pair">
            <a href="/${escapeHtml(lang)}/stop/${encodeURIComponent(leg.toStopId)}">${escapeHtml(leg.toName)}</a>
            ${alightFocusBtn}
          </span>
        </div>
        ${stopsDetails}
      </li>`;
    })
    .join('');

  const juduGuidanceHtml = itin.includesCityConnector
    ? `<div class="judu-guidance-box">
        <p class="judu-guidance-box__text">${escapeHtml(t(lang, 'planner.juduGuidanceHint'))}</p>
        <a class="judu-schema-link" href="${escapeHtml(JUDU_SCHEMA_URL)}" target="_blank" rel="noopener noreferrer">
          <span>${escapeHtml(t(lang, 'planner.juduSchemaLink'))}</span>${renderExternalArrowSvg()}
        </a>
      </div>`
    : '';

  const firstBus = busLegs[0] || itin.legs[0];
  const lastBus = busLegs[busLegs.length - 1] || itin.legs[itin.legs.length - 1];
  const stopsSummary = firstBus && lastBus ? `${firstBus.fromName} → ${lastBus.toName}` : '';
  const walkTag = itin.boardingStopMeta?.isNearbyAlternate
    ? `<span class="itinerary-card__walk-tag tabular-nums">${renderWalkSvg('ui-icon itinerary-card__walk-icon')}<span>${escapeHtml(itin.boardingStopMeta.distanceM ?? 0)} m (${escapeHtml(itin.boardingStopMeta.walkMinutes ?? 0)} ${escapeHtml(t(lang, 'planner.minsUnit'))})</span></span>`
    : '';
  const alertCount = (itin.alerts?.length || 0) + (itin.overrides?.length || 0);
  const mapBtnLabel = `${t(lang, 'routes.viewOnMap')}${stopsSummary ? `: ${stopsSummary}` : ''}`;
  const cardMapBtn = `<button type="button" class="btn itinerary-card__map-btn js-show-itinerary-map" data-itinerary-index="${index}" data-focus-board="1" aria-label="${escapeHtml(mapBtnLabel)}" title="${escapeHtml(mapBtnLabel)}">${renderMapPinSvg('itinerary-card__map-icon')}</button>`;

  return `<article class="card itinerary-card" data-itinerary-index="${index}">
    <header class="itinerary-card__scan-top">
      <div class="itinerary-card__times tabular-nums">
        <strong>${escapeHtml(itin.departureHm)}</strong>
        <span aria-hidden="true">→</span>
        <strong>${escapeHtml(itin.arrivalHm)}</strong>
        <span class="itinerary-card__duration">(${escapeHtml(itin.durationMin)} ${escapeHtml(t(lang, 'planner.minsUnit'))})</span>
      </div>
      <div class="itinerary-card__scan-meta">
        ${transferBadge}
        <span class="itinerary-card__price tabular-nums">${escapeHtml(formatEur(itin.fare?.full))}</span>
      </div>
    </header>

    <div class="itinerary-card__scan-route">
      <div class="itinerary-card__scan-main">
        <div class="itinerary-card__routes">${routeBadges}</div>
        ${stopsSummary ? `<span class="itinerary-card__stops-summary">${escapeHtml(stopsSummary)}</span>` : ''}
        ${walkTag}
        ${cityConnectorCardBadge}
      </div>
      ${cardMapBtn}
    </div>

    <details class="itinerary-details">
      <summary class="itinerary-details__summary">
        <span>${escapeHtml(t(lang, 'planner.detailsToggle'))}</span>
        ${alertCount > 0 ? `<span class="badge badge--transfer">${escapeHtml(t(lang, 'planner.alertsCompact', { count: alertCount }))}</span>` : `<span class="itinerary-card__dist tabular-nums">${escapeHtml(itin.distanceKm)} km</span>`}
      </summary>
      <div class="itinerary-details__body">
        ${inlineAlertsHtml}
        <ol class="leg-list">${legsHtml}</ol>
        ${juduGuidanceHtml}
        <footer class="itinerary-card__footer">
          <div class="fare-strip tabular-nums" aria-label="${escapeHtml(t(lang, 'planner.estimatedFare'))}">
            <span><strong>${escapeHtml(t(lang, 'planner.fullFare'))}:</strong> ${escapeHtml(formatEur(itin.fare?.full))}</span>
            <span>${escapeHtml(t(lang, 'planner.halfFare'))}: ${escapeHtml(formatEur(itin.fare?.discount50))}</span>
            <span>${escapeHtml(t(lang, 'planner.discount80'))}: ${escapeHtml(formatEur(itin.fare?.discount80))}</span>
            <span>${escapeHtml(t(lang, 'planner.studentFare'))}: ${escapeHtml(formatEur(itin.fare?.student))}</span>
            ${itin.includesCityConnector ? `<p class="fare-note">${escapeHtml(t(lang, 'planner.vrapFareOnlyNote'))}</p>` : ''}
          </div>
          <button type="button" class="btn btn--secondary btn--sm js-show-itinerary-map" data-itinerary-index="${index}">
            ${escapeHtml(t(lang, 'routes.viewOnMap'))}
          </button>
        </footer>
      </div>
    </details>
  </article>`;
}

export function renderPlannerPage({
  lang,
  query = {},
  now,
  planResult = null,
  resolvedFrom = null,
  resolvedTo = null,
  corridors = [],
  tariffRule = null,
  serviceMeta = {},
  theme = null,
}) {
  const activeTheme = theme || resolveTheme();
  const hasSnowEffect = Boolean(activeTheme?.effects?.snow);
  const fromVal = resolvedFrom?.label || planResult?.from?.label || query.from || '';
  const toVal = resolvedTo?.label || planResult?.to?.label || query.to || '';
  const fromIdVal = query.fromId || resolvedFrom?.id || planResult?.from?.id || (/^(?:stop|rc|hub):/.test(String(query.from || '')) ? query.from : '');
  const toIdVal = query.toId || resolvedTo?.id || planResult?.to?.id || (/^(?:stop|rc|hub):/.test(String(query.to || '')) ? query.to : '');
  const modeVal = query.mode === 'arrive_by' ? 'arrive_by' : 'depart_at';
  const dateVal = query.date || now.dateStr;
  const timeVal = query.timeHm || now.timeHm;
  const walkRadiusVal = normalizeWalkRadiusM(query.walkRadiusM ?? planResult?.walkRadiusM);
  const viaList = Array.isArray(query.via) ? query.via.slice(0, 3) : [];
  const faqs = buildPlannerFaq(lang, tariffRule);
  const hasItineraries = Boolean(planResult?.ok && Array.isArray(planResult.itineraries) && planResult.itineraries.length > 0);
  const nearbyStops = Array.isArray(planResult?.nearbyOriginStops) ? planResult.nearbyOriginStops : [];
  const nearbyDisplayM = walkRadiusVal === 0 ? 1000 : walkRadiusVal;
  const radiusLabelText = nearbyDisplayM >= 1000 ? `${nearbyDisplayM / 1000} km` : `${nearbyDisplayM} m`;

  const viaRowsHtml = viaList
    .map(
      (v, idx) => `<div class="via-row" data-via-index="${idx}">
        <div class="field-group field-group--grow">
          <label class="field-label" for="via-input-${idx}">${escapeHtml(t(lang, 'planner.viaLabel'))} ${idx + 1}</label>
          <div class="autocomplete-wrap">
            <input id="via-input-${idx}" class="input js-place-input" type="text" name="via" value="${escapeHtml(v.query || '')}" placeholder="${escapeHtml(t(lang, 'planner.fromPlaceholder'))}" autocomplete="off">
            <div class="autocomplete-list" role="listbox" hidden></div>
          </div>
        </div>
        <div class="field-group field-group--stopover">
          <label class="field-label" for="via-stopover-${idx}">${escapeHtml(t(lang, 'planner.stopoverLabel'))}</label>
          <select id="via-stopover-${idx}" class="input" name="viaStopover">
            ${[0, 15, 30, 60]
              .map(
                (m) =>
                  `<option value="${m}"${Number(v.stopoverMin) === m ? ' selected' : ''}>${m} ${escapeHtml(t(lang, 'planner.minsUnit'))}</option>`,
              )
              .join('')}
          </select>
        </div>
        <button type="button" class="btn btn--ghost btn--icon js-remove-via" aria-label="${escapeHtml(t(lang, 'planner.removeVia'))}">×</button>
      </div>`,
    )
    .join('');

  let resultsSectionHtml = '';
  if (planResult) {
    if (!planResult.ok || !planResult.itineraries || planResult.itineraries.length === 0) {
      resultsSectionHtml = `<section class="section" id="planner-results" aria-live="polite">
        <div class="card empty-state">
          <h2>${escapeHtml(t(lang, 'planner.noRoutesTitle'))}</h2>
          <p>${escapeHtml(t(lang, 'planner.noRoutesHint'))}</p>
        </div>
      </section>`;
    } else {
      const isFallback = Boolean(planResult.fallbackApplied);
      const isTomorrow = Number(planResult.fallbackDaysAhead) === 1;
      const fallbackVars = {
        date: planResult.date || '',
        requestedDate: planResult.requestedDate || '',
        requestedTime: planResult.requestedTimeHm || '',
      };
      const fallbackBannerHtml = isFallback
        ? `<div class="card fallback-date-banner" role="status">
          <div class="fallback-date-banner__head">
            <span class="fallback-date-banner__badge">${escapeHtml(t(lang, isTomorrow ? 'planner.nextDayTomorrowTitle' : 'planner.nextDayFutureTitle', fallbackVars))}</span>
          </div>
          <p class="fallback-date-banner__body">${escapeHtml(t(lang, isTomorrow ? 'planner.nextDayTomorrowBody' : 'planner.nextDayFutureBody', fallbackVars))}</p>
        </div>`
        : '';
      const datePrefix = isFallback && planResult.date ? `${planResult.date} · ` : '';
      resultsSectionHtml = `<section class="section" id="planner-results" aria-live="polite">
        <div class="section-head">
          <h2>${escapeHtml(t(lang, 'planner.resultsHeading'))}</h2>
          <span class="tabular-nums">${escapeHtml(`${datePrefix}${planResult.from?.label || fromVal} → ${planResult.to?.label || toVal}`)}</span>
        </div>
        ${fallbackBannerHtml}
        <div class="itinerary-list">
          ${planResult.itineraries.map((it, idx) => renderItineraryCard(lang, it, idx)).join('')}
        </div>
      </section>`;
    }
  } else {
    resultsSectionHtml = '<section class="section" id="planner-results" aria-live="polite" hidden></section>';
  }

  const nearbyStopsPanelHtml =
    nearbyStops.length > 0
      ? `<section class="section" id="nearby-stops-panel" aria-live="polite">
          <details class="nearby-stops-disclosure">
            <summary class="nearby-stops-disclosure__summary">
              <span class="nearby-stops-disclosure__label">${escapeHtml(t(lang, 'planner.nearbyStopsToggle', { count: nearbyStops.length, radius: radiusLabelText }))}</span>
              <span class="badge badge--transfer tabular-nums">${escapeHtml(nearbyStops.length)}</span>
            </summary>
            <div class="nearby-stops-disclosure__body">
              <p class="muted-note">${escapeHtml(t(lang, 'planner.nearbyStopsSub'))}</p>
              <div class="nearby-stops-grid">
                ${nearbyStops
                  .map((ns) => {
                    const stopUrl = `/${escapeHtml(lang)}/stop/${encodeURIComponent(ns.stopId)}`;
                    const planParams = new URLSearchParams({
                      fromId: `stop:${ns.stopId}`,
                      from: ns.stopName,
                      walkRadiusM: String(walkRadiusVal),
                    });
                    if (toIdVal || toVal) {
                      if (toIdVal) planParams.set('toId', toIdVal);
                      if (toVal) planParams.set('to', toVal);
                    }
                    if (dateVal) planParams.set('date', dateVal);
                    if (timeVal) planParams.set('timeHm', timeVal);
                    const planHref = `/${escapeHtml(lang)}/?${planParams.toString()}`;
                    const depsHtml =
                      Array.isArray(ns.nextDepartures) && ns.nextDepartures.length > 0
                        ? `<div class="nearby-dep-list">
                            ${ns.nextDepartures
                              .map((d) => {
                                const bg = /^[0-9a-fA-F]{6}$/.test(String(d.routeColor || '')) ? `#${d.routeColor}` : '#0E4D44';
                                const fg = contrastTextForHex(bg);
                                return `<span class="nearby-dep-pill${d.servesDestination ? ' is-direct-dest' : ''}" title="${escapeHtml(d.headsign || '')}">
                                  <span class="route-pill route-pill--sm" style="background:${escapeHtml(bg)};color:${escapeHtml(fg)}">${escapeHtml(d.routeShortName)}</span>
                                  <span class="tabular-nums">${escapeHtml(d.departureHm)}</span>
                                </span>`;
                              })
                              .join('')}
                          </div>`
                        : '';
                    const routeTags =
                      Array.isArray(ns.routes) && ns.routes.length > 0
                        ? `<div class="nearby-routes">${ns.routes
                            .map((r) => `<span class="route-pill route-pill--sm">${escapeHtml(r)}</span>`)
                            .join('')}</div>`
                        : '';
                    const distLabel = ns.isSelected
                      ? `<span class="badge badge--direct">${escapeHtml(t(lang, 'routes.currentStopBadge'))}</span>`
                      : `<span class="nearby-dist-tag tabular-nums">${escapeHtml(ns.distanceM ?? 0)} m (${escapeHtml(ns.walkMinutes ?? 0)} ${escapeHtml(t(lang, 'planner.minsUnit'))})</span>`;
                    return `<article class="card nearby-stop-card${ns.isSelected ? ' is-selected' : ''}">
                      <div class="nearby-stop-card__head">
                        <a class="nearby-stop-card__title" href="${stopUrl}"><strong>${escapeHtml(ns.stopName)}</strong></a>
                        ${distLabel}
                      </div>
                      ${ns.directionSummary ? `<p class="nearby-stop-card__dir">${escapeHtml(ns.directionSummary)}</p>` : ''}
                      ${routeTags}
                      ${depsHtml}
                      <div class="nearby-stop-card__actions">
                        <button type="button" class="btn btn--secondary btn--sm js-focus-stop-map" data-stop-id="${escapeHtml(ns.stopId)}" data-stop-name="${escapeHtml(ns.stopName)}" data-lat="${escapeHtml(ns.lat)}" data-lon="${escapeHtml(ns.lon)}" data-role="nearby">⌖ ${escapeHtml(t(lang, 'planner.locateStopBtn'))}</button>
                        ${ns.isSelected ? '' : `<a class="btn btn--ghost btn--sm" href="${escapeHtml(planHref)}">${escapeHtml(t(lang, 'routes.planFromHere'))}</a>`}
                      </div>
                    </article>`;
                  })
                  .join('')}
              </div>
            </div>
          </details>
        </section>`
      : '<section class="section" id="nearby-stops-panel" aria-live="polite" hidden></section>';

  return `
  <section class="hero-planner${hasItineraries ? ' hero-planner--has-results' : ''}">
    ${hasSnowEffect ? '<canvas id="winter-snow-canvas" class="winter-snow-canvas" aria-hidden="true"></canvas>' : ''}
    <div class="container hero-planner__container">
      <div class="hero-stage">
        <div class="hero-planner__intro">
          <div class="hero-season-row">
            <span class="winter-badge">${renderSeasonIconSvg(activeTheme)}<span>${escapeHtml(t(lang, activeTheme.badgeKey))}</span></span>
            ${hasSnowEffect ? `<button type="button" id="snow-toggle-btn" class="snow-toggle-btn" aria-pressed="true" title="${escapeHtml(t(lang, 'planner.snowToggleAria'))}">
              ${renderSnowflakeSvg()}<span>${escapeHtml(t(lang, 'planner.snowToggleOn'))}</span>
            </button>` : ''}
          </div>
          <h1>${escapeHtml(t(lang, 'planner.headline'))}</h1>
          <p class="hero-planner__sub">${escapeHtml(t(lang, 'planner.subtitle'))}</p>
        </div>
        <div class="hero-art-card">
          <a
            href="/media/vrap-explainer-lt.mp4"
            id="hero-video-trigger"
            class="hero-art-card__trigger"
            role="button"
            aria-haspopup="dialog"
            aria-controls="hero-video-modal"
            aria-label="${escapeHtml(t(lang, 'info.tabs.explainerVideo'))}: ${escapeHtml(t(lang, 'info.videoHeading'))}"
            title="${escapeHtml(t(lang, 'info.videoHeading'))}"
            data-video-src="/media/vrap-explainer-lt.mp4"
            data-track-lt="/media/vrap-explainer-lt.vtt"
            data-track-en="/media/vrap-explainer-en.vtt"
            data-lang="${escapeHtml(lang)}"
            data-mpro-track-action="hero_video_open"
            data-mpro-track-category="video"
          >
            <img src="${escapeHtml(activeTheme.assets.busHero)}" alt="${escapeHtml(t(lang, 'planner.heroArtAlt'))}" width="960" height="536" loading="eager" fetchpriority="high">
            <span class="hero-art-card__play" aria-hidden="true">
              <span class="hero-art-card__play-badge">
                <svg class="hero-art-card__play-icon" viewBox="0 0 24 24" width="28" height="28" fill="currentColor" aria-hidden="true"><polygon points="8,5 20,12 8,19"/></svg>
              </span>
            </span>
          </a>
        </div>
      </div>

      <form class="card planner-form" id="planner-form" action="/${escapeHtml(lang)}/" method="get" data-mpro-track-action="planner_search" data-mpro-track-category="planner">
        <div class="planner-endpoints">
          <div class="field-group field-group--grow">
            <label class="field-label" for="from-input">${escapeHtml(t(lang, 'planner.fromLabel'))}</label>
            <div class="autocomplete-wrap">
              <input id="from-input" class="input js-place-input" type="text" name="from" value="${escapeHtml(fromVal)}" placeholder="${escapeHtml(t(lang, 'planner.fromPlaceholder'))}" autocomplete="off" required>
              <input type="hidden" id="from-id" name="fromId" value="${escapeHtml(fromIdVal)}">
              <div class="autocomplete-list" role="listbox" hidden></div>
            </div>
          </div>

          <button type="button" id="swap-stops-btn" class="btn btn--secondary btn--swap" aria-label="${escapeHtml(t(lang, 'planner.swapStops'))}" title="${escapeHtml(t(lang, 'planner.swapStops'))}" data-mpro-track-action="planner_swap" data-mpro-track-category="planner">${renderSwapArrowsSvg()}</button>

          <div class="field-group field-group--grow">
            <label class="field-label" for="to-input">${escapeHtml(t(lang, 'planner.toLabel'))}</label>
            <div class="autocomplete-wrap">
              <input id="to-input" class="input js-place-input" type="text" name="to" value="${escapeHtml(toVal)}" placeholder="${escapeHtml(t(lang, 'planner.toPlaceholder'))}" autocomplete="off" required>
              <input type="hidden" id="to-id" name="toId" value="${escapeHtml(toIdVal)}">
              <div class="autocomplete-list" role="listbox" hidden></div>
            </div>
          </div>
        </div>

        <div class="planner-actions">
          <button type="submit" class="btn btn--primary btn--lg">${escapeHtml(t(lang, 'planner.searchBtn'))}</button>
          <a href="/${escapeHtml(lang)}/" id="clear-plan-btn" class="btn btn--ghost">${escapeHtml(t(lang, 'planner.clearBtn'))}</a>
          <button type="button" id="toggle-map-btn" class="btn btn--secondary" aria-expanded="false" aria-controls="planner-map-shell" data-mpro-track-action="map_toggle" data-mpro-track-category="planner">
            ${escapeHtml(t(lang, 'planner.mapToggleShow'))}
          </button>
        </div>

        <details class="planner-more-options"${viaList.length > 0 || modeVal === 'arrive_by' || walkRadiusVal !== 1000 ? ' open' : ''}>
          <summary class="planner-more-options__summary">${escapeHtml(t(lang, 'planner.moreOptionsToggle'))}</summary>
          <div class="planner-more-options__body">
            <div id="via-container" class="via-container">${viaRowsHtml}</div>

            <div class="planner-controls">
              <button type="button" id="add-via-btn" class="btn btn--ghost btn--sm"${viaList.length >= 3 ? ' disabled' : ''}>+ ${escapeHtml(t(lang, 'planner.addVia'))}</button>

              <div class="mode-pills" role="radiogroup" aria-label="${escapeHtml(t(lang, 'planner.timeLabel'))}">
                <label class="mode-pill">
                  <input type="radio" name="mode" value="depart_at"${modeVal === 'depart_at' ? ' checked' : ''}>
                  <span>${escapeHtml(t(lang, 'planner.leaveAt'))}</span>
                </label>
                <label class="mode-pill">
                  <input type="radio" name="mode" value="arrive_by"${modeVal === 'arrive_by' ? ' checked' : ''}>
                  <span>${escapeHtml(t(lang, 'planner.arriveBy'))}</span>
                </label>
              </div>

              <div class="datetime-group">
                <label class="sr-only" for="plan-date">${escapeHtml(t(lang, 'planner.dateLabel'))}</label>
                <input id="plan-date" class="input input--compact tabular-nums" type="date" name="date" value="${escapeHtml(dateVal)}">
                <label class="sr-only" for="plan-time">${escapeHtml(t(lang, 'planner.timeLabel'))}</label>
                <input id="plan-time" class="input input--compact tabular-nums" type="time" name="timeHm" value="${escapeHtml(timeVal)}">
                <button type="button" id="now-btn" class="btn btn--ghost btn--sm">${escapeHtml(t(lang, 'planner.nowBtn'))}</button>
              </div>

              <div class="walk-radius-field">
                <label class="field-label field-label--inline" for="walk-radius-select">${escapeHtml(t(lang, 'planner.walkRadiusLabel'))}</label>
                <select id="walk-radius-select" class="input input--compact tabular-nums" name="walkRadiusM">
                  ${[0, 500, 1000, 1500, 2000]
                    .map((opt) => {
                      const label =
                        opt === 0
                          ? t(lang, 'planner.walkRadiusExact')
                          : opt >= 1000
                            ? t(lang, 'planner.walkRadiusKmOption', { km: opt === 1500 ? '1.5' : String(opt / 1000) })
                            : t(lang, 'planner.walkRadiusOption', { meters: opt });
                      return `<option value="${opt}"${walkRadiusVal === opt ? ' selected' : ''}>${escapeHtml(label)}</option>`;
                    })
                    .join('')}
                </select>
              </div>
            </div>
          </div>
        </details>

        <div class="quick-routes" aria-label="${escapeHtml(t(lang, 'planner.popularTripsLabel'))}">
          <span class="quick-routes__label">${escapeHtml(t(lang, 'planner.popularTripsLabel'))}:</span>
          ${QUICK_ROUTES.map(
            (q) =>
              `<button type="button" class="quick-route-chip js-quick-route" lang="lt" translate="no" data-quick-from="${escapeHtml(q.from)}" data-quick-from-id="${escapeHtml(q.fromId)}" data-quick-to="${escapeHtml(q.to)}" data-mpro-track-action="quick_route_click" data-mpro-track-category="planner" data-mpro-track-name="${escapeHtml(q.label)}"><span lang="lt" translate="no">${escapeHtml(q.from)}</span> ${renderArrowRightSvg()} <span lang="lt" translate="no">${escapeHtml(q.to)}</span></button>`,
          ).join('')}
        </div>

        <div id="recent-searches-bar" class="recent-searches" hidden></div>

        <p class="planner-hint">${escapeHtml(t(lang, 'planner.addressHint'))}</p>
      </form>
    </div>
  </section>

  <div class="container">
    ${resultsSectionHtml}

    <section id="planner-map-shell" class="card map-shell" hidden="until-found">
      <div class="map-shell__bar">
        <div>
          <strong>${escapeHtml(t(lang, 'planner.mapRouteHeading'))}</strong>
          <p id="map-route-summary" class="map-route-summary"></p>
        </div>
        <div class="map-shell__actions">
          <a class="btn btn--ghost btn--sm map-shell__ext-link" href="${escapeHtml(JUDU_SCHEMA_URL)}" target="_blank" rel="noopener noreferrer">
            <span>${escapeHtml(t(lang, 'planner.juduSchemaLink'))}</span>${renderExternalArrowSvg()}
          </a>
          ${renderExpandMapButton(t(lang, 'planner.mapExpand'))}
          <button type="button" id="hide-map-btn" class="btn btn--ghost btn--sm" aria-label="${escapeHtml(t(lang, 'planner.mapToggleHide'))}" title="${escapeHtml(t(lang, 'planner.mapToggleHide'))}">${renderCloseSvg('ui-icon')}<span class="btn-label-desktop">${escapeHtml(t(lang, 'planner.mapToggleHide'))}</span></button>
        </div>
      </div>
      <div id="map-option-switcher" class="map-option-switcher" hidden></div>
      <div id="map-focus-controls" class="map-focus-bar"${hasItineraries || nearbyStops.length > 0 ? '' : ' hidden'}>
        <button type="button" id="map-focus-board" class="btn btn--ghost btn--sm">${escapeHtml(t(lang, 'planner.mapFocusBoarding'))}</button>
        <button type="button" id="map-focus-nearby" class="btn btn--ghost btn--sm">${escapeHtml(t(lang, 'planner.mapFocusNearby'))}</button>
        <button type="button" id="map-focus-route" class="btn btn--ghost btn--sm">${escapeHtml(t(lang, 'planner.mapFocusRoute'))}</button>
        <button type="button" id="map-focus-dest" class="btn btn--ghost btn--sm">${escapeHtml(t(lang, 'planner.mapFocusDest'))}</button>
      </div>
      <div id="planner-map" class="map-canvas" role="region" aria-label="${escapeHtml(t(lang, 'planner.mapRouteHeading'))}"></div>
      <div class="map-legend">
        <span class="map-legend__item"><span class="map-legend__dot map-legend__dot--vrap" aria-hidden="true"></span>${escapeHtml(t(lang, 'planner.mapLegendVrap'))}</span>
        <span class="map-legend__item"><span class="map-legend__dot map-legend__dot--city" aria-hidden="true"></span>${escapeHtml(t(lang, 'planner.mapLegendCityBus'))}</span>
        <span class="map-legend__item"><span class="map-legend__dot map-legend__dot--trolleybus" aria-hidden="true"></span>${escapeHtml(t(lang, 'planner.mapLegendTrolleybus'))}</span>
        <span class="map-legend__item"><span class="map-legend__line--walk" aria-hidden="true"></span>${escapeHtml(t(lang, 'planner.mapLegendWalk'))}</span>
        <span class="map-legend__item"><span class="map-legend__arrow" aria-hidden="true">${renderArrowRightSvg()}</span>${escapeHtml(t(lang, 'planner.mapLegendDirection'))}</span>
      </div>
      <p class="muted-note map-shell__meta">${escapeHtml(t(lang, 'planner.mapAttributionNote'))}</p>
    </section>

    ${nearbyStopsPanelHtml}

    ${renderWinterBusTrack({
      greeting: t(lang, 'planner.busTrackGreeting'),
      buttonAria: t(lang, 'planner.busTrackBtnAria'),
    })}

    <section class="section">
      <div class="section-head">
        <h2>${escapeHtml(t(lang, 'planner.corridorsHeadingQ'))}</h2>
        <a href="/${escapeHtml(lang)}/routes" class="text-link">${escapeHtml(t(lang, 'routes.allRoutesHeading'))} ${renderArrowRightSvg()}</a>
      </div>
      <p class="section-capsule">${escapeHtml(t(lang, 'planner.corridorsCapsule'))}</p>
      <div class="corridor-grid">
        ${corridors
          .map((c) => {
            let routeNums = [];
            try {
              routeNums = JSON.parse(c.route_numbers_json || '[]');
            } catch {
              routeNums = [];
            }
            return `<a class="card corridor-card" href="/${escapeHtml(lang)}/routes?corridor=${encodeURIComponent(c.slug)}">
              <div class="corridor-card__top">
                <h3>${escapeHtml(pickCorridorTitle(c, lang))}</h3>
                <span class="badge badge--direct tabular-nums">${escapeHtml(routeNums.length)}</span>
              </div>
              <p class="corridor-card__nums tabular-nums">${escapeHtml(routeNums.slice(0, 8).join(', '))}</p>
            </a>`;
          })
          .join('')}
      </div>
    </section>

    <section class="section fare-guide-section" aria-labelledby="guide-heading">
      <h2 id="guide-heading">${escapeHtml(t(lang, 'planner.guideHeading'))}</h2>
      <p class="section-capsule">${escapeHtml(t(lang, 'planner.guideCapsule'))}</p>
      <div class="card fare-guide-card">
        <h3>${escapeHtml(t(lang, 'planner.guideStepsHeading'))}</h3>
        <ol class="guide-steps">
          <li>${escapeHtml(t(lang, 'planner.guideStep1'))}</li>
          <li>${escapeHtml(t(lang, 'planner.guideStep2'))}</li>
          <li>${escapeHtml(t(lang, 'planner.guideStep3'))}</li>
        </ol>
        <ul class="guide-facts-list">
          <li>${escapeHtml(t(lang, 'planner.guideBullet1'))}</li>
          <li>${escapeHtml(t(lang, 'planner.guideBullet2'))}</li>
          <li>${escapeHtml(t(lang, 'planner.guideBullet3'))}</li>
        </ul>
        <blockquote class="fare-quote">
          ${escapeHtml(t(lang, 'planner.fareQuoteText'))}
          <footer><cite><a href="https://www.vrsa.lt" target="_blank" rel="noopener noreferrer">vrsa.lt — T3-410 (2025-11-28)</a></cite></footer>
        </blockquote>
        <div class="table-wrap">
          <table class="fare-table" aria-label="${escapeHtml(t(lang, 'planner.fareTableCaption'))}">
            <caption class="fare-table__caption">${escapeHtml(t(lang, 'planner.fareTableCaption'))}</caption>
            <thead>
              <tr>
                <th>${escapeHtml(t(lang, 'planner.fareColType'))}</th>
                <th>${escapeHtml(t(lang, 'planner.fareColFull'))}</th>
                <th>${escapeHtml(t(lang, 'planner.fareColDisc50'))}</th>
                <th>${escapeHtml(t(lang, 'planner.fareColDisc80'))}</th>
                <th>${escapeHtml(t(lang, 'planner.fareColSource'))}</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>${escapeHtml(t(lang, 'planner.fareRowSingleTitle'))}</td>
                <td class="tabular-nums">1.00 €</td>
                <td class="tabular-nums">0.50 €</td>
                <td class="tabular-nums">0.20 €</td>
                <td><a href="https://www.vrsa.lt" target="_blank" rel="noopener noreferrer">${escapeHtml(t(lang, 'planner.fareRowSingleSource'))} ${renderExternalArrowSvg()}</a></td>
              </tr>
              <tr>
                <td>${escapeHtml(t(lang, 'planner.fareRowKmTitle'))}</td>
                <td class="tabular-nums">0.09 €/km</td>
                <td class="tabular-nums">0.045 €/km</td>
                <td class="tabular-nums">0.018 €/km</td>
                <td><a href="https://www.vrap.lt" target="_blank" rel="noopener noreferrer">${escapeHtml(t(lang, 'planner.fareRowKmSource'))} ${renderExternalArrowSvg()}</a></td>
              </tr>
              <tr>
                <td>${escapeHtml(t(lang, 'planner.fareRowMonthlyTitle'))}</td>
                <td class="tabular-nums">28.00 €–48.00 €</td>
                <td class="tabular-nums">14.00 €–24.00 €</td>
                <td class="tabular-nums">5.60 €–9.60 €</td>
                <td>${escapeHtml(t(lang, 'planner.fareRowMonthlySource'))}</td>
              </tr>
              <tr>
                <td>${escapeHtml(t(lang, 'planner.fareRowNetworkTitle'))}</td>
                <td class="tabular-nums">${escapeHtml(t(lang, 'planner.fareRowNetworkValue'))}</td>
                <td class="tabular-nums">—</td>
                <td class="tabular-nums">—</td>
                <td><a href="https://data.gov.lt" target="_blank" rel="noopener noreferrer">${escapeHtml(t(lang, 'planner.fareRowNetworkSource'))} ${renderExternalArrowSvg()}</a></td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="table-wrap" tabindex="0" role="region" aria-label="${escapeHtml(t(lang, 'planner.compareTableCaption'))}">
          <table class="fare-table" aria-label="${escapeHtml(t(lang, 'planner.compareTableCaption'))}">
            <caption class="fare-table__caption">${escapeHtml(t(lang, 'planner.compareTableCaption'))}</caption>
            <thead>
              <tr>
                <th>${escapeHtml(t(lang, 'planner.compareColFeature'))}</th>
                <th>vrap.mpro.site</th>
                <th>vrap.lt</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>${escapeHtml(t(lang, 'planner.compareRowSearchLabel'))}</td>
                <td>${escapeHtml(t(lang, 'planner.compareRowSearchShowcase'))}</td>
                <td>${escapeHtml(t(lang, 'planner.compareRowSearchCarrier'))}</td>
              </tr>
              <tr>
                <td>${escapeHtml(t(lang, 'planner.compareRowQrLabel'))}</td>
                <td>${escapeHtml(t(lang, 'planner.compareRowQrShowcase'))}</td>
                <td>${escapeHtml(t(lang, 'planner.compareRowQrCarrier'))}</td>
              </tr>
              <tr>
                <td>${escapeHtml(t(lang, 'planner.compareRowLangLabel'))}</td>
                <td>${escapeHtml(t(lang, 'planner.compareRowLangShowcase'))}</td>
                <td>${escapeHtml(t(lang, 'planner.compareRowLangCarrier'))}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <section class="section">
      <div class="card ai-promo-card">
        <div class="ai-promo-card__copy">
          <span class="winter-badge">${renderAssistantIconSvg()}<span>${escapeHtml(t(lang, 'ai.badge'))}</span></span>
          <h2>${escapeHtml(t(lang, 'planner.aiPromoTitle'))}</h2>
          <p class="muted-note">${escapeHtml(t(lang, 'planner.aiPromoBody'))}</p>
          <a class="btn btn--secondary" href="/${escapeHtml(lang)}/ai">${escapeHtml(t(lang, 'planner.aiPromoCta'))}</a>
        </div>
        <div class="ai-promo-card__art">
          <img src="${escapeHtml(activeTheme.assets.aiAssistant)}" alt="${escapeHtml(t(lang, 'ai.artAlt'))}" width="720" height="538" loading="lazy">
        </div>
      </div>
    </section>

    <section class="section faq-section" aria-labelledby="faq-heading">
      <h2 id="faq-heading">${escapeHtml(t(lang, 'planner.faqSectionHeading'))}</h2>
      <p class="section-capsule">${escapeHtml(t(lang, 'planner.faqSectionCapsule'))}</p>
      <div class="faq-grid">
        ${faqs
          .map(
            (f) => `<article class="card faq-card">
              <h3>${escapeHtml(f.q)}</h3>
              <p>${escapeHtml(f.a)}</p>
            </article>`,
          )
          .join('')}
      </div>
    </section>

    ${(() => {
      const rateStr = tariffRule ? Number(tariffRule.rate_per_km_eur).toFixed(2) : '0.09';
      const minStr = tariffRule ? Number(tariffRule.min_suburban_eur).toFixed(2) : '1.00';
      const cityStr = tariffRule ? Number(tariffRule.city_flat_eur).toFixed(2) : '1.00';
      const updatedIso = serviceMeta.lastSyncIso || now.dateStr;
      const updatedDate = String(updatedIso).slice(0, 10);
      return `<section class="section site-facts" aria-labelledby="service-facts-heading">
        <div class="card site-facts__card">
          <div class="section-head">
            <h2 id="service-facts-heading">${escapeHtml(t(lang, 'planner.serviceFactsHeading'))}</h2>
            <span class="muted-note tabular-nums">${escapeHtml(t(lang, 'planner.dataUpdatedLabel'))}: <time datetime="${escapeHtml(updatedIso)}">${escapeHtml(updatedDate)}</time></span>
          </div>
          <p class="section-capsule">${escapeHtml(t(lang, 'planner.serviceFactsCapsule'))}</p>
          <div class="site-facts__grid">
            <div class="site-facts__item">
              <span class="site-facts__label">${escapeHtml(t(lang, 'planner.routesCountLabel'))}</span>
              <strong class="site-facts__value tabular-nums">${escapeHtml(serviceMeta.routeCount ?? '45')}</strong>
            </div>
            <div class="site-facts__item">
              <span class="site-facts__label">${escapeHtml(t(lang, 'planner.stopsCountLabel'))}</span>
              <strong class="site-facts__value tabular-nums">${escapeHtml(serviceMeta.stopCount ?? '900+')}</strong>
            </div>
            <div class="site-facts__item">
              <span class="site-facts__label">${escapeHtml(t(lang, 'planner.tariffSummaryLabel'))}</span>
              <strong class="site-facts__value tabular-nums">${escapeHtml(`${rateStr} €/km · ${minStr} € / ${cityStr} €`)}</strong>
            </div>
            <div class="site-facts__item">
              <span class="site-facts__label">${escapeHtml(t(lang, 'planner.dispatchLabel'))}</span>
              <strong class="site-facts__value tabular-nums"><a href="tel:+37052371837" data-mpro-track-action="call_dispatch" data-mpro-track-category="contact">+370 5 237 1837</a></strong>
            </div>
          </div>
          <p class="muted-note site-facts__sources">
            <strong>${escapeHtml(t(lang, 'planner.officialSourcesLabel'))}:</strong>
            <a href="https://www.vrap.lt" target="_blank" rel="noopener noreferrer">vrap.lt ${renderExternalArrowSvg()}</a> ·
            <a href="https://www.vrsa.lt" target="_blank" rel="noopener noreferrer">vrsa.lt ${renderExternalArrowSvg()}</a> ·
            <a href="https://data.gov.lt" target="_blank" rel="noopener noreferrer">data.gov.lt ${renderExternalArrowSvg()}</a> ·
            <a href="https://data.europa.eu" target="_blank" rel="noopener noreferrer">data.europa.eu ${renderExternalArrowSvg()}</a> ·
            <a href="https://schema.org" target="_blank" rel="noopener noreferrer">schema.org ${renderExternalArrowSvg()}</a> ·
            <a href="https://www.w3.org/WAI/standards-guidelines/wcag/" target="_blank" rel="noopener noreferrer">W3C WCAG ${renderExternalArrowSvg()}</a>
          </p>
        </div>
      </section>`;
    })()}

    <dialog id="hero-video-modal" class="video-modal" aria-labelledby="hero-video-modal-title">
      <div class="video-modal__dialog">
        <div class="video-modal__header">
          <p id="hero-video-modal-title" role="heading" aria-level="2" class="video-modal__title">${escapeHtml(t(lang, 'info.videoHeading'))}</p>
          <button type="button" id="hero-video-modal-close" class="video-modal__close" data-video-modal-close aria-label="${escapeHtml(t(lang, 'common.close'))}" title="${escapeHtml(t(lang, 'common.close'))}">${renderCloseSvg()}</button>
        </div>
        <div class="video-modal__player-wrap">
          <video id="hero-video-player" class="video-modal__video" controls playsinline preload="none" poster="${escapeHtml(activeTheme.assets.busHero)}" aria-label="${escapeHtml(t(lang, 'info.videoHeading'))}">
            <source src="/media/vrap-explainer-lt.mp4" type="video/mp4">
            <track kind="captions" srclang="lt" label="Lietuvių" src="/media/vrap-explainer-lt.vtt">
            <track kind="subtitles" srclang="en" label="English" src="/media/vrap-explainer-en.vtt">
          </video>
        </div>
        <div class="video-modal__footer">
          <p class="muted-note video-modal__caption">${escapeHtml(t(lang, 'info.videoCaption'))}</p>
          <div class="video-modal__actions">
            <button
              type="button"
              id="hero-video-cc-toggle"
              class="btn btn--secondary btn--sm btn-cc"
              data-video-cc-toggle="hero-video-player"
              data-lang="${escapeHtml(lang)}"
              data-label-show="${escapeHtml(t(lang, 'info.captionsShow'))}"
              data-label-hide="${escapeHtml(t(lang, 'info.captionsHide'))}"
              aria-pressed="false"
            >${escapeHtml(t(lang, 'info.captionsShow'))}</button>
            <a class="btn btn--secondary btn--sm" href="/media/vrap-explainer-lt.mp4" target="_blank" rel="noopener noreferrer">${escapeHtml(t(lang, 'info.videoOpenNewTab'))} ${renderExternalArrowSvg()}</a>
            <button type="button" class="btn btn--ghost btn--sm" data-video-modal-close>${escapeHtml(t(lang, 'common.close'))}</button>
          </div>
        </div>
      </div>
    </dialog>
  </div>`;
}
