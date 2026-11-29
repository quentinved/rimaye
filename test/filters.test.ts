import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describe, docQuery, NO_FILTERS, scaleOf } from '../web/src/filters.ts';
import type { DocFilters } from '../web/src/filters.ts';
import type { Chip } from '../web/src/activities.ts';

const ALL: Chip = { id: 'all', label: 'All', acts: ['skitouring', 'snowshoeing'] };
const SKI: Chip = { id: 'ski', label: 'Ski touring', acts: ['skitouring'] };

test('every source chosen is no source filter', () => {
  assert.equal(docQuery({ ...NO_FILTERS, src: ['c2c', 'skitour'] }, undefined).src, '');
  assert.equal(docQuery({ ...NO_FILTERS, src: ['skitour'] }, undefined).src, 'skitour');
  assert.equal(docQuery({ ...NO_FILTERS, asp: ['N', 'NE'] }, undefined).asp, 'N,NE');
});

test('only the grade of the scale in use goes to the api', () => {
  const f: DocFilters = { ...NO_FILTERS, ski_max: '2.3', hike_max: 'T4' };
  const ski = docQuery(f, scaleOf('ski'));
  assert.equal(ski.ski_max, '2.3');
  assert.equal('hike_max' in ski, false);
  assert.equal('ski_max' in docQuery(f, undefined), false);
});

test('only some activities have a grade scale', () => {
  assert.equal(scaleOf('rock')?.param, 'rock_max');
  assert.equal(scaleOf('snowshoe'), undefined);
  assert.equal(scaleOf('mix'), undefined);
});

test('the filters read as words, the activity first', () => {
  const f: DocFilters = { ...NO_FILTERS, dmin: 500, ski_max: '2.3', asp: ['N', 'NE'], line: true };
  assert.equal(
    describe(SKI, f, scaleOf('ski')),
    'Ski touring · ↑ 500 m+ · up to 2.3 · facing N, NE · with a line to follow',
  );
  assert.equal(describe(ALL, { ...NO_FILTERS, line: false }, undefined), 'without a line');
  assert.equal(describe(ALL, NO_FILTERS, undefined), '');
});

test('a grade kept from another activity is not said', () => {
  assert.equal(describe(ALL, { ...NO_FILTERS, ski_max: '2.3' }, undefined), '');
});
