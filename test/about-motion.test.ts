import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clockAt, countUp, thereAndBack, track } from '../web/src/about-motion.ts';

test('a film played there and back reaches its last hour half way, and its first again at the end', () => {
  assert.equal(thereAndBack(0), 0);
  assert.equal(thereAndBack(0.25), 0.5);
  assert.equal(thereAndBack(0.5), 1);
  assert.equal(thereAndBack(1), 0);
});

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
