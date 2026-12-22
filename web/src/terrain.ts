// Terrain beyond the 3D mesh (which MapLibre loads itself, in its workers): slope and winter snow raster tiles drawn
// by a worker, and elevation/slope lookups along lines for profiles and fly-overs.
import type * as MapLibre from 'maplibre-gl';
import { createDemLoader, DEM_SIZE } from './dem.ts';
import { slopeAt, aspectAt, ASPECTS, metersPerPixel, lngLatToTile } from './geo.ts';
import type { Aspect, Coord, LngLat, TerrainFilter } from './geo.ts';
import type { PathJob } from './pathfind.ts';
import type { Lattice, Relief } from './flow.ts';

const loadDem = createDemLoader(16);

/** One raster tile for the worker to draw. */
export type TileJob =
  | { kind: 'slope' | 'rock' | 'wall' | 'mesh' | 'contour'; z: number; x: number; y: number }
  /** `date`: the satellite pass, as YYYYMMDD, or YYYY for that year's late-winter mosaic; 0 for none, the snowline
   *  alone. */
  | { kind: 'winter'; z: number; x: number; y: number; snowline: number; date: number }
  | { kind: 'filter'; z: number; x: number; y: number; filter: TerrainFilter }
  /** `reading`: its place in READINGS (readings.ts). */
  | { kind: 'read'; z: number; x: number; y: number; reading: number }
  /** The contour of one height (m) alone, as a vector tile: the freezing level on the relief. */
  | { kind: 'iso'; z: number; x: number; y: number; level: number }
  /** The sun's azimuth (degrees from north) and altitude (degrees). */
  | { kind: 'shadow'; z: number; x: number; y: number; azimuth: number; altitude: number }
  /** The bulletins' day, as YYYYMMDD, and 1 for their afternoon ratings. */
  | { kind: 'danger'; z: number; x: number; y: number; date: number; pm: number };
/** What the page asks the terrain worker: a tile, a line across open terrain, or the relief under the wind map. */
export type WorkerJob = TileJob | ({ kind: 'path' } & PathJob) | { kind: 'relief'; lattice: Lattice };
export type WorkerRequest = WorkerJob & { id: number };
/** The page no longer needs the answer to request `cancel` (MapLibre dropped the tile). */
export interface WorkerCancel {
  cancel: number;
}
/** What the worker answers, under the id of the request. */
export type WorkerReply =
  | { id: number; png: ArrayBuffer }
  /** A vector tile (contours). */
  | { id: number; pbf: ArrayBuffer }
  | { id: number; bitmap: ImageBitmap }
  | { id: number; path: LngLat[] | null }
  | { id: number; relief: Relief }
  | { id: number; error: string };

/** Elevation (m), slope (degrees) and aspect of the terrain at a point; NaN where there is no data. */
export interface TerrainPoint {
  e: number;
  slope: number;
  aspect?: Aspect;
}

interface Pending {
  resolve: (reply: WorkerReply) => void;
  reject: (error: Error) => void;
}

let askWorker: (job: WorkerJob, signal?: AbortSignal) => Promise<WorkerReply> = () =>
  Promise.reject(new Error('le calcul du terrain n’a pas démarré'));

// A line across open terrain from `from` to `to`, found in the worker (see pathfind.ts terrainPath): null
// when there is none.
export const findTerrainPath = (job: PathJob): Promise<LngLat[] | null> =>
  askWorker({ kind: 'path', ...job }).then((r) => ('path' in r ? r.path : null));

// How the ground under a lattice meets the wind (flow.ts reliefShape), read in the worker.
export async function reliefUnder(lattice: Lattice): Promise<Relief> {
  const reply = await askWorker({ kind: 'relief', lattice });
  if (!('relief' in reply)) throw new Error('terrain worker: no relief');
  return reply.relief;
}

/** Which of `size` workers draws a job. The layers of one place go to the same one, which has its terrain and its photo
 *  already decoded; neighbouring places go to different ones. */
export function workerFor(job: WorkerJob, size: number): number {
  return 'z' in job ? ((job.x >> 1) + 2 * (job.y >> 1)) % size : 0;
}

// Half the cores, the other half being MapLibre's and the page's; a phone has the memory for two.
const poolSize = (): number =>
  Math.max(1, Math.min(window.innerWidth < 760 ? 2 : 4, Math.floor((navigator.hardwareConcurrency || 4) / 2)));

// Starts the workers and gives MapLibre the `slope://{z}/{x}/{y}`, `rock://{z}/{x}/{y}`, `wall://{z}/{x}/{y}`,
// `mesh://{z}/{x}/{y}` (the terrain of the 3D mesh, smoothed), `contour://{z}/{x}/{y}` (vector contour lines),
// `iso://{z}/{x}/{y}/{level}` (the contour of one height),
// `shadow://{z}/{x}/{y}/{azimuth}/{altitude}` (the shadows ridges cast),
// `danger://{z}/{x}/{y}/{date}/{pm}` (the day's avalanche danger on each slope, slope-danger.ts),
// `read://{z}/{x}/{y}/{reading}` (aspect, altitude, flat ground… readings.ts),
// `winter://{z}/{x}/{y}/{snowline}/{date}` and `filter://{z}/{x}/{y}/{smin}/{smax}/{aspect mask}/{emin}/{emax}` tiles
// it draws (terrain-worker.ts).
export function registerTerrainProtocols(maplibregl: typeof MapLibre): void {
  const workers = Array.from(
    { length: poolSize() },
    () => new Worker(new URL('./terrain-worker.ts', import.meta.url), { type: 'module' }),
  );
  const pending = new Map<number, Pending>();
  let next = 0;
  const answered = ({ data }: MessageEvent<WorkerReply>) => {
    const p = pending.get(data.id);
    pending.delete(data.id);
    if ('error' in data && data.error) p?.reject(new Error(data.error));
    else p?.resolve(data);
  };
  for (const worker of workers) worker.onmessage = answered;
  // A worker that does not load, or dies, answers nothing: whoever waits is told, not left waiting, and so is
  // whoever asks later.
  let failed: Error | null = null;
  const died = (e: ErrorEvent): void => {
    failed = new Error(e.message || 'le calcul du terrain s’est arrêté');
    for (const p of pending.values()) p.reject(failed);
    pending.clear();
  };
  for (const worker of workers) worker.onerror = died;
  askWorker = (job, signal) =>
    new Promise((resolve, reject) => {
      if (failed) return reject(failed);
      const id = next++;
      const worker = workers[workerFor(job, workers.length)]!;
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, ...job } satisfies WorkerRequest);
      signal?.addEventListener(
        'abort',
        () => {
          if (!pending.delete(id)) return;
          worker.postMessage({ cancel: id } satisfies WorkerCancel);
          reject(signal.reason);
        },
        { once: true },
      );
    });
  const ask = async (job: TileJob, { signal }: AbortController): Promise<{ data: ArrayBuffer | ImageBitmap }> => {
    const reply = await askWorker(job, signal);
    if ('png' in reply) return { data: reply.png };
    if ('pbf' in reply) return { data: reply.pbf };
    if ('bitmap' in reply) return { data: reply.bitmap };
    throw new Error(`terrain worker: nothing drawn for a ${job.kind} tile`);
  };
  // A tile URL's numbers, one per call, in the order its scheme writes them. A URL with fewer than its
  // layer takes is not a tile: reading past its end throws, and MapLibre reports the tile as failed.
  const numbers = (url: string, scheme: string): (() => number) => {
    const parts = url.slice(scheme.length + 3).split('/');
    let at = 0;
    return () => {
      const part = parts[at++];
      if (part === undefined) throw new Error(`not a ${scheme} tile: ${url}`);
      return Number(part);
    };
  };
  maplibregl.addProtocol('slope', ({ url }, abort) => {
    const next = numbers(url, 'slope');
    return ask({ kind: 'slope', z: next(), x: next(), y: next() }, abort);
  });
  maplibregl.addProtocol('rock', ({ url }, abort) => {
    const next = numbers(url, 'rock');
    return ask({ kind: 'rock', z: next(), x: next(), y: next() }, abort);
  });
  maplibregl.addProtocol('wall', ({ url }, abort) => {
    const next = numbers(url, 'wall');
    return ask({ kind: 'wall', z: next(), x: next(), y: next() }, abort);
  });
  maplibregl.addProtocol('mesh', ({ url }, abort) => {
    const next = numbers(url, 'mesh');
    return ask({ kind: 'mesh', z: next(), x: next(), y: next() }, abort);
  });
  maplibregl.addProtocol('contour', ({ url }, abort) => {
    const next = numbers(url, 'contour');
    return ask({ kind: 'contour', z: next(), x: next(), y: next() }, abort);
  });
  maplibregl.addProtocol('iso', ({ url }, abort) => {
    const next = numbers(url, 'iso');
    return ask({ kind: 'iso', z: next(), x: next(), y: next(), level: next() }, abort);
  });
  maplibregl.addProtocol('shadow', ({ url }, abort) => {
    const next = numbers(url, 'shadow');
    return ask({ kind: 'shadow', z: next(), x: next(), y: next(), azimuth: next(), altitude: next() }, abort);
  });
  maplibregl.addProtocol('danger', ({ url }, abort) => {
    const next = numbers(url, 'danger');
    return ask({ kind: 'danger', z: next(), x: next(), y: next(), date: next(), pm: next() }, abort);
  });
  maplibregl.addProtocol('winter', ({ url }, abort) => {
    const next = numbers(url, 'winter');
    return ask({ kind: 'winter', z: next(), x: next(), y: next(), snowline: next(), date: next() }, abort);
  });
  maplibregl.addProtocol('read', ({ url }, abort) => {
    const next = numbers(url, 'read');
    return ask({ kind: 'read', z: next(), x: next(), y: next(), reading: next() }, abort);
  });
  maplibregl.addProtocol('filter', ({ url }, abort) => {
    const next = numbers(url, 'filter');
    return ask(
      {
        kind: 'filter',
        z: next(),
        x: next(),
        y: next(),
        filter: { smin: next(), smax: next(), mask: next(), emin: next(), emax: next() },
      },
      abort,
    );
  });
}

// Elevation (m) and terrain slope (deg) for each [lng, lat], from zoom-12 tiles (~13 m pixels in the Alps).
export async function terrainAt(points: readonly Coord[], z = 12): Promise<TerrainPoint[]> {
  return Promise.all(
    points.map(async ([lng, lat]): Promise<TerrainPoint> => {
      const t = lngLatToTile(lng, lat, z, DEM_SIZE);
      try {
        const dem = await loadDem(z, t.x, t.y);
        const cell = metersPerPixel(lat, z, DEM_SIZE);
        return {
          e: dem[t.py * DEM_SIZE + t.px]!,
          slope: slopeAt(dem, DEM_SIZE, t.px, t.py, cell),
          aspect: ASPECTS[aspectAt(dem, DEM_SIZE, t.px, t.py, cell)],
        };
      } catch {
        return { e: NaN, slope: NaN };
      }
    }),
  );
}
