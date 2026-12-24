// The official maps drawn through the terrain worker (sheets.ts), free national services without a key:
// - IGN's Plan IGN, Licence Ouverte Etalab 2.0, credit "© IGN". Beyond France it is a coarse sketch without contours up
//   to zoom 13, then 404.
// - swisstopo's national maps, summer and winter, open data since 2021, credit "© swisstopo". They also draw a wide
//   band of the neighbouring countries, then blank white, then 404.
import { getBitmap } from './http.ts';
import { viaApp } from './phone.ts';

const swiss = (layer: string): string =>
  `https://wmts.geo.admin.ch/1.0.0/${layer}/default/current/3857/{z}/{x}/{y}.jpeg`;
const TILES = {
  ign: 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2&STYLE=normal&TILEMATRIXSET=PM&FORMAT=image/png&TILEMATRIX={z}&TILECOL={x}&TILEROW={y}',
  swiss: swiss('ch.swisstopo.pixelkarte-farbe'),
  'swiss-winter': swiss('ch.swisstopo.pixelkarte-farbe-winter'),
};
export type Sheet = keyof typeof TILES;

/** One tile of an official map; an HTTP error rejects (404 where it draws nothing). Works in a worker. */
export const sheetTile = (sheet: Sheet, z: number, x: number, y: number): Promise<ImageBitmap> =>
  getBitmap(viaApp(TILES[sheet].replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y))));
