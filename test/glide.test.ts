import test from 'node:test';
import assert from 'node:assert/strict';
import { facingOf, glide, sectorList, withTakeoffs } from '../web/src/glide.ts';
import type { WalkProperties } from '../web/src/hikefly.ts';

const walk = (id: number, lon: number, lat: number): WalkProperties => ({
  source: 'c2c',
  id,
  name: `walk ${id}`,
  lon,
  lat,
  up: 900,
  top: 1500,
  grade: null,
  areas: null,
  flights: 3,
  takeoff: 'Planfait',
  takeoff_alt: 1500,
  landing_alt: 600,
  has_line: true,
  sheet: false,
});

test('the glide to a landing is its distance over the height lost', () => {
  const g = glide({ lon: 6.0, lat: 45.0, elevation: 1500 }, { lon: 6.0, lat: 45.0324, elevation: 600 });
  assert.equal(Math.round(g.metres / 100), 36);
  assert.equal(g.drop, 900);
  assert.equal(g.ratio, 4);
});

test('a landing whose height is not known, or above the take-off, gives no glide', () => {
  assert.equal(glide({ lon: 6, lat: 45, elevation: 1500 }, { lon: 6.01, lat: 45 }).ratio, null);
  assert.equal(glide({ lon: 6, lat: 45, elevation: 1500 }, { lon: 6.01, lat: 45, elevation: 1600 }).ratio, null);
});

test('a take-off faces the way the winds it takes blow from', () => {
  assert.equal(facingOf(['SW', 'W', 'NW']), 270);
  assert.equal(facingOf(['N']), 0);
  assert.equal(facingOf(['N', 'S']), null);
  assert.equal(facingOf(undefined), null);
});

test('sectors read as a sentence', () => {
  assert.equal(sectorList(['SW', 'W', 'NW']), 'SW, W and NW');
  assert.equal(sectorList(['S']), 'S');
});

test('every walk with a line gets a point at its take-off, and one drawn as a point keeps only that', () => {
  const fc = withTakeoffs({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        id: 1,
        geometry: {
          type: 'LineString',
          coordinates: [
            [6.0, 45.0],
            [6.0, 45.01],
          ],
        },
        properties: walk(1, 6.0, 45.01),
      },
      { type: 'Feature', id: 2, geometry: { type: 'Point', coordinates: [7, 45] }, properties: walk(2, 7, 45) },
    ],
  });
  assert.equal(fc.features.length, 3);
  assert.deepEqual(fc.features[2]?.geometry, { type: 'Point', coordinates: [6.0, 45.01] });
  assert.equal(fc.features[2]?.properties.id, 1);
});
