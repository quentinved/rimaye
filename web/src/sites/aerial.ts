// The aerial photos of the satellite base, bottom to top: Esri worldwide, then the free national photos, sharper,
// each over its own country. MapLibre draws them (the style in map.ts); the terrain worker reads the same tiles back,
// from the browser's cache, to comb the photo across the walls (geo.ts wallRGBA) and to end the winter snow on what
// the photo shows (winterRGBA).
// - Esri World Imagery, through an ArcGIS Location Platform key: 2 million tiles a month free; with pay-as-you-go
//   left off, past that the photo stops rather than costs. Esri's terms ask for "Powered by Esri" and the
//   service's own list of sources on the map.
// - swisstopo SWISSIMAGE, 10 cm, also its border area: open data since 2021, credit "© swisstopo".
// - basemap.at orthophoto, 30 cm: CC BY 4.0, credit "basemap.at". It paints the land beyond Austria white.
// - IGN orthophotos, 20–50 cm: Licence Ouverte Etalab 2.0, credit "© IGN". Beyond France it answers up to zoom 12
//   with a coarse, pink world mosaic, then white (Swiss and Italian border, December 2026): a tile across the
//   border is France's photo and white for the rest. MapLibre stretches the last tile that loaded over a 404, so from zoom 12 the mosaic blurred the
//   Valais, the Oberland and Aosta: its zooms under 13 are never asked for.
import { getBitmap } from './http.ts';
import { viaApp } from './phone.ts';

/** A box as MapLibre's sources take it: [west, south, east, north]. */
export type Bounds = [west: number, south: number, east: number, north: number];

export const FRANCE: Bounds = [-5.5, 41.2, 9.8, 51.2];
export const SWITZERLAND: Bounds = [5.9, 45.75, 10.6, 47.85];
export const AUSTRIA: Bounds = [9.5, 46.35, 17.2, 49.05];

/** One photo of the stack: 256 px tiles, rows from the north. `blank` says how it marks where it has no picture:
 *  white pixels (basemap.at) or patches of pure white (IGN); the others answer 404. */
export interface Aerial {
  tiles: string;
  bounds?: Bounds;
  minzoom?: number;
  maxzoom: number;
  blank?: 'white pixels' | 'pure white';
}

// Put in by the build (build.ts) from ARCGIS_KEY: the page that shows the map carries it, git never does.
// The service worker and the tests are built without it, and only need the other sites here.
declare const ARCGIS_KEY: string | undefined;
const arcgisKey = typeof ARCGIS_KEY === 'string' ? ARCGIS_KEY : '';
export const ESRI: Aerial = {
  tiles: `https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?token=${arcgisKey}`,
  maxzoom: 19,
};
/** The service's own credit line (its copyrightText, December 2026). */
export const ESRI_SOURCES =
  'Esri, Vantor, GeoEye, Earthstar Geographics, CNES/Airbus DS, USDA, USGS, AeroGRID, IGN, and the GIS User Community';
export const SWISSIMAGE: Aerial = {
  tiles: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg',
  bounds: SWITZERLAND,
  maxzoom: 19,
};
export const BASEMAP_AT: Aerial = {
  tiles: 'https://mapsneu.wien.gv.at/basemap/bmaporthofoto30cm/normal/google3857/{z}/{y}/{x}.jpeg',
  bounds: AUSTRIA,
  maxzoom: 19,
  blank: 'white pixels',
};
export const IGN_ORTHO: Aerial = {
  tiles:
    'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&TILEMATRIXSET=PM&FORMAT=image/jpeg&TILEMATRIX={z}&TILECOL={x}&TILEROW={y}',
  bounds: FRANCE,
  minzoom: 13,
  maxzoom: 19,
  blank: 'pure white',
};
/** Bottom to top, as the satellite base draws them. */
export const AERIALS: readonly Aerial[] = [ESRI, SWISSIMAGE, BASEMAP_AT, IGN_ORTHO];

/** One tile of a photo; an HTTP error rejects (404 where it has no picture). Works in a worker. */
export const aerialTile = (aerial: Aerial, z: number, x: number, y: number): Promise<ImageBitmap> =>
  getBitmap(viaApp(aerial.tiles.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y))));
