import test from 'node:test';
import assert from 'node:assert/strict';
import { crossed, months, wildlifeHtml } from '../web/src/wildlife.ts';
import type { SensitiveArea } from '../web/src/sites/biodiv-sports.ts';

const WINTER = [true, true, true, true, false, false, false, false, false, false, false, true];
const square = (w: number, s: number, size = 0.01): number[][] => [
  [w, s],
  [w + size, s],
  [w + size, s + size],
  [w, s + size],
  [w, s],
];
const area = (over: Partial<SensitiveArea> = {}): SensitiveArea => ({
  id: 1,
  name: 'Tétras lyre - hiver',
  period: WINTER,
  practices: [1],
  description: 'Reste sur l’itinéraire principal.',
  info_url: null,
  geometry: { type: 'Polygon', coordinates: [square(6.9, 45.9)] },
  ...over,
});
const line = [
  { lng: 6.89, lat: 45.905 },
  { lng: 6.905, lat: 45.905 },
  { lng: 6.92, lat: 45.905 },
];

test('a line that passes through an area crosses it, one that goes round does not', () => {
  assert.deepEqual(
    crossed(line, [area()], 'snow').map((a) => a.id),
    [1],
  );
  const round = line.map((p) => ({ ...p, lat: 45.92 }));
  assert.deepEqual(crossed(round, [area()], 'snow'), []);
});

test('a hole in an area is outside it, and each part of a split area counts', () => {
  const holed = area({
    geometry: { type: 'Polygon', coordinates: [square(6.9, 45.9), square(6.904, 45.904, 0.002)] },
  });
  assert.deepEqual(crossed([{ lng: 6.905, lat: 45.905 }], [holed], 'hike'), []);
  const split = area({
    geometry: { type: 'MultiPolygon', coordinates: [[square(5, 44)], [square(6.9, 45.9)]] },
  });
  assert.equal(crossed(line, [split], 'hike').length, 1);
});

test('an area for climbers or for the air says nothing to someone on skis', () => {
  assert.deepEqual(crossed(line, [area({ practices: [2] })], 'snow'), []);
  assert.deepEqual(crossed(line, [area({ practices: [3] })], 'rock'), []);
  assert.equal(crossed(line, [area({ practices: [2] })], 'rock').length, 1);
});

test('twin areas with the same name and the same word count once', () => {
  assert.equal(crossed(line, [area(), area({ id: 2 })], 'snow').length, 1);
  assert.equal(crossed(line, [area(), area({ id: 2, description: 'Autre consigne.' })], 'snow').length, 2);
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

test('the section names the area, says when it counts and escapes what it was given', () => {
  const html = wildlifeHtml([area({ name: 'Zone <b>test</b>', info_url: 'https://example.org/a?b=1&c=2' })], 0);
  assert.match(html, /Zone &lt;b&gt;test&lt;\/b&gt;/);
  assert.match(html, /sensible de décembre à avril, donc en ce moment/);
  assert.match(html, /href="https:\/\/example.org\/a\?b=1&amp;c=2"/);
  assert.doesNotMatch(wildlifeHtml([area()], 6), /en ce moment/);
  assert.doesNotMatch(wildlifeHtml([area({ period: Array<boolean>(12).fill(true) })], 0), /en ce moment/);
});

test('the areas that count this month come first', () => {
  const summer = area({ id: 2, name: 'Aigle royal', period: WINTER.map((m) => !m) });
  assert.ok(
    wildlifeHtml([area(), summer], 6).indexOf('Aigle royal') < wildlifeHtml([area(), summer], 6).indexOf('Tétras'),
  );
});
