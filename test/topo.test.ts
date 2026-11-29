import test from 'node:test';
import assert from 'node:assert/strict';
import { fit, commonsPhotos, hit } from '../web/src/topo.ts';
import type { Mark } from '../web/src/topo.ts';
import type { CommonsAnswer } from '../web/src/sites/commons.ts';

test('fit shrinks the longest side, never enlarges', () => {
  assert.deepEqual(fit(4000, 3000, 1280), [1280, 960]);
  assert.deepEqual(fit(3000, 4000, 1280), [960, 1280]);
  assert.deepEqual(fit(800, 600, 1280), [800, 600]);
});

test('Commons photos: search order, credit as plain text, pages without a picture dropped', () => {
  type Pages = NonNullable<NonNullable<CommonsAnswer['query']>['pages']>;
  const info = (artist: string, licence: string): Pages[string]['imageinfo'] => [
    {
      thumburl: 'https://thumb/x.jpg',
      extmetadata: { Artist: { value: artist }, LicenseShortName: { value: licence } },
    },
  ];
  const photos = commonsPhotos({
    query: {
      pages: {
        9: { title: 'File:Second.JPG', index: 2, imageinfo: info('Anna &amp; Bob', 'CC0') },
        3: {
          title: 'File:Aiguille Verte.jpg',
          index: 1,
          imageinfo: info('<a href="//x" onclick="evil()">Jacek</a>', 'CC BY-SA 4.0'),
        },
        5: { title: 'File:No picture.jpg', index: 3 },
      },
    },
  });
  assert.deepEqual(
    photos.map((p) => p.name),
    ['Aiguille Verte', 'Second'],
  );
  assert.equal(photos[0]?.credit, 'Jacek · CC BY-SA 4.0 · Wikimedia Commons');
  assert.equal(photos[1]?.credit, 'Anna & Bob · CC0 · Wikimedia Commons');
  assert.deepEqual(commonsPhotos({}), []);
});

test('eraser: a mark is hit near it, not far from it', () => {
  const [w, h] = [1280, 960];
  const line: Mark = {
    color: '#fff',
    dashed: false,
    pts: [
      [0.1, 0.1],
      [0.5, 0.5],
      [0.9, 0.5],
    ],
  };
  assert.ok(hit(line, [0.3, 0.31], w, h), 'on the middle of a segment');
  assert.ok(hit(line, [0.9, 0.5], w, h), 'on its last point');
  assert.ok(!hit(line, [0.3, 0.6], w, h), 'well off the line');
  const belay: Mark = { color: '#fff', belay: 1, at: [0.5, 0.5] };
  assert.ok(hit(belay, [0.51, 0.51], w, h));
  assert.ok(!hit(belay, [0.6, 0.5], w, h));
  const text: Mark = { color: '#fff', text: 'Summit 4122 m', at: [0.5, 0.2] };
  assert.ok(hit(text, [0.56, 0.2], w, h), 'on a letter away from its centre');
  assert.ok(!hit(text, [0.5, 0.3], w, h), 'under the text');
});
