import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SCALES, difficulty, legend } from '../web/src/difficulty.ts';
import { press } from '../web/src/controls.ts';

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

test('legend: a chip per step, all lit until some are kept, then only those', () => {
  assert.equal(legend().match(/aria-pressed="true"/g)?.length, 5);
  const html = legend([], new Set([2]));
  assert.equal(html.match(/data-diff=/g)?.length, 5);
  assert.equal(html.match(/aria-pressed="true"/g)?.length, 1);
  assert.match(html, /data-diff="2" aria-pressed="true"[^>]*>.*?Moyen/);
});

test('legend: the first press keeps one alone, the last one kept or all of them brings everything back', () => {
  const all = new Set<number>();
  assert.deepEqual([...press(all, 2, 5)], [2]);
  assert.deepEqual([...press(new Set([2]), 3, 5)], [2, 3]);
  assert.deepEqual([...press(new Set([2, 3]), 2, 5)], [3]);
  assert.equal(press(new Set([3]), 3, 5).size, 0);
  assert.equal(press(new Set([0, 1, 2, 3]), 4, 5).size, 0);
});
