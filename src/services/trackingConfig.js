const GTM_ID_RE = /^GTM-[A-Z0-9]{4,12}$/;
const GA4_ID_RE = /^G-[A-Z0-9]{6,14}$/;
const SITE_ID_RE = /^[1-9]\d{0,5}$/;
const POSTHOG_KEY_RE = /^phc_[A-Za-z0-9_-]{20,80}$/;
const CLARITY_ID_RE = /^[a-z0-9]{6,20}$/i;
const GSC_TOKEN_RE = /^[A-Za-z0-9_-]{16,96}$/;
const BING_TOKEN_RE = /^[A-Za-z0-9_-]{16,96}$/;
const INDEXNOW_KEY_RE = /^[A-Za-z0-9-]{8,128}$/;

function cleanMatch(value, re) {
  const s = String(value || '').trim();
  return re.test(s) ? s : '';
}

function cleanHttpsOrigin(value, keepPath = false) {
  const s = String(value || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    const pathname = keepPath ? u.pathname.replace(/\/+$/, '') : '';
    return `${u.origin}${pathname}`;
  } catch {
    return '';
  }
}

function originOf(urlStr) {
  if (!urlStr) return '';
  try {
    return new URL(urlStr).origin;
  } catch {
    return '';
  }
}

/**
 * Parse and strictly validate public client-side telemetry, heatmap, and verification config from env.
 * Never returns secrets or server-side credentials.
 */
export function getPublicTrackingConfig(env = process.env) {
  const gtmId = cleanMatch(env.VRAP_GTM_ID, GTM_ID_RE);
  const ga4Id = cleanMatch(env.VRAP_GA4_ID, GA4_ID_RE);
  const matomoUrl = cleanHttpsOrigin(env.VRAP_MATOMO_URL, false);
  const matomoSiteId = cleanMatch(env.VRAP_MATOMO_SITE_ID, SITE_ID_RE);
  const posthogHost = cleanHttpsOrigin(env.VRAP_POSTHOG_HOST, true);
  const posthogKey = cleanMatch(env.VRAP_POSTHOG_KEY, POSTHOG_KEY_RE);
  const clarityId = cleanMatch(env.VRAP_CLARITY_ID, CLARITY_ID_RE);
  const gscVerification = cleanMatch(env.VRAP_GSC_VERIFICATION, GSC_TOKEN_RE);
  const bingVerification = cleanMatch(env.VRAP_BING_VERIFICATION, BING_TOKEN_RE);
  const indexNowKey = cleanMatch(env.VRAP_INDEXNOW_KEY, INDEXNOW_KEY_RE);

  const hasMatomo = Boolean(matomoUrl && matomoSiteId);
  const hasPosthog = Boolean(posthogHost && posthogKey);

  return {
    gtmId,
    ga4Id,
    matomoUrl: hasMatomo ? matomoUrl : '',
    matomoSiteId: hasMatomo ? matomoSiteId : '',
    posthogHost: hasPosthog ? posthogHost : '',
    posthogKey: hasPosthog ? posthogKey : '',
    clarityId,
    gscVerification,
    bingVerification,
    indexNowKey,
    enabled: Boolean(gtmId || ga4Id || hasMatomo || hasPosthog || clarityId),
  };
}

/**
 * Return unique HTTPS origins needed in Helmet CSP directives for configured consent-gated telemetry.
 */
export function getTrackingCspOrigins(cfg) {
  const scriptSrc = new Set();
  const connectSrc = new Set();
  const imgSrc = new Set();

  if (cfg?.gtmId || cfg?.ga4Id) {
    scriptSrc.add('https://www.googletagmanager.com');
    scriptSrc.add('https://*.googletagmanager.com');
    connectSrc.add('https://www.googletagmanager.com');
    connectSrc.add('https://*.googletagmanager.com');
    connectSrc.add('https://www.google-analytics.com');
    connectSrc.add('https://analytics.google.com');
    connectSrc.add('https://region1.google-analytics.com');
    connectSrc.add('https://*.google-analytics.com');
    connectSrc.add('https://*.analytics.google.com');
    imgSrc.add('https://www.googletagmanager.com');
    imgSrc.add('https://*.googletagmanager.com');
    imgSrc.add('https://www.google-analytics.com');
    imgSrc.add('https://*.google-analytics.com');
    imgSrc.add('https://*.analytics.google.com');
  }
  if (cfg?.matomoUrl) {
    const o = originOf(cfg.matomoUrl);
    if (o) {
      scriptSrc.add(o);
      connectSrc.add(o);
      imgSrc.add(o);
    }
  }
  if (cfg?.posthogHost) {
    const o = originOf(cfg.posthogHost);
    if (o) {
      scriptSrc.add(o);
      connectSrc.add(o);
      imgSrc.add(o);
    }
  }
  if (cfg?.clarityId) {
    scriptSrc.add('https://www.clarity.ms');
    scriptSrc.add('https://scripts.clarity.ms');
    connectSrc.add('https://www.clarity.ms');
    connectSrc.add('https://*.clarity.ms');
    imgSrc.add('https://*.clarity.ms');
  }

  return {
    scriptSrc: [...scriptSrc],
    connectSrc: [...connectSrc],
    imgSrc: [...imgSrc],
  };
}
