import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatCoords,
  fromLv95,
  fromUtm,
  parseBearing,
  parseCoordinates,
  toLv95,
  toUtm,
  utmZone,
} from '../web/src/coords.ts';

const near = (a: number, b: number, tol: number, what = ''): void =>
  assert.ok(Math.abs(a - b) <= tol, `${what} ${a} is not within ${tol} of ${b}`);

// Reference values from PROJ 9.8 (EPSG:326xx/327xx), the library most GIS software converts with.
const UTM: [name: string, lat: number, lon: number, zone: number, e: number, n: number][] = [
  ['Mont Blanc', 45.832622, 6.865175, 32, 334198.894, 5077667.087],
  ['Matterhorn', 45.976389, 7.658611, 32, 396089.285, 5092298.861],
  ['Baghdad', 33.3, 44.4, 38, 444140.545, 3684706.356],
  ['Aconcagua', -32.653197, -70.011256, 19, 405162.762, 6386707.007],
  ['Galdhøpiggen, in the wider zone 32V', 61.636389, 8.3125, 32, 463562.682, 6833866.967],
];

test('UTM agrees with PROJ to the centimetre, both ways', () => {
  for (const [name, lat, lon, zone, e, n] of UTM) {
    const u = toUtm(lat, lon);
    assert.equal(u.zone, zone, name);
    near(u.e, e, 0.01, name);
    near(u.n, n, 0.01, name);
    const back = fromUtm(zone, lat >= 0, e, n);
    near(back.lat, lat, 1e-7, name);
    near(back.lon, lon, 1e-7, name);
  }
});

test('the zone and the latitude band follow the grid’s exceptions', () => {
  assert.equal(utmZone(45.9, 6.9), 32);
  assert.equal(utmZone(45.9, 5.9), 31);
  assert.equal(utmZone(60, 5), 32); // south-west Norway
  assert.equal(utmZone(78, 15), 33); // Svalbard
  assert.equal(toUtm(45.9, 6.9).band, 'T');
  assert.equal(toUtm(-32.6, -70).band, 'H');
});

test('the Swiss grid gives swisstopo’s own worked example', () => {
  // swisstopo, "Approximate formulas for the transformation between Swiss projection coordinates and WGS84".
  const { e, n } = toLv95(46 + 2 / 60 + 38.87 / 3600, 8 + 43 / 60 + 49.79 / 3600);
  near(e, 2699999.76, 0.05, 'E');
  near(n, 1099999.97, 0.05, 'N');
  const back = fromLv95(2700000, 1100000);
  near(back.lat * 3600, 46 * 3600 + 2 * 60 + 38.86, 0.01, 'lat″');
  near(back.lon * 3600, 8 * 3600 + 43 * 60 + 49.8, 0.01, 'lon″');
});

test('the Swiss grid stays within a metre of PROJ’s exact transformation', () => {
  const { e, n } = toLv95(45.976389, 7.658611);
  near(e, 2617048.786, 1, 'Matterhorn E');
  near(n, 1091670.32, 1, 'Matterhorn N');
});

test('a position is written in each format', () => {
  assert.equal(formatCoords(45.976389, 7.658611, 'deg'), '45.97639, 7.65861');
  assert.equal(formatCoords(45.976389, 7.658611, 'dms'), '45°58′35.0″ N, 7°39′31.0″ E');
  assert.equal(formatCoords(-32.653197, -70.011256, 'dms'), '32°39′11.5″ S, 70°00′40.5″ W');
  assert.equal(formatCoords(45.976389, 7.658611, 'utm'), '32T 396089 5092299');
  assert.equal(formatCoords(45.976389, 7.658611, 'swiss'), '2 617 049 / 1 091 670');
  assert.equal(formatCoords(44.2, 6.9, 'swiss'), null); // the southern Alps are off the Swiss grid
});

test('what people paste is read as the position it names', () => {
  const at = (text: string): [number, number, string] | null => {
    const p = parseCoordinates(text);
    return p && [Math.round(p.lat * 1e4) / 1e4, Math.round(p.lon * 1e4) / 1e4, p.as];
  };
  assert.deepEqual(at('45.9763, 7.6586'), [45.9763, 7.6586, 'deg']);
  assert.deepEqual(at(' -32.65;-70.01 '), [-32.65, -70.01, 'deg']);
  assert.deepEqual(at('45,9763 7,6586'), [45.9763, 7.6586, 'deg']);
  assert.deepEqual(at('45.9763N 7.6586E'), [45.9763, 7.6586, 'deg']);
  assert.deepEqual(at('7.6586 E, 45.9763 N'), [45.9763, 7.6586, 'deg']);
  assert.deepEqual(at('45°58\'35"N 7°39\'31"E'), [45.9764, 7.6586, 'dms']);
  assert.deepEqual(at('45°58′35.0″ N, 7°39′31.0″ E'), [45.9764, 7.6586, 'dms']);
  assert.deepEqual(at("N 45° 58.583' E 7° 39.517'"), [45.9764, 7.6586, 'dms']);
  assert.deepEqual(at('32°39′11.5″ S, 70°00′40.5″ O'), [-32.6532, -70.0112, 'dms']);
  assert.deepEqual(at('45 58 35 7 39 31'), [45.9764, 7.6586, 'deg']);
  assert.deepEqual(at('32T 396089 5092299'), [45.9764, 7.6586, 'utm']);
  assert.deepEqual(at('32 T 396089E 5092299N'), [45.9764, 7.6586, 'utm']);
  assert.deepEqual(at('2 617 049 / 1 091 670'), [45.9764, 7.6586, 'swiss']);
  assert.deepEqual(at("2'617'049, 1'091'670"), [45.9764, 7.6586, 'swiss']);
  assert.deepEqual(at('E 2617049 N 1091670'), [45.9764, 7.6586, 'swiss']);
  assert.deepEqual(at('1 091 670 / 2 617 049'), [45.9764, 7.6586, 'swiss']);
  assert.deepEqual(at('617 049 / 91 670'), [45.9764, 7.6586, 'swiss']); // LV03
  assert.deepEqual(at('617049 91670'), [45.9764, 7.6586, 'swiss']);
});

test('names and numbers that are not positions are left to the search', () => {
  for (const text of [
    'Mont Blanc 4806',
    '45.9763',
    'Nesso',
    '4810 m',
    '86, 7',
    '45.9, 181',
    '45 61 00 7 0 0',
    '336622 5094092',
    '',
  ])
    assert.equal(parseCoordinates(text), null, text);
});

test('a bearing and a distance are read with the distance’s unit', () => {
  assert.deepEqual(parseBearing('127°, 850 m'), { bearing: 127, metres: 850, magnetic: false });
  assert.deepEqual(parseBearing('127 0,85 km'), { bearing: 127, metres: 850, magnetic: false });
  assert.deepEqual(parseBearing('127.5° mag 2 km'), { bearing: 127.5, metres: 2000, magnetic: true });
  assert.deepEqual(parseBearing('360, 10 m'), { bearing: 0, metres: 10, magnetic: false });
  assert.equal(parseBearing('127, 850'), null);
  assert.equal(parseBearing('400°, 850 m'), null);
});
