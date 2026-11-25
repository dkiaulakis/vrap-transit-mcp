import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Supported UI languages in canonical display order. */
export const SUPPORTED_LANGS = Object.freeze(['lt', 'en', 'ru', 'pl', 'de', 'fr', 'es', 'it']);

export const DEFAULT_LANG = 'lt';

/** Native endonyms for each language — strictly without country flag emojis. */
export const ENDONYMS = Object.freeze({
  lt: 'Lietuvių',
  en: 'English',
  ru: 'Русский',
  pl: 'Polski',
  de: 'Deutsch',
  fr: 'Français',
  es: 'Español',
  it: 'Italiano',
});

/** Open Graph locale identifiers mapped by language code. */
export const OG_LOCALES = Object.freeze({
  lt: 'lt_LT',
  en: 'en_US',
  ru: 'ru_RU',
  pl: 'pl_PL',
  de: 'de_DE',
  fr: 'fr_FR',
  es: 'es_ES',
  it: 'it_IT',
});

const DICTS = Object.freeze(
  Object.fromEntries(
    SUPPORTED_LANGS.map((lang) => {
      const filePath = path.join(__dirname, `${lang}.json`);
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return [lang, parsed];
    }),
  ),
);

/** Normalize an incoming language tag (e.g. "lt-LT", "EN") to a supported code or DEFAULT_LANG. */
export function normalizeLang(lang) {
  if (typeof lang !== 'string' || !lang.trim()) return DEFAULT_LANG;
  const base = lang.trim().toLowerCase().split(/[-_]/)[0];
  return SUPPORTED_LANGS.includes(base) ? base : DEFAULT_LANG;
}

/** Check whether a language code is directly supported. */
export function isSupportedLang(lang) {
  return typeof lang === 'string' && SUPPORTED_LANGS.includes(lang.trim().toLowerCase());
}

/** Return the full translation dictionary for the given language (fallback to Lithuanian). */
export function getDict(lang) {
  return DICTS[normalizeLang(lang)] || DICTS[DEFAULT_LANG];
}

function lookupKey(dict, key) {
  if (!dict || typeof key !== 'string' || !key) return undefined;
  const parts = key.split('.');
  let cur = dict;
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object' || !(part in cur)) {
      return undefined;
    }
    cur = cur[part];
  }
  return typeof cur === 'string' ? cur : undefined;
}

/** Translate a dot-separated key for `lang`, interpolating `{var}` / `{{var}}` placeholders. */
export function t(lang, key, vars) {
  const normalized = normalizeLang(lang);
  let template = lookupKey(DICTS[normalized], key);
  if (template === undefined && normalized !== DEFAULT_LANG) {
    template = lookupKey(DICTS[DEFAULT_LANG], key);
  }
  if (template === undefined) return String(key);
  if (!vars || typeof vars !== 'object') return template;

  return template.replace(/\{\{?\s*([a-zA-Z0-9_]+)\s*\}?\}/g, (match, name) => {
    if (Object.prototype.hasOwnProperty.call(vars, name) && vars[name] !== undefined && vars[name] !== null) {
      return String(vars[name]);
    }
    return match;
  });
}

/**
 * Build canonical hreflang alternate link descriptors for a route pathname across all 8 languages + x-default.
 * Strips any existing leading `/{lang}` prefix so `/en/routes` and `/routes` yield identical alternates.
 */
export function formatHrefLangs(pathname = '/', baseUrl = 'https://vrap.mpro.site') {
  const origin = String(baseUrl || 'https://vrap.mpro.site').replace(/\/+$/, '');
  const rawPath = String(pathname || '/').split('#')[0].split('?')[0];
  const ensuredLeading = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  const langPrefixRe = new RegExp(`^/(?:${SUPPORTED_LANGS.join('|')})(?=/|$)`, 'i');
  const stripped = ensuredLeading.replace(langPrefixRe, '') || '/';
  const suffix = stripped === '/' ? '/' : stripped;

  const links = SUPPORTED_LANGS.map((lang) => ({
    lang,
    hreflang: lang,
    href: `${origin}/${lang}${suffix}`,
  }));

  links.push({
    lang: 'x-default',
    hreflang: 'x-default',
    href: `${origin}/${DEFAULT_LANG}${suffix}`,
  });

  return links;
}
