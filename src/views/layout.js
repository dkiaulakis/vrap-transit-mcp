import { ENDONYMS, OG_LOCALES, SUPPORTED_LANGS, formatHrefLangs, t } from '../i18n/index.js';
import { getPublicTrackingConfig } from '../services/trackingConfig.js';
import { escapeHtml, safeJsonForScript } from './helpers.js';
import { renderChevronSvg, renderCloseSvg, renderExternalArrowSvg } from './illustrations.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');
const assetVersionCache = new Map();

// Content-hash cache buster: /css and /js are served with max-age=7d, so unversioned URLs leave
// phones (e.g. Samsung Chrome) rendering new HTML with stale CSS/JS.
function assetUrl(relPath) {
  const file = path.join(PUBLIC_DIR, relPath);
  try {
    const mtime = fs.statSync(file).mtimeMs;
    const hit = assetVersionCache.get(file);
    if (hit && hit.mtime === mtime) return `/${relPath}?v=${hit.hash}`;
    const hash = crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex').slice(0, 10);
    assetVersionCache.set(file, { mtime, hash });
    return `/${relPath}?v=${hash}`;
  } catch {
    return `/${relPath}`;
  }
}

const CRITICAL_CAROUSEL_CSS =
  '.top-notice__viewport{flex:1;min-width:0;overflow:hidden}' +
  '.top-notice__track{display:flex;width:100%}' +
  '.top-notice__slide{flex:0 0 100%;min-width:100%;box-sizing:border-box}';

const DEFAULT_BASE_URL = 'https://vrap.mpro.site';

function renderFooterCredit(lang) {
  const opensNewTab = escapeHtml(t(lang, 'ai.opensNewTab'));
  const authorLink = '<a href="mailto:Darius@Kiaulakis.lt" class="site-footer__credit-link">Darius@Kiaulakis.lt</a>';
  const mproLink = `<a href="https://mpro.site" target="_blank" rel="noopener noreferrer" class="site-footer__credit-link" aria-label="MPRO.site (${opensNewTab})">MPRO.site&nbsp;${renderExternalArrowSvg()}</a>`;
  const previdLink = `<a href="https://previd.io" target="_blank" rel="noopener noreferrer" class="site-footer__credit-link" aria-label="PreVid.io (${opensNewTab})">PreVid.io&nbsp;${renderExternalArrowSvg()}</a>`;
  return escapeHtml(t(lang, 'footer.createdBy'))
    .replace(/\{author\}/g, authorLink)
    .replace(/\{mpro\}/g, mproLink)
    .replace(/\{previd\}/g, previdLink);
}

function buildNavItems(lang) {
  return [
    { key: 'plan', href: `/${lang}/`, label: t(lang, 'nav.plan'), icon: 'compass' },
    { key: 'routes', href: `/${lang}/routes`, label: t(lang, 'nav.routes'), icon: 'bus' },
    { key: 'alerts', href: `/${lang}/alerts`, label: t(lang, 'nav.alerts'), icon: 'bell' },
    { key: 'info', href: `/${lang}/info`, label: t(lang, 'nav.info'), icon: 'info' },
    { key: 'lostFound', href: `/${lang}/lost-found`, label: t(lang, 'nav.lostFound'), icon: 'bag' },
    { key: 'contacts', href: `/${lang}/contacts`, label: t(lang, 'nav.contacts'), icon: 'phone' },
  ];
}

function renderNavIcon(icon) {
  switch (icon) {
    case 'compass':
      return '<svg class="nav-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>';
    case 'bus':
      return '<svg class="nav-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M8 6v6M15 6v6M2 12h19.6M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3"/><circle cx="7" cy="18" r="2"/><path d="M9 18h5"/><circle cx="16" cy="18" r="2"/></svg>';
    case 'bell':
      return '<svg class="nav-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>';
    case 'info':
      return '<svg class="nav-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>';
    case 'bag':
      return '<svg class="nav-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>';
    case 'phone':
      return '<svg class="nav-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>';
    default:
      return '';
  }
}

function stripLangPrefix(pathname) {
  const raw = String(pathname || '/').split('?')[0].split('#')[0];
  const ensured = raw.startsWith('/') ? raw : `/${raw}`;
  const re = new RegExp(`^/(?:${SUPPORTED_LANGS.join('|')})(?=/|$)`, 'i');
  return ensured.replace(re, '') || '/';
}

function buildJsonLdGraph({ lang, baseUrl, canonicalUrl, title, description, dateModified, breadcrumbs, extraSchemas = [] }) {
  const origin = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const publisherId = `${origin}/#publisher`;
  const operatorId = 'https://www.vrap.lt/#organization';
  const publisher = {
    '@type': 'Person',
    '@id': publisherId,
    name: 'Darius Kiaulakis',
    email: 'darius@kiaulakis.lt',
    url: `${origin}/`,
  };
  const operator = {
    '@type': 'Organization',
    '@id': operatorId,
    name: 'SĮ „Vilniaus rajono autobusų parkas“',
    url: 'https://www.vrap.lt',
    telephone: '+37052371837',
    email: 'info@vrap.lt',
    sameAs: [
      'https://www.vrap.lt',
      'https://www.vrsa.lt',
      'https://data.gov.lt',
      'https://www.wikidata.org/wiki/Q1461795',
      'https://lt.wikipedia.org/wiki/Vilniaus_rajono_savivaldyb%C4%97',
    ],
    geo: {
      '@type': 'GeoCoordinates',
      latitude: 54.8471,
      longitude: 25.4712,
    },
    knowsAbout: [
      'Vilnius District Public Bus Transit',
      'GTFS Bus Timetables',
      'Suburban Bus Routes LT',
      'T3-410 Municipal Bus Tariffs',
    ],
    address: {
      '@type': 'PostalAddress',
      streetAddress: 'Švenčionių g. 112',
      addressLocality: 'Nemenčinė',
      addressRegion: 'Vilniaus rajonas',
      postalCode: 'LT-15168',
      addressCountry: 'LT',
    },
    areaServed: {
      '@type': 'AdministrativeArea',
      name: 'Vilniaus rajono savivaldybė',
    },
  };

  const website = {
    '@type': 'WebSite',
    '@id': `${origin}/#website`,
    name: t(lang, 'meta.siteName'),
    url: `${origin}/${lang}/`,
    inLanguage: lang,
    publisher: { '@id': publisherId },
    author: { '@id': publisherId },
    copyrightHolder: { '@id': publisherId },
    about: { '@id': operatorId },
    potentialAction: {
      '@type': 'SearchAction',
      target: `${origin}/${lang}/?from={search_term_string}`,
      'query-input': 'required name=search_term_string',
    },
  };

  const pageUrl = canonicalUrl || `${origin}/${lang}/`;
  const webPage = {
    '@type': 'WebPage',
    '@id': `${pageUrl}#webpage`,
    url: pageUrl,
    name: title || t(lang, 'meta.siteName'),
    description: description || '',
    inLanguage: lang,
    license: 'https://creativecommons.org/licenses/by/4.0/',
    publisher: { '@id': publisherId },
    copyrightHolder: { '@id': publisherId },
    digitalSourceType: 'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia',
    dateModified: String(dateModified || new Date().toISOString().slice(0, 10)).slice(0, 10),
    isPartOf: { '@id': `${origin}/#website` },
    about: { '@id': operatorId },
  };

  const crumbsList = (breadcrumbs && breadcrumbs.length > 0
    ? breadcrumbs
    : [{ name: t(lang, 'nav.plan'), url: `${origin}/${lang}/` }]
  ).map((b, idx) => ({
    '@type': 'ListItem',
    position: idx + 1,
    name: b.name,
    item: b.url.startsWith('http') ? b.url : `${origin}${b.url}`,
  }));

  const breadcrumbSchema = {
    '@type': 'BreadcrumbList',
    itemListElement: crumbsList,
  };

  const webApp = {
    '@type': 'WebApplication',
    '@id': `${origin}/#webapp`,
    name: t(lang, 'meta.siteName'),
    url: `${origin}/${lang}/`,
    applicationCategory: 'TravelApplication',
    operatingSystem: 'Any',
    isAccessibleForFree: true,
    inLanguage: SUPPORTED_LANGS,
    author: { '@id': publisherId },
    publisher: { '@id': publisherId },
    about: { '@id': operatorId },
  };

  return {
    '@context': 'https://schema.org',
    '@graph': [publisher, operator, website, webApp, webPage, breadcrumbSchema, ...extraSchemas],
  };
}

/**
 * Render the complete accessible, mobile-first SSR HTML document shell.
 */
import { resolveTheme, serializeThemeStyle } from '../themes/registry.js';

export function renderLayout({
  lang,
  title,
  description,
  theme = null,
  pathname,
  activeNav = 'plan',
  baseUrl = DEFAULT_BASE_URL,
  emergencyStatus = null,
  topAlert = null,
  topAlerts = [],
  breadcrumbs = [],
  extraSchemas = [],
  preloadImages = [],
  dateModified = '',
  dataUpdatedAt = '',
  dataRefreshKey = 'footer.refreshPeriodic',
  gpc = false,
  trackingConfig = null,
  bodyHtml = '',
  pageData = null,
}) {
  const freshDate = String(dataUpdatedAt || dateModified || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const freshnessHtml = escapeHtml(t(lang, dataRefreshKey || 'footer.refreshPeriodic', { date: '__DATE__' })).replace(
    '__DATE__',
    `<time datetime="${escapeHtml(freshDate)}">${escapeHtml(freshDate)}</time>`,
  );
  const origin = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const cleanSuffix = stripLangPrefix(pathname);
  const canonicalUrl = `${origin}/${lang}${cleanSuffix}`;
  const hrefLangs = formatHrefLangs(pathname, origin);
  const ogLocale = OG_LOCALES[lang] || 'lt_LT';
  const navItems = buildNavItems(lang);
  const year = new Date().getUTCFullYear();
  const trackCfg = trackingConfig || getPublicTrackingConfig();
  const clientTrackPayload = {
    gtmId: trackCfg.gtmId || '',
    ga4Id: trackCfg.ga4Id || '',
    matomoUrl: trackCfg.matomoUrl || '',
    matomoSiteId: trackCfg.matomoSiteId || '',
    posthogHost: trackCfg.posthogHost || '',
    posthogKey: trackCfg.posthogKey || '',
    clarityId: trackCfg.clarityId || '',
  };

  const hrefLangTags = hrefLangs
    .map((h) => `<link rel="alternate" hreflang="${escapeHtml(h.hreflang)}" href="${escapeHtml(h.href)}">`)
    .join('\n  ');

  const langSwitcherLinks = SUPPORTED_LANGS.map((code) => {
    const href = `/${code}${cleanSuffix}`;
    const isCurrent = code === lang;
    return `<a class="lang-option${isCurrent ? ' is-active' : ''}" href="${escapeHtml(href)}" hreflang="${escapeHtml(code)}" lang="${escapeHtml(code)}"${isCurrent ? ' aria-current="true"' : ''}><span class="lang-option__code" aria-hidden="true">${escapeHtml(code.toUpperCase())}</span>${escapeHtml(ENDONYMS[code])}</a>`;
  }).join('');

  const emergencyBannerHtml =
    emergencyStatus && (emergencyStatus.mode === 'readonly' || emergencyStatus.mode === 'banner')
      ? `<div class="top-notice top-notice--emergency" role="status">
          <div class="container top-notice__inner">
            <span class="top-notice__badge">${escapeHtml(emergencyStatus.mode === 'readonly' ? 'READ-ONLY' : 'INFO')}</span>
            <p class="top-notice__text">${escapeHtml(emergencyStatus.bannerText || t(lang, 'emergency.readonlyBanner'))}</p>
          </div>
        </div>`
      : '';

  const alertsList = Array.isArray(topAlerts) && topAlerts.length > 0 ? topAlerts : topAlert ? [topAlert] : [];
  const hasManyAlerts = alertsList.length > 1;
  const hasDisruption = alertsList.some((a) => a && a.severity === 'disruption');

  const slimTopAlertHtml = alertsList.length
    ? `<div class="top-notice top-notice--alert" id="slim-top-alert" data-alert-count="${alertsList.length}" data-autoplay-ms="6000" role="region" aria-roledescription="carousel" aria-label="${escapeHtml(t(lang, 'alerts.title'))}">
        <div class="container top-notice__inner top-notice__expanded" id="slim-top-alert-body">
          ${
            hasManyAlerts
              ? `<button type="button" class="top-notice__nav top-notice__nav--prev" data-alert-prev aria-label="${escapeHtml(t(lang, 'alerts.carouselPrev'))}" title="${escapeHtml(t(lang, 'alerts.carouselPrev'))}">${renderChevronSvg('left')}</button>`
              : ''
          }
          <div class="top-notice__viewport">
            <div class="top-notice__track" data-alert-track>
              ${alertsList
                .map((a, idx) => {
                  const sev = escapeHtml(a.severity || 'info');
                  const badgeText = escapeHtml(t(lang, `alerts.severities.${a.severity || 'info'}`));
                  const href = `/${escapeHtml(lang)}/alerts#alert-${escapeHtml(a.slug)}`;
                  const isActive = idx === 0;
                  return `<div class="top-notice__slide${isActive ? ' is-active' : ''}" data-alert-slide="${idx}" aria-hidden="${isActive ? 'false' : 'true'}">
                    <span class="top-notice__badge top-notice__badge--${sev}">${badgeText}</span>
                    <a class="top-notice__link" href="${href}"${isActive ? '' : ' tabindex="-1"'}>${escapeHtml(a.title)}</a>
                  </div>`;
                })
                .join('')}
            </div>
          </div>
          <div class="top-notice__controls">
            ${
              hasManyAlerts
                ? `<button type="button" class="top-notice__nav top-notice__nav--next" data-alert-next aria-label="${escapeHtml(t(lang, 'alerts.carouselNext'))}" title="${escapeHtml(t(lang, 'alerts.carouselNext'))}">${renderChevronSvg('right')}</button>
                   <a class="top-notice__counter tabular-nums" data-alert-counter href="/${escapeHtml(lang)}/alerts?active=1" title="${escapeHtml(t(lang, 'alerts.viewAll'))}">${escapeHtml(t(lang, 'alerts.carouselCounter', { current: 1, total: alertsList.length }))}</a>`
                : ''
            }
            <button type="button" class="top-notice__toggle" data-toggle-alert-bar aria-expanded="true" aria-controls="slim-top-alert-body" aria-label="${escapeHtml(t(lang, 'alerts.bannerCollapse'))}" title="${escapeHtml(t(lang, 'alerts.bannerCollapse'))}">
              <span class="top-notice__chevron" aria-hidden="true">${renderChevronSvg('up')}</span>
            </button>
          </div>
        </div>
        <div class="container top-notice__collapsed" data-alert-collapsed hidden>
          <button type="button" class="top-notice__expand-bar" data-toggle-alert-bar aria-expanded="false" aria-controls="slim-top-alert-body" aria-label="${escapeHtml(t(lang, 'alerts.bannerExpand'))}">
            <span class="top-notice__collapsed-main">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
              <span class="top-notice__collapsed-dot${hasDisruption ? ' is-disruption' : ''}" aria-hidden="true"></span>
              <span class="top-notice__collapsed-text">${escapeHtml(t(lang, 'alerts.bannerCollapsedLabel', { count: alertsList.length }))}</span>
            </span>
            <span class="top-notice__expand-hint">${escapeHtml(t(lang, 'alerts.bannerExpand'))} <span aria-hidden="true">${renderChevronSvg('down')}</span></span>
          </button>
        </div>
      </div>`
    : '';

  const ogAltTags = SUPPORTED_LANGS.filter((code) => code !== lang)
    .map((code) => `<meta property="og:locale:alternate" content="${escapeHtml(OG_LOCALES[code])}">`)
    .join('\n  ');
  const preloadTags = (Array.isArray(preloadImages) ? preloadImages : [])
    .filter((p) => p && p.href)
    .map(
      (p) =>
        `<link rel="preload" as="image" href="${escapeHtml(p.href)}"${p.type ? ` type="${escapeHtml(p.type)}"` : ''}>`,
    )
    .join('\n  ');
  const verificationMetaTags = [
    trackCfg.gscVerification
      ? `<meta name="google-site-verification" content="${escapeHtml(trackCfg.gscVerification)}">`
      : '',
    trackCfg.bingVerification
      ? `<meta name="msvalidate.01" content="${escapeHtml(trackCfg.bingVerification)}">`
      : '',
  ]
    .filter(Boolean)
    .join('\n  ');

  const jsonLd = buildJsonLdGraph({
    lang,
    baseUrl: origin,
    canonicalUrl,
    title,
    description,
    dateModified,
    breadcrumbs,
    extraSchemas,
  });

  return `<!DOCTYPE html>
<html lang="${escapeHtml(lang)}"${gpc ? ' data-gpc="1"' : ''}>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="text-scale" content="scale">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1">
  ${verificationMetaTags}
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}">
  <link rel="alternate" type="text/plain" href="/llms.txt" title="LLMs Transit Manifest">
  <link rel="alternate" type="text/markdown" href="/skill.md" title="AI Agent Skill (SKILL.md)">
  ${hrefLangTags}
  <meta property="og:type" content="website">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}">
  <meta property="og:site_name" content="${escapeHtml(t(lang, 'meta.siteName'))}">
  <meta property="og:locale" content="${escapeHtml(ogLocale)}">
  ${ogAltTags}
  <meta property="og:image" content="${escapeHtml(origin)}${escapeHtml((theme || resolveTheme()).assets.ogSharePng)}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${escapeHtml(t(lang, 'meta.siteName'))}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escapeHtml(title)}">
  <meta name="twitter:description" content="${escapeHtml(description)}">
  <meta name="twitter:image" content="${escapeHtml(origin)}${escapeHtml((theme || resolveTheme()).assets.ogSharePng)}">
  <meta name="theme-color" content="#0E4D44">
  <meta name="color-scheme" content="light dark">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="default">
  <meta name="apple-mobile-web-app-title" content="vrap.mpro.site">
  <link rel="manifest" href="/manifest.webmanifest?lang=${escapeHtml(lang)}">
  <link rel="icon" type="image/png" href="/assets/vrap-icon.png">
  <link rel="apple-touch-icon" sizes="180x180" href="/assets/apple-touch-icon.png">
  ${preloadTags}
  <style id="critical-carousel">${CRITICAL_CAROUSEL_CSS}</style>
  <link rel="stylesheet" href="${assetUrl('css/app.css')}">
  <script type="application/ld+json">${safeJsonForScript(jsonLd)}</script>
</head>
<body data-lang="${escapeHtml(lang)}" data-theme="${escapeHtml((theme || resolveTheme()).id)}" class="${escapeHtml((theme || resolveTheme()).bodyClass)}" style="${escapeHtml(serializeThemeStyle(theme || resolveTheme()))}">
  <a class="skip-link" href="#main-content">${escapeHtml(t(lang, 'meta.skipToMain'))}</a>

  <header class="site-header">
    <div class="container site-header__inner">
      <a class="brand" href="/${escapeHtml(lang)}/"${activeNav === 'plan' ? ' aria-current="page"' : ''} title="${escapeHtml(t(lang, 'nav.homeAria'))}">
        <picture>
          <source srcset="/assets/vrap-logo.webp" type="image/webp">
          <img src="/assets/vrap-logo.png" alt="${escapeHtml(t(lang, 'meta.siteName'))}" width="40" height="40" class="brand__logo">
        </picture>
        <span class="brand__meta">
          <span class="brand__name">${escapeHtml(t(lang, 'meta.siteName'))}</span>
          <span class="brand__badge">${escapeHtml(t(lang, 'meta.officialBadge'))}</span>
        </span>
      </a>

      <nav class="desktop-nav" aria-label="${escapeHtml(t(lang, 'nav.primaryNavAria'))}">
        ${navItems
          .map(
            (item) =>
              `<a class="desktop-nav__link${item.key === activeNav ? ' is-active' : ''}" href="${escapeHtml(item.href)}"${item.key === activeNav ? ' aria-current="page"' : ''}>${escapeHtml(item.label)}</a>`,
          )
          .join('')}
      </nav>

      <a class="mobile-header-util${activeNav === 'lostFound' ? ' is-active' : ''}" href="/${escapeHtml(lang)}/lost-found" aria-label="${escapeHtml(t(lang, 'nav.lostFound'))}" title="${escapeHtml(t(lang, 'nav.lostFound'))}">${renderNavIcon('bag')}<span class="mobile-header-util__label">${escapeHtml(t(lang, 'nav.lostFound'))}</span></a>

      <details id="a11y-switcher" class="a11y-switcher">
        <summary class="a11y-switcher__btn" aria-label="${escapeHtml(t(lang, 'a11y.btnAria'))}">
          <span class="a11y-switcher__glyph" aria-hidden="true">${escapeHtml(t(lang, 'a11y.btnLabel'))}</span>
        </summary>
        <div class="a11y-switcher__menu" role="group" aria-label="${escapeHtml(t(lang, 'a11y.panelTitle'))}">
          <div class="a11y-switcher__title">${escapeHtml(t(lang, 'a11y.panelTitle'))}</div>
          <div class="a11y-switcher__group-label">${escapeHtml(t(lang, 'a11y.scaleLabel'))}</div>
          <div class="a11y-switcher__scales">
            <button type="button" class="a11y-scale-btn is-active" data-scale-choice="100" aria-pressed="true">100%</button>
            <button type="button" class="a11y-scale-btn" data-scale-choice="115" aria-pressed="false">115%</button>
            <button type="button" class="a11y-scale-btn" data-scale-choice="130" aria-pressed="false">130%</button>
            <button type="button" class="a11y-scale-btn" data-scale-choice="150" aria-pressed="false">150%</button>
          </div>
          <button type="button" class="a11y-contrast-btn" data-contrast-toggle aria-pressed="false">${escapeHtml(t(lang, 'a11y.highContrastLabel'))}</button>
          <button type="button" class="a11y-reset-btn" data-a11y-reset>${escapeHtml(t(lang, 'a11y.resetBtn'))}</button>
        </div>
      </details>

      <details class="lang-switcher">
        <summary class="lang-switcher__btn" aria-label="${escapeHtml(ENDONYMS[lang])}, ${escapeHtml(lang.toUpperCase())} — ${escapeHtml(t(lang, 'nav.languageSwitcherAria'))}">
          <svg class="lang-switcher__globe" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>
          <span class="lang-switcher__code">${escapeHtml(lang.toUpperCase())}</span>
          <span class="lang-switcher__label">${escapeHtml(ENDONYMS[lang])}</span>
          <span class="lang-switcher__chevron" aria-hidden="true">${renderChevronSvg('down')}</span>
        </summary>
        <div class="lang-switcher__menu" role="navigation" aria-label="${escapeHtml(t(lang, 'nav.languageSwitcherAria'))}">
          ${langSwitcherLinks}
        </div>
      </details>
    </div>
  </header>

  ${emergencyBannerHtml}
  ${slimTopAlertHtml}

  <main id="main-content" class="site-main" tabindex="-1">
    ${bodyHtml}
  </main>

  <aside id="pwa-install-card" class="pwa-install-card" role="region" aria-label="${escapeHtml(t(lang, 'pwa.installBannerTitle'))}" hidden>
    <div class="pwa-install-card__row">
      <div class="pwa-install-card__body">
        <picture>
          <source srcset="/assets/icon-192.webp" type="image/webp">
          <img src="/assets/icon-192.png" alt="${escapeHtml(`${t(lang, 'pwa.installBannerTitle')} — ${t(lang, 'meta.siteName')}`)}" width="36" height="36" class="pwa-install-card__icon">
        </picture>
        <div class="pwa-install-card__copy">
          <strong class="pwa-install-card__title">${escapeHtml(t(lang, 'pwa.installBannerTitle'))}</strong>
          <p class="pwa-install-card__sub">${escapeHtml(t(lang, 'pwa.installBannerSub'))}</p>
        </div>
      </div>
      <div class="pwa-install-card__actions">
        <button type="button" id="pwa-install-btn" class="btn btn--accent btn--sm" data-installed-label="${escapeHtml(t(lang, 'pwa.installedBadge'))}" data-mpro-track-action="pwa_install" data-mpro-track-category="pwa">${escapeHtml(t(lang, 'pwa.installBtn'))}</button>
        <button type="button" id="pwa-install-close" class="btn btn--ghost btn--sm" aria-label="${escapeHtml(t(lang, 'common.close'))}">${renderCloseSvg()}</button>
      </div>
    </div>
    <p id="pwa-install-hint" class="pwa-install-card__hint" data-ios-hint="${escapeHtml(t(lang, 'pwa.iosHint'))}" data-android-hint="${escapeHtml(t(lang, 'pwa.androidHint'))}" data-desktop-hint="${escapeHtml(t(lang, 'pwa.desktopHint'))}" data-inapp-hint="${escapeHtml(t(lang, 'pwa.inAppHint'))}" hidden>${escapeHtml(t(lang, 'pwa.iosHint'))}</p>
  </aside>

  <footer class="site-footer">
    <div class="container site-footer__compact">
      <div class="site-footer__top">
        <div class="site-footer__brand">
          <picture>
            <source srcset="/assets/vrap-icon.webp" type="image/webp">
            <img src="/assets/vrap-icon.png" alt="${escapeHtml(t(lang, 'meta.officialBadge'))}" width="28" height="28">
          </picture>
          <div>
            <p class="site-footer__title">${escapeHtml(t(lang, 'footer.brandName'))}</p>
            <p class="site-footer__disclaimer">${escapeHtml(t(lang, 'footer.disclaimerShort'))}</p>
          </div>
        </div>
        <div class="site-footer__actions">
          <p class="site-footer__freshness">${freshnessHtml}</p>
          <div class="site-footer__utils">
            <button type="button" id="pwa-reopen-btn" class="footer-util-btn pwa-reopen-btn">${escapeHtml(t(lang, 'footer.appCompactBtn'))}</button>
            <button type="button" id="vrap-consent-reopen" class="footer-util-btn consent-reopen-btn">${escapeHtml(t(lang, 'footer.consentCompactBtn'))}</button>
          </div>
        </div>
      </div>

      <nav class="site-footer__nav" aria-label="${escapeHtml(t(lang, 'footer.colPassengers'))}">
        <a href="/${escapeHtml(lang)}/"${activeNav === 'plan' ? ' aria-current="page"' : ''}>${escapeHtml(t(lang, 'nav.plan'))}</a>
        <a href="/${escapeHtml(lang)}/routes"${activeNav === 'routes' ? ' aria-current="page"' : ''}>${escapeHtml(t(lang, 'nav.routes'))}</a>
        <a href="/${escapeHtml(lang)}/alerts"${activeNav === 'alerts' ? ' aria-current="page"' : ''}>${escapeHtml(t(lang, 'nav.alerts'))}</a>
        <a href="/${escapeHtml(lang)}/info"${activeNav === 'info' && cleanSuffix !== '/privacy' && cleanSuffix !== '/terms' ? ' aria-current="page"' : ''}>${escapeHtml(t(lang, 'nav.info'))}</a>
        <a href="/${escapeHtml(lang)}/lost-found"${activeNav === 'lostFound' ? ' aria-current="page"' : ''}>${escapeHtml(t(lang, 'nav.lostFound'))}</a>
        <a href="/${escapeHtml(lang)}/contacts"${activeNav === 'contacts' ? ' aria-current="page"' : ''}>${escapeHtml(t(lang, 'nav.contacts'))}</a>
        <a href="/${escapeHtml(lang)}/privacy"${cleanSuffix === '/privacy' ? ' aria-current="page"' : ''}>${escapeHtml(t(lang, 'footer.privacyLink'))}</a>
        <a href="/${escapeHtml(lang)}/terms"${cleanSuffix === '/terms' ? ' aria-current="page"' : ''}>${escapeHtml(t(lang, 'footer.termsLink'))}</a>
        <a href="/${escapeHtml(lang)}/ai"${activeNav === 'ai' ? ' aria-current="page"' : ''}>${escapeHtml(t(lang, 'footer.developerMcpLink'))}</a>
        <a href="https://www.vrap.lt" target="_blank" rel="noopener noreferrer">${escapeHtml(t(lang, 'footer.officialSourceLink'))} ${renderExternalArrowSvg()}</a>
      </nav>

      <div class="site-footer__bottom">
        <p class="site-footer__copy">${escapeHtml(t(lang, 'footer.copyright', { year }))}</p>
        <p class="site-footer__credit">${renderFooterCredit(lang)}</p>
        <details class="site-footer__more">
          <summary>${escapeHtml(t(lang, 'footer.moreLinks'))}</summary>
          <div class="site-footer__more-body">
            <p>${escapeHtml(t(lang, 'footer.openDataAttribution'))}</p>
            <p>${escapeHtml(t(lang, 'footer.accessibilityNote'))}</p>
            <p>${escapeHtml(t(lang, 'footer.preservedLogoNote'))}</p>
            <p class="site-footer__more-links">
              <a href="/${escapeHtml(lang)}/info/menesiniai-bilietai">${escapeHtml(t(lang, 'footer.links.monthlyPasses'))}</a> ·
              <a href="/${escapeHtml(lang)}/info/aktuali-informacija">${escapeHtml(t(lang, 'footer.links.tariffs'))}</a> ·
              <a href="/${escapeHtml(lang)}/info/teisine-informacija">${escapeHtml(t(lang, 'footer.links.legal'))}</a> ·
              <a href="/${escapeHtml(lang)}/info/keleiviu-kontrole">${escapeHtml(t(lang, 'footer.links.ticketControl'))}</a> ·
              <a href="/${escapeHtml(lang)}/info/autobusu-nuoma">${escapeHtml(t(lang, 'footer.links.busRental'))}</a> ·
              <a href="/${escapeHtml(lang)}/info/apie-mus">${escapeHtml(t(lang, 'footer.links.aboutUs'))}</a> ·
              <a href="/skill.md" target="_blank" rel="noopener noreferrer">skill.md ${renderExternalArrowSvg()}</a> ·
              <a href="/llms.txt" target="_blank" rel="noopener noreferrer">llms.txt ${renderExternalArrowSvg()}</a> ·
              <a href="/.well-known/mcp.json" target="_blank" rel="noopener noreferrer">mcp.json ${renderExternalArrowSvg()}</a>
            </p>
          </div>
        </details>
      </div>
    </div>
  </footer>

  <aside id="vrap-cookie-consent" class="vrap-consent" role="region" aria-label="${escapeHtml(t(lang, 'consent.regionAria'))}" hidden>
    <div class="vrap-consent__inner">
      <div class="vrap-consent__copy">
        <strong class="vrap-consent__title">${escapeHtml(t(lang, 'consent.title'))}</strong>
        <p class="vrap-consent__summary">${escapeHtml(t(lang, 'consent.summary'))} <a href="/${escapeHtml(lang)}/privacy" class="vrap-consent__link">${escapeHtml(t(lang, 'consent.privacyLinkLabel'))}</a> · <a href="/${escapeHtml(lang)}/terms" class="vrap-consent__link">${escapeHtml(t(lang, 'consent.termsLinkLabel'))}</a></p>
        <p id="vrap-consent-gpc-note" class="vrap-consent__gpc" role="status" hidden>${escapeHtml(t(lang, 'consent.gpcActiveNote'))}</p>
      </div>
      <div class="vrap-consent__actions">
        <button type="button" id="vrap-consent-reject" class="btn vrap-consent__btn vrap-consent__btn--equal">${escapeHtml(t(lang, 'consent.rejectAll'))}</button>
        <button type="button" id="vrap-consent-accept" class="btn vrap-consent__btn vrap-consent__btn--equal">${escapeHtml(t(lang, 'consent.acceptAll'))}</button>
        <button type="button" id="vrap-consent-settings" class="btn btn--ghost vrap-consent__btn" aria-expanded="false" aria-controls="vrap-consent-details">${escapeHtml(t(lang, 'consent.settings'))}</button>
      </div>
    </div>
    <div id="vrap-consent-details" class="vrap-consent__details" hidden>
      <div class="vrap-consent__details-head">
        <strong>${escapeHtml(t(lang, 'consent.settings'))}</strong>
        <button type="button" class="btn btn--ghost btn--sm vrap-consent__close" data-mpro-action="close-settings" aria-label="${escapeHtml(t(lang, 'consent.close'))}">${renderCloseSvg()}</button>
      </div>
      <div class="vrap-consent__grid">
        <label class="vrap-consent__option is-locked">
          <input type="checkbox" checked disabled>
          <span><strong>${escapeHtml(t(lang, 'consent.necessaryLabel'))}</strong><small>${escapeHtml(t(lang, 'consent.necessaryDesc'))}</small></span>
        </label>
        <label class="vrap-consent__option" for="vrap-consent-functional">
          <input type="checkbox" id="vrap-consent-functional">
          <span><strong>${escapeHtml(t(lang, 'consent.functionalLabel'))}</strong><small>${escapeHtml(t(lang, 'consent.functionalDesc'))}</small></span>
        </label>
        <label class="vrap-consent__option" for="vrap-consent-analytics">
          <input type="checkbox" id="vrap-consent-analytics">
          <span><strong>${escapeHtml(t(lang, 'consent.analyticsLabel'))}</strong><small>${escapeHtml(t(lang, 'consent.analyticsDesc'))}</small></span>
        </label>
      </div>
      <div class="vrap-consent__details-foot">
        <button type="button" id="vrap-consent-save" class="btn btn--accent">${escapeHtml(t(lang, 'consent.save'))}</button>
      </div>
    </div>
  </aside>

  <nav class="mobile-bottom-nav" aria-label="${escapeHtml(t(lang, 'nav.mobileNavAria'))}">
    ${navItems
      .filter((item) => item.key !== 'lostFound')
      .map(
        (item) =>
          `<a class="mobile-bottom-nav__item${item.key === activeNav ? ' is-active' : ''}" href="${escapeHtml(item.href)}"${item.key === activeNav ? ' aria-current="page"' : ''}>${renderNavIcon(item.icon)}<span>${escapeHtml(item.label)}</span></a>`,
      )
      .join('')}
  </nav>

  ${pageData ? `<script type="application/json" id="vrap-page-data">${safeJsonForScript(pageData)}</script>` : ''}
  <script type="application/json" id="vrap-tracking-config">${safeJsonForScript(clientTrackPayload)}</script>
  <script src="${assetUrl('js/consent-tracking.js')}" defer></script>
  <script src="${assetUrl('js/app.js')}" defer></script>
</body>
</html>`;
}
