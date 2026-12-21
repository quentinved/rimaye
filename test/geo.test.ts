import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  pointGap,
  steepStretches,
  clearBeyond,
  clearBlankTile,
  clearWhitePixels,
  snowCover,
  seenSnow,
  lateWinter,
  lateWinterYear,
  photoContrast,
  winterRGBA,
  tileBbox,
  facing,
  haversine,
  lineLength,
  resample,
  climbStats,
  climbedSoFar,
  estimateHours,
  passageHours,
  formatDuration,
  lngLatToTile,
  decodeTerrarium,
  encodeTerrarium,
  upsampleQuadrant,
  boxBlur,
  sunPosition,
  rockRGBA,
  wallRGBA,
  rad,
  deg,
  slopeAt,
  slopeClass,
  toGPX,
  parseGPX,
  gradePct,
  formatSlope,
  formatRange,
  aspectLabel,
  formatSlopeRange,
  lineGrades,
  aspectAt,
  ASPECTS,
  filterRGBA,
  cruxes,
  encodeLine,
  decodeLine,
  mapLinks,
  driveLinks,
  steepLength,
  flatViewBox,
  parseLatLon,
  disciplineOf,
  lineParts,
  viewBearing,
  frameRelief,
  metersPerPixel,
  slopeGrid,
  sunTimes,
  mercX,
  mercY,
  mercLng,
  mercLat,
  tileCenterLat,
} from '../web/src/geo.ts';
import { DEM_SIZE, paddedTile } from '../web/src/dem.ts';
import type { Aspect, Coord, FrameView, GroundPoint, LngLat, ProfileSample } from '../web/src/geo.ts';

test('haversine: one degree of latitude is ~111 km', () => {
  assert.ok(Math.abs(haversine([6, 45], [6, 46]) - 111195) < 50);
});

test('resample keeps both ends and the total length', () => {
  const line: LngLat[] = [
    [6, 45],
    [6, 45.01],
  ];
  const pts = resample(line, 100);
  const end = pts.at(-1);
  assert.ok(end);
  assert.equal(pts[0]?.d, 0);
  assert.ok(Math.abs(end.d - lineLength(line)) < 1e-6);
  assert.equal(pts.length, Math.ceil(lineLength(line) / 100) + 1);
});

test('climbStats ignores noise below the threshold', () => {
  assert.deepEqual(climbStats([1000, 1002, 999, 1001, 1100, 1050]), { gain: 100, loss: 50, min: 999, max: 1100 });
});

test('the ascent done along a profile ends on the ascent of the whole line', () => {
  const at = (e: number, part = 0): { e: number; part: number } => ({ e, part });
  // Two pieces: the jump between them is not climbed, and a missing elevation keeps what was done.
  const samples = [at(1000), at(1002), at(1050), at(NaN), at(1040), at(1100), at(1300, 1), at(1310, 1)];
  const done = climbedSoFar(samples);
  assert.deepEqual(done, [0, 0, 50, 50, 50, 110, 110, 120]);
  const whole = climbStats([1000, 1002, 1050, 1040, 1100]).gain + climbStats([1300, 1310]).gain;
  assert.equal(done.at(-1), whole);
  assert.deepEqual(climbedSoFar([]), []);
});

test('estimateHours follows DIN 33466 for hikes', () => {
  // 12 km, +900 m: horizontal 3 h, vertical 3 h -> 3 + 1.5
  assert.equal(estimateHours(12000, 900, 0, 'hike'), 4.5);
  assert.equal(estimateHours(4000, 1200, 0, 'skitour'), 4); // Munter: (4 + 12) / 4
  // Up and back down the same way: 4 h of skinning, then (4 + 12) / 10 of skiing.
  assert.ok(Math.abs(estimateHours(8000, 1200, 1200, 'skitour') - 5.6) < 1e-9);
  assert.equal(estimateHours(12000, 900, 0, 'run'), 2.25);
  assert.equal(estimateHours(12000, 900, 0, 'snowshoe'), 5.625);
  assert.equal(formatDuration(4.5), '4 h 30');
  assert.equal(formatDuration(0.25), '15 min');
});

test('lngLatToTile matches a known tile (Mont Blanc, z12)', () => {
  const t = lngLatToTile(6.8652, 45.8326, 12);
  assert.deepEqual([t.x, t.y], [2126, 1459]);
});

test('elevations written back as terrarium pixels decode to the same metres, the padding left out', () => {
  // 3×3 with one pixel of padding around the middle one, which is the tile.
  const dem = Float32Array.from([0, 0, 0, 0, 4807.25, 0, 0, 0, 0]);
  const px = encodeTerrarium(dem, 1, 1);
  assert.deepEqual([...px], [146, 199, 64, 255]);
  assert.equal(decodeTerrarium(px)[0], 4807.25);
  assert.equal(decodeTerrarium(encodeTerrarium(Float32Array.from([-12.5]), 1))[0], -12.5);
});

test('a terrarium pixel decodes to metres, and a plane reads its slope to the edge of the grid', () => {
  // 0 m is r=128 g=0 b=0
  assert.equal(decodeTerrarium(new Uint8ClampedArray([128, 0, 0, 255]))[0], 0);
  // A plane rising 1 m per metre east is a 45° slope, on the edge too, where the difference is one-sided.
  const size = 3;
  const dem = Float32Array.from({ length: 9 }, (_, i) => i % size);
  for (const x of [0, 1, 2]) assert.ok(Math.abs(slopeAt(dem, size, x, 1, 1) - 45) < 1e-9, `x = ${x}`);
  assert.equal(slopeClass(29), null); // IGN's classes start at 30°
  assert.equal(slopeClass(36)?.min, 35);
  assert.equal(slopeClass(52)?.min, 45);
});

test('upsampleQuadrant keeps a plane a plane', () => {
  // Elevation = x (1 m per pixel) on a 4×4 grid: the right half, doubled, rises 0.5 m per pixel.
  const size = 4;
  const src = Float32Array.from({ length: 16 }, (_, i) => i % size);
  const out = upsampleQuadrant(src, size, 1, 0);
  const row = Array.from(out.slice(0, 4));
  assert.deepEqual(row, [1.75, 2.25, 2.75, 3]); // last value clamps at the tile edge
  assert.ok(Math.abs(out[3 * size]! - out[0]!) < 1e-9); // constant down a column
});

test('a line written to GPX reads back the same, its name escaped', () => {
  const coords: Coord[] = [
    [6.1, 45.1, 1000],
    [6.2, 45.2, 1100.5],
  ];
  const gpx = toGPX('Col & <Lac>', [coords]);
  const back = parseGPX(gpx);
  assert.equal(back.name, 'Col & <Lac>');
  assert.deepEqual(back.coords, [
    [6.1, 45.1],
    [6.2, 45.2],
  ]);
  assert.deepEqual(parseGPX('<gpx><rte><rtept lon="1" lat="2"/></rte></gpx>').coords, [[1, 2]]);
});

test('boxBlur keeps flat ground flat and averages a spike', () => {
  const size = 5;
  const flat = new Float32Array(25).fill(100);
  assert.ok(boxBlur(flat, size, 1).every((v) => Math.abs(v - 100) < 1e-6));
  const spike = new Float32Array(25);
  spike[12] = 9;
  assert.ok(Math.abs(boxBlur(spike, size, 1)[12]! - 1) < 1e-6); // 9 spread over a 3×3 box
});

test('steepness reads in degrees and in percent, open ends included', () => {
  assert.ok(Math.abs(gradePct(45) - 100) < 1e-9);
  assert.equal(formatSlope(38), '38° · 78 %');
  assert.equal(formatSlopeRange(30, 35), '30–35° · 58–70 %');
  assert.equal(formatSlopeRange(45, null), '45°+ · 100 %+');
  assert.equal(formatRange(null, null, ' m'), 'Indifférent');
  assert.equal(formatRange(null, 800, ' m'), 'jusqu’à 800 m');
  assert.equal(['N', 'SW', 'W', 'NW'].map(aspectLabel).join(' '), 'N SO O NO');
});

test('lineGrades: climbs, descents, noise and gaps', () => {
  // Every 10 m: 200 m climbing 10 %, 200 m flat, 100 m descending 30 %; `spike` m of DEM noise at 300 m.
  const line = (spike: number): { d: number; e: number; part: number }[] =>
    Array.from({ length: 51 }, (_, k) => {
      const d = k * 10;
      return { d, e: d <= 200 ? d * 0.1 : d <= 400 ? 20 + (d === 300 ? spike : 0) : 20 - (d - 400) * 0.3, part: 0 };
    });
  const g = lineGrades(line(0));
  assert.ok(Math.abs(g.climbAvg - 10) < 1e-9);
  assert.ok(Math.abs(g.climbMax - 10) < 1e-9);
  assert.ok(Math.abs(g.descentMax - 30) < 1e-9);
  // Read point to point, a 3 m spike would be a 30 % climb; over 50 m it is 6 %.
  assert.ok(Math.abs(lineGrades(line(3)).climbMax - 10) < 1e-9);
  // A jump between two parts is not a climb.
  const jump = [
    { d: 0, e: 0, part: 0 },
    { d: 60, e: 0, part: 0 },
    { d: 60, e: 500, part: 1 },
    { d: 120, e: 500, part: 1 },
  ];
  assert.deepEqual(lineGrades(jump), { climbAvg: 0, climbMax: 0, descentMax: 0 });
});

test('aspect faces downhill, and the filter needs all three to match', () => {
  const size = 3;
  const risingEast = Float32Array.from({ length: 9 }, (_, i) => i % size);
  const risingSouth = Float32Array.from({ length: 9 }, (_, i) => Math.floor(i / size));
  assert.equal(ASPECTS[aspectAt(risingEast, size, 1, 1, 1)], 'W');
  assert.equal(ASPECTS[aspectAt(risingSouth, size, 1, 1, 1)], 'N');
  const f = { smin: 30, smax: 40, mask: 1 << ASPECTS.indexOf('N'), emin: 1000, emax: 2000 };
  const alpha = (dem: number, slope: number, aspect: number): number | undefined =>
    filterRGBA(Float32Array.of(dem), Float32Array.of(slope), Uint8Array.of(aspect), f)[3];
  assert.equal(alpha(1500, 35, 0), 255);
  assert.equal(alpha(1500, 35, 4), 0); // south-facing
  assert.equal(alpha(2500, 35, 0), 0); // too high
  assert.equal(alpha(1500, 25, 0), 0); // too gentle
});

test('sunrise is read on the clock on the day summer time starts', () => {
  const tz = process.env.TZ;
  process.env.TZ = 'Europe/Paris';
  try {
    // Chamonix, 29 March 2026: clocks jump from 2:00 to 3:00, the sun is up from about 7:25 to 19:50.
    const { rise, set } = sunTimes(new Date(2026, 2, 29, 12), 45.92, 6.87);
    assert.ok(rise != null && Math.abs(rise - (7 * 60 + 25)) <= 10, `rise ${rise}`);
    assert.ok(set != null && Math.abs(set - (19 * 60 + 50)) <= 10, `set ${set}`);
  } finally {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  }
});

test('Web Mercator goes from degrees to the 0-to-1 world and back', () => {
  assert.equal(mercX(-180), 0);
  assert.equal(mercY(0), 0.5);
  assert.ok(Math.abs(mercLng(mercX(6.8652)) - 6.8652) < 1e-9);
  assert.ok(Math.abs(mercLat(mercY(45.8326)) - 45.8326) < 1e-9);
  assert.ok(Math.abs(tileCenterLat(1459, 12) - 45.83) < 0.05); // Mont Blanc's tile
});

test('sunPosition: Chamonix at the June solstice', () => {
  // Solar noon is ~11:34 UTC at 6.87°E: the sun is due south, 90 - 45.92 + 23.44 = 67.5° high.
  const noon = sunPosition(new Date(Date.UTC(2026, 5, 21, 11, 34)), 45.92, 6.87);
  assert.ok(Math.abs(noon.altitude - 67.5) < 0.5, `altitude ${noon.altitude}`);
  assert.ok(Math.abs(noon.azimuth - 180) < 3, `azimuth ${noon.azimuth}`);
  const morning = sunPosition(new Date(Date.UTC(2026, 5, 21, 6, 0)), 45.92, 6.87);
  assert.ok(morning.azimuth > 60 && morning.azimuth < 110 && morning.altitude > 0); // in the east
  const night = sunPosition(new Date(Date.UTC(2026, 5, 21, 23, 30)), 45.92, 6.87);
  assert.ok(night.altitude < -10);
});

test('rockRGBA: clear on gentle ground, a gully on a steep face reads dark', () => {
  const size = 64;
  const flat = Float32Array.from({ length: size * size }, (_, i) => (i % size) * 0.1); // ~6° slope
  assert.ok(rockRGBA(flat, size, 1).every((v) => v === 0));
  // A 60° face rising east, with a 2 m deep gully running up it at y = 32.
  const face = Float32Array.from(
    { length: size * size },
    (_, i) => (i % size) * 1.73 - (Math.abs(Math.floor(i / size) - 32) < 2 ? 2 : 0),
  );
  const out = rockRGBA(face, size, 1);
  const at = (x: number, y: number): { c: number; a: number } => ({
    c: out[(y * size + x) * 4]!,
    a: out[(y * size + x) * 4 + 3]!,
  });
  assert.equal(at(32, 32).c, 0); // black: the gully bed
  assert.ok(at(32, 32).a > 60);
});

// A plane rising south, `tan` times as fast as it runs, with `pad` pixels round a `size` tile, 1 m a pixel.
function wallOf(tan: number, photo: (x: number, y: number) => [number, number, number]): Uint8ClampedArray {
  const [size, pad] = [32, 8];
  const side = size + 2 * pad;
  const dem = Float32Array.from({ length: side * side }, (_, i) => tan * Math.floor(i / side));
  const slopes = new Float32Array(size * size).fill(deg(Math.atan(tan)));
  const rgba = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) rgba.set([...photo(i % size, Math.floor(i / size)), 255], i * 4);
  return wallRGBA(dem, slopes, rgba, size, 1, pad);
}

test('gentle ground keeps its photo: the wall stays clear', () => {
  const out = wallOf(Math.tan(rad(40)), () => [200, 200, 200]);
  assert.ok(out.every((v, i) => i % 4 !== 3 || v === 0));
});

test('a wall is combed along its contour: streaks across it merge, a band down it stays', () => {
  // Red alternates column by column (the streaks a stretched photo draws), green changes halfway down the wall.
  const out = wallOf(5, (x, y) => [x % 2 ? 200 : 0, y < 16 ? 200 : 0, 0]);
  const at = (x: number, y: number): number[] => [...out.slice((y * 32 + x) * 4, (y * 32 + x) * 4 + 4)];
  const reds = [12, 13, 14, 15, 16].map((x) => at(x, 8)[0]!);
  assert.ok(Math.max(...reds) - Math.min(...reds) < 30, `reds ${reds}`);
  assert.ok(at(16, 8)[1]! > 170 && at(16, 24)[1]! < 20);
  assert.equal(at(16, 16)[3], 255);
});

test('rock relief is lit from the north-west: a face turned to it is light, one turned away is dark', () => {
  const size = 64;
  // Rows go south: rising to the east and to the south, a 55° plane faces north-west.
  const plane = (sign: number): Float32Array =>
    Float32Array.from({ length: size * size }, (_, i) => sign * ((i % size) + Math.floor(i / size)));
  const centre = (out: Uint8ClampedArray): number => out[(32 * size + 32) * 4]!;
  assert.equal(centre(rockRGBA(plane(1), size, 1)), 255);
  assert.equal(centre(rockRGBA(plane(-1), size, 1)), 0);
});

test('a tile padded with its neighbours reads a 36° plane at 36° up to its edges', async () => {
  const rise = Math.tan((36 * Math.PI) / 180); // metres per metre east, on 1 m pixels
  const load = (_z: number, x: number): Promise<Float32Array> =>
    Promise.resolve(
      Float32Array.from({ length: DEM_SIZE * DEM_SIZE }, (_, i) => (x * DEM_SIZE + (i % DEM_SIZE)) * rise),
    );
  const r = 4;
  const pad = r + 1;
  const side = DEM_SIZE + 2 * pad;
  const slopes = slopeGrid(boxBlur(await paddedTile(load, 14, 100, 100, pad), side, r), side, 1, pad);
  assert.equal(slopes.length, DEM_SIZE * DEM_SIZE);
  for (const x of [0, 1, 5, 256, DEM_SIZE - 1])
    assert.ok(Math.abs(slopes[100 * DEM_SIZE + x]! - 36) < 0.01, `x = ${x}`);
  // A neighbour that does not load repeats the tile's own edge, rather than failing the tile.
  const holes = (z: number, x: number, y: number): Promise<Float32Array> =>
    x === 100 ? load(z, x) : Promise.reject(new Error(`no tile ${y}`));
  const lone = await paddedTile(holes, 14, 100, 100, pad);
  assert.equal(lone[pad * side], lone[pad * side + pad]); // west of the tile: its first column again
});

test('a rim read from the zoom above keeps a plane a plane, and loads four tiles where neighbours take eight', async () => {
  const rise = Math.tan((36 * Math.PI) / 180);
  const asked: string[] = [];
  // The same plane at both zooms: a pixel of the zoom above is two pixels wide, read at its centre.
  const load = (z: number, x: number, y: number): Promise<Float32Array> => {
    asked.push(`${z}/${x}/${y}`);
    const [step, half] = z === 14 ? [1, 0.5] : [2, 1];
    return Promise.resolve(
      Float32Array.from(
        { length: DEM_SIZE * DEM_SIZE },
        (_, i) => ((x * DEM_SIZE + (i % DEM_SIZE)) * step + half) * rise,
      ),
    );
  };
  const r = 4;
  const pad = r + 1;
  const side = DEM_SIZE + 2 * pad;
  const slopes = slopeGrid(boxBlur(await paddedTile(load, 14, 100, 100, pad, 'parents'), side, r), side, 1, pad);
  for (const x of [0, 1, 5, 256, DEM_SIZE - 1])
    assert.ok(Math.abs(slopes[100 * DEM_SIZE + x]! - 36) < 0.01, `x = ${x}`);
  assert.deepEqual(asked.sort(), ['13/49/49', '13/49/50', '13/50/49', '13/50/50', '14/100/100']);
  // A rim a whole tile wide, as the shadows' far ray reads, is the plane out to its corner.
  const wide = await paddedTile(load, 14, 100, 100, DEM_SIZE, 'parents');
  assert.ok(Math.abs(wide[0]! - (99 * DEM_SIZE + 0.5) * rise) < 0.01);
  assert.ok(Math.abs(wide[3 * DEM_SIZE * 2 * DEM_SIZE + 2 * DEM_SIZE]! - (101 * DEM_SIZE + 0.5) * rise) < 0.01);

  asked.length = 0;
  const alone = await paddedTile(load, 14, 100, 100, pad, 'none');
  assert.deepEqual(asked, ['14/100/100']);
  assert.equal(alone[pad * side], alone[pad * side + pad]);
});

test('cruxes: the steep stretches, steepest first, close ones joined', () => {
  const slopes = [10, 12, 33, 36, 20, 34, 15, 15, 15, 15, 15, 41, 10];
  const samples: ProfileSample[] = slopes.map((slope, i) => ({
    d: i * 20,
    e: 2000 + i * 10,
    slope,
    lng: 6 + i / 1000,
    lat: 45,
    part: 0,
    aspect: 'N',
  }));
  const found = cruxes(samples, 30);
  assert.equal(found.length, 2);
  const [steepest, second] = found;
  assert.ok(steepest && second);
  assert.deepEqual([steepest.slope, steepest.from, steepest.to], [41, 220, 240]); // one sample: one step long
  assert.deepEqual([second.slope, second.from, second.to, second.e], [36, 40, 100, 2030]); // 20 m gap joined
  assert.equal(cruxes(samples, 45).length, 0);
  assert.equal(cruxes(samples, 30, { max: 1 }).length, 1);
});

test('a line survives a trip through a link', () => {
  const parts: LngLat[][] = [
    [
      [6.86517, 45.83267],
      [6.87, 45.84],
      [6.86, 45.9],
    ],
    [
      [-70.01136, -32.65319],
      [-70.0, -32.6],
    ],
  ];
  const text = encodeLine(parts);
  assert.match(text, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeLine(text), parts);
  assert.equal(decodeLine('not a line!'), null);
  assert.equal(decodeLine(text.slice(0, 9)), null);
});

test('a line of a hundred thousand points still fits in one text', () => {
  const long: LngLat[] = Array.from({ length: 100_000 }, (_, i) => [(600000 + i) / 1e5, (4500000 + (i % 7)) / 1e5]);
  assert.deepEqual(decodeLine(encodeLine([long])), [long]);
});

test('steepLength counts a step when either of its ends is over the limit, never across a gap', () => {
  const samples = [
    { d: 0, slope: 10, part: 0 },
    { d: 20, slope: 32, part: 0 },
    { d: 40, slope: 12, part: 0 },
    { d: 60, slope: 12, part: 0 },
    { d: 60, slope: 45, part: 1 },
    { d: 90, slope: 20, part: 1 },
  ];
  assert.equal(steepLength(samples, 30), 70); // 0–40 around the 32° sample, 60–90 after the 45° one
  assert.equal(steepLength(samples, 40), 30);
  assert.equal(steepLength(samples, 45), 0); // steeper than, not as steep as
});

test('the box asked around a view is flat, capped, and never past the poles of the map', () => {
  // At the equator, zoom 10, a 512 px tile is 1/1024 of the earth: 1000 px are about 76.4 km.
  const [w, s, e, n] = flatViewBox(0, 0, 10, 1000, 500, 1, 1000);
  assert.ok(Math.abs((e - w) * 111.32 - 76.44) < 0.05, `${(e - w) * 111.32} km wide`);
  assert.ok(Math.abs((n - s) * 111.32 - 38.22) < 0.05);
  const capped = flatViewBox(6, 45, 5, 2000, 2000, 1.5, 35);
  assert.ok(Math.abs((capped[3] - capped[1]) * 111.32 - 70) < 0.01); // 35 km each side of the centre
  assert.equal(flatViewBox(0, 84.9, 3, 2000, 2000, 1, 5000)[3], 85);
  // Zoomed in on a street, as the locate button leaves it: the box still reaches 20 km each side.
  const floored = flatViewBox(6, 45, 15, 1440, 900, 1.1, 35, 20);
  assert.ok(Math.abs((floored[3] - floored[1]) * 111.32 - 40) < 0.01);
});

test('coordinates typed in the search box are read latitude first, and nothing else is', () => {
  assert.deepEqual(parseLatLon('45.9763, 7.6586'), { lat: 45.9763, lon: 7.6586 });
  assert.deepEqual(parseLatLon(' -32.65;-70.01 '), { lat: -32.65, lon: -70.01 });
  assert.deepEqual(parseLatLon('46 8'), { lat: 46, lon: 8 });
  assert.equal(parseLatLon('86, 7'), null); // past what the map shows
  assert.equal(parseLatLon('45.9, 181'), null);
  assert.equal(parseLatLon('Mont Blanc 4806'), null);
  assert.equal(parseLatLon('45.9763'), null);
});

test('a catalogue activity is timed as its own discipline, and climbing as none', () => {
  assert.equal(disciplineOf('skitouring'), 'skitour');
  assert.equal(disciplineOf('snowshoeing'), 'snowshoe');
  assert.equal(disciplineOf('mountain_biking'), 'mtb');
  assert.equal(disciplineOf('hiking'), 'hike');
  assert.equal(disciplineOf('rock_climbing'), undefined);
  assert.equal(disciplineOf(undefined), undefined);
});

test('lineParts gives the pieces of a line, and none for a point', () => {
  const a: LngLat[] = [
    [6, 45],
    [6.1, 45.1],
  ];
  assert.deepEqual(lineParts({ type: 'LineString', coordinates: a }), [a]);
  assert.deepEqual(lineParts({ type: 'MultiLineString', coordinates: [a, a] }), [a, a]);
  assert.deepEqual(lineParts({ type: 'Point', coordinates: [6, 45] }), []);
  assert.deepEqual(lineParts(null), []);
});

test('mapLinks pin a trailhead in Google Maps and Apple Maps, latitude first', () => {
  assert.deepEqual(mapLinks(6.4836, 45.9231, 'Les Confins & Co'), {
    google: 'https://www.google.com/maps/search/?api=1&query=45.92310%2C6.48360',
    apple: 'https://maps.apple.com/?ll=45.92310,6.48360&q=Les%20Confins%20%26%20Co',
  });
});

test('driveLinks drive to the car park from your position, or from wherever the phone is', () => {
  assert.deepEqual(driveLinks([6.4836, 45.9231], [5.7245, 45.1885]), {
    google:
      'https://www.google.com/maps/dir/?api=1&origin=45.18850,5.72450&destination=45.92310,6.48360&travelmode=driving',
    apple: 'https://maps.apple.com/?saddr=45.18850,5.72450&daddr=45.92310,6.48360&dirflg=d',
    waze: 'https://waze.com/ul?ll=45.92310,6.48360&navigate=yes',
  });
  assert.deepEqual(driveLinks([6.4836, 45.9231]), {
    google: 'https://www.google.com/maps/dir/?api=1&destination=45.92310,6.48360&travelmode=driving',
    apple: 'https://maps.apple.com/?daddr=45.92310,6.48360&dirflg=d',
    waze: 'https://waze.com/ul?ll=45.92310,6.48360&navigate=yes',
  });
});

test('facing looks at a face from in front of it, or keeps the camera when the aspects cancel out', () => {
  assert.equal(facing(['W']), 90); // Petites Jorasses, Voie Contamine: from the Leschaux side, looking east
  assert.equal(facing(['N']), 180);
  assert.equal(facing(['NE', 'E']), 248); // between the two, rounded
  assert.equal(facing(['N', 'S']), null);
  assert.equal(facing([]), null);
  assert.equal(facing(null), null);
});

const DEG_M = (Math.PI / 180) * 6371008.8;
const toRad = (d: number): number => (d * Math.PI) / 180;
const ground = (lng: number, lat: number, slope = 3, aspect?: Aspect): GroundPoint => ({
  lng,
  lat,
  e: 0,
  slope,
  aspect,
});

test('a line with no aspect is seen in front of its steep ground, else across its length, else as the camera was', () => {
  const face = Array.from({ length: 10 }, (_, i) => ground(6 + i * 0.001, 45, 35, 'W'));
  assert.equal(viewBearing(face, 0), 90);
  const valley = Array.from({ length: 10 }, (_, i) => ground(6, 45 + i * 0.005));
  assert.equal(viewBearing(valley, 80), 90);
  assert.equal(viewBearing(valley, 250), 270);
  const loop = Array.from({ length: 12 }, (_, i) =>
    ground(6 + (0.01 * Math.cos((i * Math.PI) / 6)) / Math.cos(toRad(45)), 45 + 0.01 * Math.sin((i * Math.PI) / 6)),
  );
  assert.equal(viewBearing(loop, 30), null);
});

// `km` of line eastwards from 6°E 45°N, rising `rise` metres; the ground under it is the same slope.
const eastward = (km: number, rise: number): GroundPoint[] =>
  Array.from({ length: 21 }, (_, i) => ({
    ...ground(6 + (i / 20) * ((km * 1000) / (DEG_M * Math.cos(toRad(45)))), 45),
    e: (rise * i) / 20,
  }));
const slopeUnder =
  (km: number, rise: number) =>
  async (at: LngLat[]): Promise<number[]> =>
    at.map(([lng]) => Math.max(0, (lng - 6) * DEG_M * Math.cos(toRad(45)) * (rise / (km * 1000))));
const SCREEN = {
  fov: 36.87,
  width: 1000,
  height: 800,
  padding: { top: 0, bottom: 0, left: 0, right: 0 },
  box: { top: 100, bottom: 100, left: 300, right: 100 },
  maxZoom: 18,
};

// Where MapLibre draws a point: the camera `zoom` away from `center`, which sits on the ground.
function onScreen(v: FrameView, fit: { center: LngLat; zoom: number }, centerE: number, p: GroundPoint): number[] {
  const focal = v.height / 2 / Math.tan(toRad(v.fov) / 2);
  const dist = focal * metersPerPixel(fit.center[1], fit.zoom, 512);
  const [b, t] = [toRad(v.bearing), toRad(v.pitch)];
  const ahead = [Math.sin(b) * Math.sin(t), Math.cos(b) * Math.sin(t), -Math.cos(t)];
  const right = [Math.cos(b), -Math.sin(b), 0];
  const up = [Math.sin(b) * Math.cos(t), Math.cos(b) * Math.cos(t), Math.sin(t)];
  const q = [
    (p.lng - fit.center[0]) * DEG_M * Math.cos(toRad(fit.center[1])) + dist * ahead[0]!,
    (p.lat - fit.center[1]) * DEG_M + dist * ahead[1]!,
    p.e - centerE + dist * ahead[2]!,
  ];
  const dot = (w: number[]): number => q.reduce((s, c, i) => s + c * w[i]!, 0);
  return [v.width / 2 + (focal * dot(right)) / dot(ahead), v.height / 2 - (focal * dot(up)) / dot(ahead)];
}

test('a line seen from straight above fills its box, at the zoom MapLibre gives that scale', async () => {
  const fit = await frameRelief(eastward(4, 0), { ...SCREEN, bearing: 0, pitch: 0 }, slopeUnder(4, 0));
  assert.ok(fit);
  // 4 km over the box's 600 px.
  assert.ok(Math.abs(fit.zoom - Math.log2(metersPerPixel(45, 0, 512) / (4000 / 600))) < 0.01);
});

test('a face that climbs toward the camera stays inside the box, top included, on a tilted map', async () => {
  // A west face seen from the west: 1.4 km of line rising 700 m, the camera looking east and tilted 58°.
  const view = { ...SCREEN, bearing: 90, pitch: 58 };
  const line = eastward(1.4, 700);
  const fit = await frameRelief(line, view, slopeUnder(1.4, 700));
  assert.ok(fit);
  const centerE = (await slopeUnder(1.4, 700)([fit.center]))[0]!;
  const drawn = line.map((p) => onScreen(view, fit, centerE, p));
  const [xs, ys] = [drawn.map((d) => d[0]!), drawn.map((d) => d[1]!)];
  assert.ok(Math.min(...xs) >= 300 - 2 && Math.max(...xs) <= 900 + 2, `x ${Math.min(...xs)}–${Math.max(...xs)}`);
  assert.ok(Math.min(...ys) >= 100 - 2 && Math.max(...ys) <= 700 + 2, `y ${Math.min(...ys)}–${Math.max(...ys)}`);
  // It fills the box's height rather than sitting small in the middle of it.
  assert.ok(Math.max(...ys) - Math.min(...ys) > 600 * 0.95);
  // The same line drawn flat is framed closer: the relief is what pushed the camera back.
  const flat = await frameRelief(eastward(1.4, 0), view, slopeUnder(1.4, 0));
  assert.ok(flat && flat.zoom > fit.zoom + 0.3);
});

test('a photo tile loses its white no-data and keeps everything else', () => {
  // A snow pixel just under white, a pure white one, and a JPEG-blurred white one.
  const px = new Uint8ClampedArray([240, 244, 250, 255, 255, 255, 255, 255, 252, 251, 253, 255]);
  clearWhitePixels(px);
  assert.deepEqual([px[3], px[7], px[11]], [255, 0, 0]);
});

test('a blank white map tile is cleared, and a white one crossed by a contour line is kept', () => {
  const tile = (lines: number): Uint8ClampedArray => {
    const px = new Uint8ClampedArray(256 * 256 * 4).fill(255);
    for (let i = 0; i < lines * 256; i++) px.set([120, 140, 200], i * 4); // a blue contour line, one row each
    return px;
  };
  const blank = tile(0);
  clearBlankTile(blank);
  assert.equal(blank[3], 0);
  const glacier = tile(1);
  clearBlankTile(glacier);
  assert.equal(glacier[3], 255);
});

test('a photo loses the pure white beyond its border and its fringe, and a glacier keeps its near white snow', () => {
  const at = (x: number, y: number): number => (y * 256 + x) * 4;
  const border = new Uint8ClampedArray(256 * 256 * 4).fill(255);
  for (let y = 0; y < 100; y++) for (let x = 0; x < 256; x++) border.set([90, 110, 80], at(x, y)); // France
  for (let y = 100; y < 104; y++) for (let x = 0; x < 256; x++) border.set([252, 253, 251], at(x, y)); // JPEG fringe
  clearBeyond(border);
  assert.equal(border[at(10, 50) + 3], 255, "France's photo stays");
  assert.equal(border[at(10, 101) + 3], 0, 'the fringe goes');
  assert.equal(border[at(10, 200) + 3], 0, 'the white beyond goes');

  const glacier = new Uint8ClampedArray(256 * 256 * 4).fill(255);
  for (let p = 0; p < 256 * 256; p++) if (p % 7) glacier.set([251, 252, 250], p * 4); // near white, a pure pixel in 7
  clearBeyond(glacier);
  assert.ok(
    glacier.every((v, i) => i % 4 !== 3 || v === 255),
    'every pixel of snow stays',
  );
});

test('snow is bright in green and dark in the infrared, cloud is bright in both, water is too dark for snow', () => {
  assert.equal(snowCover(0.8, 0.1), 1); // sunlit snow
  assert.equal(snowCover(0.12, 0.01), 1); // snow in a north face's shadow
  assert.ok(Number.isNaN(snowCover(0.9, 0.45))); // cloud
  assert.equal(snowCover(0.1, 0.25), 0); // grass or rock
  assert.equal(snowCover(0.04, 0.005), 0); // a lake
});

test('the late winter shown is the last one over: from April the same year, before April the year before', () => {
  assert.equal(lateWinterYear(new Date(2026, 11, 18)), 2026);
  assert.equal(lateWinterYear(new Date(2027, 2, 31)), 2026);
  assert.equal(lateWinterYear(new Date(2027, 3, 1)), 2027);
  assert.deepEqual(lateWinter(2027), ['2027-02-15', '2027-03-31']);
});

test('a pass is painted solid where it saw snow, clear where it saw ground, and not at all beyond its reach', () => {
  const px = new Uint8ClampedArray([
    ...[0, 204, 25, 255], // snow
    ...[0, 25, 64, 255], // grass
    ...[0, 230, 115, 255], // cloud
    ...[0, 204, 25, 0], // outside the pass
  ]);
  const painted = [...seenSnow(px)];
  assert.deepEqual(painted.slice(0, 2), [1, 0]);
  assert.ok(painted.slice(2).every(Number.isNaN));
});

test('winter snow is what the pass saw, else white above its snowline, and steep ground sheds it', () => {
  // The snow at the centre of ground that is the same all round, 0 to 250, under a snowline at 1500 m.
  const snowOn = (e: number, slope: number, saw: number | null): number => {
    const all = (v: number): Float32Array => new Float32Array(9).fill(v);
    return winterRGBA(all(e), all(slope), saw === null ? null : all(saw), 1500, 3)[4 * 4 + 3] ?? -1;
  };
  assert.deepEqual([snowOn(1400, 10, null), snowOn(2000, 10, null)], [0, 250]);
  // Held to 45°, its edge at 55°, none on a cliff.
  assert.deepEqual(
    [45, 55, 70].map((slope) => snowOn(2000, slope, null)),
    [250, 125, 0],
  );
  // The pass saw snow below the line and bare ground above it: what it saw wins; cloud keeps the estimate.
  assert.deepEqual([snowOn(1400, 10, 1), snowOn(2000, 10, 0), snowOn(2000, 10, NaN)], [250, 0, 250]);
});

test('where the pass saw part of the ground under snow, the photo says which part: the meadow, not the crowns', () => {
  // Spruce and meadow in stripes three pixels wide, under a pass that saw the same everywhere.
  const size = 12;
  const photo = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++)
    photo.set(Math.floor((i % size) / 3) % 2 ? [150, 160, 120, 255] : [40, 60, 40, 255], i * 4);
  const contrast = photoContrast(photo, size, 3);
  const flat = (v: number): Float32Array => new Float32Array(size * size).fill(v);
  const snow = (saw: number): number[] => {
    const px = winterRGBA(flat(2000), flat(10), flat(saw), 1500, size, contrast);
    return [1, 4, 7, 10].map((x) => px[(5 * size + x) * 4 + 3] ?? -1); // the middle of each stripe
  };
  assert.deepEqual(snow(0.5), [0, 250, 0, 250]);
  // All snow, or none, for the pass: the photo moves nothing.
  assert.deepEqual(snow(1), [250, 250, 250, 250]);
  assert.deepEqual(snow(0), [0, 0, 0, 0]);
});

test('a tile box is in Web Mercator metres, west to north', () => {
  assert.equal(tileBbox(0, 0, 0), '-20037508.34,-20037508.34,20037508.34,20037508.34');
  assert.equal(tileBbox(1, 1, 0), '0.00,0.00,20037508.34,20037508.34');
});

test('passage_hours_reach_the_whole_lines_time_and_count_no_climb_in_a_flat_wiggle', () => {
  // 4 km on the flat, then 900 m up over 2 km.
  const d = [0, 2000, 4000, 5000, 6000];
  const e = [1000, 1003, 1001, 1450, 1900];
  const hours = passageHours(d, e, 'hike');
  assert.deepEqual(hours.slice(0, 3), [0, 0.5, 1], 'a 3 m wiggle is no climb');
  assert.equal(hours.at(-1), estimateHours(6000, 900, 0, 'hike'));
  assert.ok(
    hours.every((h, i) => i === 0 || h >= hours[i - 1]!),
    'time only goes forward',
  );
});

test('a couloir reads as its steep run: mean slope over its length, and its steepest', () => {
  // 20 m steps: flat approach, 8 samples at 45-55 degrees, a short 35 degree step after a flat gap.
  const slopes = [10, 12, 45, 50, 55, 52, 48, 46, 47, 45, 15, 10, 10, 35, 36, 10];
  const samples = slopes.map((slope, i) => ({ d: i * 20, slope, part: 0 }));
  const [couloir, step] = steepStretches(samples, 30);
  assert.ok(couloir && step);
  assert.equal(couloir.length, 160);
  assert.equal(couloir.max, 55);
  assert.equal(Math.round(couloir.mean), 49);
  assert.equal(step.length, 40);
  assert.deepEqual(steepStretches(samples, 60), []);
});

test('steep runs never join across two parts of a line', () => {
  const samples = [
    { d: 0, slope: 40, part: 0 },
    { d: 10, slope: 40, part: 1 },
  ];
  assert.equal(steepStretches(samples, 30, { max: 5 }).length, 2);
});

test('a line drawn in a few clicks has its points hundreds of metres apart, a GPS track tens', () => {
  const sketch: [number, number][] = [
    [6.95, 45.93],
    [6.955, 45.935],
    [6.96, 45.94],
  ];
  const track: [number, number][] = Array.from({ length: 50 }, (_, i) => [6.95 + i * 0.0002, 45.93 + i * 0.0002]);
  assert.ok(pointGap([sketch]) > 600);
  assert.ok(pointGap([track]) < 30);
  assert.equal(pointGap([[[6.95, 45.93]]]), 0);
});
