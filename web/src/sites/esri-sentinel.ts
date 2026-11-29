// Esri "Sentinel-2 Views" (ArcGIS Living Atlas): every Copernicus Sentinel-2 pass of the last 14 months, 10 m,
// as an image service, no key. The imagery is Copernicus data, free to reuse; credit Esri and Copernicus.
// shortcut: Esri states no terms for keyless use of this service; if it closes or objects, tile the same scenes
// from the AWS open-data bucket (sentinel-cogs) ourselves.
import { getJson } from './http.ts';

const SERVICE = 'https://sentinel.arcgis.com/arcgis/rest/services/Sentinel2/ImageServer';

// Red, green and short-wave infrared (bands 4, 3 and 11) as reflectance, 0–1 to 0–255, the same in every request:
// the ratio of green to infrared tells snow from cloud (geo.ts snowCover), so no gamma, no per-request stretch and
// no JPEG, whose colour compression blurs the infrared channel. Since ESA's processing baseline 04.00 (2022) a
// pixel stores reflectance × 10 000 plus 1 000.
const RENDERING = JSON.stringify({
  rasterFunction: 'Stretch',
  rasterFunctionArguments: {
    StretchType: 5, // min–max
    Min: 0,
    Max: 255,
    Statistics: [
      [1000, 11000, 0, 1],
      [1000, 11000, 0, 1],
      [1000, 11000, 0, 1],
    ],
    UseGamma: false,
    DRA: false,
    Raster: { rasterFunction: 'ExtractBand', rasterFunctionArguments: { BandIDs: [3, 2, 11] } },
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

// One day's scenes only, the least cloudy on top where two overlap. Where that day has none, the image is clear.
const image = (bbox: string, size: number, date: string): string =>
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
      where: between(date, date),
    }),
    renderingRule: RENDERING,
    f: 'image',
  })}`;

/** One day's red, green and infrared of a box ("w,s,e,n" in EPSG:3857), at least `size` pixels a side, transparent
 *  where the pass did not reach; null when refused. */
export async function passImage(bbox: string, size: number, date: string, signal?: AbortSignal): Promise<Blob | null> {
  const [w = 0, , e = 0] = bbox.split(',').map(Number);
  const res = await fetch(image(bbox, Math.max(size, Math.ceil((e - w) / FINEST_OVERVIEW_M)), date), { signal });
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
