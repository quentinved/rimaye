// Finding a line across open terrain, where there is no trail to follow: the cheapest way over a grid of
// elevations, "cheap" meaning what each discipline means by it. A ski tourer climbs at a gentle track angle
// and keeps off steep slopes, a snowshoer goes straighter, a hiker off-trail follows Tobler's walking speeds.
// Known itineraries (rasterised onto the grid) make their cells far cheaper, so the line follows where people
// really go first, and crosses open terrain only between them and the points. Pure: no DOM, no network (runs in the worker and under node).
//
// The method is Skitourenguru's (a least-cost path over a cost surface, known routes lowering the cost);
// the weights are ours: theirs are not published. A suggestion to check on the map, never a safe line.

import {
  boxBlur,
  slopeGrid,
  metersPerPixel,
  haversine,
  deg,
  mercX,
  mercY,
  mercLng,
  mercLat,
  SLOPE_SCALE_M,
} from './geo.ts';
import type { Coord, Discipline, LngLat } from './geo.ts';
import type { DemLoader } from './dem.ts';

/** The disciplines a line can be found for across open terrain (a bike keeps to tracks). */
export type TerrainModel = Exclude<Discipline, 'mtb'>;

/** How a discipline reads steep terrain: off limits past `limit` degrees, dearer over the last `soft`
 *  degrees before it; `fastest` is its best pace in seconds per metre, which bounds the search. */
export interface TerrainRule {
  limit: number;
  soft: number;
  fastest: number;
}

export interface MoveOptions {
  /** Degrees; the discipline's own when not given. */
  limit?: number;
  /** The leg as a whole descends (skis: skins off). */
  down?: boolean;
}

/** A square of terrain to search, row by row: elevations (m), slopes (degrees), and optionally how many
 *  known itineraries cross each cell. */
export interface CostGrid {
  w: number;
  h: number;
  /** Metres across one cell. */
  cell: number;
  ele: ArrayLike<number>;
  slope: ArrayLike<number>;
  known?: ArrayLike<number> | null;
}

/** A position in grid cells. */
export type Cell = readonly [x: number, y: number];

/** A line to find across open terrain. `lines`: known itineraries around, the search is drawn to them. */
export interface PathJob {
  from: LngLat;
  to: LngLat;
  model: TerrainModel;
  limit?: number;
  lines?: readonly (readonly Coord[])[];
}

// 16 directions (the 8 neighbours plus knight's moves), so a line can leave at 22.5° steps instead of 45°.
const MOVES: readonly Cell[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
  [2, 1],
  [2, -1],
  [-2, 1],
  [-2, -1],
  [1, 2],
  [1, -2],
  [-1, 2],
  [-1, -2],
];

// Terrain steeper than this stops being a place the line may go: `limit` for skis and snowshoes is the
// person's own (30, 35 or 40°, by avalanche danger); on foot it is where walking turns into climbing.
// On foot off-trail: Tobler's hiking function at 0.6 of its on-path speed.
const ON_FOOT: TerrainRule = { limit: 40, soft: 10, fastest: 1 };
export const TERRAIN: Record<TerrainModel, TerrainRule> = {
  // Skinning up: 4 km/h and 400 m/h (Munter), a track steeper than 15° costs more and more (kick turns).
  // Skiing down: Munter's rate 10, flats and climbs slow.
  skitour: { limit: 30, soft: 5, fastest: 0.36 },
  // Snowshoes go straight up to ~25° of track; 3 km/h and 300 m/h.
  snowshoe: { limit: 30, soft: 5, fastest: 0.6 },
  hike: ON_FOOT,
  run: ON_FOOT,
};
export const crossesTerrain = (discipline: Discipline): discipline is TerrainModel => discipline in TERRAIN;

// A cell crossed by 0, 1, 2+ known itineraries. The line comes first: worth following up to ~5 times the
// distance straight across, the search links lines and reaches the points off them.
const KNOWN_FACTOR = [1, 0.2, 0.15] as const;
const OVER_LIMIT = 30; // not a wall, so a way always exists; the planner then says where it is too steep

// Seconds to move `d` metres on the map while the ground rises `dz` (negative: drops), over terrain of slope
// `phi` degrees. `down`: the leg as a whole descends (skis: skins off).
export function moveCost(
  model: TerrainModel,
  d: number,
  dz: number,
  phi: number,
  { limit = TERRAIN[model].limit, down = false }: MoveOptions = {},
): number {
  const theta = deg(Math.atan2(Math.abs(dz), d)); // angle of the track itself
  let t: number;
  if (model === 'skitour') {
    if (down) {
      t = dz > 0 ? 9 * d + 90 * dz : 0.36 * d - 3.6 * dz;
      if (dz <= 0 && theta < 5) t *= 3; // poling across a flat
    } else {
      t = dz > 0 ? 0.9 * d + 9 * dz : 0.9 * d - 3 * dz;
      if (dz > 0 && theta > 15) t *= 1 + ((theta - 15) / 5) ** 2;
    }
  } else if (model === 'snowshoe') {
    t = dz > 0 ? 1.2 * d + 12 * dz : 1.2 * d - 4 * dz;
    if (theta > 25) t *= 1 + ((theta - 25) / 5) ** 2;
  } else {
    const kmh = 6 * Math.exp(-3.5 * Math.abs(dz / d + 0.05)) * 0.6;
    t = d / (kmh / 3.6);
  }
  const { soft } = TERRAIN[model];
  if (phi > limit) t *= OVER_LIMIT;
  else if (phi > limit - soft) t *= 1 + (1.5 * (phi - (limit - soft))) / soft;
  return t;
}

// The cells of the cheapest way from cell `from` to cell `to` (indices into the grid), or null.
export function leastCostPath(
  grid: CostGrid,
  from: number,
  to: number,
  model: TerrainModel,
  { limit }: { limit?: number } = {},
): number[] | null {
  const { w, h, cell, ele, slope, known } = grid;
  const n = w * h;
  if (!(from >= 0 && from < n && to >= 0 && to < n) || !Number.isFinite(ele[from]) || !Number.isFinite(ele[to]))
    return null;
  const opts = { limit: limit ?? TERRAIN[model].limit, down: ele[to]! < ele[from]! - 50 };
  const cost = new Float32Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const done = new Uint8Array(n);
  // A*: no leg can be faster than the model's best pace on a known line, so the search stays exact.
  const pace = TERRAIN[model].fastest * KNOWN_FACTOR[2] * cell;
  const tx = to % w;
  const ty = (to / w) | 0;
  const ahead = (i: number): number => Math.hypot((i % w) - tx, ((i / w) | 0) - ty) * pace;

  // Binary heap of [priority, cell] pairs in two parallel arrays.
  const keys: number[] = [];
  const cells: number[] = [];
  const push = (k: number, c: number): void => {
    let i = keys.length;
    keys.push(k);
    cells.push(c);
    while (i > 0) {
      const p = (i - 1) >> 1;
      const above = keys[p]!;
      if (above <= k) break;
      keys[i] = above;
      cells[i] = cells[p]!;
      i = p;
    }
    keys[i] = k;
    cells[i] = c;
  };
  // Only called while the heap holds something, so the top and both pops give a value.
  const pop = (): number => {
    const top = cells[0]!;
    const k = keys.pop()!;
    const c = cells.pop()!;
    const len = keys.length;
    if (len) {
      let i = 0;
      for (;;) {
        let j = 2 * i + 1;
        if (j >= len) break;
        if (j + 1 < len && keys[j + 1]! < keys[j]!) j++;
        const below = keys[j]!;
        if (below >= k) break;
        keys[i] = below;
        cells[i] = cells[j]!;
        i = j;
      }
      keys[i] = k;
      cells[i] = c;
    }
    return top;
  };

  cost[from] = 0;
  push(ahead(from), from);
  while (keys.length) {
    const i = pop();
    if (done[i]) continue;
    done[i] = 1;
    if (i === to) break;
    const x = i % w;
    const y = (i / w) | 0;
    const here = ele[i]!;
    const spent = cost[i]!;
    for (const [dx, dy] of MOVES) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const j = ny * w + nx;
      if (done[j] || !Number.isFinite(ele[j])) continue;
      // A knight's move steps over a cell: the steeper of the two counts.
      const mid = (y + Math.trunc(dy / 2)) * w + x + Math.trunc(dx / 2);
      const phi = Math.max(slope[j]!, slope[mid]!);
      // Beside a hole in the model the slope is unknown, not flat.
      if (!Number.isFinite(phi)) continue;
      // A known itinerary makes the going cheaper, but not over the limit: that others went there on
      // another day is no reason to cross a slope the person chose to keep off.
      const step =
        moveCost(model, Math.hypot(dx, dy) * cell, ele[j]! - here, phi, opts) *
        (known && phi <= opts.limit ? KNOWN_FACTOR[Math.min(2, known[j]!)]! : 1);
      if (spent + step < cost[j]!) {
        cost[j] = spent + step;
        prev[j] = i;
        push(cost[j]! + ahead(j), j);
      }
    }
  }
  if (prev[to]! < 0 && to !== from) return null;
  const path: number[] = [];
  for (let i = to; i >= 0; i = prev[i]!) path.push(i);
  return path.reverse();
}

// Marks the cells each line crosses (and `spread` cells around, GPS and drawing being what they are).
// Returns how many different lines cross each cell (at most 255).
export function rasteriseLines(lines: readonly (readonly Cell[])[], w: number, h: number, spread = 0): Uint8Array {
  const out = new Uint8Array(w * h);
  const last = new Int32Array(w * h).fill(-1);
  lines.forEach((line, id) => {
    const mark = (cx: number, cy: number): void => {
      for (let y = Math.max(0, cy - spread); y <= Math.min(h - 1, cy + spread); y++) {
        for (let x = Math.max(0, cx - spread); x <= Math.min(w - 1, cx + spread); x++) {
          const i = y * w + x;
          if (last[i] === id) continue;
          last[i] = id;
          const crossed = out[i]!;
          if (crossed < 255) out[i] = crossed + 1;
        }
      }
    };
    for (let k = 1; k < line.length; k++) {
      const [x0, y0] = line[k - 1]!;
      const [x1, y1] = line[k]!;
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
      // Off the grid on both ends of a long piece: nothing of it to mark.
      if (steps > 4 * (w + h)) continue;
      for (let s = 0; s <= steps; s++) {
        const x = Math.round(x0 + ((x1 - x0) * s) / steps);
        const y = Math.round(y0 + ((y1 - y0) * s) / steps);
        if (x >= -spread && y >= -spread && x < w + spread && y < h + spread) mark(x, y);
      }
    }
  });
  return out;
}

// Douglas-Peucker on [x, y] points: the staircase of grid cells becomes a line with few vertices.
export function simplifyPath(points: readonly Cell[], tolerance: number): readonly Cell[] {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [first: number, last: number][] = [[0, points.length - 1]];
  for (let span = stack.pop(); span; span = stack.pop()) {
    const [a, b] = span;
    const [ax, ay] = points[a]!;
    const [bx, by] = points[b]!;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let worst = 0;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const p = points[i]!;
      const t = len2 ? Math.min(1, Math.max(0, ((p[0] - ax) * dx + (p[1] - ay) * dy) / len2)) : 0;
      const dist = Math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy);
      if (dist > worst) {
        worst = dist;
        at = i;
      }
    }
    if (worst > tolerance) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

// ---- On real terrain: a window of elevation tiles around the two points ----

const MAX_SIDE = 640; // cells along the window: ~400,000 cells searched at most
export const MAX_TERRAIN_LEG = 12000; // metres between two points; further apart, add a point in between

// Position in the world's pixels at zoom z (tiles of `size` pixels), and back.
function worldPx([lng, lat]: Coord, z: number, size: number): [x: number, y: number] {
  const n = 2 ** z * size;
  return [mercX(lng) * n, mercY(lat) * n];
}
function lngLatOf(x: number, y: number, z: number, size: number): LngLat {
  const n = 2 ** z * size;
  return [mercLng(x / n), mercLat(y / n)];
}

// The line across the terrain, or null when there is none (points too far apart, no elevation data).
// `loadDem` gives a tile's elevations, `size` × `size`.
export async function terrainPath(
  loadDem: DemLoader,
  size: number,
  { from, to, model, limit, lines = [] }: PathJob,
): Promise<LngLat[] | null> {
  if (haversine(from, to) > MAX_TERRAIN_LEG) return null;
  const margin = Math.min(2500, Math.max(500, 0.4 * haversine(from, to)));
  // The finest zoom at which both points and the margin fit the window: ~3 m cells for a short leg, ~50 m
  // for the longest.
  const windowAt = (zoom: number): { cell: number; a: Cell; b: Cell; side: number } => {
    const cell = metersPerPixel((from[1] + to[1]) / 2, zoom, size);
    const a = worldPx(from, zoom, size);
    const b = worldPx(to, zoom, size);
    return {
      cell,
      a,
      b,
      side: Math.ceil(Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) + (2 * margin) / cell),
    };
  };
  let z = 14;
  let fit = windowAt(z);
  while (fit.side > MAX_SIDE && z > 9) fit = windowAt(--z);
  const { cell, a, b, side } = fit;
  const x0 = Math.round((a[0] + b[0]) / 2 - side / 2);
  const y0 = Math.round((a[1] + b[1]) / 2 - side / 2);

  const raw = new Float32Array(side * side).fill(NaN);
  const tiles: [tx: number, ty: number][] = [];
  for (let ty = Math.floor(y0 / size); ty <= Math.floor((y0 + side - 1) / size); ty++) {
    for (let tx = Math.floor(x0 / size); tx <= Math.floor((x0 + side - 1) / size); tx++) tiles.push([tx, ty]);
  }
  await Promise.all(
    tiles.map(async ([tx, ty]) => {
      const dem = await loadDem(z, tx, ty).catch(() => null);
      if (!dem) return;
      const left = Math.max(x0, tx * size);
      const right = Math.min(x0 + side, (tx + 1) * size);
      for (let y = Math.max(y0, ty * size); y < Math.min(y0 + side, (ty + 1) * size); y++) {
        const src = (y - ty * size) * size + left - tx * size;
        raw.set(dem.subarray(src, src + right - left), (y - y0) * side + left - x0);
      }
    }),
  );

  const ele = boxBlur(raw, side, Math.round(SLOPE_SCALE_M / cell));
  const toCell = (p: Coord): Cell => {
    const [x, y] = worldPx(p, z, size);
    return [x - x0, y - y0];
  };
  const inside = (v: number): number => Math.min(side - 1, Math.max(0, Math.floor(v)));
  const index = (p: Coord): number => {
    const [x, y] = toCell(p);
    return inside(y) * side + inside(x);
  };
  const grid: CostGrid = {
    w: side,
    h: side,
    cell,
    ele,
    slope: slopeGrid(ele, side, cell),
    known: lines.length
      ? rasteriseLines(
          lines.map((l) => l.map(toCell)),
          side,
          side,
          Math.round(10 / cell),
        )
      : null,
  };
  const path = leastCostPath(grid, index(from), index(to), model, { limit });
  if (!path || path.length < 2) return path ? [from, to] : null;
  const round = (v: number): number => Math.round(v * 1e6) / 1e6;
  const coords = simplifyPath(
    path.map((i): Cell => [(i % side) + 0.5, ((i / side) | 0) + 0.5]),
    0.75,
  ).map(([x, y]): LngLat => {
    const [lng, lat] = lngLatOf(x + x0, y + y0, z, size);
    return [round(lng), round(lat)];
  });
  coords[0] = from;
  coords[coords.length - 1] = to;
  return coords;
}
