// Elevation grids for analysis (slope and snow layers, profiles, fly-overs), from the same open terrain tiles
// the 3D map draws: Mapterhorn (Terrarium, 512 px), built from the best open LiDAR per country (IGN, swisstopo,
// Austria, Italy...) and Copernicus 30 m elsewhere. Works in the page and in a worker.
import { decodeTerrarium, lngLatToTile, metersPerPixel, upsampleQuadrant } from './geo.ts';
import type { Grid } from './geo.ts';
import { cellLngLat } from './flow.ts';
import type { Lattice } from './flow.ts';
import { sample } from './shadows.ts';
import { demTile } from './sites/mapterhorn.ts';

export const DEM_SIZE = 512;
export const DEM_MAXZOOM = 17;

/** Gives the elevations of one terrain tile (DEM_SIZE × DEM_SIZE), loading it once. */
export type DemLoader = (z: number, x: number, y: number) => Promise<Grid>;

export function createDemLoader(maxTiles = 32): DemLoader {
  const cache = new Map<string, Promise<Grid>>();

  async function fetchTile(z: number, x: number, y: number): Promise<Grid> {
    const r = await demTile(z, x, y);
    // Detail stops at different zooms per region: past that, use the parent tile, upsampled.
    if (r.status === 404 && z > 0) return upsampleQuadrant(await load(z - 1, x >> 1, y >> 1), DEM_SIZE, x & 1, y & 1);
    if (!r.ok) throw new Error(`terrain ${z}/${x}/${y}: HTTP ${r.status}`);
    // Raw pixel values carry the elevation: no colour management, no premultiplication.
    const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const ctx = new OffscreenCanvas(DEM_SIZE, DEM_SIZE).getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error(`terrain ${z}/${x}/${y}: no 2D canvas`);
    ctx.drawImage(bmp, 0, 0);
    return decodeTerrarium(ctx.getImageData(0, 0, DEM_SIZE, DEM_SIZE).data);
  }

  function load(z: number, x: number, y: number): Promise<Grid> {
    const key = `${z}/${x}/${y}`;
    const cached = cache.get(key);
    if (cached) return cached;
    const p = fetchTile(z, x, y);
    p.catch(() => cache.delete(key));
    cache.set(key, p);
    const oldest = cache.keys().next().value;
    if (cache.size > maxTiles && oldest !== undefined) cache.delete(oldest);
    return p;
  }

  return load;
}

/** Where a padded tile reads the ground beyond its edge. A tile weighs about 170 KB, and the eight around one are
 *  rarely on screen with it: far tiles and their parents stand alone.
 *  - `neighbours`: the eight tiles around it, exact: what a layer read for its numbers needs (slope, contours).
 *  - `coarse`: the one to four tiles two zooms above that hold the rim, shifted in height to meet the tile's own edge.
 *    They are shared by many tiles, and the 3D mesh reads most of them anyway: enough for a picture.
 *  - `none`: the tile's own edge again. */
export type Rim = 'neighbours' | 'coarse' | 'none';

/** Tile z/x/y with `pad` pixels of the ground around it, DEM_SIZE + 2 × pad a side: a blur or a slope read on its
 *  edge then sees the ground beyond it, not a flat rim. Past the poles, or where the ground beyond does not load,
 *  the tile's own edge pixels repeat. */
export async function paddedTile(
  load: DemLoader,
  z: number,
  x: number,
  y: number,
  pad: number,
  rim: Rim = 'neighbours',
): Promise<Grid> {
  const n = 2 ** z;
  const centre = load(z, x, y);
  const [around, coarse] = await Promise.all([
    Promise.all(
      [-1, 0, 1].flatMap((dy) =>
        [-1, 0, 1].map((dx) => {
          if (!dx && !dy) return centre;
          return rim !== 'neighbours' || y + dy < 0 || y + dy >= n
            ? null
            : load(z, (x + dx + n) % n, y + dy).catch(() => null);
        }),
      ),
    ),
    rim === 'coarse' && z > 1 ? coarseRim(load, z, x, y, pad) : null,
  ]);
  const own = await centre;
  const side = DEM_SIZE + 2 * pad;
  const out = new Float32Array(side * side);
  const clamp = (v: number): number => Math.min(DEM_SIZE - 1, Math.max(0, v));
  const steps = coarse && edgeSteps(own, coarse);
  for (let j = 0; j < side; j++) {
    const gy = j - pad;
    const ty = gy < 0 ? 0 : gy < DEM_SIZE ? 1 : 2;
    for (let i = 0; i < side; i++) {
      const gx = i - pad;
      const tx = gx < 0 ? 0 : gx < DEM_SIZE ? 1 : 2;
      const tile = around[ty * 3 + tx];
      if (tile) {
        out[j * side + i] = tile[(gy - (ty - 1) * DEM_SIZE) * DEM_SIZE + gx - (tx - 1) * DEM_SIZE]!;
        continue;
      }
      // Coarse ground lies a few metres off the fine: met at the edge as it is, that step would read as a cliff.
      const [cx, cy] = [clamp(gx), clamp(gy)];
      const there = coarse?.(gx, gy) ?? null;
      const step = cy === 0 ? cx : cy === DEM_SIZE - 1 ? DEM_SIZE + cx : (cx === 0 ? 2 : 3) * DEM_SIZE + cy;
      out[j * side + i] = there === null || !steps ? own[cy * DEM_SIZE + cx]! : there + steps[step]!;
    }
  }
  return out;
}

// How far the tile's own ground stands above the coarse one along its edge: the top row, the bottom one, the left
// column, the right one.
function edgeSteps(own: Grid, coarse: (px: number, py: number) => number | null): Float32Array {
  const last = DEM_SIZE - 1;
  const at = (px: number, py: number): number => own[py * DEM_SIZE + px]! - (coarse(px, py) ?? NaN);
  const out = new Float32Array(4 * DEM_SIZE);
  for (let i = 0; i < DEM_SIZE; i++) {
    out[i] = at(i, 0);
    out[DEM_SIZE + i] = at(i, last);
    out[2 * DEM_SIZE + i] = at(0, i);
    out[3 * DEM_SIZE + i] = at(last, i);
  }
  return out.map((v) => (Number.isNaN(v) ? 0 : v));
}

/** Tile z/x/y with `pad` pixels around it, read between the pixels of the one tile of the zoom above that holds it:
 *  half as fine, for one tile where its four children take four. Beyond that tile, its edge repeats. */
export async function quarterOfParent(load: DemLoader, z: number, x: number, y: number, pad: number): Promise<Grid> {
  const parent = await load(z - 1, x >> 1, y >> 1);
  const side = DEM_SIZE + 2 * pad;
  const out = new Float32Array(side * side);
  const x0 = ((x & 1) * DEM_SIZE) / 2;
  const y0 = ((y & 1) * DEM_SIZE) / 2;
  for (let j = 0; j < side; j++)
    for (let i = 0; i < side; i++)
      out[j * side + i] = sample(parent, DEM_SIZE, x0 + (i - pad + 0.5) / 2, y0 + (j - pad + 0.5) / 2);
  return out;
}

// The ground at a pixel of tile z/x/y or up to `pad` pixels beyond it, read between the pixels of the tiles two zooms
// above; null where they did not load.
async function coarseRim(
  load: DemLoader,
  z: number,
  x: number,
  y: number,
  pad: number,
): Promise<(px: number, py: number) => number | null> {
  const UP = 4; // tiles of zoom z along one of the coarse ones
  const n = 2 ** (z - 2);
  // The span read, in coarse pixels from the map's north-west corner, and the tiles that hold it.
  const span = (t: number): [number, number] => [
    Math.floor((t * DEM_SIZE - pad) / UP - 0.5),
    Math.ceil(((t + 1) * DEM_SIZE + pad) / UP + 0.5),
  ];
  const [x0, x1] = span(x);
  const [y0, y1] = span(y);
  const wide = x1 - x0 + 1;
  const grid = new Float32Array(wide * (y1 - y0 + 1)).fill(NaN);
  const from = (v: number): number => Math.floor(v / DEM_SIZE);
  const tiles: Promise<void>[] = [];
  for (let ty = Math.max(0, from(y0)); ty <= Math.min(n - 1, from(y1)); ty++)
    for (let tx = from(x0); tx <= from(x1); tx++)
      tiles.push(
        load(z - 2, (tx + n) % n, ty).then(
          (tile) => {
            for (let cy = Math.max(y0, ty * DEM_SIZE); cy <= Math.min(y1, (ty + 1) * DEM_SIZE - 1); cy++)
              for (let cx = Math.max(x0, tx * DEM_SIZE); cx <= Math.min(x1, (tx + 1) * DEM_SIZE - 1); cx++)
                grid[(cy - y0) * wide + cx - x0] = tile[(cy - ty * DEM_SIZE) * DEM_SIZE + cx - tx * DEM_SIZE]!;
          },
          () => {}, // its part of the rim repeats the tile's edge
        ),
      );
  await Promise.all(tiles);
  return (px, py) => {
    const cx = (x * DEM_SIZE + px + 0.5) / UP - 0.5 - x0;
    const cy = (y * DEM_SIZE + py + 0.5) / UP - 0.5 - y0;
    const i = Math.floor(cx);
    const j = Math.floor(cy);
    const k = j * wide + i;
    const fx = cx - i;
    const fy = cy - j;
    const h =
      (grid[k]! * (1 - fx) + grid[k + 1]! * fx) * (1 - fy) +
      (grid[k + wide]! * (1 - fx) + grid[k + wide + 1]! * fx) * fy;
    return Number.isNaN(h) ? null : h;
  };
}

/** The ground under each cell of a lattice, read at the zoom whose pixels are no larger than its cells. */
export async function latticeElevations(load: DemLoader, l: Lattice): Promise<Grid> {
  const lat = (l.bounds[1] + l.bounds[3]) / 2;
  let z = 0;
  while (z < 13 && metersPerPixel(lat, z, DEM_SIZE) > l.cell) z++;
  const tiles = new Map<string, Promise<Grid>>();
  const cells: { key: string; at: number }[] = [];
  for (let j = 0; j < l.ny; j++)
    for (let i = 0; i < l.nx; i++) {
      const t = lngLatToTile(...cellLngLat(l, i, j), z, DEM_SIZE);
      const key = `${t.x}/${t.y}`;
      if (!tiles.has(key)) tiles.set(key, load(z, t.x, t.y));
      cells.push({ key, at: t.py * DEM_SIZE + t.px });
    }
  const grids = new Map(await Promise.all([...tiles].map(async ([key, p]) => [key, await p] as const)));
  return Float32Array.from(cells, ({ key, at }) => grids.get(key)?.[at] ?? NaN);
}
