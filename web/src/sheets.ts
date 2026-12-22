// The official maps of France and Switzerland, each cut at the border and clear beyond it. Drawn in the terrain worker.
// swisstopo draws a wide band of its neighbours and IGN sketches the whole Alps from afar: one over the other, a view
// around the Mont Blanc mixed two maps, and where swisstopo's stops, MapLibre stretched its last tile, names and all,
// over the hole. Now a place has its country's map, or our own topo below, and never a stretched one.
import { franceOver, francePath } from './france.ts';
import { clearBlankTile } from './geo.ts';
import { sheetTile } from './sites/national-maps.ts';
import type { Sheet } from './sites/national-maps.ts';

const SHEET = 256; // pixels a side of the sites' tiles

/** Whether a map has something to draw on a tile: no request leaves for the others. */
export const sheetOver = (sheet: Sheet, z: number, x: number, y: number): boolean =>
  franceOver(z, x, y) !== (sheet === 'ign' ? 'none' : 'all');

// swisstopo's sheets of these zooms are its overview maps blown up, in letters as tall as a village: the ones under
// them, twice as fine, are drawn in their place.
const SWISS_COARSE_ZOOM = 12;

/** A tile of an official map, clear beyond its own ground; null where it draws nothing. */
export async function drawSheet(sheet: Sheet, z: number, x: number, y: number): Promise<ImageBitmap | null> {
  if (!sheetOver(sheet, z, x, y)) return null;
  const split = sheet !== 'ign' && z <= SWISS_COARSE_ZOOM ? 2 : 1;
  const tiles = await Promise.all(
    Array.from({ length: split * split }, (_, i) =>
      sheetTile(sheet, z + split - 1, split * x + (i % split), split * y + Math.floor(i / split)).catch(() => null),
    ),
  );
  if (!tiles.some(Boolean)) return null;
  const side = split * SHEET;
  const ctx = new OffscreenCanvas(side, side).getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('no 2D canvas in the worker');
  tiles.forEach((tile, i) => {
    if (tile) ctx.drawImage(tile, (i % split) * SHEET, Math.floor(i / split) * SHEET, SHEET, SHEET);
    tile?.close();
  });
  if (sheet !== 'ign') {
    const image = ctx.getImageData(0, 0, side, side);
    clearBlankTile(image.data);
    ctx.putImageData(image, 0, 0);
  }
  if (franceOver(z, x, y) === 'part') {
    ctx.globalCompositeOperation = sheet === 'ign' ? 'destination-in' : 'destination-out';
    ctx.fill(francePath(z, x, y, side));
  }
  return ctx.canvas.transferToImageBitmap();
}
