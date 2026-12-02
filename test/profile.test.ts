// profile.ts draws with MapLibre, a global of the page: its declaration comes along for the types.
/// <reference path="../web/src/globals.d.ts" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { legFigures, lineAnalysis } from '../web/src/profile.ts';
import type { ProfileSample } from '../web/src/geo.ts';

const sample = (d: number, e: number, part: number): ProfileSample => ({ d, e, slope: 10, part, lng: 6.9, lat: 45.9 });

test('a part the terrain model has no height for leaves the lowest and highest points to the parts it has', () => {
  const samples = [sample(0, 1800, 0), sample(100, 1900, 0), sample(200, NaN, 1), sample(300, NaN, 1)];
  const r = lineAnalysis(samples, 300, 'hike');
  assert.ok(r);
  assert.deepEqual([r.stats.min, r.stats.max, r.stats.gain], [1800, 1900, 100]);
  assert.equal(r.samples.length, 2);
});

test('a line with no height anywhere has no stats, rather than a lowest point at 0 m', () => {
  assert.equal(lineAnalysis([sample(0, NaN, 0), sample(100, NaN, 0)], 100, 'hike'), null);
});

test('each leg counts the climb along its own stretch of the line', () => {
  const samples = [sample(0, 1000, 0), sample(500, 1200, 0), sample(1000, 1300, 0), sample(1500, 1250, 0)];
  const [drawnUp, walkedOn] = legFigures(samples, [500, 1000], 'hike');
  assert.deepEqual([drawnUp?.gain, drawnUp?.loss], [200, 0]);
  assert.deepEqual([walkedOn?.gain, walkedOn?.loss, walkedOn?.distance], [100, 50, 1000]);
  assert.ok((walkedOn?.hours ?? 0) > 0);
});
