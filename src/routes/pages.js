import express from 'express';
import { DEFAULT_LANG, SUPPORTED_LANGS, formatHrefLangs, isSupportedLang, t } from '../i18n/index.js';
import { resolveTheme } from '../themes/registry.js';
import { getEmergencyStatus } from '../services/emergencyService.js';
import { getContactAvailability, getLostFoundTicket, submitLostFoundTicket } from '../services/lostFoundService.js';
import { resolveLostFoundEmailConfig } from '../services/lostFoundMailer.js';
import {
  createContactBurstLimiter,
  createRateLimiter,
  generateSyntheticRefCode,
  isSameOriginBrowserPost,
  resolveFormSigningKey,
  signFormToken,
  verifyLostFoundSubmission,
} from '../services/formSpamShield.js';
import { normalizeWalkRadiusM, planJourneyWithFallback, resolvePlaceWithFallback } from '../services/plannerEngine.js';
import { getVilniusNow, normalizeText } from '../utils/normalize.js';
import { renderLayout } from '../views/layout.js';
import { renderPrivacyPage, renderTermsPage } from '../views/legalPages.js';
import { buildPlannerFaqSchema, renderPlannerPage } from '../views/planner.js';
import { renderRouteDetailPage, renderRoutesListPage, renderStopDetailPage } from '../views/routes.js';
import { renderAlertsPage } from '../views/alerts.js';
import { renderContactsPage, VRAP_LOCATIONS } from '../views/contacts.js';
import { renderInfoPage, renderInfoSlugPage } from '../views/info.js';
import { PUBLIC_INFO_SLUGS } from '../views/infoPages.js';
import { renderLostFoundPage } from '../views/lostFound.js';
import { renderAiAssistantPage } from '../views/aiAssistant.js';
import { buildPublicAiSkillMarkdown } from '../services/aiSkillBuilder.js';
import { escapeHtml, pickCorridorTitle, pickTranslatedRecord } from '../views/helpers.js';
import { enrichAnnouncementsList } from '../services/announcementEnricher.js';
import { getPublicTrackingConfig } from '../services/trackingConfig.js';
import { getRouteDetailData, getStopDetailData, parseViaInput } from './api.js';

const MCP_TOOLS = [
  'plan_journey',
  'search_places',
  'resolve_address',
  'list_routes',
  'get_route_details',
  'get_stop_departures',
  'get_stop_qr',
  'list_announcements',
  'get_fares_and_passes',
  'get_company_info',
  'get_data_contradictions',
  'get_contact_availability',
  'submit_lost_found',
  'check_lost_found_status',
  'publish_announcement',
];

const MCP_RESOURCES = [
  'vrap://corridors',
  'vrap://routes',
  'vrap://tariffs/t3-410',
  'vrap://announcements/active',
  'vrap://info/contacts',
  'vrap://audit/contradictions',
];

const MCP_PROMPTS = [
  'plan_commute',
  'check_service_disruptions',
  'explain_fare_concessions',
  'assist_lost_found',
];

function getBaseUrl(opts) {
  return String(opts?.baseUrl || process.env.VRAP_BASE_URL || 'https://vrap.mpro.site').replace(/\/+$/, '');
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function getTopAlerts(db, lang, limit = 10) {
  const rows = db
    .prepare(
      `SELECT slug, severity, published_at, title_lt, translations_json
       FROM announcements
       WHERE is_active = 1
       ORDER BY CASE severity
         WHEN 'disruption' THEN 0
         WHEN 'schedule_change' THEN 1
         WHEN 'fare' THEN 2
         ELSE 3
       END, published_at DESC
       LIMIT ?`,
    )
    .all(limit);
  return rows.map((row) => {
    const tr = pickTranslatedRecord(row, lang);
    return {
      slug: row.slug,
      severity: row.severity,
      publishedAt: row.published_at,
      title: tr.title,
    };
  });
}

function toYmdDate(raw, fallback = '2026-11-30') {
  const m = String(raw || '').match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : fallback;
}

function subtractDaysYmd(ymd, days) {
  const ms = Date.parse(`${toYmdDate(ymd)}T00:00:00Z`);
  if (!Number.isFinite(ms)) return '2026-06-01';
  return new Date(ms - days * 86400000).toISOString().slice(0, 10);
}

function clampSitemapLastmod(raw, defaultLastmod) {
  const base = toYmdDate(defaultLastmod, new Date().toISOString().slice(0, 10));
  const ymd = toYmdDate(raw, base);
  const cutoff = subtractDaysYmd(base, 180);
  return ymd < cutoff ? base : ymd;
}

function getLatestSyncIso(db) {
  try {
    const syncRow = db.prepare('SELECT MAX(started_at) AS d FROM sync_runs').get();
    const annRow = db.prepare('SELECT MAX(updated_at) AS d FROM announcements').get();
    const pageRow = db.prepare('SELECT MAX(updated_at) AS d FROM site_pages').get();
    const dates = [syncRow?.d, annRow?.d, pageRow?.d].filter(Boolean).map(String).sort();
    if (dates.length > 0) return dates[dates.length - 1];
  } catch {
    // ignore fallback
  }
  return '2026-11-30T00:00:00Z';
}

function renderNotFoundPage(lang, baseUrl, emergencyStatus, req = null, trackingConfig = null, env = process.env) {
  const safeLang = isSupportedLang(lang) ? lang : DEFAULT_LANG;
  const theme = resolveTheme({ queryTheme: req?.query?.theme, env });
  return renderLayout({
    lang: safeLang,
    title: `404 — ${t(safeLang, 'meta.siteName')}`,
    description: t(safeLang, 'meta.descriptionHome'),
    pathname: `/${safeLang}/`,
    activeNav: '',
    baseUrl,
    emergencyStatus,
    gpc: req?.headers?.['sec-gpc'] === '1',
    trackingConfig,
    theme,
    bodyHtml: `<div class="container"><div class="card empty-state"><h1>404</h1><p>${escapeHtml(t(safeLang, 'common.errorGeneric'))}</p><a class="btn btn--primary" href="/${escapeHtml(safeLang)}/">${escapeHtml(t(safeLang, 'nav.homeAria'))}</a></div></div>`,
  });
}

/**
 * Create the AI & Search Engine Discovery router:
 * /<indexNowKey>.txt, /robots.txt, /sitemap.xml, /llms.txt, /llms-full.txt, /.well-known/mcp.json
 */
export function createDiscoveryRouter(db, opts = {}) {
  const router = express.Router();
  const baseUrl = getBaseUrl(opts);
  const trackingConfig = opts.trackingConfig || getPublicTrackingConfig(opts.env || process.env);

  if (trackingConfig.indexNowKey) {
    const key = trackingConfig.indexNowKey;
    router.get(`/${key}.txt`, (_req, res) => {
      return res.status(200).type('text/plain; charset=utf-8').send(key);
    });
  }

  router.get('/robots.txt', (_req, res) => {
    const body = [
      'User-agent: *',
      'Allow: /',
      '',
      'User-agent: GPTBot',
      'Allow: /',
      '',
      'User-agent: OAI-SearchBot',
      'Allow: /',
      '',
      'User-agent: ChatGPT-User',
      'Allow: /',
      '',
      'User-agent: ClaudeBot',
      'Allow: /',
      '',
      'User-agent: Claude-User',
      'Allow: /',
      '',
      'User-agent: PerplexityBot',
      'Allow: /',
      '',
      'User-agent: Google-Extended',
      'Allow: /',
      '',
      'User-agent: Bingbot',
      'Allow: /',
      '',
      'User-agent: CCBot',
      'Allow: /',
      '',
      'User-agent: Bytespider',
      'Allow: /',
      '',
      'User-agent: Applebot-Extended',
      'Allow: /',
      '',
      'User-agent: Amazonbot',
      'Allow: /',
      '',
      `Sitemap: ${baseUrl}/sitemap.xml`,
      `# AI Agent Skill (copy/paste or fetch): ${baseUrl}/skill.md`,
      `# LLMs manifest: ${baseUrl}/llms.txt`,
      `# Full reference: ${baseUrl}/llms-full.txt`,
      `# MCP 2.0 descriptor: ${baseUrl}/.well-known/mcp.json`,
      '',
    ].join('\n');
    return res.status(200).type('text/plain; charset=utf-8').send(body);
  });

  router.get('/sitemap.xml', (_req, res) => {
    const coreSuffixes = ['/', '/routes', '/alerts', '/info', '/contacts', '/lost-found', '/privacy', '/terms', '/ai'];
    const routes = db
      .prepare("SELECT route_id FROM routes WHERE COALESCE(agency_id, '53') != 'judu_vilnius' ORDER BY route_short_name ASC LIMIT 200")
      .all();
    const allowedInfoSlugs = new Set(PUBLIC_INFO_SLUGS);
    const pages = db
      .prepare('SELECT slug, updated_at FROM site_pages ORDER BY slug ASC LIMIT 100')
      .all()
      .filter((p) => allowedInfoSlugs.has(p.slug));
    const annUpdated = db.prepare('SELECT MAX(updated_at) AS d FROM announcements').get()?.d;
    const defaultLastmod = toYmdDate(getLatestSyncIso(db), '2026-11-30');
    const annLastmod = clampSitemapLastmod(annUpdated, defaultLastmod);
    const suffixLastmod = new Map();
    for (const s of coreSuffixes) {
      suffixLastmod.set(s, s === '/alerts' ? annLastmod : defaultLastmod);
    }
    for (const p of pages) {
      suffixLastmod.set(`/info/${encodeURIComponent(p.slug)}`, clampSitemapLastmod(p.updated_at, defaultLastmod));
    }

    const suffixes = [
      ...coreSuffixes,
      ...routes.map((r) => `/route/${encodeURIComponent(r.route_id)}`),
      ...pages.map((p) => `/info/${encodeURIComponent(p.slug)}`),
    ];

    const urlEntries = [];
    for (const suffix of suffixes) {
      const alternates = formatHrefLangs(suffix, baseUrl);
      const xhtmlLinks = alternates
        .map(
          (alt) =>
            `    <xhtml:link rel="alternate" hreflang="${escapeXml(alt.hreflang)}" href="${escapeXml(alt.href)}"/>`,
        )
        .join('\n');
      const lastmod = suffixLastmod.get(suffix) || defaultLastmod;

      for (const lang of SUPPORTED_LANGS) {
        const loc = `${baseUrl}/${lang}${suffix === '/' ? '/' : suffix}`;
        const priority = suffix === '/' ? '1.0' : coreSuffixes.includes(suffix) ? '0.8' : '0.6';
        urlEntries.push(
          `  <url>\n    <loc>${escapeXml(loc)}</loc>\n    <lastmod>${escapeXml(lastmod)}</lastmod>\n${xhtmlLinks}\n    <priority>${priority}</priority>\n  </url>`,
        );
      }
    }

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urlEntries.join('\n')}\n</urlset>\n`;
    return res.status(200).type('application/xml; charset=utf-8').send(xml);
  });

  router.get('/llms.txt', (_req, res) => {
    const routeCount = db.prepare("SELECT COUNT(*) AS c FROM routes WHERE COALESCE(agency_id, '53') != 'judu_vilnius'").get().c;
    const stopCount = db.prepare('SELECT COUNT(*) AS c FROM stops').get().c;
    const text = `# vrap.mpro.site — Independent Vilnius District Bus Showcase Planner

> Independent free multilingual public transit showcase journey planner built by Darius Kiaulakis using official public open data from vrap.lt and data.gov.lt, with Registrų Centras address search and an MCP 2.0 server. Not affiliated with SĮ „Vilniaus rajono autobusų parkas“.

- [Showcase Home (vrap.mpro.site)](${baseUrl}/): Door-to-door journey planner (${routeCount} bus routes, ${stopCount} stops, ${SUPPORTED_LANGS.length} languages: ${SUPPORTED_LANGS.join(', ')})
- [Official Transit Operator (vrap.lt)](https://www.vrap.lt/): Primary public carrier timetables and alerts source
- [AI Assistant Guide](${baseUrl}/lt/ai): Human copy/paste instructions and MCP setup
- [Privacy Policy](${baseUrl}/lt/privacy): GDPR / ePrivacy / LT ADTAI & ERI notice (zero-PII analytics in Darius Kiaulakis personal accounts)
- [Terms of Use](${baseUrl}/lt/terms): Independent showcase disclaimer and IP notice
- [AI Agent Skill (SKILL.md)](${baseUrl}/skill.md): Agent skill Markdown definition
- [MCP 2.0 Endpoint](${baseUrl}/mcp): JSON-RPC 2.0 transit tools endpoint
- [MCP Descriptor](${baseUrl}/.well-known/mcp.json): Tool, resource, and prompt manifest
- [Full AI Reference (llms-full.txt)](${baseUrl}/llms-full.txt): Complete corridor, tariff, and contradiction ledger reference

## Key Web Pages
- [Journey Planner (/{lang}/)](${baseUrl}/lt/): Door-to-door journey planner (up to 3 via stops, depart_at / arrive_by)
- [Routes & Corridors (/{lang}/routes)](${baseUrl}/lt/routes): 8 corridors and searchable route & stop timetables
- [Live Stop Board & QR Poster (/{lang}/stop/{stopId})](${baseUrl}/lt/stop/1001): Live stop departure board + printable SVG QR poster
- [Service Alerts (/{lang}/alerts)](${baseUrl}/lt/alerts): Synchronized disruptions, schedule changes, and fare notices from public vrap.lt announcements
- [Contacts & Map (/{lang}/contacts)](${baseUrl}/lt/contacts): Public operator dispatch & administration hours, requisites, and Nemencine facility map
- [Passenger Info & Tariffs (/{lang}/info)](${baseUrl}/lt/info): Monthly passes, T3-410 tariffs, contacts, rental, governance, and data discrepancy ledger (${PUBLIC_INFO_SLUGS.join(', ')})
- [Lost & Found (/{lang}/lost-found)](${baseUrl}/lt/lost-found): Operator dispatch hours and showcase inquiry forwarding to darius@kiaulakis.lt
- [Privacy & Terms (/{lang}/privacy)](${baseUrl}/lt/privacy): Zero-PII consent architecture and [Terms of Use](${baseUrl}/lt/terms)

## Public REST API Endpoints
- [GET /api/health](${baseUrl}/api/health): Service health, emergency mode, and dataset counts
- [GET /api/places/search](${baseUrl}/api/places/search?q=Nemencine): Unified GTFS stop & Registru Centras address search
- [GET|POST /api/plan](${baseUrl}/api/plan): Multi-leg transit routing with T3-410 fare calculation
- [GET /api/routes](${baseUrl}/api/routes): Corridors and filterable routes list
- [GET /api/routes/:routeId](${baseUrl}/api/routes/53-1): Route stop sequences, GeoJSON shapes, legacy charts, active alerts
- [GET /api/stops/:stopId](${baseUrl}/api/stops/1001): Stop departures for date and legacy charts
- [GET /api/stops/:stopId/qr.svg](${baseUrl}/api/stops/1001/qr.svg): Deterministic SVG QR poster
- [GET /api/announcements](${baseUrl}/api/announcements): Active and historical service announcements
- [GET /api/info](${baseUrl}/api/info): Company pages, monthly passes, T3-410 tariffs, and contradiction audit ledger
- [POST /api/lost-found & GET /api/lost-found/:refCode](${baseUrl}/lt/lost-found): Lost & Found intake and lookup
`;
    return res.status(200).type('text/plain; charset=utf-8').send(text);
  });

  router.get('/llms-full.txt', (_req, res) => {
    const corridors = db.prepare('SELECT slug, title_lt, route_numbers_json FROM corridors ORDER BY slug ASC').all();
    const tariffs = db.prepare('SELECT * FROM tariff_rules ORDER BY effective_from DESC').all();
    const contradictions = db.prepare('SELECT id, category, title, decision_taken, resolution_status FROM data_contradictions ORDER BY id ASC').all();
    const availability = getContactAvailability();

    const corridorLines = corridors
      .map((c) => `- ${c.title_lt} (${c.slug}): routes ${c.route_numbers_json}`)
      .join('\n');

    const tariffLines = tariffs
      .map(
        (tr) =>
          `- ${tr.code} (effective ${tr.effective_from}, ${tr.decision_ref}): ${tr.rate_per_km_eur} EUR/km, suburban min ${tr.min_suburban_eur} EUR, city flat ${tr.city_flat_eur} EUR. ${tr.description_lt}`,
      )
      .join('\n');

    const contradictionLines =
      contradictions.length > 0
        ? contradictions
            .map((c) => `- [${c.id}] (${c.category}) ${c.title} -> ${c.decision_taken} [${c.resolution_status}]`)
            .join('\n')
        : '- No open contradictions recorded.';

    const body = `# vrap.mpro.site — Full Technical & Passenger Showcase Reference

## Showcase Publisher vs. Official Transit Operator
- Independent Showcase Publisher: Darius Kiaulakis (${baseUrl}, darius@kiaulakis.lt) — owns only original software, multilingual UI, showcase branding, and domain
- Official Public Data Source & Transit Operator: SĮ „Vilniaus rajono autobusų parkas“ (https://www.vrap.lt, not affiliated)
- Depot Address: Švenčionių g. 112, Nemenčinė, Vilniaus r.
- Operator Dispatch Phone: ${availability.dispatch.phone} (daily ${availability.dispatch.hours.join(', ')})
- Operator Administration Phone: ${availability.office.phone} (Mon–Fri ${availability.office.hours.join(', ')})
- Operator Email: ${availability.email}
- Lost & Found Guidance: ${availability.guidance}

## Corridors
${corridorLines || '- Corridors populated after GTFS/VRAP ingest.'}

## Fares & Tariffs (T3-410)
${tariffLines || '- 0.09 EUR/km suburban, 1.00 EUR minimum suburban / city flat fare.'}

## MCP 2.0 Interface
- Endpoint: POST ${baseUrl}/mcp
- Protocol Version: 2025-03-26
- Transports: streamable-http, stdio
- Auth: readTools=public, writeTools=bearer
- AI Agent Skill (Markdown): ${baseUrl}/skill.md
- Human AI Guide: ${baseUrl}/lt/ai
- Tools (${MCP_TOOLS.length}): ${MCP_TOOLS.join(', ')}
- Resources (${MCP_RESOURCES.length}): ${MCP_RESOURCES.join(', ')}
- Prompts (${MCP_PROMPTS.length}): ${MCP_PROMPTS.join(', ')}

## Data Contradictions Audit Ledger
${contradictionLines}
`;
    return res.status(200).type('text/plain; charset=utf-8').send(body);
  });

  router.get('/skill.md', (_req, res) => {
    const routeCount = db.prepare("SELECT COUNT(*) AS c FROM routes WHERE COALESCE(agency_id, '53') != 'judu_vilnius'").get().c;
    const stopCount = db.prepare('SELECT COUNT(*) AS c FROM stops').get().c;
    const markdown = buildPublicAiSkillMarkdown({ baseUrl, routeCount, stopCount });
    return res.status(200).type('text/markdown; charset=utf-8').send(markdown);
  });

  router.get('/.well-known/mcp.json', (_req, res) => {
    return res.status(200).json({
      name: 'vrap-transit-mcp',
      protocolVersion: '2025-03-26',
      endpoint: `${baseUrl}/mcp`,
      skillUrl: `${baseUrl}/skill.md`,
      humanGuideUrl: `${baseUrl}/lt/ai`,
      transports: ['streamable-http', 'stdio'],
      auth: {
        readTools: 'public',
        writeTools: 'bearer',
      },
      tools: MCP_TOOLS,
      resources: MCP_RESOURCES,
      prompts: MCP_PROMPTS,
    });
  });

  router.get('/manifest.webmanifest', (req, res) => {
    const rawLang = String(req.query.lang || DEFAULT_LANG).trim().toLowerCase();
    const lang = isSupportedLang(rawLang) ? rawLang : DEFAULT_LANG;
    const manifest = {
      id: `/${lang}/`,
      name: `${t(lang, 'meta.siteName')} · ${t(lang, 'nav.plan')}`,
      short_name: 'vrap.mpro.site',
      description: t(lang, 'meta.descriptionHome'),
      lang,
      start_url: `/${lang}/?source=pwa`,
      scope: '/',
      display: 'standalone',
      display_override: ['standalone', 'minimal-ui'],
      orientation: 'any',
      theme_color: '#0E4D44',
      background_color: '#F4F8F7',
      icons: [
        { src: '/assets/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/assets/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/assets/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
      screenshots: [
        { src: '/assets/screenshot-mobile.png', sizes: '375x812', type: 'image/png', form_factor: 'narrow', label: t(lang, 'nav.plan') },
        { src: '/assets/screenshot-desktop.png', sizes: '1280x900', type: 'image/png', form_factor: 'wide', label: t(lang, 'meta.siteName') },
      ],
      shortcuts: [
        { name: t(lang, 'nav.plan'), short_name: t(lang, 'nav.plan'), url: `/${lang}/?source=pwa-shortcut` },
        { name: t(lang, 'nav.routes'), short_name: t(lang, 'nav.routes'), url: `/${lang}/routes` },
        { name: t(lang, 'nav.alerts'), short_name: t(lang, 'nav.alerts'), url: `/${lang}/alerts` },
        { name: t(lang, 'nav.lostFound'), short_name: t(lang, 'nav.lostFound'), url: `/${lang}/lost-found` },
      ],
    };
    return res
      .status(200)
      .set('Cache-Control', 'no-cache')
      .type('application/manifest+json; charset=utf-8')
      .send(JSON.stringify(manifest, null, 2));
  });

  router.get('/.well-known/assetlinks.json', (_req, res) => {
    const pkg = String(process.env.VRAP_ANDROID_PACKAGE_NAME || 'lt.vrap.transit').trim();
    const shaList = String(process.env.VRAP_ANDROID_ASSETLINKS_SHA256 || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const body =
      pkg && shaList.length > 0
        ? [
            {
              relation: ['delegate_permission/common.handle_all_urls'],
              target: {
                namespace: 'android_app',
                package_name: pkg,
                sha256_cert_fingerprints: shaList,
              },
            },
          ]
        : [];
    return res.status(200).set('Cache-Control', 'public, max-age=3600').json(body);
  });

  return router;
}

/**
 * Create the SSR multilingual HTML pages router.
 */
export function createPagesRouter(db, opts = {}) {
  const router = express.Router();
  const baseUrl = getBaseUrl(opts);
  const runtimeEnv = opts.env || process.env;
  const trackingConfig = opts.trackingConfig || getPublicTrackingConfig(runtimeEnv);
  const emailConfig = resolveLostFoundEmailConfig(runtimeEnv);
  const dataRefreshKey =
    String(runtimeEnv.VRAP_DATA_REFRESH_CADENCE || '').trim().toLowerCase() === 'daily'
      ? 'footer.refreshDaily'
      : 'footer.refreshPeriodic';
  const homeHtmlCache = new Map();
  const lostFoundLimiter = opts.lostFoundLimiter || createRateLimiter(opts.lostFoundRateLimit || { windowMs: 600_000, max: 15 });
  const contactLimiter = opts.contactLimiter || createContactBurstLimiter(opts.contactRateLimit || { windowMs: 3_600_000, max: 3 });
  const renderPage = (req, layoutOpts) => {
    const dataUpdatedAt = toYmdDate(getLatestSyncIso(db));
    const theme = layoutOpts?.theme || resolveTheme({ queryTheme: req?.query?.theme, env: runtimeEnv });
    return renderLayout({
      baseUrl,
      trackingConfig,
      gpc: req?.headers?.['sec-gpc'] === '1',
      dateModified: dataUpdatedAt,
      dataUpdatedAt,
      dataRefreshKey,
      theme,
      ...layoutOpts,
    });
  };

  router.use(express.urlencoded({ extended: false }));

  router.get('/', (_req, res) => {
    return res.redirect(301, `/${DEFAULT_LANG}/`);
  });

  // Legacy vrap.lt URL redirects (preserve optional trailing slash)
  const legacyRootRedirects = {
    '/kontaktai': `/${DEFAULT_LANG}/contacts`,
    '/tvarkarasciai': `/${DEFAULT_LANG}/routes`,
    '/apie-mus': `/${DEFAULT_LANG}/info/apie-mus`,
    '/autobusu-nuoma': `/${DEFAULT_LANG}/info/autobusu-nuoma`,
    '/patalpu-nuoma': `/${DEFAULT_LANG}/info/patalpu-nuoma`,
    '/menesiniai-bilietai': `/${DEFAULT_LANG}/info/menesiniai-bilietai`,
    '/aktuali-informacija': `/${DEFAULT_LANG}/info/aktuali-informacija`,
    '/keleiviu-kontrole': `/${DEFAULT_LANG}/info/keleiviu-kontrole`,
    '/korupcijos-prevencija': `/${DEFAULT_LANG}/info/korupcijos-prevencija`,
    '/teisine-informacija': `/${DEFAULT_LANG}/info/teisine-informacija`,
    '/veiklos-sritys': `/${DEFAULT_LANG}/info/veiklos-sritys`,
  };
  for (const [legacyPath, targetPath] of Object.entries(legacyRootRedirects)) {
    router.get([legacyPath, `${legacyPath}/`], (_req, res) => res.redirect(302, targetPath));
  }

  const apieMusSubRedirects = new Set(['veikla', 'viesieji-pirkimai', 'karjera', 'aukcionai']);
  router.get(['/apie-mus/:sub', '/apie-mus/:sub/'], (req, res, next) => {
    const sub = String(req.params.sub || '').trim().toLowerCase();
    if (apieMusSubRedirects.has(sub)) {
      return res.redirect(302, `/${DEFAULT_LANG}/info/${sub}`);
    }
    return next();
  });

  function requireValidLang(req, res, next) {
    const rawLang = String(req.params.lang || '').trim().toLowerCase();
    if (!isSupportedLang(rawLang)) {
      const emergencyStatus = getEmergencyStatus(db);
      return res.status(404).type('html').send(renderNotFoundPage(DEFAULT_LANG, baseUrl, emergencyStatus, req, trackingConfig));
    }
    req.lang = rawLang;
    return next();
  }

  async function renderPlannerHandler(req, res, next) {
    try {
      const lang = req.lang;
      const now = getVilniusNow();
      const isDefaultHome =
        !req.query.from &&
        !req.query.to &&
        !req.query.fromId &&
        !req.query.toId &&
        !req.query.via &&
        !req.query.mode &&
        !req.query.date &&
        !req.query.timeHm &&
        !req.query.walkRadiusM;
      const emergencyStatus = getEmergencyStatus(db);
      const topAlerts = getTopAlerts(db, lang);
      const gpcFlag = req?.headers?.['sec-gpc'] === '1' ? '1' : '0';
      const theme = resolveTheme({ queryTheme: req?.query?.theme, env: runtimeEnv });
      const homeCacheKey = isDefaultHome
        ? `${lang}:${theme.id}:${gpcFlag}:${now.dateStr}:${emergencyStatus?.mode || ''}:${topAlerts.length}:${topAlerts[0]?.slug || ''}`
        : null;
      if (homeCacheKey) {
        const hit = homeHtmlCache.get(homeCacheKey);
        if (hit && hit.expiresAt > Date.now()) {
          return res.status(200).type('html').send(hit.html);
        }
      }

      const corridors = db
        .prepare('SELECT slug, title_lt, title_json, route_numbers_json FROM corridors ORDER BY slug ASC')
        .all();
      const tariffRule = db.prepare('SELECT * FROM tariff_rules ORDER BY effective_from DESC LIMIT 1').get();

      const fromRaw = String(req.query.from || '').trim();
      const toRaw = String(req.query.to || '').trim();
      const fromId = String(req.query.fromId || '').trim();
      const toId = String(req.query.toId || '').trim();
      const mode = req.query.mode === 'arrive_by' ? 'arrive_by' : 'depart_at';
      const walkRadiusM = normalizeWalkRadiusM(req.query.walkRadiusM);
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '').trim())
        ? String(req.query.date).trim()
        : now.dateStr;
      const timeHm = /^\d{1,2}:\d{2}$/.test(String(req.query.timeHm || '').trim())
        ? String(req.query.timeHm).trim()
        : now.timeHm;

      let via = [];
      try {
        via = parseViaInput(req.query.via, req.query.viaStopover).slice(0, 3);
      } catch {
        via = [];
      }

      let planResult = null;
      if ((fromId || fromRaw) && (toId || toRaw)) {
        try {
          planResult = await planJourneyWithFallback(
            db,
            {
              from: fromId || fromRaw,
              to: toId || toRaw,
              via,
              mode,
              date,
              timeHm,
              walkRadiusM,
              limit: 8,
            },
            { fetchFn: opts.fetchFn }
          );
        } catch {
          planResult = { ok: false, error: 'planning_error', itineraries: [] };
        }
      }

      let resolvedFrom = planResult?.from || null;
      if (!resolvedFrom && (fromId || fromRaw)) {
        try {
          resolvedFrom = await resolvePlaceWithFallback(db, fromId || fromRaw, { walkRadiusM, fetchFn: opts.fetchFn });
        } catch {
          resolvedFrom = null;
        }
      }
      let resolvedTo = planResult?.to || null;
      if (!resolvedTo && (toId || toRaw)) {
        try {
          resolvedTo = await resolvePlaceWithFallback(db, toId || toRaw, { walkRadiusM, fetchFn: opts.fetchFn });
        } catch {
          resolvedTo = null;
        }
      }

      const routeCount = db.prepare("SELECT COUNT(*) AS c FROM routes WHERE COALESCE(agency_id, '53') != 'judu_vilnius'").get().c;
      const stopCount = db.prepare('SELECT COUNT(*) AS c FROM stops').get().c;
      const lastSyncIso = getLatestSyncIso(db);

      const bodyHtml = renderPlannerPage({
        lang,
        query: { from: fromRaw, to: toRaw, fromId, toId, via, mode, date, timeHm, walkRadiusM },
        now,
        planResult,
        resolvedFrom,
        resolvedTo,
        corridors,
        tariffRule,
        serviceMeta: { routeCount, stopCount, lastSyncIso },
        theme,
      });

      const html = renderPage(req, {
        lang,
        title: t(lang, 'meta.titleHome'),
        description: t(lang, 'meta.descriptionHome'),
        pathname: `/${lang}/`,
        activeNav: 'plan',
        baseUrl,
        emergencyStatus,
        topAlerts,
        breadcrumbs: [{ name: t(lang, 'nav.plan'), url: `/${lang}/` }],
        preloadImages: [{ href: theme.assets.busHero, type: 'image/webp' }],
        theme,
        extraSchemas: [buildPlannerFaqSchema(lang, tariffRule)],
        bodyHtml,
        pageData: {
          page: 'planner',
          lang,
          now,
          walkRadiusM: planResult?.walkRadiusM ?? walkRadiusM,
          itineraries: planResult?.itineraries || [],
          nearbyOriginStops: planResult?.nearbyOriginStops || [],
          from: resolvedFrom,
          to: resolvedTo,
          i18n: {
            loading: t(lang, 'planner.loading'),
            noRoutesTitle: t(lang, 'planner.noRoutesTitle'),
            noRoutesHint: t(lang, 'planner.noRoutesHint'),
            nextDayTomorrowTitle: t(lang, 'planner.nextDayTomorrowTitle'),
            nextDayTomorrowBody: t(lang, 'planner.nextDayTomorrowBody'),
            nextDayFutureTitle: t(lang, 'planner.nextDayFutureTitle'),
            nextDayFutureBody: t(lang, 'planner.nextDayFutureBody'),
            resultsHeading: t(lang, 'planner.resultsHeading'),
            directBadge: t(lang, 'planner.directBadge'),
            transfersBadge: t(lang, 'planner.transfersBadge'),
            minsUnit: t(lang, 'planner.minsUnit'),
            rideLeg: t(lang, 'planner.rideLeg'),
            transferLabel: t(lang, 'planner.transferLabel'),
            walkLeg: t(lang, 'planner.walkLeg'),
            stopoverAt: t(lang, 'planner.stopoverAt'),
            fullFare: t(lang, 'planner.fullFare'),
            halfFare: t(lang, 'planner.halfFare'),
            discount80: t(lang, 'planner.discount80'),
            studentFare: t(lang, 'planner.studentFare'),
            viewOnMap: t(lang, 'routes.viewOnMap'),
            stopTypeLabel: t(lang, 'planner.stopTypeLabel'),
            addressTypeLabel: t(lang, 'planner.addressTypeLabel'),
            cityConnectorBadge: t(lang, 'planner.cityConnectorBadge'),
            citySeparateTicketNote: t(lang, 'planner.citySeparateTicketNote'),
            vrapFareOnlyNote: t(lang, 'planner.vrapFareOnlyNote'),
            recentSearches: t(lang, 'planner.recentSearches'),
            snowToggleOn: t(lang, 'planner.snowToggleOn'),
            snowToggleOff: t(lang, 'planner.snowToggleOff'),
            busTrackGreeting: t(lang, 'planner.busTrackGreeting'),
            copiedBtn: t(lang, 'ai.copiedBtn'),
            rideTrolleybusLeg: t(lang, 'planner.rideTrolleybusLeg'),
            boardGuidance: t(lang, 'planner.boardGuidance'),
            transferGuidance: t(lang, 'planner.transferGuidance'),
            transferSameStopGuidance: t(lang, 'planner.transferSameStopGuidance'),
            juduSchemaLink: t(lang, 'planner.juduSchemaLink'),
            juduGuidanceHint: t(lang, 'planner.juduGuidanceHint'),
            mapRouteHeading: t(lang, 'planner.mapRouteHeading'),
            mapOptionLabel: t(lang, 'planner.mapOptionLabel'),
            mapStartLabel: t(lang, 'planner.mapStartLabel'),
            mapTransferLabel: t(lang, 'planner.mapTransferLabel'),
            mapEndLabel: t(lang, 'planner.mapEndLabel'),
            viaLabel: t(lang, 'planner.viaLabel'),
            removeVia: t(lang, 'planner.removeVia'),
            close: t(lang, 'common.close'),
            stopsCount: t(lang, 'planner.stopsCount'),
            inlineAlertTitle: t(lang, 'planner.inlineAlertTitle'),
            overrideNotice: t(lang, 'routes.overrideNotice'),
            estimatedFare: t(lang, 'planner.estimatedFare'),
            walkRadiusLabel: t(lang, 'planner.walkRadiusLabel'),
            walkRadiusExact: t(lang, 'planner.walkRadiusExact'),
            walkRadiusOption: t(lang, 'planner.walkRadiusOption'),
            walkRadiusKmOption: t(lang, 'planner.walkRadiusKmOption'),
            nearbyStopsTitle: t(lang, 'planner.nearbyStopsTitle'),
            nearbyStopsSub: t(lang, 'planner.nearbyStopsSub'),
            locateStopBtn: t(lang, 'planner.locateStopBtn'),
            mapFocusBoarding: t(lang, 'planner.mapFocusBoarding'),
            mapFocusNearby: t(lang, 'planner.mapFocusNearby'),
            mapFocusRoute: t(lang, 'planner.mapFocusRoute'),
            mapFocusDest: t(lang, 'planner.mapFocusDest'),
            nearbyBoardingBadge: t(lang, 'planner.nearbyBoardingBadge'),
            platformsCount: t(lang, 'planner.platformsCount'),
            nearestStopMeta: t(lang, 'planner.nearestStopMeta'),
            settlementTypeLabel: t(lang, 'planner.settlementTypeLabel'),
            streetTypeLabel: t(lang, 'planner.streetTypeLabel'),
            placeTypeLabel: t(lang, 'planner.placeTypeLabel'),
            businessTypeLabel: t(lang, 'planner.businessTypeLabel'),
            openGoogleMaps: t(lang, 'planner.openGoogleMaps'),
            moreOptionsToggle: t(lang, 'planner.moreOptionsToggle'),
            detailsToggle: t(lang, 'planner.detailsToggle'),
            nearbyStopsToggle: t(lang, 'planner.nearbyStopsToggle'),
            alertsCompact: t(lang, 'planner.alertsCompact'),
            mapToggleShow: t(lang, 'planner.mapToggleShow'),
            mapToggleHide: t(lang, 'planner.mapToggleHide'),
            mapLegendDirection: t(lang, 'planner.mapLegendDirection'),
            mapExpand: t(lang, 'planner.mapExpand'),
            mapReduce: t(lang, 'planner.mapReduce'),
            openExternalMap: t(lang, 'routes.openExternalMap'),
            colRoutes: t(lang, 'routes.colRoutes'),
            colNextDepartures: t(lang, 'routes.colNextDepartures'),
            locateOnMap: t(lang, 'routes.locateOnMap'),
            planFromHere: t(lang, 'routes.planFromHere'),
            currentStopBadge: t(lang, 'routes.currentStopBadge'),
          },
        },
      });

      if (homeCacheKey) {
        homeHtmlCache.set(homeCacheKey, { html, expiresAt: Date.now() + 60_000 });
      }
      return res.status(200).type('html').send(html);
    } catch (err) {
      return next(err);
    }
  }

  router.get('/:lang', requireValidLang, (req, res, next) => {
    if (req.path.endsWith('/')) return next();
    const qIdx = req.originalUrl.indexOf('?');
    const qs = qIdx >= 0 ? req.originalUrl.slice(qIdx) : '';
    return res.redirect(301, `/${req.lang}/${qs}`);
  });
  router.get('/:lang/', requireValidLang, renderPlannerHandler);

  router.get('/:lang/ai', requireValidLang, (req, res) => {
    const lang = req.lang;
    const emergencyStatus = getEmergencyStatus(db);
    const topAlerts = getTopAlerts(db, lang);
    const routeCount = db.prepare("SELECT COUNT(*) AS c FROM routes WHERE COALESCE(agency_id, '53') != 'judu_vilnius'").get().c;
    const stopCount = db.prepare('SELECT COUNT(*) AS c FROM stops').get().c;
    const skillMarkdown = buildPublicAiSkillMarkdown({ baseUrl, routeCount, stopCount });

    const theme = resolveTheme({ queryTheme: req?.query?.theme, env: runtimeEnv });
    const bodyHtml = renderAiAssistantPage({ lang, baseUrl, skillMarkdown, theme });
    const html = renderPage(req, {
      lang,
      theme,
      title: t(lang, 'meta.titleAi'),
      description: t(lang, 'meta.descriptionAi'),
      pathname: `/${lang}/ai`,
      activeNav: 'ai',
      baseUrl,
      emergencyStatus,
      topAlerts,
      breadcrumbs: [
        { name: t(lang, 'nav.plan'), url: `/${lang}/` },
        { name: t(lang, 'ai.title'), url: `/${lang}/ai` },
      ],
      bodyHtml,
      pageData: {
        page: 'ai',
        lang,
        i18n: {
          copiedBtn: t(lang, 'ai.copiedBtn'),
        },
      },
    });
    return res.status(200).type('html').send(html);
  });

  router.get('/:lang/routes', requireValidLang, (req, res) => {
    const lang = req.lang;
    const emergencyStatus = getEmergencyStatus(db);
    const topAlerts = getTopAlerts(db, lang);
    const activeCorridor = String(req.query.corridor || '').trim();
    const q = String(req.query.q || '').trim();
    const normQ = normalizeText(q);

    const corridors = db
      .prepare('SELECT slug, wp_page_id, title_lt, title_json, route_numbers_json, source_url, raw_notes_lt FROM corridors ORDER BY slug ASC')
      .all();

    const routes = db
      .prepare(
        `SELECT route_id, route_short_name, route_long_name, route_color, route_text_color, corridor_slug
         FROM routes
         WHERE COALESCE(agency_id, '53') != 'judu_vilnius'
           AND (? = '' OR corridor_slug = ?)
           AND (? = '' OR norm_name LIKE ? OR UPPER(route_short_name) LIKE UPPER(?))
         ORDER BY CAST(route_short_name AS INTEGER) ASC, route_short_name ASC`,
      )
      .all(activeCorridor, activeCorridor, q, `%${normQ}%`, `%${q}%`);

    const bodyHtml = renderRoutesListPage({ lang, corridors, routes, activeCorridor, q });
    const html = renderPage(req, {
      lang,
      title: t(lang, 'meta.titleRoutes'),
      description: t(lang, 'meta.descriptionRoutes'),
      pathname: `/${lang}/routes`,
      activeNav: 'routes',
      baseUrl,
      emergencyStatus,
      topAlerts,
      breadcrumbs: [
        { name: t(lang, 'nav.plan'), url: `/${lang}/` },
        { name: t(lang, 'nav.routes'), url: `/${lang}/routes` },
      ],
      bodyHtml,
    });
    return res.status(200).type('html').send(html);
  });

  router.get('/:lang/route/:id', requireValidLang, (req, res) => {
    const lang = req.lang;
    const emergencyStatus = getEmergencyStatus(db);
    const topAlerts = getTopAlerts(db, lang);
    const detail = getRouteDetailData(db, req.params.id);

    if (!detail) {
      const bodyHtml = renderRouteDetailPage({ lang, route: null });
      return res.status(404).type('html').send(
        renderPage(req, {
          lang,
          title: t(lang, 'routes.routeNotFound'),
          description: t(lang, 'meta.descriptionRoutes'),
          pathname: `/${lang}/route/${encodeURIComponent(req.params.id)}`,
          activeNav: 'routes',
          baseUrl,
          emergencyStatus,
          topAlerts,
          bodyHtml,
        }),
      );
    }

    const routeLabel = `${detail.route.route_short_name} — ${detail.route.route_long_name}`;
    const breadcrumbs = [
      { name: t(lang, 'nav.plan'), url: `/${lang}/` },
      { name: t(lang, 'nav.routes'), url: `/${lang}/routes` },
    ];
    if (detail.corridor) {
      breadcrumbs.push({
        name: pickCorridorTitle(detail.corridor, lang),
        url: `/${lang}/routes?corridor=${encodeURIComponent(detail.corridor.slug)}`,
      });
    }
    breadcrumbs.push({
      name: detail.route.route_short_name,
      url: `/${lang}/route/${encodeURIComponent(detail.route.route_id)}`,
    });

    const enrichedAnnouncements = enrichAnnouncementsList(db, detail.announcements, lang);
    const bodyHtml = renderRouteDetailPage({
      lang,
      route: detail.route,
      corridor: detail.corridor,
      directions: detail.directions,
      legacyCharts: detail.legacyCharts,
      announcements: enrichedAnnouncements,
      changeComparison: detail.changeComparison,
    });

    const html = renderPage(req, {
      lang,
      title: t(lang, 'meta.titleRouteDetail', { route: routeLabel }),
      description: `${routeLabel} — ${t(lang, 'meta.descriptionRoutes')}`,
      pathname: `/${lang}/route/${encodeURIComponent(detail.route.route_id)}`,
      activeNav: 'routes',
      baseUrl,
      emergencyStatus,
      topAlerts,
      breadcrumbs,
      bodyHtml,
      pageData: {
        page: 'route',
        lang,
        routeId: detail.route.route_id,
        route: {
          route_id: detail.route.route_id,
          route_short_name: detail.route.route_short_name,
          route_long_name: detail.route.route_long_name,
        },
        shapesGeoJson: detail.shapesGeoJson,
        changeComparison: detail.changeComparison,
        stops: detail.directions?.[0]?.stops || [],
        i18n: {
          mapToggleShow: t(lang, 'planner.mapToggleShow'),
          mapToggleHide: t(lang, 'planner.mapToggleHide'),
          mapLegendDirection: t(lang, 'planner.mapLegendDirection'),
          mapExpand: t(lang, 'planner.mapExpand'),
          mapReduce: t(lang, 'planner.mapReduce'),
          mapStartLabel: t(lang, 'planner.mapStartLabel'),
          mapEndLabel: t(lang, 'planner.mapEndLabel'),
          openGoogleMaps: t(lang, 'planner.openGoogleMaps'),
          openExternalMap: t(lang, 'routes.openExternalMap'),
          stopAddedBadge: t(lang, 'alerts.stopAddedBadge'),
          stopRemovedBadge: t(lang, 'alerts.stopRemovedBadge'),
          stopRelocatedBadge: t(lang, 'alerts.stopRelocatedBadge'),
          beforeLabel: t(lang, 'alerts.beforeLabel'),
          afterLabel: t(lang, 'alerts.afterLabel'),
          pendingGtfsStopNote: t(lang, 'alerts.pendingGtfsStopNote'),
          openRouteTimetable: t(lang, 'alerts.openRouteTimetable'),
        },
      },
    });
    return res.status(200).type('html').send(html);
  });

  router.get('/:lang/stop/:id', requireValidLang, (req, res) => {
    const lang = req.lang;
    const emergencyStatus = getEmergencyStatus(db);
    const topAlerts = getTopAlerts(db, lang);
    const detail = getStopDetailData(db, req.params.id, req.query.date);

    if (!detail) {
      const bodyHtml = renderStopDetailPage({ lang, stop: null, baseUrl });
      return res.status(404).type('html').send(
        renderPage(req, {
          lang,
          title: t(lang, 'routes.stopNotFound'),
          description: t(lang, 'meta.descriptionRoutes'),
          pathname: `/${lang}/stop/${encodeURIComponent(req.params.id)}`,
          activeNav: 'routes',
          baseUrl,
          emergencyStatus,
          topAlerts,
          bodyHtml,
        }),
      );
    }

    const bodyHtml = renderStopDetailPage({
      lang,
      stop: detail.stop,
      siblings: detail.siblings,
      nearbyStops: detail.nearbyStops,
      dateStr: detail.date,
      requestedDate: detail.requestedDate,
      fallbackApplied: detail.fallbackApplied,
      fallbackDaysAhead: detail.fallbackDaysAhead,
      groupedDepartures: detail.groupedDepartures,
      overrides: detail.overrides,
      legacyCharts: detail.legacyCharts,
      baseUrl,
    });

    const html = renderPage(req, {
      lang,
      title: t(lang, 'meta.titleStop', { stop: detail.stop.stop_name }),
      description: `${detail.stop.stop_name} — ${t(lang, 'meta.descriptionRoutes')}`,
      pathname: `/${lang}/stop/${encodeURIComponent(detail.stop.stop_id)}`,
      activeNav: 'routes',
      baseUrl,
      emergencyStatus,
      topAlerts,
      breadcrumbs: [
        { name: t(lang, 'nav.plan'), url: `/${lang}/` },
        { name: t(lang, 'nav.routes'), url: `/${lang}/routes` },
        { name: detail.stop.stop_name, url: `/${lang}/stop/${encodeURIComponent(detail.stop.stop_id)}` },
      ],
      bodyHtml,
      pageData: {
        page: 'stop',
        lang,
        stop: detail.stop,
        nearbyStops: (detail.nearbyStops || []).map((s) => ({
          ...s,
          url: `/${lang}/stop/${encodeURIComponent(s.stop_id)}`,
          planUrl: `/${lang}/?fromId=${encodeURIComponent(`stop:${s.stop_id}`)}&from=${encodeURIComponent(s.stop_name)}`,
        })),
        i18n: {
          currentStopBadge: t(lang, 'routes.currentStopBadge'),
          planFromHere: t(lang, 'routes.planFromHere'),
          colDirection: t(lang, 'routes.colDirection'),
          colRoutes: t(lang, 'routes.colRoutes'),
          colDistance: t(lang, 'routes.colDistance'),
          legendCurrent: t(lang, 'routes.legendCurrent'),
          legendSameName: t(lang, 'routes.legendSameName'),
          legendNearby: t(lang, 'routes.legendNearby'),
          openGoogleMaps: t(lang, 'planner.openGoogleMaps'),
          moreOptionsToggle: t(lang, 'planner.moreOptionsToggle'),
          detailsToggle: t(lang, 'planner.detailsToggle'),
          nearbyStopsToggle: t(lang, 'planner.nearbyStopsToggle'),
          alertsCompact: t(lang, 'planner.alertsCompact'),
          mapToggleShow: t(lang, 'planner.mapToggleShow'),
          mapToggleHide: t(lang, 'planner.mapToggleHide'),
          mapLegendDirection: t(lang, 'planner.mapLegendDirection'),
          mapExpand: t(lang, 'planner.mapExpand'),
          mapReduce: t(lang, 'planner.mapReduce'),
          openExternalMap: t(lang, 'routes.openExternalMap'),
          colNextDepartures: t(lang, 'routes.colNextDepartures'),
          locateOnMap: t(lang, 'routes.locateOnMap'),
        },
      },
    });
    return res.status(200).type('html').send(html);
  });

  router.get('/:lang/alerts', requireValidLang, (req, res) => {
    const lang = req.lang;
    const emergencyStatus = getEmergencyStatus(db);
    const topAlerts = getTopAlerts(db, lang);

    const activeParam = String(req.query.active || '').trim().toLowerCase();
    const activeFlag = activeParam === '1' || activeParam === 'true' ? 1 : -1;
    const severity = String(req.query.severity || '').trim();
    const safeSeverity = ['disruption', 'schedule_change', 'fare', 'info'].includes(severity) ? severity : '';
    const q = String(req.query.q || '').trim();

    let rows = db
      .prepare(
        `SELECT id, slug, published_at, updated_at, title_lt, summary_lt, body_html_lt,
                severity, affected_routes_json, affected_corridor, is_active, effective_from,
                effective_until, source_url, translations_json
         FROM announcements
         WHERE (? = -1 OR is_active = ?)
           AND (? = '' OR severity = ?)
         ORDER BY published_at DESC`,
      )
      .all(activeFlag, activeFlag, safeSeverity, safeSeverity);

    if (q) {
      const ql = q.toLowerCase();
      rows = rows.filter(
        (r) =>
          String(r.title_lt || '').toLowerCase().includes(ql) ||
          String(r.summary_lt || '').toLowerCase().includes(ql) ||
          String(r.affected_routes_json || '').toLowerCase().includes(ql),
      );
    }

    const enrichedRows = enrichAnnouncementsList(db, rows, lang);
    const alertMaps = {};
    for (const ann of enrichedRows) {
      if (ann.mapData) alertMaps[ann.slug] = ann.mapData;
    }

    const activeCount = db.prepare('SELECT COUNT(*) AS c FROM announcements WHERE is_active = 1').get().c;
    const bodyHtml = renderAlertsPage({
      lang,
      announcements: enrichedRows,
      activeCount,
      filters: { active: activeParam, severity: safeSeverity || 'all', q },
    });

    const html = renderPage(req, {
      lang,
      title: t(lang, 'meta.titleAlerts'),
      description: t(lang, 'meta.descriptionAlerts'),
      pathname: `/${lang}/alerts`,
      activeNav: 'alerts',
      baseUrl,
      emergencyStatus,
      topAlerts,
      breadcrumbs: [
        { name: t(lang, 'nav.plan'), url: `/${lang}/` },
        { name: t(lang, 'nav.alerts'), url: `/${lang}/alerts` },
      ],
      bodyHtml,
      pageData: {
        page: 'alerts',
        lang,
        alertMaps,
        i18n: {
          mapToggleShow: t(lang, 'planner.mapToggleShow'),
          mapToggleHide: t(lang, 'planner.mapToggleHide'),
          mapLegendDirection: t(lang, 'planner.mapLegendDirection'),
          mapExpand: t(lang, 'planner.mapExpand'),
          mapReduce: t(lang, 'planner.mapReduce'),
          openGoogleMaps: t(lang, 'planner.openGoogleMaps'),
          openExternalMap: t(lang, 'routes.openExternalMap'),
          stopAddedBadge: t(lang, 'alerts.stopAddedBadge'),
          stopRemovedBadge: t(lang, 'alerts.stopRemovedBadge'),
          stopRelocatedBadge: t(lang, 'alerts.stopRelocatedBadge'),
          beforeLabel: t(lang, 'alerts.beforeLabel'),
          afterLabel: t(lang, 'alerts.afterLabel'),
          pendingGtfsStopNote: t(lang, 'alerts.pendingGtfsStopNote'),
          openRouteTimetable: t(lang, 'alerts.openRouteTimetable'),
          openRouteMap: t(lang, 'alerts.openRouteMap'),
        },
      },
    });
    return res.status(200).type('html').send(html);
  });

  router.get('/:lang/info', requireValidLang, (req, res) => {
    const lang = req.lang;
    const emergencyStatus = getEmergencyStatus(db);
    const topAlerts = getTopAlerts(db, lang);

    const monthlyPasses = db.prepare('SELECT * FROM monthly_passes ORDER BY id ASC').all();
    const tariffRules = db.prepare('SELECT * FROM tariff_rules ORDER BY effective_from DESC').all();
    const sitePages = db.prepare('SELECT * FROM site_pages ORDER BY category ASC, slug ASC').all();
    const contradictions = db.prepare('SELECT * FROM data_contradictions ORDER BY id ASC').all();
    const auditMeta = db.prepare('SELECT * FROM site_audit_meta ORDER BY key ASC').all();

    const theme = resolveTheme({ queryTheme: req?.query?.theme, env: runtimeEnv });
    const bodyHtml = renderInfoPage({
      lang,
      monthlyPasses,
      tariffRules,
      sitePages,
      contradictions,
      auditMeta,
      theme,
    });

    const html = renderPage(req, {
      lang,
      theme,
      title: t(lang, 'meta.titleInfo'),
      description: t(lang, 'meta.descriptionInfo'),
      pathname: `/${lang}/info`,
      activeNav: 'info',
      baseUrl,
      emergencyStatus,
      topAlerts,
      breadcrumbs: [
        { name: t(lang, 'nav.plan'), url: `/${lang}/` },
        { name: t(lang, 'nav.info'), url: `/${lang}/info` },
      ],
      extraSchemas: [
        buildPlannerFaqSchema(lang, tariffRules[0] || null),
        {
          '@type': 'VideoObject',
          name: t(lang, 'info.videoHeading'),
          description: t(lang, 'info.videoTranscriptBody'),
          thumbnailUrl: `${baseUrl}${theme.assets.busHero}`,
          uploadDate: '2026-11-24T00:00:00+02:00',
          duration: 'PT36S',
          contentUrl: `${baseUrl}/media/vrap-explainer-lt.mp4`,
        },
      ],
      bodyHtml,
    });
    return res.status(200).type('html').send(html);
  });

  router.get('/:lang/contacts', requireValidLang, (req, res) => {
    const lang = req.lang;
    const emergencyStatus = getEmergencyStatus(db);
    const topAlerts = getTopAlerts(db, lang);
    const availability = getContactAvailability();
    const bodyHtml = renderContactsPage({ lang, availability });

    const html = renderPage(req, {
      lang,
      title: t(lang, 'meta.titleContacts'),
      description: t(lang, 'meta.descriptionContacts'),
      pathname: `/${lang}/contacts`,
      activeNav: 'contacts',
      baseUrl,
      emergencyStatus,
      topAlerts,
      breadcrumbs: [
        { name: t(lang, 'nav.plan'), url: `/${lang}/` },
        { name: t(lang, 'nav.contacts'), url: `/${lang}/contacts` },
      ],
      pageData: {
        page: 'contacts',
        lang,
        locations: [
          { ...VRAP_LOCATIONS.admin, title: t(lang, 'info.officeHeading'), hours: t(lang, 'info.officeHours') },
          { ...VRAP_LOCATIONS.depot, title: t(lang, 'info.dispatchHeading'), hours: t(lang, 'info.dispatchHours') },
        ],
        i18n: {
          copiedBtn: t(lang, 'ai.copiedBtn'),
          planToHere: t(lang, 'contacts.planToHere'),
          mapExpand: t(lang, 'planner.mapExpand'),
          mapReduce: t(lang, 'planner.mapReduce'),
          openGoogleMaps: t(lang, 'planner.openGoogleMaps'),
          openExternalMap: t(lang, 'routes.openExternalMap'),
        },
      },
      bodyHtml,
    });
    return res.status(200).type('html').send(html);
  });

  router.get('/:lang/kontaktai', requireValidLang, (req, res) => {
    return res.redirect(301, `/${req.lang}/contacts`);
  });

  router.get('/:lang/info/:slug', requireValidLang, (req, res) => {
    const lang = req.lang;
    const emergencyStatus = getEmergencyStatus(db);
    const topAlerts = getTopAlerts(db, lang);
    const slug = String(req.params.slug || '').trim();
    if (slug === 'kontaktai') {
      return res.redirect(301, `/${lang}/contacts`);
    }
    const page = db.prepare('SELECT * FROM site_pages WHERE slug = ?').get(slug);

    if (!page) {
      return res.status(404).type('html').send(renderNotFoundPage(lang, baseUrl, emergencyStatus, req, trackingConfig));
    }

    const monthlyPasses = db.prepare('SELECT * FROM monthly_passes ORDER BY id ASC').all();
    const tariffRules = db.prepare('SELECT * FROM tariff_rules ORDER BY effective_from DESC').all();
    const tr = pickTranslatedRecord(page, lang);
    const bodyHtml = renderInfoSlugPage({ lang, page, monthlyPasses, tariffRules });
    const html = renderPage(req, {
      lang,
      title: `${tr.title || page.slug} — ${t(lang, 'meta.siteName')}`,
      description: tr.summary || t(lang, 'meta.descriptionInfo'),
      pathname: `/${lang}/info/${encodeURIComponent(page.slug)}`,
      activeNav: 'info',
      baseUrl,
      emergencyStatus,
      topAlerts,
      breadcrumbs: [
        { name: t(lang, 'nav.plan'), url: `/${lang}/` },
        { name: t(lang, 'nav.info'), url: `/${lang}/info` },
        { name: tr.title || page.slug, url: `/${lang}/info/${encodeURIComponent(page.slug)}` },
      ],
      bodyHtml,
    });
    return res.status(200).type('html').send(html);
  });

  router.get('/:lang/lost-found', requireValidLang, (req, res) => {
    const lang = req.lang;
    const emergencyStatus = getEmergencyStatus(db);
    const topAlerts = getTopAlerts(db, lang);
    const availability = getContactAvailability();
    const todayStr = getVilniusNow().dateStr;
    const nowSec = Math.floor(Date.now() / 1000);
    const formToken = signFormToken({ key: resolveFormSigningKey(opts.env || process.env), nowSec });

    const lookupRef = String(req.query.ref || '').trim();
    const lookupAttempted = lookupRef.length > 0;
    const lookupTicket = lookupAttempted ? getLostFoundTicket(db, lookupRef) : null;

    const theme = resolveTheme({ queryTheme: req?.query?.theme, env: runtimeEnv });
    const redirectTo = emailConfig.redirectTo || 'darius@kiaulakis.lt';
    const bodyHtml = renderLostFoundPage({
      lang,
      availability,
      todayStr,
      lookupRef,
      lookupTicket,
      lookupAttempted,
      formToken,
      formLoadedAt: String(nowSec),
      isReadonly: emergencyStatus.mode === 'readonly',
      emailMode: emailConfig.mode,
      emailRedirectTo: redirectTo,
      theme,
    });

    const html = renderPage(req, {
      lang,
      theme,
      title: t(lang, 'meta.titleLostFound'),
      description: t(lang, 'meta.descriptionLostFound'),
      pathname: `/${lang}/lost-found`,
      activeNav: 'lostFound',
      baseUrl,
      emergencyStatus,
      topAlerts,
      breadcrumbs: [
        { name: t(lang, 'nav.plan'), url: `/${lang}/` },
        { name: t(lang, 'nav.lostFound'), url: `/${lang}/lost-found` },
      ],
      pageData: {
        page: 'lostFound',
        lang,
        i18n: {
          emailSentNote:
            emailConfig.mode === 'live'
              ? t(lang, 'lostFound.emailSentNote')
              : t(lang, 'lostFound.emailRedirectedNote', { email: redirectTo }),
          emailRedirectedNote: t(lang, 'lostFound.emailRedirectedNote', { email: redirectTo }),
          emailFallbackNote: t(lang, 'lostFound.emailFallbackNote'),
          sendEmailCopyBtn: t(lang, 'lostFound.sendEmailCopyBtn'),
          rateLimitedError: t(lang, 'lostFound.rateLimitedError'),
        },
      },
      bodyHtml,
    });
    return res.status(200).type('html').send(html);
  });

  router.post('/:lang/lost-found', requireValidLang, lostFoundLimiter, async (req, res) => {
    const lang = req.lang;
    if (!isSameOriginBrowserPost(req)) {
      return res.status(403).type('text/plain; charset=utf-8').send('403 Forbidden');
    }

    const emergencyStatus = getEmergencyStatus(db);
    const topAlerts = getTopAlerts(db, lang);
    const availability = getContactAvailability();
    const todayStr = getVilniusNow().dateStr;
    const nowSec = Math.floor(Date.now() / 1000);
    const formToken = signFormToken({ key: resolveFormSigningKey(opts.env || process.env), nowSec });

    let submittedTicket = null;
    let submitError = '';
    const formValues = req.body || {};

    const shield = verifyLostFoundSubmission(formValues, { env: opts.env || process.env });
    if (!shield.allow) {
      submittedTicket = {
        refCode: generateSyntheticRefCode(),
        status: 'submitted',
        emailStatus: 'recorded',
        itemCategory: String(formValues.itemCategory || 'other'),
        lostDate: String(formValues.lostDate || todayStr),
        description: String(formValues.description || ''),
      };
    } else {
      const burst = contactLimiter.check(formValues);
      if (!burst.allowed) {
        submitError = t(lang, 'lostFound.rateLimitedError');
      } else {
        try {
          const result = await submitLostFoundTicket(
            db,
            { ...formValues, lang },
            {
              clientIp: req.ip || req.socket?.remoteAddress || '',
              env: opts.env || process.env,
              sendMailFn: opts.sendMailFn,
            }
          );
          submittedTicket = result.ticket;
        } catch (err) {
          submitError =
            err?.name === 'ZodError'
              ? err.issues.map((i) => i.message).join('; ')
              : err.message || t(lang, 'common.errorGeneric');
        }
      }
    }

    const theme = resolveTheme({ queryTheme: req?.query?.theme, env: runtimeEnv });
    const redirectTo = emailConfig.redirectTo || 'darius@kiaulakis.lt';
    const bodyHtml = renderLostFoundPage({
      lang,
      availability,
      todayStr,
      submittedTicket,
      submitError,
      formToken,
      formLoadedAt: String(nowSec),
      formValues: submittedTicket ? {} : formValues,
      isReadonly: emergencyStatus.mode === 'readonly',
      emailMode: emailConfig.mode,
      emailRedirectTo: redirectTo,
      theme,
    });

    const html = renderPage(req, {
      lang,
      theme,
      title: t(lang, 'meta.titleLostFound'),
      description: t(lang, 'meta.descriptionLostFound'),
      pathname: `/${lang}/lost-found`,
      activeNav: 'lostFound',
      baseUrl,
      emergencyStatus,
      topAlerts,
      breadcrumbs: [
        { name: t(lang, 'nav.plan'), url: `/${lang}/` },
        { name: t(lang, 'nav.lostFound'), url: `/${lang}/lost-found` },
      ],
      pageData: {
        page: 'lostFound',
        lang,
        i18n: {
          emailSentNote:
            emailConfig.mode === 'live'
              ? t(lang, 'lostFound.emailSentNote')
              : t(lang, 'lostFound.emailRedirectedNote', { email: redirectTo }),
          emailRedirectedNote: t(lang, 'lostFound.emailRedirectedNote', { email: redirectTo }),
          emailFallbackNote: t(lang, 'lostFound.emailFallbackNote'),
          sendEmailCopyBtn: t(lang, 'lostFound.sendEmailCopyBtn'),
          rateLimitedError: t(lang, 'lostFound.rateLimitedError'),
        },
      },
      bodyHtml,
    });
    const statusCode = submittedTicket ? (shield.allow ? 201 : 200) : submitError === t(lang, 'lostFound.rateLimitedError') ? 429 : 400;
    return res.status(statusCode).type('html').send(html);
  });

  router.get('/:lang/privacy', requireValidLang, (req, res) => {
    const lang = req.lang;
    const emergencyStatus = getEmergencyStatus(db);
    const topAlerts = getTopAlerts(db, lang);
    const dataUpdatedAt = toYmdDate(getLatestSyncIso(db));
    const bodyHtml = renderPrivacyPage({
      lang,
      dataUpdatedAt,
      refreshCadenceText: t(lang, dataRefreshKey),
      lostFoundEmailMode: emailConfig.mode,
    });
    const html = renderPage(req, {
      lang,
      title: t(lang, 'meta.titlePrivacy'),
      description: t(lang, 'meta.descriptionPrivacy'),
      pathname: `/${lang}/privacy`,
      activeNav: 'info',
      baseUrl,
      emergencyStatus,
      topAlerts,
      breadcrumbs: [
        { name: t(lang, 'nav.plan'), url: `/${lang}/` },
        { name: t(lang, 'footer.privacyLink'), url: `/${lang}/privacy` },
      ],
      bodyHtml,
    });
    return res.status(200).type('html').send(html);
  });

  router.get('/:lang/terms', requireValidLang, (req, res) => {
    const lang = req.lang;
    const emergencyStatus = getEmergencyStatus(db);
    const topAlerts = getTopAlerts(db, lang);
    const dataUpdatedAt = toYmdDate(getLatestSyncIso(db));
    const bodyHtml = renderTermsPage({
      lang,
      dataUpdatedAt,
      refreshCadenceText: t(lang, dataRefreshKey),
    });
    const html = renderPage(req, {
      lang,
      title: t(lang, 'meta.titleTerms'),
      description: t(lang, 'meta.descriptionTerms'),
      pathname: `/${lang}/terms`,
      activeNav: 'info',
      baseUrl,
      emergencyStatus,
      topAlerts,
      breadcrumbs: [
        { name: t(lang, 'nav.plan'), url: `/${lang}/` },
        { name: t(lang, 'footer.termsLink'), url: `/${lang}/terms` },
      ],
      bodyHtml,
    });
    return res.status(200).type('html').send(html);
  });

  router.use('/:lang/*', requireValidLang, (req, res) => {
    const emergencyStatus = getEmergencyStatus(db);
    return res.status(404).type('html').send(renderNotFoundPage(req.lang, baseUrl, emergencyStatus, req, trackingConfig));
  });

  return router;
}
