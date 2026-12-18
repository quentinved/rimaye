import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dangerOn,
  dangerRGBA,
  LEVEL_RGB,
  levelTable,
  munterLimit,
  regionGrid,
  regionsInForce,
} from '../web/src/slope-danger.ts';
import type { Bulletin } from '../web/src/avalanche.ts';
import { ASPECTS } from '../web/src/geo.ts';

// CH-4113 on 2026-12-18, as the SLF wrote it: considerable, its problems placed by aspect and height.
const slf: Bulletin = {
  dangerRatings: [{ mainValue: 'considerable', validTimePeriod: 'all_day' }],
  avalancheProblems: [
    {
      problemType: 'persistent_weak_layers',
      aspects: ['N', 'NE', 'E', 'W', 'NW'],
      dangerRatingValue: 'considerable',
      elevation: { lowerBound: '2400' },
    },
    {
      problemType: 'wind_slab',
      aspects: ['N', 'NE', 'E', 'W', 'NW'],
      dangerRatingValue: 'considerable',
      elevation: { lowerBound: '2400' },
    },
    {
      problemType: 'gliding_snow',
      aspects: ['E', 'SE', 'S', 'SW', 'W'],
      dangerRatingValue: 'moderate',
      elevation: { upperBound: '2600' },
    },
  ],
};
// FR-03 on 2026-12-18, Météo-France's BERA: no problem, the dangerous aspects on the ratings.
const bera: Bulletin = {
  dangerRatings: [
    { mainValue: 'moderate', aspects: ['N', 'NE', 'E', 'W', 'NW'], elevation: { upperBound: '2800' } },
    { mainValue: 'considerable', aspects: ['N', 'NE', 'E', 'W', 'NW'], elevation: { lowerBound: '2800' } },
  ],
};

test('a face inside a problem takes the problem’s level, a face outside them one level less', () => {
  const at = dangerOn(slf, false);
  const north = at('N', 2500);
  assert.equal(north?.level, 3);
  assert.equal(north?.where, 'critical');
  assert.deepEqual(
    north?.problems.map((p) => p.problemType),
    ['persistent_weak_layers', 'wind_slab'],
  );
  assert.deepEqual(at('S', 2000), { level: 2, where: 'critical', problems: [slf.avalancheProblems![2]!] });
  assert.deepEqual(at('S', 2700), { level: 2, where: 'outside', problems: [] });
  assert.equal(at('N', 2399)?.where, 'outside');
});

test('a bera without problems is read from the aspects and heights of its ratings', () => {
  const at = dangerOn(bera, false);
  assert.deepEqual([at('N', 3000)?.level, at('N', 3000)?.where], [3, 'critical']);
  assert.deepEqual([at('S', 3000)?.level, at('S', 3000)?.where], [2, 'outside']);
  assert.deepEqual([at('NW', 2000)?.level, at('SE', 2000)?.level], [2, 1]);
});

test('morning and afternoon ratings switch at noon', () => {
  const b: Bulletin = {
    dangerRatings: [
      { mainValue: 'moderate', validTimePeriod: 'earlier' },
      { mainValue: 'considerable', validTimePeriod: 'later' },
    ],
    avalancheProblems: [{ problemType: 'wet_snow', aspects: ['S'], validTimePeriod: 'later' }],
  };
  assert.deepEqual(dangerOn(b, false)('S', 2000), { level: 2, where: 'everywhere', problems: [] });
  assert.equal(dangerOn(b, true)('S', 2000)?.level, 3);
  assert.equal(dangerOn(b, true)('N', 2000)?.level, 2);
});

test('a bulletin that places nothing gives its level everywhere, one that rates nothing gives none', () => {
  const quiet: Bulletin = {
    dangerRatings: [{ mainValue: 'low' }],
    avalancheProblems: [{ problemType: 'no_distinct_avalanche_problem' }],
  };
  assert.deepEqual(dangerOn(quiet, false)('NE', 1500), { level: 1, where: 'everywhere', problems: [] });
  assert.equal(dangerOn({ dangerRatings: [{ mainValue: 'no_snow' }] }, false)('N', 2000), null);
  assert.equal(dangerOn({}, true)('N', 2000), null);
});

test('a height no rating covers takes the highest rating, never below level 1 outside', () => {
  const gap: Bulletin = {
    dangerRatings: [
      { mainValue: 'low', elevation: { upperBound: '1800' } },
      { mainValue: 'high', elevation: { lowerBound: '2000' } },
    ],
    avalancheProblems: [{ problemType: 'new_snow', aspects: ['N'] }],
  };
  assert.equal(dangerOn(gap, false)('N', 1900)?.level, 4);
  assert.equal(dangerOn(gap, false)('S', 1000)?.level, 1);
});

test('munter leaves out slopes steeper than 45 to 25 degrees for levels 1 to 5', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map(munterLimit), [45, 40, 35, 30, 25]);
});

test('the level table answers as the bulletin does, aspect by index', () => {
  const at = dangerOn(slf, false);
  const table = levelTable(at);
  for (const [a, aspect] of ASPECTS.entries())
    for (const ele of [1500, 2399, 2400, 2599.6, 3000]) assert.equal(table(a, ele), at(aspect, Math.round(ele))?.level);
  assert.equal(levelTable(() => null)(0, 2000), 0);
});

test('a slope is painted in its level’s colour from 20 degrees, striped past munter’s limit, clear off every region', () => {
  const size = 8;
  const slopes = new Float32Array(size * size).fill(10);
  const regions = new Uint16Array(size * size).fill(1);
  slopes[0] = 36; // (0, 0): on a stripe, steeper than 35
  slopes[4] = 36; // (4, 0): between stripes
  slopes[1] = 30; // (1, 0): on a stripe, under 35
  slopes[2] = 50;
  regions[2] = 0;
  const rgba = dangerRGBA(slopes, new Uint8Array(size * size), new Float32Array(size * size), regions, size, () => 3);
  const px = (i: number): number[] => [...rgba.subarray(i * 4, i * 4 + 4)];
  assert.deepEqual(px(4), [...LEVEL_RGB[2]!, 255]);
  assert.deepEqual(px(1), [...LEVEL_RGB[2]!, 255]);
  assert.notDeepEqual(px(0), [...LEVEL_RGB[2]!, 255]);
  assert.equal(px(0)[3], 255);
  assert.deepEqual(px(2), [0, 0, 0, 0]);
  assert.deepEqual(px(9), [0, 0, 0, 0]);
});

// ---- A region tile written by hand: layer micro-regions, polygons with an id and the days they are in force ----

const varint = (out: number[], v: number): void => {
  for (; v >= 0x80; v = Math.floor(v / 128)) out.push((v & 0x7f) | 0x80);
  out.push(v);
};
const field = (out: number[], tag: number, bytes: readonly number[]): void => {
  varint(out, tag);
  varint(out, bytes.length);
  out.push(...bytes);
};
const zz = (n: number): number => (n < 0 ? -2 * n - 1 : 2 * n);
const utf8 = (s: string): number[] => [...new TextEncoder().encode(s)];
// A ring as geometry commands: MoveTo, LineTo the rest, ClosePath; the cursor carries on from ring to ring.
function geometry(rings: [number, number][][]): number[] {
  const out: number[] = [];
  let [cx, cy] = [0, 0];
  for (const ring of rings) {
    ring.forEach(([x, y], i) => {
      if (i === 0) varint(out, 9);
      if (i === 1) varint(out, 2 | ((ring.length - 1) << 3));
      varint(out, zz(x - cx));
      varint(out, zz(y - cy));
      [cx, cy] = [x, y];
    });
    varint(out, 15);
  }
  return out;
}
function regionTile(features: { props: Record<string, string>; rings: [number, number][][] }[]): Uint8Array {
  const keys: string[] = [];
  const values: string[] = [];
  const index = (list: string[], v: string): number => (list.includes(v) ? list.indexOf(v) : list.push(v) - 1);
  const layer: number[] = [];
  varint(layer, 120);
  varint(layer, 2);
  field(layer, 10, utf8('micro-regions'));
  for (const f of features) {
    const tags: number[] = [];
    for (const [k, v] of Object.entries(f.props)) {
      varint(tags, index(keys, k));
      varint(tags, index(values, v));
    }
    const feature: number[] = [];
    field(feature, 18, tags);
    varint(feature, 24);
    varint(feature, 3);
    field(feature, 34, geometry(f.rings));
    field(layer, 18, feature);
  }
  for (const k of keys) field(layer, 26, utf8(k));
  for (const v of values) {
    const value: number[] = [];
    field(value, 10, utf8(v));
    field(layer, 34, value);
  }
  varint(layer, 40);
  varint(layer, 4096);
  const tile: number[] = [];
  field(tile, 26, layer);
  return new Uint8Array(tile);
}
const square = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

test('a region tile gives the regions in force that day, with their outlines', () => {
  const tile = regionTile([
    { props: { id: 'A-01' }, rings: [square(0, 0, 2048, 4096)] },
    { props: { id: 'B-01', end_date: '2025-10-01' }, rings: [square(2048, 0, 4096, 4096)] },
    { props: { id: 'B-02', start_date: '2025-10-01' }, rings: [square(2048, 0, 4096, 4096)] },
  ]);
  const { extent, regions } = regionsInForce(tile, '2026-12-18');
  assert.equal(extent, 4096);
  assert.deepEqual(
    regions.map((r) => r.id),
    ['A-01', 'B-02'],
  );
  assert.deepEqual(regions[0]?.rings, [[0, 0, 2048, 0, 2048, 4096, 0, 4096]]);
  assert.deepEqual(
    regionsInForce(tile, '2025-01-01').regions.map((r) => r.id),
    ['A-01', 'B-01'],
  );
});

test('each pixel takes the region it lies in, right up to a border, and a hole stays a hole', () => {
  const regions = [
    { rings: [square(0, 0, 2048, 4096).flat()] },
    { rings: [square(2048, 0, 4096, 4096).flat(), square(3072, 1024, 3584, 2048).flat()] },
  ];
  const size = 16;
  const grid = regionGrid(regions, 4096, size, 1, 0, 0);
  const row = (y: number): number[] => [...grid.subarray(y * size, (y + 1) * size)];
  assert.deepEqual(row(0), [1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2]);
  assert.deepEqual(row(5), [1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 0, 0, 2, 2]);
  // The tile's right half, one zoom closer: all of it is the second region, the hole in its middle.
  const half = regionGrid(regions, 4096, size, 2, 1, 0);
  assert.deepEqual([...half.subarray(0, size)], new Array<number>(size).fill(2));
  assert.equal(half[9 * size + 9], 0);
  assert.equal(half[9 * size + 3], 2);
});
