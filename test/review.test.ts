import test from 'node:test';
import assert from 'node:assert/strict';
import { fate, pick, tally } from '../web/src/review.ts';
import type { Review, ReviewCrag } from '../web/src/review.ts';

const crag = (id: number, name: string, over: Partial<ReviewCrag> = {}): ReviewCrag => ({
  id,
  name,
  area: 'France',
  url: `https://climbingaway.fr/site/${id}`,
  read: true,
  routes: 50,
  grade_min: '5a',
  grade_max: '7b',
  twin: null,
  ...over,
});

const twin = (fills: boolean): ReviewCrag['twin'] => ({
  id: 9,
  name: 'Saint-Ange',
  metres: 40,
  alike: 0.8,
  routes: null,
  grade_min: null,
  grade_max: null,
  fills,
});

const crags = [
  crag(1, 'Céüse'),
  crag(2, 'La Mottaz', { read: false, routes: null, grade_min: null, grade_max: null }),
  crag(3, 'Saint Ange', { twin: twin(true) }),
  crag(4, 'Falaise de Saint-Ange', { area: 'Isère', twin: twin(false) }),
];

test('a crag without a twin is new, a twin that fills a gap filled, any other twin merged', () => {
  assert.deepEqual(
    crags.map((c) => fate(c)),
    ['new', 'new', 'filled', 'merged'],
  );
});

test('each tab counts its crags, the unread ones among the new, and what the list left out', () => {
  const review: Review = {
    index: { listed: 6, left_out: [{ id: 7, name: 'Garth', why: 'same spot as Garth' }] },
    indexed_at: null,
    crags,
  };
  assert.deepEqual(tally(review), { new: 2, filled: 1, merged: 1, unread: 1, left: 1 });
});

test('the search finds a crag by its name, its country or its Camptocamp twin, accents aside', () => {
  assert.deepEqual(
    pick(crags, 'new', 'ceuse').map((c) => c.id),
    [1],
  );
  assert.deepEqual(
    pick(crags, 'merged', 'isere').map((c) => c.id),
    [4],
  );
  assert.deepEqual(
    pick(crags, 'filled', 'saint-ange').map((c) => c.id),
    [3],
  );
  assert.deepEqual(
    pick(crags, 'unread', '').map((c) => c.id),
    [2],
  );
});
