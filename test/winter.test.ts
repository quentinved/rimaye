import test from 'node:test';
import assert from 'node:assert/strict';
import { firstPass, readPass, snowline } from '../web/src/winter.ts';
import type { Pass } from '../web/src/winter.ts';

// A pass's picture, one pixel per elevation: red, green, infrared and opacity, as the satellite site sends them.
const SNOW = [0, 204, 25, 255];
const GROUND = [0, 25, 64, 255];
const CLOUD = [0, 230, 115, 255];
const OUTSIDE = [0, 0, 0, 0];
const picture = (pixels: number[][]): Uint8ClampedArray => new Uint8ClampedArray(pixels.flat());
const slope = Array.from({ length: 21 }, (_, i) => 1000 + i * 100); // 1 000 to 3 000 m

test('the snowline parts the snow above from the bare ground below', () => {
  const ground = slope.map((e) => ({ e, snow: e >= 1800 ? 1 : 0 }));
  assert.equal(snowline(ground), 1750);
});

test('a patch of snow low down or of bare rock high up does not move the snowline', () => {
  const ground = slope.map((e) => ({ e, snow: e === 1200 || (e >= 1800 && e !== 2600) ? 1 : 0 }));
  assert.equal(snowline(ground), 1750);
});

test('no snow, no snowline', () => {
  assert.equal(snowline(slope.map((e) => ({ e, snow: 0 }))), null);
  assert.equal(snowline([]), null);
});

test('a pass reads how much of the area it reached and saw through cloud, and its snowline', () => {
  const pixels = slope.map((e) => (e >= 2000 ? SNOW : GROUND));
  const clear = readPass(picture(pixels), slope);
  assert.deepEqual(clear, { coverage: 1, clear: 1, snowline: 1950 });

  // Cloud over the high half and nothing beyond the pass on two pixels: the clear low half still reads.
  const cloudy = readPass(picture(pixels.map((p, i) => (i < 2 ? OUTSIDE : i >= 15 ? CLOUD : p))), slope);
  assert.equal(cloudy.coverage, 19 / 21);
  assert.equal(cloudy.clear, 13 / 19);
  assert.equal(cloudy.snowline, 1950);
});

test('Best of winter opens on the clearest pass, Latest on the newest that is mostly clear', () => {
  const pass = (date: string, clear: number): Pass => ({ date, coverage: 1, clear, snowline: 1500 });
  const ranked = [pass('2026-02-03', 0.98), pass('2026-03-10', 0.85), pass('2026-03-20', 0.6)];
  assert.equal(firstPass(ranked, 'peak')?.date, '2026-02-03');
  assert.equal(firstPass(ranked, 'latest')?.date, '2026-03-10');
  assert.equal(firstPass([pass('2026-03-20', 0.6)], 'latest')?.date, '2026-03-20');
  assert.equal(firstPass([], 'peak'), null);
});
