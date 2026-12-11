import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_TERRAIN,
  areaKey,
  areaName,
  areaTiles,
  bboxIn,
  estimate,
  groundOf,
  keepable,
  keyOf,
  kmAcross,
  offlineAnswer,
  pyramid,
  terrainCount,
  tilesOver,
} from '../web/src/offline.ts';
import type { AreaPack, KeptPack, PackRoute } from '../web/src/offline.ts';
import type { Bounds } from '../web/src/sites/aerial.ts';

// About 10 km around Chamonix, in France and close to Switzerland.
const CHAMONIX: Bounds = [6.8, 45.88, 6.93, 45.97];

test('only the sites whose terms allow it are kept, as on the phone', () => {
  assert.ok(keepable('https://tiles.mapterhorn.com/12/2126/1459.webp'));
  assert.ok(keepable('https://data.geopf.fr/wmts?SERVICE=WMTS'));
  assert.ok(keepable('https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/15/1/2.jpeg'));
  assert.ok(keepable('https://tiles.openfreemap.org/planet/20261122_124456_pt/14/1/2.pbf'));
  assert.ok(!keepable('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/1/2/3'));
  assert.ok(!keepable('https://mapsneu.wien.gv.at/basemap/bmaporthofoto30cm/normal/google3857/1/2/3.jpeg'));
});

test('a names tile kept one week still serves the next week', () => {
  const a = keyOf('https://tiles.openfreemap.org/planet/20261122_124456_pt/14/8504/5841.pbf');
  const b = keyOf('https://tiles.openfreemap.org/planet/20261129_001001_pt/14/8504/5841.pbf');
  assert.equal(a, b);
  assert.equal(keyOf('https://tiles.mapterhorn.com/12/1/2.webp'), 'https://tiles.mapterhorn.com/12/1/2.webp');
});

test('the tiles over a box cover it and nothing far beyond', () => {
  const tiles = tilesOver(CHAMONIX, 12);
  assert.ok(tiles.length >= 4 && tiles.length <= 9, `${tiles.length}`);
  assert.ok(tiles.every((t) => t.z === 12));
  assert.deepEqual(tilesOver([6.87, 45.9, 6.87, 45.9], 14).length, 1);
});

test('a pyramid stops before the zoom that would pass its budget', () => {
  const all = pyramid(CHAMONIX, 8, 16, Infinity);
  const capped = pyramid(CHAMONIX, 8, 16, 300);
  assert.ok(capped.length <= 300);
  assert.ok(Math.max(...capped.map((t) => t.z)) < Math.max(...all.map((t) => t.z)));
});

test('an area keeps terrain, French and Swiss photos, names and fonts, never Esri', () => {
  const tiles = areaTiles(CHAMONIX);
  const layers = new Set(tiles.map((t) => t.layer));
  assert.deepEqual([...layers].sort(), ['glyphs', 'names', 'photo', 'terrain']);
  assert.ok(tiles.every((t) => keepable(t.url)));
  assert.equal(new Set(tiles.map((t) => t.url)).size, tiles.length, 'no tile twice');
  // IGN's photos are never asked under zoom 13 (sites/aerial.ts).
  assert.ok(!tiles.some((t) => t.url.includes('geopf') && /TILEMATRIX=(8|9|10|11|12)&/.test(t.url)));
  assert.ok(
    tiles.some((t) => t.url.includes('wmts.geo.admin.ch')),
    'Chamonix is close enough for swisstopo',
  );
  assert.ok(tiles.filter((t) => t.layer === 'names').length <= 1500);
});

test('an area in the Dolomites keeps no aerial photo: neither IGN nor swisstopo has it', () => {
  const tiles = areaTiles([11.8, 46.4, 11.9, 46.5]);
  assert.ok(!tiles.some((t) => t.layer === 'photo'));
});

test('lighter photos make a smaller download', () => {
  assert.ok(estimate(areaTiles(CHAMONIX, undefined, 14)) < estimate(areaTiles(CHAMONIX, undefined, 16)));
  assert.ok(estimate(areaTiles(CHAMONIX)) > 10e6);
});

test('a whole country is too large to keep, a massif is not', () => {
  assert.ok(terrainCount(CHAMONIX) <= MAX_TERRAIN);
  assert.ok(terrainCount([5, 44, 8, 47]) > MAX_TERRAIN);
});

test('the ground kept for a view grows as the map tilts and as it zooms out', () => {
  const flat = groundOf({ zoom: 12, lat: 45.9, lon: 6.87, pitch: 0 }, 1440, 900);
  const tilted = groundOf({ zoom: 12, lat: 45.9, lon: 6.87, pitch: 60 }, 1440, 900);
  const far = groundOf({ zoom: 11, lat: 45.9, lon: 6.87, pitch: 0 }, 1440, 900);
  // 1,440 px at zoom 12 near 46° N is about 19 km.
  assert.ok(Math.abs(kmAcross(flat) - 19) <= 1, `${kmAcross(flat)}`);
  assert.ok(kmAcross(tilted) > kmAcross(flat) * 1.8);
  assert.ok(kmAcross(far) > kmAcross(flat) * 1.9);
});

test('an area key carries its box back', () => {
  assert.deepEqual(bboxIn(areaKey('abc', CHAMONIX)), CHAMONIX);
  assert.equal(bboxIn('/api/map?z=12'), null);
});

const route = (id: number, extra: Partial<PackRoute['card']> = {}, more: Partial<PackRoute> = {}): PackRoute => ({
  card: {
    source: 'c2c',
    kind: 'route',
    id,
    title: `Route ${id}`,
    lon: 6.87,
    lat: 45.9,
    activities: ['skitouring'],
    areas: ['Mont-Blanc', 'Haute-Savoie'],
    height_diff_up: 1000,
    orientations: ['N'],
    has_line: false,
    ...extra,
  },
  rank: 1,
  ratings: { ski_rating: '3.1' },
  ...more,
});
const pack = (routes: PackRoute[]): AreaPack => ({
  routes,
  stays: {
    features: [
      { type: 'Feature', id: 7, geometry: { type: 'Point', coordinates: [6.88, 45.92] }, properties: {} },
      { type: 'Feature', id: 8, geometry: { type: 'Point', coordinates: [7.5, 46.5] }, properties: {} },
    ],
  },
});
const kept = (routes: PackRoute[]): KeptPack[] => [{ bounds: CHAMONIX, pack: pack(routes) }];
const q = (s: string): URLSearchParams => new URLSearchParams(s);
type Collection = { features: { id: number; geometry: { type: string }; properties: { id: number } }[] };

test('an area is named after the massif most of its itineraries are in', () => {
  const p = pack([route(1), route(2), route(3, { areas: ['Aiguilles Rouges'] })]);
  assert.equal(areaName(p), 'Mont-Blanc');
  assert.equal(areaName(pack([])), null);
});

test('with no network the map draws the kept itineraries that pass the filters', () => {
  const routes = [
    route(1),
    route(2, { activities: ['hiking'] }),
    route(3, { height_diff_up: 2000 }),
    route(4, {}, { ratings: { ski_rating: '5.2' } }),
  ];
  const map = offlineAnswer(
    '/api/map',
    q('bbox=6.8,45.85,6.95,45.95&z=12&act=skitouring&kind=route,outing&dmax=1500&ski_max=4.3'),
    kept(routes),
  ) as Collection;
  assert.deepEqual(
    map.features.map((f) => f.properties.id),
    [1],
  );
});

test('a filter set leaves out the itineraries that do not say', () => {
  const map = offlineAnswer('/api/map', q('bbox=6.8,45.85,6.95,45.95&alp_max=AD'), kept([route(1)])) as Collection;
  assert.equal(map.features.length, 0);
});

test('the lines are drawn close in, points from further out, those with a line first', () => {
  const line = {
    type: 'LineString',
    coordinates: [
      [6.87, 45.9],
      [6.88, 45.91],
    ],
  };
  const routes = [route(1), route(2, { has_line: true }, { line })];
  const near = offlineAnswer('/api/map', q('bbox=6.8,45.85,6.95,45.95&z=13'), kept(routes)) as Collection;
  assert.deepEqual(
    near.features.map((f) => [f.properties.id, f.geometry.type]),
    [
      [2, 'LineString'],
      [1, 'Point'],
    ],
  );
  const far = offlineAnswer('/api/map', q('bbox=6.8,45.85,6.95,45.95&z=9'), kept(routes)) as Collection;
  assert.ok(far.features.every((f) => f.geometry.type === 'Point'));
});

test('a skitour itinerary is told apart from a camptocamp one of the same number', () => {
  const routes = [route(1), route(1, { source: 'skitour' })];
  const map = offlineAnswer('/api/map', q('bbox=6.8,45.85,6.95,45.95'), kept(routes)) as Collection;
  assert.deepEqual(map.features.map((f) => f.id).sort(), [1, 2_000_000_001]);
});

test('outside every kept area there is no answer, so the page says there is no network', () => {
  assert.equal(offlineAnswer('/api/map', q('bbox=10,46,10.1,46.1'), kept([route(1)])), null);
  assert.equal(offlineAnswer('/api/photos', q('bbox=6.8,45.85,6.95,45.95'), kept([route(1)])), null);
});

test('the huts of the view come from the kept areas', () => {
  const stays = offlineAnswer('/api/stays', q('bbox=6.8,45.85,6.95,45.95'), kept([])) as Collection;
  assert.deepEqual(
    stays.features.map((f) => f.id),
    [7],
  );
});

test('an itinerary page opens from its area with its summary, grades and line', () => {
  const line = {
    type: 'LineString',
    coordinates: [
      [6.87, 45.9],
      [6.88, 45.91],
    ],
  };
  const doc = offlineAnswer('/api/doc/c2c/route/1', q(''), kept([route(1, {}, { line, summary: 'Belle course' })]));
  assert.deepEqual(doc, {
    ...route(1).card,
    line,
    ratings: { ski_rating: '3.1' },
    summary: 'Belle course',
  });
  assert.equal(offlineAnswer('/api/doc/c2c/route/2', q(''), kept([route(1)])), null);
});

test('the search finds kept itineraries by their words, accents and case left out', () => {
  const routes = [route(1, { title: 'Aiguille du Tour' }), route(2, { title: 'Col du Passon' }), route(3)];
  const found = offlineAnswer('/api/search', q('q=AIGUILLE tour&kind=route'), kept(routes)) as { id: number }[];
  assert.deepEqual(
    found.map((c) => c.id),
    [1],
  );
});

test('with no words the search gives the best itineraries in view, the best known first', () => {
  const routes = [route(1), route(2, {}, { rank: 5 }), route(3, { lon: 7.5, lat: 46.5 })];
  const found = offlineAnswer('/api/search', q('bbox=6.8,45.85,6.95,45.95&kind=route'), kept(routes)) as {
    id: number;
  }[];
  assert.deepEqual(
    found.map((c) => c.id),
    [2, 1],
  );
  assert.deepEqual(offlineAnswer('/api/search', q('bbox=6.8,45.85,6.95,45.95&kind=outing'), kept(routes)), []);
});
