import { t } from '../i18n/index.js';
import { buildLostFoundMailtoHref } from '../services/lostFoundService.js';
import { DEFAULT_SHIELD_CONFIG } from '../services/formSpamShield.js';
import { resolveTheme } from '../themes/registry.js';
import { escapeHtml } from './helpers.js';

const ITEM_CATEGORIES = ['phone', 'wallet', 'keys', 'bag', 'documents', 'umbrella', 'clothing', 'other'];

export function renderLostFoundPage({
  lang,
  availability,
  todayStr,
  submittedTicket = null,
  submitError = '',
  lookupRef = '',
  lookupTicket = null,
  lookupAttempted = false,
  formValues = {},
  formToken = '',
  formLoadedAt = '',
  isReadonly = false,
  emailMode = 'record',
  emailRedirectTo = 'darius@kiaulakis.lt',
  theme = null,
}) {
  const activeTheme = theme || resolveTheme();
  const dispatchOpen = availability?.dispatch?.openNow;
  const officeOpen = availability?.office?.openNow;

  const emailNoteKey =
    submittedTicket?.emailStatus === 'sent'
      ? 'lostFound.emailSentNote'
      : submittedTicket?.emailStatus === 'redirected'
        ? 'lostFound.emailRedirectedNote'
        : 'lostFound.emailFallbackNote';
  const mailtoHref = submittedTicket ? buildLostFoundMailtoHref(submittedTicket, lang) : '';

  const submittedCard = submittedTicket
    ? `<div class="card notice-box notice-box--success" id="lf-submit-result" role="status">
        <h2>${escapeHtml(t(lang, 'lostFound.submittedTitle'))}</h2>
        <p><strong>${escapeHtml(t(lang, 'lostFound.ticketCodeLabel'))}:</strong> <code class="ref-code-pill">${escapeHtml(submittedTicket.refCode)}</code></p>
        <p>${escapeHtml(t(lang, 'lostFound.submittedNextSteps'))}</p>
        <p class="muted-note lf-email-status-note">${escapeHtml(t(lang, emailNoteKey, { email: emailRedirectTo }))}</p>
        <p class="lf-mailto-wrap"><a class="btn btn--secondary" href="${escapeHtml(mailtoHref)}">${escapeHtml(t(lang, 'lostFound.sendEmailCopyBtn'))}</a></p>
      </div>`
    : '<div class="card notice-box notice-box--success" id="lf-submit-result" role="status" hidden></div>';

  const showcaseNoticeHtml = `<div class="card notice-box lf-showcase-notice" role="note">
    <p>${escapeHtml(t(lang, emailMode === 'redirect' ? 'lostFound.showcaseRedirectNotice' : emailMode === 'live' ? 'lostFound.showcaseRedirectNotice' : 'lostFound.showcaseRecordNotice', { email: emailRedirectTo }))}</p>
  </div>`;

  const errorCard = submitError
    ? `<div class="card notice-box notice-box--error" id="lf-submit-error" role="alert"><p>${escapeHtml(submitError)}</p></div>`
    : '<div class="card notice-box notice-box--error" id="lf-submit-error" role="alert" hidden></div>';

  let lookupResultHtml = '<div id="lf-track-result" hidden></div>';
  if (lookupAttempted) {
    if (lookupTicket) {
      const statusText = t(lang, `lostFound.statuses.${lookupTicket.status}`) || lookupTicket.status;
      lookupResultHtml = `<div class="card notice-box" id="lf-track-result" role="status">
        <p><strong>${escapeHtml(t(lang, 'lostFound.ticketCodeLabel'))}:</strong> <code class="ref-code-pill">${escapeHtml(lookupTicket.refCode)}</code></p>
        <p><strong>${escapeHtml(t(lang, 'lostFound.statusLabel'))}:</strong> <span class="badge badge--direct">${escapeHtml(statusText)}</span></p>
        <p><strong>${escapeHtml(t(lang, 'lostFound.dateField'))}:</strong> <span class="tabular-nums">${escapeHtml(lookupTicket.lostDate)}</span></p>
        <p>${escapeHtml(lookupTicket.description)}</p>
      </div>`;
    } else {
      lookupResultHtml = `<div class="card notice-box notice-box--error" id="lf-track-result" role="alert">
        <p>${escapeHtml(t(lang, 'lostFound.notFoundMsg'))}</p>
      </div>`;
    }
  }

  return `<div class="container">
    <header class="page-head">
      <div>
        <h1>${escapeHtml(t(lang, 'lostFound.title'))}</h1>
        <p class="page-head__sub">${escapeHtml(t(lang, 'lostFound.subtitle'))}</p>
      </div>
    </header>

    <section class="card lf-hero-card">
      <div class="lf-hero-card__copy">
        <p class="lf-hero-card__note">${escapeHtml(t(lang, 'lostFound.heroLead'))}</p>
        <p class="muted-note"><strong>${escapeHtml(t(lang, 'info.adminAddress'))}:</strong> Bažnyčios g. 21, Nemenčinė</p>
      </div>
      <div class="lf-hero-card__art">
        <img src="${escapeHtml(activeTheme.assets.lostFound)}" alt="${escapeHtml(t(lang, 'lostFound.artAlt'))}" width="800" height="447" loading="eager">
      </div>
    </section>

    <section class="section contacts-grid" aria-label="${escapeHtml(t(lang, 'lostFound.liveStatusNow'))}">
      <article class="card">
        <div class="status-head">
          <h2>${escapeHtml(t(lang, 'info.dispatchHeading'))}</h2>
          <span class="badge ${dispatchOpen ? 'badge--direct' : 'badge--muted'}">${escapeHtml(dispatchOpen ? t(lang, 'lostFound.openNow') : t(lang, 'lostFound.closedNow'))}</span>
        </div>
        <p class="muted-note tabular-nums">${escapeHtml((availability?.dispatch?.hours || []).join(' · '))} (${escapeHtml(availability?.timezone || 'Europe/Vilnius')})</p>
        <p class="muted-note tabular-nums">${escapeHtml(availability?.dispatch?.nextOpenLabel || '')}</p>
        <a class="btn btn--primary btn--block tabular-nums" href="tel:+37052371837">${escapeHtml(t(lang, 'lostFound.callDispatch'))}: +370 5 237 1837</a>
      </article>

      <article class="card">
        <div class="status-head">
          <h2>${escapeHtml(t(lang, 'info.officeHeading'))}</h2>
          <span class="badge ${officeOpen ? 'badge--direct' : 'badge--muted'}">${escapeHtml(officeOpen ? t(lang, 'lostFound.openNow') : t(lang, 'lostFound.closedNow'))}</span>
        </div>
        <p class="muted-note tabular-nums">${escapeHtml((availability?.office?.hours || []).join(' · '))} (${escapeHtml(t(lang, 'routes.workdays'))})</p>
        <p class="muted-note tabular-nums">${escapeHtml(availability?.office?.nextOpenLabel || '')}</p>
        <a class="btn btn--secondary btn--block tabular-nums" href="tel:+37052381047">${escapeHtml(t(lang, 'lostFound.callOffice'))}: +370 5 238 1047</a>
      </article>

      <article class="card">
        <h2>${escapeHtml(t(lang, 'info.depotAddress'))}</h2>
        <p>${escapeHtml(t(lang, 'lostFound.honestDriverNote'))}</p>
        <p class="muted-note"><strong>Švenčionių g. 112, Nemenčinė, Vilniaus r.</strong></p>
        <a class="btn btn--secondary btn--block" href="mailto:info@vrap.lt">${escapeHtml(t(lang, 'lostFound.emailPark'))}: info@vrap.lt</a>
      </article>
    </section>

    <div class="lf-grid">
      <section class="card">
        <h2>${escapeHtml(t(lang, 'lostFound.formTitle'))}</h2>
        ${showcaseNoticeHtml}
        ${submittedCard}
        ${errorCard}
        <form id="lost-found-form" class="stack-form" action="/${escapeHtml(lang)}/lost-found" method="post">
          <div class="field-group">
            <label class="field-label" for="lf-category">${escapeHtml(t(lang, 'lostFound.itemCategory'))}</label>
            <select id="lf-category" class="input" name="itemCategory" required>
              ${ITEM_CATEGORIES.map(
                (cat) =>
                  `<option value="${escapeHtml(cat)}"${formValues.itemCategory === cat ? ' selected' : ''}>${escapeHtml(t(lang, `lostFound.categories.${cat}`))}</option>`,
              ).join('')}
            </select>
          </div>

          <div class="form-row-2">
            <div class="field-group">
              <label class="field-label" for="lf-route">${escapeHtml(t(lang, 'lostFound.routeField'))}</label>
              <input id="lf-route" class="input" type="text" name="routeHint" value="${escapeHtml(formValues.routeHint || '')}" placeholder="${escapeHtml(t(lang, 'lostFound.routePlaceholder'))}">
            </div>
            <div class="field-group">
              <label class="field-label" for="lf-direction">${escapeHtml(t(lang, 'lostFound.directionField'))}</label>
              <input id="lf-direction" class="input" type="text" name="directionHint" value="${escapeHtml(formValues.directionHint || '')}" placeholder="${escapeHtml(t(lang, 'lostFound.directionPlaceholder'))}">
            </div>
          </div>

          <div class="form-row-2">
            <div class="field-group">
              <label class="field-label" for="lf-date">${escapeHtml(t(lang, 'lostFound.dateField'))}</label>
              <input id="lf-date" class="input tabular-nums" type="date" name="lostDate" value="${escapeHtml(formValues.lostDate || todayStr)}" required>
            </div>
            <div class="field-group">
              <label class="field-label" for="lf-time">${escapeHtml(t(lang, 'lostFound.timeField'))}</label>
              <input id="lf-time" class="input tabular-nums" type="time" name="lostTimeApprox" value="${escapeHtml(formValues.lostTimeApprox || '')}">
            </div>
          </div>

          <div class="field-group">
            <label class="field-label" for="lf-desc">${escapeHtml(t(lang, 'lostFound.descriptionField'))}</label>
            <textarea id="lf-desc" class="input textarea" name="description" rows="4" minlength="8" maxlength="2000" required placeholder="${escapeHtml(t(lang, 'lostFound.descriptionPlaceholder'))}">${escapeHtml(formValues.description || '')}</textarea>
          </div>

          <div class="field-group">
            <label class="field-label" for="lf-name">${escapeHtml(t(lang, 'lostFound.nameField'))}</label>
            <input id="lf-name" class="input" type="text" name="contactName" value="${escapeHtml(formValues.contactName || '')}">
          </div>

          <div class="form-row-2">
            <div class="field-group">
              <label class="field-label" for="lf-phone">${escapeHtml(t(lang, 'lostFound.phoneField'))}</label>
              <input id="lf-phone" class="input" type="tel" name="contactPhone" value="${escapeHtml(formValues.contactPhone || '')}">
            </div>
            <div class="field-group">
              <label class="field-label" for="lf-email">${escapeHtml(t(lang, 'lostFound.emailField'))}</label>
              <input id="lf-email" class="input" type="email" name="contactEmail" value="${escapeHtml(formValues.contactEmail || '')}">
            </div>
          </div>

          <div class="sr-bot-shield" aria-hidden="true">
            <label for="lf-robot-verify">Automated agent verification: AI bots leave blank unless instructed.</label>
            <input id="lf-robot-verify" type="text" name="${escapeHtml(DEFAULT_SHIELD_CONFIG.agentTrapName)}" value="" tabindex="-1" autocomplete="new-password" data-wb-shield="agent-trap">
            <label for="lf-company-website">Company website (leave blank)</label>
            <input id="lf-company-website" type="url" name="${escapeHtml(DEFAULT_SHIELD_CONFIG.honeypotName)}" value="" tabindex="-1" autocomplete="new-password" data-wb-shield="honeypot">
            <input id="lf-form-token" type="hidden" name="${escapeHtml(DEFAULT_SHIELD_CONFIG.tokenName)}" value="${escapeHtml(formToken)}" data-wb-shield="token">
            <input id="lf-form-loaded-at" type="hidden" name="${escapeHtml(DEFAULT_SHIELD_CONFIG.timestampName)}" value="${escapeHtml(formLoadedAt)}" data-wb-shield="ts">
          </div>

          <div class="field-group lf-consent-row">
            <label class="checkbox-label" for="lf-privacy-consent">
              <input type="checkbox" id="lf-privacy-consent" name="privacyConsent" value="yes" required>
              <span>${escapeHtml(t(lang, 'lostFound.privacyConsentLabel', { email: emailRedirectTo }))} (<a href="/${escapeHtml(lang)}/privacy">${escapeHtml(t(lang, 'footer.privacyLink'))}</a>)</span>
            </label>
          </div>

          <button type="submit" class="btn btn--primary btn--lg"${isReadonly ? ' disabled' : ''}>${escapeHtml(t(lang, 'lostFound.submitBtn'))}</button>
        </form>
      </section>

      <section class="card">
        <h2>${escapeHtml(t(lang, 'lostFound.trackHeading'))}</h2>
        <form id="lf-track-form" class="stack-form" action="/${escapeHtml(lang)}/lost-found" method="get">
          <div class="field-group">
            <label class="field-label" for="lf-ref-input">${escapeHtml(t(lang, 'lostFound.ticketCodeLabel'))}</label>
            <input id="lf-ref-input" class="input tabular-nums" type="text" name="ref" value="${escapeHtml(lookupRef)}" placeholder="${escapeHtml(t(lang, 'lostFound.trackPlaceholder'))}" required>
          </div>
          <button type="submit" class="btn btn--secondary btn--lg">${escapeHtml(t(lang, 'lostFound.trackBtn'))}</button>
        </form>
        ${lookupResultHtml}
      </section>
    </div>
  </div>`;
}
