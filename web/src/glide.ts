// What a hike & fly page reads off a take-off and its landing (hikefly.ts): the way the slope faces, the winds it
// takes in words, and the glide down to the landing.
import { aspectLabel, facing, haversine } from './geo.ts';
import type { FeatureCollection, Geometry } from 'geojson';

interface Spot {
  lon: number;
  lat: number;
  elevation?: number | null;
}

/** The landing as seen from the take-off: how far, how much lower, and the glide that takes (distance over drop). */
export function glide(t: Spot, l: Spot): { metres: number; drop: number | null; ratio: number | null } {
  const metres = haversine([t.lon, t.lat], [l.lon, l.lat]);
  const drop = t.elevation != null && l.elevation != null ? t.elevation - l.elevation : null;
  return { metres, drop, ratio: drop && drop > 0 ? Math.round((metres / drop) * 10) / 10 : null };
}

/** The bearing the slope of a take-off faces, from the sectors of the wind it takes; null when they cancel out. */
export function facingOf(sectors: readonly string[] | undefined): number | null {
  // `facing` gives where a face is looked at from, the other way round.
  const seen = facing(sectors);
  return seen == null ? null : (seen + 180) % 360;
}

/** "SO, O et NO". */
export const sectorList = (s: readonly string[]): string =>
  s.length > 1
    ? `${s.slice(0, -1).map(aspectLabel).join(', ')} et ${aspectLabel(s.at(-1) ?? '')}`
    : aspectLabel(s[0] ?? '');

/** The walks with a point at each one's take-off (`lon`, `lat`), so the map can mark where every walk ends. */
export function withTakeoffs<P extends { lon: number; lat: number }>(
  walks: FeatureCollection<Geometry, P>,
): FeatureCollection<Geometry, P> {
  const ends: FeatureCollection<Geometry, P>['features'] = walks.features
    .filter((f) => f.geometry.type !== 'Point')
    .map((f) => ({
      ...f,
      id: undefined,
      geometry: { type: 'Point', coordinates: [f.properties.lon, f.properties.lat] },
    }));
  return { type: 'FeatureCollection', features: [...walks.features, ...ends] };
}
