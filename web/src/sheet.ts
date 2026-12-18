// A map on paper at a true scale: the zoom that prints a scale, and the UTM grid across the sheet. Pure, for the
// print page (print.ts).
import { EARTH_CIRCUMFERENCE, mercLat, mercLng, mercX, mercY, passageHours, rad } from './geo.ts';
import type { Discipline, LngLat } from './geo.ts';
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

/** A row of a time plan: the start of a line, a point where it turns from climbing to dropping or back, its end. */
export interface PlanRow {
  kind: 'start' | 'high' | 'low' | 'end';
  /** Metres from the start. */
  d: number;
  e: number;
  /** Climbed and dropped since the row before. */
  gain: number;
  loss: number;
  /** Hours from the start at the activity's pace, pauses not counted. */
  hours: number;
}

/** The time plan of a line, as a party leader writes one before the day: its start, each high and low point that
 *  stands `rise` metres or more from the turn before it, and its end. `d` is the distance along the line and `e`
 *  the height of each sample; the hours are passageHours', the climbs counted with the same 4 m dead band. */
export function timePlan(d: readonly number[], e: readonly number[], activity: Discipline, rise = 100): PlanRow[] {
  const n = Math.min(d.length, e.length);
  if (n < 2) return [];
  const hours = passageHours(d, e, activity);
  const turns: [at: number, kind: PlanRow['kind']][] = [[0, 'start']];
  // A dip of 30 m after the car park is where the climb starts, not a row of its own.
  const turn = (at: number, kind: PlanRow['kind']): void => {
    if (Math.abs(e[at]! - e[turns[turns.length - 1]![0]]!) >= rise) turns.push([at, kind]);
  };
  let [hi, lo, dir] = [0, 0, 0];
  for (let i = 1; i < n; i++) {
    const h = e[i]!;
    if (h > e[hi]!) hi = i;
    if (h < e[lo]!) lo = i;
    if (dir >= 0 && e[hi]! - h >= rise) {
      turn(hi, 'high');
      [dir, lo] = [-1, i];
    } else if (dir <= 0 && h - e[lo]! >= rise) {
      turn(lo, 'low');
      [dir, hi] = [1, i];
    }
  }
  if (turns[turns.length - 1]![0] < n - 1) turns.push([n - 1, 'end']);
  let [gain, loss, ref, from] = [0, 0, e[0]!, 0];
  return turns.map(([at, kind]) => {
    const before = [gain, loss];
    for (let i = from + 1; i <= at; i++) {
      const h = e[i]!;
      if (h - ref >= 4) [gain, ref] = [gain + h - ref, h];
      else if (ref - h >= 4) [loss, ref] = [loss + ref - h, h];
    }
    from = at;
    return { kind, d: d[at]!, e: e[at]!, gain: gain - before[0]!, loss: loss - before[1]!, hours: hours[at]! };
  });
}

/** "07:00" and hours later, as a clock time; '' when the start is not a time. */
export function clock(start: string, hours: number): string {
  const [h, m] = start.split(':').map(Number);
  if (h === undefined || m === undefined || !Number.isFinite(h) || !Number.isFinite(m)) return '';
  const minutes = Math.round(h * 60 + m + hours * 60) % 1440;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}
