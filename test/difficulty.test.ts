import test from 'node:test';
import assert from 'node:assert/strict';
import { difficulty, gradeNames, paintPitches, pitchRank } from '../web/src/difficulty.ts';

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

test('pitches sort by grade, read on the scale each is written in', () => {
  const sorted = (activity: string, grades: string[]): string[] =>
    [...grades].sort((a, b) => pitchRank(activity, a) - pitchRank(activity, b));
  assert.deepEqual(sorted('rock_climbing', ['6a+', '5b', '6a', '4c', '7a', '5c+']), [
    '4c',
    '5b',
    '5c+',
    '6a',
    '6a+',
    '7a',
  ]);
  assert.deepEqual(sorted('snow_ice_mixed', ['M4', 'M2/M3', 'WI4', 'M6']), ['M2/M3', 'M4', 'WI4', 'M6']);
  assert.equal(pitchRank('snow_ice_mixed', 'M2/M3'), pitchRank('snow_ice_mixed', 'M3'));
  assert.deepEqual(
    ['IV', '', '?'].map((g) => pitchRank('rock_climbing', g)),
    [0, 0, 0],
  );
});

test('a topo colours its pitches against each other: the crux red, the easiest green', () => {
  const row = (n: number, grade: string): string => `<tr><td>L${n}</td><td>${grade}</td></tr>`;
  const colours = (grades: string[]): (string | undefined)[] =>
    [
      ...paintPitches(grades.map((g, i) => row(i + 1, g)).join(''), 'snow_ice_mixed').matchAll(/<tr( data-d="\d")?/g),
    ].map((m) => m[1]?.slice(9, 10));
  assert.deepEqual(colours(['M2', 'M3', 'M3', '?']), ['1', '3', '3', undefined]); // an M3 can be the crux
  assert.deepEqual(colours(['M3', 'M5', 'M7']), ['1', '2', '3']);
  assert.deepEqual(colours(['M4']), ['3']);
});
