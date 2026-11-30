// Draws the slope, winter snow, rock, wall and terrain-filter raster tiles, finds lines across open terrain and reads the
// relief under the wind map, off the main thread: panning the 3D map never waits on them.
import { createDemLoader, DEM_SIZE, latticeElevations, paddedTile } from './dem.ts';
import { reliefShape } from './flow.ts';
import { terrainPath } from './pathfind.ts';
import {
  boxBlur,
  slopeGrid,
  aspectGrid,
  slopeRGBA,
  winterRGBA,
  seenSnow,
  tileBbox,
  upsampleQuadrant,
  filterRGBA,
  rockRGBA,
  wallRGBA,
  metersPerPixel,
  tileCenterLat,
  SLOPE_SCALE_M,
} from './geo.ts';
import type { Grid, Rgba } from './geo.ts';
import type { WorkerCancel, WorkerReply, WorkerRequest } from './terrain.ts';
import { passImage } from './sites/esri-sentinel.ts';

// The project is type-checked with the page's globals, where `self` is a Window: this is the part of a
// worker's own scope the file uses.
interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest | WorkerCancel>) => void) | null;
  postMessage(reply: WorkerReply, transfer?: Transferable[]): void;
}
const scope = self as unknown as WorkerScope;

// A tile is drawn with the edges of its eight neighbours: room for a screen of tiles and the ring around it.
const loadDem = createDemLoader(48);

// The infrared band that tells snow from cloud is 20 m: one zoom-12 picture of a pass (13 m pixels in the Alps)
// serves every closer zoom, and further out than zoom 10 the snowline alone draws the snow.
const SEEN_ZOOM = 12;
const seenTiles = new Map<string, Promise<Grid | null>>();

async function fetchSeen(z: number, x: number, y: number, date: string): Promise<Grid | null> {
  // Further out, the tile's pixels are already coarser than the band: a smaller picture, scaled up below.
  const picture = await passImage(tileBbox(z, x, y), z < SEEN_ZOOM ? DEM_SIZE / 2 : DEM_SIZE, date);
  if (!picture) return null;
  const bmp = await createImageBitmap(picture, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const ctx = new OffscreenCanvas(DEM_SIZE, DEM_SIZE).getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('no 2D canvas in the worker');
  ctx.drawImage(bmp, 0, 0, DEM_SIZE, DEM_SIZE);
  return seenSnow(ctx.getImageData(0, 0, DEM_SIZE, DEM_SIZE).data);
}

function loadSeen(z: number, x: number, y: number, date: string): Promise<Grid | null> {
  const key = `${date}/${z}/${x}/${y}`;
  const cached = seenTiles.get(key);
  if (cached) return cached;
  const p = fetchSeen(z, x, y, date);
  p.catch(() => seenTiles.delete(key));
  seenTiles.set(key, p);
  const oldest = seenTiles.keys().next().value;
  if (seenTiles.size > 24 && oldest !== undefined) seenTiles.delete(oldest);
  return p;
}

/** What the pass of `date` (YYYYMMDD) saw of a tile, or null when it is too far out to tell. */
async function seenAt(z: number, x: number, y: number, date: number): Promise<Grid | null> {
  if (!date || z < 10) return null;
  const day = String(date).replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3');
  if (z <= SEEN_ZOOM) return loadSeen(z, x, y, day);
  const d = z - SEEN_ZOOM;
  let grid = await loadSeen(SEEN_ZOOM, x >> d, y >> d, day);
  for (let k = d - 1; k >= 0 && grid; k--) grid = upsampleQuadrant(grid, DEM_SIZE, (x >> k) & 1, (y >> k) & 1);
  return grid;
}

async function toPng(rgba: Rgba): Promise<ArrayBuffer> {
  const canvas = new OffscreenCanvas(DEM_SIZE, DEM_SIZE);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2D canvas in the worker');
  ctx.putImageData(new ImageData(rgba, DEM_SIZE, DEM_SIZE), 0, 0);
  return (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
}

// The jobs under way. A tile panned past is cancelled by the page: its job stops at its next step.
const running = new Set<number>();

scope.onmessage = async ({ data }) => {
  if ('cancel' in data) return void running.delete(data.cancel);
  const { id } = data;
  running.add(id);
  try {
    // A line across open terrain for the planner (pathfind.ts): a search too long for the page's own thread.
    if (data.kind === 'path') return scope.postMessage({ id, path: await terrainPath(loadDem, DEM_SIZE, data) });
    if (data.kind === 'relief') {
      const relief = reliefShape(await latticeElevations(loadDem, data.lattice), data.lattice);
      const { elev, ax, ay, block, expo } = relief;
      return scope.postMessage({ id, relief }, [elev.buffer, ax.buffer, ay.buffer, block.buffer, expo.buffer]);
    }
    const { z, x, y } = data;
    const cell = metersPerPixel(tileCenterLat(y, z), z, DEM_SIZE);
    const r = Math.round(SLOPE_SCALE_M / cell);
    // What the blurs (rockRGBA's reach 2 px) and the gradient read past the tile's edge.
    const pad = Math.max(2, r) + 1;
    const side = DEM_SIZE + 2 * pad;
    // A pass that does not load leaves the snowline to draw the tile.
    const [ground, seen] = await Promise.all([
      paddedTile(loadDem, z, x, y, pad),
      data.kind === 'winter' ? seenAt(z, x, y, data.date).catch(() => null) : null,
    ]);
    if (!running.has(id)) return;
    if (data.kind === 'rock') {
      const png = await toPng(rockRGBA(ground, DEM_SIZE, cell, pad));
      return scope.postMessage({ id, png }, [png]);
    }
    const smooth = boxBlur(ground, side, r);
    const slopes = slopeGrid(smooth, side, cell, pad);
    const dem = await loadDem(z, x, y); // in the cache since paddedTile
    const rgba =
      data.kind === 'winter'
        ? winterRGBA(dem, slopes, seen, data.snowline)
        : data.kind === 'filter'
          ? filterRGBA(dem, slopes, aspectGrid(smooth, side, cell, pad), data.filter)
          : data.kind === 'wall'
            ? wallRGBA(slopes)
            : slopeRGBA(slopes);
    const png = await toPng(rgba);
    scope.postMessage({ id, png }, [png]);
  } catch (err) {
    scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  } finally {
    running.delete(id);
  }
};
