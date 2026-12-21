import test from 'node:test';
import assert from 'node:assert/strict';
import { READINGS, readingPad, readingRGBA } from '../web/src/readings.ts';
import type { Reading } from '../web/src/readings.ts';

const SIZE = 16;
const CELL = 10;
/** The colour and opacity a reading gives the middle of ground of this shape (metres east and south of it). */
function middle(id: Reading['id'], height: (x: number, y: number) => number): number[] {
  const pad = readingPad(id, CELL);
  const side = SIZE + 2 * pad;
  const at = (i: number): number => (i - pad - SIZE / 2) * CELL;
  const ground = Float32Array.from({ length: side * side }, (_, i) => height(at(i % side), at(Math.floor(i / side))));
  const px = readingRGBA(id, ground, SIZE, CELL, pad);
  assert.equal(px.length, SIZE * SIZE * 4);
  return [...px.slice((SIZE * (SIZE / 2) + SIZE / 2) * 4).slice(0, 4)];
}
const rgb = (id: Reading['id'], label: string): number[] => [
  ...(READINGS.find((r) => r.id === id)?.classes.find((c) => c.label === label)?.rgb ?? []),
];

test('a slope takes the colour of the side it faces, and flat ground none', () => {
  // Ground that rises to the south faces north.
  assert.deepEqual(middle('aspect', (_, y) => y).slice(0, 3), rgb('aspect', 'N'));
  assert.deepEqual(middle('aspect', (x) => x).slice(0, 3), rgb('aspect', 'O'));
  assert.equal(middle('aspect', () => 1000)[3], 0);
});

test('altitude changes colour every 500 m, and its last colour holds above', () => {
  assert.deepEqual(middle('altitude', () => 1499).slice(0, 3), rgb('altitude', '1000 m'));
  assert.deepEqual(middle('altitude', () => 1500).slice(0, 3), rgb('altitude', '1500 m'));
  assert.deepEqual(middle('altitude', () => 8800).slice(0, 3), rgb('altitude', '4500 m'));
  assert.equal(middle('altitude', () => NaN)[3], 0, 'no ground known, no colour');
});

test('flat ground is under 5°, nearly flat under 10°, and a slope is neither', () => {
  const tilt = (deg: number): number[] => middle('flat', (x) => x * Math.tan((deg * Math.PI) / 180));
  assert.deepEqual(tilt(2).slice(0, 3), rgb('flat', 'moins de 5°'));
  assert.deepEqual(tilt(7).slice(0, 3), rgb('flat', '5 à 10°'));
  assert.equal(tilt(20)[3], 0);
});

test('hollows and humps, valleys and ridges take their own colour, an even slope none', () => {
  for (const [id, low, high] of [
    ['shape', 'Creux', 'Bosse'],
    ['position', 'Vallon', 'Crête'],
  ] as const) {
    assert.deepEqual(middle(id, (x) => Math.abs(x)).slice(0, 3), rgb(id, low));
    assert.deepEqual(middle(id, (x) => -Math.abs(x)).slice(0, 3), rgb(id, high));
    assert.equal(middle(id, (x) => x)[3], 0);
  }
});

test('an even slope is not rough, however steep; blocks are', () => {
  assert.equal(middle('rough', (x) => 2 * x)[3], 0);
  assert.ok(middle('rough', (x, y) => ((x / CELL + y / CELL) % 2 ? 8 : 0))[3]! > 200);
});
