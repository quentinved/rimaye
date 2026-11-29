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

/** Tile z/x/y with `pad` pixels of its neighbours all round, DEM_SIZE + 2 × pad a side: a blur or a slope read on
 *  its edge then sees the ground beyond it, not a flat rim. Past the poles, or where a neighbour does not load,
 *  the tile's own edge pixels repeat. */
export async function paddedTile(load: DemLoader, z: number, x: number, y: number, pad: number): Promise<Grid> {
  const n = 2 ** z;
  const centre = load(z, x, y);
  const around = await Promise.all(
    [-1, 0, 1].flatMap((dy) =>
      [-1, 0, 1].map((dx) =>
        y + dy < 0 || y + dy >= n ? null : dx || dy ? load(z, (x + dx + n) % n, y + dy).catch(() => null) : centre,
      ),
    ),
  );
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
        : own[clamp(gy) * DEM_SIZE + clamp(gx)]!;
    }
  }
  return out;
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
