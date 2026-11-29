// The wind over the relief, for the wind map: the model's wind spread between its nodes, then turned and slowed
// by the ground its 1 to 2 km mesh smooths away, and the colours of its strength. Pure: test/flow.test.ts.
import { boxBlur, EARTH_CIRCUMFERENCE, mercLat, mercX, mercY } from './geo.ts';
import type { Aspect, Grid, Rgb } from './geo.ts';
import { compass } from './wind.ts';
import type { Wind } from './wind.ts';

/** West, south, east, north, in degrees. */
export type Bounds = readonly [w: number, s: number, e: number, n: number];

/** A grid of `nx` × `ny` cells over `bounds`, row 0 along the north edge, rows spaced evenly in Web Mercator as
 *  the map draws them; `cell` is the side of a cell in metres. */
export interface Lattice {
  bounds: Bounds;
  nx: number;
  ny: number;
  cell: number;
}

/** The ground under a lattice as the wind meets it, per cell (see `reliefShape`). */
export interface Relief {
  /** Metres. */
  elev: Grid;
  /** The way the ground holds the wind back: a unit vector (east, north) across the valley or up the slope. */
  ax: Grid;
  ay: Grid;
  /** How much of the wind along that vector the ground stops, 0 to 1. */
  block: Grid;
  /** What the ground does to the speed: above 1 on a crest, below in a hollow. */
  expo: Grid;
}

/** One hour of the model's wind on its own nodes: `nx` × `ny` (2 or more each way) over `bounds`, evenly spaced
 *  in degrees, the south row first. `dir` is where it comes from, `speed` and `gust` are km/h, NaN where the
 *  model gave nothing. */
export interface ModelHour {
  bounds: Bounds;
  nx: number;
  ny: number;
  dir: ArrayLike<number>;
  speed: ArrayLike<number>;
  gust: ArrayLike<number>;
  /** The altitude of a free-air level, metres; null for the wind 10 m above the ground. */
  alt: number | null;
}

/** The wind on a lattice in km/h, the way it blows (`u` east, `v` north); NaN where there is none to draw. */
export interface WindGrid {
  lattice: Lattice;
  u: Grid;
  v: Grid;
  gust: Grid;
}

/** What the wind does over part of a grid. */
export interface FieldSummary {
  /** Where most of the wind comes from; null when there is hardly any. */
  dir: Aspect | null;
  /** The usual speeds, km/h: the 10th and 90th percentiles. */
  low: number;
  high: number;
  /** The 90th percentile of the gusts; NaN without gusts. */
  gust: number;
}

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** A lattice over `bounds` with about `cells` cells along its longer side. */
export function lattice(bounds: Bounds, cells: number): Lattice {
  const [w, s, e, n] = bounds;
  const width = mercX(e) - mercX(w);
  const height = mercY(s) - mercY(n);
  const side = Math.max(width, height) / cells;
  const nx = Math.max(2, Math.round(width / side));
  return {
    bounds,
    nx,
    ny: Math.max(2, Math.round(height / side)),
    cell: (width / nx) * EARTH_CIRCUMFERENCE * Math.cos((((s + n) / 2) * Math.PI) / 180),
  };
}

/** The centre of cell (i, j), [lon, lat]. */
export function cellLngLat({ bounds: [w, s, e, n], nx, ny }: Lattice, i: number, j: number): [number, number] {
  return [w + ((i + 0.5) / nx) * (e - w), mercLat(mercY(n) + ((j + 0.5) / ny) * (mercY(s) - mercY(n)))];
}

/** Where a point falls on a lattice, in cells: cell centres sit on whole numbers. */
export function cellOf({ bounds: [w, s, e, n], nx, ny }: Lattice, lon: number, lat: number): [x: number, y: number] {
  return [((lon - w) / (e - w)) * nx - 0.5, ((mercY(lat) - mercY(n)) / (mercY(s) - mercY(n))) * ny - 0.5];
}

/** A grid's value at a point given in cells, blended between the four cells around it, clamped at the edges. */
export function sample(grid: Grid, nx: number, ny: number, x: number, y: number): number {
  const cx = clamp(x, 0, nx - 1);
  const cy = clamp(y, 0, ny - 1);
  const i = Math.min(nx - 2, Math.floor(cx));
  const j = Math.min(ny - 2, Math.floor(cy));
  const fx = cx - i;
  const fy = cy - j;
  const top = grid[j * nx + i]! * (1 - fx) + grid[j * nx + i + 1]! * fx;
  const bottom = grid[(j + 1) * nx + i]! * (1 - fx) + grid[(j + 1) * nx + i + 1]! * fx;
  return top * (1 - fy) + bottom * fy;
}

/**
 * How the ground under a lattice meets a wind the model drew over it. Stable air keeps to the valleys and spills
 * over the tops: the lower a cell sits among its surroundings (2 km around), the more its valley's walls stop the
 * wind that crosses them, so what is left runs along the valley. A crest speeds the wind up, a hollow slows it.
 * The valley is read from the bend of the ground over half a kilometre, its slope from the ground smoothed over
 * about 300 m: a valley, not a gully.
 */
export function reliefShape(elev: Grid, { nx, ny, cell }: Lattice): Relief {
  const cells = (metres: number): number => Math.max(1, Math.round(metres / cell));
  const blur = (g: Grid, metres: number): Grid => boxBlur(boxBlur(g, nx, cells(metres), ny), nx, cells(metres), ny);
  const shape = blur(elev, 150);
  const around = blur(elev, 1000);
  const step = cells(500);
  const d2 = (step * cell) ** 2;
  const z = (i: number, j: number): number => shape[clamp(j, 0, ny - 1) * nx + clamp(i, 0, nx - 1)]!;
  const relief: Relief = {
    elev,
    ax: new Float32Array(nx * ny),
    ay: new Float32Array(nx * ny),
    block: new Float32Array(nx * ny),
    expo: new Float32Array(nx * ny),
  };
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      const here = z(i, j);
      const gx = (z(i + 1, j) - z(i - 1, j)) / (2 * cell);
      const gy = (z(i, j - 1) - z(i, j + 1)) / (2 * cell); // row j - 1 is to the north
      const hxx = (z(i + step, j) - 2 * here + z(i - step, j)) / d2;
      const hyy = (z(i, j - step) - 2 * here + z(i, j + step)) / d2;
      const hxy =
        (z(i + step, j - step) - z(i - step, j - step) - z(i + step, j + step) + z(i - step, j + step)) / 4 / d2;
      // The strongest upward bend of the ground, and the way it bends: across a valley.
      const bend = (hxx + hyy) / 2 + Math.hypot((hxx - hyy) / 2, hxy);
      const a: [number, number] = [hxy, bend - hxx];
      const b: [number, number] = [bend - hyy, hxy];
      const rise = here - around[k]!;
      const low = clamp(0.5 - rise / 400, 0, 1);
      // 3e-4 per metre: a valley 500 m deep and 3 km across.
      const valley = low * clamp(bend / 3e-4, 0, 1);
      const slope = low * smoothstep(0.08, 0.5, Math.hypot(gx, gy));
      const [x, y] = valley > slope ? (Math.hypot(...a) > Math.hypot(...b) ? a : b) : [gx, gy];
      const length = Math.hypot(x, y);
      if (length > 0) {
        relief.ax[k] = x / length;
        relief.ay[k] = y / length;
        relief.block[k] = Math.max(valley, slope);
      }
      relief.expo[k] = clamp(1 + rise / 500, 0.6, 1.35);
    }
  }
  return relief;
}

/** The wind `[u, v]` once the ground of one cell has held part of it back and changed its speed. */
function steer(u: number, v: number, ax: number, ay: number, block: number, expo: number): [number, number] {
  const held = (u * ax + v * ay) * block;
  return [(u - held * ax) * expo, (v - held * ay) * expo];
}

const CORNERS = [
  [0, 0],
  [1, 0],
  [0, 1],
  [1, 1],
] as const;

/**
 * The model's hour on a lattice. Between its nodes the direction and the speed are blended apart, so two winds at
 * an angle blend into a turn at their speed, not into a weaker wind the model never said. With the relief known, the ground wind is
 * steered by it (`reliefShape`), and a free-air level is left out where the ground stands above it.
 */
export function windGrid(model: ModelHour, l: Lattice, relief: Relief | null): WindGrid {
  const { nx, ny } = l;
  const [w, s, e, n] = model.bounds;
  const u = new Float32Array(nx * ny);
  const v = new Float32Array(nx * ny);
  const gust = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const [lon, lat] = cellLngLat(l, i, j);
      const fx = clamp((lon - w) / (e - w), 0, 1) * (model.nx - 1);
      const fy = clamp((lat - s) / (n - s), 0, 1) * (model.ny - 1);
      const c = Math.min(model.nx - 2, Math.floor(fx));
      const r = Math.min(model.ny - 2, Math.floor(fy));
      let x = 0,
        y = 0,
        speed = 0,
        g = 0;
      for (const [dc, dr] of CORNERS) {
        const weight = (dc ? fx - c : 1 - fx + c) * (dr ? fy - r : 1 - fy + r);
        const node = (r + dr) * model.nx + c + dc;
        const from = (model.dir[node]! * Math.PI) / 180;
        x += weight * Math.sin(from);
        y += weight * Math.cos(from);
        speed += weight * model.speed[node]!;
        g += weight * model.gust[node]!;
      }
      const length = Math.hypot(x, y);
      const k = j * nx + i;
      u[k] = length > 0 ? (-x / length) * speed : NaN;
      v[k] = length > 0 ? (-y / length) * speed : NaN;
      gust[k] = model.alt === null ? g : NaN;
    }
  }
  if (!relief) return { lattice: l, u, v, gust };
  if (model.alt !== null) {
    for (let k = 0; k < u.length; k++) if (relief.elev[k]! > model.alt) u[k] = v[k] = NaN;
    return { lattice: l, u, v, gust };
  }
  const { ax, ay, block, expo } = relief;
  for (let k = 0; k < u.length; k++) {
    [u[k], v[k]] = steer(u[k]!, v[k]!, ax[k]!, ay[k]!, block[k]!, expo[k]!);
    gust[k] = gust[k]! * expo[k]!;
  }
  // The walls turn the wind first; blending it over ~250 m carries the turn to the valley floor between them,
  // and a second pass holds back what the blend brought across the walls. A gap in the model would spread.
  if (u.some(Number.isNaN)) return { lattice: l, u, v, gust };
  const r = Math.max(1, Math.round(250 / l.cell));
  const bu = boxBlur(u, nx, r, ny);
  const bv = boxBlur(v, nx, r, ny);
  for (let k = 0; k < u.length; k++) [u[k], v[k]] = steer(bu[k]!, bv[k]!, ax[k]!, ay[k]!, block[k]!, 1);
  return { lattice: l, u, v, gust };
}

/** The wind drawn at a point, or null outside the grid or where there is none. */
export function windAt(g: WindGrid, lon: number, lat: number): Wind | null {
  const { nx, ny } = g.lattice;
  const [x, y] = cellOf(g.lattice, lon, lat);
  if (!(x >= -0.5 && x <= nx - 0.5 && y >= -0.5 && y <= ny - 0.5)) return null;
  const u = sample(g.u, nx, ny, x, y);
  const v = sample(g.v, nx, ny, x, y);
  if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
  return {
    dir: ((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360,
    avg: Math.hypot(u, v),
    gust: sample(g.gust, nx, ny, x, y),
  };
}

/** The wind over the cells from (i0, j0) to (i1, j1), clamped to the grid; null when none of them has any. */
export function summarize(g: WindGrid, i0: number, j0: number, i1: number, j1: number): FieldSummary | null {
  const { nx, ny } = g.lattice;
  const speeds: number[] = [];
  const gusts: number[] = [];
  const bySector = new Float64Array(8);
  for (let j = Math.max(0, Math.floor(j0)); j <= Math.min(ny - 1, Math.ceil(j1)); j++) {
    for (let i = Math.max(0, Math.floor(i0)); i <= Math.min(nx - 1, Math.ceil(i1)); i++) {
      const u = g.u[j * nx + i]!;
      const v = g.v[j * nx + i]!;
      if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
      const speed = Math.hypot(u, v);
      speeds.push(speed);
      const gust = g.gust[j * nx + i]!;
      if (Number.isFinite(gust)) gusts.push(gust);
      bySector[Math.round((((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360) / 45) % 8]! += speed;
    }
  }
  if (!speeds.length) return null;
  const at = (list: number[], q: number): number => list.sort((a, b) => a - b)[Math.floor(q * (list.length - 1))]!;
  const most = bySector.indexOf(Math.max(...bySector));
  const high = at(speeds, 0.9);
  return {
    dir: high < 3 ? null : compass(most * 45),
    low: at(speeds, 0.1),
    high,
    gust: gusts.length ? at(gusts, 0.9) : NaN,
  };
}

/** The colours of wind strength by km/h: blue while calm, green while it stays light enough to fly, then yellow,
 *  orange and red past what a paraglider takes (wind.ts LIMITS), magenta and purple for a storm. */
export const SPEED_COLORS: readonly (readonly [kmh: number, rgb: Rgb])[] = [
  [0, [76, 106, 188]],
  [5, [52, 146, 204]],
  [10, [42, 178, 150]],
  [15, [104, 196, 74]],
  [20, [214, 206, 58]],
  [25, [246, 158, 42]],
  [35, [232, 72, 52]],
  [50, [194, 42, 128]],
  [70, [122, 52, 172]],
];

export function speedColor(kmh: number): Rgb {
  const i = SPEED_COLORS.findIndex(([at]) => at > kmh);
  const after = SPEED_COLORS[i];
  const before = SPEED_COLORS[i - 1];
  if (!after) return SPEED_COLORS[SPEED_COLORS.length - 1]![1];
  if (!before) return after[1];
  const t = (kmh - before[0]) / (after[0] - before[0]);
  const [r, g, b] = before[1].map((c, k) => Math.round(c + (after[1][k]! - c) * t));
  return [r!, g!, b!];
}
