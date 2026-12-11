import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clockAt, countUp, layers, track } from '../web/src/about-motion.ts';

test('the sun film clock reads its first and last hours at the ends', () => {
  assert.equal(clockAt(-0.2, '06:30', '11:00'), '06:30');
  assert.equal(clockAt(1.3, '06:30', '11:00'), '11:00');
  assert.equal(clockAt(0.5, '06:30', '11:00'), '08:45');
});

test('the fly-over opens as its track rises, then shows its three beats in turn while pinned', () => {
  assert.deepEqual(track(900, 2000, 900), { open: 0, beat: 0 });
  assert.deepEqual(track(180, 2000, 900), { open: 1, beat: 0 });
  assert.equal(track(-600, 2000, 900).beat, 1);
  assert.equal(track(-1100, 2000, 900).beat, 2);
  assert.equal(track(-5000, 2000, 900).beat, 2);
});

test('a number counts up from nothing and lands on itself', () => {
  assert.equal(countUp(0, 12345), 0);
  assert.equal(countUp(1, 12345), 12345);
  assert.equal(countUp(2, 12345), 12345);
  assert.ok(countUp(0.5, 100) > 50);
});

test('the hero shows its film and words first, then wipes in each skin in turn', () => {
  // A 4000 px track on a 1000 px screen: 3000 px of scroll for the film and four skins, 600 px each.
  assert.deepEqual(layers(0, 4000, 1000, 4), { wiped: [0, 0, 0, 0], shown: 0, gone: 0 });
  assert.equal(layers(-600, 4000, 1000, 4).gone, 1);
  assert.deepEqual(layers(-900, 4000, 1000, 4).wiped, [0.5, 0, 0, 0]);
  assert.equal(layers(-900, 4000, 1000, 4).shown, 1);
  assert.deepEqual(layers(-3000, 4000, 1000, 4), { wiped: [1, 1, 1, 1], shown: 4, gone: 1 });
  assert.deepEqual(layers(500, 4000, 1000, 4).wiped, [0, 0, 0, 0]);
});
