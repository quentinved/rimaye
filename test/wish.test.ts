import test from 'node:test';
import assert from 'node:assert/strict';
import { fits, hardestWithin, readWish, waysUp } from '../web/src/wish.ts';
import type { Checked, Limits } from '../web/src/wish.ts';

test('a small ski tour of no more than 1000 m+ is read as typed, typos and all', () => {
  assert.deepEqual(readWish('ok i m loogin for a small ski touring no more than 1000 m+ ect ect'), {
    chip: 'ski',
    season: 'winter',
    dmax: 1000,
  });
});

test('french wishes read the same way, with the place as typed', () => {
  assert.deepEqual(readWish("rando à ski facile moins de 1000 m autour d'Annecy"), {
    chip: 'ski',
    season: 'winter',
    dmax: 1000,
    level: 1,
    near: 'Annecy',
  });
  assert.deepEqual(readWish('une sortie en raquettes pas trop difficile près de La Clusaz'), {
    chip: 'snowshoe',
    season: 'winter',
    level: 2,
    near: 'La Clusaz',
  });
});

test('ascent is read in the ways people write it', () => {
  const ascent = (text: string): [number | undefined, number | undefined] => {
    const w = readWish(`ski tour ${text}`);
    return [w?.dmin, w?.dmax];
  };
  assert.deepEqual(ascent('under 1000m'), [undefined, 1000]);
  assert.deepEqual(ascent('max 1 200 m'), [undefined, 1200]);
  assert.deepEqual(ascent('1000 m d+ max'), [undefined, 1000]);
  assert.deepEqual(ascent('d+ < 800'), [undefined, 800]);
  assert.deepEqual(ascent('1,5k vertical'), [undefined, 1500]);
  assert.deepEqual(ascent('at least 1500 m'), [1500, undefined]);
  assert.deepEqual(ascent('between 600 and 1000 m'), [600, 1000]);
  assert.deepEqual(ascent('600-1000 m'), [600, 1000]);
  assert.deepEqual(ascent('around 1000 m'), [800, 1200]);
  assert.deepEqual(ascent('800m+'), [undefined, 800]);
});

test('small and big stand for an ascent only when no number is given', () => {
  assert.equal(readWish('a short hike')?.dmax, 800);
  assert.equal(readWish('big ski day')?.dmin, 1200);
  assert.equal(readWish('small ski tour under 1200 m')?.dmax, 1200);
});

test('aspects, a line to follow, and where to look', () => {
  assert.deepEqual(readWish('north facing ski tour with gpx')?.asp, ['N']);
  assert.deepEqual(readWish('ski face nord ou nord-est')?.asp, ['N', 'NE']);
  assert.equal(readWish('ski tour with a track')?.line, true);
  assert.equal(readWish('easy hike near me')?.nearMe, true);
  assert.equal(readWish('ski tour in the Aravis under 1000m')?.near, 'Aravis');
  assert.equal(readWish('easy hike around Chamonix please')?.near, 'Chamonix');
  assert.equal(readWish('ski de rando près de la Grande Casse')?.near, 'la Grande Casse');
});

test('an activity alone is a wish, a name is not', () => {
  assert.deepEqual(readWish('ski touring'), { chip: 'ski', season: 'winter' });
  assert.deepEqual(readWish('via ferrata'), { chip: 'ferrata', season: 'summer' });
  for (const name of [
    'Mont Blanc',
    'Pointe Percée',
    'Pointe Percée face W',
    'Face nord',
    'Couloir E',
    'Dent du Villard ski',
    'Tour Ronde',
    'Col de la Raquette',
    'Mer de Glace',
    'matterhorn',
    '45.9, 6.87',
  ])
    assert.equal(readWish(name), null, name);
});

const SKI = ['1.1', '1.2', '1.3', '2.1', '2.2', '2.3', '3.1', '3.2', '3.3', '4.1', '4.2'];
const doc = (over: Partial<Checked>): Checked => ({
  source: 'c2c',
  activities: ['skitouring'],
  height_diff_up: 900,
  elevation_max: 2400,
  orientations: ['N'],
  grade: '2.2 · PD',
  has_line: true,
  ...over,
});
const none: Limits = { dmin: null, dmax: null, emin: null, emax: null, asp: [], src: [], line: null, grade: null };

test('an itinerary fits the filters as the server would keep it', () => {
  assert.ok(fits(doc({}), none));
  assert.ok(fits(doc({}), { ...none, dmax: 1000 }));
  assert.ok(!fits(doc({ height_diff_up: 1100 }), { ...none, dmax: 1000 }));
  assert.ok(!fits(doc({ height_diff_up: null }), { ...none, dmax: 1000 }), 'no ascent given is out');
  assert.ok(!fits(doc({}), { ...none, asp: ['S', 'SW'] }));
  assert.ok(!fits(doc({ has_line: false }), { ...none, line: true }));
  assert.ok(!fits(doc({ source: 'skitour' }), { ...none, src: ['c2c'] }));
  const upTo = (max: string): Limits => ({ ...none, grade: { max, values: SKI, acts: ['skitouring'] } });
  assert.ok(fits(doc({}), upTo('2.3')));
  assert.ok(!fits(doc({ grade: '4.2 · AD' }), upTo('2.3')));
  assert.ok(!fits(doc({ grade: 'PD+' }), upTo('2.3')), 'no ski grade is out');
  assert.ok(fits(doc({ activities: ['hiking'], grade: 'T5' }), upTo('2.3')), 'another scale is not judged');
});

test('an easy or moderate wish becomes the hardest grade of that step', () => {
  assert.equal(hardestWithin(SKI, 'skitouring', 1), '1.3');
  assert.equal(hardestWithin(SKI, 'skitouring', 2), '2.3');
  assert.equal(hardestWithin(['T1', 'T2', 'T3', 'T4'], 'hiking', 2), 'T2');
});

test('ways up read within the filters first, then easiest, then shortest', () => {
  const ways = [
    doc({ grade: '4.2', height_diff_up: 1500 }),
    doc({ grade: '2.1', height_diff_up: 1200 }),
    doc({ grade: null, height_diff_up: 300 }),
    doc({ grade: '2.3', height_diff_up: 700 }),
    doc({ grade: '1.2', height_diff_up: 1300 }),
  ];
  const order = waysUp(ways, (d) => (d.height_diff_up ?? 0) <= 1300).map((d) => `${d.grade}/${d.height_diff_up}`);
  assert.deepEqual(order, ['1.2/1300', '2.3/700', '2.1/1200', 'null/300', '4.2/1500']);
});
