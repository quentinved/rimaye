// Elevation grids for analysis (slope and snow layers, profiles, fly-overs), from the same open terrain tiles
// the 3D map draws: Mapterhorn (Terrarium, 512 px), built from the best open LiDAR per country (IGN, swisstopo,
// Austria, Italy...) and Copernicus 30 m elsewhere. Works in the page and in a worker.
import { decodeTerrarium, lngLatToTile, metersPerPixel, upsampleQuadrant } from './geo.ts';
import type { Grid } from './geo.ts';
import { cellLngLat } from './flow.ts';
import type { Lattice } from './flow.ts';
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
 *  - `parents`: the four tiles of the zoom above that hold the rim, half as fine and shared by more tiles.
 *  - `none`: the tile's own edge again. */
export type Rim = 'neighbours' | 'parents' | 'none';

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
    rim === 'parents' && z > 0 ? parentRim(load, z, x, y) : null,
  ]);
  const own = await centre;
  const side = DEM_SIZE + 2 * pad;
  const out = new Float32Array(side * side);
  const clamp = (v: number): number => Math.min(DEM_SIZE - 1, Math.max(0, v));
  for (let j = 0; j < side; j++) {
    const gy = j - pad;
    const ty = gy < 0 ? 0 : gy < DEM_SIZE ? 1 : 2;
    for (let i = 0; i < side; i++) {
      const gx = i - pad;
      const tx = gx < 0 ? 0 : gx < DEM_SIZE ? 1 : 2;
      const tile = around[ty * 3 + tx];
      out[j * side + i] = tile
        ? tile[(gy - (ty - 1) * DEM_SIZE) * DEM_SIZE + gx - (tx - 1) * DEM_SIZE]!
        : (coarse?.(x * DEM_SIZE + gx, y * DEM_SIZE + gy) ?? own[clamp(gy) * DEM_SIZE + clamp(gx)]!);
    }
  }
  return out;
}

// The ground at a pixel of zoom z (counted from the map's north-west corner), read between the pixels of the zoom
// above; null where that zoom did not load. Loads the two by two tiles there that hold the rim of tile z/x/y.
async function parentRim(
  load: DemLoader,
  z: number,
  x: number,
  y: number,
): Promise<(px: number, py: number) => number | null> {
  const n = 2 ** (z - 1);
  const tx0 = (x - 1) >> 1;
  const ty0 = (y - 1) >> 1;
  // West to east, then north to south. Read by index, not by a key built per pixel: a rim a tile wide (the
  // shadows' far ray) reads two million pixels.
  const tiles = await Promise.all(
    [ty0, ty0 + 1].flatMap((ty) =>
      [tx0, tx0 + 1].map((tx) => (ty < 0 || ty >= n ? null : load(z - 1, (tx + n) % n, ty).catch(() => null))),
    ),
  );
  const at = (cx: number, cy: number): number | null => {
    const i = Math.floor(cx / DEM_SIZE) - tx0;
    const j = Math.floor(cy / DEM_SIZE) - ty0;
    const tile = i === 0 || i === 1 ? (j === 0 || j === 1 ? tiles[j * 2 + i] : null) : null;
    return tile ? tile[(cy & (DEM_SIZE - 1)) * DEM_SIZE + (cx & (DEM_SIZE - 1))]! : null;
  };
  return (px, py) => {
    const cx = (px + 0.5) / 2 - 0.5;
    const cy = (py + 0.5) / 2 - 0.5;
    const x0 = Math.floor(cx);
    const y0 = Math.floor(cy);
    const [a, b, c, d] = [at(x0, y0), at(x0 + 1, y0), at(x0, y0 + 1), at(x0 + 1, y0 + 1)];
    if (a === null || b === null || c === null || d === null) return null;
    const fx = cx - x0;
    const fy = cy - y0;
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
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
