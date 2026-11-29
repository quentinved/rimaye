// winds.mobi: live wind stations (balises: FFVL, Pioupiou, Holfuy, MeteoSwiss...) and their history, asked
// from the browser, no key. Free, but no monetisation of any kind and no overloading (docs/data.md).
import { getJson } from './http.ts';

const STATIONS = 'https://winds.mobi/api/2.3/stations';
const KEYS = ['short', 'alt', 'loc', 'pv-name', 'last._id', 'last.w-dir', 'last.w-avg', 'last.w-max', 'last.temp']
  .map((k) => `&keys=${k}`)
  .join('');

/** A reading as winds.mobi sends it; `_id` is when, in Unix seconds. */
export interface WindsReading {
  _id?: number;
  'w-dir'?: number | null;
  'w-avg'?: number | null;
  'w-max'?: number | null;
  temp?: number | null;
}
export interface WindsStation {
  _id: string;
  short?: string;
  name?: string;
  alt?: number | null;
  loc: { coordinates: [lon: number, lat: number] };
  'pv-name'?: string;
  last?: WindsReading;
}

/** The stations in a box, 300 at most. */
export function stationsIn(w: number, s: number, e: number, n: number): Promise<WindsStation[]> {
  // pt1 must be the south-west corner: the other way round winds.mobi ignores the box.
  return getJson<WindsStation[]>(
    `${STATIONS}/?within-pt1-lat=${s}&within-pt1-lon=${w}&within-pt2-lat=${n}&within-pt2-lon=${e}&limit=300&is-highest-duplicates-rating=true${KEYS}`,
  );
}

/** The stations within 20 km of a point, 30 at most. */
export function stationsNear(lat: number, lon: number): Promise<WindsStation[]> {
  return getJson<WindsStation[]>(
    `${STATIONS}/?near-lat=${lat}&near-lon=${lon}&near-distance=20000&limit=30&is-highest-duplicates-rating=true${KEYS}`,
  );
}

export function stationById(id: string): Promise<WindsStation> {
  return getJson<WindsStation>(`${STATIONS}/${encodeURIComponent(id)}/?${KEYS.slice(1)}`);
}

/** A station's readings over the last `hours`, the latest first. */
export function stationHistory(id: string, hours: number): Promise<WindsReading[]> {
  return getJson<WindsReading[]>(`${STATIONS}/${encodeURIComponent(id)}/historic/?duration=${hours * 3600}`);
}
