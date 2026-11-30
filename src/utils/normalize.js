/**
 * Text normalization, diacritic folding (LT/PL/DE/FR/ES/IT), Cyrillic transliteration,
 * time parsing, and Haversine distance helpers for VRAP Transit.
 */

const DIACRITIC_MAP = {
  ą: 'a', č: 'c', ę: 'e', ė: 'e', į: 'i', š: 's', ų: 'u', ū: 'u', ž: 'z',
  ł: 'l', ś: 's', ź: 'z', ż: 'z', ć: 'c', ń: 'n', ó: 'o',
  ä: 'a', ö: 'o', ü: 'u', ß: 'ss',
  à: 'a', â: 'a', æ: 'ae', ç: 'c', é: 'e', è: 'e', ê: 'e', ë: 'e',
  î: 'i', ï: 'i', ô: 'o', œ: 'oe', ù: 'u', û: 'u', ÿ: 'y',
  á: 'a', í: 'i', ú: 'u', ñ: 'n', ì: 'i', ò: 'o'
};

const CYRILLIC_MAP = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'z', з: 'z',
  и: 'i', й: 'j', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'ch', ц: 'c', ч: 'c', ш: 's', щ: 's',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'ju', я: 'ja'
};

/** Normalize stop/street names for diacritic- and script-insensitive FTS matching. */
export function normalizeText(input) {
  if (!input) return '';
  let s = String(input).toLowerCase().trim();
  let out = '';
  for (const ch of s) {
    if (DIACRITIC_MAP[ch] !== undefined) {
      out += DIACRITIC_MAP[ch];
    } else if (CYRILLIC_MAP[ch] !== undefined) {
      out += CYRILLIC_MAP[ch];
    } else {
      out += ch;
    }
  }
  return out
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const LT_PLACE_TYPE_TOKENS = new Set(['k', 'mstl', 'vs', 'g', 'st', 'pr', 'pl', 'al', 'skg']);

function foldLithuanianToken(tok) {
  const out = [];
  if (!tok || tok.length < 4) return out;
  if (tok.endsWith('eje') && tok.length >= 5) {
    out.push(`${tok.slice(0, -2)}`);
  }
  if (tok.endsWith('oje') && tok.length >= 5) {
    out.push(`${tok.slice(0, -3)}a`);
  }
  if (tok.endsWith('yje') && tok.length >= 5) {
    out.push(`${tok.slice(0, -3)}ys`);
  }
  if (tok.endsWith('es')) {
    out.push(tok.slice(0, -1));
    out.push(`${tok.slice(0, -2)}is`);
  }
  if (tok.endsWith('os')) {
    out.push(`${tok.slice(0, -2)}a`);
  }
  if (tok.endsWith('iu') && tok.length >= 5) {
    out.push(`${tok.slice(0, -2)}iai`);
    out.push(`${tok.slice(0, -2)}ys`);
    out.push(`${tok.slice(0, -2)}is`);
  }
  if (tok.endsWith('io')) {
    out.push(`${tok.slice(0, -2)}is`);
    out.push(`${tok.slice(0, -2)}ius`);
  }
  if (tok.endsWith('as') && tok.length >= 5) {
    out.push(tok.slice(0, -2));
  }
  if (tok.endsWith('u') && tok.length >= 5) {
    out.push(`${tok.slice(0, -1)}ai`);
    out.push(tok.slice(0, -1));
  }
  return out;
}

/**
 * Expand normalized Lithuanian genitive/locative place queries into candidate nominative stems
 * (e.g. "nemencineles k" -> ["nemencinele k", "nemencinelis k", "nemencineles", "nemencinele"]).
 */
export function expandLithuanianQueryVariants(normInput) {
  const norm = normalizeText(normInput);
  if (!norm) return [];
  const tokens = norm.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];

  const seen = new Set([norm]);
  const variants = [];
  const push = (str) => {
    const clean = str.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    variants.push(clean);
  };

  for (let i = 0; i < tokens.length; i += 1) {
    for (const repl of foldLithuanianToken(tokens[i])) {
      const next = [...tokens];
      next[i] = repl;
      push(next.join(' '));
    }
  }

  if (tokens.length >= 2 && LT_PLACE_TYPE_TOKENS.has(tokens[tokens.length - 1])) {
    const baseTokens = tokens.slice(0, -1);
    push(baseTokens.join(' '));
    for (let i = 0; i < baseTokens.length; i += 1) {
      for (const repl of foldLithuanianToken(baseTokens[i])) {
        const next = [...baseTokens];
        next[i] = repl;
        push(next.join(' '));
      }
    }
  }

  return variants.slice(0, 12);
}

/** Natural sort comparator for transit route numbers (e.g. 14, 144, 144-2, 212A-2). */
export function naturalRouteSort(a, b) {
  const ra = typeof a === 'string' ? a : a?.route_short_name ?? a?.routeShortName ?? '';
  const rb = typeof b === 'string' ? b : b?.route_short_name ?? b?.routeShortName ?? '';
  const ma = String(ra).match(/^(\d+)(.*)$/);
  const mb = String(rb).match(/^(\d+)(.*)$/);
  if (ma && mb) {
    const na = Number.parseInt(ma[1], 10);
    const nb = Number.parseInt(mb[1], 10);
    if (na !== nb) return na - nb;
    return ma[2].localeCompare(mb[2]);
  }
  return String(ra).localeCompare(String(rb));
}

/** Convert GTFS "HH:MM:SS" (including >=24:00:00) to integer seconds since midnight. */
export function parseGtfsTimeSec(hms) {
  if (!hms) return null;
  const parts = String(hms).trim().split(':');
  if (parts.length < 2) return null;
  const h = Number.parseInt(parts[0], 10);
  const m = Number.parseInt(parts[1], 10);
  const s = Number.parseInt(parts[2] || '0', 10);
  if ([h, m, s].some(Number.isNaN)) return null;
  return h * 3600 + m * 60 + s;
}

/** Format integer seconds since midnight as "HH:MM". */
export function formatSecToHm(sec) {
  if (sec == null || !Number.isFinite(sec)) return '--:--';
  const totalMin = Math.floor(sec / 60);
  const h = Math.floor(totalMin / 60) % 24;
  const m = totalMin % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Haversine distance in kilometers between two WGS84 coordinates. */
export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Compute Vilnius Europe/Vilnius local date (YYYY-MM-DD) & seconds since midnight. */
export function getVilniusNow(dateObj = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Vilnius',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
  const parts = Object.fromEntries(fmt.formatToParts(dateObj).map((p) => [p.type, p.value]));
  const hour = parts.hour === '24' ? '00' : parts.hour;
  const dateStr = `${parts.year}-${parts.month}-${parts.day}`;
  const timeHm = `${hour}:${parts.minute}`;
  const seconds = Number(hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second);
  const weekdayFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Vilnius', weekday: 'short' });
  const weekdayShort = weekdayFmt.format(dateObj).toLowerCase();
  return { dateStr, timeHm, seconds, weekdayShort };
}

const LT_GENITIVE_MONTHS = {
  sausio: '01',
  vasario: '02',
  kovo: '03',
  balandzio: '04',
  geguzes: '05',
  birzelio: '06',
  liepos: '07',
  rugpjucio: '08',
  rugsejo: '09',
  spalio: '10',
  lapkricio: '11',
  gruodzio: '12'
};

/** Parse effective YYYY-MM-DD date from Lithuanian transit announcement phrases ("nuo YYYY m. gruodžio 1 d."). */
export function parseLithuanianEffectiveDate(text, fallbackYear = null) {
  const raw = String(text || '');
  if (!raw) return null;
  const normalized = raw
    .toLowerCase()
    .replace(/ą/g, 'a')
    .replace(/č/g, 'c')
    .replace(/ę/g, 'e')
    .replace(/ė/g, 'e')
    .replace(/į/g, 'i')
    .replace(/š/g, 's')
    .replace(/ų/g, 'u')
    .replace(/ū/g, 'u')
    .replace(/ž/g, 'z');

  const isoMatch = normalized.match(/\bnuo\s+(20\d{2})[-.\s/]+(\d{1,2})[-.\s/]+(\d{1,2})\b/);
  if (isoMatch) {
    const mm = Number.parseInt(isoMatch[2], 10);
    const dd = Number.parseInt(isoMatch[3], 10);
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      return `${isoMatch[1]}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    }
  }

  const fullLtMatch = normalized.match(/\bnuo\s+(20\d{2})\s*m\.?\s+([a-z]+)\s+(\d{1,2})\s*d\.?/);
  if (fullLtMatch) {
    const month = LT_GENITIVE_MONTHS[fullLtMatch[2]];
    const dd = Number.parseInt(fullLtMatch[3], 10);
    if (month && dd >= 1 && dd <= 31) {
      return `${fullLtMatch[1]}-${month}-${String(dd).padStart(2, '0')}`;
    }
  }

  const yr = String(fallbackYear || '').match(/^(20\d{2})/)?.[1];
  if (yr) {
    const shortLtMatch = normalized.match(/\bnuo\s+([a-z]+)\s+(\d{1,2})\s*d\.?/);
    if (shortLtMatch) {
      const month = LT_GENITIVE_MONTHS[shortLtMatch[1]];
      const dd = Number.parseInt(shortLtMatch[2], 10);
      if (month && dd >= 1 && dd <= 31) {
        return `${yr}-${month}-${String(dd).padStart(2, '0')}`;
      }
    }
  }

  return null;
}

/** Parse serialized GTFS shape coordinate array/object list into [lon, lat] tuples. */
export function parseShapeCoords(pointsJson) {
  try {
    const raw = JSON.parse(pointsJson);
    if (!Array.isArray(raw)) return [];
    return raw
      .map((pt) => {
        if (Array.isArray(pt) && pt.length >= 2) {
          const a = Number(pt[0]);
          const b = Number(pt[1]);
          if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
          return Math.abs(a) > 40 && Math.abs(b) < 40 ? [b, a] : [a, b];
        }
        if (pt && typeof pt === 'object') {
          const lat = Number(pt.lat ?? pt.shape_pt_lat);
          const lon = Number(pt.lon ?? pt.shape_pt_lon);
          if (Number.isFinite(lat) && Number.isFinite(lon)) return [lon, lat];
        }
        return null;
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

/** Uniformly downsample coordinate sequences to preserve endpoints within maxPoints. */
export function downsampleCoords(coords, maxPoints = 120) {
  if (!Array.isArray(coords) || coords.length <= maxPoints) return coords || [];
  const out = [coords[0]];
  const step = (coords.length - 1) / (maxPoints - 1);
  for (let i = 1; i < maxPoints - 1; i += 1) {
    out.push(coords[Math.round(i * step)]);
  }
  out.push(coords[coords.length - 1]);
  return out;
}
