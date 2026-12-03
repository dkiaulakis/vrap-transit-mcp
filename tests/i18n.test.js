import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SUPPORTED_LANGS,
  DEFAULT_LANG,
  ENDONYMS,
  OG_LOCALES,
  getDict,
  t,
  formatHrefLangs,
  isSupportedLang,
  normalizeLang,
} from '../src/i18n/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const I18N_DIR = path.resolve(__dirname, '../src/i18n');

function flattenDict(obj, prefix = '') {
  const entries = [];
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      entries.push(...flattenDict(v, key));
    } else {
      entries.push([key, v]);
    }
  }
  return entries.sort(([a], [b]) => a.localeCompare(b));
}

function extractPlaceholders(str) {
  const matches = [...String(str).matchAll(/\{\{?\s*([a-zA-Z0-9_]+)\s*\}?\}/g)];
  return matches.map((m) => m[1]).sort();
}

describe('vrap-transit 8-language i18n pack', () => {
  it('exports the exact 8 supported languages, endonyms without flags, and OG locales', () => {
    assert.deepEqual(SUPPORTED_LANGS, ['lt', 'en', 'ru', 'pl', 'de', 'fr', 'es', 'it']);
    assert.equal(DEFAULT_LANG, 'lt');

    assert.deepEqual(Object.keys(ENDONYMS), SUPPORTED_LANGS);
    assert.deepEqual(Object.keys(OG_LOCALES), SUPPORTED_LANGS);
    assert.deepEqual(OG_LOCALES, {
      lt: 'lt_LT',
      en: 'en_US',
      ru: 'ru_RU',
      pl: 'pl_PL',
      de: 'de_DE',
      fr: 'fr_FR',
      es: 'es_ES',
      it: 'it_IT',
    });

    // Ensure zero regional indicator flag emojis (U+1F1E6..U+1F1FF) or emoji symbols in ENDONYMS
    const flagEmojiRegex = /[\u{1F1E6}-\u{1F1FF}\u{1F3F3}\u{1F3F4}\u{2600}-\u{27BF}]/u;
    for (const [lang, label] of Object.entries(ENDONYMS)) {
      assert.equal(typeof label, 'string', `ENDONYMS[${lang}] must be a string`);
      assert.ok(label.trim().length > 0, `ENDONYMS[${lang}] must not be empty`);
      assert.equal(flagEmojiRegex.test(label), false, `ENDONYMS[${lang}] must not contain flag emoji: ${label}`);
    }
  });

  it('parses all 8 JSON files cleanly with 100% identical nested key sets, placeholders, and non-empty strings', () => {
    const parsedByLang = {};
    for (const lang of SUPPORTED_LANGS) {
      const raw = fs.readFileSync(path.join(I18N_DIR, `${lang}.json`), 'utf8');
      parsedByLang[lang] = JSON.parse(raw);
    }

    const baseEntries = flattenDict(parsedByLang.lt);
    const baseKeys = baseEntries.map(([k]) => k);
    const basePlaceholders = Object.fromEntries(baseEntries.map(([k, v]) => [k, extractPlaceholders(v)]));

    assert.ok(baseKeys.length >= 120, `Expected comprehensive UI dictionary, got ${baseKeys.length} keys`);

    for (const lang of SUPPORTED_LANGS) {
      const entries = flattenDict(parsedByLang[lang]);
      const keys = entries.map(([k]) => k);
      assert.deepEqual(keys, baseKeys, `Key mismatch in ${lang}.json vs lt.json`);

      for (const [key, val] of entries) {
        assert.equal(typeof val, 'string', `${lang}.json:${key} must be a string`);
        assert.ok(val.trim().length > 0, `${lang}.json:${key} must not be empty`);
        assert.deepEqual(
          extractPlaceholders(val),
          basePlaceholders[key],
          `Placeholder mismatch in ${lang}.json:${key}`,
        );
      }
    }
  });

  it('includes all required UI sections for views and routes', () => {
    const lt = getDict('lt');
    const requiredSections = [
      'meta',
      'nav',
      'alerts',
      'planner',
      'routes',
      'info',
      'lostFound',
      'emergency',
      'footer',
      'common',
      'ai',
    ];
    for (const section of requiredSections) {
      assert.ok(lt[section] && typeof lt[section] === 'object', `Missing section: ${section}`);
    }

    // Spot-check critical nested objects
    assert.deepEqual(Object.keys(lt.alerts.severities).sort(), [
      'disruption',
      'fare',
      'info',
      'schedule_change',
    ]);
    assert.deepEqual(Object.keys(lt.lostFound.categories).sort(), [
      'bag',
      'clothing',
      'documents',
      'keys',
      'other',
      'phone',
      'umbrella',
      'wallet',
    ]);
    assert.deepEqual(Object.keys(lt.info.tabs).sort(), [
      'contacts',
      'contradictions',
      'explainerVideo',
      'governance',
      'passes',
      'rental',
      'tariffs',
    ]);
  });

  it('passes strict Lithuanian diacritic sanity checks with zero ASCII-stripped words', () => {
    const ltEntries = flattenDict(getDict('lt'));
    const allLtText = ltEntries.map(([, v]) => v).join('\n');

    // Must actually use Lithuanian diacritics and official brand spelling
    assert.match(allLtText, /[ąčęėįšųūžĄČĘĖĮŠŲŪŽ]/);
    assert.match(allLtText, /Vilniaus rajono autobusų parkas/);

    // Forbidden ASCII-stripped Lithuanian stems/words
    const forbiddenAsciiPatterns = [
      /\bmarsrut[a-z]*/i,
      /\bstotel(e|es|eje|ems|iu)\b/i,
      /\bpaslaugu\b/i,
      /\bgrazin[a-z]*/i,
      /\bautobusu\s+(parkas|parko|nuoma|maršrut|tvarkaraš)/i,
      /\btvarkarast[a-z]*/i,
      /\biseit[a-z]*/i,
      /\bisvyk[a-z]*/i,
      /\bpranesim[a-z]*/i,
      /\bnuorodu\b/i,
      /\bzemelap[a-z]*/i,
      /\bpersedim[a-z]*/i,
      /\bjusu\b/i,
      /\bmusu\b/i,
      /\bsiuo\b/i,
      /\bdispecer[a-z]*/i,
      /\bpaiesk[a-z]*/i,
      /\buzklaus[a-z]*/i,
      /\bsaskait[a-z]*/i,
      /\bimones\b/i,
      /\bsazining[a-z]*/i,
      /\bisvalyt[a-z]*/i,
      /\bpridet[a-z]*/i,
      /\bpasalint[a-z]*/i,
      /\btrukme\b/i,
      /\buzdar[a-z]*/i,
      /\buzregistruot[a-z]*/i,
      /\bmenesin[a-z]*/i,
      /\bkeleiviu\b/i,
      /\btarpine\b/i,
      /\bsiusti\b/i,
      /\bsaukiam[a-z]*/i,
    ];

    for (const [key, value] of ltEntries) {
      for (const pattern of forbiddenAsciiPatterns) {
        assert.equal(
          pattern.test(value),
          false,
          `ASCII-stripped Lithuanian detected in lt.json:${key} -> "${value}" (matched ${pattern})`,
        );
      }
    }
  });

  it('resolves translations, interpolates variables, and handles language normalization cleanly', () => {
    assert.equal(normalizeLang('en-US'), 'en');
    assert.equal(normalizeLang('PL'), 'pl');
    assert.equal(normalizeLang('unknown'), 'lt');
    assert.equal(isSupportedLang('fr'), true);
    assert.equal(isSupportedLang('sv'), false);

    assert.equal(t('lt', 'nav.routes'), 'Maršrutai');
    assert.equal(t('pl', 'nav.lostFound'), 'Zguby');
    assert.equal(t('en', 'planner.rideLeg', { route: '101' }), 'Bus No. 101');
    assert.equal(t('lt', 'planner.walkLeg', { minutes: 4, meters: 320 }), 'Pėsčiomis 4 min. (320 m)');
    assert.equal(t('de', 'alerts.activeCount', { count: 3 }), 'Aktive Meldungen: 3');
    assert.equal(t('en', 'nonexistent.key.path'), 'nonexistent.key.path');
  });

  it('formats hreflang alternate links across all 8 languages plus x-default', () => {
    const fromRoot = formatHrefLangs('/');
    assert.equal(fromRoot.length, 9);
    assert.deepEqual(
      fromRoot.map((x) => x.hreflang),
      ['lt', 'en', 'ru', 'pl', 'de', 'fr', 'es', 'it', 'x-default'],
    );
    assert.equal(fromRoot[0].href, 'https://vrap.mpro.site/lt/');
    assert.equal(fromRoot[8].href, 'https://vrap.mpro.site/lt/');

    const fromPrefixed = formatHrefLangs('/pl/routes/101?dir=0');
    const fromBare = formatHrefLangs('/routes/101');
    assert.deepEqual(fromPrefixed, fromBare);
    assert.equal(fromBare[1].href, 'https://vrap.mpro.site/en/routes/101');
    assert.equal(fromBare[3].href, 'https://vrap.mpro.site/pl/routes/101');
  });

  it('includes localized footer.createdBy templates with {author}, {mpro}, and {previd} across all 8 languages', () => {
    const expectedPrefixes = {
      lt: 'Sukūrė',
      en: 'Created by',
      ru: 'Создал',
      pl: 'Stworzył',
      de: 'Erstellt von',
      fr: 'Créé par',
      es: 'Creado por',
      it: 'Creato da',
    };
    for (const lang of SUPPORTED_LANGS) {
      const val = getDict(lang).footer?.createdBy || '';
      assert.ok(val.includes(expectedPrefixes[lang]), `Missing localized prefix for ${lang}: ${val}`);
      assert.ok(val.includes('{author}'), `Missing {author} token in ${lang}`);
      assert.ok(val.includes('{mpro}'), `Missing {mpro} token in ${lang}`);
      assert.ok(val.includes('{previd}'), `Missing {previd} token in ${lang}`);
    }
  });
});
