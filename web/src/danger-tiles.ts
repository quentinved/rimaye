// What the terrain worker reads to draw the day's avalanche danger on each slope (danger:// tiles): the warning
// regions over a tile, filled pixel by pixel, and the bulletin of each, asked once. The rule is slope-danger.ts.
import { DEM_SIZE } from './dem.ts';
import { dangerOn, levelTable, regionGrid, regionsInForce } from './slope-danger.ts';
import type { Bulletin } from './avalanche.ts';
import { regionTile } from './sites/eaws.ts';
import { api } from './sites/versant.ts';

// EAWS's region tiles stop at zoom 10, where one holds 2^(z-10) × 2^(z-10) terrain tiles.
const REGION_ZOOM = 10;
const regionTiles = new Map<string, Promise<Uint8Array>>();
type Levels = (aspect: number, ele: number) => number;
// Each region's levels for the morning or the afternoon, worked out once for every tile it covers.
// shortcut: a bulletin is asked once a day per page; one rewritten during the day reaches the slopes on the next
// visit (the card reads it again each time Pente is turned on).
const levels = new Map<string, Promise<Levels | null>>();

// A promise kept by key, the oldest dropped past `size`; one that fails is asked again next time.
function keep<T>(cache: Map<string, Promise<T>>, key: string, ask: () => Promise<T>, size: number): Promise<T> {
  const kept = cache.get(key);
  if (kept) return kept;
  const p = ask();
  p.catch(() => cache.delete(key));
  cache.set(key, p);
  const oldest = cache.keys().next().value;
  if (cache.size > size && oldest !== undefined) cache.delete(oldest);
  return p;
}

/** Which region each pixel of tile z/x/y lies in, and the level of a face of each (by region, aspect index and
 *  height), from the bulletins of `date` (YYYYMMDD), in the afternoon when `pm`. A region without a bulletin is left
 *  out (an old region the tiles keep, a service the bulletins do not cover), so where two overlap the one that has
 *  a bulletin keeps its ground. */
export async function dangerUnder(
  z: number,
  x: number,
  y: number,
  date: number,
  pm: boolean,
): Promise<{ grid: Uint16Array; levelAt: (region: number, aspect: number, ele: number) => number }> {
  const day = String(date).replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3');
  const d = Math.max(0, z - REGION_ZOOM);
  const [xr, yr] = [x >> d, y >> d];
  const tile = await keep(regionTiles, `${z - d}/${xr}/${yr}`, () => regionTile(z - d, xr, yr), 16);
  const { extent, regions } = regionsInForce(tile, day);
  const found = await Promise.all(
    regions.map(
      (r) =>
        keep(
          levels,
          `${day}/${r.id}/${pm}`,
          () =>
            api<Bulletin | null>('/api/avalanche/bulletin', { date: day, id: r.id }).then(
              (b) => b && levelTable(dangerOn(b, pm)),
            ),
          96,
        ).catch(() => null), // the server did not answer: the next tile asks again
    ),
  );
  const rated = regions.flatMap((r, i) => {
    const l = found[i];
    return l ? [{ r, l }] : [];
  });
  const grid = regionGrid(
    rated.map(({ r }) => r),
    extent,
    DEM_SIZE,
    2 ** d,
    x - (xr << d),
    y - (yr << d),
  );
  return { grid, levelAt: (region, a, ele) => rated[region]?.l(a, ele) ?? 0 };
}
