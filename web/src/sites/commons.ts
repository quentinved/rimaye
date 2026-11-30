// Wikimedia Commons: free photos by name, asked from the browser, no key. Each photo has its own licence
// and author: show the credit with the picture.
import { getJson } from './http.ts';

const API =
  'https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&prop=imageinfo&iiprop=url|extmetadata&iiextmetadatafilter=Artist|LicenseShortName';

interface CommonsText {
  value?: string;
}
export interface CommonsPage {
  title: string;
  index: number;
  imageinfo?: { thumburl?: string; extmetadata?: { Artist?: CommonsText; LicenseShortName?: CommonsText } }[];
}
/** An imageinfo answer: the pages found, each with a thumbnail and what its licence asks to credit. */
export interface CommonsAnswer {
  query?: { pages?: Record<string, CommonsPage> };
}

/** Photos by name, 24 at most, with thumbnails 330 px wide. */
export function searchPhotos(q: string): Promise<CommonsAnswer> {
  return getJson<CommonsAnswer>(
    `${API}&generator=search&gsrnamespace=6&gsrlimit=24&iiurlwidth=330&gsrsearch=${encodeURIComponent(`${q} filetype:bitmap`)}`,
  );
}

/** The 50 photos geotagged nearest a point, within `metres` (10 km at most), 960 px wide. */
export function photosNear(lat: number, lon: number, metres: number): Promise<CommonsAnswer> {
  return getJson<CommonsAnswer>(
    `${API}&generator=geosearch&ggsnamespace=6&ggslimit=50&iiurlwidth=960&ggsradius=${Math.round(metres)}&ggscoord=${lat.toFixed(5)}|${lon.toFixed(5)}`,
  );
}

/** One photo by its title, `width` pixels wide: Commons only serves thumbnails at its own widths, never larger than the original. */
export function photo(title: string, width: number): Promise<CommonsAnswer> {
  return getJson<CommonsAnswer>(`${API}&iiurlwidth=${width}&titles=${encodeURIComponent(title)}`);
}
