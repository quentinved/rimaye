import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contourInterval, contourTile, halve, thin, traceContours, withoutCliffs } from '../web/src/contours.ts';

// A grid `side` wide whose height at a pixel centre is f(x, y), x and y counted from the tile's edge.
function grid(side: number, pad: number, f: (x: number, y: number) => number): Float32Array {
  const g = new Float32Array(side * side);
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) g[j * side + i] = f(i - pad + 0.5, j - pad + 0.5);
  return g;
}

test('contours_are_about_three_pixels_apart_on_a_45_degree_slope', () => {
  assert.deepEqual(contourInterval(14), { step: 10, index: 50 });
  assert.deepEqual(contourInterval(13), { step: 20, index: 100 });
  assert.deepEqual(contourInterval(9), { step: 200, index: 1000 });
});

test('a_cone_gives_closed_rings_at_the_right_radius', () => {
  const side = 68;
  const pad = 2;
  const dem = grid(side, pad, (x, y) => 1000 - 10 * Math.hypot(x - 32, y - 32));
  const lines = traceContours(dem, side, pad, 100);
  for (const level of [900, 800, 700]) {
    const runs = lines.get(level);
    assert.equal(runs?.length, 1, `one ring at ${level}`);
    const ring = runs[0]!;
    assert.deepEqual(ring.slice(0, 2), ring.slice(-2), 'the ring closes');
    const radius = (1000 - level) / 10;
    for (let k = 0; k < ring.length; k += 2)
      assert.ok(Math.abs(Math.hypot(ring[k]! - 32, ring[k + 1]! - 32) - radius) < 0.4);
  }
});

test('a_plane_gives_one_straight_line_per_height_across_the_whole_tile', () => {
  const side = 36;
  const pad = 2;
  const lines = traceContours(
    grid(side, pad, (x) => 1000 + 10 * x),
    side,
    pad,
    50,
  );
  const run = lines.get(1100)?.[0];
  assert.ok(run);
  assert.equal(lines.get(1100)?.length, 1);
  assert.equal(run.length, 4, 'thinned to its two ends');
  const ys = [run[1]!, run[3]!].sort((a, b) => a - b);
  assert.ok(ys[0]! <= 0 && ys[1]! >= 32, 'it reaches past both edges, so tiles join');
  assert.ok(Math.abs(run[0]! - 10) < 1e-6 && Math.abs(run[2]! - 10) < 1e-6);
});

test('no_data_leaves_a_gap_instead_of_a_wrong_line', () => {
  const side = 20;
  const dem = grid(side, 2, (x) => (x > 8 && x < 10 ? NaN : 100 * x));
  const lines = traceContours(dem, side, 2, 100);
  assert.equal(lines.get(900), undefined, 'the crossing falls in the hole');
  assert.ok(lines.get(500));
});

test('contours_stop_at_the_foot_of_a_cliff', () => {
  const side = 40;
  // 10 m cells: a 30° slope, then a 70° wall from x = 20 on.
  const dem = grid(side, 2, (x) => (x < 20 ? x * 10 * Math.tan(Math.PI / 6) : 115 + (x - 20) * 10 * 2.75));
  const kept = withoutCliffs(dem, side, 10);
  assert.ok(Number.isFinite(kept[10 * side + 10]!), 'the slope stays');
  assert.ok(Number.isNaN(kept[10 * side + 30]!), 'the wall goes');
  const lines = traceContours(kept, side, 2, 50);
  assert.ok(lines.get(100), 'a line on the slope');
  assert.equal(lines.get(400), undefined, 'none on the wall');
});

test('a_halved_grid_traces_the_same_lines', () => {
  const side = 40;
  const pad = 4;
  const dem = grid(side, pad, (x, y) => 1000 + 10 * x + 4 * y);
  const half = halve(dem, side);
  assert.equal(half.length, 400);
  const full = traceContours(dem, side, pad, 50).get(1200)?.[0];
  const coarse = traceContours(half, side / 2, pad / 2, 50).get(1200)?.[0];
  assert.ok(full && coarse);
  // The same line, its points in half-size pixels: twice them lands on the full grid's line, 10x + 4y = 200.
  for (let k = 0; k < coarse.length; k += 2) assert.ok(Math.abs(20 * coarse[k]! + 8 * coarse[k + 1]! - 200) < 1e-3);
  assert.ok(Math.abs(10 * full[0]! + 4 * full[1]! - 200) < 1e-3);
});

test('thinning_drops_points_on_a_straight_line_and_keeps_corners', () => {
  assert.deepEqual(thin([0, 0, 1, 0, 2, 0, 3, 0]), [0, 0, 3, 0]);
  assert.deepEqual(thin([0, 0, 1, 0, 2, 0, 2, 1, 2, 2]), [0, 0, 2, 0, 2, 2]);
});

// Just enough of a vector tile reader to check what contourTile wrote.
function read(bytes: Uint8Array): { name: string; keys: string[]; values: number[]; features: number[][][] } {
  let at = 0;
  const varint = (): number => {
    let v = 0;
    let mul = 1;
    for (;;) {
      const b = bytes[at++]!;
      v += (b & 127) * mul;
      if (b < 128) return v;
      mul *= 128;
    }
  };
  const unzig = (v: number): number => (v % 2 ? -(v + 1) / 2 : v / 2);
  const fields = (end: number, on: (key: number, start: number, len: number) => void): void => {
    while (at < end) {
      const key = varint();
      if ((key & 7) === 2) {
        const len = varint();
        const start = at;
        on(key >> 3, start, len);
        at = start + len;
      } else on(key >> 3, varint(), 0);
    }
  };
  const out = { name: '', keys: [] as string[], values: [] as number[], features: [] as number[][][] };
  fields(bytes.length, (f, start, len) => {
    assert.equal(f, 3, 'a layer');
    fields(start + len, (lf, ls, ll) => {
      const text = (): string => new TextDecoder().decode(bytes.subarray(ls, ls + ll));
      if (lf === 1) out.name = text();
      if (lf === 3) out.keys.push(text());
      if (lf === 4)
        fields(ls + ll, (vf, v) => {
          out.values.push(vf === 6 ? unzig(v) : v);
        });
      if (lf === 2) {
        const feature: number[][] = [];
        fields(ls + ll, (ff, fs, fl) => {
          if (ff === 2 || ff === 4) {
            const list: number[] = [];
            while (at < fs + fl) list.push(varint());
            feature[ff] = list;
          }
        });
        out.features.push(feature);
      }
    });
  });
  return out;
}

test('a_contour_tile_names_its_heights_and_marks_the_index_ones', () => {
  const lines = new Map([
    [1100, [[0, 0, 512, 256]]],
    [1110, [[0, 10, 256, 10, 256, 20]]],
  ]);
  const tile = read(contourTile(lines, 512, 50));
  assert.equal(tile.name, 'contours');
  assert.deepEqual(tile.keys, ['ele', 'idx']);
  assert.deepEqual(tile.values, [0, 1, 1100, 1110]);
  const [first, second] = tile.features;
  assert.deepEqual(first?.[2], [0, 2, 1, 1], '1100 m is an index line');
  assert.deepEqual(second?.[2], [0, 3, 1, 0]);
  // MoveTo (0, 0), then LineTo one point (4096, 2048): zigzag doubles positive steps.
  assert.deepEqual(first?.[4], [9, 0, 0, 10, 8192, 4096]);
  assert.equal(second?.[4]?.[3], 2 | (2 << 3), 'two points after the first');
});
