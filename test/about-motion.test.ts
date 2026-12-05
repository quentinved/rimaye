import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clockAt, heroCamera, scrubProgress } from '../web/src/about-motion.ts';

test('a pinned film has not started before its block reaches the top', () => {
  assert.equal(scrubProgress(300, 3000, 800), 0);
});

test('a pinned film is half way when half its scroll is done', () => {
  assert.equal(scrubProgress(-1100, 3000, 800), 0.5);
});

test('a pinned film stays on its last frame once scrolled past', () => {
  assert.equal(scrubProgress(-5000, 3000, 800), 1);
});

test('the sun film clock reads its first and last hours at the ends', () => {
  assert.equal(clockAt(-0.2, '06:30', '11:00'), '06:30');
  assert.equal(clockAt(1.3, '06:30', '11:00'), '11:00');
  assert.equal(clockAt(0.5, '06:30', '11:00'), '08:45');
});

test('the hero camera lifts and pulls back as the hero scrolls away', () => {
  assert.deepEqual(heroCamera(0), { zoom: 11.8, pitch: 70 });
  assert.deepEqual(heroCamera(1), { zoom: 11, pitch: 52 });
  assert.deepEqual(heroCamera(2), heroCamera(1));
});
