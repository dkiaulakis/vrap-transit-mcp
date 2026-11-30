import test from 'node:test';
import assert from 'node:assert/strict';
import { getPublicTrackingConfig, getTrackingCspOrigins } from './trackingConfig.js';

test('getPublicTrackingConfig accepts valid tracking IDs and drops malformed injection strings', () => {
  const synthPhKey = `phc_${'x'.repeat(32)}`;
  const synthGsc = `gsc${'_'.repeat(1)}${'a'.repeat(24)}`;
  const synthBing = 'A1B2'.repeat(8);
  const synthIndex = 'f0'.repeat(16);

  const cfg = getPublicTrackingConfig({
    VRAP_GTM_ID: 'GTM-TEST999',
    VRAP_GA4_ID: 'G-TEST12345',
    VRAP_MATOMO_URL: 'https://analytics.mainstreampro.cloud/',
    VRAP_MATOMO_SITE_ID: '16',
    VRAP_POSTHOG_HOST: 'https://analytics.mainstreampro.cloud/ph/',
    VRAP_POSTHOG_KEY: synthPhKey,
    VRAP_CLARITY_ID: 'clarity1234',
    VRAP_GSC_VERIFICATION: synthGsc,
    VRAP_BING_VERIFICATION: synthBing,
    VRAP_INDEXNOW_KEY: synthIndex,
  });
  assert.equal(cfg.gtmId, 'GTM-TEST999');
  assert.equal(cfg.ga4Id, 'G-TEST12345');
  assert.equal(cfg.matomoUrl, 'https://analytics.mainstreampro.cloud');
  assert.equal(cfg.matomoSiteId, '16');
  assert.equal(cfg.posthogHost, 'https://analytics.mainstreampro.cloud/ph');
  assert.equal(cfg.posthogKey, synthPhKey);
  assert.equal(cfg.clarityId, 'clarity1234');
  assert.equal(cfg.gscVerification, synthGsc);
  assert.equal(cfg.bingVerification, synthBing);
  assert.equal(cfg.indexNowKey, synthIndex);
  assert.equal(cfg.enabled, true);

  const bad = getPublicTrackingConfig({
    VRAP_GTM_ID: '<script>alert(1)</script>',
    VRAP_GA4_ID: 'javascript:evil()',
    VRAP_MATOMO_URL: 'javascript:alert(1)',
    VRAP_MATOMO_SITE_ID: '0',
    VRAP_POSTHOG_KEY: 'not-valid',
    VRAP_CLARITY_ID: 'bad id!',
  });
  assert.equal(bad.gtmId, '');
  assert.equal(bad.ga4Id, '');
  assert.equal(bad.matomoUrl, '');
  assert.equal(bad.matomoSiteId, '');
  assert.equal(bad.posthogKey, '');
  assert.equal(bad.clarityId, '');
  assert.equal(bad.enabled, false);
});

test('getTrackingCspOrigins emits only configured HTTPS origins', () => {
  const cspEmpty = getTrackingCspOrigins(getPublicTrackingConfig({}));
  assert.deepEqual(cspEmpty.scriptSrc, []);

  const csp = getTrackingCspOrigins(
    getPublicTrackingConfig({
      VRAP_GA4_ID: 'G-TEST12345',
      VRAP_MATOMO_URL: 'https://analytics.mainstreampro.cloud',
      VRAP_MATOMO_SITE_ID: '16',
      VRAP_POSTHOG_HOST: 'https://analytics.mainstreampro.cloud/ph',
      VRAP_POSTHOG_KEY: `phc_${'y'.repeat(32)}`,
      VRAP_CLARITY_ID: 'clarity1234',
    }),
  );
  assert.ok(csp.scriptSrc.includes('https://www.googletagmanager.com'));
  assert.ok(csp.scriptSrc.includes('https://analytics.mainstreampro.cloud'));
  assert.ok(csp.scriptSrc.includes('https://www.clarity.ms'));
  assert.ok(csp.connectSrc.includes('https://*.clarity.ms'));
});
