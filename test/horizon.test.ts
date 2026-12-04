import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  alignments,
  apparent,
  horizonAt,
  horizonFrom,
  lightOf,
  lightStrip,
  standingSpot,
  sunOnSpot,
} from '../web/src/horizon.ts';
import type { Ground, Span } from '../web/src/horizon.ts';
import { bearing, destination, haversine } from '../web/src/geo.ts';
import type { LngLat } from '../web/src/geo.ts';
import { sunSky } from '../web/src/sky.ts';

const HERE: LngLat = [6.87, 45.92];
const flat: Ground = () => 0;
// A cone `height` metres high standing on flat ground at `peak`, its flanks rising `steep` metres a metre.
const cone =
  (peak: LngLat, height: number, steep = 1): Ground =>
  (lng, lat) =>
    Math.max(0, height - steep * haversine(peak, [lng, lat]));
const minutes = (list: Span[]): number => list.reduce((n, [a, b]) => n + b - a, 0);

test('on flat ground the skyline dips just below level, the Earth curving away', () => {
  const h = horizonFrom(flat, HERE, 2);
  assert.equal(h.angles.length, 180);
  for (const a of h.angles) assert.ok(a < 0 && a > -0.2, String(a));
});

test('from a high summit over a plain the skyline is the sea’s, two degrees down', () => {
  const h = horizonFrom(flat, HERE, 4800);
  for (const a of h.angles) assert.ok(Math.abs(a + 2.07) < 0.02, String(a));
});

test('a mountain stands on the skyline at the angle its top is seen at', () => {
  const peak = destination(HERE, 270, 5000);
  const h = horizonFrom(cone(peak, 3000), HERE, 2);
  // atan(2998 m over 5 km), less the 1.7 m the Earth curves away there; read every 2.5 % of the distance, a pointed
  // top can fall between two samples.
  assert.ok(Math.abs(horizonAt(h, 270) - 30.93) < 0.4, String(horizonAt(h, 270)));
  assert.ok(horizonAt(h, 90) < 0);
  assert.ok(horizonAt(h, 271) < horizonAt(h, 270));
});

test('the air lifts a body at the horizon by over half a degree, overhead not at all', () => {
  assert.ok(apparent(0) - 0 > 0.45 && apparent(0) < 0.6);
  assert.ok(apparent(89) - 89 < 0.01);
});

test('over a flat horizon the sun shines as long as a full ephemeris says', () => {
  // PyEphem 4.2, Chamonix, the sun's top edge 34′ below the horizon: 532.8 min on 3 Dec, 944.6 on 21 June.
  const h = horizonFrom(flat, HERE, 2);
  for (const [day, want] of [
    [new Date(2026, 11, 3), 532.8],
    [new Date(2026, 5, 21), 944.6],
  ] as const) {
    const { lit, flat: level } = sunOnSpot(h, day, HERE[1], HERE[0]);
    assert.ok(Math.abs(minutes(level) - want) <= 3, `${minutes(level)} min on ${day.toDateString()}`);
    assert.ok(Math.abs(minutes(lit) - minutes(level)) <= 2);
  }
});

test('a mountain where the winter sun sets takes the evening, and leaves the morning', () => {
  const ground = cone(destination(HERE, 230, 5000), 3000);
  const h = horizonFrom(ground, HERE, 2);
  const { lit, flat: level } = sunOnSpot(h, new Date(2026, 11, 3), HERE[1], HERE[0]);
  // A minute apart at most: the plain's skyline dips below level, the Earth curving away.
  assert.ok(Math.abs((lit[0]?.[0] ?? 0) - (level[0]?.[0] ?? 0)) <= 1);
  assert.ok((lit.at(-1)?.[1] ?? 0) < (level.at(-1)?.[1] ?? 0) - 60);
});

test('in June the sun sets north of that mountain: it goes behind it and comes out again', () => {
  const ground = cone(destination(HERE, 293, 5000), 2000, 3);
  const h = horizonFrom(ground, HERE, 2);
  const { lit, flat: level } = sunOnSpot(h, new Date(2026, 5, 21), HERE[1], HERE[0]);
  assert.equal(lit.length, 2);
  assert.ok(Math.abs((lit[1]?.[1] ?? 0) - (level[0]?.[1] ?? 0)) <= 1);
});

test('a wall to the south hides the winter sun all day', () => {
  const wall: Ground = (_, lat) => (lat < HERE[1] - 0.009 ? 1500 : 0);
  const h = horizonFrom(wall, HERE, 2);
  assert.deepEqual(sunOnSpot(h, new Date(2026, 11, 21), HERE[1], HERE[0]).lit, []);
});

test('the light runs from night through the blue and golden hours to day, and back', () => {
  assert.deepEqual(
    [-7, -5, 0, 10].map((a) => lightOf(a)),
    ['night', 'blue', 'golden', 'day'],
  );
  const strip = lightStrip(new Date(2026, 5, 21), HERE[1], HERE[0]);
  assert.deepEqual(
    strip.map((s) => s.light),
    ['night', 'blue', 'golden', 'day', 'golden', 'blue', 'night'],
  );
  assert.equal(strip[0]?.from, 0);
  assert.equal(strip.at(-1)?.to, 1440);
});

test('to see a low sun behind a summit, one stands far out on the side away from it', () => {
  const top: LngLat = HERE;
  // The sun in the west at 10°: the line of sight from the top falls 0.176 m a metre and meets the plain ~17 km east.
  const spot = standingSpot(cone(top, 3000), top, 3000, 270, 10);
  assert.ok(spot);
  assert.ok(Math.abs(spot.d - 16900) < 200, String(spot.d));
  assert.ok(Math.abs(bearing(top, spot.stand) - 90) < 0.5);
  // Too low: the line of sight runs past 25 km. Too high: it hits the summit's own flank.
  assert.equal(standingSpot(cone(top, 3000), top, 3000, 270, 5), null);
  assert.equal(standingSpot(cone(top, 3000), top, 3000, 270, 50), null);
});

test('a higher mountain behind the summit hides the body there', () => {
  const top: LngLat = HERE;
  const behind = cone(destination(top, 270, 10000), 6000);
  const both: Ground = (lng, lat, d) => Math.max(cone(top, 3000)(lng, lat, d), behind(lng, lat, d));
  assert.equal(standingSpot(both, top, 3000, 270, 10), null);
});

test('the winter sun sits on a summit from the north-west in the morning, from the north-east in the evening', () => {
  const top: LngLat = HERE;
  const found = alignments(cone(top, 3000), top, 3000, 'sun', new Date(2026, 11, 3), 1);
  assert.deepEqual(
    found.map((a) => a.rising),
    [true, false],
  );
  const [morning] = found;
  assert.ok(morning);
  for (const s of morning.sightings) {
    const sun = sunSky(s.at, top[1], top[0]);
    assert.ok(Math.abs(bearing(top, s.stand) - ((sun.azimuth + 180) % 360)) < 0.5);
  }
  // As the sun climbs, the spot comes in towards the summit.
  const ds = morning.sightings.map((s) => s.d);
  assert.ok(ds.every((d, i) => i === 0 || d <= ds[i - 1]!));
});

test('the moon is looked for only when it is nearly full', () => {
  const top: LngLat = HERE;
  // 3 to 4 Dec 2026: a waning crescent under a third lit.
  assert.deepEqual(alignments(cone(top, 3000), top, 3000, 'moon', new Date(2026, 11, 3), 1), []);
  // 23 to 25 Dec 2026: full on the 24th.
  const full = alignments(cone(top, 3000), top, 3000, 'moon', new Date(2026, 11, 23), 2);
  assert.ok(full.length >= 2);
});
