// The light on the ground, as the map multiplies it into the photo, the snow or the paper: the sun's warm light on
// each slope by its angle, none where a ridge stands in the way, and the blue light of the sky everywhere, less at the
// foot of a wall or in a gully than on a crest. Multiplied and not laid over, it keeps the ground's own colour: snow in
// the shade is blue, a forest in the shade is a darker green. A grey veil over both made one dirty and the other black.
import { boxBlur } from './geo.ts';
import type { Grid, Rgba, SunPosition } from './geo.ts';

const SKY_SHARE = 0.46; // of the light on flat ground under a high sun, what comes from the sky
// What the light is shown as: its share of a slope that faces a low sun, eased so that shade stays readable. Flat ground
// under a high sun keeps 89% of its colour: any more, and the slopes that face the sun had no room left to be brighter,
// a whole snowy side of a mountain was one white.
const WHITE = 1.36;
const EASE = 0.37;
const SKY_RGB = [0.8, 0.95, 1.22] as const;
const NOON_RGB = [1.04, 1, 0.92] as const;
const LOW_SUN_RGB = [1.45, 0.9, 0.45] as const;

/** The light over a tile, opaque, to multiply. `dem` and `ray` (shadows.ts rayHeights, null for no cast shadows) have
 *  `pad` cells of the ground around the `size`-wide tile; `cell` is their width (m); a shadow's edge fades in over
 *  `soft` metres of height. */
export function lightRGBA(
  dem: Grid,
  ray: Grid | null,
  size: number,
  pad: number,
  cell: number,
  azimuth: number,
  altitude: number,
  soft = 3,
): Rgba {
  const side = size + 2 * pad;
  const out = new Uint8ClampedArray(size * size * 4);
  const az = (azimuth * Math.PI) / 180;
  const alt = (Math.max(1, altitude) * Math.PI) / 180;
  const [sx, sy, sz] = [Math.sin(az) * Math.cos(alt), -Math.cos(az) * Math.cos(alt), Math.sin(alt)];
  // The eye and the camera open up under a low sun: flat ground in December's noon is not half as bright as in June's.
  const sunShare = altitude > 0 ? (1 - SKY_SHARE) / Math.max(0.55, sz) : 0;
  const low = Math.min(1, Math.max(0, (14 - altitude) / 12));
  const sun = NOON_RGB.map((c, i) => c + (LOW_SUN_RGB[i]! - c) * low);
  // From afar a cell averages whole ribs away: steeper than it is, the relief still reads.
  const lift = Math.min(2.4, Math.max(1, (cell / 14) ** 0.32));
  // What stands above its surroundings sees more sky than what lies below them, at two scales.
  const reach = Math.max(2, Math.min(pad, Math.round(60 / cell)));
  const near = boxBlur(dem, side, Math.max(1, Math.round(reach / 4)));
  const wide = boxBlur(dem, side, reach);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const k = (y + pad) * side + x + pad;
      const h = dem[k]!;
      const dx = ((dem[k + 1]! - dem[k - 1]!) / (2 * cell)) * lift;
      const dy = ((dem[k + side]! - dem[k - side]!) / (2 * cell)) * lift;
      const norm = 1 / Math.hypot(1, dx, dy);
      const facing = Math.max(0, (sz - dx * sx - dy * sy) * norm);
      const under = ray ? ray[k]! - h : 0;
      const lit = under > 0 ? 1 - Math.min(1, under / soft) : 1;
      // Hollows darker and ribs brighter, whatever the light: a face lit head-on has no shade of its own to show them.
      const shape =
        0.2 * Math.tanh((h - wide[k]!) / (0.16 * reach * cell)) +
        0.16 * Math.tanh((h - near[k]!) / (0.05 * reach * cell));
      const open = 0.5 + 0.5 * norm + shape;
      // A little more of the sky from the north-west, where printed maps have their light: a face in the shade all day
      // keeps its ribs and gullies.
      const fill = 1 + 0.3 * ((dx + dy) * Math.SQRT1_2) * norm;
      const direct = sunShare * facing * lit * (1 + shape);
      const sky = SKY_SHARE * Math.max(0.25, open * fill);
      const i = (y * size + x) * 4;
      for (let c = 0; c < 3; c++)
        out[i + c] = 255 * Math.min(1, ((direct * sun[c]! + sky * SKY_RGB[c]!) / WHITE) ** EASE);
      out[i + 3] = 255;
    }
  return out;
}

/** The address of the light's tiles for a sun. Rounded to 2° and 1°: a sun moved by a few minutes asks for no new tiles.
 *  Altitude 0 is a sun that has set. */
export function lightTiles({ azimuth, altitude }: SunPosition, cast: boolean): string {
  if (altitude <= 0) return 'light://{z}/{x}/{y}/0/0/0';
  return `light://{z}/{x}/{y}/${(Math.round(azimuth / 2) * 2) % 360}/${Math.max(1, Math.round(altitude))}/${cast ? 1 : 0}`;
}
