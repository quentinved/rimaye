// A map on paper at a true scale: the zoom that prints a scale, and the UTM grid across the sheet. Pure, for the
// print page (print.ts).
import { EARTH_CIRCUMFERENCE, mercLat, mercLng, mercX, mercY, rad } from './geo.ts';
import type { LngLat } from './geo.ts';
import { fromUtm, toUtm, utmZone } from './coords.ts';

/** CSS pixels per millimetre: a browser prints 96 of them to the inch. */
export const PX_PER_MM = 96 / 25.4;

/** The zoom (MapLibre's, 512 px tiles) at which a map printed at 100 % is at 1:`scale` at latitude `lat`.
 *  Web Mercator works on a sphere: in the Alps the scale holds to 0.2 % each way, less than paper and printers
 *  stretch. */
export function zoomForScale(scale: number, lat: number): number {
  const groundPerPx = scale / 1000 / PX_PER_MM;
  return Math.log2((EARTH_CIRCUMFERENCE * Math.cos(rad(lat))) / (512 * groundPerPx));
}

/** A sheet: the map `width` × `height` CSS pixels around `center` at `zoom`. */
export interface Sheet {
  center: LngLat;
  zoom: number;
  width: number;
  height: number;
}

/** Where a position falls on the sheet, in CSS pixels from its top left corner. */
export function onSheet({ center, zoom, width, height }: Sheet, [lng, lat]: LngLat): [x: number, y: number] {
  const world = 512 * 2 ** zoom;
  return [(mercX(lng) - mercX(center[0])) * world + width / 2, (mercY(lat) - mercY(center[1])) * world + height / 2];
}

/** The position under a point of the sheet. */
export function offSheet({ center, zoom, width, height }: Sheet, x: number, y: number): LngLat {
  const world = 512 * 2 ** zoom;
  return [mercLng(mercX(center[0]) + (x - width / 2) / world), mercLat(mercY(center[1]) + (y - height / 2) / world)];
}

/** A line of the UTM grid on the sheet: easting or northing `value` (metres), as points in CSS pixels. */
export interface GridLine {
  axis: 'e' | 'n';
  value: number;
  points: [x: number, y: number][];
}

/** The UTM grid across a sheet every `every` metres, in the zone of its centre. The lines bend a little: the grid
 *  is not quite square to Web Mercator's north. */
export function utmGrid(sheet: Sheet, every = 1000): { zone: number; lines: GridLine[] } {
  const zone = utmZone(sheet.center[1], sheet.center[0]);
  const north = sheet.center[1] >= 0;
  const corners = [
    [0, 0],
    [sheet.width, 0],
    [0, sheet.height],
    [sheet.width, sheet.height],
  ].map(([x, y]) => {
    const [lng, lat] = offSheet(sheet, x!, y!);
    return toUtm(lat, lng, zone);
  });
  const es = corners.map((c) => c.e);
  const ns = corners.map((c) => c.n);
  const [e0, e1, n0, n1] = [Math.min(...es), Math.max(...es), Math.min(...ns), Math.max(...ns)];
  const at = (e: number, n: number): [number, number] => {
    const { lat, lon } = fromUtm(zone, north, e, n);
    return onSheet(sheet, [lon, lat]);
  };
  const along = (from: number, to: number): number[] =>
    Array.from({ length: 9 }, (_, i) => from + ((to - from) * i) / 8);
  const lines: GridLine[] = [];
  for (let e = Math.ceil(e0 / every) * every; e <= e1; e += every)
    lines.push({ axis: 'e', value: e, points: along(n0, n1).map((n) => at(e, n)) });
  for (let n = Math.ceil(n0 / every) * every; n <= n1; n += every)
    lines.push({ axis: 'n', value: n, points: along(e0, e1).map((e) => at(e, n)) });
  return { zone, lines };
}
