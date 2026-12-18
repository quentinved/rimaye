// geo.admin.ch, the Swiss federal geoportal: its identify service says what a layer holds at a point or in a box.
// Asked here for the wildlife rest zones and the federal game reserves' rules of the Federal Office for the
// Environment (BAFU), the layers the map draws from wms.geo.admin.ch (map.ts). Free, no key, fair use (the
// geo.admin.ch terms of use); credit "BAFU".
import type { MultiPolygon, Polygon } from 'geojson';
import { getJson } from './http.ts';

/** A zone as the identify service gives it: a rest zone (`wrz_name`) or a game reserve (`jb_name`). The rest zones'
 *  network of allowed routes comes back too, with neither name. */
export interface SwissZone {
  id: number;
  /** Only when asked in a box. */
  geometry?: Polygon | MultiPolygon;
  properties: {
    wrz_name?: string;
    jb_name?: string;
    /** "rechtsverbindlich" (binding) or "empfohlen" (recommended). */
    schutzs_de?: string;
    /** What is asked, in French; "Autre disposition" when `zusatzinformation` says it. */
    best_fr?: string;
    /** "01.12. - 30.04.", or words: "En cas de neige." */
    schutzzeit?: string;
    /** The canton's own words, German most of the time. */
    zusatzinformation?: string;
    url_kanton?: string;
  };
}

const LAYERS = 'all:ch.bafu.wrz-wildruhezonen_portal,ch.bafu.wrz-jagdbanngebiete_select';

/** The zones at a point [lng, lat], or with their outlines in a box [west, south, east, north]. */
export async function swissZones(at: readonly number[], signal?: AbortSignal): Promise<SwissZone[]> {
  const box = at.length === 4;
  const q = new URLSearchParams({
    geometryType: box ? 'esriGeometryEnvelope' : 'esriGeometryPoint',
    geometry: at.map((v) => v.toFixed(5)).join(','),
    sr: '4326',
    layers: LAYERS,
    tolerance: '0',
    returnGeometry: String(box),
    geometryFormat: 'geojson',
    lang: 'fr',
    limit: '50',
  });
  const answer = await getJson<{ results: SwissZone[] }>(
    `https://api3.geo.admin.ch/rest/services/api/MapServer/identify?${q}`,
    { signal },
  );
  return answer.results;
}
