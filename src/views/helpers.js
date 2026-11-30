import sanitizeHtml from 'sanitize-html';
import { t } from '../i18n/index.js';
import { renderExpandSvg } from './illustrations.js';

const ALLOWED_TAGS = [
  'h2', 'h3', 'h4', 'p', 'br', 'hr',
  'ul', 'ol', 'li', 'blockquote',
  'strong', 'b', 'em', 'i', 'u', 's', 'small', 'sub', 'sup',
  'a', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption',
  'div', 'span', 'figure', 'figcaption'
];

/** Escape untrusted text for safe HTML text and attribute interpolation. */
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Serialize JSON safely for embedding inside <script> tags. */
export function safeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** Clean legacy WordPress shortcodes, MS Word style dumps, Cyrillic "Еur", and excess spacing from text. */
export function cleanLegacyWpText(text) {
  if (!text) return '';
  let out = String(text);
  // Extract readable titles from [volcanno_heading ... title="..."] or [vc_hoverbox ... hover_title="..."] before stripping tags
  out = out.replace(/\[(?:volcanno_heading|vc_hoverbox)[^\]]*?\b(?:hover_title|title)\s*=\s*[”"']([^”"']+)[”"'][^\]]*\]/gi, ' $1 ');
  // Strip remaining WordPress / WPBakery / Elementor shortcodes
  out = out.replace(/\[\/?(?:vc_|volcanno_|elementor|contact-form|caption|gallery|rev_slider)[a-z0-9_-]*(?:\s[^\]]*)?\]/gi, ' ');
  // Strip MS Word pasted style definitions (handles both full blocks and truncated summaries without closing })
  out = out.replace(/Normal\s+0\s+\d+(?:\s+(?:false|true|[A-Z]{1,4}(?:-[A-Z0-9]+)?)){2,}[\s\S]*?(?:\}|$)/gi, ' ');
  out = out.replace(/\/\*\s*Style Definitions\s*\*\/[\s\S]*?(?:\}|$)/gi, ' ');
  out = out.replace(/table\.MsoNormalTable[\s\S]*?(?:\}|$)/gi, ' ');
  // Fix Cyrillic capital 'Е' (U+0415) in 'Еur' -> 'Eur' and non-breaking spaces
  out = out.replace(/\u0415ur\b/g, 'Eur');
  out = out.replace(/&nbsp;|\u00a0/g, ' ');
  return out.replace(/\s+/g, ' ').trim();
}

/** Format a clean passenger-facing summary without leading duplicate page title or legacy WP junk. */
export function formatCleanSummary(rawSummary, title = '', maxLen = 240) {
  let clean = cleanLegacyWpText(rawSummary);
  if (!clean) return '';
  const cleanTitle = cleanLegacyWpText(title);
  if (cleanTitle && clean.toLowerCase().startsWith(cleanTitle.toLowerCase())) {
    clean = clean.slice(cleanTitle.length).replace(/^[\s:–—\-|·.,]+/, '').trim();
  }
  if (!clean || clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen);
  const lastSpace = sliced.lastIndexOf(' ');
  const cut = lastSpace > Math.floor(maxLen * 0.6) ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.replace(/[.,;:\-–\s]+$/, '')}…`;
}

/** Sanitize stored HTML fragments (from vrap.lt WordPress ingestion) against XSS and legacy WP/Word markup bloat. */
export function sanitizeRichHtml(html) {
  if (!html) return '';
  let pre = String(html);
  // Remove HTML comments & embedded style blocks
  pre = pre.replace(/<!--[\s\S]*?-->/g, '');
  pre = pre.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  // Extract headings from [volcanno_heading ...] / [vc_hoverbox ...] and strip shortcodes
  pre = pre.replace(/\[(?:volcanno_heading|vc_hoverbox)[^\]]*?\b(?:hover_title|title)\s*=\s*[”"']([^”"']+)[”"'][^\]]*\]/gi, (_m, ttl) => `<h3>${escapeHtml(ttl)}</h3>`);
  pre = pre.replace(/\[\/?(?:vc_|volcanno_|elementor|contact-form|caption|gallery|rev_slider)[a-z0-9_-]*(?:\s[^\]]*)?\]/gi, ' ');
  // Strip MS Word pasted Style Definitions
  pre = pre.replace(/Normal\s+0\s+\d+(?:\s+(?:false|true|[A-Z]{1,4}(?:-[A-Z0-9]+)?)){2,}[\s\S]*?(?:mso-[^\n]*\}|\*\/[\s\S]*?\})/gi, ' ');
  pre = pre.replace(/\/\*\s*Style Definitions\s*\*\/[\s\S]*?\}/gi, ' ');
  pre = pre.replace(/table\.MsoNormalTable[\s\S]*?\}/gi, ' ');
  // Fix Cyrillic 'Еur' -> 'Eur'
  pre = pre.replace(/\u0415ur\b/g, 'Eur');

  let clean = sanitizeHtml(pre, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: {
      a: ['href', 'title', 'target', 'rel'],
      th: ['colspan', 'rowspan', 'scope'],
      td: ['colspan', 'rowspan'],
      table: ['class']
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowProtocolRelative: false,
    transformTags: {
      a: (tagName, attribs) => {
        const next = { ...attribs };
        if (next.href && /^https?:\/\//i.test(next.href)) {
          next.rel = 'noopener noreferrer';
          next.target = '_blank';
        }
        return { tagName, attribs: next };
      },
      div: () => ({ tagName: 'div', attribs: {} }),
      span: () => ({ tagName: 'span', attribs: {} }),
      table: () => ({ tagName: 'table', attribs: { class: 'data-table' } }),
    }
  });

  // Remove empty spacer paragraphs/divs and excessive <br> sequences
  clean = clean.replace(/<p>(?:\s|&nbsp;|\u00a0|<br\s*\/?>)*<\/p>/gi, '');
  clean = clean.replace(/<div>(?:\s|&nbsp;|\u00a0)*<\/div>/gi, '');
  clean = clean.replace(/(<br\s*\/?>\s*){3,}/gi, '<br><br>');
  return clean.trim();
}

/** Safely parse a JSON column with fallback. */
export function parseJsonSafe(raw, fallback) {
  if (!raw) return fallback;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/** Format numeric euro price with 2 decimals. */
export function formatEur(val) {
  if (val == null || !Number.isFinite(Number(val))) return '—';
  return `${Number(val).toFixed(2)} €`;
}

/** Pick localized corridor title from title_json with Lithuanian fallback. */
export function pickCorridorTitle(corridor, lang) {
  if (!corridor) return '';
  const titles = parseJsonSafe(corridor.title_json, {});
  return titles[lang] || titles.en || titles.lt || corridor.title_lt || corridor.slug;
}

/** Pick localized fields for an announcement or site_page row. */
export function pickTranslatedRecord(row, lang) {
  if (!row) return { title: '', summary: '', bodyHtml: '' };
  const tr = parseJsonSafe(row.translations_json, {});
  const entry = tr && typeof tr === 'object' ? tr[lang] : null;
  const title = (entry && (entry.title || entry.title_lt)) || row.title_lt || '';
  const summary = (entry && (entry.summary || entry.summary_lt)) || row.summary_lt || '';
  const bodyHtml = (entry && (entry.bodyHtml || entry.body_html || entry.body_html_lt)) || row.body_html_lt || '';
  return { title, summary, bodyHtml };
}

/** Compute readable contrasting text color (#111827 or #FFFFFF) for an arbitrary 6-hex route badge. */
export function contrastTextForHex(hexColor) {
  const clean = String(hexColor || '').replace(/^#/, '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '#FFFFFF';
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return lum > 0.35 ? '#111827' : '#FFFFFF';
}

/** Shared button rendering for expanding/reducing the interactive MapLibre shell across all map views. */
export function renderExpandMapButton(expandLabel) {
  return `<button type="button" id="expand-map-btn" class="btn btn--secondary btn--sm" data-expand-map aria-pressed="false" aria-controls="planner-map-shell" aria-label="${escapeHtml(expandLabel)}" title="${escapeHtml(expandLabel)}"><span class="expand-map-btn__icon" aria-hidden="true">${renderExpandSvg('ui-icon')}</span><span class="btn-label-desktop">${escapeHtml(expandLabel)}</span></button>`;
}

/** Render concise Before -> After scannable change pills/items on alert cards and route notices. */
export function renderAlertChangesHtml(lang, changes = [], { limit = 4 } = {}) {
  if (!Array.isArray(changes) || changes.length === 0) return '';
  const items = changes.slice(0, limit);
  const rowsHtml = items
    .map((ch) => {
      if (ch.kind === 'time') {
        const prefix = [ch.route ? `#${ch.route}` : '', ch.label || ''].filter(Boolean).join(' · ');
        return `<li class="alert-diff-item alert-diff-item--time">
          ${prefix ? `<span class="alert-diff-context">${escapeHtml(prefix)}</span>` : ''}
          <span class="alert-diff-times tabular-nums">
            <span class="alert-diff-old">${escapeHtml(t(lang, 'alerts.beforeLabel'))}: ${escapeHtml(ch.before)}</span>
            <span aria-hidden="true">→</span>
            <strong class="alert-diff-new">${escapeHtml(t(lang, 'alerts.afterLabel'))}: ${escapeHtml(ch.after)}</strong>
          </span>
        </li>`;
      }
      const badgeKey =
        ch.kind === 'stop_added'
          ? 'alerts.stopAddedBadge'
          : ch.kind === 'stop_removed'
            ? 'alerts.stopRemovedBadge'
            : 'alerts.stopRelocatedBadge';
      const symbol = ch.kind === 'stop_added' ? '+' : ch.kind === 'stop_removed' ? '−' : '⇄';
      const cls =
        ch.kind === 'stop_added'
          ? 'added'
          : ch.kind === 'stop_removed'
            ? 'removed'
            : 'relocated';
      const stopName = ch.label || ch.after || ch.before || '';
      const stopEl = ch.stopUrl
        ? `<a class="alert-diff-stop-link" href="${escapeHtml(ch.stopUrl)}">${escapeHtml(stopName)}</a>`
        : `<span class="alert-diff-stop-name">${escapeHtml(stopName)}</span>`;
      return `<li class="alert-diff-item alert-diff-item--${cls}">
        <span class="alert-diff-badge alert-diff-badge--${cls}"><span aria-hidden="true">${symbol}</span> ${escapeHtml(t(lang, badgeKey))}</span>
        ${ch.route ? `<span class="alert-diff-route tabular-nums">#${escapeHtml(ch.route)}</span>` : ''}
        ${stopEl}
      </li>`;
    })
    .join('');
  return `<div class="alert-diff-wrap">
    <div class="alert-diff-title">${escapeHtml(t(lang, 'alerts.whatChangedHeading'))}</div>
    <ul class="alert-diff-list">${rowsHtml}</ul>
  </div>`;
}

/** Shared Before/After comparison toggle bar & legend rendered inside interactive route/alert map shells. */
export function renderMapCompareToolbar(lang, { hasDiff = false, pendingStopNames = [] } = {}) {
  const pendingNote =
    Array.isArray(pendingStopNames) && pendingStopNames.length > 0
      ? t(lang, 'alerts.pendingGtfsStopNote', { stops: pendingStopNames.join(', ') })
      : '';
  return `<div class="map-compare-toolbar">
    <div id="map-compare-bar" class="map-compare-bar" role="group" aria-label="${escapeHtml(t(lang, 'alerts.whatChangedHeading'))}"${hasDiff ? '' : ' hidden'}>
      <button type="button" class="btn btn--primary btn--sm map-compare-btn is-active" data-map-compare-mode="both" aria-pressed="true">${escapeHtml(t(lang, 'alerts.compareBothBtn'))}</button>
      <button type="button" class="btn btn--secondary btn--sm map-compare-btn" data-map-compare-mode="before" aria-pressed="false">${escapeHtml(t(lang, 'alerts.beforeOnlyBtn'))}</button>
      <button type="button" class="btn btn--secondary btn--sm map-compare-btn" data-map-compare-mode="after" aria-pressed="false">${escapeHtml(t(lang, 'alerts.afterOnlyBtn'))}</button>
    </div>
    <div id="map-compare-legend" class="map-legend map-compare-legend"${hasDiff ? '' : ' hidden'}>
      <span class="map-legend__item"><span class="map-swatch map-swatch--after" aria-hidden="true"></span> ${escapeHtml(t(lang, 'alerts.legendAfterLine'))}</span>
      <span class="map-legend__item"><span class="map-swatch map-swatch--before" aria-hidden="true"></span> ${escapeHtml(t(lang, 'alerts.legendBeforeLine'))}</span>
      <span class="map-legend__item"><span class="map-pin-key map-pin-key--added" aria-hidden="true">+</span> ${escapeHtml(t(lang, 'alerts.stopAddedBadge'))}</span>
      <span class="map-legend__item"><span class="map-pin-key map-pin-key--removed" aria-hidden="true">−</span> ${escapeHtml(t(lang, 'alerts.stopRemovedBadge'))}</span>
      <span class="map-legend__item"><span class="map-pin-key map-pin-key--relocated" aria-hidden="true">⇄</span> ${escapeHtml(t(lang, 'alerts.stopRelocatedBadge'))}</span>
    </div>
    <p id="map-pending-note" class="muted-note map-pending-note"${pendingNote ? '' : ' hidden'}>${escapeHtml(pendingNote)}</p>
  </div>`;
}

/** Direct in-portal navigation bridge appended inside expanded notices so riders never hunt for schedules or maps. */
export function renderAlertPortalBridge(lang, item) {
  const routes = Array.isArray(item.routes) ? item.routes : [];
  const stopLinks = Array.isArray(item.stopLinks) ? item.stopLinks : [];
  const hasAny = routes.length > 0 || stopLinks.length > 0 || item.corridor || item.sourceUrl;
  if (!hasAny) return '';

  const routeLinksHtml = routes
    .map(
      (r) => `<a class="btn btn--secondary btn--sm alert-bridge-link" href="${escapeHtml(r.routeUrl)}">${escapeHtml(t(lang, 'alerts.openRouteTimetable', { route: r.shortName }))}</a>
        <a class="btn btn--ghost btn--sm alert-bridge-link" href="${escapeHtml(r.mapUrl)}">${escapeHtml(r.hasCompareDiff ? t(lang, 'alerts.compareBeforeAfterMap') : t(lang, 'alerts.openRouteMap'))}</a>`,
    )
    .join('');

  const corridorHtml =
    item.corridor && routes.length === 0
      ? `<a class="btn btn--secondary btn--sm alert-bridge-link" href="${escapeHtml(item.corridor.url)}">${escapeHtml(t(lang, 'alerts.viewCorridorRoutes', { corridor: item.corridor.title }))}</a>`
      : '';

  const stopsHtml = stopLinks
    .map(
      (s) =>
        `<a class="chip alert-bridge-stop" href="${escapeHtml(s.stopUrl)}">${escapeHtml(s.stopName)}</a>`,
    )
    .join('');

  const sourceHtml = item.sourceUrl
    ? `<a class="alert-source-link" href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t(lang, 'alerts.originalSourceLink'))} ↗</a>`
    : '';

  return `<div class="alert-portal-bridge">
    <div class="alert-portal-bridge__title">${escapeHtml(t(lang, 'alerts.portalDirectLinksHeading'))}</div>
    <div class="alert-portal-bridge__links">${routeLinksHtml}${corridorHtml}${stopsHtml}</div>
    ${sourceHtml ? `<div class="alert-portal-bridge__source">${sourceHtml}</div>` : ''}
  </div>`;
}
