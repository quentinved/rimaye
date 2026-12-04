// The shadows ridges cast across the valleys at one position of the sun, as a raster tile: what the sun dial and
// the fly-over draw over the relief shading, which only turns each face towards the sun or away from it.
import type { Grid, Rgba } from './geo.ts';

/** The way to the sun across a grid (x east, y south), one cell along its longer axis per step. */
function towardSun(azimuth: number): { dx: number; dy: number } {
  const a = (azimuth * Math.PI) / 180;
  const dx = Math.sin(a);
  const dy = -Math.cos(a);
  const along = Math.max(Math.abs(dx), Math.abs(dy));
  return { dx: dx / along, dy: dy / along };
}

/**
 * The height of the sun's last ray over each cell of a terrain grid `side` wide (cells `cell` metres apart): the
 * cell is in shadow where the ray passes above the ground. One sweep from the sun's side: each cell takes the
 * ray from the cell before it, toward the sun, lowered by the sun's slope over that step. `entry` gives the ray
 * where the sweep enters the grid, for the shadows of mountains beyond it; without, the grid's rim is in sun.
 */
export function rayHeights(
  dem: Grid,
  side: number,
  cell: number,
  azimuth: number,
  altitude: number,
  entry?: (i: number, j: number) => number,
): Float32Array {
  const { dx, dy } = towardSun(azimuth);
  const drop = Math.hypot(dx, dy) * cell * Math.tan((Math.max(1, altitude) * Math.PI) / 180);
  const xMajor = Math.abs(dx) === 1;
  const du = xMajor ? dx : dy; // ±1 along the sweep
  const dv = xMajor ? dy : dx; // the step across it, at most 1
  const at = (u: number, v: number): number => (xMajor ? v * side + u : u * side + v);
  const ray = new Float32Array(side * side);
  for (let n = 0; n < side; n++) {
    const u = du > 0 ? side - 1 - n : n;
    for (let v = 0; v < side; v++) {
      const k = at(u, v);
      const before = v + dv;
      const v0 = Math.floor(before);
      const f = before - v0;
      let up: number;
      if (n === 0 || v0 < 0 || v0 + (f > 0 ? 1 : 0) >= side) {
        up = entry ? entry(xMajor ? u : v, xMajor ? v : u) : -Infinity;
      } else {
        const a = ray[at(u + du, v0)]!;
        up = (f > 0 ? a + (ray[at(u + du, v0 + 1)]! - a) * f : a) - drop;
      }
      const h = dem[k]!;
      ray[k] = Number.isNaN(h) ? up : Math.max(h, up);
    }
  }
  return ray;
}

/** Bilinear height of a grid at a point in its own cells (cell centres on .5), clamped to its rim. */
export function sample(grid: Grid, side: number, x: number, y: number): number {
  const fx = Math.min(side - 1, Math.max(0, x - 0.5));
  const fy = Math.min(side - 1, Math.max(0, y - 0.5));
  const i = Math.min(side - 2, Math.floor(fx));
  const j = Math.min(side - 2, Math.floor(fy));
  const tx = fx - i;
  const ty = fy - j;
  const k = j * side + i;
  const top = grid[k]! + (grid[k + 1]! - grid[k]!) * tx;
  const bottom = grid[k + side]! + (grid[k + side + 1]! - grid[k + side]!) * tx;
  return top + (bottom - top) * ty;
}

/**
 * The tile's shadows as colour: cold blue, opaque where the ray passes `soft` metres or more above the ground,
 * fading in over those metres so an edge is not a staircase of pixels. Faces already turned from the sun are
 * left to the relief shading, which darkens them: shadow on them too would read twice as dark.
 * `ray` and `dem` are padded by `pad` cells around the `size`-wide tile.
 */
export function shadowRGBA(
  dem: Grid,
  ray: Grid,
  size: number,
  pad: number,
  cell: number,
  azimuth: number,
  altitude: number,
  soft = 3,
): Rgba {
  const side = size + 2 * pad;
  const out = new Uint8ClampedArray(size * size * 4);
  const a = (azimuth * Math.PI) / 180;
  const sx = Math.sin(a);
  const sy = -Math.cos(a);
  const up = Math.tan((Math.max(1, altitude) * Math.PI) / 180);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const k = (y + pad) * side + x + pad;
      const h = dem[k]!;
      const under = ray[k]! - h;
      if (!(under > 0)) continue;
      // The ground's rise toward the sun against the sun's own rise: a face turned away is steeper than the ray.
      const rise = (sx * (dem[k + 1]! - dem[k - 1]!) + sy * (dem[k + side]! - dem[k - side]!)) / (2 * cell);
      const facing = Math.min(1, Math.max(0, (up - rise) / (up + 0.2)));
      const i = (y * size + x) * 4;
      out[i] = 22;
      out[i + 1] = 32;
      out[i + 2] = 64;
      out[i + 3] = 255 * Math.min(1, under / soft) * (0.35 + 0.65 * facing);
    }
  return out;
}
