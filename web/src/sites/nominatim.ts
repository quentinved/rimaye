// Nominatim (OpenStreetMap): towns, streets and addresses by name, asked from the browser.
// Terms: one request a second at most, and no search-as-you-type: it is asked when the person asks for it.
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
  /** The parts of its address it has (asked with `addressdetails=1`). */
  address?: Partial<
    Record<'house_number' | 'road' | 'village' | 'town' | 'city' | 'county' | 'state' | 'country', string>
  >;
}

export async function searchPlace(q: string): Promise<NominatimPlace[]> {
  return getJson<NominatimPlace[]>(`${NOMINATIM}?format=jsonv2&addressdetails=1&limit=5&q=${encodeURIComponent(q)}`);
}
