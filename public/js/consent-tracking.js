(function () {
  'use strict';

  var STORAGE_KEY = 'vrap_cookie_consent_v2';
  var LEGACY_STORAGE_KEY = 'vrap_cookie_consent_v1';
  var CONSENT_VERSION = 2;
  var cfgEl = document.getElementById('vrap-tracking-config');
  var cfg = {};
  try {
    cfg = cfgEl ? JSON.parse(cfgEl.textContent || '{}') : {};
  } catch {
    cfg = {};
  }

  var banner = document.getElementById('vrap-cookie-consent');
  var details = document.getElementById('vrap-consent-details');
  var acceptBtn = document.getElementById('vrap-consent-accept');
  var rejectBtn = document.getElementById('vrap-consent-reject');
  var settingsBtn = document.getElementById('vrap-consent-settings');
  var saveBtn = document.getElementById('vrap-consent-save');
  var closeSettingsBtn = document.querySelector('[data-mpro-action="close-settings"]');
  var reopenBtn = document.getElementById('vrap-consent-reopen');
  var functionalCb = document.getElementById('vrap-consent-functional');
  var analyticsCb = document.getElementById('vrap-consent-analytics');
  var gpcNote = document.getElementById('vrap-consent-gpc-note');

  var loaded = { matomo: false, posthog: false, clarity: false, gtm: false, ga4: false, actions: false };

  function getSanitizedPageUrl() {
    try {
      var loc = window.location || {};
      var origin = loc.origin || (loc.protocol && loc.hostname ? loc.protocol + '//' + loc.hostname : '');
      var pathname = loc.pathname || '/';
      return origin ? origin + pathname : pathname;
    } catch {
      return '/';
    }
  }

  function hasTrackingConfigured() {
    return Boolean(cfg && (cfg.matomoUrl && cfg.matomoSiteId || cfg.posthogHost && cfg.posthogKey || cfg.gtmId || cfg.ga4Id || cfg.clarityId));
  }

  function setBannerOpen(isOpen) {
    if (banner) banner.hidden = !isOpen;
    if (document.documentElement) {
      document.documentElement.classList.toggle('has-consent-bar', Boolean(isOpen));
    }
  }

  function isGpcActive() {
    var navGpc =
      typeof navigator !== 'undefined' &&
      (navigator.globalPrivacyControl === true || navigator.globalPrivacyControl === '1');
    var docGpc = document.documentElement && document.documentElement.dataset && document.documentElement.dataset.gpc === '1';
    return Boolean(navGpc || docGpc);
  }

  function isSyntheticTraffic() {
    try {
      return /(?:^|;\s*)mpro_synthetic=1(?:;|$)/.test(document.cookie || '');
    } catch {
      return false;
    }
  }

  function ensureDataLayer() {
    window.dataLayer = window.dataLayer || [];
    if (typeof window.gtag !== 'function') {
      window.gtag = function gtag() {
        window.dataLayer.push(arguments);
      };
    }
  }

  function setDefaultConsentDenied() {
    ensureDataLayer();
    window.gtag('consent', 'default', {
      analytics_storage: 'denied',
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
      functionality_storage: 'denied',
      personalization_storage: 'denied',
      security_storage: 'granted',
      wait_for_update: 500,
    });
  }

  function readStoredConsent() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || !parsed.timestamp) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function writeConsentCookie(state) {
    try {
      var val = state.analytics ? 'analytics' : 'necessary';
      document.cookie =
        'gdpr_consent=' +
        val +
        '; Path=/; Max-Age=' +
        String(180 * 86400) +
        '; SameSite=Lax' +
        (window.location.protocol === 'https:' ? '; Secure' : '');
    } catch {
      // ignore
    }
  }

  function sanitizeConsent(input) {
    var gpc = isGpcActive();
    var src = input && typeof input === 'object' ? input : {};
    return {
      necessary: true,
      functional: Boolean(src.functional),
      analytics: Boolean(src.analytics),
      marketing: false,
      gpc: gpc,
      source: gpc ? 'gpc' : String(src.source || 'banner'),
      version: CONSENT_VERSION,
      timestamp: src.timestamp || new Date().toISOString(),
    };
  }

  function syncCheckboxesToState(state) {
    var s = state || { functional: false, analytics: false };
    var gpc = isGpcActive();
    if (functionalCb) functionalCb.checked = Boolean(s.functional);
    if (analyticsCb) analyticsCb.checked = Boolean(s.analytics);
    if (gpcNote) gpcNote.hidden = !gpc;
  }

  function clearNonEssentialCookies() {
    try {
      var names = document.cookie
        .split(';')
        .map(function (c) {
          return c.trim().split('=')[0];
        })
        .filter(Boolean);
      var dropRe = /^(?:_ga|_gid|_gat|_gcl_|_clck|_clsk|_pk_|ph_|mp_)/;
      var host = (window.location && window.location.hostname) || '';
      var domains = [''];
      if (host && host !== 'localhost' && !/^\d+(?:\.\d+){3}$/.test(host)) {
        domains.push(host);
        domains.push('.' + host);
        var parts = host.split('.');
        for (var p = 1; p < parts.length - 1; p += 1) {
          var parentDomain = parts.slice(p).join('.');
          domains.push(parentDomain);
          domains.push('.' + parentDomain);
        }
      }
      var secureSuffix =
        window.location && window.location.protocol === 'https:' ? '; Secure' : '';
      var expireBase =
        '=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax';
      for (var i = 0; i < names.length; i += 1) {
        if (dropRe.test(names[i])) {
          for (var d = 0; d < domains.length; d += 1) {
            var domainAttr = domains[d] ? '; Domain=' + domains[d] : '';
            document.cookie = names[i] + expireBase + domainAttr + secureSuffix;
          }
        }
      }
    } catch {
      // ignore
    }
  }

  function appendScriptOnce(src, asyncFlag) {
    var s = document.createElement('script');
    s.src = src;
    s.async = asyncFlag !== false;
    document.head.appendChild(s);
    return s;
  }

  function bindActionTracking() {
    if (loaded.actions) return;
    loaded.actions = true;
    var sendAction = function (evt) {
      var state = window.VRAP_CONSENT_STATE;
      if (!state || !state.analytics || isSyntheticTraffic()) return;
      var target = evt && evt.target && evt.target.closest ? evt.target.closest('[data-mpro-track-action]') : null;
      if (!target) return;
      var act = target.getAttribute('data-mpro-track-action');
      if (!act) return;
      var cat = target.getAttribute('data-mpro-track-category') || 'ui';
      var label = target.getAttribute('data-mpro-track-name') || '';
      if (Array.isArray(window._paq)) {
        window._paq.push(['trackEvent', cat, act, label]);
      }
      if (window.posthog && typeof window.posthog.capture === 'function') {
        window.posthog.capture(act, { category: cat, label: label });
      }
      if (typeof window.gtag === 'function') {
        window.gtag('event', act, { event_category: cat, event_label: label });
      }
      if (typeof window.clarity === 'function') {
        window.clarity('set', 'last_action', act);
      }
    };
    document.addEventListener('click', sendAction, { passive: true });
    document.addEventListener('submit', sendAction, { passive: true });
  }

  function loadMatomo() {
    if (loaded.matomo || !cfg.matomoUrl || !cfg.matomoSiteId) return;
    loaded.matomo = true;
    var u = cfg.matomoUrl.replace(/\/+$/, '') + '/';
    var _paq = (window._paq = window._paq || []);
    _paq.push(['disableCookies']);
    _paq.push(['setTrackerUrl', u + 'matomo.php']);
    _paq.push(['setSiteId', String(cfg.matomoSiteId)]);
    _paq.push(['setDoNotTrack', true]);
    _paq.push(['setCustomUrl', getSanitizedPageUrl()]);
    _paq.push(['trackPageView']);
    _paq.push(['enableLinkTracking']);
    appendScriptOnce(u + 'matomo.js', true);
  }

  function loadPosthog() {
    if (!cfg.posthogHost || !cfg.posthogKey) return;
    if (loaded.posthog) {
      if (window.posthog && typeof window.posthog.set_config === 'function') {
        window.posthog.set_config({
          disable_persistence: true,
          disable_session_recording: true,
          autocapture: false,
          enable_heatmaps: false,
          persistence: 'memory',
        });
      }
      if (window.posthog && typeof window.posthog.opt_in_capturing === 'function') {
        window.posthog.opt_in_capturing();
      }
      return;
    }
    loaded.posthog = true;
    var host = cfg.posthogHost.replace(/\/+$/, '');
    (function (doc, ph) {
      if (ph.__SV) return;
      window.posthog = ph;
      ph._i = [];
      ph.init = function (key, opts, alias) {
        function bind(target, name) {
          var parts = name.split('.');
          if (parts.length === 2) {
            target = target[parts[0]];
            name = parts[1];
          }
          target[name] = function () {
            target.push([name].concat(Array.prototype.slice.call(arguments, 0)));
          };
        }
        var script = doc.createElement('script');
        script.type = 'text/javascript';
        script.crossOrigin = 'anonymous';
        script.async = true;
        script.src = host + '/static/array.js';
        var first = doc.getElementsByTagName('script')[0];
        if (first && first.parentNode) {
          first.parentNode.insertBefore(script, first);
        } else {
          doc.head.appendChild(script);
        }
        var u = ph;
        if (typeof alias !== 'undefined') {
          u = ph[alias] = [];
        } else {
          alias = 'posthog';
        }
        u.people = u.people || [];
        var methods = 'init capture register register_once unregister identify reset opt_in_capturing opt_out_capturing set_config startSessionRecording stopSessionRecording'.split(' ');
        for (var i = 0; i < methods.length; i += 1) {
          bind(u, methods[i]);
        }
        ph._i.push([key, opts, alias]);
      };
      ph.__SV = 1;
    })(document, window.posthog || []);
    window.posthog.init(cfg.posthogKey, {
      api_host: host,
      person_profiles: 'identified_only',
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      enable_heatmaps: false,
      disable_session_recording: true,
      disable_persistence: true,
      persistence: 'memory',
      property_denylist: ['$ip', 'email', 'phone', 'name', '$initial_referrer', '$referrer'],
      opt_out_persistence_by_default: true,
      respect_dnt: true,
    });
    if (window.posthog && typeof window.posthog.capture === 'function') {
      window.posthog.capture('$pageview', { $current_url: getSanitizedPageUrl() });
    }
  }

  function loadClarity(consent) {
    if (!cfg.clarityId) return;
    var payload = {
      ad_Storage: 'denied',
      analytics_Storage: consent.analytics ? 'granted' : 'denied',
    };
    if (typeof window.clarity === 'function') {
      window.clarity('consentv2', payload);
      return;
    }
    if (loaded.clarity) return;
    loaded.clarity = true;
    window.clarity =
      window.clarity ||
      function () {
        (window.clarity.q = window.clarity.q || []).push(arguments);
      };
    window.clarity('consentv2', payload);
    appendScriptOnce('https://www.clarity.ms/tag/' + encodeURIComponent(cfg.clarityId), true);
  }

  function loadGoogleTags() {
    if (cfg.gtmId && !loaded.gtm) {
      loaded.gtm = true;
      window.dataLayer = window.dataLayer || [];
      window.dataLayer.push({ 'gtm.start': new Date().getTime(), event: 'gtm.js', page_location: getSanitizedPageUrl() });
      appendScriptOnce('https://www.googletagmanager.com/gtm.js?id=' + encodeURIComponent(cfg.gtmId), true);
    } else if (!cfg.gtmId && cfg.ga4Id && !loaded.ga4) {
      loaded.ga4 = true;
      ensureDataLayer();
      appendScriptOnce('https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(cfg.ga4Id), true);
      window.gtag('js', new Date());
      window.gtag('config', cfg.ga4Id, {
        anonymize_ip: true,
        allow_google_signals: false,
        allow_ad_personalization_signals: false,
        page_location: getSanitizedPageUrl(),
      });
    }
  }

  function applyConsent(state) {
    var clean = sanitizeConsent(state);
    window.VRAP_CONSENT_STATE = clean;
    ensureDataLayer();
    var analyticsGranted = clean.analytics ? 'granted' : 'denied';
    var funcGranted = clean.functional ? 'granted' : 'denied';
    window.gtag('consent', 'update', {
      analytics_storage: analyticsGranted,
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
      functionality_storage: funcGranted,
      personalization_storage: 'denied',
    });
    window.dataLayer.push({
      event: 'vrap_consent_updated',
      analytics_storage: analyticsGranted,
      ad_storage: 'denied',
      functionality_storage: funcGranted,
      personalization_storage: 'denied',
    });

    if (typeof window.clarity === 'function') {
      window.clarity('consentv2', {
        ad_Storage: 'denied',
        analytics_Storage: analyticsGranted,
      });
    }

    if (!clean.analytics || isSyntheticTraffic()) {
      if (!clean.analytics && typeof window.clarity === 'function') {
        try {
          window.clarity('consent', false);
        } catch {
          // ignore
        }
      }
      if (window.posthog) {
        try {
          if (typeof window.posthog.stopSessionRecording === 'function') {
            window.posthog.stopSessionRecording();
          }
          if (typeof window.posthog.set_config === 'function') {
            window.posthog.set_config({
              disable_persistence: true,
              disable_session_recording: true,
              persistence: 'memory',
            });
          }
          if (typeof window.posthog.opt_out_capturing === 'function') {
            window.posthog.opt_out_capturing();
          }
          if (window.posthog.persistence && typeof window.posthog.persistence.clear === 'function') {
            window.posthog.persistence.clear();
          }
        } catch {
          // ignore
        }
      }
      clearNonEssentialCookies();
      return;
    }

    loadMatomo();
    loadPosthog();
    loadClarity(clean);
    loadGoogleTags();
    bindActionTracking();
  }

  function saveAndApply(partial) {
    var clean = sanitizeConsent(partial);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
      if (typeof window.localStorage.removeItem === 'function') {
        window.localStorage.removeItem(LEGACY_STORAGE_KEY);
      }
    } catch {
      // ignore
    }
    writeConsentCookie(clean);
    syncCheckboxesToState(clean);
    if (details) details.hidden = true;
    if (settingsBtn) settingsBtn.setAttribute('aria-expanded', 'false');
    setBannerOpen(false);
    applyConsent(clean);
  }

  function closeSettingsWithoutSaving() {
    var stored = readStoredConsent();
    syncCheckboxesToState(stored || { functional: false, analytics: false });
    if (details) details.hidden = true;
    if (settingsBtn) settingsBtn.setAttribute('aria-expanded', 'false');
    if (!stored && banner && !hasTrackingConfigured()) {
      setBannerOpen(false);
    }
  }

  setDefaultConsentDenied();

  var existing = readStoredConsent();
  if (existing) {
    syncCheckboxesToState(existing);
    if (existing.analytics) {
      applyConsent(existing);
    } else {
      window.VRAP_CONSENT_STATE = sanitizeConsent(existing);
    }
  } else if (banner && hasTrackingConfigured()) {
    syncCheckboxesToState({ functional: false, analytics: false });
    setBannerOpen(true);
  }

  if (acceptBtn) {
    acceptBtn.addEventListener('click', function () {
      saveAndApply({ functional: true, analytics: true, marketing: false, source: 'banner_accept' });
    });
  }

  if (rejectBtn) {
    rejectBtn.addEventListener('click', function () {
      saveAndApply({ functional: false, analytics: false, marketing: false, source: 'banner_reject' });
    });
  }

  if (settingsBtn && details) {
    settingsBtn.addEventListener('click', function () {
      var willOpen = details.hidden;
      if (willOpen) {
        syncCheckboxesToState(readStoredConsent() || { functional: false, analytics: false });
        details.hidden = false;
        settingsBtn.setAttribute('aria-expanded', 'true');
      } else {
        closeSettingsWithoutSaving();
      }
    });
  }

  if (closeSettingsBtn) {
    closeSettingsBtn.addEventListener('click', function () {
      closeSettingsWithoutSaving();
    });
  }

  if (saveBtn) {
    saveBtn.addEventListener('click', function () {
      saveAndApply({
        functional: Boolean(functionalCb && functionalCb.checked),
        analytics: Boolean(analyticsCb && analyticsCb.checked),
        marketing: false,
        source: 'banner_custom',
      });
    });
  }

  if (reopenBtn && banner) {
    reopenBtn.addEventListener('click', function () {
      syncCheckboxesToState(readStoredConsent() || { functional: false, analytics: false });
      setBannerOpen(true);
      if (details) details.hidden = false;
      if (settingsBtn) settingsBtn.setAttribute('aria-expanded', 'true');
      if (settingsBtn && settingsBtn.focus) settingsBtn.focus();
    });
  }

  if (banner) {
    banner.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && details && !details.hidden) {
        closeSettingsWithoutSaving();
      }
    });
  }
})();
