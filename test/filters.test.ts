import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cragQuery, describe, docQuery, NO_FILTERS, scaleOf } from '../web/src/filters.ts';
import type { DocFilters } from '../web/src/filters.ts';
import type { Chip } from '../web/src/activities.ts';

const ALL: Chip = { id: 'all', label: 'All', acts: ['skitouring', 'snowshoeing'] };
const SKI: Chip = { id: 'ski', label: 'Ski de rando', acts: ['skitouring'] };

test('every source chosen is no source filter', () => {
  assert.equal(
    docQuery(
      {
        ...NO_FILTERS,
        src: ['c2c', 'skitour', 'swisstopo', 'skitourenguru', 'geotrek', 'schweizmobil', 'osm', 'rimaye'],
      },
      undefined,
    ).src,
    '',
  );
  assert.equal(docQuery({ ...NO_FILTERS, src: ['c2c', 'skitour'] }, undefined).src, 'c2c,skitour');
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
    'Ski de rando · ↑ 500 m+ · jusqu’à 2.3 · orientation N, NE · avec une ligne à suivre',
  );
  assert.equal(describe(ALL, { ...NO_FILTERS, line: false }, undefined), 'sans ligne');
  assert.equal(describe(ALL, NO_FILTERS, undefined), '');
});

test('a grade kept from another activity is not said', () => {
  assert.equal(describe(ALL, { ...NO_FILTERS, ski_max: '2.3' }, undefined), '');
});

const CLIMB: Chip = { id: 'rock', label: 'Escalade', acts: ['rock_climbing'] };

test('the crags are asked with the aspect, altitude and grade of the itineraries, and only the filters set', () => {
  const f: DocFilters = {
    ...NO_FILTERS,
    asp: ['S', 'SE'],
    emax: 1500,
    rock_max: '6a',
    styles: ['single'],
    walk: 20,
    kids: true,
  };
  assert.deepEqual(cragQuery(f, scaleOf('rock')), {
    asp: 'S,SE',
    emin: null,
    emax: 1500,
    rock_max: '6a',
    styles: 'single',
    walk: 20,
    month: null,
    topo: null,
    kids: true,
    rain: null,
  });
  assert.equal(cragQuery(f, scaleOf('ski')).rock_max, null);
});

test('the crag filters are said only while climbing', () => {
  const f: DocFilters = { ...NO_FILTERS, styles: ['single', 'bloc'], walk: 10, month: 'jul', rain: true };
  assert.equal(
    describe(CLIMB, f, scaleOf('rock')),
    'Escalade · Couenne ou Bloc · ≤ 10 min de marche · bon en juillet · abrité de la pluie',
  );
  assert.equal(describe(SKI, f, scaleOf('ski')), 'Ski de rando');
});
