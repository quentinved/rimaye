// FOSSGIS's OSRM server (routing.openstreetmap.de, the one openstreetmap.org's directions use): the drive
// from where you are to a car park, asked from the browser, one request per click.
// Terms: credit OpenStreetMap and FOSSGIS with a "fix the map" link (the map's attribution), one request a
// second at most, no heavy use. BRouter's car profile gives up past ~100 km, which is why it is not this.
// shortcut: a shared community server with fair-use limits; self-host OSRM before real traffic.
import type { LngLat } from '../geo.ts';
import { getJson } from './http.ts';

const OSRM = 'https://routing.openstreetmap.de/routed-car/route/v1/driving';

/** OSRM's route: metres, seconds, and the road as a GeoJSON line (simplified to the screen). */
export interface OsrmRoute {
  distance: number;
  duration: number;
  geometry: { coordinates: LngLat[] };
}

interface OsrmAnswer {
  code: string;
  routes?: OsrmRoute[];
}

export async function driveBetween(a: LngLat, b: LngLat): Promise<OsrmRoute> {
  const data = await getJson<OsrmAnswer>(
    `${OSRM}/${a[0]},${a[1]};${b[0]},${b[1]}?overview=simplified&geometries=geojson`,
    { signal: AbortSignal.timeout(15000) },
  );
  const [route] = data.routes ?? [];
  if (data.code !== 'Ok' || !route) throw new Error(`aucune route trouvée (${data.code})`);
  return route;
}
