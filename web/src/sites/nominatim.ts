// Nominatim (OpenStreetMap): towns and streets by name, asked from the browser.
// shortcut: a shared community server with fair-use limits; self-host or pay for an API before real traffic.
import { getJson } from './http.ts';

const NOMINATIM = 'https://nominatim.openstreetmap.org/search';

/** A hit from Nominatim: numbers come as text, the box as [south, north, west, east]. */
export interface NominatimPlace {
  display_name: string;
  name?: string;
  lat: string;
  lon: string;
  boundingbox: [south: string, north: string, west: string, east: string];
}

export async function searchPlace(q: string): Promise<NominatimPlace[]> {
  return getJson<NominatimPlace[]>(`${NOMINATIM}?format=jsonv2&limit=5&q=${encodeURIComponent(q)}`);
}
