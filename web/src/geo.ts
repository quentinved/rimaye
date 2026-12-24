// Pure geo helpers: no DOM, no network, so they run in the browser and under `node --test`.
import type { DocGeometry } from './types.ts';

/** A position as GeoJSON writes it: [longitude, latitude], sometimes with an elevation in metres. */
export type Coord = readonly [lng: number, lat: number, ele?: number];
/** A position this module returns: always exactly [longitude, latitude]. */
export type LngLat = [lng: number, lat: number];
/** A recorded point: longitude, latitude, altitude in metres, seconds since 1970; null where the file has none. */
export type TracePoint = [lon: number, lat: number, ele: number | null, time: number | null];
/** The way a slope faces: one of the eight compass sectors. */
export type Aspect = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';
/** How the planner moves: what a leg is routed and timed for. */
export type Discipline = 'hike' | 'run' | 'mtb' | 'skitour' | 'snowshoe';
/** Elevations in metres, one per pixel of a square terrain tile, row by row. */
export type Grid = Float32Array;
/** Pixels ready for an ImageData: red, green, blue, alpha per pixel. */
export type Rgba = Uint8ClampedArray<ArrayBuffer>;
export type Rgb = readonly [red: number, green: number, blue: number];

/** A point along a line, `d` metres from its start. */
export interface Along {
  lng: number;
  lat: number;
  d: number;
}

/** A point of an elevation profile: the terrain under the line, and which continuous piece it belongs to. */
export interface ProfileSample extends Along {
  e: number;
  slope: number;
  aspect?: Aspect;
  part: number;
}

export interface ClimbStats {
  gain: number;
  loss: number;
  min: number;
  max: number;
}

export interface LineGrades {
  climbAvg: number;
  climbMax: number;
  descentMax: number;
}

/** A stretch of a line over terrain steeper than a limit, described at its steepest point. */
export interface Crux {
  part: number;
  from: number;
  to: number;
  slope: number;
  lng: number;
  lat: number;
  e: number;
  aspect?: Aspect;
}

/** A tile and the pixel inside it that a position falls on. */
export interface TilePixel {
  x: number;
  y: number;
  px: number;
  py: number;
}

/** The custom terrain layer: slope in degrees, aspects as a bit mask over ASPECTS, elevation in metres. */
export interface TerrainFilter {
  smin: number;
  smax: number;
  mask: number;
  emin: number;
  emax: number;
}

export interface SlopeClass {
  min: number;
  max: number;
  rgb: Rgb;
}

export interface SunPosition {
  azimuth: number;
  altitude: number;
}

/** Minutes after local midnight; null in polar day or night. */
export interface SunTimes {
  rise: number | null;
  set: number | null;
}

export interface GpxTrack {
  name: string;
  coords: LngLat[];
}

const EARTH_RADIUS = 6371008.8; // the mean radius, for distances on the ground
/** Metres around the equator as Web Mercator has it (2π × 6,378,137): the map's scale, not the ground's. */
export const EARTH_CIRCUMFERENCE = 40075016.686;
export const rad = (degrees: number): number => (degrees * Math.PI) / 180;
export const deg = (radians: number): number => (radians * 180) / Math.PI;

/** Web Mercator: the world 0 to 1 from west to east (x) and from north to south (y), and back. */
export const mercX = (lng: number): number => (lng + 180) / 360;
export const mercY = (lat: number): number => 0.5 - Math.log(Math.tan(Math.PI / 4 + rad(lat) / 2)) / (2 * Math.PI);
export const mercLng = (x: number): number => x * 360 - 180;
export const mercLat = (y: number): number => deg(Math.atan(Math.sinh(Math.PI * (1 - 2 * y))));

// A Camptocamp activity as the discipline its line is timed and drawn for.
const DISCIPLINE_OF: Record<string, Discipline | undefined> = {
  skitouring: 'skitour',
  snowshoeing: 'snowshoe',
  mountain_biking: 'mtb',
  hiking: 'hike',
};
/** Undefined for an activity the planner has no discipline for (climbing, via ferrata...). */
export const disciplineOf = (activity: string | null | undefined): Discipline | undefined =>
  DISCIPLINE_OF[activity ?? ''];

/** "45.9763, 7.6586" as a position, latitude first, the way people copy one; null for any other text. */
export function parseLatLon(text: string): { lat: number; lon: number } | null {
  const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,; ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(text);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  return Math.abs(lat) > 85 || Math.abs(lon) > 180 ? null : { lat, lon };
}

/** The continuous pieces of a document's line; none for one that is only a point. */
export const lineParts = (g: DocGeometry | null | undefined): LngLat[][] =>
  !g ? [] : g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];

export function haversine([lon1, lat1]: Coord, [lon2, lat2]: Coord): number {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.sqrt(a));
}

export function lineLength(coords: readonly Coord[]): number {
  let d = 0;
  let from: Coord | undefined;
  for (const to of coords) {
    if (from) d += haversine(from, to);
    from = to;
  }
  return d;
}

// Points every `step` metres along the line (plus the last vertex), each with its distance from the start.
export function resample(coords: readonly Coord[], step: number): Along[] {
  let a = coords[0];
  if (!a) return [];
  const out: Along[] = [{ lng: a[0], lat: a[1], d: 0 }];
  let travelled = 0;
  let next = step;
  for (let i = 1; i < coords.length; i++) {
    const b = coords[i]!;
    const seg = haversine(a, b);
    while (seg > 0 && next <= travelled + seg) {
      const t = (next - travelled) / seg;
      out.push({ lng: a[0] + (b[0] - a[0]) * t, lat: a[1] + (b[1] - a[1]) * t, d: next });
      next += step;
    }
    travelled += seg;
    a = b;
  }
  if (out[out.length - 1]!.d < travelled) out.push({ lng: a[0], lat: a[1], d: travelled });
  return out;
}

// Ascent/descent with a dead band so DEM noise does not inflate the totals.
export function climbStats(elevations: readonly number[], threshold = 4): ClimbStats {
  const valid = elevations.filter((e) => Number.isFinite(e));
  let ref = valid[0];
  if (ref === undefined) return { gain: 0, loss: 0, min: 0, max: 0 };
  let gain = 0;
  let loss = 0;
  for (const e of valid) {
    const d = e - ref;
    if (d >= threshold) {
      gain += d;
      ref = e;
    } else if (d <= -threshold) {
      loss -= d;
      ref = e;
    }
  }
  return { gain, loss, min: Math.min(...valid), max: Math.max(...valid) };
}

/** The ascent done at each sample of a profile, counted as `climbStats` counts it (the same dead band, from
 *  the start of each piece), so the last value is the line's ascent. */
export function climbedSoFar(samples: readonly Pick<ProfileSample, 'e' | 'part'>[], threshold = 4): number[] {
  let gain = 0;
  let ref: number | undefined;
  let part: number | undefined;
  return samples.map(({ e, part: p }) => {
    if (p !== part) [part, ref] = [p, undefined];
    if (!Number.isFinite(e)) return gain;
    ref ??= e;
    const d = e - ref;
    if (d >= threshold) {
      gain += d;
      ref = e;
    } else if (d <= -threshold) ref = e;
    return gain;
  });
}

/** Hours from the start to each sample of a line at the activity's pace (estimateHours): `d` the distance along
 *  it, `e` the height of each sample, its climbs and drops counted with climbStats' dead band. */
export function passageHours(
  d: readonly number[],
  e: readonly number[],
  activity: Discipline,
  threshold = 4,
): number[] {
  let gain = 0;
  let loss = 0;
  let ref: number | undefined;
  return d.map((at, i) => {
    const h = e[i];
    if (h !== undefined && Number.isFinite(h)) {
      ref ??= h;
      if (h - ref >= threshold) [gain, ref] = [gain + h - ref, h];
      else if (ref - h >= threshold) [loss, ref] = [loss + ref - h, h];
    }
    return estimateHours(at, gain, loss, activity);
  });
}

// Hours. Hike: DIN 33466 (4 km/h, 300 m/h up, 500 m/h down); snowshoes a quarter slower, running twice as
// fast. Ski tour: Munter, 4 units/h skinning up and 10 skiing down, the way split as the climb and the
// drop are. MTB: 12 km/h + 600 m/h of climbing.
export function estimateHours(distanceM: number, gain: number, loss: number, activity: Discipline): number {
  const km = distanceM / 1000;
  if (activity === 'skitour') {
    const up = gain + loss > 0 ? gain / (gain + loss) : 1;
    return (km * up + gain / 100) / 4 + (km * (1 - up) + loss / 100) / 10;
  }
  if (activity === 'mtb') return km / 12 + gain / 600;
  const horizontal = km / 4;
  const vertical = gain / 300 + loss / 500;
  const walk = Math.max(horizontal, vertical) + Math.min(horizontal, vertical) / 2;
  return activity === 'run' ? walk / 2 : activity === 'snowshoe' ? walk * 1.25 : walk;
}

// Steepness as a grade: rise over run, in percent (45° = 100 %).
export const gradePct = (deg: number): number => Math.tan(rad(deg)) * 100;
export const formatSlope = (deg: number): string => `${Math.round(deg)}° · ${Math.round(gradePct(deg))} %`;

// "1 000–2 500 m", "2 000 m+", "jusqu’à 30°", "Indifférent": a range whose open ends are null.
export function formatRange(
  a: number | null | undefined,
  b: number | null | undefined,
  unit: string,
  fmt: (v: number) => string = (v) => Math.round(v).toLocaleString('fr-FR'),
): string {
  if (a == null) return b == null ? 'Indifférent' : `jusqu’à ${fmt(b)}${unit}`;
  if (b == null) return `${fmt(a)}${unit}+`;
  return `${fmt(a)}–${fmt(b)}${unit}`;
}
// An open lower end is flat ground: the grade side reads from 0 %.
export const formatSlopeRange = (a: number | null | undefined, b: number | null | undefined): string =>
  `${formatRange(a, b, '°')} · ${formatRange(gradePct(a ?? 0), b == null ? null : gradePct(b), ' %')}`;

// Gradient of the line itself in percent (rise over horizontal run), what hikers and riders read: average
// while climbing, steepest climb and steepest descent. Read over windows of at least `window` metres so DEM
// noise between close samples makes no fake spikes; windows never span two parts.
export function lineGrades(
  samples: readonly Pick<ProfileSample, 'd' | 'e' | 'part'>[],
  window = 50,
  flat = 2,
): LineGrades {
  let maxUp = 0;
  let maxDown = 0;
  let j = 0;
  for (const [i, a] of samples.entries()) {
    j = Math.max(j, i);
    let b = samples[j];
    while (b && b.part === a.part && b.d - a.d < window) b = samples[++j];
    if (!b || b.part !== a.part) continue;
    const g = ((b.e - a.e) / (b.d - a.d)) * 100;
    maxUp = Math.max(maxUp, g);
    maxDown = Math.max(maxDown, -g);
  }
  // Average: back-to-back windows that climb; flat ground (DEM noise) does not dilute it.
  let rise = 0;
  let run = 0;
  let a: (typeof samples)[number] | undefined;
  for (const b of samples) {
    if (a?.part !== b.part) a = b;
    if (b.d - a.d < window) continue;
    if (((b.e - a.e) / (b.d - a.d)) * 100 > flat) {
      rise += b.e - a.e;
      run += b.d - a.d;
    }
    a = b;
  }
  return { climbAvg: run ? (rise / run) * 100 : 0, climbMax: maxUp, descentMax: maxDown };
}

/** Metres of a line over terrain steeper than `limit` degrees: a step counts when either of its ends is. */
export function steepLength(samples: readonly Pick<ProfileSample, 'd' | 'slope' | 'part'>[], limit: number): number {
  let over = 0;
  let a: (typeof samples)[number] | undefined;
  for (const b of samples) {
    if (a?.part === b.part && Math.max(a.slope, b.slope) > limit) over += b.d - a.d;
    a = b;
  }
  return over;
}

// The stretches of a line that cross terrain steeper than `limit` degrees, the steepest first, at most
// `max`: where to look twice. Stretches less than `join` metres apart count as one.
export function cruxes(
  samples: readonly ProfileSample[],
  limit: number,
  { max = 3, join = 40 }: { max?: number; join?: number } = {},
): Crux[] {
  const out: Crux[] = [];
  let cur: Crux | null = null;
  for (const s of samples) {
    if (!(s.slope > limit)) continue;
    if (cur && s.part === cur.part && s.d - cur.to <= join) cur.to = s.d;
    else
      out.push(
        (cur = { part: s.part, from: s.d, to: s.d, slope: 0, lng: s.lng, lat: s.lat, e: s.e, aspect: s.aspect }),
      );
    if (s.slope > cur.slope)
      Object.assign(cur, { slope: s.slope, lng: s.lng, lat: s.lat, e: s.e, aspect: s.aspect } satisfies Partial<Crux>);
  }
  // One steep sample is one step of the line: count it as that long, not as nothing.
  const first = samples[0];
  const last = samples.at(-1);
  const step = first && last && samples.length > 1 ? (last.d - first.d) / (samples.length - 1) : 0;
  return out
    .map((c) => ({ ...c, to: Math.max(c.to, c.from + step) }))
    .sort((a, b) => b.slope - a.slope)
    .slice(0, max);
}

/** A run of a line over steep terrain: its length in metres, the mean slope under it and the steepest (degrees). */
export interface Stretch {
  length: number;
  mean: number;
  max: number;
}

// The runs of a line over terrain steeper than `limit` degrees, the longest first, at most `max`: "48° over
// 850 m" says more about a couloir than its steepest point. Runs less than `join` metres apart count as one.
export function steepStretches(
  samples: readonly Pick<ProfileSample, 'd' | 'slope' | 'part'>[],
  limit: number,
  { max = 2, join = 40 }: { max?: number; join?: number } = {},
): Stretch[] {
  const first = samples[0];
  const last = samples.at(-1);
  const step = first && last && samples.length > 1 ? (last.d - first.d) / (samples.length - 1) : 0;
  const runs: { part: number; from: number; to: number; sum: number; n: number; max: number }[] = [];
  for (const s of samples) {
    if (!(s.slope > limit)) continue;
    const run = runs.at(-1);
    if (run && run.part === s.part && s.d - run.to <= join) {
      run.to = s.d;
      run.sum += s.slope;
      run.n++;
      run.max = Math.max(run.max, s.slope);
    } else runs.push({ part: s.part, from: s.d, to: s.d, sum: s.slope, n: 1, max: s.slope });
  }
  return runs
    .map((r) => ({ length: r.to - r.from + step, mean: r.sum / r.n, max: r.max }))
    .sort((a, b) => b.length - a.length)
    .slice(0, max);
}

/** The mean distance between a line's points, in metres: tens on a GPS track, hundreds on a line drawn in a few
 *  clicks. 0 for a line of one point. */
export function pointGap(parts: readonly (readonly Coord[])[]): number {
  const gaps = parts.reduce((n, p) => n + Math.max(0, p.length - 1), 0);
  return gaps ? parts.reduce((m, p) => m + lineLength(p), 0) / gaps : 0;
}

// ---- A line in a link ----

// A line as text safe in a URL: per part its point count, then each point as the difference from the one
// before in 1e-5 degrees (about a metre), zigzag varints, base64url.
export function encodeLine(parts: readonly (readonly Coord[])[]): string {
  const bytes: number[] = [];
  const put = (v: number): void => {
    let n = v < 0 ? -2 * v - 1 : 2 * v; // zigzag
    while (n >= 128) {
      bytes.push((n % 128) + 128);
      n = Math.floor(n / 128);
    }
    bytes.push(n);
  };
  let x = 0;
  let y = 0;
  for (const part of parts) {
    put(part.length);
    for (const [lng, lat] of part) {
      const nx = Math.round(lng * 1e5);
      const ny = Math.round(lat * 1e5);
      put(nx - x);
      put(ny - y);
      x = nx;
      y = ny;
    }
  }
  // In slices: a long line has more bytes than a call takes arguments (65,536 in Safari).
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.slice(i, i + 8192));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// The reverse; null when the text is not a line.
export function decodeLine(text: string): LngLat[][] | null {
  let bytes: number[];
  try {
    bytes = [...atob(text.replace(/-/g, '+').replace(/_/g, '/'))].map((c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  let at = 0;
  const get = (): number => {
    let n = 0;
    let mul = 1;
    for (;;) {
      const b = bytes[at++];
      if (b === undefined) throw new RangeError('cut short');
      n += (b % 128) * mul;
      if (b < 128) break;
      mul *= 128;
    }
    return n % 2 ? -(n + 1) / 2 : n / 2;
  };
  const parts: LngLat[][] = [];
  let x = 0;
  let y = 0;
  try {
    while (at < bytes.length) {
      const count = get();
      if (count < 0 || count > 200000) return null;
      const part: LngLat[] = [];
      for (let i = 0; i < count; i++) {
        x += get();
        y += get();
        part.push([x / 1e5, y / 1e5]);
      }
      parts.push(part);
    }
  } catch {
    return null;
  }
  return parts.every((p) => p.every(([lng, lat]) => Math.abs(lng) <= 180 && Math.abs(lat) <= 90)) ? parts : null;
}

export function formatDuration(hours: number): string {
  const total = Math.round(hours * 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h === 0 ? `${m} min` : `${h} h ${String(m).padStart(2, '0')}`;
}

// ---- Slippy tiles and terrain (Terrarium-encoded DEM tiles) ----

export function lngLatToTile(lng: number, lat: number, z: number, size = 256): TilePixel {
  const x = mercX(lng) * 2 ** z;
  const y = mercY(lat) * 2 ** z;
  const tx = Math.floor(x);
  const ty = Math.floor(y);
  return {
    x: tx,
    y: ty,
    px: Math.min(size - 1, Math.floor((x - tx) * size)),
    py: Math.min(size - 1, Math.floor((y - ty) * size)),
  };
}

export const tileCenterLat = (y: number, z: number): number => mercLat((y + 0.5) / 2 ** z);

export function metersPerPixel(lat: number, z: number, size = 256): number {
  return (EARTH_CIRCUMFERENCE * Math.cos(rad(lat))) / (size * 2 ** z);
}

/** A tile's box in Web Mercator metres, "west,south,east,north", as image services take it. */
export function tileBbox(z: number, x: number, y: number): string {
  const side = EARTH_CIRCUMFERENCE / 2 ** z;
  const west = x * side - EARTH_CIRCUMFERENCE / 2;
  const north = EARTH_CIRCUMFERENCE / 2 - y * side;
  return [west, north - side, west + side, north].map((v) => v.toFixed(2)).join(',');
}

/** The box [west, south, east, north] of a map seen flat from above: `width` × `height` pixels around its
 *  centre at `zoom` (512 px tiles), times `factor`, never further than `capKm` from the centre and never
 *  nearer than `floorKm`. */
export function flatViewBox(
  lng: number,
  lat: number,
  zoom: number,
  width: number,
  height: number,
  factor: number,
  capKm: number,
  floorKm = 0,
): [west: number, south: number, east: number, north: number] {
  const mpp = metersPerPixel(lat, zoom, 512);
  const half = (px: number): number => Math.max(floorKm * 1000, Math.min(capKm * 1000, (mpp * px * factor) / 2));
  const halfWidth = half(width);
  const halfHeight = half(height);
  const dLat = halfHeight / 111320;
  const dLng = halfWidth / (111320 * Math.cos(rad(lat)));
  return [lng - dLng, Math.max(-85, lat - dLat), lng + dLng, Math.min(85, lat + dLat)];
}

export function decodeTerrarium(rgba: ArrayLike<number>): Grid {
  const dem = new Float32Array(rgba.length / 4);
  for (let i = 0; i < dem.length; i++) {
    dem[i] = rgba[i * 4]! * 256 + rgba[i * 4 + 1]! + rgba[i * 4 + 2]! / 256 - 32768;
  }
  return dem;
}

/** Elevations back to Terrarium pixels: the `size` × `size` middle of a grid with `pad` more pixels all round. */
export function encodeTerrarium(dem: Grid, size: number, pad = 0): Rgba {
  const side = size + 2 * pad;
  const out = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const v = Math.min(65535.996, Math.max(0, dem[(y + pad) * side + x + pad]! + 32768));
      const i = (y * size + x) * 4;
      // Floored: a clamped array rounds, which would carry a metre into the next 256.
      out[i] = Math.floor(v / 256);
      out[i + 1] = Math.floor(v) % 256;
      out[i + 2] = Math.floor((v % 1) * 256);
      out[i + 3] = 255;
    }
  return out;
}

// One quadrant (qx, qy in 0..1) of a size×size grid, scaled up to size×size with bilinear interpolation:
// a child tile made from its parent where finer data does not exist.
export function upsampleQuadrant(src: Grid, size: number, qx: number, qy: number): Grid {
  const out = new Float32Array(size * size);
  const half = size / 2;
  const at = (x: number, y: number): number => src[Math.min(size - 1, y) * size + Math.min(size - 1, x)]!;
  for (let y = 0; y < size; y++) {
    const sy = qy * half + (y + 0.5) / 2 - 0.5;
    const y0 = Math.max(0, Math.floor(sy));
    const fy = Math.max(0, sy - y0);
    for (let x = 0; x < size; x++) {
      const sx = qx * half + (x + 0.5) / 2 - 0.5;
      const x0 = Math.max(0, Math.floor(sx));
      const fx = Math.max(0, sx - x0);
      const top = at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx;
      const bottom = at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx;
      out[y * size + x] = top * (1 - fy) + bottom * fy;
    }
  }
  return out;
}

// Elevation change per metre east (dx) and per metre south (dy, rows go down) at one DEM pixel: central
// differences, one-sided on the grid's edge, each over the span it really covers.
function gradientAt(dem: Grid, size: number, x: number, y: number, cell: number): [dx: number, dy: number] {
  const [x0, x1] = [Math.max(0, x - 1), Math.min(size - 1, x + 1)];
  const [y0, y1] = [Math.max(0, y - 1), Math.min(size - 1, y + 1)];
  return [
    (dem[y * size + x1]! - dem[y * size + x0]!) / ((x1 - x0) * cell),
    (dem[y1 * size + x]! - dem[y0 * size + x]!) / ((y1 - y0) * cell),
  ];
}

// Terrain slope in degrees at one DEM pixel.
export function slopeAt(dem: Grid, size: number, x: number, y: number, cell: number): number {
  const [dx, dy] = gradientAt(dem, size, x, y, cell);
  return deg(Math.atan(Math.hypot(dx, dy)));
}

// Aspects in compass order; a sector's index is its bit in an aspect mask.
export const ASPECTS: readonly Aspect[] = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
// On screen west is O (ouest); the values stay as Camptocamp sends them.
const WEST: Record<string, string> = { SW: 'SO', W: 'O', NW: 'NO' };
/** An aspect as people read it. */
export const aspectLabel = (a: string): string => WEST[a] ?? a;

/** The camera bearing that looks at a face from in front of it (a W face is seen from the west, looking east),
 *  from the aspects a route lists; null when there are none or they cancel out (a ridge facing every way). */
export function facing(aspects: readonly string[] | null | undefined): number | null {
  let [x, y] = [0, 0];
  for (const a of aspects ?? []) {
    const i = ASPECTS.indexOf(a as Aspect);
    if (i < 0) continue;
    x += Math.sin(rad(i * 45));
    y += Math.cos(rad(i * 45));
  }
  return Math.hypot(x, y) < 0.5 ? null : Math.round(deg(Math.atan2(x, y)) + 540) % 360;
}

/** A point of a line and the terrain under it: height in metres (NaN where the model has a hole), slope in degrees. */
export interface GroundPoint {
  lng: number;
  lat: number;
  e: number;
  slope: number;
  aspect?: Aspect;
}

/** The camera bearing that shows a line whose route lists no aspect: in front of the slope when most of the steep
 *  ground under it faces one way, else across the line, from the side nearer `current`; null for a round line. */
export function viewBearing(points: readonly GroundPoint[], current: number): number | null {
  const first = points[0];
  if (!first) return null;
  let [x, y, steep] = [0, 0, 0];
  for (const p of points) {
    if (!(p.slope >= 20) || !p.aspect) continue;
    const a = rad(ASPECTS.indexOf(p.aspect) * 45);
    x += Math.sin(a);
    y += Math.cos(a);
    steep++;
  }
  if (steep >= points.length / 4 && Math.hypot(x, y) >= 0.6 * steep)
    return Math.round(deg(Math.atan2(x, y)) + 540) % 360;
  // The line's long axis, from the spread of its points (east, north).
  const k = Math.cos(rad(first.lat));
  const xs = points.map((p) => (p.lng - first.lng) * k);
  const ys = points.map((p) => p.lat - first.lat);
  const mx = xs.reduce((s, v) => s + v, 0) / xs.length;
  const my = ys.reduce((s, v) => s + v, 0) / ys.length;
  let [sxx, syy, sxy] = [0, 0, 0];
  for (const [i, xv] of xs.entries()) {
    const [dx, dy] = [xv - mx, ys[i]! - my];
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  const [mean, spread] = [(sxx + syy) / 2, Math.hypot((sxx - syy) / 2, sxy)];
  if (!(mean > 0) || mean - spread > 0.3 * (mean + spread)) return null;
  const axis = 90 - deg(Math.atan2(2 * sxy, sxx - syy) / 2);
  const off = (b: number): number => Math.abs(((b - current + 540) % 360) - 180);
  const [a, b] = [(axis + 450) % 360, (axis + 270) % 360];
  return Math.round(off(a) <= off(b) ? a : b) % 360;
}

/** Pixels from each edge of the map. */
export interface Margins {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** The map a line is framed on: its camera's angles and MapLibre's vertical field of view in degrees, its size, the
 *  camera padding (the camera aims at the middle of what it leaves) and the box the line has to fit in. */
export interface FrameView {
  bearing: number;
  pitch: number;
  fov: number;
  width: number;
  height: number;
  padding: Margins;
  box: Margins;
  maxZoom: number;
}

/** The centre and zoom that fit a line in the box with its relief: on a tilted map a face that climbs toward the
 *  camera rises up the screen, past the top of a box fitted on flat ground. MapLibre keeps its centre on the
 *  terrain, so the centre is where the line of sight meets the ground, which `ground` gives the height of at any spot. */
export async function frameRelief(
  points: readonly GroundPoint[],
  v: FrameView,
  ground: (at: LngLat[]) => Promise<readonly number[]>,
): Promise<{ center: LngLat; zoom: number } | null> {
  const first = points[0];
  const [bw, bh] = [v.width - v.box.left - v.box.right, v.height - v.box.top - v.box.bottom];
  if (!first || bw <= 0 || bh <= 0) return null;
  const known = points.map((p) => p.e).filter(Number.isFinite);
  const level = known.length ? known.reduce((s, e) => s + e, 0) / known.length : 0;
  const m = (Math.PI / 180) * EARTH_RADIUS;
  const k = Math.cos(rad(first.lat));
  const [sb, cb] = [Math.sin(rad(v.bearing)), Math.cos(rad(v.bearing))];
  const [sp, cp] = [Math.sin(rad(v.pitch)), Math.cos(rad(v.pitch))];
  // Metres across the view (l) and along it on the ground (f).
  const local = points.map((p) => {
    const [east, north] = [(p.lng - first.lng) * m * k, (p.lat - first.lat) * m];
    return { l: east * cb - north * sb, f: east * sb + north * cb, e: Number.isFinite(p.e) ? p.e : level };
  });
  const lngLat = (l: number, f: number): LngLat => [
    first.lng + (l * cb + f * sb) / (m * k),
    first.lat + (f * cb - l * sb) / m,
  ];
  const focal = v.height / 2 / Math.tan(rad(v.fov) / 2);
  const [cx, cy] = [
    (v.padding.left + v.width - v.padding.right) / 2,
    (v.padding.top + v.height - v.padding.bottom) / 2,
  ];
  const [bx, by] = [(v.box.left + v.width - v.box.right) / 2, (v.box.top + v.height - v.box.bottom) / 2];
  const nearest = focal * metersPerPixel(first.lat, v.maxZoom, 512);
  const avg = (of: (p: (typeof local)[number]) => number): number =>
    local.reduce((s, p) => s + of(p), 0) / local.length;
  const range = (of: (p: (typeof local)[number]) => number): number =>
    Math.max(...local.map(of)) - Math.min(...local.map(of));
  const aim = { l: avg((p) => p.l), f: avg((p) => p.f), e: avg((p) => p.e) };
  let dist = Math.max(nearest, focal * Math.max(range((p) => p.l) / bw, range((p) => p.f * cp + p.e * sp) / bh));
  // Perspective draws the near end larger than the far one: aim and distance settle over a few rounds.
  for (let round = 0; round < 16; round++) {
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const p of local) {
      const [f, u] = [p.f - aim.f, p.e - aim.e];
      const depth = Math.max(dist / 20, dist + f * sp - u * cp);
      const [x, y] = [cx + (focal * (p.l - aim.l)) / depth, cy - (focal * (f * cp + u * sp)) / depth];
      [x0, x1, y0, y1] = [Math.min(x0, x), Math.max(x1, x), Math.min(y0, y), Math.max(y1, y)];
    }
    aim.l += (((x0 + x1) / 2 - bx) * dist) / focal;
    const up = ((by - (y0 + y1) / 2) * dist) / focal;
    aim.f += up * cp;
    aim.e += up * sp;
    dist = Math.max(nearest, dist * Math.sqrt(Math.max((x1 - x0) / bw, (y1 - y0) / bh)));
  }
  const eye = { f: aim.f - dist * sp, e: aim.e + dist * cp };
  const steps = Array.from({ length: 30 }, (_, i) => dist * (0.25 + i * 0.1));
  const heights = await ground(steps.map((t) => lngLat(aim.l, eye.f + t * sp)));
  let hit = dist;
  let last: { t: number; above: number } | null = null;
  for (const [i, t] of steps.entries()) {
    const above = eye.e - t * cp - (heights[i] ?? NaN);
    if (!Number.isFinite(above)) continue;
    if (above <= 0) {
      hit = last ? last.t + ((t - last.t) * last.above) / (last.above - above) : t;
      break;
    }
    last = { t, above };
  }
  const center = lngLat(aim.l, eye.f + hit * sp);
  return { center, zoom: Math.min(v.maxZoom, Math.log2((metersPerPixel(center[1], 0, 512) * focal) / hit)) };
}

// The way the ground faces (downhill), as an index into ASPECTS.
export function aspectAt(dem: Grid, size: number, x: number, y: number, cell: number): number {
  const [dx, dy] = gradientAt(dem, size, x, y, cell);
  const bearing = deg(Math.atan2(-dx, dy)); // downhill: west when rising east, north when rising south
  return Math.round((bearing + 360) / 45) % 8;
}

/** Metres of blur radius before a slope is read: terrain taken over ~25 m, as IGN's slope map does. On 1 m
 *  LiDAR every boulder would otherwise light up as a 45° slope. */
export const SLOPE_SCALE_M = 12;

// Box blur of radius r pixels (separable, clamped edges) over a grid `size` wide and `rows` high.
export function boxBlur(src: Grid, size: number, r: number, rows = size): Grid {
  if (r < 1) return src;
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const pass = (from: Grid, to: Grid, horizontal: boolean): void => {
    const lines = horizontal ? rows : size;
    const length = horizontal ? size : rows;
    for (let a = 0; a < lines; a++) {
      let sum = 0;
      const get = (b: number): number => {
        const c = Math.min(length - 1, Math.max(0, b));
        return horizontal ? from[a * size + c]! : from[c * size + a]!;
      };
      for (let b = -r; b <= r; b++) sum += get(b);
      for (let b = 0; b < length; b++) {
        to[horizontal ? a * size + b : b * size + a] = sum / (2 * r + 1);
        sum += get(b + r + 1) - get(b - r);
      }
    }
  };
  pass(src, tmp, true);
  pass(tmp, out, false);
  return out;
}

// Slope (or aspect) of every pixel of a grid `size` wide, but the `pad` pixels along each edge: those are the
// neighbouring tiles' ground, there for the blur and the gradient to read past the tile's own edge.
export function slopeGrid(dem: Grid, size: number, cell: number, pad = 0): Grid {
  const inner = size - 2 * pad;
  const out = new Float32Array(inner * inner);
  for (let y = 0; y < inner; y++)
    for (let x = 0; x < inner; x++) out[y * inner + x] = slopeAt(dem, size, x + pad, y + pad, cell);
  return out;
}

export function aspectGrid(dem: Grid, size: number, cell: number, pad = 0): Uint8Array {
  const inner = size - 2 * pad;
  const out = new Uint8Array(inner * inner);
  for (let y = 0; y < inner; y++)
    for (let x = 0; x < inner; x++) out[y * inner + x] = aspectAt(dem, size, x + pad, y + pad, cell);
  return out;
}

// Custom terrain layer: one colour where slope (deg), aspect (bit mask over ASPECTS) and elevation (m) all match.
export const FILTER_RGB: Rgb = [94, 92, 230];
export function filterRGBA(
  dem: Grid,
  slopes: Grid,
  aspects: Uint8Array,
  { smin, smax, mask, emin, emax }: TerrainFilter,
): Rgba {
  const out = new Uint8ClampedArray(dem.length * 4);
  for (let i = 0; i < dem.length; i++) {
    const s = slopes[i]!;
    const e = dem[i]!;
    if (s < smin || s > smax || e < emin || e > emax || !(mask & (1 << aspects[i]!))) continue;
    out.set(FILTER_RGB, i * 4);
    out[i * 4 + 3] = 255;
  }
  return out;
}

// Avalanche-terrain classes, with the colours of IGN's official slope map, so both read the same.
export const SLOPE_CLASSES: readonly SlopeClass[] = [
  { min: 30, max: 35, rgb: [242, 229, 0] },
  { min: 35, max: 40, rgb: [243, 148, 25] },
  { min: 40, max: 45, rgb: [232, 0, 0] },
  { min: 45, max: 90, rgb: [200, 137, 187] },
];

export function slopeClass(deg: number): SlopeClass | null {
  return SLOPE_CLASSES.find((c) => deg >= c.min && deg < c.max) ?? null;
}

export function slopeRGBA(slopes: Grid): Rgba {
  const out = new Uint8ClampedArray(slopes.length * 4);
  for (let i = 0; i < slopes.length; i++) {
    const c = slopeClass(slopes[i]!);
    if (!c) continue;
    out.set(c.rgb, i * 4);
    out[i * 4 + 3] = 255;
  }
  return out;
}

// ---- Snow ----

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** How much of a satellite pixel is snow, 0 to 1, from its green and short-wave infrared reflectance (0–1);
 *  NaN where a cloud hides the ground. Snow is bright in green and dark in the infrared, cloud is bright in both. */
export function snowCover(green: number, swir: number): number {
  if (green > 0.3 && swir > 0.2) return NaN;
  const ndsi = green + swir > 0 ? (green - swir) / (green + swir) : 0;
  // Fraction from NDSI as MODIS maps it (Salomonson & Appel 2004). Open water has a high NDSI too, but reflects
  // under a tenth of the green: the floor leaves lakes out and keeps snow in shadow.
  return clamp01(1.45 * ndsi - 0.01) * clamp01((green - 0.05) / 0.04);
}

/** How white to paint each pixel of a pass's picture (RGBA: green, infrared, infrared, from 0 to `bright`), 0 to 1,
 *  NaN where the pass did not reach or saw cloud. Sharper than the cover itself: a forest with snow under its trees is
 *  a dark forest from above, not a white veil, and a snowfield is white to its edge. */
export function seenSnow(px: ArrayLike<number>, bright: number): Grid {
  const out = new Float32Array(px.length / 4);
  for (let i = 0; i < out.length; i++) {
    const cover = px[i * 4 + 3]! < 200 ? NaN : snowCover(px[i * 4]! / bright, px[i * 4 + 1]! / bright);
    const t = clamp01((cover - 0.4) / 0.35);
    out[i] = t * t * (3 - 2 * t);
  }
  return out;
}

/** Late winter, mid-February to the end of March (YYYY-MM-DD, both days in): the deepest snow of the year, under a
 *  sun higher than January's, which leaves fewer north faces in a shade too deep to read. */
export const lateWinter = (year: number): [from: string, to: string] => [`${year}-02-15`, `${year}-03-31`];

/** The year of the last late winter that is over on day `d`. */
export const lateWinterYear = (d: Date): number => (d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1);

// The snow's edge. A pass sees 10 to 20 m at a time, the photo under the snow half a metre: painted as the pass
// saw it, a snowfield ends in a white haze thirty metres wide over sharp trees. So the pass says how much of the
// ground around a pixel is under snow, and the photo says which of it: the ground lighter than what surrounds it
// (a clearing, a piste, scree) before the darker (tree crowns, their shade).
const SNOW_GUIDE = 0.9; // how far the photo moves the edge: under 1, so all snow or all bare for the pass stays so
const SNOW_EDGE = 0.1; // the share of the cover an edge takes to go from clear to white: a couple of metres

/** How much lighter (up to 0.5) or darker (down to -0.5) each pixel of a photo (RGBA, `size` a side) is than the
 *  ground within `r` pixels of it. */
export function photoContrast(photo: ArrayLike<number>, size: number, r: number): Grid {
  const light = new Float32Array(size * size);
  for (let i = 0; i < light.length; i++)
    light[i] = (0.299 * photo[i * 4]! + 0.587 * photo[i * 4 + 1]! + 0.114 * photo[i * 4 + 2]!) / 255;
  const around = boxBlur(light, size, r);
  // A crown against the meadow beside it is 0.15 to 0.3 darker: half of that already decides.
  return light.map((l, i) => Math.min(0.5, Math.max(-0.5, (l - around[i]!) / 0.3)));
}

/** Snow to lay over the photo: what the pass saw (`seen`, NaN where it could not see), and where it could not,
 *  white above its snowline with a 150 m fade. Steep ground sheds it, from 45°. Each pixel is then snow or not:
 *  where the cover is partial, `contrast` (photoContrast) picks the pixels, and without it the edge runs through
 *  the middle. The grids are `size` pixels wide. */
export function winterRGBA(
  dem: Grid,
  slopes: Grid,
  seen: Grid | null,
  snowline: number,
  size: number,
  contrast: Grid | null = null,
): Rgba {
  const cover = new Float32Array(dem.length);
  for (let i = 0; i < dem.length; i++) {
    const saw = seen ? seen[i]! : NaN;
    const hold = Math.max(0.1, clamp01(1 - (slopes[i]! - 45) / 20));
    const share = (Number.isNaN(saw) ? clamp01((dem[i]! - snowline) / 150) : saw) * hold;
    if (share > 0) cover[i] = clamp01((share + SNOW_GUIDE * (contrast?.[i] ?? 0) - 0.5) / SNOW_EDGE + 0.5);
  }
  // An edge one pixel wide is a staircase once the map draws the tile larger (a Retina screen, a wall it is
  // stretched down): spread over its neighbours.
  const soft = boxBlur(cover, size, 1, dem.length / size);
  const out = new Uint8ClampedArray(dem.length * 4);
  for (let i = 0; i < dem.length; i++) if (soft[i]! > 0) out.set([250, 252, 255, Math.round(250 * soft[i]!)], i * 4);
  return out;
}

// ---- GPX ----

const XML_ENTITIES: Record<string, string> = { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' };
const escapeXml = (s: string): string => String(s).replace(/[<>&"']/g, (c) => XML_ENTITIES[c]!);

// parts: one array of [lng, lat, ele?, time?] per continuous piece, written as one <trkseg> each.
export function toGPX(name: string, parts: readonly (readonly (Coord | TracePoint)[])[]): string {
  const seg = (coords: readonly (Coord | TracePoint)[]): string =>
    `    <trkseg>\n${coords
      .map(
        ([lng, lat, ele, time]) =>
          `      <trkpt lat="${lat.toFixed(6)}" lon="${lng.toFixed(6)}">${ele != null && Number.isFinite(ele) ? `<ele>${ele.toFixed(1)}</ele>` : ''}${time == null ? '' : `<time>${new Date(time * 1000).toISOString()}</time>`}</trkpt>`,
      )
      .join('\n')}\n    </trkseg>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Rimaye" xmlns="http://www.topografix.com/GPX/1/1">
  <trk>
    <name>${escapeXml(name)}</name>
${parts.map(seg).join('\n')}
  </trk>
</gpx>
`;
}

/** A GPS file as it was recorded: its segments with their altitudes and times. Its track points, or its route points
 *  when it has no track. Regex keeps it usable outside the browser. */
export function parseTrace(text: string): { name: string; segments: TracePoint[][] } {
  const read = (tag: string, within = text): TracePoint[] => {
    const re = new RegExp(`<${tag}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${tag}>)`, 'g');
    const pts: TracePoint[] = [];
    for (const m of within.matchAll(re)) {
      const attributes = m[1]!;
      const lat = parseFloat(/\blat\s*=\s*["']([^"']+)/.exec(attributes)?.[1] ?? '');
      const lon = parseFloat(/\blon\s*=\s*["']([^"']+)/.exec(attributes)?.[1] ?? '');
      const ele = parseFloat(/<ele>([^<]+)/.exec(m[2] ?? '')?.[1] ?? '');
      const time = Date.parse(/<time>([^<]+)/.exec(m[2] ?? '')?.[1]?.trim() ?? '') / 1000;
      if (Number.isFinite(lat) && Number.isFinite(lon))
        pts.push([lon, lat, Number.isFinite(ele) ? ele : null, Number.isFinite(time) ? time : null]);
    }
    return pts;
  };
  const pieces = [...text.matchAll(/<trkseg\b[^>]*>([\s\S]*?)<\/trkseg>/g)].map((m) => read('trkpt', m[1]));
  const track = pieces.length ? pieces : [read('trkpt')];
  const segments = (track.some((s) => s.length) ? track : [read('rtept')]).filter((s) => s.length);
  const raw = /<name>([\s\S]*?)<\/name>/.exec(text)?.[1]?.trim();
  const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
  const name =
    raw
      ?.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/, '$1')
      .replace(/&(lt|gt|amp|quot|apos);/g, (_, e: string) => ENTITIES[e]!) || 'Itinéraire importé';
  return { name, segments };
}

/** The same file as one line on the map. */
export function parseGPX(text: string): GpxTrack {
  const { name, segments } = parseTrace(text);
  return { name, coords: segments.flat().map(([lon, lat]) => [lon, lat]) };
}

// ---- Sun ----

// Where the sun is: azimuth in degrees clockwise from north, altitude in degrees above the horizon
// (astronomical formulas as in SunCalc; good to a fraction of a degree, no refraction).
export function sunPosition(date: Date, lat: number, lng: number): SunPosition {
  const r = Math.PI / 180;
  const d = date.getTime() / 86400000 - 0.5 + 2440588 - 2451545;
  const M = r * (357.5291 + 0.98560028 * d);
  const L = M + r * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)) + r * 102.9372 + Math.PI;
  const e = r * 23.4397;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const ra = Math.atan2(Math.sin(L) * Math.cos(e), Math.cos(L));
  const H = r * (280.16 + 360.9856235 * d) + r * lng - ra;
  const phi = r * lat;
  const altitude = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  const azimuth = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi));
  return { azimuth: (azimuth / r + 180 + 360) % 360, altitude: altitude / r };
}

/** The light a map is read by when the sun is down: from the north-west, as printed maps shade their relief. */
export const READING_LIGHT: SunPosition = { azimuth: 315, altitude: 45 };

/** What lights the map under this sun. Following the clock past sunset, a true night would leave the map black for
 *  whoever plans tomorrow in the evening; an hour picked on the dial shows as it is. */
export const mapLight = (sun: SunPosition, live: boolean): SunPosition =>
  live && sun.altitude <= 0 ? READING_LIGHT : sun;

// Sunrise and sunset (flat horizon) on the local day of `date`, as minutes after local midnight; null in
// polar day or night.
export function sunTimes(date: Date, lat: number, lng: number): SunTimes {
  // On the clock, not in elapsed time: a day that changes to or from summer time is 23 or 25 hours long.
  const alt = (min: number): number =>
    sunPosition(new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, min), lat, lng).altitude;
  let rise: number | null = null;
  let set: number | null = null;
  for (let m = 0; m < 1440; m += 5) {
    const a = alt(m);
    const b = alt(m + 5);
    if (a < 0 && b >= 0) rise = m + 5;
    if (a >= 0 && b < 0) set = m;
  }
  return { rise, set };
}

// ---- Rock relief: steep faces drawn from the terrain model instead of the photo ----

// Aerial photos are taken from above, so a steep wall gets a few smeared pixels. The laser terrain does
// better: this draws its fine structure as light and shade, only where the ground is steep. Ribs and edges
// (ground above its surroundings) go light, gullies, cracks and dihedrals (below) go dark, at two scales
// (~1.5 m and ~6 m), plus light from the upper left. Output is black or white with alpha, to lay over the photo:
// `size` pixels a side, from a grid with `pad` more pixels of the neighbouring tiles all round (see slopeGrid).
export function rockRGBA(dem: Grid, size: number, cell: number, pad = 0): Rgba {
  const side = size + 2 * pad;
  const out = new Uint8ClampedArray(size * size * 4);
  const coarse = boxBlur(dem, side, Math.max(1, Math.round(SLOPE_SCALE_M / cell)));
  const slopes = slopeGrid(coarse, side, cell, pad);
  let steep = false;
  for (let i = 0; i < slopes.length; i += 7)
    if (slopes[i]! > 38) {
      steep = true;
      break;
    }
  if (!steep) return out; // nothing to draw on gentle ground: leave the tile clear
  const r1 = Math.max(1, Math.round(1.5 / cell));
  const r2 = Math.max(2, Math.round(6 / cell));
  const fine = boxBlur(dem, side, r1);
  const mid = boxBlur(dem, side, r2);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const k = (y + pad) * side + x + pad; // the same pixel in the padded grids
      const cover = Math.min(1, Math.max(0, (slopes[i]! - 38) / 14)); // fades in from 38° to 52°
      if (cover === 0) continue;
      const [dx, dy] = gradientAt(dem, side, x + pad, y + pad, cell);
      // Light from the north-west, from above: the convention the eye reads relief with. Ground facing
      // north-west rises to the east and to the south, dx and dy both up.
      const shade = (dx + dy) / Math.SQRT2 / Math.hypot(1, dx, dy);
      const v =
        0.45 * shade +
        0.9 * Math.tanh((dem[k]! - fine[k]!) / (0.35 * r1 * cell)) +
        0.7 * Math.tanh((fine[k]! - mid[k]!) / (0.5 * r2 * cell));
      const c = v > 0 ? 255 : 0;
      out[i * 4] = c;
      out[i * 4 + 1] = c;
      out[i * 4 + 2] = c;
      // Light at half strength: white over a dark wooded face reads as frost, not as a lit rib.
      out[i * 4 + 3] = Math.min(190, Math.abs(v) * 150) * cover * (v > 0 ? 0.5 : 1);
    }
  }
  return out;
}

// ---- Walls: the photo, combed across the wall ----

// A photo from above has a few pixels for a whole wall, and the 3D map stretches each one down the wall, tan(slope)
// times taller than wide: pixels side by side along the contour become vertical streaks. On the steepest ground the
// wall is drawn combed along the contour, over about as many pixels as each one is stretched: neighbouring streaks
// merge while what changes down the wall (a band of snow, a ledge, a darker layer of rock) stays sharp. Combed with
// the photo: the laser terrain's ribs light and gullies dark (1.5 and 6 m), and the cover itself, so that no stripe of
// photo shows through. The map's relief shading is drawn under the wall: on a sheer face it streaks too.
// It fades in from 60° to 75°, below which a sharp photo reads well. The stretch is read on the terrain at the 6 m
// scale, near the spacing of the 3D mesh: the 12 m slope of `slopes` softens a cliff band. `photo` is the tile's
// photo (RGBA, `size` a side); `dem` has `pad` pixels of the neighbouring tiles all round.
const WALL_FROM = 60;
const WALL_FULL = 75;

export function wallRGBA(dem: Grid, slopes: Grid, photo: Uint8ClampedArray, size: number, cell: number, pad = 0): Rgba {
  const side = size + 2 * pad;
  const n = size * size;
  const out = new Uint8ClampedArray(n * 4);
  const r1 = Math.max(1, Math.round(1.5 / cell));
  const r2 = Math.max(2, Math.round(6 / cell));
  const fine = boxBlur(dem, side, r1);
  const mid = boxBlur(dem, side, r2);
  const cover = new Float32Array(n);
  const gx = new Float32Array(n);
  const gy = new Float32Array(n);
  let any = false;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const [dx, dy] = gradientAt(mid, side, x + pad, y + pad, cell);
      gx[i] = dx;
      gy[i] = dy;
      const t = clamp01(
        (Math.max(slopes[i]!, deg(Math.atan(Math.hypot(dx, dy)))) - WALL_FROM) / (WALL_FULL - WALL_FROM),
      );
      cover[i] = t * t * (3 - 2 * t);
      any ||= t > 0;
    }
  if (!any) return out;
  const light = new Float32Array(n);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const k = (y + pad) * side + x + pad;
      light[y * size + x] =
        1 +
        0.2 * Math.tanh((dem[k]! - fine[k]!) / (0.35 * r1 * cell)) +
        0.17 * Math.tanh((fine[k]! - mid[k]!) / (0.5 * r2 * cell));
    }
  const at = (px: number, py: number): number =>
    Math.min(size - 1, Math.max(0, Math.round(py))) * size + Math.min(size - 1, Math.max(0, Math.round(px)));
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const g = Math.hypot(gx[i]!, gy[i]!) || 1; // tan(slope): how many times taller than wide a pixel is drawn
      if (g < 1) continue; // under 45°: nothing within reach to comb
      const reach = Math.min(24, Math.round(g));
      // Along the contour, at right angles to the way down: rows run south, so a step is (-dy, dx) in pixels.
      const cx = -gy[i]! / g;
      const cy = gx[i]! / g;
      let [r, gr, b, l, c] = [0, 0, 0, 0, 0];
      for (let s = -reach; s <= reach; s++) {
        const j = at(x + s * cx, y + s * cy);
        r += photo[j * 4]!;
        gr += photo[j * 4 + 1]!;
        b += photo[j * 4 + 2]!;
        l += light[j]!;
        c += cover[j]!;
      }
      if (c === 0) continue;
      const m = 2 * reach + 1;
      out[i * 4] = (r * l) / m / m;
      out[i * 4 + 1] = (gr * l) / m / m;
      out[i * 4 + 2] = (b * l) / m / m;
      out[i * 4 + 3] = Math.round((255 * c) / m);
    }
  return out;
}

// ---- Tiles that paint "no data" white ----

const WHITE = 250; // a JPEG blurs pure white a little
const isWhite = (px: ArrayLike<number>, i: number): boolean =>
  px[i]! >= WHITE && px[i + 1]! >= WHITE && px[i + 2]! >= WHITE;

/** Clears the white pixels of an aerial photo tile (RGBA, in place): basemap.at paints the land beyond Austria
 *  white instead of leaving it empty. Sunlit snow can be as white; there the photo below, of the same snow, shows. */
export function clearWhitePixels(px: Uint8ClampedArray): void {
  for (let i = 0; i < px.length; i += 4) if (isWhite(px, i)) px[i + 3] = 0;
}

/** Clears what an aerial photo tile (RGBA, square, in place) paints beyond its country: IGN's photos are pure white
 *  there, in solid patches, with a fringe of near white where the JPEG meets France's photo. Snow is near white too
 *  but almost never pure (under 1 % of a glacier tile, December 2026), so it keeps its own photo: clearing all its
 *  near white let Esri's snow show through in blocks. */
export function clearBeyond(px: Uint8ClampedArray): void {
  const side = Math.round(Math.sqrt(px.length / 4));
  const CORE = 3; // a patch is pure white over 7 x 7 pixels
  const FRINGE = 8; // a JPEG block
  const summed = (on: (i: number) => boolean): Int32Array => {
    const s = new Int32Array((side + 1) * (side + 1));
    for (let y = 0; y < side; y++)
      for (let x = 0, row = 0; x < side; x++) {
        row += on(y * side + x) ? 1 : 0;
        s[(y + 1) * (side + 1) + x + 1] = s[y * (side + 1) + x + 1]! + row;
      }
    return s;
  };
  const count = (s: Int32Array, x: number, y: number, r: number): number => {
    const x0 = Math.max(0, x - r);
    const y0 = Math.max(0, y - r);
    const x1 = Math.min(side, x + r + 1);
    const y1 = Math.min(side, y + r + 1);
    return s[y1 * (side + 1) + x1]! - s[y0 * (side + 1) + x1]! - s[y1 * (side + 1) + x0]! + s[y0 * (side + 1) + x0]!;
  };
  const pure = summed((p) => px[p * 4]! === 255 && px[p * 4 + 1]! === 255 && px[p * 4 + 2]! === 255);
  const full = (2 * CORE + 1) ** 2;
  const core = summed((p) => count(pure, p % side, Math.floor(p / side), CORE) === full);
  if (core[core.length - 1] === 0) return;
  for (let p = 0; p < side * side; p++)
    if (isWhite(px, p * 4) && count(core, p % side, Math.floor(p / side), FRINGE) > 0) px[p * 4 + 3] = 0;
}

/** Clears a map tile (RGBA, in place) when it is blank white: swisstopo's maps beyond the area they draw. A map's
 *  own white, a glacier or winter snow, carries contour lines and names, so a tile of it is not all white. */
export function clearBlankTile(px: Uint8ClampedArray): void {
  let white = 0;
  for (let i = 0; i < px.length; i += 4) if (isWhite(px, i)) white++;
  if (white < 0.999 * (px.length / 4)) return;
  for (let i = 3; i < px.length; i += 4) px[i] = 0;
}

/** Where a point opens as a pin in Google Maps and in Apple Maps (the app itself on a phone), to drive
 *  there or to send to someone. Apple shows `name` on its pin; Google names nothing it did not find itself. */
export function mapLinks(lon: number, lat: number, name: string): { google: string; apple: string } {
  const at = `${lat.toFixed(5)},${lon.toFixed(5)}`;
  return {
    google: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(at)}`,
    apple: `https://maps.apple.com/?ll=${at}&q=${encodeURIComponent(name)}`,
  };
}

/** Turn-by-turn driving to a point in Google Maps, Apple Maps and Waze, from `from`, else from wherever the
 *  phone is when the link opens. Waze takes no start: it always drives from where the phone is. */
export function driveLinks(to: LngLat, from?: LngLat): { google: string; apple: string; waze: string } {
  const at = ([lon, lat]: LngLat): string => `${lat.toFixed(5)},${lon.toFixed(5)}`;
  return {
    google: `https://www.google.com/maps/dir/?api=1${from ? `&origin=${at(from)}` : ''}&destination=${at(to)}&travelmode=driving`,
    apple: `https://maps.apple.com/?${from ? `saddr=${at(from)}&` : ''}daddr=${at(to)}&dirflg=d`,
    waze: `https://waze.com/ul?ll=${at(to)}&navigate=yes`,
  };
}

// ---- Bearings ----

/** The true bearing from one point to another, in degrees clockwise from north (0–360), along the great circle. */
export function bearing([lon1, lat1]: Coord, [lon2, lat2]: Coord): number {
  const dLon = rad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(rad(lat2));
  const x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(dLon);
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** The point `metres` away from `from` on a true bearing (degrees). */
export function destination([lon, lat]: Coord, bearingDeg: number, metres: number): LngLat {
  const d = metres / EARTH_RADIUS;
  const b = rad(bearingDeg);
  const p1 = rad(lat);
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = rad(lon) + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [((deg(l2) + 540) % 360) - 180, deg(p2)];
}
