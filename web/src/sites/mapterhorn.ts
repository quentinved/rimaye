// Mapterhorn: open terrain tiles (Terrarium, 512 px), built from the best open LiDAR per country (IGN,
// swisstopo, Austria, Italy...) and Copernicus 30 m elsewhere. The 3D map draws them, dem.ts reads them.

import { fetchTile } from './http.ts';
import { viaApp } from './phone.ts';

/** Tile address of the terrain, for a MapLibre raster-dem source. */
export const DEM_URL = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';

/** One terrain tile as the site answers: a 404 past the zoom where its detail stops. Works in a worker. */
export const demTile = (z: number, x: number, y: number): Promise<Response> =>
  fetchTile(viaApp(DEM_URL.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y))));
