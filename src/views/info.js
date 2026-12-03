import { t } from '../i18n/index.js';
import { resolveTheme } from '../themes/registry.js';
import {
  cleanLegacyWpText,
  escapeHtml,
  formatCleanSummary,
  formatEur,
  parseJsonSafe,
  pickTranslatedRecord,
  sanitizeRichHtml,
} from './helpers.js';
import {
  INFO_DIRECTORY_GROUPS,
  renderAdaptedInfoSlugBody,
  renderBankTransferCard,
} from './infoPages.js';
import { renderExternalArrowSvg } from './illustrations.js';

const RENTAL_SLUGS = new Set(['autobusu-nuoma', 'patalpu-nuoma']);

const EXCLUDED_FROM_INFO_SECTIONS = new Set([
  'kontaktai',
  'autobusu-nuoma-naujas',
  'isuzu-turquoise-2016-m',
  'home-it-security',
  'menesiniai-bilietai',
  'aktuali-informacija',
  'tvarkarasciai',
  'cekoniskiu-kryptis',
  'nemencines-kryptis',
  'paberzes-kryptis',
  'rudnininku-kryptis',
  'rukainiu-kryptis',
  'sumsko-kryptis',
  'turgieliu-kryptis',
  'vilnius-vaduvos-mazieji-lygainiai',
]);

const CONTRADICTIONS_LT = {
  'contradiction-empty-tvarkarasciai-iframe': {
    shortId: 'C-05',
    title: 'Tuščias /tvarkarasciai iframe langas ir likę šablono puslapiai',
    vrap: 'Senajame /tvarkarasciai puslapyje buvo tuščias iframe (0 simbolių teksto); TVS API rodė 51 šablono puslapį.',
    gtfs: 'GTFS turi 136 maršrutus, 2 000 stotelių ir 30 470 išvykimų; paruošta 4 246 RC adresų.',
    decision: '51 demonstracinis puslapis pašalintas iš viešosios sąsajos; tvarkaraščiai rodomi tiesiogiai iš GTFS.',
  },
  'contradiction-static-png-vs-gtfs': {
    shortId: 'C-01',
    title: '485 statiniai PNG tvarkaraščiai (405 iš 2022–2024 m.) ir 2026 m. GTFS',
    vrap: 'Seni PNG paveikslėliai Maišiagaloje ir Nemenčinėje skyrėsi keliais minutiniais išvykimais nuo naujų reisų.',
    gtfs: 'Oficialiame Vilniaus rajono GTFS yra 136 maršrutai, 1 672 reisai ir 30 470 sustojimų.',
    decision: 'Pagrindiniu šaltiniu pasirinktas GTFS + operatyviniai pataisymai; seni PNG palikti maršrutų archyve su įspėjimu.',
  },
  'contradiction-2026-news-vs-corridor-pages': {
    shortId: 'C-02',
    title: '2026 m. eismo pranešimai nebuvo atnaujinti senose krypčių lentelėse',
    vrap: 'Nauji 174, 137, 230, 232, 233, 236 maršrutų ir Rūdninkų remonto pranešimai nebuvo įtraukti į senuosius paveikslėlius.',
    gtfs: 'Sukurti 6 operatyviniai pakeitimai (timetable_overrides) ir susieti aktyvūs pranešimai.',
    decision: 'Pranešimų kortelės ir tvarkaraščių pataisymai susieti su maršrutais bei rodomi planuoklyje be iššokančių langų.',
  },
  'contradiction-legal-entity-and-monthly-passes': {
    shortId: 'C-03',
    title: 'Įmonės įvardijimo skirtumai ir paslėpta mėnesinių bilietų lentelė',
    vrap: 'Mėnesinių bilietų kainos buvo paslėptos CSS klasėmis „elementor-hidden-*“ su kirilicos raide „Е“ žodyje „Eur“; kai kurių krypčių kainos nevienodos.',
    gtfs: 'GTFS nurodyta „Vilniaus r. sav.“ (53), o įmonės rekvizituose — SĮ „Vilniaus rajono autobusų parkas“ (302409486); nuo 2026-01-01 PVM 9 % → 12 %.',
    decision: 'Pavadinimas suvienodintas į SĮ „Vilniaus rajono autobusų parkas“ (302409486); lentelė atverta viešai su T3-410 ir PVM pastaba.',
  },
  'contradiction-contacts-addresses-and-hours': {
    shortId: 'C-04',
    title: 'Skirtingi Nemenčinės adresai (Bažnyčios g. 21 ir Švenčionių g. 112) bei darbo laikas',
    vrap: 'Administracija — Bažnyčios g. 21 (I–V 08:00–17:00), dispečerinė — Švenčionių g. 112 (04:30–09:00 ir 17:00–22:45).',
    gtfs: 'GTFS nurodytas savivaldybės telefonas; Registrų centras turi abu tikslius adresus.',
    decision: 'Rodyti abu adresai pagal paskirtį ir tikrasis „Europe/Vilnius“ darbo laiko indikatorius „Radiniuose“ bei „Informacijoje“.',
  },
};

function translateCategory(lang, keyPath, fallback) {
  const translated = t(lang, `${keyPath}.${fallback}`);
  return translated && !translated.startsWith(keyPath) ? translated : fallback;
}

function renderAttachments(attachmentsRaw) {
  const list = parseJsonSafe(attachmentsRaw, []);
  if (!Array.isArray(list) || list.length === 0) return '';
  return `<ul class="attachments-list">
    ${list
      .map((att) => {
        const href = typeof att === 'string' ? att : att?.url || att?.href || '';
        const label = typeof att === 'string' ? att.split('/').pop() : att?.title || att?.label || href.split('/').pop();
        if (!href) return '';
        return `<li><a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(cleanLegacyWpText(label) || href)}</a></li>`;
      })
      .filter(Boolean)
      .join('')}
  </ul>`;
}

function renderSitePageCard(lang, page) {
  const tr = pickTranslatedRecord(page, lang);
  const titleClean = cleanLegacyWpText(tr.title) || page.slug;
  const summaryClean = formatCleanSummary(tr.summary, titleClean, 240);
  const bodySafe = sanitizeRichHtml(tr.bodyHtml);
  const categoryLabel = translateCategory(lang, 'info.pageCategories', page.category);
  return `<article class="card info-page-card" id="page-${escapeHtml(page.slug)}">
    <div class="info-page-card__head">
      <h3><a href="/${escapeHtml(lang)}/info/${encodeURIComponent(page.slug)}">${escapeHtml(titleClean)}</a></h3>
      <span class="badge">${escapeHtml(categoryLabel)}</span>
    </div>
    ${summaryClean ? `<p class="info-page-card__summary">${escapeHtml(summaryClean)}</p>` : ''}
    ${renderAttachments(page.attachments_json)}
    ${
      bodySafe
        ? `<details class="info-page-card__details">
            <summary>${escapeHtml(t(lang, 'info.readFullText'))}</summary>
            <div class="rich-html">${bodySafe}</div>
          </details>`
        : ''
    }
  </article>`;
}

export function renderInfoPage({
  lang,
  monthlyPasses = [],
  tariffRules = [],
  sitePages = [],
  contradictions = [],
  auditMeta = [],
  theme = null,
}) {
  const activeTheme = theme || resolveTheme();
  const rentalPages = sitePages.filter((p) => RENTAL_SLUGS.has(p.slug));
  const governancePages = sitePages.filter(
    (p) => !RENTAL_SLUGS.has(p.slug) && !EXCLUDED_FROM_INFO_SECTIONS.has(p.slug),
  );
  const pageBySlug = new Map(sitePages.map((p) => [p.slug, p]));
  const excludedMeta = auditMeta.find((m) => m.key === 'excluded_demo_pages');
  const excludedObj = excludedMeta ? parseJsonSafe(excludedMeta.value_json, null) : null;

  const directoryGroupsHtml = INFO_DIRECTORY_GROUPS.map((group) => {
    const linksHtml = group.items
      .map((item) => {
        const dbRow = pageBySlug.get(item.slug);
        const title = dbRow ? cleanLegacyWpText(pickTranslatedRecord(dbRow, lang).title) || item.fallbackTitle : item.fallbackTitle;
        return `<a class="card info-dir-link" href="/${escapeHtml(lang)}/info/${encodeURIComponent(item.slug)}">
          <strong>${escapeHtml(title)}</strong>
          <span>${escapeHtml(item.desc)}</span>
        </a>`;
      })
      .join('');
    return `<div class="info-directory-group">
      <h3>${escapeHtml(t(lang, group.titleKey))}</h3>
      <div class="info-directory-grid">${linksHtml}</div>
    </div>`;
  }).join('');

  const passesRows = monthlyPasses
    .map((mp) => {
      const rawNote = String(mp.notes_lt || '');
      const noteText =
        rawNote.includes('elementor-hidden') || rawNote.includes('kirilicos')
          ? t(lang, 'info.passArchiveNote')
          : cleanLegacyWpText(rawNote) || '—';
      return `<tr>
        <td>${escapeHtml(cleanLegacyWpText(mp.route_label))}</td>
        <td>${escapeHtml(mp.pass_type === 'all_days' ? t(lang, 'info.passTypeAllDays') : t(lang, 'info.passTypeWorkdays'))}</td>
        <td class="tabular-nums">${escapeHtml(formatEur(mp.price_full_eur))}</td>
        <td class="tabular-nums">${escapeHtml(formatEur(mp.price_50_eur))}</td>
        <td class="tabular-nums">${escapeHtml(formatEur(mp.price_80_eur))}</td>
        <td>${escapeHtml(noteText)}</td>
      </tr>`;
    })
    .join('');

  const tariffRows = tariffRules
    .map(
      (tr) => `<tr>
        <td class="tabular-nums"><strong>${escapeHtml(tr.code)}</strong></td>
        <td class="tabular-nums">${escapeHtml(tr.effective_from)}</td>
        <td>${escapeHtml(tr.decision_ref)}</td>
        <td class="tabular-nums">${escapeHtml(formatEur(tr.rate_per_km_eur))}</td>
        <td class="tabular-nums">${escapeHtml(formatEur(tr.min_suburban_eur))}</td>
        <td class="tabular-nums">${escapeHtml(formatEur(tr.city_flat_eur))}</td>
      </tr>`,
    )
    .join('');

  const contradictionRows = contradictions
    .map((c) => {
      const ltMapped = lang === 'lt' ? CONTRADICTIONS_LT[c.id] : null;
      const displayId = ltMapped?.shortId || c.id;
      const catLabel = translateCategory(lang, 'info.contradictionCategories', c.category);
      const titleText = ltMapped?.title || cleanLegacyWpText(c.title);
      const vrapText = ltMapped?.vrap || cleanLegacyWpText(c.vrap_lt_evidence);
      const gtfsText = ltMapped?.gtfs || cleanLegacyWpText(c.gtfs_evidence);
      const decisionText = ltMapped?.decision || cleanLegacyWpText(c.decision_taken);
      const statusText =
        c.resolution_status === 'resolved_autonomously'
          ? t(lang, 'info.statusResolved')
          : cleanLegacyWpText(c.resolution_status);
      return `<tr>
        <td class="tabular-nums"><code>${escapeHtml(displayId)}</code></td>
        <td>${escapeHtml(catLabel)}</td>
        <td>${escapeHtml(titleText)}</td>
        <td>${escapeHtml(vrapText)}</td>
        <td>${escapeHtml(gtfsText)}</td>
        <td>${escapeHtml(decisionText)}</td>
        <td><span class="badge badge--direct">${escapeHtml(statusText)}</span></td>
      </tr>`;
    })
    .join('');

  return `<div class="container">
    <header class="page-head">
      <div>
        <h1>${escapeHtml(t(lang, 'info.title'))}</h1>
        <p class="page-head__sub">${escapeHtml(t(lang, 'info.subtitle'))}</p>
      </div>
    </header>

    <nav class="chip-bar info-tabs" aria-label="${escapeHtml(t(lang, 'info.title'))}">
      <a class="chip" href="#sec-directory">${escapeHtml(t(lang, 'info.directoryHeading'))}</a>
      <a class="chip" href="#sec-passes">${escapeHtml(t(lang, 'info.tabs.passes'))}</a>
      <a class="chip" href="#sec-tariffs">${escapeHtml(t(lang, 'info.tabs.tariffs'))}</a>
      <a class="chip" href="#sec-contacts">${escapeHtml(t(lang, 'info.tabs.contacts'))}</a>
      <a class="chip" href="#sec-video">${escapeHtml(t(lang, 'info.tabs.explainerVideo'))}</a>
      <a class="chip" href="#sec-rental">${escapeHtml(t(lang, 'info.tabs.rental'))}</a>
      <a class="chip" href="#sec-governance">${escapeHtml(t(lang, 'info.tabs.governance'))}</a>
      <a class="chip" href="#sec-contradictions">${escapeHtml(t(lang, 'info.tabs.contradictions'))}</a>
      <a class="chip" href="/${escapeHtml(lang)}/ai">${escapeHtml(t(lang, 'info.aiGuideChip'))}</a>
    </nav>

    <section class="section" id="sec-directory">
      <div class="section-head">
        <h2>${escapeHtml(t(lang, 'info.directoryHeading'))}</h2>
        <a class="btn btn--primary btn--sm" href="/${escapeHtml(lang)}/contacts">${escapeHtml(t(lang, 'info.openContactsPage'))}</a>
      </div>
      ${directoryGroupsHtml}
    </section>

    <section class="section" id="sec-passes">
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
              <th>${escapeHtml(t(lang, 'info.passesTableHeaders.notes'))}</th>
            </tr>
          </thead>
          <tbody>
            ${passesRows || '<tr><td colspan="6">—</td></tr>'}
          </tbody>
        </table>
      </div>
      <div class="aukcionai-bank-wrap">${renderBankTransferCard(lang)}</div>
    </section>

    <section class="section" id="sec-tariffs">
      <h2>${escapeHtml(t(lang, 'info.t3410Title'))}</h2>
      <div class="card table-scroll" tabindex="0" role="region" aria-label="${escapeHtml(t(lang, 'info.t3410Title'))}">
        <table class="data-table">
          <thead>
            <tr>
              <th>${escapeHtml(t(lang, 'info.tariffHeaders.code'))}</th>
              <th>${escapeHtml(t(lang, 'info.tariffHeaders.effectiveFrom'))}</th>
              <th>${escapeHtml(t(lang, 'info.tariffHeaders.decisionRef'))}</th>
              <th>${escapeHtml(t(lang, 'info.tariffHeaders.ratePerKm'))}</th>
              <th>${escapeHtml(t(lang, 'info.tariffHeaders.minSuburban'))}</th>
              <th>${escapeHtml(t(lang, 'info.tariffHeaders.cityFlat'))}</th>
            </tr>
          </thead>
          <tbody>
            ${tariffRows || '<tr><td colspan="6">—</td></tr>'}
          </tbody>
        </table>
      </div>
      ${tariffRules.map((tr) => `<p class="card muted-note info-note-box">${escapeHtml(cleanLegacyWpText(tr.description_lt))}</p>`).join('')}
    </section>

    <section class="section" id="sec-contacts">
      <h2>${escapeHtml(t(lang, 'info.tabs.contacts'))}</h2>
      <div class="contacts-grid">
        <article class="card">
          <h3>${escapeHtml(t(lang, 'info.dispatchHeading'))}</h3>
          <p class="tabular-nums"><a class="btn btn--primary" href="tel:+37052371837">+370 5 237 1837</a></p>
          <p class="muted-note">${escapeHtml(t(lang, 'info.dispatchHours'))}</p>
        </article>
        <article class="card">
          <h3>${escapeHtml(t(lang, 'info.officeHeading'))}</h3>
          <p class="tabular-nums"><a class="btn btn--secondary" href="tel:+37052381047">+370 5 238 1047</a></p>
          <p class="muted-note">${escapeHtml(t(lang, 'info.officeHours'))}</p>
          <p class="muted-note"><strong>${escapeHtml(t(lang, 'info.adminAddress'))}:</strong> Bažnyčios g. 21, Nemenčinė, LT-15172</p>
        </article>
        <article class="card">
          <h3>${escapeHtml(t(lang, 'lostFound.emailPark'))}</h3>
          <p><a class="btn btn--secondary" href="mailto:info@vrap.lt">info@vrap.lt</a></p>
          <p class="muted-note"><strong>${escapeHtml(t(lang, 'info.depotAddress'))}:</strong> Švenčionių g. 112, Nemenčinė, Vilniaus r.</p>
        </article>
        <article class="card">
          <h3>${escapeHtml(t(lang, 'footer.brandName'))}</h3>
          <p class="muted-note"><strong>${escapeHtml(t(lang, 'info.companyCode'))}:</strong> <span class="tabular-nums">302409486</span></p>
          <p class="muted-note"><strong>${escapeHtml(t(lang, 'info.bankAccount'))}:</strong> <span class="tabular-nums">LT257300010116840083</span> (Swedbank)</p>
        </article>
      </div>
      <div class="contact-actions contact-actions--spaced">
        <a class="btn btn--primary" href="/${escapeHtml(lang)}/contacts">${escapeHtml(t(lang, 'info.openContactsPage'))}</a>
      </div>
    </section>

    <section class="section" id="sec-video">
      <h2>${escapeHtml(t(lang, 'info.videoHeading'))}</h2>
      <div class="card video-card">
        <video id="info-explainer-video" class="explainer-video" controls playsinline preload="metadata" poster="${escapeHtml(activeTheme.assets.busHero)}" aria-label="${escapeHtml(t(lang, 'info.videoHeading'))}">
          <source src="/media/vrap-explainer-lt.mp4" type="video/mp4">
          <track kind="captions" srclang="lt" label="Lietuvių" src="/media/vrap-explainer-lt.vtt">
          <track kind="subtitles" srclang="en" label="English" src="/media/vrap-explainer-en.vtt">
        </video>
        <div class="video-card__foot">
          <p class="muted-note">${escapeHtml(t(lang, 'info.videoCaption'))}</p>
          <div class="video-card__actions">
            <button
              type="button"
              id="info-video-cc-toggle"
              class="btn btn--secondary btn--sm btn-cc"
              data-video-cc-toggle="info-explainer-video"
              data-lang="${escapeHtml(lang)}"
              data-label-show="${escapeHtml(t(lang, 'info.captionsShow'))}"
              data-label-hide="${escapeHtml(t(lang, 'info.captionsHide'))}"
              aria-pressed="false"
            >${escapeHtml(t(lang, 'info.captionsShow'))}</button>
            <a class="btn btn--secondary btn--sm" href="/media/vrap-explainer-lt.mp4" target="_blank" rel="noopener noreferrer">
              <span>${escapeHtml(t(lang, 'info.videoOpenNewTab'))}</span>${renderExternalArrowSvg()}
            </a>
          </div>
        </div>
        <details class="video-transcript">
          <summary>${escapeHtml(t(lang, 'info.videoTranscriptToggle'))}</summary>
          <p class="muted-note">${escapeHtml(t(lang, 'info.videoTranscriptBody'))}</p>
        </details>
      </div>
    </section>

    <section class="section" id="sec-rental">
      <h2>${escapeHtml(t(lang, 'info.tabs.rental'))}</h2>
      <div class="stack">
        ${rentalPages.map((p) => renderSitePageCard(lang, p)).join('') || `<p class="card muted-note">—</p>`}
      </div>
    </section>

    <section class="section" id="sec-governance">
      <h2>${escapeHtml(t(lang, 'info.tabs.governance'))}</h2>
      <div class="stack">
        ${governancePages.map((p) => renderSitePageCard(lang, p)).join('') || `<p class="card muted-note">—</p>`}
      </div>
    </section>

    <section class="section" id="sec-contradictions">
      <h2>${escapeHtml(t(lang, 'info.contradictionsHeading'))}</h2>
      ${
        excludedObj
          ? `<p class="muted-note">${escapeHtml(t(lang, 'info.excludedDemoNote', { count: excludedObj.count }))}</p>`
          : ''
      }
      <details class="card contradictions-collapse" open>
        <summary class="contradictions-collapse__summary">${escapeHtml(t(lang, 'info.contradictionsToggle', { count: contradictions.length }))}</summary>
        <div class="table-scroll" tabindex="0" role="region" aria-label="${escapeHtml(t(lang, 'info.contradictionsHeading'))}">
          <table class="data-table">
            <thead>
              <tr>
                <th>${escapeHtml(t(lang, 'info.contradictionColumns.id'))}</th>
                <th>${escapeHtml(t(lang, 'info.contradictionColumns.category'))}</th>
                <th>${escapeHtml(t(lang, 'info.contradictionColumns.title'))}</th>
                <th>${escapeHtml(t(lang, 'info.contradictionColumns.vrapEvidence'))}</th>
                <th>${escapeHtml(t(lang, 'info.contradictionColumns.gtfsEvidence'))}</th>
                <th>${escapeHtml(t(lang, 'info.contradictionColumns.decision'))}</th>
                <th>${escapeHtml(t(lang, 'info.contradictionColumns.status'))}</th>
              </tr>
            </thead>
            <tbody>
              ${contradictionRows || '<tr><td colspan="7">—</td></tr>'}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  </div>`;
}

export function renderInfoSlugPage({ lang, page, monthlyPasses = [], tariffRules = [] }) {
  if (!page) {
    return `<div class="container"><div class="card empty-state"><h1>404</h1><a class="btn btn--primary" href="/${escapeHtml(lang)}/info">${escapeHtml(t(lang, 'common.back'))}</a></div></div>`;
  }
  const tr = pickTranslatedRecord(page, lang);
  const titleClean = cleanLegacyWpText(tr.title) || page.slug;
  const categoryLabel = translateCategory(lang, 'info.pageCategories', page.category);
  const adaptedHtml = renderAdaptedInfoSlugBody({ lang, page, monthlyPasses, tariffRules });
  return `<div class="container">
    <nav class="breadcrumb" aria-label="${escapeHtml(t(lang, 'nav.breadcrumbAria'))}">
      <a href="/${escapeHtml(lang)}/info">${escapeHtml(t(lang, 'nav.info'))}</a> /
      <span aria-current="page">${escapeHtml(titleClean)}</span>
    </nav>
    <header class="page-head">
      <div>
        <span class="badge">${escapeHtml(categoryLabel)}</span>
        <h1>${escapeHtml(titleClean)}</h1>
      </div>
    </header>
    ${adaptedHtml}
    ${page.source_url ? `<p class="muted-note"><a href="${escapeHtml(page.source_url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(page.source_url)} ${renderExternalArrowSvg()}</a></p>` : ''}
  </div>`;
}
