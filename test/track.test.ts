import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineLength } from '../web/src/geo.ts';
import type { LngLat } from '../web/src/geo.ts';
import { lineKind, tidyTrack, trackParts } from '../web/src/track.ts';

const LAT = 45.9;
const KX = 111320 * Math.cos((LAT * Math.PI) / 180);
const KY = 110574;
/** A point `x` metres east and `y` metres north of a corner of the Mont Blanc range. */
const at = (x: number, y: number): LngLat => [6.9 + x / KX, LAT + y / KY];
const metres = ([lng, lat]: LngLat): [x: number, y: number] => [(lng - 6.9) * KX, (lat - LAT) * KY];

/** Numbers between -1 and 1, the same at every run. */
function noise(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return (state / 2147483648) * 2 - 1;
  };
}

/** Metres from a point to the nearest point of a line. */
function off(p: LngLat, line: readonly LngLat[]): number {
  const [px, py] = metres(p);
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = metres(line[i - 1]!);
    const [bx, by] = metres(line[i]!);
    const [dx, dy] = [bx - ax, by - ay];
    const t = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(px - ax - t * dx, py - ay - t * dy));
  }
  return best;
}

// Legs of 120 m that part by 60 m: a path up a steep slope.
const hairpins: LngLat[] = Array.from({ length: 9 }, (_, i) => at(i % 2 ? 120 : 0, i * 30));
const approach: LngLat[] = [0, 50, 100, 150, 200, 250, 300].map((x) => at(x, 0));

test('a path with hairpins comes back as it is', () => {
  assert.deepEqual(tidyTrack([hairpins]), [hairpins]);
});

test('a loop that comes back by another way keeps both ways', () => {
  const loop = [at(0, 0), at(200, 10), at(400, 0), at(410, 200), at(200, 210), at(0, 200), at(0, 0)];
  assert.deepEqual(tidyTrack([loop]), [loop]);
});

test('a cloud of fixes at a belay is one point on the way', () => {
  const random = noise(7);
  const cloud = Array.from({ length: 200 }, () => at(300 + 25 * random(), 25 * random()));
  const onward = [350, 400, 450, 500, 550, 600].map((x) => at(x, 0));
  const [tidy, ...others] = tidyTrack([[...approach, ...cloud, ...onward]]);
  assert.ok(tidy && !others.length);
  assert.ok(
    off(tidy[0]!, [at(0, 0), at(1, 0)]) < 1 && off(tidy.at(-1)!, [at(599, 0), at(600, 0)]) < 1,
    'both ends kept',
  );
  assert.ok(lineLength(tidy) < 620, `${lineLength(tidy)} m for 600 m walked`);
  for (const p of tidy) assert.ok(Math.abs(metres(p)[1]) < 8, `${metres(p)} is off the way`);
});

test('fixes that bounce up a wall are read as their mean, and the track ends at the top', () => {
  const random = noise(3);
  const wall = Array.from({ length: 60 }, (_, i) =>
    at(300 + (i % 2 ? 14 : -14) + 6 * random(), i * 2.5 + 4 * random()),
  );
  const [tidy] = tidyTrack([[...approach, ...wall]]);
  assert.ok(tidy);
  assert.ok(lineLength([...approach, ...wall]) > 1500);
  assert.ok(lineLength(tidy) < 520, `${lineLength(tidy)} m for 450 m climbed`);
  for (const p of tidy)
    assert.ok(Math.abs(metres(p)[0] - Math.min(300, metres(p)[0])) < 10, `${metres(p)} is off the wall`);
  assert.ok(metres(tidy.at(-1)!)[1] > 120, 'the top is still the end');
});

test('the way back lies on the way out, and is still walked', () => {
  const out = [at(0, 0), at(200, 0), at(300, 100), at(500, 100), at(600, 220)];
  // The same path a few metres off, as a receiver gives it on the way down.
  const back = [at(606, 214), at(503, 93), at(304, 92), at(204, -8), at(100, -6), at(2, -7)];
  const [tidy] = tidyTrack([[...out, ...back]]);
  assert.ok(tidy);
  for (const p of tidy) assert.ok(off(p, out) < 1, `${metres(p)} is off the way out`);
  assert.ok(Math.abs(lineLength(tidy) - 2 * lineLength(out)) < 30, `${lineLength(tidy)} m`);
  assert.ok(off(tidy.at(-1)!, [at(0, 0), at(10, 0)]) < 1, 'it ends where it started');
});

test('each part stays one line, and a line of a few points is left alone', () => {
  const stroke = [at(0, 0), at(30, 40), at(60, 0)];
  assert.deepEqual(tidyTrack([stroke, hairpins]), [stroke, hairpins]);
});

test('a document without a line has no track, and a line is read once', () => {
  assert.deepEqual(trackParts(null), []);
  assert.deepEqual(trackParts({ type: 'Point', coordinates: at(0, 0) }), []);
  const line = { type: 'LineString' as const, coordinates: hairpins };
  assert.deepEqual(trackParts(line), [hairpins]);
  assert.equal(trackParts(line), trackParts(line));
});

test('a line says whether it was recorded, drawn for the topo, or sketched in a few clicks', () => {
  const fine = Array.from({ length: 40 }, (_, i): LngLat => [6.95 + i * 0.0003, 45.93 + i * 0.0003]);
  const rough: LngLat[] = [
    [6.95, 45.93],
    [6.96, 45.94],
    [6.97, 45.96],
  ];
  const line = (coordinates: LngLat[]) => ({ type: 'LineString' as const, coordinates });
  assert.equal(lineKind({ kind: 'outing', line: line(fine) }), 'track');
  assert.equal(lineKind({ kind: 'route', line: line(fine) }), 'topo');
  const borrowed = { kind: 'outing' as const, id: 1, title: '', author: null, date: null, url: '', license: '' };
  assert.equal(lineKind({ kind: 'route', line: line(fine), line_from: borrowed }), 'track');
  assert.equal(lineKind({ kind: 'route', line: line(rough) }), 'sketch');
  assert.equal(lineKind({ kind: 'route', source: 'swisstopo', line: line(rough) }), 'topo');
  assert.equal(lineKind({ kind: 'route', line: null }), null);
  // The Couturier on Camptocamp: nine points for 1.6 km, some 300 m apart, drawn straight up the couloir.
  const couturier: LngLat[] = [
    [6.98574, 45.94228],
    [6.98182, 45.94171],
    [6.97697, 45.93927],
    [6.97648, 45.93876],
    [6.97592, 45.93849],
    [6.97514, 45.93736],
    [6.97162, 45.93649],
    [6.97063, 45.93563],
    [6.97039, 45.93452],
  ];
  assert.equal(lineKind({ kind: 'route', line: line(couturier) }), 'sketch');
});
