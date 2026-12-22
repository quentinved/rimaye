// The aerial photo of the satellite and winter maps, one picture per tile: each country's own photo where it has one,
// Esri's elsewhere, all brought to the same tones. Drawn in the terrain worker: stacked on the map as four layers, a
// view cost twice the requests, and each photo hidden under another was loaded, kept on the graphics card and drawn.
import { franceOver, francePath } from './france.ts';
import { clearBeyond, clearWhitePixels, lngLatToTile } from './geo.ts';
import { aerialTile, BASEMAP_AT, ESRI, IGN_ORTHO, SWISSIMAGE } from './sites/aerial.ts';
import type { Aerial, Bounds } from './sites/aerial.ts';
import { HttpError } from './sites/http.ts';

const PIECE = 256; // pixels a side of the sites' own tiles
const IGN_FROM = IGN_ORTHO.minzoom ?? 0;

/** How a photo is brought to the others' tones: contrast and saturation as MapLibre's raster layers take them, then
 *  each channel's gamma (under 1 brightens) and the light its black is lifted to. */
interface Grade {
  contrast: number;
  saturation: number;
  gamma: readonly [red: number, green: number, blue: number];
  lift: number;
}
// Measured over the same ground in 20 places of the Alps and the Pyrenees (December 2026): the three national photos
// agree but for IGN's, greyer and bluer; all are lifted a little in the mid-tones, for the light darkens them again. Esri's is a
// third darker over France, and up to zoom 11 another picture, dark, vivid and almost without blue, which cut the view
// in two where the near photo ended.
const GRADES = new Map<Aerial, Grade>([
  [ESRI, { contrast: 0.02, saturation: -0.08, gamma: [0.86, 0.88, 0.88], lift: 0 }],
  [SWISSIMAGE, { contrast: 0.1, saturation: 0.18, gamma: [0.9, 0.9, 0.94], lift: 0 }],
  [BASEMAP_AT, { contrast: 0.1, saturation: 0.18, gamma: [0.9, 0.9, 0.94], lift: 0 }],
  [IGN_ORTHO, { contrast: 0.12, saturation: 0.48, gamma: [0.9, 0.9, 0.98], lift: 0 }],
]);
const ESRI_FAR: Grade = { contrast: 0, saturation: -0.3, gamma: [0.67, 0.67, 0.58], lift: 0.03 };
const ESRI_FAR_ZOOM = 11;

/** Brings a photo (RGBA, in place) to its grade. */
export function gradePhoto(px: Uint8ClampedArray, { contrast, saturation, gamma, lift }: Grade): void {
  const more = saturation > 0 ? 1 - 1 / (1.001 - saturation) : -saturation;
  const steep = contrast > 0 ? 1 / (1 - contrast) : 1 + contrast;
  const levels = gamma.map((g) =>
    Uint8ClampedArray.from({ length: 256 }, (_, v) => {
      const t = Math.min(1, Math.max(0, (v / 255 - 0.5) * steep + 0.5));
      return 255 * (lift + (1 - lift) * t ** g);
    }),
  );
  for (let i = 0; i < px.length; i += 4) {
    const grey = (px[i]! + px[i + 1]! + px[i + 2]!) / 3;
    // Snow is white: burnt by the sun, it is pale green on swisstopo's photo and cream on Esri's.
    const top = Math.max(px[i]!, px[i + 1]!, px[i + 2]!);
    const snow = Math.min(1, Math.max(0, (Math.min(px[i]!, px[i + 1]!, px[i + 2]!) - 195) / 30));
    for (let c = 0; c < 3; c++) {
      const v = px[i + c]! + (top - px[i + c]!) * snow;
      px[i + c] = v + (grey - v) * more; // held to 0–255 by the array, whole numbers for the levels
      px[i + c] = levels[c]![px[i + c]!]!;
    }
  }
}

// Whether a box holds part of tile z/x/y, as MapLibre's `bounds` decide which tiles a source asks for.
function coversTile([west, south, east, north]: Bounds, z: number, x: number, y: number): boolean {
  const nw = lngLatToTile(west, north, z);
  const se = lngLatToTile(east, south, z);
  return x >= nw.x && x <= se.x && y >= nw.y && y <= se.y;
}

/** The photos to try over a tile, best first: the next is asked for only where the one before has a hole. */
export function photosOver(z: number, x: number, y: number): Aerial[] {
  const france = franceOver(z, x, y);
  // IGN's photo goes a kilometre or two past the border, where the others are at their worst (the Italian side of the
  // Mont Blanc is burnt white on swisstopo's): its tiles of zoom 13 that touch France hold all of that.
  const wide = 2 ** (z - IGN_FROM);
  const ign = z >= IGN_FROM && franceOver(IGN_FROM, Math.floor(x / wide), Math.floor(y / wide)) !== 'none';
  const over = [BASEMAP_AT, SWISSIMAGE].filter((a) => france !== 'all' && a.bounds && coversTile(a.bounds, z, x, y));
  // Far out over France, IGN's own coarse mosaic stands in where Esri does not answer: without network, or key.
  return [...(ign ? [IGN_ORTHO] : []), ...over, ESRI, ...(france === 'all' && !ign ? [IGN_ORTHO] : [])];
}

const canvas = (size: number): OffscreenCanvasRenderingContext2D => {
  const ctx = new OffscreenCanvas(size, size).getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('no 2D canvas in the worker');
  return ctx;
};

// One tile of one photo, graded, clear where it has no picture, and whether that leaves a hole.
async function piece(
  aerial: Aerial,
  z: number,
  x: number,
  y: number,
): Promise<{ picture: OffscreenCanvas; hole: boolean }> {
  const tile = await aerialTile(aerial, z, x, y);
  const ctx = canvas(PIECE);
  const border = aerial === IGN_ORTHO && franceOver(z, x, y) !== 'all';
  ctx.drawImage(tile, 0, 0, PIECE, PIECE);
  tile.close();
  const image = ctx.getImageData(0, 0, PIECE, PIECE);
  const px = image.data;
  if (border) clearBeyond(px);
  else if (aerial === BASEMAP_AT) clearWhitePixels(px);
  let hole = false;
  if (border || aerial === BASEMAP_AT) for (let i = 3; i < px.length && !hole; i += 4) hole = px[i]! < 255;
  const grade = aerial === ESRI && z <= ESRI_FAR_ZOOM ? ESRI_FAR : GRADES.get(aerial);
  if (grade) gradePhoto(px, grade);
  ctx.putImageData(image, 0, 0);
  if (border) {
    // White is a missing picture only beyond France: at home it is snow.
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = '#fff';
    ctx.fill(francePath(z, x, y, PIECE));
  }
  return { picture: ctx.canvas, hole };
}

/** The photo over tile z/x/y, put together from `split` × `split` of the sites' tiles, over `under` where they have
 *  none; null where no photo answered at all. */
export async function composePhoto(
  z: number,
  x: number,
  y: number,
  split: 2 | 4,
  under: CanvasImageSource | null = null,
): Promise<OffscreenCanvasRenderingContext2D | null> {
  const ctx = canvas(split * PIECE);
  if (under) ctx.drawImage(under, 0, 0, split * PIECE, split * PIECE);
  const deeper = z + Math.log2(split);
  const drawn = await Promise.all(
    Array.from({ length: split * split }, async (_, i) => {
      const [dx, dy] = [i % split, Math.floor(i / split)];
      const [qx, qy] = [split * x + dx, split * y + dy];
      const pieces: OffscreenCanvas[] = [];
      for (const aerial of photosOver(deeper, qx, qy)) {
        try {
          const { picture, hole } = await piece(aerial, deeper, qx, qy);
          pieces.push(picture);
          if (!hole) break;
        } catch (e) {
          // No picture here is for the next photo to fill; a site that stumbles leaves the same photo under it.
          if (under && !(e instanceof HttpError && e.status === 404)) break;
        }
      }
      for (const picture of pieces.reverse()) ctx.drawImage(picture, dx * PIECE, dy * PIECE);
      return pieces.length > 0;
    }),
  );
  return under || drawn.includes(true) ? ctx : null;
}
