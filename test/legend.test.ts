import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SCALES, difficulty, legend } from '../web/src/difficulty.ts';

// The legend must not lie: the first grade it prints under each colour gets that colour on the map.
test('legend: every printed grade falls in the step it is printed under', () => {
  for (const scale of SCALES) {
    scale.steps.forEach((printed, i) => {
      const grade = printed.replace('≤ ', '').split(' ')[0];
      assert.equal(difficulty(scale.acts[0], grade), i + 1, `${scale.name} ${grade}`);
    });
  }
});

test('legend: one row per grading scale of the activities shown', () => {
  const html = legend(['skitouring', 'mountain_climbing', 'snow_ice_mixed']);
  assert.ok(html.includes('<b>Ski</b>') && html.includes('<b>Alpine</b>'));
  assert.equal(html.match(/<b>Alpine<\/b>/g)?.length, 1);
  assert.ok(!html.includes('<b>Hiking</b>'));
  assert.ok(legend().includes('Not graded'));
});

test('legend: a chip per step, pressed only for the steps the map keeps', () => {
  const html = legend([], new Set([2]));
  assert.equal(html.match(/data-diff=/g)?.length, 5);
  assert.equal(html.match(/aria-pressed="true"/g)?.length, 1);
  assert.match(html, /data-diff="2" aria-pressed="true"[^>]*>.*?Moderate/);
});
