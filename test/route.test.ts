import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addStop,
  bend,
  fixedRoute,
  followLine,
  followAgain,
  leaveLine,
  linkText,
  offPathLength,
  pieces,
  reorder,
  reversed,
  routeParts,
  stretch,
} from '../web/src/route.ts';
import type { Followed, Route } from '../web/src/route.ts';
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

const BERARD: Followed = { source: 'c2c', id: 42, title: 'Le Buet : Par le vallon de Bérard', color: '#4f8cff' };
// A point a little north of p(i): `m` metres off the line.
const off = (i: number, m: number): LngLat => [(600 + i) / 100, 45 + m / 111_195];

test('a documented line is cut between the points nearest the two ends, the way the trip goes', () => {
  assert.deepEqual(stretch([line(0, 3), line(3, 8)], off(2, 30), off(6, 30)), line(2, 6));
  assert.deepEqual(stretch([line(0, 8)], p(6), p(2)), line(2, 6).reverse());
  assert.deepEqual(stretch([line(0, 8)], null, p(5)), line(0, 5));
  assert.deepEqual(stretch([line(0, 8)], p(5), null), line(5, 8));
});

test('a loop back to its car park is taken up the way it was drawn, not down its return', () => {
  const loop = [...line(0, 5), ...line(0, 4).reverse()];
  assert.deepEqual(stretch([loop], p(0), p(5)), line(0, 5));
});

test('a trip on a documented line keeps the line, joins a near end straight and leaves a far one to Versant', () => {
  const near = followLine(
    line(1, 5),
    BERARD,
    { at: off(1, 40), name: 'Le Buet (lieu-dit)' },
    { at: p(5), name: 'Le Buet' },
  );
  assert.deepEqual(near.draw, []);
  assert.deepEqual(near.route.waypoints, [off(1, 40), p(5)]);
  assert.deepEqual(near.route.names, ['Le Buet (lieu-dit)', 'Le Buet']);
  assert.deepEqual(near.route.segments, [{ coords: [off(1, 40), ...line(1, 5)], fixed: true, line: BERARD }]);

  const short = followLine(line(1, 5), BERARD, null, { at: p(7), name: 'Le Buet' });
  assert.deepEqual(short.draw, [1]);
  assert.deepEqual(short.route.waypoints, [p(1), p(5), p(7)]);
  assert.deepEqual(short.route.names, [null, null, 'Le Buet']);
  assert.deepEqual(short.route.segments[1], { coords: [p(5), p(7)], fixed: false });
});

test('leaving a documented line hands Versant the rest of the way, and following it again brings it back', () => {
  const { route: r } = followLine(line(1, 5), BERARD, { at: p(1), name: 'Car park' }, { at: p(7), name: 'Top' });
  bend(r, 0, p(3)); // the person leaves the line at p(3)
  assert.deepEqual(r.waypoints, [p(1), p(3), p(5), p(7)]);
  assert.equal(leaveLine(r, 1), 1);
  assert.deepEqual(r.waypoints, [p(1), p(3), p(7)]);
  assert.deepEqual(r.segments[1], {
    coords: [p(3), p(7)],
    fixed: false,
    gap: false,
    was: { coords: line(3, 5), line: BERARD },
  });
  assert.deepEqual(followAgain(r, 1), [2]);
  assert.deepEqual(r.waypoints, [p(1), p(3), p(5), p(7)]);
  assert.deepEqual(r.segments[1], { coords: line(3, 5), fixed: true, line: BERARD });
  assert.equal(leaveLine(r, 2), null); // Versant's own leg has no line to leave
});

test('a point given a name is kept when the line beside it is left', () => {
  const { route: r } = followLine(line(1, 5), BERARD, { at: p(1), name: 'Car park' }, { at: p(7), name: 'Top' });
  r.names[1] = 'Col';
  assert.equal(leaveLine(r, 0), 0);
  assert.deepEqual(r.waypoints, [p(1), p(5), p(7)]);
});

test('moving a stop keeps every leg whose ends still meet, turned round if need be, and redraws the others', () => {
  const r = route();
  assert.deepEqual(reorder(r, 3, 1), [0, 1]);
  assert.deepEqual(r.waypoints, [p(0), p(9), p(3), p(5)]);
  assert.deepEqual(r.names, ['Start', null, null, 'Hut']);
  assert.deepEqual(r.segments[2]?.coords, line(3, 5));
  assert.deepEqual(r.segments[0], { coords: [p(0), p(9)], fixed: false });

  const swap = route();
  assert.deepEqual(reorder(swap, 2, 1), [0, 2]);
  assert.deepEqual(swap.segments[1]?.coords, line(3, 5).reverse());
  assert.deepEqual(reorder(route(), 1, 1), []);
});

test('a stop goes on the leg that passes nearest it, which Versant draws again through it', () => {
  const { route: r } = followLine(line(1, 5), BERARD, { at: p(1), name: 'Car park' }, { at: p(9), name: 'Top' });
  assert.deepEqual(addStop(r, off(3, 200), 'Hut'), [0, 1]);
  assert.deepEqual(r.names, ['Car park', 'Hut', null, 'Top']);
  assert.deepEqual(r.segments[0]?.was, { coords: line(1, 5), line: BERARD });
  assert.equal(r.segments.length, 3);
});

test('a stop is not put on a line from a file, which Versant would draw again and lose', () => {
  const r = fixedRoute([line(1, 5)]);
  assert.deepEqual(addStop(r, off(3, 200), 'Hut'), []);
  assert.deepEqual(r, fixedRoute([line(1, 5)]));
  const mixed = route();
  assert.deepEqual(addStop(mixed, off(8, 50), 'Hut'), []);
  assert.deepEqual(addStop(mixed, off(1, 50), 'Col'), [0, 1]);
});
