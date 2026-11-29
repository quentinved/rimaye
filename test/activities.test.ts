import { test } from 'node:test';
import assert from 'node:assert/strict';
import { climbingOnly, ticked } from '../web/src/activities.ts';
import type { Chip } from '../web/src/activities.ts';

const ALL: Chip = { id: 'all', label: 'All', acts: ['hiking', 'rock_climbing', 'via_ferrata'] };
const CHIPS: [Chip, ...Chip[]] = [
  ALL,
  { id: 'hiking', label: 'Hiking', acts: ['hiking'], uses: ['trails'] },
  { id: 'rock', label: 'Climbing', acts: ['rock_climbing'], uses: ['climb'] },
  { id: 'ferrata', label: 'Via ferrata', acts: ['via_ferrata'] },
];

test('nothing ticked, or everything, is All', () => {
  assert.equal(ticked(CHIPS, null), ALL);
  assert.equal(ticked(CHIPS, []), ALL);
  assert.equal(ticked(CHIPS, ['hiking', 'rock', 'ferrata']), ALL);
  assert.equal(ticked(CHIPS, ['gone']), ALL); // an id kept from an older version
});

test('one ticked activity is its own chip', () => {
  assert.equal(ticked(CHIPS, ['rock']), CHIPS[2]);
});

test('several ticked activities join their acts under one chip', () => {
  assert.deepEqual(ticked(CHIPS, ['ferrata', 'hiking']), {
    id: 'mix',
    label: 'Hiking, Via ferrata',
    acts: ['hiking', 'via_ferrata'],
  });
});

test('climbing only is false as soon as a walking activity is in', () => {
  assert.equal(climbingOnly(['rock_climbing', 'snow_ice_mixed']), true);
  assert.equal(climbingOnly(['rock_climbing', 'hiking']), false);
  assert.equal(climbingOnly([]), false);
});
