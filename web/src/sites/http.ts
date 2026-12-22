// What the files of this folder share. Each file here is the one place that knows an outside site: its
// address, what to ask it, and the shape of its answer. Nothing outside this folder calls fetch
// (`npm run typecheck` refuses it).
import type { MultiPolygon, Polygon } from 'geojson';

/** An answer with an error status. `status` tells a missing map tile (404) from a site that is down. */
export class HttpError extends Error {
  readonly status: number;
  constructor(url: string, status: number) {
    super(`${new URL(url).host}: HTTP ${status}`);
    this.status = status;
  }
}

/** Fetches a picture the map is drawn from, once more a second later when the network or the site stumbles: MapLibre
 *  never asks again for a tile that failed, which leaves a hole in the mountain. */
export async function fetchTile(url: string, signal?: AbortSignal): Promise<Response> {
  const first = await fetch(url, { signal }).catch(() => null);
  if (first && first.status < 500 && first.status !== 429) return first;
  signal?.throwIfAborted();
  await new Promise((done) => setTimeout(done, 1000));
  return fetch(url, { signal });
}

/** Fetches JSON the caller knows the shape of; an HTTP error status rejects. */
export async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  if (!r.ok) throw new HttpError(url, r.status);
  return r.json() as Promise<T>;
}

/** What an ArcGIS layer (`.../FeatureServer/0`, `.../MapServer/0`) holds in a box [west, south, east, north], as
 *  GeoJSON in degrees, its outlines simplified to about 5 m. */
export function arcgisFeatures<P>(
  layer: string,
  box: readonly number[],
  fields: string,
  signal?: AbortSignal,
): Promise<{ features: { geometry: Polygon | MultiPolygon | null; properties: P }[] }> {
  const q = new URLSearchParams({
    where: '1=1',
    geometry: box.map((v) => v.toFixed(5)).join(','),
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    outFields: fields,
    outSR: '4326',
    geometryPrecision: '5',
    maxAllowableOffset: '0.00005',
    f: 'geojson',
  });
  return getJson(`${layer}/query?${q}`, { signal });
}

/** Fetches an image and decodes it; an HTTP error status rejects (a map tile then counts as missing). */
export async function getBitmap(url: string, signal?: AbortSignal): Promise<ImageBitmap> {
  const r = await fetchTile(url, signal);
  if (!r.ok) throw new HttpError(url, r.status);
  return createImageBitmap(await r.blob());
}

/** A tile as its site answers, to keep for the days without network (offline.ts says which sites allow it). */
export const fetchToKeep = (url: string, signal: AbortSignal): Promise<Response> => fetch(url, { signal });
