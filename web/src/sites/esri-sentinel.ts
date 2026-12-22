// Esri "Sentinel-2 Views" (ArcGIS Living Atlas): every Copernicus Sentinel-2 pass of the last 14 months, 10 m,
// as an image service, no key. The imagery is Copernicus data, free to reuse; credit Esri and Copernicus.
// shortcut: Esri states no terms for keyless use of this service; if it closes or objects, tile the same scenes
// from the AWS open-data bucket (sentinel-cogs) ourselves.
import { fetchTile, getJson } from './http.ts';

const SERVICE = 'https://sentinel.arcgis.com/arcgis/rest/services/Sentinel2/ImageServer';

/** The brightest level of a pass's picture: reflectance 0 to 1 in 64 steps. */
export const BRIGHT = 63;
// Green and short-wave infrared (bands 3 and 11), the same in every request: their ratio tells snow from cloud (geo.ts
// snowCover), so no gamma, no per-request stretch and no JPEG, whose colour compression blurs the second one. In 64
// levels, a picture weighs a quarter of what it did in 256 with the red band, and comes in half the time; the service
// can work the snow out itself, in 20 KB, but then takes three times as long (all December 2026, fourteen at once).
// Since ESA's processing baseline 04.00 (2022) a pixel stores reflectance × 10 000 plus 1 000.
const RENDERING = JSON.stringify({
  rasterFunction: 'Stretch',
  rasterFunctionArguments: {
    StretchType: 5, // min–max
    Min: 0,
    Max: BRIGHT,
    Statistics: [
      [1000, 11000, 0, 1],
      [1000, 11000, 0, 1],
      [1000, 11000, 0, 1],
    ],
    UseGamma: false,
    DRA: false,
    Raster: { rasterFunction: 'ExtractBand', rasterFunctionArguments: { BandIDs: [2, 11, 11] } },
  },
  outputPixelType: 'U8',
});

// Coarser than this (metres a pixel), the service draws its overviews, which mix many days.
const FINEST_OVERVIEW_M = 140;

const nextDay = (date: string): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
// Scenes (category 1, not the overviews) taken from `from` to `to`, both days included.
const between = (from: string, to: string): string =>
  `acquisitiondate >= DATE '${from}' AND acquisitiondate < DATE '${nextDay(to)}' AND category = 1`;

// The scenes taken from `from` to `to`, the least cloudy on top where two overlap: one day's pass, or over a few
// weeks, a mosaic of each place's clearest day. Where none was taken, the image is clear.
const image = (bbox: string, size: number, from: string, to: string): string =>
  `${SERVICE}/exportImage?bbox=${bbox}&${new URLSearchParams({
    bboxSR: '3857',
    imageSR: '3857',
    size: `${size},${size}`,
    format: 'png32',
    mosaicRule: JSON.stringify({
      mosaicMethod: 'esriMosaicAttribute',
      sortField: 'cloudcover',
      sortValue: '0',
      ascending: true,
      where: between(from, to),
    }),
    renderingRule: RENDERING,
    f: 'image',
  })}`;

/** The green, then the infrared twice, of a box ("w,s,e,n" in EPSG:3857) from the passes of `from` to `to`
 *  (YYYY-MM-DD, the same day for one pass), 0 to BRIGHT, at least `size` pixels a side, transparent where no pass
 *  reached; null when refused. */
export async function passImage(
  bbox: string,
  size: number,
  from: string,
  to: string,
  signal?: AbortSignal,
): Promise<Blob | null> {
  const [w = 0, , e = 0] = bbox.split(',').map(Number);
  const res = await fetchTile(image(bbox, Math.max(size, Math.ceil((e - w) / FINEST_OVERVIEW_M)), from, to), signal);
  return res.ok ? res.blob() : null;
}

/** The days (YYYY-MM-DD, oldest first) from `from` to `to` with a pass over the box that is not mostly cloud. */
export async function passDays(bbox: string, from: string, to: string, signal: AbortSignal): Promise<string[]> {
  const params = new URLSearchParams({
    where: `${between(from, to)} AND cloudcover < 0.8`,
    geometry: bbox,
    geometryType: 'esriGeometryEnvelope',
    inSR: '3857',
    spatialRel: 'esriSpatialRelIntersects',
    outFields: 'acquisitiondate',
    returnGeometry: 'false',
    f: 'json',
  });
  const body = await getJson<{ features?: { attributes: { acquisitiondate: number } }[]; error?: { message: string } }>(
    `${SERVICE}/query?${params}`,
    { signal },
  );
  if (body.error) throw new Error(`Sentinel-2: ${body.error.message}`);
  const days = (body.features ?? []).map((f) => new Date(f.attributes.acquisitiondate).toISOString().slice(0, 10));
  return [...new Set(days)].sort();
}
