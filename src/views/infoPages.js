import { t } from '../i18n/index.js';
import {
  cleanLegacyWpText,
  escapeHtml,
  formatEur,
  parseJsonSafe,
  pickTranslatedRecord,
  sanitizeRichHtml,
} from './helpers.js';
import { renderExternalArrowSvg } from './illustrations.js';

export const PUBLIC_INFO_SLUGS = Object.freeze([
  'menesiniai-bilietai',
  'aktuali-informacija',
  'teisine-informacija',
  'keleiviu-kontrole',
  'autobusu-nuoma',
  'patalpu-nuoma',
  'apie-mus',
  'veikla',
  'veiklos-sritys',
  'viesieji-pirkimai',
  'aukcionai',
  'korupcijos-prevencija',
  'karjera',
]);

export const INFO_DIRECTORY_GROUPS = Object.freeze([
  {
    key: 'passenger',
    titleKey: 'info.passengerGroup',
    items: [
      { slug: 'menesiniai-bilietai', fallbackTitle: 'Mėnesiniai bilietai', desc: 'Nemenčinė, Rastinėnai, Smalinės · Swedbank' },
      { slug: 'aktuali-informacija', fallbackTitle: 'Aktuali informacija (T3-410)', desc: '0,09 €/km · 0,70 € min. ir miesto tarifas' },
      { slug: 'teisine-informacija', fallbackTitle: 'Teisinė informacija ir taisyklės', desc: 'Atsiskaitymas kortele ir grynaisiais · Lengvatos' },
      { slug: 'keleiviu-kontrole', fallbackTitle: 'Keleivių kontrolė', desc: 'Vilniaus rajono savivaldybės kontrolieriai' },
    ],
  },
  {
    key: 'rental',
    titleKey: 'info.rentalGroup',
    items: [
      { slug: 'autobusu-nuoma', fallbackTitle: 'Autobusų nuoma ir kitos paslaugos', desc: '5 autobusai (29–53 vietų) · Padangos · Reklama' },
      { slug: 'patalpu-nuoma', fallbackTitle: 'Patalpų nuoma', desc: 'Bažnyčios g. 21, Nemenčinė' },
    ],
  },
  {
    key: 'company',
    titleKey: 'info.companyGroup',
    items: [
      { slug: 'apie-mus', fallbackTitle: 'Apie mus', desc: 'SĮ „Vilniaus rajono autobusų parkas“ misija' },
      { slug: 'veikla', fallbackTitle: 'Įmonės veikla ir ataskaitos', desc: '2020–2025 m. finansinės ataskaitos · Strategija · Įstatai' },
      { slug: 'veiklos-sritys', fallbackTitle: 'Veiklos sritys ir ES projektai', desc: '15 + 5 elektriniai ir 2 biodujiniai autobusai' },
      { slug: 'viesieji-pirkimai', fallbackTitle: 'Viešieji pirkimai', desc: 'CVP IS · pirkimai365.lt · Taisyklės' },
      { slug: 'aukcionai', fallbackTitle: 'Aukcionai', desc: 'Viešieji turto pardavimo aukcionai' },
      { slug: 'korupcijos-prevencija', fallbackTitle: 'Korupcijos prevencija', desc: 'Pranešimų kanalai · Dovanų nepriėmimo tvarka' },
      { slug: 'karjera', fallbackTitle: 'Karjera', desc: 'Darbo pasiūlymai · +370 5 238 1047' },
    ],
  },
]);

const CHARTER_FLEET = Object.freeze([
  { model: 'SETRA 315', year: '2002 m.', seats: '53', badge: '53 vietų' },
  { model: 'VOLVO B10-400', year: '2000 m.', seats: '53', badge: '53 vietų' },
  { model: 'Neoplan 516 SHD', year: '2002 m.', seats: '46', badge: '46 vietų · EURO 4' },
  { model: 'ISUZU TURQUOISE', year: '2016 m.', seats: '31', badge: '31 vietų · EURO 5' },
  { model: 'ISUZU NOVO', year: '2018 m.', seats: '29', badge: '29 vietų · EURO 5' },
]);

const EU_PROJECTS = Object.freeze([
  {
    code: '08-077-K-0009',
    title: 'SĮ „Vilniaus rajono autobusų parkas“ atnaujinimas visai netaršiomis transporto priemonėmis',
    period: 'iki 2029-08-31',
    fleet: '5 nauji M3CE žemagrindžiai elektriniai autobusai (225 vietos)',
    budget: '1 817 288,35 €',
    euShare: '1 000 000,00 € ES lėšų',
    summary: 'Pakeičiami taršūs dyzeliniai autobusai, gerinamas prieinamumas riboto judumo keleiviams (56 % keleivių naudojasi lengvatomis).',
  },
  {
    code: '08-009-K-0011',
    title: 'Vilniaus rajono autobusų parko viešojo transporto priemonių atnaujinimas',
    period: '2024-02-09 – 2026-01-31',
    fleet: '15 elektrinių autobusų ir 7 įkrovimo stotelės',
    budget: '4 338 310,05 €',
    euShare: '3 201 069,28 € finansavimo suma',
    summary: 'Priemiestinio parko elektrifikavimas, ŠESD emisijų ir oro taršos mažinimas Vilniaus rajono savivaldybėje.',
  },
  {
    code: '08-019-T-0005',
    title: 'Vilniaus rajono autobusų parko atnaujinimas biodujinėmis transporto priemonėmis',
    period: '2025-06-09 – 2026-04-30',
    fleet: '2 aukštagrindžiai biodujomis varomi autobusai',
    budget: '230 000,00 €',
    euShare: 'Priemonė Nr. 10-001-06-01-01',
    summary: 'Žaliųjų viešųjų pirkimų standartų atitiktis ir mažesnė oro tarša keleivių vežimo maršrutuose.',
  },
]);

/**
 * Remove duplicate desktop+mobile HTML blocks exported from legacy Elementor pages.
 */
export function dedupeRichHtmlBlocks(rawHtml) {
  const safe = sanitizeRichHtml(rawHtml);
  if (!safe) return '';
  const blocks = safe.match(/<(p|ul|ol|h[1-6]|table|blockquote)[^>]*>[\s\S]*?<\/\1>/gi);
  if (!blocks || blocks.length < 2) return safe;
  const seen = new Set();
  const kept = [];
  for (const b of blocks) {
    const norm = cleanLegacyWpText(b.replace(/<[^>]+>/g, ' '))
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/\b8[\s-]*5[\s-]*238[\s-]*1047\b/g, '+37052381047')
      .replace(/\+370[\s-]*5[\s-]*238[\s-]*1047/g, '+37052381047')
      .replace(/\bvilniaus raj\./g, 'vilniaus r.');
    if (!norm) continue;
    if (seen.has(norm)) continue;
    seen.add(norm);
    kept.push(b);
  }
  return kept.join('\n') || safe;
}

function renderPdfCardList(lang, attachments = []) {
  if (!attachments.length) return '';
  return `<div class="doc-pill-list">
    ${attachments
      .map((att) => {
        const href = typeof att === 'string' ? att : att?.url || att?.href || '';
        const label = typeof att === 'string' ? href.split('/').pop() : att?.label || att?.title || href.split('/').pop();
        if (!href) return '';
        return `<a class="doc-pill-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">
          <span>${escapeHtml(cleanLegacyWpText(label))}</span>
          <span class="badge">${escapeHtml(String(att?.ext || 'DOC').toUpperCase())} ↗</span>
        </a>`;
      })
      .filter(Boolean)
      .join('')}
  </div>`;
}

export function renderBankTransferCard(lang) {
  const copyLabel = t(lang, 'contacts.copyBtn');
  const copiedLabel = t(lang, 'ai.copiedBtn');
  return `<div class="card requisites-card">
    <h3>${escapeHtml(t(lang, 'info.bankTransferHeading'))}</h3>
    <div class="requisites-list">
      <div class="requisites-row">
        <span class="requisites-row__label">${escapeHtml(t(lang, 'contacts.recipientLabel'))}</span>
        <strong class="requisites-row__val">${escapeHtml(t(lang, 'footer.brandName'))}</strong>
      </div>
      <div class="requisites-row">
        <span class="requisites-row__label">${escapeHtml(t(lang, 'info.companyCode'))}</span>
        <span class="requisites-row__val tabular-nums"><code>302409486</code> <button type="button" class="btn btn--secondary btn--sm js-copy-text" data-copy-text="302409486" data-copied-label="${escapeHtml(copiedLabel)}">${escapeHtml(copyLabel)}</button></span>
      </div>
      <div class="requisites-row">
        <span class="requisites-row__label">${escapeHtml(t(lang, 'info.bankAccount'))}</span>
        <span class="requisites-row__val tabular-nums"><code>LT257300010116840083</code> (AB Swedbank) <button type="button" class="btn btn--secondary btn--sm js-copy-text" data-copy-text="LT257300010116840083" data-copied-label="${escapeHtml(copiedLabel)}">${escapeHtml(copyLabel)}</button></span>
      </div>
      <div class="requisites-row">
        <span class="requisites-row__label">${escapeHtml(t(lang, 'contacts.paymentPurposeLabel'))}</span>
        <span class="requisites-row__val">${escapeHtml(t(lang, 'contacts.paymentPurposeExample'))}</span>
      </div>
      <div class="requisites-row">
        <span class="requisites-row__label">${escapeHtml(t(lang, 'info.adminAddress'))}</span>
        <span class="requisites-row__val">Bažnyčios g. 21, Nemenčinė, LT-15172 · <a href="tel:+37052381047">+370 5 238 1047</a></span>
      </div>
    </div>
  </div>`;
}

function renderBusRentalSlug(lang) {
  return `<section class="section">
    <div class="card contact-focus-card">
      <h2>${escapeHtml(t(lang, 'info.tabs.rental'))}</h2>
      <p class="muted-note">${escapeHtml(t(lang, 'contacts.officeDesc'))}</p>
      <div class="contact-actions">
        <a class="btn btn--primary tabular-nums" href="tel:+37052381047">+370 5 238 1047</a>
        <a class="btn btn--secondary" href="mailto:info@vrap.lt">info@vrap.lt</a>
        <a class="btn btn--secondary btn--sm" href="/${escapeHtml(lang)}/contacts">${escapeHtml(t(lang, 'nav.contacts'))}</a>
      </div>
    </div>
  </section>

  <section class="section">
    <h2>${escapeHtml(t(lang, 'info.fleetHeading'))}</h2>
    <div class="fleet-grid">
      ${CHARTER_FLEET.map(
        (bus) => `<article class="card fleet-card">
          <div class="fleet-card__head">
            <h3>${escapeHtml(bus.model)}</h3>
            <span class="badge">${escapeHtml(bus.year)}</span>
          </div>
          <p class="fleet-card__seats tabular-nums"><span class="badge badge--direct">${escapeHtml(bus.badge)}</span></p>
        </article>`,
      ).join('')}
    </div>
  </section>

  <section class="section">
    <h2>${escapeHtml(t(lang, 'info.otherServicesHeading'))}</h2>
    <div class="contacts-hero-grid">
      <article class="card">
        <h3>Autobusų ir sunkvežimių servisas</h3>
        <p>Autobusų ir sunkvežimių padangų remontas, montavimas bei balansavimas parko dirbtuvėse.</p>
        <p class="muted-note"><a href="tel:+37052381047">+370 5 238 1047</a> · <a href="mailto:info@vrap.lt">info@vrap.lt</a></p>
      </article>
      <article class="card">
        <h3>Reklama ant autobusų ir salone</h3>
        <p>Efektyvi reklama ant autobusų išorės ir viduje, matoma Vilniaus rajono gyventojams, vilniečiams bei rajono svečiams.</p>
        <p class="muted-note"><a href="tel:+37052381047">+370 5 238 1047</a> · <a href="mailto:info@vrap.lt">info@vrap.lt</a></p>
      </article>
    </div>
  </section>`;
}

function renderProjectsSlug(lang, page, tr) {
  const dedupedBody = dedupeRichHtmlBlocks(tr.bodyHtml);
  return `<section class="section">
    <h2>${escapeHtml(t(lang, 'info.projectsHeading'))}</h2>
    <div class="project-grid">
      ${EU_PROJECTS.map(
        (pr) => `<article class="card project-card">
          <div class="project-card__head">
            <span class="badge badge--direct tabular-nums">${escapeHtml(pr.code)}</span>
            <span class="badge tabular-nums">${escapeHtml(pr.period)}</span>
          </div>
          <h3>${escapeHtml(pr.title)}</h3>
          <p>${escapeHtml(pr.summary)}</p>
          <div class="project-kpis">
            <div class="project-kpi"><span>Priemonės</span><strong>${escapeHtml(pr.fleet)}</strong></div>
            <div class="project-kpi"><span>Bendra vertė</span><strong class="tabular-nums">${escapeHtml(pr.budget)}</strong></div>
            <div class="project-kpi"><span>Finansavimas</span><strong class="tabular-nums">${escapeHtml(pr.euShare)}</strong></div>
          </div>
        </article>`,
      ).join('')}
    </div>
  </section>
  ${
    dedupedBody
      ? `<section class="section">
          <details class="card contradictions-collapse">
            <summary class="contradictions-collapse__summary">${escapeHtml(t(lang, 'info.readFullText'))}</summary>
            <div class="rich-html">${dedupedBody}</div>
          </details>
        </section>`
      : ''
  }`;
}

function renderVeiklaSlug(lang, page) {
  const attachments = parseJsonSafe(page.attachments_json, []);
  const financial = attachments.filter((a) => /finans|balans|FA-/i.test(`${a.label || ''} ${a.url || ''}`));
  const activity = attachments.filter((a) => /veiklos.*ataskait|VA-/i.test(`${a.label || ''} ${a.url || ''}`));
  const strategy = attachments.filter((a) => !financial.includes(a) && !activity.includes(a));

  return `<section class="section">
    <h2>${escapeHtml(t(lang, 'info.documentsHeading'))}</h2>
    <div class="doc-group-grid">
      <article class="card">
        <h3>${escapeHtml(t(lang, 'info.financialReportsGroup'))}</h3>
        ${renderPdfCardList(lang, financial)}
      </article>
      <article class="card">
        <h3>${escapeHtml(t(lang, 'info.strategyGovernanceGroup'))}</h3>
        ${renderPdfCardList(lang, strategy)}
      </article>
      <article class="card">
        <h3>${escapeHtml(t(lang, 'info.activityReportsGroup'))}</h3>
        ${renderPdfCardList(lang, activity)}
      </article>
    </div>
  </section>`;
}

function renderMonthlyPassesSlug(lang, monthlyPasses = []) {
  const rowsHtml = monthlyPasses
    .map((mp) => {
      const typeLabel = mp.pass_type === 'all_days' ? t(lang, 'info.passTypeAllDays') : t(lang, 'info.passTypeWorkdays');
      return `<tr>
        <td><strong>${escapeHtml(cleanLegacyWpText(mp.route_label))}</strong></td>
        <td>${escapeHtml(typeLabel)}</td>
        <td class="tabular-nums">${escapeHtml(formatEur(mp.price_full_eur))}</td>
        <td class="tabular-nums">${escapeHtml(formatEur(mp.price_50_eur))}</td>
        <td class="tabular-nums">${escapeHtml(formatEur(mp.price_80_eur))}</td>
      </tr>`;
    })
    .join('');

  return `<section class="section">
    <h2>${escapeHtml(t(lang, 'info.tabs.passes'))}</h2>
    <div class="card table-scroll" tabindex="0" role="region" aria-label="${escapeHtml(t(lang, 'info.tabs.passes'))}">
      <table class="data-table">
        <thead>
          <tr>
            <th>${escapeHtml(t(lang, 'info.passesTableHeaders.route'))}</th>
            <th>${escapeHtml(t(lang, 'info.passesTableHeaders.passType'))}</th>
            <th>${escapeHtml(t(lang, 'info.passesTableHeaders.fullPrice'))}</th>
            <th>${escapeHtml(t(lang, 'info.passesTableHeaders.discount50'))}</th>
            <th>${escapeHtml(t(lang, 'info.passesTableHeaders.discount80'))}</th>
          </tr>
        </thead>
        <tbody>${rowsHtml || '<tr><td colspan="5">—</td></tr>'}</tbody>
      </table>
    </div>
    <p class="muted-note info-note-box card">${escapeHtml(t(lang, 'info.passArchiveNote'))}</p>
  </section>
  <section class="section">
    ${renderBankTransferCard(lang)}
  </section>
  <section class="section">
    <div class="card">
      <h3>Keleivių kontrolė</h3>
      <p>Vilniaus rajono autobusų parko keleivius ir vairuotojų darbą tikrina Vilniaus rajono savivaldybės kontrolieriai.</p>
    </div>
  </section>`;
}

function renderCurrentTariffsSlug(lang, tariffRules = []) {
  const highlights = [
    { value: '0,09 €/km', label: 'Priemiestinis tarifas su PVM' },
    { value: '0,70 €', label: 'Minimali kaina užmiestyje' },
    { value: '0,70 €', label: 'Vienkartinis bilietas miesto ribose' },
    { value: '0,09 €/km', label: 'Mokiniams į/iš mokyklos be minimumo' },
  ];
  return `<section class="section">
    <h2>${escapeHtml(t(lang, 'info.t3410Title'))}</h2>
    <div class="tariff-highlights-grid">
      ${highlights
        .map(
          (h) => `<article class="card tariff-highlight-card">
            <strong class="tariff-highlight-card__val tabular-nums">${escapeHtml(h.value)}</strong>
            <span class="muted-note">${escapeHtml(h.label)}</span>
          </article>`,
        )
        .join('')}
    </div>
    <p class="card muted-note info-note-box">${escapeHtml(cleanLegacyWpText(tariffRules[0]?.description_lt || ''))}</p>
  </section>`;
}

function renderCorruptionSlug(lang, page) {
  const attachments = parseJsonSafe(page.attachments_json, []);
  return `<section class="section">
    <h2>${escapeHtml(t(lang, 'info.reportingChannelsHeading'))}</h2>
    <div class="reporting-channels-grid">
      <article class="card">
        <h3>Raštu direktoriui</h3>
        <p>Siųskite adresu <strong>Bažnyčios g. 21, 15172 Nemenčinė</strong>, ant voko nurodydami, kad adresuojama asmeniškai direktoriui.</p>
      </article>
      <article class="card">
        <h3>Telefonu (I–V 08:00–17:00)</h3>
        <p><a class="btn btn--primary tabular-nums" href="tel:+37052381047">+370 5 238 1047</a></p>
      </article>
      <article class="card">
        <h3>Elektroniniu paštu</h3>
        <p><a class="btn btn--secondary" href="mailto:info@vrap.lt">info@vrap.lt</a></p>
      </article>
    </div>
  </section>
  <section class="section">
    <div class="card">
      <h3>Ką būtina nurodyti pranešime</h3>
      <ul>
        <li>Vardą, pavardę ir gyvenamosios vietos adresą (atsakymui ar aplinkybių patikslinimui).</li>
        <li>Darbuotojo, kurio veiksmai skundžiami, vardą, pavardę ir pareigas.</li>
        <li>Skundžiamus veiksmus, vietą, laiką, liudytojus ir kitas reikšmingas aplinkybes.</li>
      </ul>
      <p class="muted-note">Lietuvos Respublikos baudžiamasis kodeksas (236 str.) draudžia melagingai kaltinti ar šmeižti kitą asmenį. SĮ „Vilniaus rajono autobusų parkas“ neturi tapatybės duomenų apsaugos sistemos atskirai nuo teisės aktų numatytų procedūrų.</p>
      ${renderPdfCardList(lang, attachments)}
    </div>
  </section>`;
}

function renderLegalSlug(lang, page) {
  const attachments = parseJsonSafe(page.attachments_json, []);
  return `<section class="section">
    <div class="card">
      <h2>Atsiskaitymas autobusuose</h2>
      <p>Važiuojant SĮ „Vilniaus rajono autobusų parkas“ maršrutais už bilietą galite atsiskaityti <strong>grynaisiais pinigais arba banko kortele</strong>.</p>
      ${renderPdfCardList(lang, attachments)}
    </div>
  </section>`;
}

function renderProcurementSlug(lang, page) {
  const attachments = parseJsonSafe(page.attachments_json, []);
  return `<section class="section">
    <div class="card contact-focus-card">
      <h2>${escapeHtml(t(lang, 'info.documentsHeading'))}</h2>
      <p>Oficialūs SĮ „Vilniaus rajono autobusų parkas“ viešieji pirkimai skelbiami Centrinėje viešųjų pirkimų informacinėje sistemoje ir pirkimų portale.</p>
      <div class="contact-actions">
        <a class="btn btn--primary" href="https://pirkimai.eviesiejipirkimai.lt" target="_blank" rel="noopener noreferrer"><span>eviesiejipirkimai.lt</span>${renderExternalArrowSvg()}</a>
        <a class="btn btn--secondary" href="https://pirkimai365.lt/pirkejas/si-vilniaus-rajono-autobusu-parkas/272241" target="_blank" rel="noopener noreferrer"><span>pirkimai365.lt</span>${renderExternalArrowSvg()}</a>
      </div>
      ${renderPdfCardList(lang, attachments)}
    </div>
  </section>`;
}

function renderCareersSlug(lang) {
  return `<section class="section">
    <div class="card contact-focus-card">
      <h2>Ieškome komandos pastiprinimo!</h2>
      <p>Dėl atvirų darbo pozicijų (vairuotojų, remonto ir aptarnavimo specialistų) kreipkitės tiesiogiai į įmonės administraciją:</p>
      <div class="contact-actions">
        <a class="btn btn--primary tabular-nums" href="tel:+37052381047">+370 5 238 1047</a>
        <a class="btn btn--secondary" href="mailto:info@vrap.lt">info@vrap.lt</a>
        <a class="btn btn--secondary btn--sm" href="/${escapeHtml(lang)}/contacts">${escapeHtml(t(lang, 'nav.contacts'))}</a>
      </div>
    </div>
  </section>`;
}

function renderRelatedStrip(lang, currentSlug) {
  const group = INFO_DIRECTORY_GROUPS.find((g) => g.items.some((i) => i.slug === currentSlug));
  const siblings = (group ? group.items : INFO_DIRECTORY_GROUPS[0].items).filter((i) => i.slug !== currentSlug);
  return `<section class="section related-pages-bar">
    <h2>${escapeHtml(t(lang, 'info.relatedPagesHeading'))}</h2>
    <div class="chip-bar">
      <a class="chip" href="/${escapeHtml(lang)}/info">${escapeHtml(t(lang, 'nav.info'))}</a>
      <a class="chip" href="/${escapeHtml(lang)}/contacts">${escapeHtml(t(lang, 'nav.contacts'))}</a>
      ${siblings
        .map(
          (item) =>
            `<a class="chip" href="/${escapeHtml(lang)}/info/${encodeURIComponent(item.slug)}">${escapeHtml(item.fallbackTitle)}</a>`,
        )
        .join('')}
    </div>
  </section>`;
}

export function renderAdaptedInfoSlugBody({ lang, page, monthlyPasses = [], tariffRules = [] }) {
  const tr = pickTranslatedRecord(page, lang);
  const titleClean = cleanLegacyWpText(tr.title) || page.slug;
  const dedupedBody = dedupeRichHtmlBlocks(tr.bodyHtml);
  const attachments = parseJsonSafe(page.attachments_json, []);

  let specializedHtml = '';
  switch (page.slug) {
    case 'autobusu-nuoma':
      specializedHtml = renderBusRentalSlug(lang);
      break;
    case 'veiklos-sritys':
      specializedHtml = renderProjectsSlug(lang, page, tr);
      break;
    case 'veikla':
      specializedHtml = renderVeiklaSlug(lang, page);
      break;
    case 'menesiniai-bilietai':
      specializedHtml = renderMonthlyPassesSlug(lang, monthlyPasses);
      break;
    case 'aktuali-informacija':
      specializedHtml = renderCurrentTariffsSlug(lang, tariffRules);
      break;
    case 'korupcijos-prevencija':
      specializedHtml = renderCorruptionSlug(lang, page);
      break;
    case 'teisine-informacija':
      specializedHtml = renderLegalSlug(lang, page);
      break;
    case 'viesieji-pirkimai':
      specializedHtml = renderProcurementSlug(lang, page);
      break;
    case 'karjera':
      specializedHtml = renderCareersSlug(lang);
      break;
    default:
      specializedHtml = `<section class="section">
        <div class="card">
          ${dedupedBody ? `<div class="rich-html">${dedupedBody}</div>` : `<p class="muted-note">${escapeHtml(titleClean)}</p>`}
          ${renderPdfCardList(lang, attachments)}
          ${page.slug === 'aukcionai' ? `<div class="aukcionai-bank-wrap">${renderBankTransferCard(lang)}</div>` : ''}
        </div>
      </section>`;
      break;
  }

  return `${specializedHtml}${renderRelatedStrip(lang, page.slug)}`;
}
