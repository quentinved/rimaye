// Terrain beyond the 3D mesh (which MapLibre loads itself, in its workers): slope and winter snow raster tiles drawn
// by a worker, and elevation/slope lookups along lines for profiles and fly-overs.
import type * as MapLibre from 'maplibre-gl';
import { createDemLoader, DEM_SIZE } from './dem.ts';
import { slopeAt, aspectAt, ASPECTS, metersPerPixel, lngLatToTile } from './geo.ts';
import type { Aspect, Coord, LngLat, TerrainFilter } from './geo.ts';
import type { PathJob } from './pathfind.ts';
import type { Lattice, Relief } from './flow.ts';
import type { Sheet } from './sites/national-maps.ts';

const loadDem = createDemLoader(16);

/** One raster tile for the worker to draw. */
export type TileJob =
  | { kind: 'slope' | 'rock' | 'wall' | 'mesh' | 'contour'; z: number; x: number; y: number }
  /** The aerial photo, 512 px a side, or twice as fine. */
  | { kind: 'photo'; z: number; x: number; y: number; fine: 0 | 1 }
  /** An official map, cut at its border. */
  | { kind: 'sheet'; z: number; x: number; y: number; sheet: Sheet }
  /** `date`: the satellite pass, as YYYYMMDD, or YYYY for that year's late-winter mosaic; 0 for none, the snowline
   *  alone. `wait`: 1 to draw only once the pass is here, 0 to draw from the snowline meanwhile. */
  | { kind: 'winter'; z: number; x: number; y: number; snowline: number; date: number; wait: 0 | 1 }
  | { kind: 'filter'; z: number; x: number; y: number; filter: TerrainFilter }
  /** `reading`: its place in READINGS (readings.ts). */
  | { kind: 'read'; z: number; x: number; y: number; reading: number }
  /** The contour of one height (m) alone, as a vector tile: the freezing level on the relief. */
  | { kind: 'iso'; z: number; x: number; y: number; level: number }
  /** The light on the ground (light.ts) under a sun at this azimuth (degrees from north) and altitude (degrees);
   *  `cast`: 1 with the shadows ridges cast. */
  | { kind: 'light'; z: number; x: number; y: number; azimuth: number; altitude: number; cast: number }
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
  /** A vector tile (contours). */
  | { id: number; pbf: ArrayBuffer }
  /** `partial`: drawn without what is still on its way; asked again, it comes whole. */
  | { id: number; bitmap: ImageBitmap; partial?: boolean }
  | { id: number; path: LngLat[] | null }
  | { id: number; relief: Relief }
  /** `status`: 404 where the tile has nothing to draw. */
  | { id: number; error: string; status?: number };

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
  if (!('z' in job)) return 0;
  const up = job.kind === 'mesh' ? 2 : 1; // drawn from the zoom above: where that tile's own layers are
  return ((job.x >> up) + 2 * (job.y >> up)) % size;
}

// Half the cores, the other half being MapLibre's and the page's; a phone has the memory for two.
const poolSize = (): number =>
  Math.max(1, Math.min(window.innerWidth < 760 ? 2 : 4, Math.floor((navigator.hardwareConcurrency || 4) / 2)));

// What MapLibre is told of a tile that comes in two times: shown now, asked again once `expires` is past.
const AGAIN_MS = 150;
const FINE_MS = 900; // the photo in detail waits until the whole view has its first one
const FOR_GOOD = 'max-age=2000000';

/** The answer to one of MapLibre's tile requests. */
interface TileAnswer {
  data: ArrayBuffer | ImageBitmap;
  expires?: Date;
  cacheControl?: string;
}

// The tiles whose first answer was a draft: the next is the whole one.
const drafts = new Set<string>();

let fineFrom = Infinity;
/** The zoom from which the photo is loaded twice as fine once the view is drawn: that of the tiles nearest the eye, on
 *  a screen dense enough to show it. */
export const drawFinePhotos = (from: number): void => void (fineFrom = from);

// Starts the workers and gives MapLibre the `slope://{z}/{x}/{y}`, `rock://{z}/{x}/{y}`, `wall://{z}/{x}/{y}`,
// `photo://{z}/{x}/{y}` (each country's aerial photo, photo.ts), `sheet://{map}/{z}/{x}/{y}` (sheets.ts),
// `mesh://{z}/{x}/{y}` (the terrain of the 3D mesh, smoothed), `contour://{z}/{x}/{y}` (vector contour lines),
// `iso://{z}/{x}/{y}/{level}` (the contour of one height),
// `light://{z}/{x}/{y}/{azimuth}/{altitude}/{cast}` (the light on the ground, light.ts),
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
    if ('error' in data) p?.reject(Object.assign(new Error(data.error), { status: data.status }));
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
  const ask = async (job: TileJob, { signal }: AbortController): Promise<TileAnswer> => {
    const reply = await askWorker(job, signal);
    if ('pbf' in reply) return { data: reply.pbf };
    if ('bitmap' in reply) return { data: reply.bitmap };
    throw new Error(`terrain worker: nothing drawn for a ${job.kind} tile`);
  };
  // A tile drawn at once with what is here, then again, whole. MapLibre keeps the first on screen meanwhile.
  const draft = async (
    url: string,
    first: () => Promise<{ answer: TileAnswer; again: number | null }>,
    whole: () => Promise<TileAnswer>,
  ): Promise<TileAnswer> => {
    if (drafts.has(url)) return { ...(await whole()), cacheControl: FOR_GOOD };
    const { answer, again } = await first();
    if (again === null) return { ...answer, cacheControl: FOR_GOOD };
    drafts.add(url);
    return { ...answer, expires: new Date(Date.now() + again) };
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
  maplibregl.addProtocol('light', ({ url }, abort) => {
    const next = numbers(url, 'light');
    return ask(
      { kind: 'light', z: next(), x: next(), y: next(), azimuth: next(), altitude: next(), cast: next() },
      abort,
    );
  });
  maplibregl.addProtocol('photo', ({ url }, abort) => {
    const next = numbers(url, 'photo');
    const at = { kind: 'photo', z: next(), x: next(), y: next() } as const;
    return draft(
      url,
      async () => ({ answer: await ask({ ...at, fine: 0 }, abort), again: at.z >= fineFrom ? FINE_MS : null }),
      () => ask({ ...at, fine: 1 }, abort),
    );
  });
  maplibregl.addProtocol('sheet', ({ url }, abort) => {
    const [sheet, ...at] = url.slice('sheet://'.length).split('/');
    const next = numbers(`sheet://${at.join('/')}`, 'sheet');
    return ask({ kind: 'sheet', sheet: sheet as Sheet, z: next(), x: next(), y: next() }, abort);
  });
  maplibregl.addProtocol('danger', ({ url }, abort) => {
    const next = numbers(url, 'danger');
    return ask({ kind: 'danger', z: next(), x: next(), y: next(), date: next(), pm: next() }, abort);
  });
  maplibregl.addProtocol('winter', ({ url }, abort) => {
    const next = numbers(url, 'winter');
    const job = { kind: 'winter', z: next(), x: next(), y: next(), snowline: next(), date: next() } as const;
    return draft(
      url,
      async () => {
        const reply = await askWorker({ ...job, wait: 0 }, abort.signal);
        if (!('bitmap' in reply)) throw new Error('terrain worker: no snow');
        return { answer: { data: reply.bitmap }, again: reply.partial ? AGAIN_MS : null };
      },
      () => ask({ ...job, wait: 1 }, abort),
    );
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
