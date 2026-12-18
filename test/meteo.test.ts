import test from 'node:test';
import assert from 'node:assert/strict';
import { around, summitAndValley } from '../web/src/meteo.ts';
import { haversine } from '../web/src/geo.ts';
import type { LngLat } from '../web/src/geo.ts';

test('the ground read around the centre stays within 3 km of it', () => {
  const centre: LngLat = [6.865, 45.832];
  const points = around(centre);
  assert.ok(points.length > 400);
  for (const p of points) assert.ok(haversine(centre, p) <= 3010);
  assert.ok(
    points.some((p) => haversine(centre, p) > 2800),
    'and reaches its edge',
  );
});

test('the summit is the highest ground read and the valley the lowest; unread ground is left out', () => {
  const ground = [
    { at: [0, 0] as LngLat, e: 1040 },
    { at: [1, 0] as LngLat, e: NaN },
    { at: [2, 0] as LngLat, e: 4805 },
    { at: [3, 0] as LngLat, e: 2300 },
  ];
  const picked = summitAndValley(ground);
  assert.equal(picked?.summit.e, 4805);
  assert.equal(picked?.valley.e, 1040);
  assert.equal(summitAndValley([{ at: [0, 0], e: NaN }]), null);
});
