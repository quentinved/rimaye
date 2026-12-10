import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planTrips, stretch } from '../web/src/trips.ts';
import type { Touch, TripParts, TripRoute, TripStay } from '../web/src/trips.ts';
import type { DocGeometry } from '../web/src/types.ts';

const APRIL = 415;

let nextId = 1;
const hut = (name: string, lon: number, lat: number, extra: Partial<TripStay> = {}): TripStay => ({
  source: 'c2c',
  id: nextId++,
  kind: 'hut',
  name,
  names: [name],
  elevation: 2500,
  lon,
  lat,
  areas: null,
  routes: 0,
  url: null,
  warden: 'wardened',
  // Kept from February to September.
  season: [[201, 930]],
  ...extra,
});

const route = (title: string, reports = 3, line: DocGeometry = { type: 'LineString', coordinates: [] }): TripRoute => ({
  source: 'c2c',
  kind: 'route',
  id: nextId++,
  title,
  activities: ['skitouring'],
  areas: null,
  elevation_max: 3200,
  height_diff_up: 1200,
  grade: '3.1',
  orientations: [],
  date: null,
  condition: null,
  author: null,
  lon: 0,
  lat: 0,
  has_line: true,
  url: '',
  license: '',
  summary: null,
  photo: null,
  rank: 3,
  reports,
  line,
});

// Two huts 5 km apart: a route up to each from the valley, one from the first to the second, and a day out and
// back from the second.
const A = hut('Refuge A', 7.0, 46.0);
const B = hut('Refuge B', 7.065, 46.0);
const parts = (touches: Touch[], stays = [A, B]): TripParts => ({
  stays,
  routes: [route('Up to A'), route('Up to B', 1), route('A to B', 8), route('Around B')],
  touches,
});
const MASSIF: Touch[] = [
  [0, 0, 4000, 6000],
  [1, 1, 3500, 5000],
  [2, 0, 100, 5500],
  [2, 1, 5400, 5500],
  [3, 1, 0, 4000],
];

const legs = (t: { days: { leg: string; route: TripRoute }[] }): string =>
  t.days.map((d) => `${d.leg} ${d.route.title}`).join(' / ');

test('a two-day trip goes up to a hut and down from it', () => {
  const [best] = planTrips(parts(MASSIF), 2, APRIL);
  assert.ok(best);
  assert.equal(best.days.length, 2);
  assert.equal(best.days[0]?.leg, 'up');
  assert.equal(best.days[1]?.leg, 'down');
  assert.equal(best.nights.length, 1);
});

test('a three-day trip goes from hut to hut first', () => {
  const [best] = planTrips(parts(MASSIF), 3, APRIL);
  assert.ok(best);
  assert.equal(legs(best), 'up Up to A / over A to B / down Up to B');
  assert.deepEqual(
    best.nights.map((n) => [n.stay.name, n.open]),
    [
      ['Refuge A', 'kept'],
      ['Refuge B', 'kept'],
    ],
  );
  assert.deepEqual(best.days[1]?.span, [100, 5400]);
});

test('a day out and back fills a trip with fewer huts', () => {
  const trips = planTrips(parts(MASSIF), 4, APRIL);
  assert.ok(trips.length);
  assert.ok(trips.some((t) => legs(t).includes('around Around B')));
  // Never twice the same hut by the same way.
  for (const t of trips) assert.ok(new Set(t.days.map((d) => d.route.id)).size >= 3, legs(t));
});

test('a hut closed on the day asked with no room open is left out', () => {
  const closedB = hut('Refuge B', 7.065, 46.0, { season: [[601, 930]], winter_room: false });
  const trips = planTrips(parts(MASSIF, [A, closedB]), 3, APRIL);
  assert.ok(trips.every((t) => t.nights.every((n) => n.stay.name !== 'Refuge B')));
});

test('a gite in the valley is no night of a hut trip', () => {
  const gite = hut('Gîte du village', 7.0, 46.0, { kind: 'gite' });
  const trips = planTrips(parts(MASSIF, [gite, B]), 2, APRIL);
  assert.ok(trips.length);
  assert.ok(trips.every((t) => t.nights.every((n) => n.stay.name === 'Refuge B')));
});

test('two places a few metres apart are one stop', () => {
  const room = hut('Refuge A, winter room', 7.0005, 46.0, { warden: 'always_accessible' });
  const trips = planTrips(parts([...MASSIF, [0, 2, 4010, 6000]], [A, B, room]), 3, APRIL);
  for (const t of trips)
    assert.ok(
      t.nights.every((n) => n.stay.name !== 'Refuge A, winter room'),
      legs(t),
    );
});

test('the same huts the other way round or by other routes are one trip', () => {
  const nights = planTrips(parts(MASSIF), 3, APRIL).map((t) =>
    t.nights
      .map((n) => n.stay.name)
      .sort()
      .join(),
  );
  assert.equal(new Set(nights).size, nights.length);
});

test('no night is spent where the trip is not to sleep', () => {
  const trips = planTrips(parts(MASSIF), 2, APRIL, (s) => s.name !== 'Refuge B');
  assert.ok(trips.length);
  assert.ok(
    trips.every((t) => t.nights.every((n) => n.stay.name === 'Refuge A')),
    trips.map(legs).join('; '),
  );
});

test('the summit above a hut is a day out from it', () => {
  // Up to A goes on 2 km above the hut.
  const trips = planTrips(parts(MASSIF), 3, APRIL, (s) => s.name === 'Refuge A');
  const above = trips.flatMap((t) => t.days).find((d) => d.leg === 'around' && d.route.title === 'Up to A');
  assert.deepEqual(above?.span, [4000, 6000]);
});

test('one day asks for no trip', () => {
  assert.deepEqual(planTrips(parts(MASSIF), 1, APRIL), []);
});

test('a stretch is cut where it is asked, and runs backwards when asked so', () => {
  // About 1 112 m between each point, due north.
  const line: DocGeometry = {
    type: 'LineString',
    coordinates: [
      [7, 46],
      [7, 46.01],
      [7, 46.02],
    ],
  };
  const mid = stretch(line, [556, 1668]);
  assert.equal(mid.length, 3);
  assert.ok(Math.abs(mid[0]![1] - 46.005) < 1e-4, String(mid[0]));
  assert.deepEqual(mid[1], [7, 46.01]);
  assert.ok(Math.abs(mid[2]![1] - 46.015) < 1e-4, String(mid[2]));
  assert.deepEqual(stretch(line, [1668, 556]), [...mid].reverse());
});
