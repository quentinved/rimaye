// A weather model read on a grid of points over the view and drawn as one smooth picture: the fresh snow (snow.ts)
// and the weather map (weather-map.ts).
import type { LngLat } from './geo.ts';

/** The steps (degrees) a grid snaps to, finest first: the finest models Open-Meteo runs here are 1 to 2 km. */
const STEPS = [0.025, 0.05, 0.1, 0.2, 0.4, 0.8, 1.6];
/** Nodes at most along a side: Open-Meteo counts each point as a call, and a view seen the first time asks for up to
 *  100 (a laptop's wide view, some 60). */
const NODES = 10;

/** A grid of points over a view: its first node (south-west), the step between nodes (degrees), its size. */
export interface Grid {
  west: number;
  south: number;
  step: number;
  cols: number;
  rows: number;
}

/** The grid a view is read on: nodes on whole multiples of the step, so a view moved a little asks again only
 *  for its new nodes; the view inside it; the finest step whose grid fits NODES a side. Null when even the widest does
 *  not (a continent in view). */
export function modelGrid([w, s, e, n]: readonly [number, number, number, number]): Grid | null {
  for (const step of STEPS) {
    const i = Math.floor(w / step);
    const j = Math.floor(s / step);
    const cols = Math.ceil(e / step) + 1 - i;
    const rows = Math.ceil(n / step) + 1 - j;
    if (cols <= NODES && rows <= NODES) return { west: i * step, south: j * step, step, cols, rows };
  }
  return null;
}

/** A grid's nodes, row by row from the south-west. */
export const gridPoints = (g: Grid): LngLat[] =>
  Array.from({ length: g.cols * g.rows }, (_, k) => [
    g.west + (k % g.cols) * g.step,
    g.south + Math.floor(k / g.cols) * g.step,
  ]);

/** A grid's values (row by row from the south-west) read at a point given in steps from its first node: bicubic
 *  (Catmull-Rom), so the field has no creases where cells meet; never below `floor`. */
export function smoothAt(
  values: ArrayLike<number>,
  cols: number,
  rows: number,
  x: number,
  y: number,
  floor = 0,
): number {
  const at = (i: number, j: number): number =>
    values[Math.min(rows - 1, Math.max(0, j)) * cols + Math.min(cols - 1, Math.max(0, i))]!;
  const cubic = (p0: number, p1: number, p2: number, p3: number, t: number): number =>
    p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
  const i = Math.floor(x);
  const j = Math.floor(y);
  const row = (r: number): number => cubic(at(i - 1, r), at(i, r), at(i + 1, r), at(i + 2, r), x - i);
  return Math.max(floor, cubic(row(j - 1), row(j), row(j + 1), row(j + 2), y - j));
}

/** Red, green, blue (0–255) and opacity (0–1). */
export type Colour = [r: number, g: number, b: number, a: number];
/** A colour scale: the value each step starts at, then its colour. */
export type ColourScale = readonly (readonly [value: number, r: number, g: number, b: number, a: number])[];

/** The colour of a value, between the scale's steps; its last colour holds above, and nothing is drawn under the first. */
export function scaleColour(scale: ColourScale, value: number): Colour {
  let lo = scale[0];
  if (!lo || !(value >= lo[0])) return [0, 0, 0, 0];
  for (const hi of scale) {
    if (value < hi[0]) {
      const t = (value - lo[0]) / (hi[0] - lo[0]);
      const mix = (a: number, b: number): number => a + t * (b - a);
      return [mix(lo[1], hi[1]), mix(lo[2], hi[2]), mix(lo[3], hi[3]), mix(lo[4], hi[4])];
    }
    lo = hi;
  }
  return [lo[1], lo[2], lo[3], lo[4]];
}

/** A scale as a CSS gradient, its steps evenly spaced. */
export const scaleGradient = (scale: ColourScale): string =>
  `linear-gradient(90deg, ${scale.map((s) => `rgba(${s[1]},${s[2]},${s[3]},${s[4]})`).join(', ')})`;

/** The picture of a grid's values, `px` pixels a cell, its top row the north as an image runs. */
export function gridPicture(
  values: ArrayLike<number>,
  cols: number,
  rows: number,
  px: number,
  colour: (value: number) => Colour,
  floor = 0,
): { width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> } {
  const width = (cols - 1) * px;
  const height = (rows - 1) * px;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let b = 0; b < height; b++)
    for (let a = 0; a < width; a++) {
      const [r, g, bl, al] = colour(smoothAt(values, cols, rows, (a + 0.5) / px, rows - 1 - (b + 0.5) / px, floor));
      rgba.set([r, g, bl, al * 255], (b * width + a) * 4);
    }
  return { width, height, rgba };
}

/** A grid's corners as a MapLibre image source takes them, from the north-west round. */
export function gridCorners(g: Grid): [LngLat, LngLat, LngLat, LngLat] {
  const east = g.west + (g.cols - 1) * g.step;
  const north = g.south + (g.rows - 1) * g.step;
  return [
    [g.west, north],
    [east, north],
    [east, g.south],
    [g.west, g.south],
  ];
}
