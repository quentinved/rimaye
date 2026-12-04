import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bearing, destination, haversine } from '../web/src/geo.ts';
import type { LngLat } from '../web/src/geo.ts';

const near = (a: number, b: number, tol: number): void => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);

test('a bearing counts clockwise from true north', () => {
  near(bearing([7, 46], [7, 46.1]), 0, 1e-9);
  near(bearing([7, 46], [7.1, 46]), 90, 0.05);
  near(bearing([7, 46], [7, 45.9]), 180, 1e-9);
  near(bearing([7, 46], [6.9, 46]), 270, 0.05);
});

test('from Chamonix to the top of Mont Blanc and back', () => {
  const chamonix: LngLat = [6.8696, 45.9237];
  const top: LngLat = [6.865175, 45.832622];
  const out = bearing(chamonix, top);
  near(out, 182, 0.5);
  // The way back is the other way round, give or take the convergence of meridians: nothing over 10 km.
  near(bearing(top, chamonix), (out + 180) % 360, 0.01);
});

test('a point placed by bearing and distance is that far, on that bearing', () => {
  const from: LngLat = [6.87, 45.92];
  for (const [b, m] of [
    [127, 850],
    [0, 25000],
    [315, 3200],
  ] as const) {
    const to = destination(from, b, m);
    near(haversine(from, to), m, 0.01);
    near(bearing(from, to), b, 0.01);
  }
  assert.deepEqual(
    destination([179.99, 0], 90, 10000).map((v) => Math.round(v * 100) / 100),
    [-179.92, 0],
  );
});
