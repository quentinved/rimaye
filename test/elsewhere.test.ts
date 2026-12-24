import assert from 'node:assert/strict';
import { test } from 'node:test';
import { camptocamp, durations, skitour, timing } from '../web/src/elsewhere.ts';
import type { Outing } from '../web/src/elsewhere.ts';
import { parseGPX, parseTrace, toGPX } from '../web/src/geo.ts';
import type { TracePoint } from '../web/src/geo.ts';

/** Two hours up, twenty minutes there, half an hour down, a point a minute, and an hour at home after. */
function tour(): Outing {
  const at = (i: number): TracePoint => {
    const high = i <= 120 ? i : i <= 140 ? 120 : Math.max(0, 120 - (i - 140) * 4);
    return [6.5, +(45.9 + high * 0.0005).toFixed(6), 1200 + high * 10, 1_797_750_000 + i * 60];
  };
  return {
    id: 'a',
    kind: 'outing',
    title: 'Tête Pelouse & retour',
    activity: 'skitouring',
    day: '2026-12-20',
    text: 'Belle neige, 30 % de croûte.',
    condition: 'good',
    grade: '2.3',
    trace: [Array.from({ length: 231 }, (_, i) => at(i))],
    marks: { start: 0, top: 120, down: 140, end: 170 },
    followed: 'c2c/route/53909',
  };
}

test('Camptocamp opens filled, with the day cut and the route it followed', () => {
  const { href, text } = camptocamp(tour());
  const url = new URL(href);
  assert.equal(url.origin + url.pathname, 'https://www.camptocamp.org/outings/add/fr');
  const { timing: hours, ...rest } = Object.fromEntries(url.searchParams);
  assert.deepEqual(rest, {
    act: 'skitouring',
    title: 'Tête Pelouse & retour',
    elevation_max: '2400',
    elevation_min: '1200',
    height_diff_up: '1200',
    height_diff_down: '1200',
    ski_rating: '2.3',
    date_start: '2026-12-20',
    length_total: rest.length_total,
    condition_rating: 'good',
    r: '53909',
    description: 'Belle neige, 30 % de croûte.',
  });
  assert.match(hours ?? '', /Montée 2 h 00 · pause 20 min · descente 30 min$/);
  assert.equal(text, true);
  const track = JSON.parse(decodeURIComponent(url.hash.slice('#geom='.length))) as { coordinates: number[][] };
  assert.equal(track.coordinates.length, 171);
  assert.deepEqual(track.coordinates[0], [6.5, 45.9, 1200, 1_797_750_000]);
});

test('a long account stays out of the address, and a route goes without hours or trace', () => {
  const long = camptocamp({ ...tour(), text: 'é'.repeat(3000) });
  assert.equal(long.text, false);
  assert.equal(new URL(long.href).searchParams.has('description'), false);
  const route = new URL(camptocamp({ ...tour(), kind: 'route' }).href);
  assert.equal(route.pathname, '/routes/add/fr');
  assert.deepEqual(
    [route.hash, route.searchParams.has('timing'), route.searchParams.has('date_start')],
    ['', false, false],
  );
});

test('Skitour gets a text for each box, and only the boxes there is something for', () => {
  const { href, boxes } = skitour(tour());
  assert.equal(href, 'https://skitour.fr/sorties/add');
  assert.deepEqual(boxes[1], ['Dénivelé (m)', '1200']);
  assert.equal(boxes.length, 5);
  const bare = skitour({ ...tour(), kind: 'route', grade: '', text: ' ' });
  assert.equal(bare.href, 'https://skitour.fr/topos/add');
  assert.deepEqual(
    bare.boxes.map(([label]) => label),
    ['Titre', 'Dénivelé (m)', 'Horaires'],
  );
});

test('what is published says how long, never at what hour', () => {
  assert.equal(durations(tour()), 'Montée 2 h 00 · pause 20 min · descente 30 min');
  assert.match(timing(tour()), /^Départ \d\d:\d\d, sommet /);
  const o = tour();
  const untimed = { ...o, trace: o.trace.map((s) => s.map(([lon, lat, ele]): TracePoint => [lon, lat, ele, null])) };
  assert.deepEqual([durations(untimed), timing(untimed)], ['', '']);
});

test('a GPS file keeps its segments, its altitudes and its times', () => {
  const [all] = tour().trace;
  const segments = [all!.slice(0, 100), all!.slice(100)];
  const gpx = toGPX('Tête & pelouse', segments);
  assert.deepEqual(parseTrace(gpx), { name: 'Tête & pelouse', segments });
  assert.equal(parseGPX(gpx).coords.length, 231);
  assert.deepEqual(parseTrace('<gpx><rte><rtept lon="1" lat="2"/></rte></gpx>').segments, [[[1, 2, null, null]]]);
  assert.deepEqual(parseTrace('<gpx><trk><trkseg></trkseg></trk></gpx>').segments, []);
});
