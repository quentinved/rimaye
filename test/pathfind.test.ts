import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moveCost, leastCostPath, rasteriseLines, simplifyPath, TERRAIN } from '../web/src/pathfind.ts';
import type { CostGrid } from '../web/src/pathfind.ts';

/** A grid these tests can also read back: its elevations and slopes as the arrays they were built in. */
interface TestGrid extends CostGrid {
  ele: Float32Array;
  slope: Float32Array;
}

// A w×h grid of 10 m cells from a height function, with the terrain slope of each cell.
function grid(w: number, h: number, height: (x: number, y: number) => number, cell = 10): TestGrid {
  const ele = new Float32Array(w * h);
  const slope = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) ele[y * w + x] = height(x, y);
  const at = (x: number, y: number): number =>
    ele[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))]!;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const gx = (at(x + 1, y) - at(x - 1, y)) / (2 * cell);
      const gy = (at(x, y + 1) - at(x, y - 1)) / (2 * cell);
      slope[y * w + x] = (Math.atan(Math.hypot(gx, gy)) * 180) / Math.PI;
    }
  }
  return { w, h, cell, ele, slope };
}
const steepest = (g: TestGrid, path: readonly number[]): number => Math.max(...path.map((i) => g.slope[i]!));
// The cells of a way the test expects to exist.
function way(path: number[] | null): number[] {
  assert.ok(path, 'no way found');
  return path;
}

test('skinning: 400 m/h up a gentle track, much more on a track too steep to hold', () => {
  // 100 m of track at 10°: 17.6 m up -> 0.9 * 100 + 9 * 17.6
  assert.ok(Math.abs(moveCost('skitour', 100, 17.6, 10) - 248.4) < 0.1);
  const gentle = moveCost('skitour', 100, 26.8, 15) / 26.8; // seconds per metre climbed at 15°
  const steep = moveCost('skitour', 100, 46.6, 15) / 46.6; // at 25°
  assert.ok(steep > 2 * gentle, 'climbing straight up 25° must cost far more per metre gained');
  assert.ok(
    moveCost('skitour', 100, -30, 20, { down: true }) < moveCost('skitour', 100, 30, 20),
    'skiing down is quick',
  );
});

test('terrain over the limit costs so much the line goes around it', () => {
  assert.equal(moveCost('skitour', 10, 0, 36, { limit: 35 }) / moveCost('skitour', 10, 0, 20, { limit: 35 }), 30);
  assert.ok(moveCost('skitour', 10, 0, 36, { limit: 40 }) < 2 * moveCost('skitour', 10, 0, 20, { limit: 40 }));
});

test('flat ground: straight to the point', () => {
  const g = grid(40, 40, () => 1000);
  const path = way(leastCostPath(g, 5 * 40 + 5, 5 * 40 + 34, 'hike'));
  assert.equal(path.length, 30);
  assert.ok(path.every((i) => ((i / 40) | 0) === 5));
});

test('a ski track zigzags up a 27° slope instead of climbing it straight', () => {
  // The slope rises along y at 27° (tan = 0.51), the same across x.
  const g = grid(80, 60, (_x, y) => 1000 + y * 10 * 0.51);
  const from = 2 * 80 + 40;
  const to = 57 * 80 + 40;
  const path = way(leastCostPath(g, from, to, 'skitour'));
  const xs = path.map((i) => i % 80);
  assert.ok(Math.max(...xs) - Math.min(...xs) > 12, 'the track must traverse to keep its angle');
  // Every move stays at a track angle well under the slope's own 27°.
  let worst = 0;
  let before: number | undefined;
  for (const cell of path) {
    if (before !== undefined) {
      const d = Math.hypot((cell % 80) - (before % 80), ((cell / 80) | 0) - ((before / 80) | 0)) * 10;
      worst = Math.max(worst, (Math.atan2(g.ele[cell]! - g.ele[before]!, d) * 180) / Math.PI);
    }
    before = cell;
  }
  assert.ok(worst < 22, `steepest move ${worst.toFixed(1)}°`);
});

test('the line goes around a face steeper than the limit, and over it when the limit allows', () => {
  // A 38° bump in the middle of a gentle slope, between the two points.
  const g = grid(60, 60, (x, y) => 1000 + y * 1.5 + 90 * Math.exp(-(((x - 30) / 7) ** 2 + ((y - 30) / 7) ** 2)));
  const from = 30 * 60 + 8;
  const to = 30 * 60 + 52;
  assert.ok(Math.max(...g.slope) > 35);
  const around = way(leastCostPath(g, from, to, 'skitour', { limit: 30 }));
  assert.ok(steepest(g, around) <= 30, `went over ${steepest(g, around).toFixed(0)}° with a 30° limit`);
  // Others having gone straight over it is no reason to: the limit wins over a known line.
  g.known = rasteriseLines(
    [
      [
        [8, 30],
        [52, 30],
      ],
    ],
    60,
    60,
  );
  const known = way(leastCostPath(g, from, to, 'skitour', { limit: 30 }));
  assert.ok(steepest(g, known) <= 30, `followed a known line over ${steepest(g, known).toFixed(0)}°`);
});

test('a known itinerary comes first: the line follows it the long way round', () => {
  const g = grid(60, 40, () => 1000);
  // One known line that detours through y = 35 between the two points (both on y = 10): 100 cells
  // along it, against 50 straight across. People went that way, so the line does too.
  g.known = rasteriseLines(
    [
      [
        [5, 10],
        [5, 35],
        [55, 35],
        [55, 10],
      ],
    ],
    60,
    40,
  );
  const path = way(leastCostPath(g, 10 * 60 + 5, 10 * 60 + 55, 'hike'));
  const along = path.filter((i) => g.known?.[i]).length;
  assert.ok(along > 0.9 * path.length, `only ${along} of ${path.length} cells on the known line`);
  // The same line one row away is joined.
  g.known = rasteriseLines(
    [
      [
        [5, 12],
        [55, 12],
      ],
      [
        [5, 12],
        [55, 12],
      ],
    ],
    60,
    40,
  );
  const on = way(leastCostPath(g, 10 * 60 + 5, 10 * 60 + 55, 'hike')).filter((i) => ((i / 60) | 0) === 12).length;
  assert.ok(on > 35, `only ${on} cells on the known line`);
});

test('rasteriseLines counts each line once per cell, with a margin', () => {
  const r = rasteriseLines(
    [
      [
        [1, 1],
        [4, 1],
      ],
      [
        [2, 0],
        [2, 3],
      ],
    ],
    6,
    5,
  );
  assert.equal(r[1 * 6 + 2], 2);
  assert.equal(r[1 * 6 + 1], 1);
  assert.equal(r[4 * 6 + 5], 0);
  assert.equal(
    rasteriseLines(
      [
        [
          [2, 2],
          [2, 2],
        ],
      ],
      6,
      5,
      1,
    ).reduce((a, b) => a + b, 0),
    9,
  );
});

test('simplifyPath keeps corners, drops what lies on the line', () => {
  assert.deepEqual(
    simplifyPath(
      [
        [0, 0],
        [1, 0],
        [2, 0],
        [2, 1],
        [2, 5],
      ],
      0.3,
    ),
    [
      [0, 0],
      [2, 0],
      [2, 5],
    ],
  );
});

test('no way from or to a cell without elevation', () => {
  const g = grid(10, 10, () => NaN);
  assert.equal(leastCostPath(g, 0, 99, 'hike'), null);
  assert.ok(TERRAIN.run === TERRAIN.hike);
});

test('the line keeps off cells beside a hole in the model, whose slope is unknown', () => {
  const g = grid(10, 10, () => 1000);
  // A wall of unknown slope down x = 5, open only in the last row.
  for (let y = 0; y < 9; y++) g.slope[y * 10 + 5] = NaN;
  const path = way(leastCostPath(g, 0, 9, 'hike'));
  assert.ok(path.every((i) => Number.isFinite(g.slope[i])));
  assert.ok(path.includes(9 * 10 + 5));
});
