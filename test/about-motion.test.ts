import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clockAt, heroCamera, thereAndBack } from '../web/src/about-motion.ts';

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

test('the hero camera lifts and pulls back as the hero scrolls away', () => {
  assert.deepEqual(heroCamera(0), { zoom: 11.8, pitch: 70 });
  assert.deepEqual(heroCamera(1), { zoom: 11, pitch: 52 });
  assert.deepEqual(heroCamera(2), heroCamera(1));
});
