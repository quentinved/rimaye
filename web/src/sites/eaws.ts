// EAWS, the European avalanche warning services: their warning regions (CC0), as vector tiles served by
// avalanche.report, and the regions' names. Danger levels and bulletins come through our own server
// (/api/avalanche, asked with `api` from versant.ts).
import { getJson, HttpError } from './http.ts';

/** Vector tiles of the warning regions, for a MapLibre source. */
export const REGIONS = 'https://static.avalanche.report/eaws_pbf/{z}/{x}/{y}.pbf';
const NAMES = 'https://regions.avalanches.org/micro-regions_names/fr.json';

/** The regions' names in French (in English where EAWS has no French one), by region id. */
export const fetchRegionNames = (): Promise<Record<string, string>> =>
  getJson<Record<string, string>>(NAMES, { signal: AbortSignal.timeout(15000) });

/** One tile of the warning regions as its bytes, for the danger on each slope (slope-danger.ts reads it); empty
 *  where no region reaches. */
export async function regionTile(z: number, x: number, y: number): Promise<Uint8Array> {
  const url = REGIONS.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
  const r = await fetch(url);
  if (r.status === 404) return new Uint8Array();
  if (!r.ok) throw new HttpError(url, r.status);
  return new Uint8Array(await r.arrayBuffer());
}
