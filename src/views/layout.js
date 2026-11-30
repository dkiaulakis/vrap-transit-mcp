import { ENDONYMS, OG_LOCALES, SUPPORTED_LANGS, formatHrefLangs, t } from '../i18n/index.js';
import { escapeHtml, safeJsonForScript } from './helpers.js';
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

function buildJsonLdGraph({ lang, baseUrl, breadcrumbs, extraSchemas = [] }) {
  const origin = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const agency = {
    '@type': 'TransitAgency',
    '@id': `${origin}/#agency`,
    name: 'SĮ „Vilniaus rajono autobusų parkas“',
    alternateName: t(lang, 'meta.siteName'),
    url: `${origin}/${lang}/`,
    logo: `${origin}/assets/vrap-logo.png`,
    telephone: '+37052371837',
    email: 'info@vrap.lt',
    address: {
      '@type': 'PostalAddress',
      streetAddress: 'Švenčionių g. 112',
      addressLocality: 'Nemenčinė',
      addressRegion: 'Vilniaus rajonas',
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
    publisher: { '@id': `${origin}/#agency` },
    potentialAction: {
      '@type': 'SearchAction',
      target: `${origin}/${lang}/?from={search_term_string}`,
      'query-input': 'required name=search_term_string',
    },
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

  const organization = {
    '@type': 'Organization',
    '@id': `${origin}/#organization`,
    name: agency.name,
    alternateName: agency.alternateName,
    url: origin,
    logo: agency.logo,
    telephone: agency.telephone,
    email: agency.email,
    address: agency.address,
  };
  return {
    '@context': 'https://schema.org',
    '@graph': [agency, organization, website, breadcrumbSchema, ...extraSchemas],
  };
}

/**
 * Render the complete accessible, mobile-first SSR HTML document shell.
 */
export function renderLayout({
  lang,
  title,
  description,
  pathname,
  activeNav = 'plan',
  baseUrl = DEFAULT_BASE_URL,
  emergencyStatus = null,
  topAlert = null,
  topAlerts = [],
  breadcrumbs = [],
  extraSchemas = [],
  bodyHtml = '',
  pageData = null,
}) {
  const origin = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const cleanSuffix = stripLangPrefix(pathname);
  const canonicalUrl = `${origin}/${lang}${cleanSuffix}`;
  const hrefLangs = formatHrefLangs(pathname, origin);
  const ogLocale = OG_LOCALES[lang] || 'lt_LT';
  const navItems = buildNavItems(lang);
  const year = new Date().getUTCFullYear();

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
              ? `<button type="button" class="top-notice__nav top-notice__nav--prev" data-alert-prev aria-label="${escapeHtml(t(lang, 'alerts.carouselPrev'))}" title="${escapeHtml(t(lang, 'alerts.carouselPrev'))}">‹</button>`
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
                ? `<button type="button" class="top-notice__nav top-notice__nav--next" data-alert-next aria-label="${escapeHtml(t(lang, 'alerts.carouselNext'))}" title="${escapeHtml(t(lang, 'alerts.carouselNext'))}">›</button>
                   <a class="top-notice__counter tabular-nums" data-alert-counter href="/${escapeHtml(lang)}/alerts?active=1" title="${escapeHtml(t(lang, 'alerts.viewAll'))}">${escapeHtml(t(lang, 'alerts.carouselCounter', { current: 1, total: alertsList.length }))}</a>`
                : ''
            }
            <button type="button" class="top-notice__toggle" data-toggle-alert-bar aria-expanded="true" aria-controls="slim-top-alert-body" aria-label="${escapeHtml(t(lang, 'alerts.bannerCollapse'))}" title="${escapeHtml(t(lang, 'alerts.bannerCollapse'))}">
              <span class="top-notice__chevron" aria-hidden="true">▴</span>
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
            <span class="top-notice__expand-hint">${escapeHtml(t(lang, 'alerts.bannerExpand'))} <span aria-hidden="true">▾</span></span>
          </button>
        </div>
      </div>`
    : '';

  const jsonLd = buildJsonLdGraph({ lang, baseUrl: origin, breadcrumbs, extraSchemas });

  return `<!DOCTYPE html>
<html lang="${escapeHtml(lang)}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="text-scale" content="scale">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <meta name="robots" content="index, follow">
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
  <meta property="og:image" content="${escapeHtml(origin)}/assets/vrap-logo.png">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="${escapeHtml(title)}">
  <meta name="twitter:description" content="${escapeHtml(description)}">
  <meta name="twitter:image" content="${escapeHtml(origin)}/assets/vrap-logo.png">
  <meta name="theme-color" content="#0E4D44">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="default">
  <meta name="apple-mobile-web-app-title" content="VRAP Transit">
  <link rel="manifest" href="/manifest.webmanifest?lang=${escapeHtml(lang)}">
  <link rel="icon" type="image/png" href="/assets/vrap-icon.png">
  <link rel="apple-touch-icon" sizes="180x180" href="/assets/apple-touch-icon.png">
  <style id="critical-carousel">${CRITICAL_CAROUSEL_CSS}</style>
  <link rel="stylesheet" href="${assetUrl('css/app.css')}">
  <script type="application/ld+json">${safeJsonForScript(jsonLd)}</script>
</head>
<body data-lang="${escapeHtml(lang)}">
  <a class="skip-link" href="#main-content">${escapeHtml(t(lang, 'meta.skipToMain'))}</a>

  <header class="site-header">
    <div class="container site-header__inner">
      <a class="brand" href="/${escapeHtml(lang)}/" title="${escapeHtml(t(lang, 'nav.homeAria'))}">
        <img src="/assets/vrap-logo.png" alt="${escapeHtml(t(lang, 'footer.brandName'))}" width="132" height="40" class="brand__logo">
        <span class="brand__meta">
          <span class="brand__name">${escapeHtml(t(lang, 'meta.siteName'))}</span>
          <span class="brand__badge">${escapeHtml(t(lang, 'meta.officialBadge'))}</span>
        </span>
      </a>

      <nav class="desktop-nav" aria-label="Primary navigation">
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
        <summary class="lang-switcher__btn" aria-label="${escapeHtml(ENDONYMS[lang])} (${escapeHtml(lang.toUpperCase())}) — ${escapeHtml(t(lang, 'nav.languageSwitcherAria'))}">
          <svg class="lang-switcher__globe" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>
          <span class="lang-switcher__code">${escapeHtml(lang.toUpperCase())}</span>
          <span class="lang-switcher__label">${escapeHtml(ENDONYMS[lang])}</span>
          <span class="lang-switcher__chevron" aria-hidden="true">▾</span>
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
        <img src="/assets/icon-192.png" alt="" width="36" height="36" class="pwa-install-card__icon" aria-hidden="true">
        <div class="pwa-install-card__copy">
          <strong class="pwa-install-card__title">${escapeHtml(t(lang, 'pwa.installBannerTitle'))}</strong>
          <p class="pwa-install-card__sub">${escapeHtml(t(lang, 'pwa.installBannerSub'))}</p>
        </div>
      </div>
      <div class="pwa-install-card__actions">
        <button type="button" id="pwa-install-btn" class="btn btn--primary btn--sm" data-installed-label="${escapeHtml(t(lang, 'pwa.installedBadge'))}">${escapeHtml(t(lang, 'pwa.installBtn'))}</button>
        <button type="button" id="pwa-install-close" class="btn btn--ghost btn--sm" aria-label="${escapeHtml(t(lang, 'common.close'))}">×</button>
      </div>
    </div>
    <p id="pwa-install-hint" class="pwa-install-card__hint" data-ios-hint="${escapeHtml(t(lang, 'pwa.iosHint'))}" data-android-hint="${escapeHtml(t(lang, 'pwa.androidHint'))}" data-desktop-hint="${escapeHtml(t(lang, 'pwa.desktopHint'))}" data-inapp-hint="${escapeHtml(t(lang, 'pwa.inAppHint'))}" hidden>${escapeHtml(t(lang, 'pwa.iosHint'))}</p>
  </aside>

  <footer class="site-footer">
    <div class="container">
      <div class="site-footer__directory">
        <div>
          <h3>${escapeHtml(t(lang, 'footer.colPassengers'))}</h3>
          <ul class="site-footer__list">
            <li><a href="/${escapeHtml(lang)}/">${escapeHtml(t(lang, 'nav.plan'))}</a></li>
            <li><a href="/${escapeHtml(lang)}/routes">${escapeHtml(t(lang, 'nav.routes'))}</a></li>
            <li><a href="/${escapeHtml(lang)}/alerts">${escapeHtml(t(lang, 'nav.alerts'))}</a></li>
            <li><a href="/${escapeHtml(lang)}/lost-found">${escapeHtml(t(lang, 'nav.lostFound'))}</a></li>
            <li><a href="/${escapeHtml(lang)}/info/menesiniai-bilietai">${escapeHtml(t(lang, 'footer.links.monthlyPasses'))}</a></li>
            <li><a href="/${escapeHtml(lang)}/info/aktuali-informacija">${escapeHtml(t(lang, 'footer.links.tariffs'))}</a></li>
            <li><a href="/${escapeHtml(lang)}/info/teisine-informacija">${escapeHtml(t(lang, 'footer.links.legal'))}</a></li>
            <li><a href="/${escapeHtml(lang)}/info/keleiviu-kontrole">${escapeHtml(t(lang, 'footer.links.ticketControl'))}</a></li>
          </ul>
        </div>
        <div>
          <h3>${escapeHtml(t(lang, 'footer.colCompany'))}</h3>
          <ul class="site-footer__list">
            <li><a href="/${escapeHtml(lang)}/info">${escapeHtml(t(lang, 'nav.info'))}</a></li>
            <li><a href="/${escapeHtml(lang)}/info/autobusu-nuoma">${escapeHtml(t(lang, 'footer.links.busRental'))}</a></li>
            <li><a href="/${escapeHtml(lang)}/info/patalpu-nuoma">${escapeHtml(t(lang, 'footer.links.premisesRental'))}</a></li>
            <li><a href="/${escapeHtml(lang)}/info/apie-mus">${escapeHtml(t(lang, 'footer.links.aboutUs'))}</a></li>
            <li><a href="/${escapeHtml(lang)}/info/veikla">${escapeHtml(t(lang, 'footer.links.activityReports'))}</a></li>
            <li><a href="/${escapeHtml(lang)}/info/veiklos-sritys">${escapeHtml(t(lang, 'footer.links.euProjects'))}</a></li>
            <li><a href="/${escapeHtml(lang)}/info/viesieji-pirkimai">${escapeHtml(t(lang, 'footer.links.procurement'))}</a></li>
            <li><a href="/${escapeHtml(lang)}/info/aukcionai">${escapeHtml(t(lang, 'footer.links.auctions'))}</a></li>
            <li><a href="/${escapeHtml(lang)}/info/korupcijos-prevencija">${escapeHtml(t(lang, 'footer.links.antiCorruption'))}</a></li>
            <li><a href="/${escapeHtml(lang)}/info/karjera">${escapeHtml(t(lang, 'footer.links.careers'))}</a></li>
          </ul>
        </div>
        <div>
          <h3>${escapeHtml(t(lang, 'footer.colContacts'))}</h3>
          <ul class="site-footer__list">
            <li><a href="/${escapeHtml(lang)}/contacts">${escapeHtml(t(lang, 'nav.contacts'))}</a></li>
            <li><a href="tel:+37052371837">+370 5 237 1837 (${escapeHtml(t(lang, 'info.dispatchHeading'))})</a></li>
            <li><a href="tel:+37052381047">+370 5 238 1047 (${escapeHtml(t(lang, 'info.officeHeading'))})</a></li>
            <li><a href="mailto:info@vrap.lt">info@vrap.lt</a></li>
            <li><a href="/${escapeHtml(lang)}/ai">${escapeHtml(t(lang, 'footer.developerMcpLink'))}</a></li>
            <li><a href="/skill.md" target="_blank" rel="noopener noreferrer" aria-label="SKILL.md (${escapeHtml(t(lang, 'ai.opensNewTab'))})">skill.md ↗</a> · <a href="/llms.txt" target="_blank" rel="noopener noreferrer" aria-label="llms.txt (${escapeHtml(t(lang, 'ai.opensNewTab'))})">llms.txt ↗</a> · <a href="/.well-known/mcp.json" target="_blank" rel="noopener noreferrer" aria-label="mcp.json (${escapeHtml(t(lang, 'ai.opensNewTab'))})">mcp.json ↗</a></li>
          </ul>
        </div>
      </div>
      <div class="site-footer__inner">
        <div class="site-footer__brand">
          <img src="/assets/vrap-icon.png" alt="" width="36" height="36" aria-hidden="true">
          <div>
            <p class="site-footer__title">${escapeHtml(t(lang, 'footer.brandName'))}</p>
            <p class="site-footer__note">${escapeHtml(t(lang, 'footer.preservedLogoNote'))}</p>
          </div>
        </div>
        <div class="site-footer__meta">
          <p>${escapeHtml(t(lang, 'footer.openDataAttribution'))}</p>
          <p>${escapeHtml(t(lang, 'footer.accessibilityNote'))}</p>
          <p>${escapeHtml(t(lang, 'footer.copyright', { year }))}</p>
          <p class="site-footer__pwa"><button type="button" id="pwa-reopen-btn" class="btn btn--secondary btn--sm pwa-reopen-btn">${escapeHtml(t(lang, 'pwa.addIconFooter'))}</button></p>
        </div>
      </div>
    </div>
  </footer>

  <nav class="mobile-bottom-nav" aria-label="Mobile primary navigation">
    ${navItems
      .filter((item) => item.key !== 'lostFound')
      .map(
        (item) =>
          `<a class="mobile-bottom-nav__item${item.key === activeNav ? ' is-active' : ''}" href="${escapeHtml(item.href)}"${item.key === activeNav ? ' aria-current="page"' : ''}>${renderNavIcon(item.icon)}<span>${escapeHtml(item.label)}</span></a>`,
      )
      .join('')}
  </nav>

  ${pageData ? `<script type="application/json" id="vrap-page-data">${safeJsonForScript(pageData)}</script>` : ''}
  <script src="${assetUrl('js/app.js')}" defer></script>
</body>
</html>`;
}
