// BRouter (brouter.de): trail routing on OpenStreetMap, asked from the browser.
// shortcut: a shared community server with fair-use limits; self-host or pay for an API before real traffic.
import type { Coord, Discipline, LngLat } from '../geo.ts';
import { getJson } from './http.ts';
import { api } from './versant.ts';

const BROUTER = 'https://brouter.de/brouter';

// BRouter knows paths and tracks, not ski or snowshoe routes (its data has no winter tags): on snow these
// follow summer paths and forest roads, which is what the planner's Terrain mode is for.
const ROUTING_PROFILES: Record<Discipline, string> = {
  hike: 'hiking-mountain',
  run: 'hiking-mountain',
  skitour: 'hiking-mountain',
  snowshoe: 'hiking-mountain',
  mtb: 'mtb',
};

/** The part of a BRouter answer the app reads: one line. */
interface BrouterRoute {
  features: { geometry: { coordinates: Coord[] } }[];
}

/** The hardest path the stock hiking profile takes, on the Swiss scale (T3: demanding mountain hiking). */
const STOCK_SAC = 3;

// BRouter's hiking profile with another difficulty limit: our server uploads it once per limit
// (/api/hiking-profile) and BRouter gives it an id to route with. `fresh`: that id stopped working.
const hikingProfiles = new Map<number, Promise<string>>();
function hikingProfile(sac: number, fresh = false): Promise<string> {
  let id = fresh ? undefined : hikingProfiles.get(sac);
  if (!id) {
    id = api<{ profile: string }>('/api/hiking-profile', { sac, fresh: fresh || undefined }).then((r) => r.profile);
    hikingProfiles.set(sac, id);
    id.catch(() => hikingProfiles.delete(sac));
  }
  return id;
}

// Trail-following line between two points. `sac`: on foot, the hardest path allowed (1 to 6, T1 to T6);
// paths marked harder do not exist for the router. `alt`: 0 for its best line, 1 to 3 for the other ways
// it finds, each a different one.
export async function routeBetween(
  a: LngLat,
  b: LngLat,
  activity: Discipline,
  sac: number = STOCK_SAC,
  alt = 0,
): Promise<LngLat[]> {
  const lonlats = `${a[0]},${a[1]}|${b[0]},${b[1]}`;
  const stock = ROUTING_PROFILES[activity];
  const custom = stock === 'hiking-mountain' && sac !== STOCK_SAC;
  const ask = async (again = false): Promise<BrouterRoute> => {
    const profile = custom ? await hikingProfile(sac, again) : stock;
    return getJson<BrouterRoute>(
      `${BROUTER}?lonlats=${lonlats}&profile=${profile}&alternativeidx=${alt}&format=geojson`,
      {
        signal: AbortSignal.timeout(15000),
      },
    );
  };
  // The server now and then answers 500 for no reason, and forgets uploaded profiles: once more before giving up.
  const data = await ask().catch(() => ask(true));
  const line = data.features[0];
  if (!line) throw new Error('BRouter: no route in its answer');
  return line.geometry.coordinates.map(([lng, lat]): LngLat => [lng, lat]);
}
