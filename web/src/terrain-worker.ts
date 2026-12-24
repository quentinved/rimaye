// Draws the photo, the light, the winter snow, the official maps, the slope, rock, wall and terrain-filter tiles, the
// contours and the line of one height, finds lines across open terrain and reads the relief under the wind map, off the
// main thread: panning the 3D map never waits on them.
import { createDemLoader, DEM_SIZE, latticeElevations, paddedTile, quarterOfParent } from './dem.ts';
import { reliefShape } from './flow.ts';
import { terrainPath } from './pathfind.ts';
import { contourInterval, contourTile, halve, traceContours, withoutCliffs } from './contours.ts';
import { rayHeights, sample } from './shadows.ts';
import { lightRGBA } from './light.ts';
import { composePhoto } from './photo.ts';
import { drawSheet } from './sheets.ts';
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
  encodeTerrarium,
  metersPerPixel,
  tileCenterLat,
  SLOPE_SCALE_M,
} from './geo.ts';
import type { Grid, Rgba } from './geo.ts';
import type { WorkerCancel, WorkerReply, WorkerRequest } from './terrain.ts';
import { BRIGHT, passImage } from './sites/esri-sentinel.ts';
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

// MapLibre's 3D mesh reads the terrain every other pixel (128 cells over half a 512 px tile). Drawn from the zoom above,
// whose pixels are that wide, it loads a quarter of the tiles for the same shape; smoothed over a cell first, a cliff's
// edge does not fall between two readings as a row of spikes.
const MESH_BLUR = 2;

// The slopes the light reads, smoothed over about this much.
const LIGHT_SMOOTH_M = 3;

// Contours are traced on the terrain smoothed over about this much: the laser terrain's every boulder would
// otherwise curl each line into a fringe.
const CONTOUR_SMOOTH_M = 8;

// A ridge shades ground far beyond its own tile: 2 km of relief under a sun 10° up throws a shadow 11 km long. Each
// tile of light first follows the sun's ray over three tiles' width of coarser terrain (zoom 11 at most: 40 km in the
// Alps), shared by every tile it holds, its outer ring two zooms coarser still, then over its own laser terrain for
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
    far = paddedTile(loadDem, zc, xc, yc, DEM_SIZE, 'coarse').then((dem) => {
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
  // The band's own pixels, 20 m, or the tile's where they are coarser: a smaller picture, scaled up below.
  const picture = await passImage(tileBbox(z, x, y), z < SEEN_ZOOM ? DEM_SIZE / 2 : 384, from, to);
  if (!picture) return null;
  const bmp = await createImageBitmap(picture, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const ctx = new OffscreenCanvas(DEM_SIZE, DEM_SIZE).getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('no 2D canvas in the worker');
  ctx.drawImage(bmp, 0, 0, DEM_SIZE, DEM_SIZE);
  return seenSnow(ctx.getImageData(0, 0, DEM_SIZE, DEM_SIZE).data, BRIGHT);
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

// The photo of a tile, one zoom deeper than it and 256 px a piece: drawn on the map, combed across the walls and read
// for the edge of the snow, put together once for all three.
const photos = new Map<string, Promise<OffscreenCanvasRenderingContext2D | null>>();
function photoUnder(z: number, x: number, y: number): Promise<OffscreenCanvasRenderingContext2D | null> {
  const key = `${z}/${x}/${y}`;
  const cached = photos.get(key);
  if (cached) return cached;
  const p = composePhoto(z, x, y, 2);
  p.catch(() => photos.delete(key));
  photos.set(key, p);
  const oldest = photos.keys().next().value;
  if (photos.size > 20 && oldest !== undefined) photos.delete(oldest);
  return p;
}

const photoPixels = async (z: number, x: number, y: number): Promise<Uint8ClampedArray | null> =>
  (await photoUnder(z, x, y))?.getImageData(0, 0, DEM_SIZE, DEM_SIZE).data ?? null;

// Handed over as it is: written as a PNG here and read back by the page, a tile waited 30 ms more.
const toBitmap = (rgba: Rgba): Promise<ImageBitmap> => createImageBitmap(new ImageData(rgba, DEM_SIZE, DEM_SIZE));

const ONE_LEVEL = 1e5; // metres: wider than any terrain

// Later than anything already here.
const soon = (): Promise<'late'> => new Promise((done) => setTimeout(done, 0, 'late'));
// A tile of a map that draws nothing there: clear. Failing instead, MapLibre would stretch the last tile that loaded.
const nothing = (): Promise<ImageBitmap> => createImageBitmap(new ImageData(1, 1));
// No photo at all, for lack of network or of a site that has one: the page counts the tile as missing, as a 404 is.
const missing = (id: number): void => scope.postMessage({ id, error: 'no photo', status: 404 });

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
    const reply = (bitmap: ImageBitmap, partial = false): void => scope.postMessage({ id, bitmap, partial }, [bitmap]);
    if (data.kind === 'mesh') {
      const pad = MESH_BLUR + 1;
      const ground =
        z > 0 ? await quarterOfParent(loadDem, z, x, y, pad) : await paddedTile(loadDem, z, x, y, pad, 'none');
      if (!running.has(id)) return;
      return reply(await toBitmap(encodeTerrarium(boxBlur(ground, DEM_SIZE + 2 * pad, MESH_BLUR), DEM_SIZE, pad)));
    }
    if (data.kind === 'photo') {
      const photo = await photoUnder(z, x, y);
      if (!running.has(id)) return;
      if (data.fine === 0) return photo ? reply(await createImageBitmap(photo.canvas)) : missing(id);
      const fine = await composePhoto(z, x, y, 4, photo?.canvas ?? null);
      return fine ? reply(fine.canvas.transferToImageBitmap()) : missing(id);
    }
    if (data.kind === 'sheet') return reply((await drawSheet(data.sheet, z, x, y)) ?? (await nothing()));
    const cell = metersPerPixel(tileCenterLat(y, z), z, DEM_SIZE);
    if (data.kind === 'light') {
      const { azimuth, altitude, cast } = data;
      // About 400 m of terrain all round: near a tile's edge, the ray back to the sun leaves through its side, and a
      // ridge that close must shade the cell the same from either tile. Read coarse, like the snow's rim: exact
      // neighbours cost every tile eight more, which doubled the terrain a first view loads (an iPad's went from 67
      // tiles to 134), for shadows no eye tells apart.
      const pad = cast ? Math.min(160, Math.max(32, Math.round(400 / cell))) : Math.max(8, Math.round(70 / cell));
      const side = DEM_SIZE + 2 * pad;
      const [ground, far] = await Promise.all([
        paddedTile(loadDem, z, x, y, pad, 'coarse'),
        cast ? farRay(z, x, y, azimuth, altitude) : null,
      ]);
      if (!running.has(id)) return;
      // The laser terrain's every boulder and wall of a field would otherwise catch the light.
      const smooth = boxBlur(ground, side, Math.round(LIGHT_SMOOTH_M / cell));
      let ray: Grid | null = null;
      if (far) {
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
        ray = rayHeights(smooth, side, cell, azimuth, altitude, entry);
      }
      const light = lightRGBA(smooth, ray, DEM_SIZE, pad, cell, azimuth, altitude, Math.max(3, cell));
      return reply(await toBitmap(light));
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
      // Ridges look 300 m around, over the neighbours' ground: read coarse, as the light's rim is.
      const ground = await paddedTile(loadDem, z, x, y, pad, reading.id === 'position' ? 'coarse' : 'neighbours');
      if (!running.has(id)) return;
      return reply(await toBitmap(readingRGBA(reading.id, ground, DEM_SIZE, cell, pad)));
    }
    const r = Math.round(SLOPE_SCALE_M / cell);
    // What the blurs (rockRGBA's reach 2 px) and the gradient read past the tile's edge.
    const pad = Math.max(2, r) + 1;
    const side = DEM_SIZE + 2 * pad;
    // The snow and the walls are pictures, on by default: a coarse rim is enough for them. The layers read
    // for their numbers keep their exact neighbours.
    const rim = data.kind === 'winter' || data.kind === 'wall' ? 'coarse' : 'neighbours';
    // A pass that does not load leaves the snowline to draw the tile.
    const pass = data.kind === 'winter' ? seenAt(z, x, y, data.date).catch(() => null) : null;
    const [ground, photo, danger] = await Promise.all([
      paddedTile(loadDem, z, x, y, pad, rim),
      // The snow's edge follows the photo from the zoom whose pixels are the pass's: further out it has nothing finer.
      data.kind === 'wall' || (data.kind === 'winter' && z >= SEEN_ZOOM) ? photoPixels(z, x, y) : null,
      data.kind === 'danger' ? dangerUnder(z, x, y, data.date, data.pm === 1) : null,
    ]);
    // The satellite takes two to five seconds to answer: the snowline draws the snow meanwhile, and the page asks again
    // for what the pass saw.
    const seen = data.kind === 'winter' && data.wait === 0 ? await Promise.race([pass, soon()]) : await pass;
    if (!running.has(id)) return;
    if (data.kind === 'rock') {
      return reply(await toBitmap(rockRGBA(ground, DEM_SIZE, cell, pad)));
    }
    const smooth = boxBlur(ground, side, r);
    const slopes = slopeGrid(smooth, side, cell, pad);
    const dem = await loadDem(z, x, y); // in the cache since paddedTile
    const rgba =
      data.kind === 'winter'
        ? winterRGBA(
            dem,
            slopes,
            seen === 'late' ? null : seen,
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
    reply(await toBitmap(rgba), seen === 'late');
  } catch (err) {
    scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  } finally {
    running.delete(id);
  }
};
