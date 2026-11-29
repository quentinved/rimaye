import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bend, fixedRoute, linkText, offPathLength, pieces, reversed, routeParts } from '../web/src/route.ts';
import type { Route } from '../web/src/route.ts';
import { decodeLine, lineLength } from '../web/src/geo.ts';
import type { LngLat } from '../web/src/geo.ts';

// Points a hundredth of a degree apart along a parallel: p(0), p(1), ...
const p = (i: number): LngLat => [(600 + i) / 100, 45];
const line = (from: number, to: number): LngLat[] => Array.from({ length: to - from + 1 }, (_, k) => p(from + k));

/** Two legs drawn along paths (the first leaves them over its first two points), then an imported piece. */
const route = (): Route => ({
  waypoints: [p(0), p(3), p(5), p(9)],
  names: ['Start', null, 'Hut', null],
  segments: [
    { coords: line(0, 3), off: [[0, 1]], fixed: false, mode: 'trail' },
    { coords: line(3, 5), off: [], fixed: false, mode: 'trail' },
    { coords: line(7, 9), fixed: true, gap: true },
  ],
});

test('the parts of a route: legs joined end to end, a new part at each gap', () => {
  assert.deepEqual(routeParts(route()), [line(0, 5), line(7, 9)]);
  assert.deepEqual(routeParts({ waypoints: [p(0)], names: [null], segments: [] }), []);
});

test('a leg is drawn dashed where it follows no path, and a leg found across terrain never is', () => {
  const drawn = pieces(route()).map(({ seg, off, coords }) => [seg, off, coords.length]);
  assert.deepEqual(drawn, [
    [0, true, 2],
    [0, false, 3],
    [1, false, 3],
    [2, false, 3],
  ]);
  assert.equal(offPathLength(route()), lineLength(line(0, 1)));
  const across: Route = {
    waypoints: [p(0), p(2)],
    names: [null, null],
    segments: [{ coords: line(0, 2), off: [[0, 2]], fixed: false, mode: 'terrain' }],
  };
  assert.deepEqual(
    pieces(across).map((piece) => piece.off),
    [false],
  );
  assert.equal(offPathLength(across), 0);
});

test('bending a leg cuts it at the nearest vertex and shares out its dashed stretches', () => {
  const r = route();
  bend(r, 0, [6.0101, 45.0001]);
  assert.deepEqual(r.waypoints, [p(0), p(1), p(3), p(5), p(9)]);
  assert.deepEqual(r.names, ['Start', null, null, 'Hut', null]);
  assert.deepEqual(r.segments[0], { coords: line(0, 1), off: [[0, 1]], fixed: false, mode: 'trail' });
  assert.deepEqual(r.segments[1], { coords: line(1, 3), off: [], fixed: false, mode: 'trail', gap: false });
  assert.deepEqual(routeParts(r), routeParts(route()));
});

test('a leg of two points has no vertex to bend at', () => {
  const r: Route = { waypoints: [p(0), p(1)], names: [null, null], segments: [{ coords: line(0, 1), fixed: false }] };
  bend(r, 0, p(0.5));
  assert.equal(r.waypoints.length, 2);
  assert.equal(r.segments.length, 1);
});

test('a route reversed runs the other way, dashes and gaps included, and twice is itself', () => {
  const back = reversed(route());
  assert.deepEqual(back.waypoints, [p(9), p(5), p(3), p(0)]);
  assert.deepEqual(back.names, [null, 'Hut', null, 'Start']);
  assert.deepEqual(routeParts(back), [line(7, 9).reverse(), line(0, 5).reverse()]);
  assert.deepEqual(
    back.segments.map((s) => s.gap),
    [false, true, false],
  );
  assert.deepEqual(back.segments[2]?.off, [[2, 3]]); // the first two points are now the last two
  assert.deepEqual(routeParts(reversed(back)), routeParts(route()));
  assert.equal(offPathLength(reversed(back)), offPathLength(route()));
  assert.equal(back.toward, false);
});

test('a lone point reversed swaps between start and destination', () => {
  const one: Route = { waypoints: [p(0)], names: ['Summit'], segments: [] };
  assert.equal(reversed(one).toward, true);
  assert.equal(reversed(reversed(one)).toward, false);
});

test('an imported line becomes one fixed leg per part, with a waypoint at each end', () => {
  const r = fixedRoute([line(0, 4), line(6, 8)]);
  assert.deepEqual(r.waypoints, [p(0), p(4), p(8)]);
  assert.deepEqual(r.names, [null, null, null]);
  assert.deepEqual(
    r.segments.map((s) => [s.fixed, s.gap]),
    [
      [true, false],
      [true, true],
    ],
  );
  assert.deepEqual(routeParts(r), [line(0, 4), line(6, 8)]);
});

test('a shared link keeps a short line whole, thins a long one to fit, and gives up when nothing fits', () => {
  const short = [line(0, 5)];
  assert.deepEqual(decodeLine(linkText(short) ?? ''), [[p(0), p(5)]]); // straight: its two ends say it all
  // A zigzag of 4,000 points: every vertex matters at 3 m, so it only fits once thinned.
  const zigzag: LngLat[] = Array.from({ length: 4000 }, (_, i) => [(60000 + i) / 1e4, (450000 + (i % 2)) / 1e4]);
  const text = linkText([zigzag]);
  assert.ok(text && text.length < 6000, `${text?.length} characters`);
  const back = decodeLine(text)?.[0] ?? [];
  assert.deepEqual([back[0], back[back.length - 1]], [zigzag[0], zigzag[zigzag.length - 1]]);
  // 2,000 separate pieces of two points each: there is no point to drop.
  const scattered = Array.from({ length: 2000 }, (_, i) => line(i * 3, i * 3 + 1));
  assert.equal(linkText(scattered), null);
});
