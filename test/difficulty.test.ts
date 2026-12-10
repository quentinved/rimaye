import test from 'node:test';
import assert from 'node:assert/strict';
import { difficulty, gradeNames } from '../web/src/difficulty.ts';

test('difficulty: one scale of four steps for every activity', () => {
  const cases: [activity: string | undefined, grade: string | null, want: number][] = [
    ['skitouring', '1.2', 1],
    ['skitouring', '2.3 · PD+', 2],
    ['skitouring', '3.1', 3],
    ['skitouring', '5.4 · TD', 4],
    ['skitouring', 'PD+', 2], // no ski grade: the alpine one
    ['hiking', 'T1', 1],
    ['hiking', 'T3', 3],
    ['hiking', 'T6', 4],
    ['snowshoeing', 'R2', 2],
    ['via_ferrata', 'K5', 4],
    ['mountain_biking', 'V3', 3],
    ['mountain_climbing', 'F+', 1],
    ['mountain_climbing', 'AD-', 3],
    ['mountain_climbing', 'D', 4],
    ['snow_ice_mixed', 'TD+', 4],
    ['mountain_climbing', 'ED4', 4],
    ['rock_climbing', '4c', 1],
    ['rock_climbing', '5c+', 2],
    ['rock_climbing', '6a', 3],
    ['rock_climbing', '7b+', 4],
    ['ice_climbing', '2', 1],
    ['ice_climbing', '3+', 2],
    ['ice_climbing', '5', 4],
    ['hiking', null, 0],
    ['hiking', '', 0],
    [undefined, '?', 0],
  ];
  for (const [activity, grade, want] of cases) assert.equal(difficulty(activity, grade), want, `${activity} ${grade}`);
});

test('gradeNames: every grade with what it measures, no two named alike', () => {
  assert.deepEqual(
    gradeNames({ ski_exposition: 'E1', ski_rating: '2.3', public_transportation_rating: 'good service' }),
    [
      ['Ski (technique)', '2.3'],
      ['Exposition ski', 'E1'],
    ],
  );
  assert.deepEqual(gradeNames(null), []);
});
