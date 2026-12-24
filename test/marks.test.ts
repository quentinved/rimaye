import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cutTrace, moveMark, phase, suggestMarks, thinTrace } from '../web/src/marks.ts';
import type { TracePoint } from '../web/src/geo.ts';

type Leg = [minutes: number, speed: number, climb: number];
const M_PER_DEGREE = 111_195;

/** A day out drawn as legs: each goes north at `speed` metres a second and up at `climb`, a point every ten seconds. */
function day(...legs: Leg[]): TracePoint[] {
  const points: TracePoint[] = [[6.5, 45.9, 1000, 1_800_000_000]];
  for (const [minutes, speed, climb] of legs)
    for (let i = 0; i < minutes * 6; i++) {
      const [lon, lat, ele, time] = points.at(-1)!;
      points.push([lon, lat + (speed * 10) / M_PER_DEGREE, ele! + climb * 10, time! + 10]);
    }
  return points;
}

const TOUR: Leg[] = [
  [120, 0.8, 0.14],
  [20, 0, 0],
  [30, -3.2, -0.56],
];
const near = (a: number, b: number, by: number): void => assert.ok(Math.abs(a - b) <= by, `${a} is not near ${b}`);

test('a clean recording keeps its ends and finds its top', () => {
  const points = day(...TOUR);
  const marks = suggestMarks(points, 'skitouring')!;
  assert.deepEqual([marks.start, marks.end], [0, points.length - 1]);
  near(marks.top, 720, 8);
  near(marks.down, 840, 8);
});

test('the drive home and the evening there are left out', () => {
  const marks = suggestMarks(day(...TOUR, [8, 0, 0], [40, 15, -0.3], [90, 0.05, 0]), 'skitouring')!;
  near(marks.end, 1020, 3);
  near(marks.top, 720, 8);
});

test('the drive to the start is left out', () => {
  near(suggestMarks(day([30, 14, 0.2], [10, 0, 0], ...TOUR), 'hiking')!.start, 240, 3);
});

test('a fast run down is not a car', () => {
  const points = day([120, 0.8, 0.14], [8, -9, -2.1]);
  assert.equal(suggestMarks(points, 'skitouring')!.end, points.length - 1);
});

test('a line with no times or heights keeps its ends and its farthest point is the top', () => {
  const points = day(...TOUR).map(([lon, lat]): TracePoint => [lon, lat, null, null]);
  const marks = suggestMarks(points, 'hiking')!;
  assert.deepEqual([marks.start, marks.end], [0, points.length - 1]);
  assert.ok(marks.top > 700 && marks.down < 860);
  assert.equal(suggestMarks(points.slice(0, 1), 'hiking'), null);
});

test('the marks stay in order when one moves', () => {
  const points = day(...TOUR);
  const marks = { start: 0, top: 720, down: 840, end: 1020 };
  assert.deepEqual(moveMark(marks, 'top', 900, points), { start: 0, top: 900, down: 900, end: 1020 });
  assert.deepEqual(moveMark(marks, 'down', 100, points), { start: 0, top: 100, down: 100, end: 1020 });
  assert.equal(moveMark(marks, 'start', 5000, points).start, 1019);
  // An end before the top: the top is looked for again in what is left.
  const short = moveMark(marks, 'end', 300, points);
  assert.deepEqual([short.end, short.down], [300, 300]);
  assert.ok(short.top > 280);
});

test('a cut keeps the pauses of the recording', () => {
  const points = day(...TOUR);
  const recording = [points.slice(0, 400), points.slice(400, 900), points.slice(900)];
  const sizes = (start: number, end: number): number[] =>
    cutTrace(recording, { start, top: start, down: end, end }).map((s) => s.length);
  assert.deepEqual(sizes(390, 500), [10, 101]);
  assert.deepEqual(sizes(400, 899), [500]);
  assert.deepEqual(sizes(0, points.length - 1), [400, 500, 121]);
});

test('each phase says its climb, its distance and its time', () => {
  const points = day(...TOUR);
  const up = phase([points], 0, 720);
  near(up.gain, 1008, 5);
  near(up.distance, 5760, 10);
  assert.deepEqual([up.loss, up.time], [0, 7200]);
  assert.equal(phase([points], 720, 840).distance, 0);
  near(phase([points], 840, 1020).loss, 1008, 5);
  assert.equal(phase([points.map(([lon, lat]) => [lon, lat, null, null])], 0, 720).time, null);
});

test('a thinned trace keeps the ends of its segments', () => {
  const points = day(...TOUR);
  const [a, b] = thinTrace([points.slice(0, 500), points.slice(500)], 100);
  assert.ok(a!.length + b!.length <= 104);
  assert.deepEqual([a![0], a!.at(-1), b!.at(-1)], [points[0], points[499], points.at(-1)]);
  assert.deepEqual(thinTrace([points], 5000), [points]);
});
