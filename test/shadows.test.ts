import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rayHeights, sample, shadowRGBA } from '../web/src/shadows.ts';

const side = 30;
// Flat ground with a wall 100 m high across columns 15 and 16: cells 10 m apart.
const wall = (): Float32Array => {
  const g = new Float32Array(side * side);
  for (let j = 0; j < side; j++) g[j * side + 15] = g[j * side + 16] = 100;
  return g;
};
const shaded = (ray: Float32Array, dem: Float32Array, i: number, j: number): boolean =>
  ray[j * side + i]! > dem[j * side + i]! + 1e-3;

test('a_wall_casts_its_height_over_the_tangent_of_the_sun', () => {
  const dem = wall();
  // Sun in the east, 45° up: 100 m of wall, a shadow 100 m long to the west, ten cells.
  const ray = rayHeights(dem, side, 10, 90, 45);
  for (let i = 6; i < 15; i++) assert.ok(shaded(ray, dem, i, 12), `column ${i} in shadow`);
  assert.ok(!shaded(ray, dem, 5, 12), 'column 5, ten cells away, in sun');
  assert.ok(!shaded(ray, dem, 20, 12), 'the sunny side');
  // A lower sun, a longer shadow.
  assert.ok(shaded(rayHeights(dem, side, 10, 90, 30), dem, 1, 12));
});

test('a_slanting_sun_throws_the_shadow_along_its_own_line', () => {
  const dem = new Float32Array(side * side);
  dem[20 * side + 20] = 100; // a needle
  // Sun in the south-east, 45° up: the shadow runs north-west, a diagonal step of 14 m per cell.
  const ray = rayHeights(dem, side, 10, 135, 45);
  assert.ok(shaded(ray, dem, 15, 15), 'five cells up the diagonal, 71 m away');
  assert.ok(!shaded(ray, dem, 12, 12), 'eight cells, 113 m away: past the shadow');
  assert.ok(!shaded(ray, dem, 15, 20), 'off its line');
});

test('mountains_beyond_the_grid_shade_it_through_the_entry_ray', () => {
  const flat = new Float32Array(side * side);
  const ray = rayHeights(flat, side, 10, 90, 45, () => 50);
  assert.ok(shaded(ray, flat, side - 1, 3), 'the edge facing the sun');
  assert.ok(shaded(ray, flat, side - 5, 3), '40 m in, the ray is still 10 m up');
  assert.ok(!shaded(ray, flat, side - 6, 3), '50 m in, it reaches the ground');
  assert.ok(!shaded(rayHeights(flat, side, 10, 90, 45), flat, side - 1, 3), 'without, the rim is in sun');
});

test('no_data_lets_the_ray_through', () => {
  const dem = wall();
  for (let j = 0; j < side; j++) dem[j * side + 10] = NaN;
  const ray = rayHeights(dem, side, 10, 90, 45);
  assert.ok(ray[12 * side + 8]! > 0, 'the shadow carries on past the hole');
});

test('sampling_reads_between_cell_centres', () => {
  const g = Float32Array.from([0, 10, 20, 30]);
  assert.equal(sample(g, 2, 0.5, 0.5), 0);
  assert.equal(sample(g, 2, 1, 0.5), 5);
  assert.equal(sample(g, 2, 1, 1), 15);
  assert.equal(sample(g, 2, -3, 9), 20, 'clamped to the rim');
});

test('shadow_is_drawn_on_ground_the_sun_would_light_and_eased_on_faces_turned_away', () => {
  const dem = wall();
  const ray = rayHeights(dem, side, 10, 90, 45);
  const pad = 1;
  const size = side - 2;
  const rgba = shadowRGBA(dem, ray, size, pad, 10, 90, 45);
  const alpha = (i: number, j: number): number => rgba[((j - pad) * size + i - pad) * 4 + 3]!;
  assert.ok(alpha(10, 12) > 200, 'flat ground in the shadow: dark');
  assert.equal(alpha(20, 12), 0, 'in sun: clear');
  assert.equal(alpha(16, 12), 0, 'the wall top itself: clear');
});
