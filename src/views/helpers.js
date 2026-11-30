import sanitizeHtml from 'sanitize-html';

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
  return `<button type="button" id="expand-map-btn" class="btn btn--secondary btn--sm" data-expand-map aria-pressed="false" aria-controls="planner-map-shell">⤢ ${escapeHtml(expandLabel)}</button>`;
}
