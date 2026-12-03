import { t } from '../i18n/index.js';
import { escapeHtml } from './helpers.js';

function renderFreshnessPill(lang, dataUpdatedAt, refreshCadenceText) {
  const safeDate = escapeHtml(dataUpdatedAt || '');
  const label = safeDate
    ? escapeHtml(refreshCadenceText || '').replace('{date}', `<time datetime="${safeDate}">${safeDate}</time>`)
    : escapeHtml(refreshCadenceText || '');
  return `<p class="muted-note legal-meta"><strong>${escapeHtml(t(lang, 'legal.dataFreshnessLabel'))}:</strong> ${label}</p>`;
}

/**
 * Render the GDPR / ePrivacy / LT ADTAĮ & ERĮ compliant Privacy Policy page (/<lang>/privacy).
 */
export function renderPrivacyPage({
  lang,
  dataUpdatedAt = '',
  refreshCadenceText = '',
  lostFoundEmailMode = 'record',
}) {
  const redirectActive = lostFoundEmailMode === 'redirect';
  return `<div class="container">
    <header class="page-head">
      <div>
        <h1>${escapeHtml(t(lang, 'legal.privacyTitle'))}</h1>
        <p class="page-head__sub">${escapeHtml(t(lang, 'legal.privacySubtitle'))}</p>
        ${renderFreshnessPill(lang, dataUpdatedAt, refreshCadenceText)}
      </div>
    </header>

    <div class="legal-grid">
      <section class="card legal-card">
        <h2>${escapeHtml(t(lang, 'legal.controllerHeading'))}</h2>
        <p>${escapeHtml(t(lang, 'legal.controllerBody'))}</p>
        <ul class="legal-list">
          <li><strong>${escapeHtml(t(lang, 'legal.controllerNameLabel'))}:</strong> Darius Kiaulakis (<a href="https://vrap.mpro.site/${escapeHtml(lang)}/">vrap.mpro.site</a> · <a href="https://mpro.site" target="_blank" rel="noopener noreferrer">MPRO.site</a> · <a href="https://previd.io" target="_blank" rel="noopener noreferrer">PreVid.io</a>)</li>
          <li><strong>${escapeHtml(t(lang, 'legal.controllerEmailLabel'))}:</strong> <a href="mailto:darius@kiaulakis.lt">darius@kiaulakis.lt</a></li>
          <li><strong>${escapeHtml(t(lang, 'legal.scopeLabel'))}:</strong> ${escapeHtml(t(lang, 'legal.scopeIndependentText'))}</li>
        </ul>
      </section>

      <section class="card legal-card">
        <h2>${escapeHtml(t(lang, 'legal.legalBasesHeading'))}</h2>
        <p>${escapeHtml(t(lang, 'legal.legalBasesIntro'))}</p>
        <ul class="legal-list">
          <li>${escapeHtml(t(lang, 'legal.basisNecessary'))}</li>
          <li>${escapeHtml(t(lang, 'legal.basisConsent'))}</li>
          <li>${escapeHtml(t(lang, 'legal.basisLostFound'))}</li>
          <li>${escapeHtml(t(lang, 'legal.basisSecurity'))}</li>
        </ul>
      </section>

      <section class="card legal-card">
        <h2>${escapeHtml(t(lang, 'legal.analyticsHeading'))}</h2>
        <p>${escapeHtml(t(lang, 'legal.analyticsPersonalAccounts'))}</p>
        <ul class="legal-list">
          <li>${escapeHtml(t(lang, 'legal.analyticsZeroPii'))}</li>
          <li>${escapeHtml(t(lang, 'legal.analyticsNoAds'))}</li>
          <li>${escapeHtml(t(lang, 'legal.analyticsGpc'))}</li>
          <li>${escapeHtml(t(lang, 'legal.analyticsTransfers'))}</li>
        </ul>
        <p><a class="btn btn--secondary btn--sm" href="#vrap-consent-reopen">${escapeHtml(t(lang, 'consent.reopenFooter'))}</a></p>
      </section>

      <section class="card legal-card">
        <h2>${escapeHtml(t(lang, 'legal.storageTableHeading'))}</h2>
        <div class="table-scroll" tabindex="0" role="region" aria-label="${escapeHtml(t(lang, 'legal.storageTableHeading'))}">
          <table class="data-table">
            <thead>
              <tr>
                <th>${escapeHtml(t(lang, 'legal.storageColName'))}</th>
                <th>${escapeHtml(t(lang, 'legal.storageColCategory'))}</th>
                <th>${escapeHtml(t(lang, 'legal.storageColPurpose'))}</th>
                <th>${escapeHtml(t(lang, 'legal.storageColRetention'))}</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><code>vrap_cookie_consent_v2</code>, <code>gdpr_consent</code></td>
                <td>${escapeHtml(t(lang, 'consent.necessaryLabel'))}</td>
                <td>${escapeHtml(t(lang, 'legal.storageConsentPurpose'))}</td>
                <td>${escapeHtml(t(lang, 'legal.storage180d'))}</td>
              </tr>
              <tr>
                <td><code>vrap_a11y_*</code></td>
                <td>${escapeHtml(t(lang, 'consent.necessaryLabel'))}</td>
                <td>${escapeHtml(t(lang, 'legal.storageA11yPurpose'))}</td>
                <td>${escapeHtml(t(lang, 'legal.storageLocalBrowser'))}</td>
              </tr>
              <tr>
                <td><code>vrap_recent_searches</code></td>
                <td>${escapeHtml(t(lang, 'consent.functionalLabel'))}</td>
                <td>${escapeHtml(t(lang, 'legal.storageRecentPurpose'))}</td>
                <td>${escapeHtml(t(lang, 'legal.storageLocalBrowser'))}</td>
              </tr>
              <tr>
                <td>Matomo / PostHog / GA4 / Clarity</td>
                <td>${escapeHtml(t(lang, 'consent.analyticsLabel'))}</td>
                <td>${escapeHtml(t(lang, 'legal.storageAnalyticsPurpose'))}</td>
                <td>${escapeHtml(t(lang, 'legal.storageZeroPiiSession'))}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section class="card legal-card">
        <h2>${escapeHtml(t(lang, 'legal.emailForwardHeading'))}</h2>
        <p>${escapeHtml(t(lang, redirectActive ? 'legal.emailForwardRedirectBody' : 'legal.emailForwardRecordBody'))}</p>
        <p class="muted-note">${escapeHtml(t(lang, 'legal.emailForwardRetention'))}</p>
        <p><a class="btn btn--secondary btn--sm" href="https://www.vrap.lt" target="_blank" rel="noopener noreferrer">${escapeHtml(t(lang, 'footer.officialSourceLink'))} (vrap.lt)</a></p>
      </section>

      <section class="card legal-card">
        <h2>${escapeHtml(t(lang, 'legal.rightsHeading'))}</h2>
        <p>${escapeHtml(t(lang, 'legal.rightsBody'))}</p>
        <ul class="legal-list">
          <li><strong>GDPR / BDAR Reg. (EU) 2016/679:</strong> ${escapeHtml(t(lang, 'legal.rightsGdprArticles'))}</li>
          <li><strong>${escapeHtml(t(lang, 'legal.vdaiLabel'))}:</strong> <a href="https://vdai.lrv.lt/" target="_blank" rel="noopener noreferrer">vdai.lrv.lt</a> — ${escapeHtml(t(lang, 'legal.vdaiAddress'))}</li>
          <li><strong>${escapeHtml(t(lang, 'legal.aiDisclosureLabel'))}:</strong> ${escapeHtml(t(lang, 'legal.aiDisclosureShort'))}</li>
        </ul>
        <p class="muted-note">${escapeHtml(t(lang, 'legal.legalReviewNote'))}</p>
      </section>
    </div>
  </div>`;
}

/**
 * Render the Terms of Use, Non-Affiliation & Intellectual Property Legal Notice page (/<lang>/terms).
 */
export function renderTermsPage({
  lang,
  dataUpdatedAt = '',
  refreshCadenceText = '',
}) {
  return `<div class="container">
    <header class="page-head">
      <div>
        <h1>${escapeHtml(t(lang, 'legal.termsTitle'))}</h1>
        <p class="page-head__sub">${escapeHtml(t(lang, 'legal.termsSubtitle'))}</p>
        ${renderFreshnessPill(lang, dataUpdatedAt, refreshCadenceText)}
      </div>
    </header>

    <div class="legal-grid">
      <section class="card legal-card">
        <h2>${escapeHtml(t(lang, 'legal.nonAffiliationHeading'))}</h2>
        <p>${escapeHtml(t(lang, 'legal.nonAffiliationBody'))}</p>
        <p class="muted-note">
          <strong>${escapeHtml(t(lang, 'footer.officialSourceLink'))}:</strong>
          <a href="https://www.vrap.lt" target="_blank" rel="noopener noreferrer">https://www.vrap.lt</a> ·
          <a href="tel:+37052371837">+370 5 237 1837</a> ·
          <a href="mailto:info@vrap.lt">info@vrap.lt</a>
        </p>
      </section>

      <section class="card legal-card">
        <h2>${escapeHtml(t(lang, 'legal.ipHeading'))}</h2>
        <ul class="legal-list">
          <li>${escapeHtml(t(lang, 'legal.ipOwnWork'))}</li>
          <li>${escapeHtml(t(lang, 'legal.ipOpenData'))}</li>
          <li>${escapeHtml(t(lang, 'legal.ipTrademarks'))}</li>
        </ul>
      </section>

      <section class="card legal-card">
        <h2>${escapeHtml(t(lang, 'legal.aiActHeading'))}</h2>
        <p>${escapeHtml(t(lang, 'legal.aiActBody'))}</p>
      </section>

      <section class="card legal-card">
        <h2>${escapeHtml(t(lang, 'legal.warrantyHeading'))}</h2>
        <p>${escapeHtml(t(lang, 'legal.warrantyBody'))}</p>
        <ul class="legal-list">
          <li>${escapeHtml(t(lang, 'legal.warrantyFree'))}</li>
          <li>${escapeHtml(t(lang, 'legal.warrantyVerify'))}</li>
          <li>${escapeHtml(t(lang, 'legal.warrantyEmail'))}</li>
        </ul>
        <p class="muted-note">${escapeHtml(t(lang, 'legal.legalReviewNote'))}</p>
      </section>
    </div>
  </div>`;
}
