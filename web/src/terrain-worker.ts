// Draws the slope, winter snow, rock, wall and terrain-filter raster tiles, the contours and the line of one height, finds lines across open terrain and reads the
// relief under the wind map, off the main thread: panning the 3D map never waits on them.
import { createDemLoader, DEM_SIZE, latticeElevations, paddedTile } from './dem.ts';
import { reliefShape } from './flow.ts';
import { terrainPath } from './pathfind.ts';
import { contourInterval, contourTile, halve, traceContours, withoutCliffs } from './contours.ts';
import { rayHeights, sample, shadowRGBA } from './shadows.ts';
import {
  boxBlur,
  slopeGrid,
  aspectGrid,
  slopeRGBA,
  winterRGBA,
  lateWinter,
  photoContrast,
  seenSnow,
  tileBbox,
  upsampleQuadrant,
  filterRGBA,
  rockRGBA,
  wallRGBA,
  clearBeyond,
  clearWhitePixels,
  lngLatToTile,
  encodeTerrarium,
  metersPerPixel,
  tileCenterLat,
  SLOPE_SCALE_M,
} from './geo.ts';
import type { Grid, Rgba } from './geo.ts';
import type { WorkerCancel, WorkerReply, WorkerRequest } from './terrain.ts';
import { passImage } from './sites/esri-sentinel.ts';
import { AERIALS, aerialTile } from './sites/aerial.ts';
import type { Bounds } from './sites/aerial.ts';
import { dangerRGBA } from './slope-danger.ts';
import { dangerUnder } from './danger-tiles.ts';
import { READINGS, readingPad, readingRGBA } from './readings.ts';

// The project is type-checked with the page's globals, where `self` is a Window: this is the part of a
// worker's own scope the file uses.
interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest | WorkerCancel>) => void) | null;
  postMessage(reply: WorkerReply, transfer?: Transferable[]): void;
}
const scope = self as unknown as WorkerScope;

// A tile is drawn with the edges of its eight neighbours: room for a screen of tiles and the ring around it.
// Up to four workers share a screen (terrain.ts), so each keeps a part of it.
const loadDem = createDemLoader(32);

// MapLibre's 3D mesh reads the terrain every fourth pixel (128 cells over a 512 px tile). Smoothed over as much
// first, a cliff's edge no longer falls between two readings as a row of spikes.
const MESH_BLUR = 2;

// Contours are traced on the terrain smoothed over about this much: the laser terrain's every boulder would
// otherwise curl each line into a fringe.
const CONTOUR_SMOOTH_M = 8;

// A ridge shades ground far beyond its own tile: 2 km of relief under a sun 10° up throws a shadow 11 km long. Each
// shadow tile first follows the sun's ray over three tiles' width of coarser terrain (zoom 11 at most: 40 km in the
// Alps), shared by every tile it holds, its outer ring from the zoom above that, then over its own laser terrain for
// the edges.
// shortcut: under a sun lower than about 5°, shadows longer than a coarse tile are cut short; a fourth ring of
// coarse tiles would reach them.
const SHADOW_FAR_ZOOM = 11;
interface FarRay {
  ray: Grid;
  dem: Grid;
  zc: number;
  xc: number;
  yc: number;
}
const farRays = new Map<string, Promise<FarRay>>();
function farRay(z: number, x: number, y: number, azimuth: number, altitude: number): Promise<FarRay> {
  const zc = Math.max(0, Math.min(SHADOW_FAR_ZOOM, z - 2));
  const s = 2 ** (z - zc);
  const xc = Math.floor(x / s);
  const yc = Math.floor(y / s);
  const key = `${zc}/${xc}/${yc}/${azimuth}/${altitude}`;
  let far = farRays.get(key);
  if (!far) {
    far = paddedTile(loadDem, zc, xc, yc, DEM_SIZE, 'parents').then((dem) => {
      const cell = metersPerPixel(tileCenterLat(yc, zc), zc, DEM_SIZE);
      return { ray: rayHeights(dem, 3 * DEM_SIZE, cell, azimuth, altitude), dem, zc, xc, yc };
    });
    far.catch(() => farRays.delete(key));
    farRays.set(key, far);
    const oldest = farRays.keys().next().value;
    if (farRays.size > 4 && oldest !== undefined) farRays.delete(oldest);
  }
  return far;
}

// The infrared band that tells snow from cloud is 20 m: one zoom-12 picture of a pass (13 m pixels in the Alps)
// serves every closer zoom, and further out than zoom 10 the snowline alone draws the snow.
const SEEN_ZOOM = 12;
// What the photo compares a pixel with to place the snow's edge: the ground one reading of the pass covers.
const SNOW_PATCH_M = 15;
const seenTiles = new Map<string, Promise<Grid | null>>();

async function fetchSeen(z: number, x: number, y: number, from: string, to: string): Promise<Grid | null> {
  // Further out, the tile's pixels are already coarser than the band: a smaller picture, scaled up below.
  const picture = await passImage(tileBbox(z, x, y), z < SEEN_ZOOM ? DEM_SIZE / 2 : DEM_SIZE, from, to);
  if (!picture) return null;
  const bmp = await createImageBitmap(picture, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const ctx = new OffscreenCanvas(DEM_SIZE, DEM_SIZE).getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('no 2D canvas in the worker');
  ctx.drawImage(bmp, 0, 0, DEM_SIZE, DEM_SIZE);
  return seenSnow(ctx.getImageData(0, 0, DEM_SIZE, DEM_SIZE).data);
}

function loadSeen(z: number, x: number, y: number, from: string, to: string): Promise<Grid | null> {
  const key = `${from}/${to}/${z}/${x}/${y}`;
  const cached = seenTiles.get(key);
  if (cached) return cached;
  const p = fetchSeen(z, x, y, from, to);
  p.catch(() => seenTiles.delete(key));
  seenTiles.set(key, p);
  const oldest = seenTiles.keys().next().value;
  if (seenTiles.size > 24 && oldest !== undefined) seenTiles.delete(oldest);
  return p;
}

/** What the pass of `date` (YYYYMMDD), or the late winter of the year `date` (YYYY), saw of a tile; null when it is
 *  too far out to tell. */
async function seenAt(z: number, x: number, y: number, date: number): Promise<Grid | null> {
  if (!date || z < 10) return null;
  const day = String(date).replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3');
  const [from, to] = date < 1e4 ? lateWinter(date) : [day, day];
  if (z <= SEEN_ZOOM) return loadSeen(z, x, y, from, to);
  const d = z - SEEN_ZOOM;
  let grid = await loadSeen(SEEN_ZOOM, x >> d, y >> d, from, to);
  for (let k = d - 1; k >= 0 && grid; k--) grid = upsampleQuadrant(grid, DEM_SIZE, (x >> k) & 1, (y >> k) & 1);
  return grid;
}

// The photo under a terrain tile as the satellite base shows it: every photo of the stack over the tile, one zoom
// deeper and 256 px a piece, as MapLibre draws them, each with its white "no picture" cleared. Null when Esri's,
// at the bottom, does not load: the wall is then left to the photo itself.
async function fetchPhoto(z: number, x: number, y: number): Promise<Uint8ClampedArray | null> {
  const ctx = new OffscreenCanvas(DEM_SIZE, DEM_SIZE).getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('no 2D canvas in the worker');
  const half = DEM_SIZE / 2;
  const quarters = await Promise.all(
    [0, 1].flatMap((dy) =>
      [0, 1].map(async (dx) => {
        const [qz, qx, qy] = [z + 1, 2 * x + dx, 2 * y + dy];
        const over = AERIALS.filter((a) => qz >= (a.minzoom ?? 0) && (!a.bounds || coversTile(a.bounds, qz, qx, qy)));
        const tiles = await Promise.all(over.map((a) => aerialTile(a, qz, qx, qy).catch(() => null)));
        return { dx, dy, layers: over.map((a, i) => ({ blank: a.blank, tile: tiles[i] })) };
      }),
    ),
  );
  if (quarters.some((q) => !q.layers[0]?.tile)) return null;
  const scratch = new OffscreenCanvas(half, half).getContext('2d', { willReadFrequently: true });
  if (!scratch) throw new Error('no 2D canvas in the worker');
  for (const { dx, dy, layers } of quarters)
    for (const { blank, tile } of layers) {
      if (!tile) continue;
      if (blank) {
        scratch.clearRect(0, 0, half, half);
        scratch.drawImage(tile, 0, 0, half, half);
        const px = scratch.getImageData(0, 0, half, half);
        (blank === 'white pixels' ? clearWhitePixels : clearBeyond)(px.data);
        scratch.putImageData(px, 0, 0);
        ctx.drawImage(scratch.canvas, dx * half, dy * half);
      } else ctx.drawImage(tile, dx * half, dy * half, half, half);
      tile.close();
    }
  return ctx.getImageData(0, 0, DEM_SIZE, DEM_SIZE).data;
}

// The walls and the snow of a tile read the same photo: fetched and put together once for both.
const photos = new Map<string, Promise<Uint8ClampedArray | null>>();
function photoUnder(z: number, x: number, y: number): Promise<Uint8ClampedArray | null> {
  const key = `${z}/${x}/${y}`;
  const cached = photos.get(key);
  if (cached) return cached;
  const p = fetchPhoto(z, x, y);
  p.catch(() => photos.delete(key));
  photos.set(key, p);
  const oldest = photos.keys().next().value;
  if (photos.size > 20 && oldest !== undefined) photos.delete(oldest);
  return p;
}

// Whether a box holds part of tile z/x/y, as MapLibre's `bounds` decide which tiles a source asks for.
function coversTile([west, south, east, north]: Bounds, z: number, x: number, y: number): boolean {
  const nw = lngLatToTile(west, north, z);
  const se = lngLatToTile(east, south, z);
  return x >= nw.x && x <= se.x && y >= nw.y && y <= se.y;
}

async function toPng(rgba: Rgba): Promise<ArrayBuffer> {
  const canvas = new OffscreenCanvas(DEM_SIZE, DEM_SIZE);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2D canvas in the worker');
  ctx.putImageData(new ImageData(rgba, DEM_SIZE, DEM_SIZE), 0, 0);
  return (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
}

const ONE_LEVEL = 1e5; // metres: wider than any terrain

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
    if (data.kind === 'mesh') {
      const pad = MESH_BLUR + 1;
      // Its own edge for a rim: MapLibre hangs a skirt under each tile's edge, which hides the few metres two
      // tiles differ by there, and the mesh also asks for parents and far tiles whose neighbours nothing else needs.
      const ground = await paddedTile(loadDem, z, x, y, pad, 'none');
      if (!running.has(id)) return;
      const rgba = encodeTerrarium(boxBlur(ground, DEM_SIZE + 2 * pad, MESH_BLUR), DEM_SIZE, pad);
      const bitmap = await createImageBitmap(new ImageData(rgba, DEM_SIZE, DEM_SIZE));
      return scope.postMessage({ id, bitmap }, [bitmap]);
    }
    const cell = metersPerPixel(tileCenterLat(y, z), z, DEM_SIZE);
    if (data.kind === 'shadow') {
      const { azimuth, altitude } = data;
      // About 400 m of terrain all round: near a tile's edge, the ray back to the sun leaves through its side, and a
      // ridge that close must shade the cell the same from either tile. Read from the zoom above, like the snow's
      // rim: exact neighbours cost every tile eight more, which doubled the terrain a first view loads (an iPad's
      // went from 67 tiles to 134), for shadows no eye tells apart.
      const pad = Math.min(160, Math.max(32, Math.round(400 / cell)));
      const side = DEM_SIZE + 2 * pad;
      const [ground, far] = await Promise.all([
        paddedTile(loadDem, z, x, y, pad, 'parents'),
        farRay(z, x, y, azimuth, altitude),
      ]);
      if (!running.has(id)) return;
      const s = 2 ** (z - far.zc);
      const wide = 3 * DEM_SIZE;
      // The ray where the sweep comes in, read from the coarse terrain, which starts a coarse tile west and north
      // of the one that holds this tile. Only a ray that clears the coarse ground there: its own slope is the
      // laser terrain's to draw.
      const entry = (i: number, j: number): number => {
        const cx = (x * DEM_SIZE + i - pad + 0.5) / s - (far.xc - 1) * DEM_SIZE;
        const cy = (y * DEM_SIZE + j - pad + 0.5) / s - (far.yc - 1) * DEM_SIZE;
        const r = sample(far.ray, wide, cx, cy);
        return r - sample(far.dem, wide, cx, cy) > 4 ? r : -Infinity;
      };
      const smooth = boxBlur(ground, side, Math.max(1, Math.round(3 / cell)));
      const ray = rayHeights(smooth, side, cell, azimuth, altitude, entry);
      const png = await toPng(shadowRGBA(smooth, ray, DEM_SIZE, pad, cell, azimuth, altitude, Math.max(3, cell)));
      return scope.postMessage({ id, png }, [png]);
    }
    if (data.kind === 'contour' || data.kind === 'iso') {
      const blur = Math.max(1, Math.round(CONTOUR_SMOOTH_M / cell));
      const pad = 2 * Math.ceil((blur + 4) / 2); // even, so the halved grid keeps whole pixels of padding
      const side = DEM_SIZE + 2 * pad;
      const ground = await paddedTile(loadDem, z, x, y, pad);
      if (!running.has(id)) return;
      const { step, index } = contourInterval(z);
      const open = withoutCliffs(halve(boxBlur(ground, side, blur), side), side / 2, 2 * cell);
      // One height alone: the terrain lowered by it and traced at a step no mountain spans leaves the line at zero.
      const lines =
        data.kind === 'iso'
          ? traceContours(
              open.map((h) => h - data.level),
              side / 2,
              pad / 2,
              ONE_LEVEL,
            )
          : traceContours(open, side / 2, pad / 2, step);
      const pbf = contourTile(lines, DEM_SIZE / 2, data.kind === 'iso' ? ONE_LEVEL : index).buffer as ArrayBuffer;
      return scope.postMessage({ id, pbf }, [pbf]);
    }
    if (data.kind === 'read') {
      const reading = READINGS[data.reading];
      if (!reading) throw new Error(`no terrain reading ${data.reading}`);
      const pad = readingPad(reading.id, cell);
      // Ridges look 300 m around, over the neighbours' ground: read from the zoom above, as the shadows' rim is.
      const ground = await paddedTile(loadDem, z, x, y, pad, reading.id === 'position' ? 'parents' : 'neighbours');
      if (!running.has(id)) return;
      const png = await toPng(readingRGBA(reading.id, ground, DEM_SIZE, cell, pad));
      return scope.postMessage({ id, png }, [png]);
    }
    const r = Math.round(SLOPE_SCALE_M / cell);
    // What the blurs (rockRGBA's reach 2 px) and the gradient read past the tile's edge.
    const pad = Math.max(2, r) + 1;
    const side = DEM_SIZE + 2 * pad;
    // A pass that does not load leaves the snowline to draw the tile.
    // The snow and the walls are pictures, on by default: a rim half as fine is enough for them. The layers read
    // for their numbers keep their exact neighbours.
    const rim = data.kind === 'winter' || data.kind === 'wall' ? 'parents' : 'neighbours';
    const [ground, seen, photo, danger] = await Promise.all([
      paddedTile(loadDem, z, x, y, pad, rim),
      data.kind === 'winter' ? seenAt(z, x, y, data.date).catch(() => null) : null,
      // The snow's edge follows the photo from the zoom whose pixels are the pass's: further out it has nothing finer.
      data.kind === 'wall' || (data.kind === 'winter' && z >= SEEN_ZOOM) ? photoUnder(z, x, y) : null,
      data.kind === 'danger' ? dangerUnder(z, x, y, data.date, data.pm === 1) : null,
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
        ? winterRGBA(
            dem,
            slopes,
            seen,
            data.snowline,
            DEM_SIZE,
            photo && photoContrast(photo, DEM_SIZE, Math.max(2, Math.round(SNOW_PATCH_M / cell))),
          )
        : data.kind === 'filter'
          ? filterRGBA(dem, slopes, aspectGrid(smooth, side, cell, pad), data.filter)
          : data.kind === 'wall'
            ? photo
              ? wallRGBA(ground, slopes, photo, DEM_SIZE, cell, pad)
              : new Uint8ClampedArray(DEM_SIZE * DEM_SIZE * 4)
            : danger
              ? dangerRGBA(slopes, aspectGrid(smooth, side, cell, pad), dem, danger.grid, DEM_SIZE, danger.levelAt)
              : slopeRGBA(slopes);
    const png = await toPng(rgba);
    scope.postMessage({ id, png }, [png]);
  } catch (err) {
    scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  } finally {
    running.delete(id);
  }
};
