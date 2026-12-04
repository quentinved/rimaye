import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from '../web/src/panel.ts';

// A phone's sheet: folded to its tabs, half the screen, its tallest (pixels shown).
const STOPS = [104, 332, 604];

test('a sheet let go without a flick rests at the stop nearest the finger', () => {
  assert.equal(settle(STOPS, 120, 0), 0);
  assert.equal(settle(STOPS, 300, 0), 1);
  assert.equal(settle(STOPS, 500, 0), 2);
});

test('a flick carries the sheet on to the next stop', () => {
  assert.equal(settle(STOPS, 360, 1200), 2); // up from just over half
  assert.equal(settle(STOPS, 310, -1200), 0); // down from just under half
});

test('a flick never carries the sheet more than one stop past the one nearest the finger', () => {
  assert.equal(settle(STOPS, 110, 9000), 1);
  assert.equal(settle(STOPS, 600, -9000), 1);
});

test('a slow drift is not a flick', () => {
  assert.equal(settle(STOPS, 340, 100), 1);
});
