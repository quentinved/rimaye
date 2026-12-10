import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeLine } from '../web/src/geo.ts';
import type { LngLat } from '../web/src/geo.ts';
import { ends, farthest, leaves, moved, pruned, totals, unlinked } from '../web/src/project.ts';
import type { Link, Stage } from '../web/src/project.ts';

// A climb from the valley floor east to a top and no further, and a round that comes back to where it began.
const CLIMB: LngLat[] = [
  [7.9, 46.1],
  [7.95, 46.12],
  [8.0, 46.13],
];
const ROUND: LngLat[] = [
  [7.7, 46.0],
  [7.75, 46.05],
  [7.72, 46.04],
  [7.7, 46.0],
];

const stage = (id: string, more: Partial<Stage> = {}): Stage => ({
  id,
  name: id,
  line: encodeLine([CLIMB]),
  gain: 1000,
  ...more,
});
const link = (to: string, more: Partial<Link> = {}): Link => ({
  mode: 'bike',
  to,
  through: false,
  line: encodeLine([[CLIMB[0]!, ROUND[0]!]]),
  distance: 30000,
  gain: 600,
  duration: 7200,
  ...more,
});

test('a line starts at its first point and stops at its last, across its parts', () => {
  assert.deepEqual(ends(encodeLine([CLIMB, ROUND])), { start: CLIMB[0], far: ROUND[3] });
  assert.equal(ends(encodeLine([[CLIMB[0]!]])), null);
  assert.equal(ends('not a line'), null);
});

test('the next stage is reached from the start of a climb, and from the far end of a traverse', () => {
  assert.deepEqual(leaves(stage('a')), CLIMB[0]);
  assert.deepEqual(leaves(stage('a', { through: true })), CLIMB[2]);
});

test('the number of a line sits where it gets farthest from its start', () => {
  assert.deepEqual(farthest(encodeLine([CLIMB])), CLIMB[2]);
  assert.deepEqual(farthest(encodeLine([ROUND])), ROUND[1]);
});

test('a stage moves one place, and stays where it is at either end of the list', () => {
  assert.deepEqual(moved(['a', 'b', 'c'], 2, 1), ['a', 'c', 'b']);
  assert.deepEqual(moved(['a', 'b', 'c'], 0, 1), ['b', 'a', 'c']);
  assert.deepEqual(moved(['a', 'b', 'c'], 0, -1), ['a', 'b', 'c']);
  assert.deepEqual(moved(['a', 'b', 'c'], 2, 3), ['a', 'b', 'c']);
});

test('a link is kept only while it joins the same two ends the same way', () => {
  const a = stage('a', { next: 'bike', link: link('b') });
  assert.equal(pruned([a, stage('b')])[0]?.link, a.link);
  assert.equal(pruned([a, stage('c'), stage('b')])[0]?.link, undefined, 'another stage comes next');
  assert.equal(pruned([a])[0]?.link, undefined, 'nothing comes next');
  assert.equal(pruned([{ ...a, next: 'foot' }, stage('b')])[0]?.link, undefined, 'another way of going');
  assert.equal(pruned([{ ...a, through: true }, stage('b')])[0]?.link, undefined, 'left from the other end');
});

test('a way is still to find where one was picked, a stage follows and no link is held', () => {
  const stages = [
    stage('a', { next: 'bike' }),
    stage('b'),
    stage('c', { next: 'drive', link: link('d', { mode: 'drive' }) }),
    stage('d', { next: 'foot' }),
  ];
  assert.deepEqual(unlinked(stages), [0]);
});

test('the ascent adds the lines and the ways by bike and on foot, and says how many lines gave none', () => {
  const sum = totals([
    stage('a', { next: 'bike', link: link('b') }),
    stage('b', { gain: null, next: 'drive', link: link('c', { mode: 'drive', gain: null, distance: 50000 }) }),
    stage('c', { gain: 1500, next: 'bike', link: link('d', { distance: 10000, duration: 1800 }) }),
    stage('d', { gain: 500 }),
  ]);
  assert.equal(sum.gain, 1000 + 600 + 1500 + 600 + 500);
  assert.equal(sum.silent, 1);
  assert.deepEqual(sum.links, {
    bike: { distance: 40000, duration: 9000 },
    drive: { distance: 50000, duration: 7200 },
  });
});
