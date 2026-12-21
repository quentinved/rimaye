import test from 'node:test';
import assert from 'node:assert/strict';
import { gridPicture, gridPoints, modelGrid, smoothAt } from '../web/src/model-grid.ts';
import { changeLabel, freezingBand, snowColour, snowSums } from '../web/src/snow.ts';

test('the fresh-snow grid snaps to whole steps, covers the view and fits ten a side', () => {
  // About what a laptop shows at zoom 12: 0.4° by 0.15°.
  const g = modelGrid([6.75, 45.85, 7.15, 46]);
  assert.ok(g);
  assert.equal(g.step, 0.05);
  assert.ok(g.west <= 6.75 && g.south <= 45.85, 'from the west and south edges');
  assert.ok(g.west + (g.cols - 1) * g.step >= 7.15 && g.south + (g.rows - 1) * g.step >= 46, 'to the east and north');
  assert.ok(g.cols <= 10 && g.rows <= 10);
  // A view a step to the east shares its nodes: only the new column is asked for.
  const moved = modelGrid([6.8, 45.85, 7.2, 46]);
  assert.ok(moved);
  const key = ([lon, lat]: [number, number]): string => `${lon.toFixed(3)},${lat.toFixed(3)}`;
  const before = new Set(gridPoints(g).map(key));
  const fresh = gridPoints(moved).filter((p) => !before.has(key(p)));
  assert.equal(fresh.length, moved.rows);
});

test('a wider view takes a coarser grid, a continent none', () => {
  assert.equal(modelGrid([5, 45, 8, 47])?.step, 0.4);
  assert.equal(modelGrid([-20, 30, 40, 70]), null);
});

test('the snow of the last 72 hours and of the next 72 are summed on each side of now', () => {
  const now = Date.UTC(2026, 11, 18, 12);
  const t = (h: number): number => now / 1000 + h * 3600;
  const times = [t(-80), t(-71), t(-1), t(0), t(1), t(72), t(73)];
  const snow = [50, 2, 3, 4, 5, 6, 70];
  assert.deepEqual(snowSums(times, snow, now), { past: 9, next: 11 });
  assert.deepEqual(snowSums([t(-2), t(2)], [null, null], now), { past: 0, next: 0 });
});

test('the smoothing goes through every node, keeps a ramp straight and never dips below zero', () => {
  const ramp = [0, 10, 20, 30, 0, 10, 20, 30]; // 4 × 2
  assert.equal(smoothAt(ramp, 4, 2, 2, 1), 20);
  assert.ok(Math.abs(smoothAt(ramp, 4, 2, 1.5, 0.5) - 15) < 1e-9);
  const spike = [0, 0, 0, 0, 0, 0, 0, 0, 0, 40, 0, 0, 0, 0, 0, 0]; // 4 × 4
  for (let x = 0; x <= 3; x += 0.25) assert.ok(smoothAt(spike, 4, 4, x, 1.5) >= 0);
  assert.equal(smoothAt([-8, -8, -8, -8], 2, 2, 0.5, 0.5, -60), -8, 'unless told what the floor is');
});

test('the colour scale starts at a centimetre and holds past 80', () => {
  assert.deepEqual(snowColour(0.5), [0, 0, 0, 0]);
  assert.ok(snowColour(1)[3] > 0);
  assert.deepEqual(snowColour(80), snowColour(200));
  // Between two steps, the colour lies between theirs.
  const [r5] = snowColour(5);
  const [r10] = snowColour(10);
  const [r7] = snowColour(7.5);
  assert.ok(r7 < r5 && r7 > r10);
});

test('the picture is a cell wide per step, north at the top', () => {
  // 3 × 2 nodes: snow in the north row only.
  const { width, height, rgba } = gridPicture([0, 0, 0, 30, 30, 30], 3, 2, 4, snowColour);
  assert.deepEqual([width, height], [8, 4]);
  assert.ok(rgba[3]! > rgba[(3 * width + 0) * 4 + 3]!, 'more snow, more opaque, at the top');
});

test('the freezing level now, and its range over the next 24 hours, to 50 m', () => {
  const at = (h: number): number => h * 3600e3;
  const hours = [
    { at: at(0), zero: 2710 },
    { at: at(6), zero: 2380 },
    { at: at(12), zero: null },
    { at: at(18), zero: 3120 },
    { at: at(30), zero: 1200 },
  ];
  assert.deepEqual(freezingBand(hours), { now: 2700, low: 2400, high: 3100 });
  assert.equal(freezingBand([{ at: 0, zero: null }]), null);
  assert.equal(freezingBand([]), null);
});

test('a change of depth reads +12 or −3, nothing under a centimetre', () => {
  assert.equal(changeLabel(12.4), '+12');
  assert.equal(changeLabel(-3.2), '−3');
  assert.equal(changeLabel(0.4), '');
  assert.equal(changeLabel(null), '');
});
