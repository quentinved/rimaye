// The light on the ground, as the map multiplies it into the photo, the snow or the paper: the sun's warm light on
// each slope by its angle, none where a ridge stands in the way, and the blue light of the sky everywhere, less at the
// foot of a wall or in a gully than on a crest. Multiplied and not laid over, it keeps the ground's own colour: snow in
// the shade is blue, a forest in the shade is a darker green. A grey veil over both made one dirty and the other black.
import { boxBlur } from './geo.ts';
import type { Grid, Rgba } from './geo.ts';

const SKY_SHARE = 0.46; // of the light on flat ground under a high sun, what comes from the sky
const EXPOSURE = 2.7; // flat ground in the sun then keeps 93% of its colour, and the slopes that face it all of it
const SKY_RGB = [0.89, 0.97, 1.11] as const;
const NOON_RGB = [1.02, 1, 0.96] as const;
const LOW_SUN_RGB = [1.3, 0.92, 0.6] as const;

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
  const sunShare = (1 - SKY_SHARE) / Math.max(0.55, sz);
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
      const open =
        0.5 +
        0.5 * norm +
        0.16 * Math.tanh((h - wide[k]!) / (0.22 * reach * cell)) +
        0.1 * Math.tanh((h - near[k]!) / (0.1 * reach * cell));
      // A little more of the sky from the north-west, where printed maps have their light: a face in the shade all day
      // keeps its ribs and gullies.
      const fill = 1 + 0.3 * ((dx + dy) * Math.SQRT1_2) * norm;
      const direct = sunShare * facing * lit;
      const sky = SKY_SHARE * Math.max(0.25, open * fill);
      const i = (y * size + x) * 4;
      for (let c = 0; c < 3; c++) out[i + c] = 255 * (1 - Math.exp(-EXPOSURE * (direct * sun[c]! + sky * SKY_RGB[c]!)));
      out[i + 3] = 255;
    }
  return out;
}
