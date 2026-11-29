import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterTiles } from '../web/src/terrain-filter.ts';

test('no aspect ticked and open altitudes keep every aspect and altitude', () => {
  // The tiles the style starts with (map.ts).
  assert.equal(filterTiles([30, 45], [null, null], []), 'filter://{z}/{x}/{y}/30/45/255/-500/9000');
});

test('each aspect ticked is its bit in the mask, in the order of ASPECTS', () => {
  assert.equal(filterTiles([null, null], [1000, 2500], ['N', 'E']), 'filter://{z}/{x}/{y}/0/90/5/1000/2500');
  assert.equal(filterTiles([null, 40], [null, null], ['NW']), 'filter://{z}/{x}/{y}/0/40/128/-500/9000');
});
