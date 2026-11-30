import { t } from '../i18n/index.js';
import { escapeHtml, renderExpandMapButton } from './helpers.js';
import { renderExternalArrowSvg } from './illustrations.js';

export const VRAP_LOCATIONS = Object.freeze({
  admin: {
    key: 'admin',
    lat: 54.850544,
    lon: 25.460596,
    address: 'Bažnyčios g. 21, Nemenčinė, LT-15172, Vilniaus r.',
    shortAddress: 'Bažnyčios g. 21, Nemenčinė',
    phone: '+370 5 238 1047',
    tel: '+37052381047',
    email: 'info@vrap.lt',
  },
  depot: {
    key: 'depot',
    lat: 54.857598,
    lon: 25.481362,
    address: 'Švenčionių g. 112, Nemenčinė, Vilniaus r.',
    shortAddress: 'Švenčionių g. 112, Nemenčinė',
    phone: '+370 5 237 1837',
    tel: '+37052371837',
  },
});

function renderCopyBtn(lang, text) {
  return `<button type="button" class="btn btn--secondary btn--sm js-copy-text" data-copy-text="${escapeHtml(text)}" data-copied-label="${escapeHtml(t(lang, 'ai.copiedBtn'))}">${escapeHtml(t(lang, 'contacts.copyBtn'))}</button>`;
}

/**
 * Render the dedicated Contacts & Working Hours page (`/<lang>/contacts`)
 * with live Europe/Vilnius availability, copyable requisites, interactive map,
 * and department directory.
 */
export function renderContactsPage({ lang, availability = null }) {
  const { admin, depot } = VRAP_LOCATIONS;
  const dispatchOpen = Boolean(availability?.dispatch?.openNow);
  const officeOpen = Boolean(availability?.office?.openNow);
  const osmAdmin = `https://www.openstreetmap.org/?mlat=${admin.lat}&mlon=${admin.lon}#map=16/${admin.lat}/${admin.lon}`;
  const osmDepot = `https://www.openstreetmap.org/?mlat=${depot.lat}&mlon=${depot.lon}#map=16/${depot.lat}/${depot.lon}`;

  const departmentLinks = [
    { href: `/${lang}/lost-found`, labelKey: 'nav.lostFound', descKey: 'lostFound.heroLead' },
    { href: `/${lang}/info/autobusu-nuoma`, labelKey: 'info.tabs.rental', desc: 'SETRA, VOLVO, Neoplan, ISUZU (29–53)' },
    { href: `/${lang}/info/menesiniai-bilietai`, labelKey: 'info.tabs.passes', desc: 'Swedbank · Bažnyčios g. 21' },
    { href: `/${lang}/info/korupcijos-prevencija`, labelKey: 'info.reportingChannelsHeading', desc: 'Tel., el. p., raštu direktoriui' },
    { href: `/${lang}/info/viesieji-pirkimai`, label: 'Viešieji pirkimai', desc: 'CVP IS · pirkimai365.lt' },
    { href: `/${lang}/info/karjera`, label: 'Karjera', desc: admin.phone },
  ];

  return `<div class="container">
    <header class="page-head">
      <div>
        <h1>${escapeHtml(t(lang, 'contacts.title'))}</h1>
        <p class="page-head__sub">${escapeHtml(t(lang, 'contacts.subtitle'))}</p>
      </div>
      <div class="page-head__badges">
        <span class="status-pill${dispatchOpen ? ' is-open' : ' is-closed'}">${escapeHtml(t(lang, 'info.dispatchHeading'))}: ${escapeHtml(t(lang, dispatchOpen ? 'lostFound.openNow' : 'lostFound.closedNow'))}</span>
        <span class="status-pill${officeOpen ? ' is-open' : ' is-closed'}">${escapeHtml(t(lang, 'info.officeHeading'))}: ${escapeHtml(t(lang, officeOpen ? 'lostFound.openNow' : 'lostFound.closedNow'))}</span>
      </div>
    </header>

    <section class="section">
      <div class="contacts-hero-grid">
        <article class="card contact-focus-card">
          <div class="contact-focus-card__head">
            <h2>${escapeHtml(t(lang, 'info.dispatchHeading'))}</h2>
            <span class="status-pill${dispatchOpen ? ' is-open' : ' is-closed'}">${escapeHtml(t(lang, dispatchOpen ? 'lostFound.openNow' : 'lostFound.closedNow'))}</span>
          </div>
          <p class="muted-note">${escapeHtml(t(lang, 'contacts.dispatchDesc'))}</p>
          <p class="tabular-nums"><strong>${escapeHtml(t(lang, 'info.dispatchHours'))}</strong></p>
          <p class="muted-note"><strong>${escapeHtml(t(lang, 'info.depotAddress'))}:</strong> ${escapeHtml(depot.address)}</p>
          <div class="contact-actions">
            <a class="btn btn--primary tabular-nums" href="tel:${escapeHtml(depot.tel)}">${escapeHtml(depot.phone)}</a>
            ${renderCopyBtn(lang, depot.phone)}
            <a class="btn btn--secondary btn--sm" href="/${escapeHtml(lang)}/?to=${encodeURIComponent(depot.shortAddress)}">${escapeHtml(t(lang, 'contacts.planToHere'))}</a>
            <a class="btn btn--secondary btn--sm" href="/${escapeHtml(lang)}/lost-found">${escapeHtml(t(lang, 'contacts.lostFoundCta'))}</a>
          </div>
        </article>

        <article class="card contact-focus-card">
          <div class="contact-focus-card__head">
            <h2>${escapeHtml(t(lang, 'info.officeHeading'))}</h2>
            <span class="status-pill${officeOpen ? ' is-open' : ' is-closed'}">${escapeHtml(t(lang, officeOpen ? 'lostFound.openNow' : 'lostFound.closedNow'))}</span>
          </div>
          <p class="muted-note">${escapeHtml(t(lang, 'contacts.officeDesc'))}</p>
          <p class="tabular-nums"><strong>${escapeHtml(t(lang, 'info.officeHours'))}</strong></p>
          <p class="muted-note"><strong>${escapeHtml(t(lang, 'info.adminAddress'))}:</strong> ${escapeHtml(admin.address)}</p>
          <div class="contact-actions">
            <a class="btn btn--primary tabular-nums" href="tel:${escapeHtml(admin.tel)}">${escapeHtml(admin.phone)}</a>
            ${renderCopyBtn(lang, admin.phone)}
            <a class="btn btn--secondary" href="mailto:${escapeHtml(admin.email)}">${escapeHtml(admin.email)}</a>
            ${renderCopyBtn(lang, admin.email)}
            <a class="btn btn--secondary btn--sm" href="/${escapeHtml(lang)}/?to=${encodeURIComponent(admin.shortAddress)}">${escapeHtml(t(lang, 'contacts.planToHere'))}</a>
          </div>
        </article>
      </div>
    </section>

    <section class="section">
      <div class="card requisites-card">
        <h2>${escapeHtml(t(lang, 'contacts.requisitesHeading'))}</h2>
        <div class="requisites-list">
          <div class="requisites-row">
            <span class="requisites-row__label">${escapeHtml(t(lang, 'contacts.recipientLabel'))}</span>
            <strong class="requisites-row__val">${escapeHtml(t(lang, 'footer.brandName'))}</strong>
          </div>
          <div class="requisites-row">
            <span class="requisites-row__label">${escapeHtml(t(lang, 'info.companyCode'))}</span>
            <span class="requisites-row__val tabular-nums"><code>302409486</code> ${renderCopyBtn(lang, '302409486')}</span>
          </div>
          <div class="requisites-row">
            <span class="requisites-row__label">${escapeHtml(t(lang, 'info.bankAccount'))}</span>
            <span class="requisites-row__val tabular-nums"><code>LT257300010116840083</code> (AB Swedbank) ${renderCopyBtn(lang, 'LT257300010116840083')}</span>
          </div>
          <div class="requisites-row">
            <span class="requisites-row__label">${escapeHtml(t(lang, 'contacts.paymentPurposeLabel'))}</span>
            <span class="requisites-row__val">${escapeHtml(t(lang, 'contacts.paymentPurposeExample'))}</span>
          </div>
        </div>
      </div>
    </section>

    <section class="section" id="sec-contacts-map">
      <div class="section-head">
        <h2>${escapeHtml(t(lang, 'contacts.mapHeading'))}</h2>
      </div>
      <p class="muted-note">${escapeHtml(t(lang, 'contacts.mapSub'))}</p>
      <div id="planner-map-shell" class="map-shell">
        <div class="map-shell__bar">
          <strong>${escapeHtml(t(lang, 'contacts.mapHeading'))}</strong>
          <div class="map-shell__actions">
            ${renderExpandMapButton(t(lang, 'planner.mapExpand'))}
          </div>
        </div>
        <div id="planner-map" class="map-canvas" role="region" aria-label="${escapeHtml(t(lang, 'contacts.mapHeading'))}"></div>
      </div>
      <div class="map-legend">
        <span class="map-legend-item"><i class="map-legend-swatch map-legend-swatch--same" aria-hidden="true"></i>${escapeHtml(t(lang, 'contacts.legendAdmin'))}</span>
        <span class="map-legend-item"><i class="map-legend-swatch map-legend-swatch--current" aria-hidden="true"></i>${escapeHtml(t(lang, 'contacts.legendDepot'))}</span>
      </div>
      <div class="contact-actions contact-actions--spaced">
        <a class="btn btn--secondary btn--sm" href="${escapeHtml(osmAdmin)}" target="_blank" rel="noopener noreferrer"><span>${escapeHtml(t(lang, 'contacts.openOsmAdmin'))}</span>${renderExternalArrowSvg()}</a>
        <a class="btn btn--secondary btn--sm" href="${escapeHtml(osmDepot)}" target="_blank" rel="noopener noreferrer"><span>${escapeHtml(t(lang, 'contacts.openOsmDepot'))}</span>${renderExternalArrowSvg()}</a>
      </div>
    </section>

    <section class="section">
      <h2>${escapeHtml(t(lang, 'contacts.departmentsHeading'))}</h2>
      <div class="info-directory-grid">
        ${departmentLinks
          .map((item) => {
            const title = item.labelKey ? t(lang, item.labelKey) : item.label;
            const desc = item.descKey ? t(lang, item.descKey) : item.desc;
            return `<a class="card info-dir-link" href="${escapeHtml(item.href)}">
              <strong>${escapeHtml(title)}</strong>
              <span>${escapeHtml(desc)}</span>
            </a>`;
          })
          .join('')}
        <a class="card info-dir-link" href="/${escapeHtml(lang)}/info">
          <strong>${escapeHtml(t(lang, 'nav.info'))}</strong>
          <span>${escapeHtml(t(lang, 'info.directoryHeading'))}</span>
        </a>
      </div>
    </section>
  </div>`;
}
