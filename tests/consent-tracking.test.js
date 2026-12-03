import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { getTrackingCspOrigins } from '../src/services/trackingConfig.js';

const CONSENT_SCRIPT = fs.readFileSync(
  new URL('../public/js/consent-tracking.js', import.meta.url),
  'utf8',
);

function createConsentHarness(cfg, initialCookies = '') {
  const appendedScripts = [];
  const cookieWrites = [];
  let cookieJar = initialCookies;
  const storageMap = new Map();
  const listeners = new Map();

  function makeEl(id, extra = {}) {
    return {
      id,
      hidden: true,
      checked: false,
      attrs: {},
      dataset: {},
      classList: {
        _set: new Set(),
        toggle(cls, on) {
          if (on) this._set.add(cls);
          else this._set.delete(cls);
        },
        contains(cls) {
          return this._set.has(cls);
        },
      },
      setAttribute(k, v) {
        this.attrs[k] = String(v);
      },
      addEventListener(ev, fn) {
        if (!listeners.has(id)) listeners.set(id, {});
        listeners.get(id)[ev] = listeners.get(id)[ev] || [];
        listeners.get(id)[ev].push(fn);
      },
      focus() {},
      ...extra,
    };
  }

  const elements = {
    'vrap-tracking-config': makeEl('vrap-tracking-config', {
      textContent: JSON.stringify(cfg),
    }),
    'vrap-cookie-consent': makeEl('vrap-cookie-consent', { hidden: true }),
    'vrap-consent-details': makeEl('vrap-consent-details', { hidden: true }),
    'vrap-consent-accept': makeEl('vrap-consent-accept'),
    'vrap-consent-reject': makeEl('vrap-consent-reject'),
    'vrap-consent-settings': makeEl('vrap-consent-settings'),
    'vrap-consent-save': makeEl('vrap-consent-save'),
    'vrap-consent-reopen': makeEl('vrap-consent-reopen'),
    'vrap-consent-functional': makeEl('vrap-consent-functional'),
    'vrap-consent-analytics': makeEl('vrap-consent-analytics'),
    'vrap-consent-gpc-note': makeEl('vrap-consent-gpc-note'),
    '__close_settings__': makeEl('__close_settings__'),
  };

  const head = {
    appendChild(node) {
      if (node && node.tagName === 'SCRIPT') appendedScripts.push(node.src);
    },
  };

  const doc = {
    documentElement: makeEl('html'),
    head,
    get cookie() {
      return cookieJar;
    },
    set cookie(val) {
      cookieWrites.push(String(val));
      const kv = String(val).split(';')[0];
      const eq = kv.indexOf('=');
      const name = eq >= 0 ? kv.slice(0, eq).trim() : kv.trim();
      const value = eq >= 0 ? kv.slice(eq + 1) : '';
      const map = new Map();
      for (const pair of cookieJar.split(';').map((s) => s.trim()).filter(Boolean)) {
        const i = pair.indexOf('=');
        if (i >= 0) map.set(pair.slice(0, i), pair.slice(i + 1));
      }
      if (/Max-Age=0/i.test(String(val))) {
        map.delete(name);
      } else {
        map.set(name, value);
      }
      cookieJar = Array.from(map.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    },
    getElementById(id) {
      return elements[id] || null;
    },
    querySelector(sel) {
      if (sel === '[data-mpro-action="close-settings"]') {
        return elements['__close_settings__'];
      }
      return null;
    },
    querySelectorAll() {
      return [];
    },
    getElementsByTagName(tag) {
      if (tag === 'script') return [];
      return [];
    },
    createElement(tag) {
      return { tagName: String(tag).toUpperCase(), src: '', async: false };
    },
    addEventListener() {},
  };

  const win = {
    document: doc,
    location: { protocol: 'https:', hostname: 'vrap.mpro.site', origin: 'https://vrap.mpro.site', pathname: '/lt/', search: '?from=Namai+5&to=Darbas' },
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k),
    },
  };
  win.window = win;

  const sandbox = {
    window: win,
    document: doc,
    navigator: { globalPrivacyControl: false },
    URL,
    Date,
    JSON,
    encodeURIComponent,
  };
  vm.createContext(sandbox);
  vm.runInContext(CONSENT_SCRIPT, sandbox);

  return {
    win,
    doc,
    elements,
    storageMap,
    appendedScripts,
    cookieWrites,
    click(id) {
      const handlers = (listeners.get(id) || {}).click || [];
      for (const h of handlers) h();
    },
  };
}

test('getTrackingCspOrigins includes regional Google wildcard origins and Clarity origins', () => {
  const csp = getTrackingCspOrigins({
    gtmId: 'GTM-TEST123',
    ga4Id: 'G-TEST1234',
    clarityId: 'claritytest',
  });
  assert.ok(csp.scriptSrc.includes('https://*.googletagmanager.com'));
  assert.ok(csp.connectSrc.includes('https://*.googletagmanager.com'));
  assert.ok(csp.connectSrc.includes('https://*.google-analytics.com'));
  assert.ok(csp.connectSrc.includes('https://*.analytics.google.com'));
  assert.ok(csp.imgSrc.includes('https://*.google-analytics.com'));
  assert.ok(csp.imgSrc.includes('https://*.analytics.google.com'));
  assert.ok(csp.connectSrc.includes('https://*.clarity.ms'));
  assert.ok(csp.imgSrc.includes('https://*.clarity.ms'));
});

test('consent-tracking loads GTM single-loader + Clarity + vrap_consent_updated on Accept and revokes multi-domain cookies on Reject', () => {
  const harness = createConsentHarness(
    { gtmId: 'GTM-TEST123', ga4Id: 'G-TEST1234', clarityId: 'claritytest' },
    '_ga=GA1.2.1.1; _ga_ABC123=GS1.1.1.0; _clck=123; _clsk=456; ph_test_posthog=%7B%7D',
  );

  // Pre-consent: default denied set, banner open, zero external tag scripts injected
  assert.equal(harness.elements['vrap-cookie-consent'].hidden, false);
  assert.equal(harness.appendedScripts.length, 0);
  const firstEntry = harness.win.dataLayer[0];
  assert.equal(firstEntry[0], 'consent');
  assert.equal(firstEntry[1], 'default');
  assert.equal(firstEntry[2].analytics_storage, 'denied');

  // Accept consent
  harness.click('vrap-consent-accept');

  assert.equal(harness.appendedScripts.filter((u) => u.includes('googletagmanager.com/gtm.js?id=GTM-TEST123')).length, 1);
  assert.equal(harness.appendedScripts.filter((u) => u.includes('googletagmanager.com/gtag/js')).length, 0);
  assert.equal(harness.appendedScripts.filter((u) => u.includes('clarity.ms/tag/claritytest')).length, 1);

  const updatedEvent = harness.win.dataLayer.find(
    (entry) => entry && entry.event === 'vrap_consent_updated',
  );
  assert.ok(updatedEvent);
  assert.equal(updatedEvent.analytics_storage, 'granted');
  assert.equal(updatedEvent.ad_storage, 'denied', 'ad_storage must stay permanently denied on ad-free showcase');
  assert.equal(updatedEvent.personalization_storage, 'denied');
  assert.ok(harness.storageMap.has('vrap_cookie_consent_v2'), 'Consent v2 key must be persisted');

  // Revoke consent
  const clarityCalls = [];
  const phCalls = [];
  harness.win.clarity = (...args) => clarityCalls.push(args);
  harness.win.posthog = {
    stopSessionRecording: () => phCalls.push(['stopSessionRecording']),
    set_config: (cfg) => phCalls.push(['set_config', cfg]),
    opt_out_capturing: () => phCalls.push(['opt_out_capturing']),
    persistence: { clear: () => phCalls.push(['persistence.clear']) },
    reset: () => phCalls.push(['reset']),
  };
  harness.click('vrap-consent-reject');

  const revokeEvent = [...harness.win.dataLayer]
    .reverse()
    .find((entry) => entry && entry.event === 'vrap_consent_updated');
  assert.ok(revokeEvent);
  assert.equal(revokeEvent.analytics_storage, 'denied');
  assert.equal(revokeEvent.ad_storage, 'denied');

  assert.ok(clarityCalls.some((c) => c[0] === 'consent' && c[1] === false));
  assert.ok(
    clarityCalls.some(
      (c) => c[0] === 'consentv2' && c[1]?.analytics_Storage === 'denied',
    ),
  );
  assert.ok(phCalls.some((c) => c[0] === 'stopSessionRecording'));
  assert.ok(
    phCalls.some(
      (c) =>
        c[0] === 'set_config' &&
        c[1]?.disable_persistence === true &&
        c[1]?.disable_session_recording === true &&
        c[1]?.persistence === 'memory',
    ),
  );
  assert.ok(phCalls.some((c) => c[0] === 'opt_out_capturing'));
  assert.ok(phCalls.some((c) => c[0] === 'persistence.clear'));
  assert.equal(phCalls.some((c) => c[0] === 'reset'), false);

  for (const name of ['_ga', '_ga_ABC123', '_clck', '_clsk', 'ph_test_posthog']) {
    assert.ok(
      harness.cookieWrites.some((w) => w.startsWith(`${name}=;`) && !w.includes('Domain=')),
      `expected host-only expiration for ${name}`,
    );
    assert.ok(
      harness.cookieWrites.some((w) => w.startsWith(`${name}=;`) && w.includes('Domain=.vrap.mpro.site')),
      `expected .vrap.mpro.site expiration for ${name}`,
    );
    assert.ok(
      harness.cookieWrites.some((w) => w.startsWith(`${name}=;`) && w.includes('Domain=.mpro.site')),
      `expected .mpro.site expiration for ${name}`,
    );
  }
});

test('consent-tracking enforces zero-PII mode on PostHog, Matomo, and GA4 after Accept', () => {
  const harness = createConsentHarness({
    matomoUrl: 'https://analytics.mainstreampro.cloud',
    matomoSiteId: '16',
    posthogHost: 'https://analytics.mainstreampro.cloud',
    posthogKey: 'phc_TestKey1234567890123456',
    ga4Id: 'G-TEST1234',
  });

  harness.click('vrap-consent-accept');

  // Matomo must disableCookies and strip query params (?from=Namai 5&to=Darbas)
  assert.ok(Array.isArray(harness.win._paq));
  assert.ok(harness.win._paq.some((cmd) => cmd[0] === 'disableCookies'), 'Matomo must push disableCookies');
  assert.ok(harness.win._paq.some((cmd) => cmd[0] === 'setDoNotTrack' && cmd[1] === true));
  assert.ok(
    harness.win._paq.some((cmd) => cmd[0] === 'setCustomUrl' && cmd[1] === 'https://vrap.mpro.site/lt/'),
    'Matomo must strip search query PII via setCustomUrl',
  );

  // PostHog init must disable session recording, autocapture, heatmaps, and persist in memory only
  assert.ok(harness.win.posthog && Array.isArray(harness.win.posthog._i) && harness.win.posthog._i.length === 1);
  const phInitOpts = harness.win.posthog._i[0][1];
  assert.equal(phInitOpts.disable_session_recording, true);
  assert.equal(phInitOpts.autocapture, false);
  assert.equal(phInitOpts.enable_heatmaps, false);
  assert.equal(phInitOpts.persistence, 'memory');
  assert.equal(phInitOpts.capture_pageview, false);
  assert.ok(Array.isArray(phInitOpts.property_denylist) && phInitOpts.property_denylist.includes('$ip'));

  // Direct GA4 must disable signals/personalization and pass stripped pathname
  const gaConfig = harness.win.dataLayer.find((entry) => entry && entry[0] === 'config' && entry[1] === 'G-TEST1234');
  assert.ok(gaConfig);
  assert.equal(gaConfig[2].anonymize_ip, true);
  assert.equal(gaConfig[2].allow_google_signals, false);
  assert.equal(gaConfig[2].allow_ad_personalization_signals, false);
  assert.equal(gaConfig[2].page_location, 'https://vrap.mpro.site/lt/');
});

