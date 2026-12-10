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
  assert.ok(html.includes('<b>Ski</b>') && html.includes('<b>Alpinisme</b>'));
  assert.equal(html.match(/<b>Alpinisme<\/b>/g)?.length, 1);
  assert.ok(!html.includes('<b>Rando</b>'));
  assert.ok(legend().includes('Non coté'));
});
