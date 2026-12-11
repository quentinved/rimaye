import test from 'node:test';
import assert from 'node:assert/strict';
import { ago, camCredits, fresh, looksAt, nearest, nowStrip } from '../web/src/webcams.ts';
import type { Webcam } from '../web/src/webcams.ts';
import type { LngLat } from '../web/src/geo.ts';

const NOW = Date.parse('2026-12-11T12:00:00Z');
const MIN = 60e3;
const before = (ms: number): string => new Date(NOW - ms).toISOString();
// The Aiguille du Midi, and points around it.
const MIDI: LngLat = [6.887, 45.879];

const cam = (id: string, lon: number, lat: number, more: Partial<Webcam> = {}): Webcam => ({
  source: 'foto-webcam',
  id,
  name: id,
  lon,
  lat,
  ele: null,
  dir: null,
  fov: null,
  image: `https://example.org/${id}.jpg`,
  time: null,
  url: `https://example.org/${id}`,
  ...more,
});

test('a picture says how old it is in minutes, hours, then days', () => {
  assert.equal(ago(before(20e3), NOW), 'à l’instant');
  assert.equal(ago(before(8 * MIN), NOW), 'il y a 8 min');
  assert.equal(ago(before(5 * 60 * MIN), NOW), 'il y a 5 h');
  assert.equal(ago(before(3 * 24 * 60 * MIN), NOW), 'il y a 3 jours');
});

test('a picture is fresh for three hours, and one without a time never is', () => {
  assert.ok(fresh({ time: before(170 * MIN) }, NOW));
  assert.ok(!fresh({ time: before(190 * MIN) }, NOW));
  assert.ok(!fresh({ time: null }, NOW));
});

test('a camera looks at a point inside its field of view, and nobody knows for one without a direction', () => {
  // 5 km south of the Midi, looking north with 60°.
  const below = cam('south', 6.887, 45.834, { dir: 0, fov: 60 });
  assert.equal(looksAt(below, MIDI), true);
  assert.equal(looksAt({ ...below, dir: 180 }, MIDI), false);
  assert.equal(looksAt({ ...below, dir: 340 }, MIDI), true); // 20° off, inside 30 + 10
  assert.equal(looksAt({ ...below, dir: null }, MIDI), null);
});

test('the nearest cameras come first, one looking away counts as further, and none past 10 km', () => {
  const near = cam('near', 6.887, 45.852, { dir: 180 }); // 3 km south, looking away
  const facing = cam('facing', 6.887, 45.834, { dir: 0, fov: 60 }); // 5 km south, looking at it
  const far = cam('far', 6.887, 45.7, { dir: 0 }); // 20 km
  assert.deepEqual(
    nearest([near, facing, far], MIDI, 3842).map((c) => c.id),
    ['facing', 'near'],
  );
});

test('a camera far below the place counts as 5 km further', () => {
  const valley = cam('valley', 6.887, 45.87, { ele: 1035 }); // 1 km, 2,800 m below
  const ridge = cam('ridge', 6.887, 45.85, { ele: 3300 }); // 3 km, near the top
  assert.deepEqual(
    nearest([valley, ridge], MIDI, 3842).map((c) => c.id),
    ['ridge', 'valley'],
  );
  assert.deepEqual(
    nearest([valley, ridge], MIDI, null).map((c) => c.id),
    ['valley', 'ridge'],
  );
});

test('each source shown gets its own credit, Windy in its own words', () => {
  const credits = camCredits([cam('a', 6, 45), cam('b', 6, 45, { source: 'windy' })]);
  assert.match(credits, /www\.foto-webcam\.eu/);
  assert.match(credits, /Webcams provided by <a href="https:\/\/www\.windy\.com\/"/);
  assert.match(credits, /windy\.com\/webcams\/add/);
  assert.doesNotMatch(credits, /OpenStreetMap/);
});

test('every webcam in the strip links its own page, and a linked-only one shows no image', () => {
  const html = nowStrip(
    {
      cams: [
        cam('img', 6.887, 45.85, { time: before(8 * MIN) }),
        cam('link', 6.887, 45.86, { source: 'osm', image: null }),
      ],
      photos: [],
    },
    MIDI,
    NOW,
  );
  assert.match(
    html,
    /<a class="now-item" href="https:\/\/example\.org\/img"[^>]*><img src="https:\/\/example\.org\/img\.jpg"/,
  );
  assert.match(html, /il y a 8 min/);
  assert.match(html, /<a class="now-item link" href="https:\/\/example\.org\/link"/);
  assert.doesNotMatch(html, /link\.jpg/);
});

test('a camera whose page alone is linked counts as 5 km further', () => {
  const link = cam('link', 6.887, 45.87, { source: 'osm', image: null }); // 1 km
  const picture = cam('picture', 6.887, 45.834); // 5 km
  assert.deepEqual(
    nearest([link, picture], MIDI, null).map((c) => c.id),
    ['picture', 'link'],
  );
});

test('the strip is left out when there is nothing to show', () => {
  assert.equal(nowStrip({ cams: [], photos: [] }, MIDI, NOW), '');
  assert.equal(nowStrip(null, MIDI, NOW), '');
});
