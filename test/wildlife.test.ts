import test from 'node:test';
import assert from 'node:assert/strict';
import {
  crossed,
  dates,
  fromBiodiv,
  fromNorway,
  fromSweden,
  fromSwiss,
  fromTyrolZone,
  fromVorarlberg,
  months,
  wildlifeHtml,
  zoneHtml,
} from '../web/src/wildlife.ts';
import type { Zone } from '../web/src/wildlife.ts';
import type { SensitiveArea } from '../web/src/sites/biodiv-sports.ts';

const WINTER = [true, true, true, true, false, false, false, false, false, false, false, true];
const square = (w: number, s: number, size = 0.01): number[][] => [
  [w, s],
  [w + size, s],
  [w + size, s + size],
  [w, s + size],
  [w, s],
];
const zone = (over: Partial<Zone> = {}): Zone => ({
  name: 'Tétras lyre - hiver',
  period: WINTER,
  when: 'de décembre à avril',
  rule: '',
  binding: false,
  note: 'Reste sur l’itinéraire principal.',
  url: null,
  by: 'Biodiv’sports',
  practices: [1],
  geometry: { type: 'Polygon', coordinates: [square(6.9, 45.9)] },
  ...over,
});
const line = [
  { lng: 6.89, lat: 45.905 },
  { lng: 6.905, lat: 45.905 },
  { lng: 6.92, lat: 45.905 },
];

test('a line that passes through a zone crosses it, one that goes round does not', () => {
  assert.equal(crossed(line, [zone()], 'snow').length, 1);
  const round = line.map((p) => ({ ...p, lat: 45.92 }));
  assert.deepEqual(crossed(round, [zone()], 'snow'), []);
});

test('a hole in a zone is outside it, and each part of a split zone counts', () => {
  const holed = zone({
    geometry: { type: 'Polygon', coordinates: [square(6.9, 45.9), square(6.904, 45.904, 0.002)] },
  });
  assert.deepEqual(crossed([{ lng: 6.905, lat: 45.905 }], [holed], 'hike'), []);
  const split = zone({
    geometry: { type: 'MultiPolygon', coordinates: [[square(5, 44)], [square(6.9, 45.9)]] },
  });
  assert.equal(crossed(line, [split], 'hike').length, 1);
});

test('a zone for climbers or for the air says nothing to someone on skis', () => {
  assert.deepEqual(crossed(line, [zone({ practices: [2] })], 'snow'), []);
  assert.deepEqual(crossed(line, [zone({ practices: [3] })], 'rock'), []);
  assert.equal(crossed(line, [zone({ practices: [2] })], 'rock').length, 1);
});

test('twin zones with the same name and the same word count once', () => {
  assert.equal(crossed(line, [zone(), zone()], 'snow').length, 1);
  assert.equal(crossed(line, [zone(), zone({ note: 'Autre consigne.' })], 'snow').length, 2);
});

test('months read as a person would say them', () => {
  assert.equal(months(Array<boolean>(12).fill(true)), 'toute l’année');
  assert.equal(months(WINTER), 'de décembre à avril');
  assert.equal(
    months([false, false, false, false, true, false, false, true, true, true, false, false]),
    'en mai et d’août à octobre',
  );
  assert.equal(
    months([false, false, false, true, true, true, false, false, false, false, false, false]),
    'd’avril à juin',
  );
  assert.equal(months(Array<boolean>(12).fill(false)), '');
});

test('dates read the way each body writes them, and words without dates are kept as words', () => {
  assert.deepEqual(dates('20.12. - 30.04.'), { period: WINTER, when: 'du 20 décembre au 30 avril' });
  assert.equal(dates('01.01.-31.12.').when, 'toute l’année');
  assert.equal(dates('1.3-31.7').when, 'du 1er mars au 31 juillet');
  assert.equal(dates('15/5 1/8').when, 'du 15 mai au 1er août');
  assert.deepEqual(dates('15/5 1/8').period.map(Number), [0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0]);
  const snow = dates('En cas de neige.');
  assert.equal(snow.when, 'En cas de neige');
  assert.ok(snow.period.every(Boolean), 'no dates: every month counts');
  assert.equal(dates('16.12. bis Ende Skisaison.').when, '16.12. bis Ende Skisaison');
  assert.ok(dates('31.02. - 45.13.').period.every(Boolean), 'impossible dates are not read');
});

test('a Swiss zone keeps its rule in French and its name without its number; a route of the network is no zone', () => {
  const z = fromSwiss({
    id: 1,
    properties: {
      wrz_name: 'Lauterbrunnen Haaregg (Nr. 2113.0)',
      schutzs_de: 'rechtsverbindlich',
      best_fr: 'Interdiction d’accès',
      schutzzeit: '01.11. - 30.06.',
    },
  });
  assert.equal(z?.name, 'Lauterbrunnen Haaregg');
  assert.equal(z?.rule, 'Interdiction d’accès');
  assert.equal(z?.binding, true);
  assert.equal(z?.when, 'du 1er novembre au 30 juin');
  const asked = fromSwiss({
    id: 2,
    properties: { wrz_name: 'X', schutzs_de: 'empfohlen', best_fr: 'Autre disposition' },
  });
  assert.equal(asked?.binding, false);
  assert.equal(asked?.rule, '', 'the rule is in the canton’s words');
  assert.equal(fromSwiss({ id: 3, properties: {} }), null);
});

test('a French area under a regulation is binding and keeps the rules for someone passing; a species area asks', () => {
  const area: SensitiveArea = {
    id: 1,
    name: 'Réserve naturelle nationale des Aiguilles Rouges',
    period: Array<boolean>(12).fill(true),
    practices: [1, 2, 3],
    description: 'Merci de respecter la réglementation.',
    info_url: null,
    species_id: null,
    rules: ['Camping interdit', 'Ne pas sortir des sentiers', 'Parapente et autres sports aériens interdits'],
    geometry: { type: 'Polygon', coordinates: [square(6.9, 45.9)] },
  };
  const reserve = fromBiodiv(area);
  assert.equal(reserve.binding, true);
  assert.equal(reserve.rule, 'Ne pas sortir des sentiers · Parapente et autres sports aériens interdits');
  assert.equal(fromBiodiv({ ...area, species_id: 7, rules: [] }).binding, false);
});

test('Tyrol, Vorarlberg, Norway and Sweden say when and what in French', () => {
  const tyrol = fromTyrolZone({ OBJEKT: 'SGBiAu', ORTSBEZEICHNUNG: 'Deb_Luggeralm', LINK: null }, null);
  assert.equal(tyrol.name, 'Luggeralm');
  assert.equal(tyrol.rule, 'Merci de ne pas y entrer, pour le tétras-lyre et le grand tétras');
  assert.equal(tyrol.when, 'du 1er décembre au 15 avril');
  const vbg = fromVorarlberg({ name: 'Rauz', befristet_: '15.11', befristet1: '15.05' }, null);
  assert.equal(vbg.when, 'du 15 novembre au 15 mai');
  assert.equal(
    fromVorarlberg({ name: 'Forstweg', befristet_: 'während der Fütterungsperiode', befristet1: null }, null).when,
    'während der Fütterungsperiode',
  );
  const norway = fromNorway(
    {
      navn: 'Grunnfør',
      restriksjonerBeskrivelse: 'Ferdselsforbud (1.5-31.5): til lands og til vanns, Landingsforbud (1.5-31.5)',
      faktaark: 'https://faktaark.naturbase.no/?id=VR00000176',
    },
    null,
  );
  assert.equal(norway.when, 'du 1er mai au 31 mai');
  assert.equal(norway.rule, 'Interdiction d’accès');
  const sweden = fromSweden({
    OBJEKTNAMN: 'Vindelfjällen',
    FORESKRIFTSOMRADENAMN: ' ',
    FORESKRIFTSSUBTYP: 'Fågel',
    FRANDATUM: '15/5',
    TILLDATUM: '1/8',
  });
  assert.equal(sweden.name, 'Vindelfjällen');
  assert.equal(sweden.rule, 'Interdiction d’accès, pour protéger les oiseaux');
});

test('the section names the zone, says when it counts and escapes what it was given', () => {
  const html = wildlifeHtml([zone({ name: 'Zone <b>test</b>', url: 'https://example.org/a?b=1&c=2' })], 0);
  assert.match(html, /Zone &lt;b&gt;test&lt;\/b&gt;/);
  assert.match(html, /Recommandé\u00a0: de décembre à avril, donc en ce moment/);
  assert.match(html, /href="https:\/\/example.org\/a\?b=1&amp;c=2"/);
  assert.match(html, /Biodiv’sports \(LPO et gestionnaires locaux\)/);
  assert.doesNotMatch(wildlifeHtml([zone()], 6), /en ce moment/);
  assert.doesNotMatch(wildlifeHtml([zone({ period: Array<boolean>(12).fill(true) })], 0), /en ce moment/);
  assert.match(zoneHtml(zone({ binding: true, rule: 'Interdiction d’accès' })), /Réglementé · Biodiv’sports/);
});

test('the zones that count this month come first', () => {
  const summer = zone({ name: 'Aigle royal', period: WINTER.map((m) => !m) });
  assert.ok(
    wildlifeHtml([zone(), summer], 6).indexOf('Aigle royal') < wildlifeHtml([zone(), summer], 6).indexOf('Tétras'),
  );
});
