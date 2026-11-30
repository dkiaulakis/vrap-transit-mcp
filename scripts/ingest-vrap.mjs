import sanitizeHtml from 'sanitize-html';
import { pathToFileURL } from 'url';
import { openDatabase } from '../src/db/schema.js';
import { normalizeText, parseLithuanianEffectiveDate } from '../src/utils/normalize.js';

export { parseLithuanianEffectiveDate };

const WP_BASE = 'https://www.vrap.lt/wp-json/wp/v2';

export const CORRIDOR_META = {
  'nemencines-kryptis': {
    titles: {
      lt: 'Nemenčinės kryptis',
      en: 'Nemenčinė Corridor',
      pl: 'Kierunek Niemenczyn',
      ru: 'Неменчинское направление'
    },
    knownRoutes: ['144', '146', '148', '148A', '149M', '154', '157', '158', '160', '163', '171', '171A', '172', '173', '174']
  },
  'paberzes-kryptis': {
    titles: {
      lt: 'Paberžės kryptis',
      en: 'Paberžė Corridor',
      pl: 'Kierunek Podbrzezie',
      ru: 'Пабержское направление'
    },
    knownRoutes: ['117', '118', '122', '124', '127', '130', '132', '133', '135', '137']
  },
  'rudnininku-kryptis': {
    titles: {
      lt: 'Rūdninkų kryptis',
      en: 'Rūdninkai Corridor',
      pl: 'Kierunek Rudniki',
      ru: 'Руднинкайское направление'
    },
    knownRoutes: ['225', '226', '227', '230', '232', '233', '236']
  },
  'rukainiu-kryptis': {
    titles: {
      lt: 'Rukainių kryptis',
      en: 'Rukainiai Corridor',
      pl: 'Kierunek Rukojnie',
      ru: 'Рукайняйское направление'
    },
    knownRoutes: ['175', '179', '196', '200', '204', '206']
  },
  'sumsko-kryptis': {
    titles: {
      lt: 'Šumsko kryptis',
      en: 'Šumskas Corridor',
      pl: 'Kierunek Szumsk',
      ru: 'Шумское направление'
    },
    knownRoutes: ['186', '188', '188A']
  },
  'turgieliu-kryptis': {
    titles: {
      lt: 'Turgelių kryptis',
      en: 'Turgeliai Corridor',
      pl: 'Kierunek Turgiele',
      ru: 'Тургяляйское направление'
    },
    knownRoutes: ['211', '212', '212A', '217', '221']
  },
  'cekoniskiu-kryptis': {
    titles: {
      lt: 'Čekoniškių kryptis',
      en: 'Čekoniškės Corridor',
      pl: 'Kierunek Ciechanowiszki',
      ru: 'Чеконишкское направление'
    },
    knownRoutes: ['101', '101A', '108', '110']
  },
  'vilnius-vaduvos-mazieji-lygainiai': {
    titles: {
      lt: 'Vilnius (Vaduvos) – Mažieji Lygainiai',
      en: 'Vilnius (Vaduva) – Mažieji Lygainiai',
      pl: 'Wilno (Waduwy) – Małe Ligojnie',
      ru: 'Вильнюс (Вадувос) – Мажиеи Лигайняй'
    },
    knownRoutes: ['232', '233', '236']
  }
};

const CORRIDOR_SLUGS = new Set(Object.keys(CORRIDOR_META));

const PAGE_CATEGORIES = {
  'menesiniai-bilietai': 'fares',
  'aktuali-informacija': 'fares',
  kontaktai: 'contacts',
  'teisine-informacija': 'legal',
  veikla: 'governance',
  'veiklos-sritys': 'governance',
  'viesieji-pirkimai': 'governance',
  aukcionai: 'governance',
  'korupcijos-prevencija': 'governance',
  'apie-mus': 'about',
  karjera: 'about',
  'home-it-security': 'about',
  tvarkarasciai: 'services',
  'autobusu-nuoma': 'services',
  'autobusu-nuoma-naujas': 'services',
  'isuzu-turquoise-2016-m': 'services',
  'patalpu-nuoma': 'services',
  'keleiviu-kontrole': 'services'
};

export function decodeHtmlEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#039;/gi, "'")
    .replace(/&ndash;/gi, '–')
    .replace(/&mdash;/gi, '—');
}

export function stripHtmlToText(html) {
  return decodeHtmlEntities(String(html || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanSanitizeHtml(html) {
  return sanitizeHtml(String(html || ''), {
    allowedTags: [
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
      'p', 'br', 'hr', 'ul', 'ol', 'li',
      'strong', 'b', 'em', 'i', 'u', 'a',
      'table', 'thead', 'tbody', 'tr', 'th', 'td',
      'blockquote', 'figure', 'figcaption', 'img', 'div', 'span', 'iframe'
    ],
    allowedAttributes: {
      a: ['href', 'title', 'target', 'rel'],
      img: ['src', 'alt', 'title', 'width', 'height'],
      iframe: ['src', 'width', 'height', 'title'],
      div: ['class'],
      section: ['class']
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel']
  });
}

async function fetchJsonWithRetry(url, { timeoutMs = 20000, retries = 3 } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'VRAP-Transit-Ingestor/1.0' }
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      const totalPages = Number(res.headers.get('x-wp-totalpages') || '1');
      const total = Number(res.headers.get('x-wp-total') || '0');
      const data = await res.json();
      return { data, totalPages, total };
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 500 * attempt));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

async function fetchAllWp(endpoint) {
  const first = await fetchJsonWithRetry(`${WP_BASE}/${endpoint}?per_page=100&page=1`);
  const items = Array.isArray(first.data) ? [...first.data] : [];
  for (let p = 2; p <= first.totalPages; p++) {
    const next = await fetchJsonWithRetry(`${WP_BASE}/${endpoint}?per_page=100&page=${p}`);
    if (Array.isArray(next.data)) items.push(...next.data);
  }
  return items;
}

function isRealVrapPage(page) {
  if (page.id === 2267) return true;
  if (page.parent === 2267) return false;
  if (['sample-page', 'elements'].includes(page.slug)) return false;
  if (String(page.link || '').includes('/home-it-security/')) return false;
  return true;
}

function extractAttachments(html) {
  const seen = new Set();
  const list = [];
  const re = /<a\b[^>]*href=["']([^"']+\.(?:pdf|docx?|xlsx?))["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const url = m[1].trim();
    if (seen.has(url)) continue;
    seen.add(url);
    const label = stripHtmlToText(m[2]) || url.split('/').pop();
    const ext = url.split('.').pop().toLowerCase();
    list.push({ url, label, ext });
  }
  return list;
}

function extractCorridorCharts(slug, html) {
  const charts = [];
  const seenUrls = new Set();

  // Track the nearest preceding route heading / effective date hint as we scan
  const headingMatches = [...html.matchAll(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi)].map((m) => ({
    index: m.index,
    text: stripHtmlToText(m[1])
  }));
  const dateMatches = [...html.matchAll(/(?:nuo\s*)?(20\d{2}[-.\s]+\d{2}[-.\s]+\d{2})/gi)].map((m) => ({
    index: m.index,
    text: m[1].replace(/\s+/g, '-')
  }));

  function contextAt(pos) {
    let routeHint = null;
    for (const h of headingMatches) {
      if (h.index < pos && /\d{3}|maršrut/i.test(h.text)) {
        routeHint = h.text.slice(0, 120);
      }
    }
    let effectiveHint = null;
    for (const d of dateMatches) {
      if (d.index < pos) {
        effectiveHint = d.text;
      }
    }
    return { routeHint, effectiveHint };
  }

  // 1. <a href="...png|jpg|jpeg">Stop label</a> (how Elementor corridors store timetable PNGs)
  const linkRe = /<a\b[^>]*href=["']([^"']+\.(?:png|jpe?g))["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = linkRe.exec(html)) !== null) {
    const imageUrl = m[1].trim();
    if (seenUrls.has(imageUrl)) continue;
    seenUrls.add(imageUrl);
    const rawLabel = stripHtmlToText(m[2]).replace(/^[,.;:\s]+|[,.;:\s]+$/g, '').trim();
    const stopLabel = rawLabel || imageUrl.split('/').pop().replace(/\.(png|jpe?g)$/i, '');
    const ctx = contextAt(m.index);
    const labelDate = stopLabel.match(/20\d{2}[-.\s]+\d{2}[-.\s]+\d{2}/);
    const urlDate = imageUrl.match(/\/(20\d{2})\/(\d{2})\//);
    const effectiveHint =
      (labelDate && labelDate[0]) ||
      ctx.effectiveHint ||
      (urlDate ? `${urlDate[1]}-${urlDate[2]}` : null);
    charts.push({
      corridor_slug: slug,
      route_hint: ctx.routeHint,
      stop_label: stopLabel,
      norm_label: normalizeText(stopLabel),
      image_url: imageUrl,
      effective_hint: effectiveHint
    });
  }

  // 2. Direct <img src="...png|jpg|jpeg"> tags (if any timetable images are embedded inline)
  const imgRe = /<img\b[^>]*src=["']([^"']+\.(?:png|jpe?g))["'][^>]*>/gi;
  while ((m = imgRe.exec(html)) !== null) {
    const imageUrl = m[1].trim();
    if (seenUrls.has(imageUrl)) continue;
    seenUrls.add(imageUrl);
    const altMatch = m[0].match(/alt=["']([^"']*)["']/i);
    const stopLabel = (altMatch && decodeHtmlEntities(altMatch[1]).trim()) ||
      imageUrl.split('/').pop().replace(/\.(png|jpe?g)$/i, '');
    const ctx = contextAt(m.index);
    const urlDate = imageUrl.match(/\/(20\d{2})\/(\d{2})\//);
    charts.push({
      corridor_slug: slug,
      route_hint: ctx.routeHint,
      stop_label: stopLabel,
      norm_label: normalizeText(stopLabel),
      image_url: imageUrl,
      effective_hint: ctx.effectiveHint || (urlDate ? `${urlDate[1]}-${urlDate[2]}` : null)
    });
  }

  return charts;
}

function parseNumEur(str) {
  if (!str) return null;
  const cleaned = str.replace(/\s+/g, '').replace(',', '.');
  const val = Number.parseFloat(cleaned);
  return Number.isFinite(val) ? val : null;
}

function parseMonthlyPassesHtml(html) {
  const rows = [];

  // Support standard <table> rows if present
  const tableMatch = html.match(/<table[\s\S]*?<\/table>/i);
  if (tableMatch) {
    const trMatches = [...tableMatch[0].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
    for (const tr of trMatches) {
      const cells = [...tr[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => stripHtmlToText(c[1]));
      if (cells.length >= 3 && /\d+[,.]\d+/.test(cells.join(' '))) {
        const nums = cells.slice(1).map((c) => parseNumEur(c.match(/\d+[,.]\d+/)?.[0])).filter((v) => v != null);
        if (nums.length > 0) {
          rows.push({
            route_label: cells[0],
            pass_type: /kiekvien/i.test(cells.join(' ')) ? 'all_days' : 'workdays',
            price_full_eur: nums[0],
            price_50_eur: nums[1] ?? null,
            price_80_eur: nums[2] ?? null,
            notes_lt: cells.join(' | ')
          });
        }
      }
    }
    if (rows.length > 0) return rows;
  }

  // Elementor structure on live vrap.lt/menesiniai-bilietai/
  // Extract headings + <p> blocks in document order (avoids nested <div> mismatches)
  const blockRe = /<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>|<p[^>]*>([\s\S]*?)<\/p>/gi;
  const tokens = [];
  let m;
  while ((m = blockRe.exec(html)) !== null) {
    const text = stripHtmlToText(m[1] || m[2]);
    if (text) tokens.push(text);
  }

  const isHidden = /elementor-hidden-desktop/.test(html);
  const hasCyrillicE = /\u0415ur/.test(html);
  const visibilityNote = isHidden
    ? 'Pastaba: puslapio HTML šis blokas paslėptas klasėmis elementor-hidden-desktop/tablet/mobile; matomoje dalyje rodoma „Informacija naujinama“.'
    : '';
  const encodingNote = hasCyrillicE ? 'Šaltinyje „Еur“ užrašyta su kirilicos raide Е.' : '';

  const routeRegex = /^(NEMENČINĖ-VILNIUS|VILNIUS-RASTINĖNAI|SMALINĖS-BUBOS|SMALINĖS-PAKONYS\s*I|[A-ZĄČĘĖĮŠŲŪŽ]+-[A-ZĄČĘĖĮŠŲŪŽ]+(?:\s+I+)?)$/;

  let currentRoute = null;
  let pendingPassTypes = [];

  for (const tok of tokens) {
    if (routeRegex.test(tok) && !/KELEIVIŲ KONTROLĖ|MĖNESINIAI BILIETAI/i.test(tok)) {
      currentRoute = tok;
      pendingPassTypes = [];
      continue;
    }
    if (!currentRoute) continue;

    if (/darbo dienų/i.test(tok) && !/\d+[,.]\d+/.test(tok)) {
      pendingPassTypes.push('workdays');
      continue;
    }
    if (/kiekvienos dienos/i.test(tok) && !/\d+[,.]\d+/.test(tok)) {
      pendingPassTypes.push('all_days');
      continue;
    }

    if (/mėnesinis.*bilietas/i.test(tok) && /\d+\s*[,.]\s*\d+/.test(tok)) {
      const fullMatch = tok.match(/(?:Įprastas|Terminuotas)[^–-]*[–-]\s*([\d\s]+[,.][\d\s]+)/i);
      const p50Match = tok.match(/50\s*procentų[^–-]*[–-]\s*([\d\s]+[,.][\d\s]+)/i);
      const p80Match = tok.match(/80\s*procentų[^–-]*[–-]\s*([\d\s]+[,.][\d\s]+)/i);
      const passType = pendingPassTypes.length > 0
        ? pendingPassTypes.shift()
        : (/kiekvien/i.test(tok) ? 'all_days' : 'workdays');
      const full = parseNumEur(fullMatch?.[1]);
      if (full != null) {
        rows.push({
          route_label: currentRoute,
          pass_type: passType,
          price_full_eur: full,
          price_50_eur: parseNumEur(p50Match?.[1]),
          price_80_eur: parseNumEur(p80Match?.[1]),
          notes_lt: [tok, visibilityNote, encodingNote].filter(Boolean).join(' | ')
        });
      }
    }
  }

  return rows;
}

function classifyPost(post) {
  const titleLt = stripHtmlToText(post.title?.rendered);
  const bodyHtml = cleanSanitizeHtml(post.content?.rendered || '');
  const plain = stripHtmlToText(bodyHtml);
  const combined = `${titleLt} ${plain}`.toLowerCase();

  let severity = 'info';
  if (/(vėlavim|remont|uždar|atšauk|nutrauk|neįvažiuos|eismo organizav)/i.test(combined)) {
    severity = 'disruption';
  } else if (/(tvarkaraš|keičiasi|pakeitim|stotel|reisas|pradės stoti|panaikinama)/i.test(combined)) {
    severity = 'schedule_change';
  } else if (/(tarif|biliet|kain|pvm|lengvat)/i.test(combined)) {
    severity = 'fare';
  }

  // Extract route numbers while ignoring years (2020-2030) and road numbers ("kelio Nr. 202")
  const scrubbed = `${titleLt} ${plain}`
    .replace(/(?:krašto\s+)?kelio\s+Nr\.?\s*\d+/gi, ' ')
    .replace(/\b20\d{2}\b/g, ' ');
  const routes = new Set();
  for (const m of scrubbed.matchAll(/\b(1\d{2}[A-Z]?|2\d{2}[A-Z]?)\b/g)) {
    routes.add(m[1]);
  }
  const routeList = [...routes];

  // Map corridor
  let corridor = null;
  if (/(rūdnink|skurbutėn|pagiri|vaidot|baltoji vokė|230|232|233|236)/i.test(combined)) {
    corridor = 'rudnininku-kryptis';
  } else if (/(nemenč|bezdon|buivydž|sužion|karačiūn|172|174|144|148|154|157|158|160|163)/i.test(combined)) {
    corridor = 'nemencines-kryptis';
  } else if (/(paberž|maišiagal|riešė|medžiuk|130|132|133|135|137)/i.test(combined)) {
    corridor = 'paberzes-kryptis';
  } else if (/(rukain|lavorišk|medinink|kalvel|175|196|206)/i.test(combined)) {
    corridor = 'rukainiu-kryptis';
  } else if (/(šumsk|188)/i.test(combined)) {
    corridor = 'sumsko-kryptis';
  } else if (/(turgel|tabarišk|212|217)/i.test(combined)) {
    corridor = 'turgieliu-kryptis';
  } else if (/(čekonišk|rastinėn|suderv|zujūn|101)/i.test(combined)) {
    corridor = 'cekoniskiu-kryptis';
  } else if (/(lygain|vaduv|traku voke)/i.test(combined)) {
    corridor = 'vilnius-vaduvos-mazieji-lygainiai';
  }

  const publishedAt = post.date || new Date().toISOString();
  const is2026 = publishedAt >= '2026-01-01';
  const isActive = is2026 && ['disruption', 'schedule_change', 'fare'].includes(severity) ? 1 : 0;
  const parsedEffective = parseLithuanianEffectiveDate(`${titleLt} ${plain}`, publishedAt.slice(0, 4));

  return {
    wp_post_id: post.id,
    slug: post.slug,
    published_at: publishedAt,
    updated_at: post.modified || publishedAt,
    title_lt: titleLt,
    summary_lt: plain.slice(0, 320),
    body_html_lt: bodyHtml,
    severity,
    affected_routes_json: JSON.stringify(routeList),
    affected_corridor: corridor,
    is_active: isActive,
    effective_from: parsedEffective || (is2026 ? publishedAt.slice(0, 10) : null),
    effective_until: null,
    source_url: post.link || `https://www.vrap.lt/${post.slug}/`
  };
}

export async function ingestVrap(db) {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();

  const [pages, posts] = await Promise.all([
    fetchAllWp('pages'),
    fetchAllWp('posts')
  ]);

  const realPages = [];
  const demoPages = [];
  for (const p of pages) {
    if (isRealVrapPage(p)) realPages.push(p);
    else demoPages.push(p);
  }

  const nowIso = new Date().toISOString();

  const tx = db.transaction(() => {
    // 1. Store excluded demo pages audit metadata
    db.prepare(`
      INSERT INTO site_audit_meta (key, value_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
    `).run(
      'excluded_demo_pages',
      JSON.stringify({
        count: demoPages.length,
        ids: demoPages.map((d) => d.id),
        slugs: demoPages.map((d) => d.slug)
      }),
      nowIso
    );

    // 2. Upsert real pages + parse corridors/charts/monthly_passes
    const upsertPage = db.prepare(`
      INSERT INTO site_pages (slug, wp_page_id, category, title_lt, summary_lt, body_html_lt, plain_text_lt, attachments_json, translations_json, source_url, updated_at)
      VALUES (@slug, @wp_page_id, @category, @title_lt, @summary_lt, @body_html_lt, @plain_text_lt, @attachments_json, @translations_json, @source_url, @updated_at)
      ON CONFLICT(slug) DO UPDATE SET
        wp_page_id = excluded.wp_page_id,
        category = excluded.category,
        title_lt = excluded.title_lt,
        summary_lt = excluded.summary_lt,
        body_html_lt = excluded.body_html_lt,
        plain_text_lt = excluded.plain_text_lt,
        attachments_json = excluded.attachments_json,
        source_url = excluded.source_url,
        updated_at = excluded.updated_at
    `);

    const upsertCorridor = db.prepare(`
      INSERT INTO corridors (slug, wp_page_id, title_lt, title_json, route_numbers_json, source_url, raw_notes_lt)
      VALUES (@slug, @wp_page_id, @title_lt, @title_json, @route_numbers_json, @source_url, @raw_notes_lt)
      ON CONFLICT(slug) DO UPDATE SET
        wp_page_id = excluded.wp_page_id,
        title_lt = excluded.title_lt,
        title_json = excluded.title_json,
        route_numbers_json = excluded.route_numbers_json,
        source_url = excluded.source_url,
        raw_notes_lt = excluded.raw_notes_lt
    `);

    const upsertChart = db.prepare(`
      INSERT INTO vrap_legacy_charts (corridor_slug, route_hint, stop_label, norm_label, image_url, effective_hint)
      VALUES (@corridor_slug, @route_hint, @stop_label, @norm_label, @image_url, @effective_hint)
      ON CONFLICT(image_url) DO UPDATE SET
        corridor_slug = excluded.corridor_slug,
        route_hint = COALESCE(excluded.route_hint, vrap_legacy_charts.route_hint),
        stop_label = excluded.stop_label,
        norm_label = excluded.norm_label,
        effective_hint = COALESCE(excluded.effective_hint, vrap_legacy_charts.effective_hint)
    `);

    let chartsCount = 0;
    let monthlyPassesRows = [];

    for (const p of realPages) {
      const rawHtml = p.content?.rendered || '';
      const cleanHtml = cleanSanitizeHtml(rawHtml);
      const plain = stripHtmlToText(rawHtml);
      const titleLt = stripHtmlToText(p.title?.rendered);
      const attachments = extractAttachments(rawHtml);

      upsertPage.run({
        slug: p.slug,
        wp_page_id: p.id,
        category: PAGE_CATEGORIES[p.slug] || (CORRIDOR_SLUGS.has(p.slug) ? 'services' : 'about'),
        title_lt: titleLt,
        summary_lt: plain.slice(0, 320),
        body_html_lt: cleanHtml,
        plain_text_lt: plain,
        attachments_json: JSON.stringify(attachments),
        translations_json: '{}',
        source_url: p.link || `https://www.vrap.lt/${p.slug}/`,
        updated_at: p.modified || nowIso
      });

      if (CORRIDOR_SLUGS.has(p.slug)) {
        const meta = CORRIDOR_META[p.slug];
        const extractedRoutes = new Set(meta.knownRoutes);
        for (const m of plain.matchAll(/\b(1\d{2}[A-Z]?|2\d{2}[A-Z]?)\b/g)) {
          if (!/^20\d/.test(m[1])) extractedRoutes.add(m[1]);
        }
        upsertCorridor.run({
          slug: p.slug,
          wp_page_id: p.id,
          title_lt: titleLt || meta.titles.lt,
          title_json: JSON.stringify(meta.titles),
          route_numbers_json: JSON.stringify([...extractedRoutes]),
          source_url: p.link || `https://www.vrap.lt/${p.slug}/`,
          raw_notes_lt: plain.slice(0, 600)
        });

        const charts = extractCorridorCharts(p.slug, rawHtml);
        for (const c of charts) {
          upsertChart.run(c);
          chartsCount++;
        }
      }

      if (p.slug === 'menesiniai-bilietai') {
        monthlyPassesRows = parseMonthlyPassesHtml(rawHtml);
      }
    }

    // 3. Monthly passes verbatim
    db.prepare('DELETE FROM monthly_passes').run();
    const insertPass = db.prepare(`
      INSERT INTO monthly_passes (route_label, pass_type, price_full_eur, price_50_eur, price_80_eur, notes_lt)
      VALUES (@route_label, @pass_type, @price_full_eur, @price_50_eur, @price_80_eur, @notes_lt)
    `);
    for (const row of monthlyPassesRows) {
      insertPass.run(row);
    }

    // 4. Tariff rules (Decision T3-410)
    db.prepare(`
      INSERT INTO tariff_rules (code, effective_from, decision_ref, rate_per_km_eur, min_suburban_eur, city_flat_eur, student_no_min, description_lt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(code) DO UPDATE SET
        effective_from = excluded.effective_from,
        decision_ref = excluded.decision_ref,
        rate_per_km_eur = excluded.rate_per_km_eur,
        min_suburban_eur = excluded.min_suburban_eur,
        city_flat_eur = excluded.city_flat_eur,
        student_no_min = excluded.student_no_min,
        description_lt = excluded.description_lt
    `).run(
      'T3-410',
      '2025-02-01',
      'Vilniaus rajono savivaldybės tarybos 2024-12-20 sprendimas Nr. T3-410',
      0.09,
      1.00,
      1.00,
      1,
      '0,09 Eur/km priemiestiniuose maršrutuose; minimali kaina užmiestyje ir vienkartinis bilietas miesto teritorijoje 1,00 Eur (aktuali-informacija skelbime po 2025-02-01 T3-410 nurodyta 0,70 Eur, o nuo 2026-01-01 keleivių vežimo PVM padidintas nuo 9% iki 12%). Mokiniams į mokyklą ir atgal taikomas tarifas už faktiškai nuvažiuotą atstumą be minimalios kainos.'
    );

    // 5. Announcements + FTS5
    const upsertAnn = db.prepare(`
      INSERT INTO announcements (
        wp_post_id, slug, published_at, updated_at, title_lt, summary_lt, body_html_lt,
        severity, affected_routes_json, affected_corridor, is_active, effective_from,
        effective_until, source_url, translations_json, created_by
      ) VALUES (
        @wp_post_id, @slug, @published_at, @updated_at, @title_lt, @summary_lt, @body_html_lt,
        @severity, @affected_routes_json, @affected_corridor, @is_active, @effective_from,
        @effective_until, @source_url, '{}', 'wp-ingest'
      )
      ON CONFLICT(slug) DO UPDATE SET
        wp_post_id = excluded.wp_post_id,
        published_at = excluded.published_at,
        updated_at = excluded.updated_at,
        title_lt = excluded.title_lt,
        summary_lt = excluded.summary_lt,
        body_html_lt = excluded.body_html_lt,
        severity = excluded.severity,
        affected_routes_json = excluded.affected_routes_json,
        affected_corridor = excluded.affected_corridor,
        is_active = excluded.is_active,
        effective_from = excluded.effective_from,
        source_url = excluded.source_url
    `);

    for (const post of posts) {
      upsertAnn.run(classifyPost(post));
    }

    db.prepare('DELETE FROM announcements_fts').run();
    db.prepare(`
      INSERT INTO announcements_fts (slug, title_lt, summary_lt, affected_routes_json)
      SELECT slug, title_lt, summary_lt, affected_routes_json FROM announcements
    `).run();

    const stats = {
      totalWpPages: pages.length,
      realPages: realPages.length,
      excludedDemoPages: demoPages.length,
      corridors: CORRIDOR_SLUGS.size,
      legacyChartsExtracted: chartsCount,
      legacyChartsUnique: db.prepare('SELECT COUNT(*) AS c FROM vrap_legacy_charts').get().c,
      monthlyPasses: monthlyPassesRows.length,
      posts: posts.length,
      activeAnnouncements: db.prepare('SELECT COUNT(*) AS c FROM announcements WHERE is_active = 1').get().c
    };

    db.prepare(`
      INSERT INTO sync_runs (source, status, stats_json, duration_ms, started_at)
      VALUES (?, ?, ?, ?, ?)
    `).run('wp-vrap', 'ok', JSON.stringify(stats), Date.now() - t0, startedAt);

    return stats;
  });

  return tx();
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = openDatabase();
  try {
    const stats = await ingestVrap(db);
    console.log('ingest-vrap complete:', JSON.stringify(stats, null, 2));
  } finally {
    db.close();
  }
}
