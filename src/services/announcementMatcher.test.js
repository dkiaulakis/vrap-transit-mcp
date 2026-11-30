import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRouteCode,
  isCorridorWideAnnouncement,
  matchRouteAnnouncements,
} from './announcementMatcher.js';

const REAL_LIFE_ALERTS = [
  {
    slug: 'keiciasi-174-marsruto-tvarkarastis',
    severity: 'schedule_change',
    titleLt: 'KEIČIASI 174 MARŠRUTO TVARKARAŠTIS',
    summaryLt: 'Informuojame, kad nuo 2026 m. gruodžio 1 d. keičiasi 174 maršruto Vilnius – Bezdonys tvarkaraštis.',
    affectedRoutes: ['174'],
    affectedCorridor: 'nemencines-kryptis',
  },
  {
    slug: 'informacija-keleiviams',
    severity: 'schedule_change',
    titleLt: 'INFORMACIJA KELEIVIAMS DĖL MARŠRUTŲ PAKEITIMŲ',
    summaryLt: 'Maršrutų Nr. 172, 174, 101A, 157A pakeitimai.',
    affectedRoutes: ['172', '174', '101A', '157A'],
    affectedCorridor: 'nemencines-kryptis',
  },
  {
    slug: 'reisas-pailge',
    severity: 'schedule_change',
    titleLt: 'Reisas, anksčiau išvykdavęs iš Nemenčinės 06:35 val., nuo vasario 1 d. išvyks iš Nemenčinės 06:55 val., bus sutrumpintas iki Pailgės st.',
    summaryLt: '',
    affectedRoutes: [],
    affectedCorridor: 'nemencines-kryptis',
  },
  {
    slug: 'del-galimu-rudninku-krypties-autobusu-velavimu',
    severity: 'disruption',
    titleLt: 'DĖL GALIMŲ RŪDNINKŲ KRYPTIES AUTOBUSŲ VĖLAVIMŲ',
    summaryLt: 'Dėl kelio Nr. 202 remonto galimi visų Rūdninkų krypties autobusų maršrutų reisų vėlavimai.',
    affectedRoutes: [],
    affectedCorridor: 'rudnininku-kryptis',
  },
  {
    slug: 'nemencines-krypties-mazinimas',
    severity: 'schedule_change',
    titleLt: 'Nemenčinės krypties maršrutuose laikinai mažinamas reisų skaičius',
    summaryLt: '',
    affectedRoutes: [],
    affectedCorridor: 'nemencines-kryptis',
  },
  {
    slug: '137-pakeitimai',
    severity: 'schedule_change',
    titleLt: 'INFORMACIJA KELEIVIAMS DĖL 137 MARŠRUTO PAKEITIMŲ',
    summaryLt: '',
    affectedRoutes: ['137'],
    affectedCorridor: 'paberzes-kryptis',
  },
  {
    slug: '130-132-133-137-stotele',
    severity: 'schedule_change',
    titleLt: 'Keleivių dėmesiui! 130, 132, 133, 137',
    summaryLt: '',
    affectedRoutes: ['130', '132', '133', '137'],
    affectedCorridor: 'paberzes-kryptis',
  },
  {
    slug: '230-236-tvarkarasciai',
    severity: 'schedule_change',
    titleLt: 'KEIČIASI 230 IR 236 MARŠRUTŲ TVARKARAŠČIAI',
    summaryLt: '',
    affectedRoutes: ['230', '236'],
    affectedCorridor: 'rudnininku-kryptis',
  },
  {
    slug: '101-pakeitimai',
    severity: 'schedule_change',
    titleLt: 'Keičiasi 101 maršrutas',
    summaryLt: '',
    affectedRoutes: ['101'],
    affectedCorridor: 'cekoniskiu-kryptis',
  },
];

test('normalizeRouteCode strips GTFS variant suffixes without merging distinct lettered routes', () => {
  assert.equal(normalizeRouteCode('132-2'), '132');
  assert.equal(normalizeRouteCode('144-3'), '144');
  assert.equal(normalizeRouteCode('230.'), '230');
  assert.equal(normalizeRouteCode('101a-2'), '101A');
  assert.equal(normalizeRouteCode('101'), '101');
  assert.notEqual(normalizeRouteCode('101A-2'), normalizeRouteCode('101'));
});

test('isCorridorWideAnnouncement distinguishes corridor-wide notices from single-trip schedule changes', () => {
  assert.equal(isCorridorWideAnnouncement(REAL_LIFE_ALERTS[0]), false);
  assert.equal(isCorridorWideAnnouncement(REAL_LIFE_ALERTS[2]), false);
  assert.equal(isCorridorWideAnnouncement(REAL_LIFE_ALERTS[3]), true);
  assert.equal(isCorridorWideAnnouncement(REAL_LIFE_ALERTS[4]), true);
});

test('matchRouteAnnouncements never leaks 174 or single-trip Pailgė notices onto route 144, while matching variants and corridor disruptions', () => {
  const matched144 = matchRouteAnnouncements(
    { route_id: '53_24326', route_short_name: '144', corridor_slug: 'nemencines-kryptis' },
    REAL_LIFE_ALERTS,
  ).map((a) => a.slug);
  assert.deepEqual(matched144, ['nemencines-krypties-mazinimas']);

  const matched174 = matchRouteAnnouncements(
    { route_id: '53_9999', route_short_name: '174-2', corridor_slug: 'nemencines-kryptis' },
    REAL_LIFE_ALERTS,
  ).map((a) => a.slug);
  assert.deepEqual(matched174, [
    'keiciasi-174-marsruto-tvarkarastis',
    'informacija-keleiviams',
    'nemencines-krypties-mazinimas',
  ]);

  const matched132Variant = matchRouteAnnouncements(
    { route_id: '53_24370', route_short_name: '132-2', corridor_slug: 'paberzes-kryptis' },
    REAL_LIFE_ALERTS,
  ).map((a) => a.slug);
  assert.deepEqual(matched132Variant, ['130-132-133-137-stotele']);

  const matched230Dot = matchRouteAnnouncements(
    { route_id: '53_7266', route_short_name: '230.', corridor_slug: 'rudnininku-kryptis' },
    REAL_LIFE_ALERTS,
  ).map((a) => a.slug);
  assert.deepEqual(matched230Dot, [
    'del-galimu-rudninku-krypties-autobusu-velavimu',
    '230-236-tvarkarasciai',
  ]);

  const matched101A = matchRouteAnnouncements(
    { route_id: '53_19924', route_short_name: '101A-2', corridor_slug: 'cekoniskiu-kryptis' },
    REAL_LIFE_ALERTS,
  ).map((a) => a.slug);
  assert.deepEqual(matched101A, ['informacija-keleiviams']);
});
