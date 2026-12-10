import test from 'node:test';
import assert from 'node:assert/strict';
import { difficulty, gradeNames, paintPitches, pitchStep } from '../web/src/difficulty.ts';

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

test('a pitch takes the step of its grade, read on the scale it is written in', () => {
  const steps = (activity: string, grades: string[]): number[] => grades.map((g) => pitchStep(activity, g));
  assert.deepEqual(steps('rock_climbing', ['4c', '5b', '6a+', '7a', 'A0', 'A2']), [1, 2, 3, 4, 1, 3]);
  assert.deepEqual(steps('snow_ice_mixed', ['M2/M3', 'M4', 'M6', 'M8', 'WI3', '4+', '5c']), [1, 2, 3, 4, 2, 3, 2]);
  assert.deepEqual(steps('rock_climbing', ['4', 'IV', '']), [1, 0, 0]);
});

test('a topo colours each graded pitch and leaves the others as they were', () => {
  const html = '<tr>\n<td>L1</td>\n<td>M5</td>\n<td>40&nbsp;m</td></tr><tr><td>L2</td><td>?</td></tr>';
  assert.equal(
    paintPitches(html, 'snow_ice_mixed'),
    '<tr data-d="2" style="--g:#2f6fec">\n<td>L1</td>\n<td>M5</td>\n<td>40&nbsp;m</td></tr><tr><td>L2</td><td>?</td></tr>',
  );
});
