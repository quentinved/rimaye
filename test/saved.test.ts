import test from 'node:test';
import assert from 'node:assert/strict';
import { isSaved, sortedPages, toggled, withPage, withoutPage } from '../web/src/saved.ts';
import type { SavedPage } from '../web/src/saved.ts';

const page = (source: string, kind: string, id: number, saved = 1): SavedPage => ({
  source,
  kind,
  id,
  title: `${source} ${kind} ${id}`,
  saved,
});

test('saving a page puts it first, and saving it again keeps one copy', () => {
  const list = withPage([page('c2c', 'route', 1)], page('c2c', 'outing', 2));
  assert.deepEqual(
    list.map((p) => p.id),
    [2, 1],
  );
  const again = withPage(list, page('c2c', 'route', 1, 5));
  assert.deepEqual(
    again.map((p) => [p.id, p.saved]),
    [
      [1, 5],
      [2, 1],
    ],
  );
});

test('a page is told apart by its source, its kind and its id', () => {
  const list = [page('c2c', 'route', 7)];
  assert.ok(isSaved(list, { source: 'c2c', kind: 'route', id: 7 }));
  assert.ok(!isSaved(list, { source: 'skitour', kind: 'route', id: 7 }));
  assert.ok(!isSaved(list, { source: 'c2c', kind: 'outing', id: 7 }));
  assert.ok(!isSaved(list, { source: 'c2c', kind: 'place', id: 7 }));
});

test('the Save button saves a page, and pressed again lets it go', () => {
  const on = toggled([], page('c2c', 'place', 3));
  assert.equal(on.length, 1);
  assert.deepEqual(toggled(on, page('c2c', 'place', 3, 9)), []);
});

test('removing a page leaves the others in their order', () => {
  const list = [page('c2c', 'route', 1), page('skitour', 'route', 1), page('c2c', 'outing', 4)];
  assert.deepEqual(
    withoutPage(list, { source: 'c2c', kind: 'route', id: 1 }).map((p) => `${p.source}/${p.id}`),
    ['skitour/1', 'c2c/4'],
  );
});

test('sorted by conditions, the best looking day comes first and pages with nothing known last', () => {
  const list = [page('c2c', 'route', 1), page('c2c', 'place', 2), page('c2c', 'outing', 3), page('c2c', 'route', 4)];
  const scores = new Map([
    ['c2c/route/1', -2],
    ['c2c/place/2', 3],
    ['c2c/route/4', 1],
  ]);
  assert.deepEqual(
    sortedPages(list, scores, true).map((p) => p.id),
    [2, 4, 1, 3],
  );
  assert.deepEqual(
    sortedPages(list, scores, false).map((p) => p.id),
    [1, 2, 3, 4],
  );
});
