import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEM_SIZE, quarterOfParent } from '../web/src/dem.ts';
import { franceOver } from '../web/src/france.ts';
import { lngLatToTile } from '../web/src/geo.ts';
import { groundFirst } from '../web/src/layer-order.ts';
import { lightRGBA, lightTiles } from '../web/src/light.ts';
import { gradePhoto, photosOver } from '../web/src/photo.ts';
import { rayHeights } from '../web/src/shadows.ts';
import { sheetOver } from '../web/src/sheets.ts';
import { BASEMAP_AT, ESRI, IGN_ORTHO, SWISSIMAGE } from '../web/src/sites/aerial.ts';

const tile = (lng: number, lat: number, z: number): [number, number, number] => {
  const { x, y } = lngLatToTile(lng, lat, z);
  return [z, x, y];
};
const CHAMONIX = [6.87, 45.92] as const;
const ZERMATT = [7.75, 46.02] as const;
const MONT_BLANC = [6.865, 45.8326] as const;

test('France ends at its border, and a tile astride it is said to be in part', () => {
  assert.equal(franceOver(...tile(...CHAMONIX, 14)), 'all');
  assert.equal(franceOver(...tile(...ZERMATT, 10)), 'none');
  assert.equal(franceOver(...tile(7.0, 45.79, 14)), 'none', 'Courmayeur');
  assert.equal(franceOver(...tile(...MONT_BLANC, 12)), 'part');
  assert.equal(franceOver(...tile(9.15, 42.3, 12)), 'all', 'Corte');
});

test('a place has the photo of its country first, and only its own', () => {
  assert.deepEqual(photosOver(...tile(...CHAMONIX, 15)), [IGN_ORTHO, ESRI]);
  assert.deepEqual(photosOver(...tile(...ZERMATT, 15)), [SWISSIMAGE, ESRI]);
  assert.deepEqual(photosOver(...tile(13.6, 47.45, 15)), [BASEMAP_AT, ESRI]);
  assert.deepEqual(photosOver(...tile(-119.5, 37.7, 15)), [ESRI]);
  assert.deepEqual(photosOver(...tile(5.72, 45.19, 11)), [ESRI, IGN_ORTHO], "IGN's far mosaic only when Esri is out");
});

test("the Italian side of the Mont Blanc has IGN's photo first, as far as it goes, and no further", () => {
  const PILIER_D_ANGLE = [6.885, 45.838] as const;
  assert.equal(franceOver(...tile(...PILIER_D_ANGLE, 16)), 'none');
  assert.deepEqual(photosOver(...tile(...PILIER_D_ANGLE, 16)), [IGN_ORTHO, SWISSIMAGE, ESRI]);
  assert.deepEqual(photosOver(...tile(7.32, 45.74, 16)), [ESRI], 'Aosta');
});

test('an official map is only asked for on its own side of the border', () => {
  assert.ok(sheetOver('ign', ...tile(...CHAMONIX, 14)));
  assert.ok(!sheetOver('swiss', ...tile(...CHAMONIX, 14)));
  assert.ok(sheetOver('swiss', ...tile(...ZERMATT, 14)));
  assert.ok(!sheetOver('ign', ...tile(...ZERMATT, 14)));
  assert.ok(sheetOver('ign', ...tile(...MONT_BLANC, 12)) && sheetOver('swiss', ...tile(...MONT_BLANC, 12)));
});

test('a photo is brought to its tones without touching its greys, its black or its clear pixels', () => {
  const px = new Uint8ClampedArray([80, 120, 60, 255, 100, 100, 100, 255, 0, 0, 0, 0]);
  gradePhoto(px, { contrast: 0, saturation: -0.5, gamma: [1, 1, 1], lift: 0 });
  assert.ok(px[1]! - px[2]! < 40 && px[1]! > px[0]!, 'less vivid, still green');
  assert.deepEqual([...px.slice(4)], [100, 100, 100, 255, 0, 0, 0, 0]);
  gradePhoto(px, { contrast: 0, saturation: 0, gamma: [0.5, 1, 1], lift: 0 });
  assert.ok(px[4]! > 150 && px[5] === 100, 'a gamma under 1 brightens its own channel');
});

test('burnt snow is white on every photo, and rock keeps its colour', () => {
  const px = new Uint8ClampedArray([230, 238, 228, 255, 150, 140, 110, 255]);
  gradePhoto(px, { contrast: 0, saturation: 0, gamma: [1, 1, 1], lift: 0 });
  assert.deepEqual([...px], [238, 238, 238, 255, 150, 140, 110, 255]);
});

test('ground layers are drawn first, in their order, so the mountains are painted in one go', () => {
  const layers = ['raster', 'circle', 'line', 'symbol', 'fill'].map((type, i) => ({ id: `${i}`, type }));
  assert.deepEqual(
    groundFirst(layers).map((l) => l.id),
    ['0', '2', '4', '1', '3'],
  );
});

const side = 40;
const pad = 4;
const size = side - 2 * pad;
// A long roof along the north-south line, 45° on both sides, its ridge at column 20: cells 10 m apart.
const roof = Float32Array.from({ length: side * side }, (_, i) => 1000 - Math.abs((i % side) - 20) * 10);
const lit = (altitude: number, cast: boolean, i: number, dem: Float32Array = roof): number[] => {
  const ray = cast ? rayHeights(dem, side, 10, 90, altitude) : null;
  const at = ((side / 2 - pad) * size + i - pad) * 4;
  return [...lightRGBA(dem, ray, size, pad, 10, 90, altitude).slice(at, at + 4)];
};

test('the face turned to the sun is brighter than the one turned away, which keeps a bluer light from the sky', () => {
  const [east, west] = [lit(30, false, 30), lit(30, false, 10)];
  assert.ok(east[0]! > west[0]! + 50);
  assert.ok(west[0]! > 60, 'never black');
  assert.ok(west[2]! > west[0]!);
  assert.ok(east[3] === 255 && west[3] === 255);
});

test('a ridge takes the sun from the ground behind it, and a low sun is warmer than a high one', () => {
  const wall = new Float32Array(side * side);
  for (let j = 0; j < side; j++) wall[j * side + 24] = wall[j * side + 25] = 100;
  assert.ok(lit(45, true, 18, wall)[0]! < lit(45, false, 18, wall)[0]! - 40);
  assert.deepEqual(lit(45, true, 32, wall), lit(45, false, 32, wall), 'the sunny side keeps it');
  const warmth = ([red, , blue]: number[]): number => red! - blue!;
  assert.ok(warmth(lit(4, false, 30)) > warmth(lit(60, false, 30)), 'on the face that looks at it');
});

test('once the sun has set only the sky lights the ground, whichever way a face looks', () => {
  assert.equal(lightTiles({ azimuth: 320, altitude: -40 }, true), lightTiles({ azimuth: 10, altitude: -2 }, true));
  assert.ok(lightTiles({ azimuth: 131.2, altitude: 0.3 }, true).endsWith('/132/1/1'));
  const [east, west] = [lit(0, false, 30), lit(0, false, 10)];
  assert.ok(Math.abs(east[0]! - west[0]!) < 45 && east[2]! > east[0]!);
});

test('the mesh of a tile read from its parent keeps a plane a plane, over one download', async () => {
  const asked: string[] = [];
  // A plane that climbs 3 m per pixel of zoom 13 to the east and 1 m to the south.
  const load = (z: number, x: number, y: number): Promise<Float32Array> => {
    asked.push(`${z}/${x}/${y}`);
    return Promise.resolve(
      Float32Array.from(
        { length: DEM_SIZE * DEM_SIZE },
        (_, i) => (x * DEM_SIZE + (i % DEM_SIZE) + 0.5) * 3 + y * DEM_SIZE + Math.floor(i / DEM_SIZE) + 0.5,
      ),
    );
  };
  const wide = DEM_SIZE + 2;
  const quarter = await quarterOfParent(load, 14, 17, 11, 1);
  assert.deepEqual(asked, ['13/8/5']);
  assert.equal(quarter.length, wide * wide);
  const at = (i: number, j: number): number => quarter[(j + 1) * wide + i + 1]!;
  for (const [i, j] of [
    [1, 1],
    [100, 7],
    [DEM_SIZE - 2, DEM_SIZE - 2],
  ] as const) {
    const plane = ((17 * DEM_SIZE + i + 0.5) / 2) * 3 + (11 * DEM_SIZE + j + 0.5) / 2;
    assert.ok(Math.abs(at(i, j) - plane) < 1e-2, `${i}, ${j}`);
  }
});
