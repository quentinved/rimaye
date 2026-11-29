import test from 'node:test';
import assert from 'node:assert/strict';
import { crag, foldCrags, gradeRank, withoutCragRoutes } from '../web/src/crags.ts';
import type { MapCragFeature, MapDocFeature, MapDocProperties } from '../web/src/types.ts';

const route = (id: number, title: string, grade: string | null, activity = 'rock_climbing'): MapDocProperties => ({
  source: 'c2c',
  kind: 'route',
  id,
  title,
  activity,
  grade,
  date: null,
  condition: null,
  rank: id,
  line: false,
  own: false,
  up: null,
  top: null,
  asp: null,
  author: null,
});
const at = (lon: number, lat: number, p: MapDocProperties): MapDocFeature => ({
  type: 'Feature',
  id: p.id,
  geometry: { type: 'Point', coordinates: [lon, lat] },
  properties: p,
});

test('grades rank in the order climbers read them, not as text', () => {
  const order = [
    '2',
    '3c',
    '4c',
    '5a',
    '5a+',
    '5b',
    '5c+',
    '6a',
    '9c',
    'F',
    'PD-',
    'PD',
    'PD+',
    'AD',
    'D',
    'TD',
    'ED',
    'ED4',
  ];
  const ranks = order.map(gradeRank);
  assert.deepEqual(
    [...ranks].sort((a, b) => a - b),
    ranks,
  );
  assert.ok(Number.isNaN(gradeRank('T3')) && Number.isNaN(gradeRank(null)));
});

test('a crag says how many routes, their grades on each scale, and its name', () => {
  const c = crag([
    route(1, 'Gaillands : Fissure', '6a'),
    route(2, 'Gaillands : Dalle', '4c'),
    route(3, 'Gaillands : Toit', '7b'),
    route(4, 'Gaillands : Arête', 'AD', 'mountain_climbing'),
    route(5, 'Gaillands : Projet', null),
  ]);
  assert.deepEqual(c, { n: 5, grades: '4c–7b · AD', diff: 3, title: 'Gaillands' });
});

test('climbing routes on one spot fold into one marker, the rest pass through', () => {
  const lines: MapDocFeature = {
    ...at(6.9, 45.9, route(9, 'Ridge', 'D', 'mountain_climbing')),
    geometry: {
      type: 'LineString',
      coordinates: [
        [6.9, 45.9],
        [6.91, 45.91],
      ],
    },
  };
  const { features, routes } = foldCrags([
    at(6.87, 45.92, route(1, 'Crag : A', '7a')),
    at(6.87, 45.92, route(2, 'Crag : B', '5c')),
    at(6.8, 45.8, route(3, 'Alone', '6b')),
    at(6.7, 45.7, route(4, 'A hike', 'T2', 'hiking')),
    lines,
  ]);
  assert.equal(features.length, 4);
  const spot = features.find((f) => f.properties.n === 2);
  assert.ok(spot && spot.id !== 1 && spot.id !== 2);
  assert.deepEqual(
    routes.get(spot.id)?.map((r) => r.grade),
    ['5c', '7a'],
  );
  assert.equal(features.find((f) => f.id === 3)?.properties.n, 1);
  assert.equal(features.find((f) => f.id === 4)?.properties.n, undefined);
  assert.ok(features.includes(lines));
});

test('a crag of the mountain index stands for the climbing routes on its point, not for those beside it', () => {
  const crag: MapCragFeature = {
    type: 'Feature',
    id: 5_000_102_379,
    geometry: { type: 'Point', coordinates: [6.62, 46.02] },
    properties: {
      source: 'c2c',
      kind: 'crag',
      id: 102379,
      title: 'Mortenaz',
      activity: 'rock_climbing',
      grade: '6b+',
      rank: 3,
      n: 39,
      grades: '4c–8a',
    },
  };
  const kept = withoutCragRoutes(
    [
      at(6.62, 46.02, route(1, 'Mortenaz : Dalle', '5c')),
      at(6.62, 46.02, route(2, 'Mortenaz : access', 'T2', 'hiking')),
      at(6.63, 46.02, route(3, 'Mortenaz : Pilier', '6a')),
    ],
    [crag],
  );
  assert.deepEqual(
    kept.map((f) => f.id),
    [2, 3],
  );
});
