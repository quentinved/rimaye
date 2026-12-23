// The map: style (every layer, bottom to top), controls and the layer switches.
import { registerTerrainProtocols } from './terrain.ts';
import { DEM_SIZE, DEM_MAXZOOM } from './dem.ts';
import { DEM_URL } from './sites/mapterhorn.ts';
import { DIFFICULTY } from './difficulty.ts';
import { winterSource } from './winter.ts';
import { clearBeyond, clearBlankTile, clearWhitePixels, flatViewBox } from './geo.ts';
import { getBitmap } from './sites/http.ts';
import { chooseUnits, toast } from './ui.ts';
import { heightUnit, units } from './units.ts';
import { viaApp } from './sites/phone.ts';
import { AUSTRIA, BASEMAP_AT, ESRI, ESRI_SOURCES, FRANCE, IGN_ORTHO, SWISSIMAGE, SWITZERLAND } from './sites/aerial.ts';
import { SWEDEN, WMS as SWEDISH_WMS } from './sites/naturvardsverket.ts';
import type {
  ExpressionSpecification,
  GeoJSONSource,
  HillshadeLayerSpecification,
  LayerSpecification,
  Map as MapLibreMap,
  PointLike,
  Popup,
  RasterDEMSourceSpecification,
  RasterTileSource,
  RasterSourceSpecification,
  SkySpecification,
  StyleSpecification,
  SymbolLayerSpecification,
} from 'maplibre-gl';
import type { FeatureCollection } from 'geojson';
import type { LngLat } from './geo.ts';
import type { Season } from './types.ts';

/** Where the map opens: the hash in the URL overrides it. */
export interface MapView {
  center: LngLat;
  zoom: number;
  bearing: number;
}

registerTerrainProtocols(maplibregl);

// basemap.at's and IGN's photos are white beyond their country, and swisstopo's maps send a blank white tile beyond
// the area they draw: `photo+https://`, `ortho+https://` and `map+https://` tiles come with that white cleared, so
// the layer below shows through.
async function cleared(
  url: string,
  signal: AbortSignal,
  clear: (px: Uint8ClampedArray) => void,
): Promise<{ data: ImageBitmap }> {
  const image = await getBitmap(viaApp(url.slice(url.indexOf('+') + 1)), signal);
  const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d', { willReadFrequently: true });
  if (!ctx) return { data: image };
  ctx.drawImage(image, 0, 0);
  const px = ctx.getImageData(0, 0, image.width, image.height);
  image.close(); // its pixels are in the canvas now; the decoded copy would wait for the garbage collector
  clear(px.data);
  ctx.putImageData(px, 0, 0);
  return { data: ctx.canvas.transferToImageBitmap() };
}
maplibregl.addProtocol('photo+https', ({ url }, abort) => cleared(url, abort.signal, clearWhitePixels));
maplibregl.addProtocol('ortho+https', ({ url }, abort) => cleared(url, abort.signal, clearBeyond));
maplibregl.addProtocol('map+https', ({ url }, abort) => cleared(url, abort.signal, clearBlankTile));

/** A GeoJSON source of the style below, to give it data: every one of them exists from the first render. */
export const geojsonSource = (map: MapLibreMap, id: string): GeoJSONSource => map.getSource<GeoJSONSource>(id)!;
/** What such a source holds when it has nothing to draw. */
export const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] };

// What is on screen, measured flat around the centre: a pitched 3D view would otherwise reach the horizon.
export function viewBbox(map: MapLibreMap, factor = 1.5, capKm = 35, floorKm = 0): string {
  const { lng, lat } = map.getCenter();
  const { clientWidth, clientHeight } = map.getCanvas();
  return flatViewBox(lng, lat, map.getZoom(), clientWidth, clientHeight, factor, capKm, floorKm)
    .map((v) => v.toFixed(5))
    .join(',');
}

/** True when the point is on a climbing marker itself (catalog-crags). A summit's dot or a photo drawn over it is
 *  the smaller target, so the marker keeps the click. */
export const onCrag = (map: MapLibreMap, pt: PointLike): boolean =>
  map.queryRenderedFeatures(pt, { layers: ['catalog-crags'] }).length > 0;

// Aerial perspective: haze builds up with distance, as it does over a real valley.
export const SKY: Record<Season, SkySpecification> = {
  summer: {
    'sky-color': '#6aa6e4',
    'horizon-color': '#e6eff8',
    'fog-color': '#dde7f1',
    'sky-horizon-blend': 0.6,
    'horizon-fog-blend': 0.5,
    'fog-ground-blend': 0.72,
    'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 10, 1, 12, 0],
  },
  winter: {
    'sky-color': '#86acd6',
    'horizon-color': '#eef3f8',
    'fog-color': '#e9eef4',
    'sky-horizon-blend': 0.65,
    'horizon-fog-blend': 0.55,
    'fog-ground-blend': 0.72,
    'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 10, 1, 12, 0],
  },
};

const raster = (
  tiles: string,
  attribution: string,
  maxzoom: number,
  extra: Partial<RasterSourceSpecification> = {},
): RasterSourceSpecification => ({ type: 'raster', tiles: [tiles], tileSize: 256, maxzoom, attribution, ...extra });
const ign = (layer: string, format: string, maxzoom: number): RasterSourceSpecification =>
  raster(
    `https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}&STYLE=normal&TILEMATRIXSET=PM&FORMAT=${format}&TILEMATRIX={z}&TILECOL={x}&TILEROW={y}`,
    '© <a href="https://geoservices.ign.fr">IGN</a>',
    maxzoom,
    { bounds: FRANCE },
  );
// The 3D mesh and the relief shading: Mapterhorn (open LiDAR per country, Copernicus elsewhere), loaded and
// decoded by MapLibre in its workers. Where a region's detail stops, MapLibre falls back to the parent tile.
const terrain = (): RasterDEMSourceSpecification => ({
  type: 'raster-dem',
  tiles: [DEM_URL],
  encoding: 'terrarium',
  tileSize: DEM_SIZE,
  maxzoom: DEM_MAXZOOM,
  attribution: 'Relief <a href="https://mapterhorn.com/attribution">© Mapterhorn</a>',
});
const esri = (maxzoom: number): RasterSourceSpecification =>
  raster(ESRI.tiles, `Powered by <a href="https://www.esri.com">Esri</a> · Imagerie : ${ESRI_SOURCES}`, maxzoom);
const waymarked = (trails: 'hiking' | 'mtb'): RasterSourceSpecification =>
  raster(
    `https://tile.waymarkedtrails.org/${trails}/{z}/{x}/{y}.png`,
    'Sentiers © <a href="https://waymarkedtrails.org">Waymarked Trails</a>',
    18,
  );
const hidden = { visibility: 'none' } as const;
// OpenMapTiles' paths and tracks, without station platforms, indoor corridors and town squares.
const osmPaths: ExpressionSpecification = [
  'all',
  ['match', ['get', 'class'], ['path', 'track'], true, false],
  ['!', ['match', ['get', 'subclass'], ['platform', 'corridor', 'pedestrian'], true, false]],
];
// A little contrast and colour: aerial mosaics are flat and hazy next to what the eye sees up there.
const photoPaint = { 'raster-contrast': 0.1, 'raster-saturation': 0.06, 'raster-fade-duration': 0 };
// The national photos next to Esri's on the same tiles (measured November 2026): IGN's are grey and hazy, a third
// of Esri's colour with the dark ground lifted; swisstopo's and basemap.at's a little darker. Each is pulled
// towards Esri's, so a border is not a seam.
const ignPaint = { ...photoPaint, 'raster-saturation': 0.4, 'raster-contrast': 0.18 };
const darkPhotoPaint = { ...photoPaint, 'raster-brightness-min': 0.05 };
/** The relief shading over each photo base. Summer: Igor's method shades only the faces turned away from the light,
 *  softly, stronger close in where the photo of steep rock is smeared (it is taken from above) and the laser terrain
 *  is not; snowfields and glaciers, blank white on the photo, get their shape without a darker picture. No highlight:
 *  Igor mixes it into every steep face by aspect, and white over a dark wooded slope turns it grey. The shadow is a
 *  warm dark, not navy, so the forest stays green. Winter: the painted snow is flat white, so every slope is shaded,
 *  in the cold blue of shadow on snow. */
export const SHADE: Record<'photo' | 'winter', NonNullable<HillshadeLayerSpecification['paint']>> = {
  photo: {
    'hillshade-method': 'igor',
    'hillshade-exaggeration': ['interpolate', ['linear'], ['zoom'], 11, 0.5, 15, 0.65],
    'hillshade-shadow-color': 'rgba(22,18,12,0.75)',
    'hillshade-highlight-color': 'rgba(255,255,255,0)',
  },
  winter: {
    'hillshade-method': 'standard',
    'hillshade-exaggeration': ['interpolate', ['linear'], ['zoom'], 10, 0.4, 14, 0.55],
    'hillshade-shadow-color': 'rgba(36,58,104,0.85)',
    'hillshade-highlight-color': 'rgba(255,255,255,0.25)',
  },
};
const swisstopo = '© <a href="https://www.swisstopo.admin.ch">swisstopo</a>';
const swissTiles = (layer: string, format: string): string =>
  `https://wmts.geo.admin.ch/1.0.0/${layer}/default/current/3857/{z}/{x}/{y}.${format}`;
const usgs = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}';
const usgsCredit = '<a href="https://www.usgs.gov/programs/national-geospatial-program/national-map">USGS</a>';
/** The national maps of the Official base, bottom to top, each over its own country (the style below). */
export const OFFICIAL_MAPS = [
  'official-usa',
  'official-alaska',
  'official-canada',
  'official-spain',
  'official-austria',
  'official-bavaria',
  'official-south-tyrol',
  'official-czechia',
  'official-norway',
  'official-svalbard',
  'official-japan',
  'official-taiwan',
  'official-nsw',
] as const;
/** The wildlife zones' colours, Switzerland's own: salmon where the law forbids or keeps you on the marked ways,
 *  yellow where it is only asked. */
export const ZONE_COLOR = { binding: '#f4978a', asked: '#ffe17a' };
const zoneColor: ExpressionSpecification = ['case', ['get', 'binding'], ZONE_COLOR.binding, ZONE_COLOR.asked];
/** What each overlay switch of the Layers popover shows: its layers in the style. */
export const OVERLAYS: Record<string, readonly string[]> = {
  'avalanche-paths': ['avalanche-paths-bavaria', 'avalanche-paths-catalonia'],
  protected: ['protected-france', 'protected-switzerland', 'protected-sweden'],
  drones: ['drones-france', 'drones-switzerland'],
};
// A WMS asked for one 256 px tile at a time, transparent where it has nothing.
const wms = (
  url: string,
  layers: string,
  attribution: string,
  extra: Partial<RasterSourceSpecification> = {},
): RasterSourceSpecification =>
  raster(
    `${url}SERVICE=WMS&REQUEST=GetMap&VERSION=1.1.1&LAYERS=${layers}&STYLES=&SRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256&FORMAT=image/png&TRANSPARENT=true`,
    attribution,
    18,
    extra,
  );
const nameField: ExpressionSpecification = ['coalesce', ['get', 'name:latin'], ['get', 'name']];
const LIFTS: ExpressionSpecification = ['==', ['get', 'class'], 'aerialway'];
/** The winter map's lifts, on whatever its base. */
export const LIFT_LAYERS = ['lifts-casing', 'lifts', 'lift-names'] as const;
const halo: NonNullable<SymbolLayerSpecification['paint']> = {
  'text-color': '#fff',
  'text-halo-color': 'rgba(12,18,28,0.8)',
  'text-halo-width': 1.3,
};

/** The places the services layer shows, by OpenMapTiles class (viewpoints by subclass): colour, then strokes in a 24
 *  grid. */
const CUP = ['M6 8h10v5a4 4 0 0 1-4 4h-2a4 4 0 0 1-4-4z', 'M16 9h1.5a2 2 0 0 1 0 4H16'];
const SERVICES: Record<string, [colour: string, ...paths: string[]]> = {
  parking: ['#2f6fdf', 'M9 18V6h4a3.5 3.5 0 0 1 0 7H9'],
  drinking_water: ['#0891b2', 'M12 5c3 4 5 6.3 5 9a5 5 0 0 1-10 0c0-2.7 2-5 5-9z'],
  toilets: ['#6d5bd0', 'M8 6v12M5.5 10h5M16 6v12M13.5 14h5'],
  restaurant: ['#c2570c', 'M8 5v14M5.5 5v4a2.5 2.5 0 0 0 5 0V5M16 19V5c-2 1-3 4-3 7h3'],
  cafe: ['#c2570c', ...CUP],
  fast_food: ['#c2570c', ...CUP],
};
const VIEWPOINT: [string, ...string[]] = ['#15803d', 'M4 12c4-6.5 12-6.5 16 0-4 6.5-12 6.5-16 0z', 'M12 10v4'];

// An itinerary is drawn in the colour of its difficulty: `diff`, 1 easy to 4 very hard, stamped on each feature
// by catalog.ts (difficulty.ts); 0 or nothing is "not graded".
const [none, easy, ...harder] = DIFFICULTY;
const difficultyColor: ExpressionSpecification = [
  'match',
  ['get', 'diff'],
  1,
  easy.color,
  ...harder.flatMap((d, i) => [i + 2, d.color]),
  none.color,
];
const hovered: ExpressionSpecification = ['boolean', ['feature-state', 'hover'], false];

/** The two dresses of our own topographic map: summer on paper, winter white with the cold blue of shadow on snow. */
interface TopoInk {
  paper: string;
  wood: string;
  rock: string;
  ice: string;
  iceEdge: string;
  built: string;
  water: string;
  stream: string;
  contour: string;
  contourIndex: string;
  path: string;
  track: string;
  road: string;
  roadEdge: string;
  building: string;
  text: string;
  halo: string;
  shadow: string[];
  highlight: string[];
}
const TOPO_INK: Record<Season, TopoInk> = {
  summer: {
    paper: '#f4f0e7',
    wood: '#d3e2bf',
    rock: '#ebe7df',
    ice: '#eef5fb',
    iceEdge: '#8fb9de',
    built: '#ebe3d6',
    water: '#a3cbeb',
    stream: '#5f9bd3',
    contour: '#c4ab8c',
    contourIndex: '#a0805c',
    path: '#8a2b1a',
    track: '#8b6a4b',
    road: '#ffffff',
    roadEdge: '#a69a8b',
    building: '#9c8f80',
    text: '#2a2420',
    halo: 'rgba(244, 240, 231, 0.92)',
    shadow: ['rgba(70, 60, 48, 0.42)', 'rgba(70, 60, 48, 0.25)', 'rgba(70, 60, 48, 0.18)', 'rgba(70, 60, 48, 0.13)'],
    highlight: [
      'rgba(255, 252, 244, 0.55)',
      'rgba(255, 252, 244, 0.2)',
      'rgba(255, 252, 244, 0.1)',
      'rgba(0, 0, 0, 0)',
    ],
  },
  winter: {
    paper: '#f8fafc',
    wood: '#d6e2d9',
    rock: '#e9ecf1',
    ice: '#f4f8fc',
    iceEdge: '#a7c5e1',
    built: '#e8eaee',
    water: '#b8d4ec',
    stream: '#86b3dc',
    contour: '#a3b5c8',
    contourIndex: '#7d93aa',
    path: '#6a7a8c',
    track: '#8796a6',
    road: '#ffffff',
    roadEdge: '#a7b0bb',
    building: '#98a2ad',
    text: '#1d2836',
    halo: 'rgba(248, 250, 252, 0.92)',
    shadow: [
      'rgba(46, 74, 120, 0.55)',
      'rgba(46, 74, 120, 0.32)',
      'rgba(46, 74, 120, 0.24)',
      'rgba(46, 74, 120, 0.18)',
    ],
    highlight: [
      'rgba(255, 255, 255, 0.6)',
      'rgba(255, 255, 255, 0.25)',
      'rgba(255, 255, 255, 0.1)',
      'rgba(0, 0, 0, 0)',
    ],
  },
};
const isIndex: ExpressionSpecification = ['==', ['get', 'idx'], 1];
const MAJOR = ['motorway', 'trunk', 'primary', 'secondary'];
const MINOR = ['tertiary', 'minor', 'service'];
const ofClass = (classes: string[]): ExpressionSpecification => ['match', ['get', 'class'], classes, true, false];
const grow = (at11: number, at16: number): ExpressionSpecification => [
  'interpolate',
  ['exponential', 1.6],
  ['zoom'],
  11,
  at11,
  16,
  at16,
];
// A width that grows with the zoom, wider for the classes named (zoom must lead: MapLibre allows no zoom curve
// inside a match).
const growBy = (classes: string[], [wide11, wide16]: number[], [else11, else16]: number[]): ExpressionSpecification => [
  'interpolate',
  ['exponential', 1.6],
  ['zoom'],
  11,
  ['match', ['get', 'class'], classes, wide11!, else11!],
  16,
  ['match', ['get', 'class'], classes, wide16!, else16!],
];

/** Our topographic map, bottom to top: the land, the relief, the contours, the ways. Drawn from OpenStreetMap
 *  (OpenFreeMap's tiles) and the terrain, it stays sharp at any zoom and on any screen. */
/** A feature's height (`ele`, metres) as the map writes it, in the visitor's units. */
const eleText = (): ExpressionSpecification =>
  units() === 'imperial'
    ? ['to-string', ['round', ['*', ['to-number', ['get', 'ele']], 3.28084]]]
    : ['to-string', ['get', 'ele']];

function topoLayers(ink: TopoInk): LayerSpecification[] {
  const land = (id: string, cls: string, color: string): LayerSpecification => ({
    id,
    type: 'fill',
    source: 'labels',
    'source-layer': 'landcover',
    filter: ['==', ['get', 'class'], cls],
    layout: hidden,
    paint: { 'fill-color': color, 'fill-antialias': false },
  });
  const ways = (
    id: string,
    filter: ExpressionSpecification,
    minzoom = 0,
  ): { id: string; source: string; 'source-layer': string; minzoom: number; filter: ExpressionSpecification } => ({
    id,
    source: 'labels',
    'source-layer': 'transportation',
    minzoom,
    filter,
  });
  return [
    { id: 'topo-paper', type: 'background', layout: hidden, paint: { 'background-color': ink.paper } },
    land('topo-wood', 'wood', ink.wood),
    land('topo-rock', 'rock', ink.rock),
    land('topo-ice', 'ice', ink.ice),
    {
      id: 'topo-built',
      type: 'fill',
      source: 'labels',
      'source-layer': 'landuse',
      filter: ofClass(['residential', 'suburb', 'neighbourhood', 'commercial', 'industrial']),
      layout: hidden,
      paint: { 'fill-color': ink.built },
    },
    {
      id: 'topo-water',
      type: 'fill',
      source: 'labels',
      'source-layer': 'water',
      layout: hidden,
      paint: { 'fill-color': ink.water, 'fill-outline-color': ink.stream },
    },
    // The relief, lit from four directions as on a printed map: each face reads, whichever way it turns.
    {
      id: 'topo-relief',
      type: 'hillshade',
      source: 'hillshade-dem',
      layout: hidden,
      paint: {
        'hillshade-method': 'multidirectional',
        'hillshade-illumination-anchor': 'map',
        'hillshade-illumination-direction': [315, 270, 0, 225],
        'hillshade-illumination-altitude': [40, 35, 45, 30],
        'hillshade-shadow-color': ink.shadow,
        'hillshade-highlight-color': ink.highlight,
        'hillshade-accent-color': 'rgba(0, 0, 0, 0)',
        'hillshade-exaggeration': ['interpolate', ['linear'], ['zoom'], 10, 0.5, 15, 0.36],
      },
    },
    // Cliffs, from the laser terrain, where the contours stop (withoutCliffs in contours.ts).
    {
      id: 'topo-cliffs',
      type: 'raster',
      source: 'rock',
      minzoom: 12,
      layout: hidden,
      paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0.3, 15, 0.55], 'raster-fade-duration': 0 },
    },
    {
      id: 'topo-ice-edge',
      type: 'line',
      source: 'labels',
      'source-layer': 'landcover',
      filter: ['==', ['get', 'class'], 'ice'],
      layout: hidden,
      paint: { 'line-color': ink.iceEdge, 'line-width': grow(0.4, 1), 'line-dasharray': [3, 1.5] },
    },
    {
      id: 'topo-contours',
      type: 'line',
      source: 'contours',
      'source-layer': 'contours',
      layout: { ...hidden, 'line-join': 'round' },
      paint: {
        'line-color': ['case', isIndex, ink.contourIndex, ink.contour],
        'line-width': [
          'interpolate',
          ['linear'],
          ['zoom'],
          11,
          ['case', isIndex, 0.7, 0.35],
          16,
          ['case', isIndex, 1.4, 0.75],
        ],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0.35, 13, 0.75],
      },
    },
    {
      id: 'topo-streams',
      type: 'line',
      source: 'labels',
      'source-layer': 'waterway',
      minzoom: 11,
      layout: { ...hidden, 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ink.stream,
        'line-width': growBy(['river'], [1, 3], [0.4, 1.2]),
      },
    },
    {
      ...ways('topo-roads-casing', ofClass([...MAJOR, ...MINOR])),
      type: 'line',
      layout: { ...hidden, 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': ink.roadEdge,
        'line-width': growBy(MAJOR, [1.6, 8], [0.8, 5]),
      },
    },
    {
      ...ways('topo-roads', ofClass([...MAJOR, ...MINOR])),
      type: 'line',
      layout: { ...hidden, 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': ink.road, 'line-width': growBy(MAJOR, [0.9, 6], [0.3, 3.4]) },
    },
    {
      ...ways('topo-tracks', ['==', ['get', 'class'], 'track'], 12),
      type: 'line',
      layout: { ...hidden, 'line-join': 'round' },
      paint: { 'line-color': ink.track, 'line-width': grow(0.6, 1.8), 'line-dasharray': [4, 1.5] },
    },
    {
      ...ways('topo-paths', osmPaths, 12),
      type: 'line',
      layout: { ...hidden, 'line-join': 'round' },
      paint: { 'line-color': ink.path, 'line-width': grow(0.6, 1.6), 'line-dasharray': [2.5, 1.5] },
    },
    {
      ...ways('topo-lifts', ['==', ['get', 'class'], 'aerialway'], 12),
      type: 'line',
      layout: hidden,
      paint: { 'line-color': ink.text, 'line-width': grow(0.5, 1.2) },
    },
    {
      id: 'topo-buildings',
      type: 'fill',
      source: 'labels',
      'source-layer': 'building',
      minzoom: 13,
      layout: hidden,
      paint: { 'fill-color': ink.building },
    },
    {
      id: 'topo-contour-labels',
      type: 'symbol',
      source: 'contours',
      'source-layer': 'contours',
      minzoom: 12.5,
      filter: isIndex,
      layout: {
        ...hidden,
        'symbol-placement': 'line',
        'text-field': eleText(),
        'text-font': ['Noto Sans Regular'],
        'text-size': 9.5,
        'symbol-spacing': 320,
        'text-max-angle': 28,
        'text-padding': 4,
      },
      paint: { 'text-color': ink.contourIndex, 'text-halo-color': ink.paper, 'text-halo-width': 1.6 },
    },
    {
      id: 'topo-peaks',
      type: 'symbol',
      source: 'labels',
      'source-layer': 'mountain_peak',
      minzoom: 11,
      filter: ['in', ['get', 'class'], ['literal', ['peak', 'volcano']]],
      layout: { ...hidden, 'icon-image': 'topo-peak', 'icon-allow-overlap': true },
      paint: { 'icon-opacity': 0.9 },
    },
  ] as LayerSpecification[];
}
/** Draws the shadows the ridges cast under a sun at `azimuth` and `altitude` (degrees); null takes them away.
 *  Rounded to 2° and 1°: a sun moved by a few minutes asks for no new tiles. */
export function castShadows(map: MapLibreMap, sun: { azimuth: number; altitude: number } | null): void {
  const up = sun && sun.altitude >= 1;
  setVisible(map, ['shadows'], !!up);
  if (!up) return;
  const tiles = [`shadow://{z}/{x}/{y}/${(Math.round(sun.azimuth / 2) * 2) % 360}/${Math.round(sun.altitude)}`];
  const source = map.getSource<RasterTileSource>('shadow');
  if (source && source.tiles?.[0] !== tiles[0]) source.setTiles(tiles);
}

/** Every layer of our topographic map. */
export const TOPO_LAYERS: readonly string[] = topoLayers(TOPO_INK.summer).map((l) => l.id);

/** Dresses the topographic map for the season, and the map's names for the ground they sit on. */
export function paintTopo(map: MapLibreMap, season: Season, on: boolean): void {
  const ink = TOPO_INK[season];
  const paint = (id: string, props: object): void => {
    for (const [name, value] of Object.entries(props))
      map.setPaintProperty(id, name as Parameters<MapLibreMap['setPaintProperty']>[1], value);
  };
  for (const layer of topoLayers(ink)) if ('paint' in layer && layer.paint) paint(layer.id, layer.paint);
  const text = on ? { 'text-color': ink.text, 'text-halo-color': ink.halo } : halo;
  for (const id of ['peak-labels', 'place-labels', 'pass-labels']) paint(id, text);
  map.setPaintProperty('water-labels', 'text-color', on ? ink.stream : '#d7ebff');
  map.setPaintProperty('water-labels', 'text-halo-color', on ? ink.halo : halo['text-halo-color']);
  setVisible(map, ['peak-dots'], !on);
}

function style(): StyleSpecification {
  return {
    version: 8,
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: {
      satellite: esri(19),
      // The same imagery, never deeper than zoom 15 and drawn under the sharp layers: its few large tiles are always
      // there, so a fast move (the fly-over) shows a soft picture instead of black holes while the sharp tiles load.
      'satellite-base': esri(15),
      // The free national photos, sharper than Esri's, each over its own country (sites/aerial.ts). Where one has no
      // picture, the one below shows: a 404, or white cleared by the `photo+` and `ortho+` schemes.
      swissimage: raster(SWISSIMAGE.tiles, swisstopo, SWISSIMAGE.maxzoom, { bounds: SWITZERLAND }),
      'basemap-at': raster(`photo+${BASEMAP_AT.tiles}`, '© <a href="https://basemap.at">basemap.at</a>', 19, {
        bounds: AUSTRIA,
      }),
      'ign-ortho': raster(`ortho+${IGN_ORTHO.tiles}`, '© <a href="https://geoservices.ign.fr">IGN</a>', 19, {
        bounds: FRANCE,
        minzoom: IGN_ORTHO.minzoom,
      }),
      // Beyond France IGN's plan is a coarse sketch without contours up to zoom 12 or 13 (13 west of Zermatt,
      // December 2026), stretched over the 404s deeper: from 14 it draws France only, and swisstopo's map shows in
      // Switzerland. Below 14 our topo stands in for it.
      'ign-plan': { ...ign('GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2', 'image/png', 19), minzoom: 14 },
      // swisstopo's national maps (free since 2021), summer and winter, and its ski touring routes. They also draw a
      // wide band of the neighbouring countries.
      // shortcut: a tile straddling the edge of what they draw keeps its white part; a mask of that edge would fix it.
      'swiss-map': raster(`map+${swissTiles('ch.swisstopo.pixelkarte-farbe', 'jpeg')}`, swisstopo, 18, {
        bounds: SWITZERLAND,
      }),
      'swiss-map-winter': raster(`map+${swissTiles('ch.swisstopo.pixelkarte-farbe-winter', 'jpeg')}`, swisstopo, 18, {
        bounds: SWITZERLAND,
      }),
      'swiss-ski-routes': raster(swissTiles('ch.swisstopo-karto.skitouren', 'png'), swisstopo, 17, {
        bounds: SWITZERLAND,
      }),
      'ign-winter-trails': ign('TRACES.RANDO.HIVERNALE', 'image/png', 16),
      winter: winterSource(),
      // Declared at half its real tile size on purpose: MapLibre then builds the 3D mesh from tiles one zoom
      // deeper, which doubles the detail of ridges and couloirs (four times the tiles, served fast). Smoothed first
      // in the worker (`mesh://`, terrain-worker.ts): read raw, a cliff's edge comes out as a torn, jagged ridge.
      dem: { ...terrain(), tiles: ['mesh://{z}/{x}/{y}'], tileSize: DEM_SIZE / 2 },
      'hillshade-dem': terrain(),
      // Drawn in a worker from the same terrain, 512 px like it. `rock`: steep faces from the laser terrain
      // (geo.ts rockRGBA), at its full 0.5–1 m detail.
      rock: { type: 'raster', tiles: ['rock://{z}/{x}/{y}'], tileSize: 512, minzoom: 13, maxzoom: 16 },
      // `wall`: the photo combed across the steepest ground, where the 3D map stretches it into streaks (geo.ts wallRGBA).
      wall: { type: 'raster', tiles: ['wall://{z}/{x}/{y}'], tileSize: 512, minzoom: 11, maxzoom: 16 },
      slope: { type: 'raster', tiles: ['slope://{z}/{x}/{y}'], tileSize: 512, maxzoom: 14 },
      // The shadows ridges cast at the sun's azimuth and altitude, written in the address (castShadows below).
      shadow: { type: 'raster', tiles: ['shadow://{z}/{x}/{y}/180/45'], tileSize: 512, minzoom: 8, maxzoom: 15 },
      'terrain-filter': {
        type: 'raster',
        tiles: ['filter://{z}/{x}/{y}/30/45/255/-500/9000'],
        tileSize: 512,
        maxzoom: 14,
      },
      // One way of reading all the ground (readings.ts), whose number terrain-filter.ts writes in the address.
      'terrain-reading': { type: 'raster', tiles: ['read://{z}/{x}/{y}/0'], tileSize: 512, minzoom: 8, maxzoom: 14 },
      hiking: waymarked('hiking'),
      mtb: waymarked('mtb'),
      pistes: raster(
        'https://tiles.opensnowmap.org/pistes/{z}/{x}/{y}.png',
        'Pistes © <a href="https://www.opensnowmap.org">OpenSnowMap</a>',
        18,
      ),
      labels: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
      // Contour lines traced by the worker from the same terrain (contours.ts); past zoom 15, drawn larger.
      contours: { type: 'vector', tiles: ['contour://{z}/{x}/{y}'], minzoom: 10, maxzoom: 15 },
      catalog: {
        type: 'geojson',
        data: EMPTY,
        attribution: 'Itinéraires © contributeurs <a href="https://www.camptocamp.org">Camptocamp</a>',
      },
      'catalog-overview': { type: 'geojson', data: EMPTY, cluster: true, clusterRadius: 42, clusterMaxZoom: 9 },
      photos: {
        type: 'geojson',
        data: EMPTY,
        attribution: 'Photos © contributeurs <a href="https://www.camptocamp.org">Camptocamp</a>',
      },
      webcams: {
        type: 'geojson',
        data: EMPTY,
        attribution:
          'Webcams <a href="https://www.foto-webcam.eu/">www.foto-webcam.eu</a> · liens de webcams © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      },
      huts: {
        type: 'geojson',
        data: EMPTY,
        attribution:
          'Refuges © contributeurs <a href="https://www.camptocamp.org">Camptocamp</a> et <a href="https://skitour.fr">Skitour</a>',
      },
      selected: { type: 'geojson', data: EMPTY },
      drive: {
        type: 'geojson',
        data: EMPTY,
        attribution:
          'Route <a href="https://routing.openstreetmap.de/about.html">FOSSGIS OSRM</a> · <a href="https://www.openstreetmap.org/fixthemap">Corriger la carte</a>',
      },
      approach: {
        type: 'geojson',
        data: EMPTY,
        attribution: 'Approche <a href="https://climbingaway.fr">ClimbingAway</a>',
      },
      route: { type: 'geojson', data: EMPTY },
      'route-ghost': { type: 'geojson', data: EMPTY },
      'route-ways': { type: 'geojson', data: EMPTY },
      project: { type: 'geojson', data: EMPTY },
      outing: { type: 'geojson', data: EMPTY },
      'plan-found': {
        type: 'geojson',
        data: EMPTY,
        attribution:
          'Lignes © contributeurs <a href="https://www.camptocamp.org">Camptocamp</a> et <a href="https://skitour.fr">Skitour</a>, <a href="https://www.swisstopo.admin.ch">swisstopo</a> (CAS), Fondation Petzl et <a href="https://www.skitourenguru.com">Skitourenguru</a> ; randonnées des parcs des Écrins, des Cévennes, de Provence-Alpes-Côte d’Azur et du département des Alpes-de-Haute-Provence (Licence Ouverte 2.0) ; itinéraires balisés de <a href="https://schweizmobil.ch/fr">SuisseMobile</a> (Office fédéral des routes OFROU, cantons) ; itinéraires balisés © les contributeurs d’<a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> ; sorties et topos envoyés à Rimaye © leurs auteurs (CC BY-SA 4.0)',
      },
      // Fly (fly.ts): live wind stations and the official flying sites.
      'wind-stations': {
        type: 'geojson',
        data: EMPTY,
        attribution: 'Vent <a href="https://winds.mobi">winds.mobi</a>',
      },
      'wind-field': {
        type: 'geojson',
        data: EMPTY,
        attribution: 'Données météo par <a href="https://open-meteo.com">Open-Meteo.com</a>',
      },
      'fly-sites': {
        type: 'geojson',
        data: EMPTY,
        attribution: 'Sites de vol © <a href="https://federation.ffvl.fr">FFVL</a>',
      },
      // Neige & météo (snow.ts). The fresh snow is a picture the page draws over the points it read.
      'fresh-snow': {
        type: 'image',
        coordinates: [
          [0, 1],
          [1, 1],
          [1, 0],
          [0, 0],
        ],
      },
      // Its weather map (weather-map.ts), drawn the same way.
      'weather-field': {
        type: 'image',
        coordinates: [
          [0, 1],
          [1, 1],
          [1, 0],
          [0, 0],
        ],
      },
      // Yesterday's snow cover seen by VIIRS (NOAA-21), from NASA GIBS: no key, no restriction, credit GIBS. A daily
      // picture to zoom 8 (about 500 m), clear where there was cloud or bare ground.
      'snow-cover': raster(
        `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_NOAA21_NDSI_Snow_Cover/default/${new Date(Date.now() - 864e5).toISOString().slice(0, 10)}/GoogleMapsCompatible_Level8/{z}/{y}/{x}.png`,
        'Couverture neigeuse <a href="https://earthdata.nasa.gov/gibs">NASA GIBS</a>',
        8,
      ),
      'snow-stations': {
        type: 'geojson',
        data: EMPTY,
        attribution:
          'Hauteur de neige <a href="https://www.slf.ch">SLF</a>, <a href="https://lawinen.report">Land Tirol</a>, Province de Bolzano, <a href="https://www.meteotrentino.it">Meteotrentino</a>',
      },
      // The contour of the freezing level alone, at the height snow.ts writes in the address.
      freezing: { type: 'vector', tiles: ['iso://{z}/{x}/{y}/9000'], minzoom: 8, maxzoom: 14 },
      // The wildlife zones the app draws itself (wildlife-zones.ts).
      zones: {
        type: 'geojson',
        data: EMPTY,
        attribution:
          'Zones de faune <a href="https://biodiv-sports.fr">Biodiv’sports</a> · Land Tirol – data.tirol.gv.at · Land Vorarlberg – data.vorarlberg.gv.at · <a href="https://www.miljodirektoratet.no">Miljødirektoratet</a> (NLOD)',
      },
      // Where thermals were found, from millions of flight tracks: thermal.kk7.ch (Michael von Känel), CC BY-NC-SA
      // 4.0, free for an app with no ads, subscription or paid feature. Every request names the site asking (`src`)
      // and sends its Referer; tiles only for the view, no bulk prefetching. Rows numbered from the south (TMS).
      thermals: {
        type: 'raster',
        tiles: [`https://thermal.kk7.ch/tiles/thermals_all_all/{z}/{x}/{y}.png?src=${location.hostname}`],
        scheme: 'tms',
        tileSize: 256,
        maxzoom: 12,
        attribution:
          'Thermiques <a href="https://thermal.kk7.ch">thermal.kk7.ch</a> (<a href="https://creativecommons.org/licenses/by-nc-sa/4.0/">CC BY-NC-SA</a>)',
      },

      // ---- Official maps and overlays: free national services, no key, terms checked December 2026 ----
      // Each map is bounded to its country and answers transparent, 404 or white (`map+`) beyond it, so the one
      // below shows; docs/data.md lists the terms.
      // USGS topo, public domain. It also draws Canada and northern Mexico, so Canada's map sits on it.
      // shortcut: its relief shading shows in Mexico up to the box's edge; split the box to follow the border.
      'official-usa': raster(usgs, usgsCredit, 16, { bounds: [-125, 24.4, -66.9, 49.4] }),
      'official-alaska': raster(usgs, usgsCredit, 16, { bounds: [-170, 51.2, -129.9, 71.5] }),
      // CanVec (Natural Resources Canada), Open Government Licence – Canada: its statement is the credit.
      'official-canada': wms(
        'https://maps.geogratis.gc.ca/wms/canvec_en?',
        'canvec',
        'CanVec © NRCan, <a href="https://open.canada.ca/en/open-government-licence-canada">Open Government Licence – Canada</a>',
        { bounds: [-141.1, 41.6, -52.5, 83.2], maxzoom: 17 },
      ),
      // IGN España's 1:25,000 map (MTN), CC BY 4.0, credit "ign.es". Its WMS is clear beyond Spain from zoom 12;
      // further out it draws France too.
      'official-spain': wms(
        'https://www.ign.es/wms-inspire/mapa-raster?',
        'mtn_rasterizado',
        'MTN CC BY 4.0 <a href="https://www.ign.es">ign.es</a>',
        { bounds: [-18.2, 27.6, 4.4, 43.8], minzoom: 12, maxzoom: 17 },
      ),
      // basemap.at's map (the Austrian states and BEV), CC BY 4.0.
      'official-austria': raster(
        'https://mapsneu.wien.gv.at/basemap/geolandbasemap/normal/google3857/{z}/{y}/{x}.png',
        '© <a href="https://basemap.at">basemap.at</a>',
        19,
        { bounds: AUSTRIA },
      ),
      // Bavaria's surveying office, CC BY 4.0, credit "Bayerische Vermessungsverwaltung – www.geodaten.bayern.de".
      'official-bavaria': raster(
        'https://wmtsod1.bayernwolke.de/wmts/by_webkarte/smerc/{z}/{x}/{y}',
        'Bayerische Vermessungsverwaltung – <a href="https://www.geodaten.bayern.de">www.geodaten.bayern.de</a> (CC BY 4.0)',
        19,
        { bounds: [8.95, 47.25, 13.85, 50.57] },
      ),
      // South Tyrol's base map, CC0. White beyond the province.
      'official-south-tyrol': raster(
        'map+https://geoservices.buergernetz.bz.it/mapproxy/root/wmts/p_bz-BaseMap:Basemap-Standard/EPSG_3857/{z}/{x}/{y}.jpeg',
        '© <a href="https://geoservices.buergernetz.bz.it">Autonome Provinz Bozen – Südtirol</a>',
        19,
        { bounds: [10.38, 46.21, 12.48, 47.1] },
      ),
      // ČÚZK's base topographic map, open data (CC BY 4.0) since July 2023. Slow: one to five seconds a tile.
      'official-czechia': raster(
        'https://ags.cuzk.gov.cz/arcgis1/rest/services/ZTM_WM/MapServer/tile/{z}/{y}/{x}',
        '© <a href="https://geoportal.cuzk.gov.cz">ČÚZK</a>',
        18,
        { bounds: [12.0, 48.5, 18.9, 51.1] },
      ),
      // Kartverket, CC BY 4.0. From zoom 12 its data is Geovekst's: shown through the service, never copied (offline).
      'official-norway': raster(
        'https://cache.kartverket.no/v1/wmts/1.0.0/topo/default/webmercator/{z}/{y}/{x}.png',
        '© <a href="https://www.kartverket.no">Kartverket</a>',
        18,
        { bounds: [4.0, 57.9, 31.2, 71.3] },
      ),
      // Norwegian Polar Institute, CC BY 4.0.
      'official-svalbard': raster(
        'https://geodata.npolar.no/arcgis/rest/services/Basisdata/NP_Basiskart_Svalbard_WMTS_3857/MapServer/WMTS/tile/1.0.0/Basisdata_NP_Basiskart_Svalbard_WMTS_3857/default/default028mm/{z}/{y}/{x}',
        '© <a href="https://www.npolar.no">Norwegian Polar Institute</a>',
        15,
        { bounds: [10.0, 76.3, 34.0, 80.9] },
      ),
      // GSI's standard map: no application needed for live use, credit with a link to its tile list. Under zoom 9 it
      // needs more credits (GEBCO...). It paints the land beyond Japan blue, so the box leaves out the Korean coast.
      // shortcut: the box also leaves out Tsushima, the Gotō islands and Okinawa; a second source would add them.
      'official-japan': raster(
        'https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png',
        '<a href="https://maps.gsi.go.jp/development/ichiran.html">地理院タイル</a> (GSI Japan)',
        18,
        { bounds: [129.6, 30.9, 146.0, 45.6], minzoom: 9 },
      ),
      // NLSC's Taiwan e-map, Open Government Data License 1.0 (credit the source).
      'official-taiwan': raster(
        'https://wmts.nlsc.gov.tw/wmts/EMAP/default/GoogleMapsCompatible/{z}/{y}/{x}',
        '© <a href="https://maps.nlsc.gov.tw">NLSC</a> (Open Government Data License)',
        18,
        { bounds: [119.4, 21.8, 122.1, 25.35] },
      ),
      // New South Wales topographic map, CC BY 4.0.
      'official-nsw': raster(
        'https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_Topo_Map/MapServer/tile/{z}/{y}/{x}',
        '© State of New South Wales (<a href="https://www.spatial.nsw.gov.au">Spatial Services</a>)',
        16,
        { bounds: [140.99, -37.6, 153.7, -28.1] },
      ),
      // Known avalanche paths: Bavaria's cadastre (LfU, CC BY 4.0) and Catalonia's avalanche zones (ICGC, CC BY 4.0).
      // shortcut: LfU answers 403 to a page served over plain http, so Bavaria's stay empty on scripts/local.sh.
      'avalanche-paths-bavaria': wms(
        'https://www.lfu.bayern.de/gdi/wms/wasser/lawinenkataster?',
        'ueberwachte_lawinenstriche,nicht_ueberwachte_lawinenstriche',
        'Couloirs d’avalanche <a href="https://www.lfu.bayern.de">Bayerisches Landesamt für Umwelt</a> (CC BY 4.0)',
        { bounds: [9.9, 47.25, 13.1, 47.8], minzoom: 11 },
      ),
      'avalanche-paths-catalonia': wms(
        'https://geoserveis.icgc.cat/geoserver/nivoallaus/wms?',
        'zonesallaus',
        'Zones d’avalanche <a href="https://www.icgc.cat">ICGC</a> (CC BY 4.0)',
        { bounds: [0.15, 41.9, 3.35, 42.9], minzoom: 11 },
      ),
      // Protected areas: France's national parks, nature reserves, biotope orders and wildlife reserves (INPN, on
      // the Géoplateforme, Licence Ouverte); Switzerland's wildlife quiet zones, game reserves and national park
      // (FOEN, free with credit).
      'protected-france': wms(
        'https://data.geopf.fr/wms-v/ows?',
        'Patrinat_PN2_France,Patrinat_RNN_France,Patrinat_RNR_France,Patrinat_APB_France,Patrinat_RNCFS_France',
        'Espaces protégés <a href="https://inpn.mnhn.fr">INPN</a>',
        { bounds: FRANCE, minzoom: 7 },
      ),
      'protected-switzerland': wms(
        'https://wms.geo.admin.ch/?',
        'ch.bafu.wrz-wildruhezonen_portal,ch.bafu.wrz-jagdbanngebiete_select,ch.bafu.schutzgebiete-schweizerischer_nationalpark',
        'Zones de tranquillité de la faune © <a href="https://www.bafu.admin.ch">BAFU</a>',
        { bounds: SWITZERLAND, minzoom: 7 },
      ),
      // Sweden's access bans (Naturvårdsverket, open data, credit asked).
      'protected-sweden': wms(
        SWEDISH_WMS,
        'Tilltradesforbud',
        'Interdictions d’accès © <a href="https://www.naturvardsverket.se">Naturvårdsverket</a>',
        { bounds: SWEDEN, minzoom: 7 },
      ),
      // Where drones may not fly or only under conditions: DGAC's map on the Géoplateforme (Licence Ouverte) and
      // the FOCA's (free with credit). Both say they are for information, not the law itself.
      'drones-france': {
        ...ign('TRANSPORTS.DRONES.RESTRICTIONS', 'image/png', 15),
        attribution: 'Zones de drones © DGAC, IGN',
      },
      'drones-switzerland': raster(
        swissTiles('ch.bazl.einschraenkungen-drohnen', 'png'),
        'Zones de drones © <a href="https://www.bazl.admin.ch">BAZL</a>',
        18,
        { bounds: SWITZERLAND },
      ),
      // ---- end of official maps and overlays ----
    },
    layers: [
      { id: 'satellite-base', type: 'raster', source: 'satellite-base', paint: photoPaint },
      { id: 'satellite', type: 'raster', source: 'satellite', paint: photoPaint },
      { id: 'swissimage', type: 'raster', source: 'swissimage', paint: darkPhotoPaint },
      { id: 'basemap-at', type: 'raster', source: 'basemap-at', paint: darkPhotoPaint },
      { id: 'ign-ortho', type: 'raster', source: 'ign-ortho', paint: ignPaint },
      ...topoLayers(TOPO_INK.summer),
      { id: 'swiss-map', type: 'raster', source: 'swiss-map', layout: hidden },
      { id: 'swiss-map-winter', type: 'raster', source: 'swiss-map-winter', layout: hidden },
      { id: 'ign-plan', type: 'raster', source: 'ign-plan', layout: hidden },
      // ---- Official maps ----
      ...OFFICIAL_MAPS.map((id) => ({ id, type: 'raster' as const, source: id, layout: hidden })),
      // Winter snow over the photos, under the relief shading: painted snow takes the shape of the ground like
      // real snow on a photo.
      { id: 'winter', type: 'raster', source: 'winter', layout: hidden, paint: { 'raster-fade-duration': 200 } },
      {
        id: 'hillshade',
        type: 'hillshade',
        source: 'hillshade-dem',
        layout: hidden,
        paint: { ...SHADE.photo, 'hillshade-accent-color': 'rgba(0,0,0,0)', 'hillshade-illumination-anchor': 'map' },
      },
      // Over the shading: the wall brings its own light, combed like its photo, as shading on a sheer face streaks too.
      { id: 'wall', type: 'raster', source: 'wall', layout: hidden, paint: { 'raster-fade-duration': 0 } },
      {
        id: 'rock',
        type: 'raster',
        source: 'rock',
        minzoom: 13,
        layout: hidden,
        paint: { 'raster-fade-duration': 0, 'raster-opacity': 0.5 },
      },
      // Sun dial (sun.ts): relief lit from the sun's real direction and height, then a veil for dusk and night.
      {
        id: 'sun-shade',
        type: 'hillshade',
        source: 'hillshade-dem',
        layout: hidden,
        paint: {
          'hillshade-method': 'basic',
          'hillshade-illumination-anchor': 'map',
          'hillshade-illumination-direction': 180,
          'hillshade-illumination-altitude': 45,
          'hillshade-exaggeration': 0.6,
          'hillshade-shadow-color': 'rgba(8, 14, 40, 0.5)',
          'hillshade-highlight-color': 'rgba(255, 248, 230, 0.28)',
        },
      },
      {
        id: 'shadows',
        type: 'raster',
        source: 'shadow',
        layout: hidden,
        // Light enough to read the ground in it: in December a north face is in the shade all day.
        paint: { 'raster-opacity': 0.42, 'raster-fade-duration': 120 },
      },
      {
        id: 'night',
        type: 'background',
        layout: hidden,
        paint: { 'background-color': 'rgb(8, 12, 34)', 'background-opacity': 0 },
      },
      { id: 'slope', type: 'raster', source: 'slope', minzoom: 10, layout: hidden, paint: { 'raster-opacity': 0.6 } },
      {
        id: 'terrain-filter',
        type: 'raster',
        source: 'terrain-filter',
        minzoom: 10,
        layout: hidden,
        paint: { 'raster-opacity': 0.6, 'raster-fade-duration': 0 },
      },
      {
        id: 'terrain-reading',
        type: 'raster',
        source: 'terrain-reading',
        minzoom: 9,
        layout: hidden,
        paint: { 'raster-opacity': 0.55, 'raster-fade-duration': 0 },
      },
      // Neige & météo: the fresh snow and the snow cover over the ground, under the overlays, the lines and the names.
      {
        id: 'fresh-snow',
        type: 'raster',
        source: 'fresh-snow',
        layout: hidden,
        paint: { 'raster-opacity': 0.85, 'raster-fade-duration': 0, 'raster-resampling': 'linear' },
      },
      {
        id: 'weather-field',
        type: 'raster',
        source: 'weather-field',
        layout: hidden,
        paint: { 'raster-opacity': 0.85, 'raster-fade-duration': 0, 'raster-resampling': 'linear' },
      },
      // GIBS paints snow yellow to red; turned to cyan, it reads as snow and leaves the relief seen through.
      {
        id: 'snow-cover',
        type: 'raster',
        source: 'snow-cover',
        layout: hidden,
        paint: { 'raster-opacity': 0.6, 'raster-hue-rotate': 180 },
      },
      // ---- Overlays: known avalanche paths, protected areas, drone zones ----
      ...Object.values(OVERLAYS)
        .flat()
        .map((id) => ({
          id,
          type: 'raster' as const,
          source: id,
          layout: hidden,
          paint: { 'raster-opacity': id.startsWith('protected') ? 0.45 : 0.8 },
        })),
      // The wildlife zones the app draws, in Switzerland's colours, so they read as the Swiss ones beside them.
      {
        id: 'zones-fill',
        type: 'fill',
        source: 'zones',
        layout: hidden,
        paint: { 'fill-color': zoneColor, 'fill-opacity': 0.45 },
      },
      { id: 'zones-line', type: 'line', source: 'zones', layout: hidden, paint: { 'line-color': zoneColor } },
      // Neige & météo's 0 °C line, over the areas and zones, under the paths and the names.
      {
        id: 'freezing-line',
        type: 'line',
        source: 'freezing',
        'source-layer': 'contours',
        layout: { ...hidden, 'line-join': 'round' },
        paint: {
          'line-color': '#38bdf8',
          'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.8, 14, 3.5],
          'line-dasharray': [3, 1.5],
        },
      },
      {
        id: 'freezing-label',
        type: 'symbol',
        source: 'freezing',
        'source-layer': 'contours',
        layout: {
          ...hidden,
          'symbol-placement': 'line',
          'text-field': '0 °C',
          'text-font': ['Noto Sans Bold'],
          'text-size': 12,
          'symbol-spacing': 280,
          // The line follows the relief closely: a label may bend more than a road's.
          'text-max-angle': 70,
        },
        paint: { 'text-color': '#e0f2fe', 'text-halo-color': 'rgba(8, 47, 73, 0.9)', 'text-halo-width': 1.6 },
      },
      // Every OpenStreetMap path and track, from the label tiles already loaded: the ways Plan's Trails mode
      // follows, and many more than Plan IGN draws in France or the waymarked networks above.
      {
        id: 'osm-paths-casing',
        type: 'line',
        source: 'labels',
        'source-layer': 'transportation',
        minzoom: 12,
        filter: osmPaths,
        layout: { ...hidden, 'line-join': 'round' },
        paint: {
          'line-color': 'rgba(24, 18, 10, 0.55)',
          'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1.6, 16, 3.6],
        },
      },
      {
        id: 'osm-paths',
        type: 'line',
        source: 'labels',
        'source-layer': 'transportation',
        minzoom: 12,
        filter: osmPaths,
        layout: hidden,
        paint: {
          'line-color': '#fff3d6',
          'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.7, 16, 1.6],
          'line-dasharray': [2, 1.5],
        },
      },
      { id: 'hiking', type: 'raster', source: 'hiking', layout: hidden, paint: { 'raster-opacity': 0.85 } },
      { id: 'mtb', type: 'raster', source: 'mtb', layout: hidden, paint: { 'raster-opacity': 0.85 } },
      { id: 'pistes', type: 'raster', source: 'pistes', layout: hidden },
      {
        id: 'ign-winter-trails',
        type: 'raster',
        source: 'ign-winter-trails',
        layout: hidden,
        paint: { 'raster-opacity': 0.95 },
      },
      { id: 'swiss-ski-routes', type: 'raster', source: 'swiss-ski-routes', layout: hidden },
      // The lifts, from the label tiles already loaded, on the winter map whatever its base: a skier places themself
      // by the resort's lifts, and many tours start from the top of one.
      {
        id: 'lifts-casing',
        type: 'line',
        source: 'labels',
        'source-layer': 'transportation',
        minzoom: 12,
        filter: LIFTS,
        layout: hidden,
        paint: {
          'line-color': 'rgba(255, 255, 255, 0.7)',
          'line-width': ['interpolate', ['linear'], ['zoom'], 12, 2.4, 16, 4.4],
        },
      },
      {
        id: 'lifts',
        type: 'line',
        source: 'labels',
        'source-layer': 'transportation',
        minzoom: 12,
        filter: LIFTS,
        layout: hidden,
        paint: { 'line-color': '#1d2330', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1, 16, 2] },
      },
      {
        id: 'lift-names',
        type: 'symbol',
        source: 'labels',
        'source-layer': 'transportation_name',
        minzoom: 13,
        filter: LIFTS,
        layout: {
          ...hidden,
          'symbol-placement': 'line',
          'text-field': nameField,
          'text-font': ['Noto Sans Italic'],
          'text-size': 10.5,
          'text-max-angle': 30,
        },
        paint: halo,
      },

      // Overview: clusters of itineraries when zoomed out.
      {
        id: 'overview-clusters',
        type: 'circle',
        source: 'catalog-overview',
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': 'rgba(255,255,255,0.92)',
          'circle-stroke-color': 'rgba(15,23,42,0.18)',
          'circle-stroke-width': 1,
          'circle-radius': ['interpolate', ['linear'], ['get', 'point_count'], 2, 13, 100, 18, 1000, 24],
        },
      },
      {
        id: 'overview-count',
        type: 'symbol',
        source: 'catalog-overview',
        filter: ['has', 'point_count'],
        layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-font': ['Noto Sans Bold'], 'text-size': 12 },
        paint: { 'text-color': '#0f172a' },
      },
      {
        id: 'overview-points',
        type: 'circle',
        source: 'catalog-overview',
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-radius': 4.5,
          'circle-color': difficultyColor,
          'circle-stroke-color': '#fff',
          'circle-stroke-width': 1.5,
        },
      },

      // Close in: drawn itineraries (routes solid, outings dashed), and a dot for those without a line.
      {
        id: 'catalog-casing',
        type: 'line',
        source: 'catalog',
        filter: ['!=', ['geometry-type'], 'Point'],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': 'rgba(255,255,255,0.8)',
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.8, 16, 5.5],
          'line-opacity': [
            'interpolate',
            ['linear'],
            ['zoom'],
            10,
            ['case', hovered, 1, 0.35],
            14,
            ['case', hovered, 1, 0.6],
          ],
        },
      },
      {
        id: 'catalog-routes',
        type: 'line',
        source: 'catalog',
        filter: ['all', ['!=', ['geometry-type'], 'Point'], ['==', ['get', 'kind'], 'route']],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        // Thin and a little transparent from afar, so the itineraries draw on the mountain instead of covering it.
        paint: {
          'line-color': difficultyColor,
          'line-opacity': [
            'interpolate',
            ['linear'],
            ['zoom'],
            10,
            ['case', hovered, 1, 0.7],
            14,
            ['case', hovered, 1, 0.95],
          ],
          'line-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            10,
            ['case', hovered, 2.6, 1],
            13,
            ['case', hovered, 4, 1.8],
            16,
            ['case', hovered, 6, 3.2],
          ],
        },
      },
      {
        id: 'catalog-outings',
        type: 'line',
        source: 'catalog',
        filter: ['all', ['!=', ['geometry-type'], 'Point'], ['==', ['get', 'kind'], 'outing']],
        layout: { 'line-join': 'round' },
        paint: {
          'line-color': difficultyColor,
          'line-dasharray': [1.6, 1.1],
          'line-opacity': ['case', hovered, 1, 0.8],
          'line-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            10,
            ['case', hovered, 2.4, 0.8],
            16,
            ['case', hovered, 5, 2.4],
          ],
        },
      },
      {
        // Only routes without a drawn line get a dot, and only close in: a carpet of dots hides the mountain.
        // Climbing routes get the crag marker below instead.
        id: 'catalog-points',
        type: 'circle',
        source: 'catalog',
        minzoom: 12,
        filter: ['all', ['==', ['geometry-type'], 'Point'], ['==', ['get', 'kind'], 'route'], ['!', ['has', 'n']]],
        paint: {
          'circle-radius': [
            'interpolate',
            ['linear'],
            ['zoom'],
            12,
            ['case', hovered, 6, 2.5],
            16,
            ['case', hovered, 8, 4.5],
          ],
          'circle-color': difficultyColor,
          'circle-stroke-color': '#fff',
          'circle-stroke-width': 1.2,
          'circle-opacity': 0.9,
        },
      },
      {
        // A climbing spot (crags.ts): a badge with a pictogram, so it reads as "climbing here" and not as a stray
        // dot. Its colour is the median grade of its routes, its size grows with how many there are.
        id: 'catalog-crags',
        type: 'circle',
        source: 'catalog',
        minzoom: 12,
        filter: ['has', 'n'],
        paint: {
          'circle-radius': [
            '+',
            ['case', hovered, 2, 0],
            ['interpolate', ['linear'], ['get', 'n'], 1, 8.5, 10, 11, 60, 14],
          ],
          'circle-color': difficultyColor,
          'circle-stroke-color': '#fff',
          'circle-stroke-width': 1.8,
        },
      },
      {
        id: 'catalog-crag-icons',
        type: 'symbol',
        source: 'catalog',
        minzoom: 12,
        filter: ['has', 'n'],
        layout: {
          'icon-image': ['match', ['get', 'activity'], 'rock_climbing', 'crag-rock', 'crag-alpine'],
          'icon-size': ['interpolate', ['linear'], ['get', 'n'], 1, 0.85, 60, 1.25],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      },
      {
        // Climb (app.ts shows it): by each climbing marker, a crag's name, its count and grades, or a lone route's
        // own name and grade, so a face reads like a labelled map. A route's name is what follows " : " in a
        // Camptocamp title ("Aiguille du Peigne : Les Lépidoptères").
        id: 'catalog-names',
        type: 'symbol',
        source: 'catalog',
        minzoom: 12,
        filter: ['has', 'n'],
        layout: {
          visibility: 'none',
          'text-field': [
            'case',
            ['any', ['>', ['get', 'n'], 1], ['==', ['get', 'kind'], 'crag']],
            [
              'format',
              ['get', 'title'],
              {},
              [
                'concat',
                '\n',
                // A crag's page may not count its routes (n is 0), yet still grade them.
                [
                  'case',
                  ['>', ['get', 'n'], 0],
                  ['concat', ['to-string', ['get', 'n']], ['case', ['>', ['get', 'n'], 1], ' voies', ' voie']],
                  '',
                ],
                ['case', ['all', ['>', ['get', 'n'], 0], ['!=', ['get', 'grades'], '']], ' · ', ''],
                ['get', 'grades'],
              ],
              { 'font-scale': 0.85 },
            ],
            [
              'format',
              [
                'case',
                ['>=', ['index-of', ' : ', ['get', 'title']], 0],
                ['slice', ['get', 'title'], ['+', ['index-of', ' : ', ['get', 'title']], 3]],
                ['get', 'title'],
              ],
              {},
              ['case', ['has', 'grade'], ['concat', '\n', ['get', 'grade']], ''],
              { 'font-scale': 0.85 },
            ],
          ],
          'text-font': ['Noto Sans Regular'],
          'text-size': [
            'step',
            ['zoom'],
            ['case', ['any', ['>', ['get', 'n'], 1], ['==', ['get', 'kind'], 'crag']], 11.5, 0],
            13,
            11,
          ],
          'text-anchor': 'top',
          'text-offset': [0, 1.2],
          'text-max-width': 9,
          'symbol-sort-key': ['-', ['get', 'rank']],
        },
        paint: halo,
      },

      {
        id: 'photos-dots',
        type: 'circle',
        source: 'photos',
        layout: hidden,
        paint: {
          'circle-radius': 6,
          'circle-color': '#ffd166',
          'circle-stroke-color': '#101218',
          'circle-stroke-width': 2,
        },
      },
      // Webcams (photos.ts): a disc, blue while its picture is fresh, grey when old or linked only, with a camera,
      // and how old the picture is under it.
      {
        id: 'webcams-dots',
        type: 'circle',
        source: 'webcams',
        layout: hidden,
        paint: {
          'circle-radius': 9,
          'circle-color': ['case', ['get', 'fresh'], '#2f7bf5', '#6b7280'],
          'circle-stroke-color': '#fff',
          'circle-stroke-width': 1.6,
        },
      },
      {
        id: 'webcams-icons',
        type: 'symbol',
        source: 'webcams',
        layout: {
          ...hidden,
          'icon-image': 'webcam',
          'icon-size': 0.75,
          'icon-allow-overlap': true,
          'text-field': ['get', 'age'],
          'text-font': ['Noto Sans Regular'],
          'text-size': 11,
          'text-anchor': 'top',
          'text-offset': [0, 1.1],
          'text-optional': true,
        },
        paint: halo,
      },
      // Places to sleep (huts.ts): a disc in the colour of the night it offers, with a house or a tent.
      {
        id: 'huts-dots',
        type: 'circle',
        source: 'huts',
        layout: hidden,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 6, 12, 9.5],
          'circle-color': ['get', 'color'],
          'circle-stroke-color': '#fff',
          'circle-stroke-width': 1.6,
        },
      },
      {
        id: 'huts-icons',
        type: 'symbol',
        source: 'huts',
        minzoom: 10,
        layout: {
          ...hidden,
          'icon-image': ['match', ['get', 'night'], 'camp', 'night-camp', 'night-hut'],
          'icon-size': 0.75,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      },
      {
        id: 'huts-names',
        type: 'symbol',
        source: 'huts',
        minzoom: 12,
        layout: {
          ...hidden,
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Regular'],
          'text-size': 11.5,
          'text-anchor': 'top',
          'text-offset': [0, 1.1],
          'text-max-width': 9,
          'symbol-sort-key': ['-', ['get', 'rank']],
        },
        paint: halo,
      },
      // The drive to a car park (Explore's "Drive there", Plan's day and trip) is drawn as a road, so it never
      // reads as a line on the mountain: white edges, dark asphalt, a dashed centre line.
      {
        id: 'drive-casing',
        type: 'line',
        source: 'drive',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#fff',
          'line-width': ['interpolate', ['linear'], ['zoom'], 6, 5, 10, 8.5, 14, 15],
          'line-opacity': 0.92,
        },
      },
      {
        id: 'drive-line',
        type: 'line',
        source: 'drive',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#3b414d', 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 3, 10, 6, 14, 11] },
      },
      {
        id: 'drive-centre',
        type: 'line',
        source: 'drive',
        layout: { 'line-join': 'round' },
        paint: {
          'line-color': '#f4f1e8',
          'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.7, 10, 1.1, 14, 1.8],
          'line-dasharray': [4, 4],
        },
      },
      // The walk from the car to the crag open on its page (places.ts): a path on foot, dotted.
      {
        id: 'approach-casing',
        type: 'line',
        source: 'approach',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#fff', 'line-width': 6, 'line-opacity': 0.85 },
      },
      {
        id: 'approach-line',
        type: 'line',
        source: 'approach',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#f97316', 'line-width': 3.5, 'line-dasharray': [1.2, 1.4] },
      },
      // The itinerary open in the detail view.
      {
        id: 'selected-glow',
        type: 'line',
        source: 'selected',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#fff', 'line-width': 11, 'line-blur': 3, 'line-opacity': 0.9 },
      },
      {
        id: 'selected-line',
        type: 'line',
        source: 'selected',
        filter: ['!=', ['get', 'sketch'], true],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#ff6a3d', 'line-width': 4.5 },
      },
      // A line drawn in a few clicks (catalog.ts lineKind): dashed, as it gives the way and not the ground.
      {
        id: 'selected-sketch',
        type: 'line',
        source: 'selected',
        filter: ['==', ['get', 'sketch'], true],
        layout: { 'line-join': 'round', 'line-cap': 'butt' },
        paint: { 'line-color': '#ff6a3d', 'line-width': 4.5, 'line-dasharray': [2, 1.4] },
      },
      // Which way a GPS track went: small chevrons along it, pointing the way it was walked.
      {
        id: 'selected-arrows',
        type: 'symbol',
        source: 'selected',
        filter: ['all', ['!=', ['geometry-type'], 'Point'], ['==', ['get', 'track'], true]],
        layout: {
          'symbol-placement': 'line',
          'symbol-spacing': 90,
          'icon-image': 'line-arrow',
          'icon-rotation-alignment': 'map',
          'icon-pitch-alignment': 'viewport',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'icon-keep-upright': false,
        },
      },
      {
        id: 'selected-point',
        type: 'circle',
        source: 'selected',
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': 8,
          'circle-color': '#ff6a3d',
          'circle-stroke-color': '#fff',
          'circle-stroke-width': 3,
        },
      },

      // Car parks from OpenStreetMap, close in while planning (ways.ts shows them): quieter than the ones the
      // ways found start from.
      {
        id: 'plan-parkings',
        type: 'symbol',
        source: 'labels',
        'source-layer': 'poi',
        minzoom: 13,
        filter: ['==', ['get', 'class'], 'parking'],
        layout: {
          ...hidden,
          'icon-image': 'plan-parking',
          'icon-size': ['interpolate', ['linear'], ['zoom'], 13, 0.6, 16, 0.85],
          'text-field': ['step', ['zoom'], '', 14.5, nameField],
          'text-font': ['Noto Sans Regular'],
          'text-size': 10.5,
          'text-anchor': 'left',
          'text-offset': [0.9, 0],
          'text-optional': true,
          'text-max-width': 8,
        },
        paint: { ...halo, 'icon-opacity': 0.85, 'text-opacity': 0.85 },
      },
      // What a day out needs in the valley, from OpenStreetMap (Layers › Parkings, eau…). The tiles hold them from
      // zoom 14 only.
      {
        id: 'services',
        type: 'symbol',
        source: 'labels',
        'source-layer': 'poi',
        minzoom: 14,
        filter: [
          'any',
          ['in', ['get', 'class'], ['literal', Object.keys(SERVICES)]],
          ['==', ['get', 'subclass'], 'viewpoint'],
        ],
        layout: {
          ...hidden,
          'icon-image': [
            'concat',
            'service-',
            ['case', ['==', ['get', 'subclass'], 'viewpoint'], 'viewpoint', ['get', 'class']],
          ],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 14, 0.7, 16, 0.95],
          // Water and toilets are the ones hard to find: they win the space.
          'symbol-sort-key': ['match', ['get', 'class'], ['drinking_water', 'toilets'], 0, 'parking', 1, 2],
          'text-field': ['step', ['zoom'], '', 15, nameField],
          'text-font': ['Noto Sans Regular'],
          'text-size': 11,
          'text-anchor': 'left',
          'text-offset': [1, 0],
          'text-optional': true,
          'text-max-width': 9,
        },
        paint: halo,
      },
      // The ways Plan found for a trip (ways.ts), each in the colour of its card: the one hovered or open drawn
      // bold over a light casing, the others stepping back meanwhile.
      {
        id: 'plan-found-casing',
        type: 'line',
        source: 'plan-found',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': ['match', ['get', 'state'], ['open', 'hover'], '#fff', '#101218'],
          'line-width': ['match', ['get', 'state'], ['open', 'hover'], 10, 'first', 7, 6],
          'line-opacity': ['match', ['get', 'state'], 'faint', 0.2, ['open', 'hover'], 0.95, 0.5],
        },
      },
      {
        id: 'plan-found',
        type: 'line',
        source: 'plan-found',
        layout: {
          'line-join': 'round',
          'line-cap': 'round',
          'line-sort-key': ['match', ['get', 'state'], 'open', 3, 'hover', 2, 'first', 1, 0],
        },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['match', ['get', 'state'], ['open', 'hover'], 5.5, 'first', 4, 3.2],
          'line-opacity': ['match', ['get', 'state'], 'faint', 0.45, 1],
        },
      },
      // The itinerary being planned: solid along a path, dashed where it leaves them, and a thin line to the
      // pointer (where the next click would take it). Alpenglow where Versant drew it, a documented line in
      // the colour its card had.
      {
        id: 'route-ghost',
        type: 'line',
        source: 'route-ghost',
        paint: { 'line-color': '#fff', 'line-width': 2, 'line-opacity': 0.75, 'line-dasharray': [1.5, 2] },
      },
      // The other ways the planner found for a leg, under the one chosen: a click on one takes it.
      {
        id: 'route-ways-casing',
        type: 'line',
        source: 'route-ways',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#101218', 'line-width': ['case', ['get', 'hover'], 9, 6], 'line-opacity': 0.55 },
      },
      {
        id: 'route-ways',
        type: 'line',
        source: 'route-ways',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': ['case', ['get', 'hover'], 5, 3], 'line-opacity': 0.95 },
      },
      {
        id: 'route-casing',
        type: 'line',
        source: 'route',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#fff', 'line-width': 8 },
      },
      {
        id: 'route-line',
        type: 'line',
        source: 'route',
        filter: ['!', ['get', 'off']],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': ['coalesce', ['get', 'color'], '#ff6a3d'], 'line-width': 4.5 },
      },
      {
        id: 'route-off',
        type: 'line',
        source: 'route',
        filter: ['get', 'off'],
        layout: { 'line-join': 'round' },
        paint: {
          'line-color': ['coalesce', ['get', 'color'], '#ff6a3d'],
          'line-width': 4.5,
          'line-dasharray': [1.2, 1],
        },
      },
      // The project of the Saved tab (project.ts): its lines solid, the ways from one to the next dashed.
      {
        id: 'project-casing',
        type: 'line',
        source: 'project',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#fff', 'line-width': 7 },
      },
      {
        id: 'project-line',
        type: 'line',
        source: 'project',
        filter: ['!', ['get', 'link']],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': 4 },
      },
      {
        id: 'project-link',
        type: 'line',
        source: 'project',
        filter: ['get', 'link'],
        layout: { 'line-join': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': 4, 'line-dasharray': [1.2, 1] },
      },
      // A recording being cut (outings.ts): what is kept solid, what is left out thin and grey.
      {
        id: 'outing-off',
        type: 'line',
        source: 'outing',
        filter: ['get', 'off'],
        layout: { 'line-join': 'round' },
        paint: { 'line-color': '#64748b', 'line-width': 3, 'line-dasharray': [1.2, 1] },
      },
      {
        id: 'outing-casing',
        type: 'line',
        source: 'outing',
        filter: ['!', ['get', 'off']],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#fff', 'line-width': 7 },
      },
      {
        id: 'outing-line',
        type: 'line',
        source: 'outing',
        filter: ['!', ['get', 'off']],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': 4 },
      },

      // Fly: the thermal spots, over the wind colour and under its streaks, shown from the Parapente card's Thermals chip.
      {
        id: 'thermals',
        type: 'raster',
        source: 'thermals',
        layout: { visibility: 'none' },
        paint: { 'raster-opacity': 0.8 },
      },
      // A take-off is a wind rose (green where the wind suits it), a station a disc with its speed and a
      // pointer the way the wind goes. The icons are drawn on demand in fly.ts.
      // Gold rings over the wind map (windmap.ts adds the colour and the streaks under them at runtime): a slope to
      // launch from in the wind drawn there.
      {
        id: 'wind-field',
        type: 'symbol',
        source: 'wind-field',
        layout: {
          visibility: 'none',
          'icon-image': ['get', 'icon'],
          'icon-rotate': ['get', 'rot'],
          'icon-size': ['get', 'size'],
          'icon-rotation-alignment': 'map',
          'icon-pitch-alignment': 'viewport',
          'icon-allow-overlap': true,
        },
        paint: { 'icon-opacity': 0.92 },
      },
      // A ring around a take-off: does the hour shown suit it (feature state `v`, set in fly.ts).
      {
        id: 'fly-sites-halo',
        type: 'circle',
        source: 'fly-sites',
        minzoom: 8,
        layout: { visibility: 'none' },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 11, 12, 19],
          'circle-color': [
            'match',
            ['coalesce', ['feature-state', 'v'], ''],
            'good',
            '#22c55e',
            'ok',
            '#f59e0b',
            'bad',
            '#ef4444',
            'rgba(0,0,0,0)',
          ],
          'circle-opacity': 0.95,
        },
      },
      {
        id: 'fly-sites',
        type: 'symbol',
        source: 'fly-sites',
        minzoom: 8,
        layout: {
          visibility: 'none',
          'icon-image': ['get', 'icon'],
          'icon-allow-overlap': true,
          'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 0.5, 12, 0.85],
          'text-field': ['step', ['zoom'], '', 12, ['get', 'name']],
          'text-font': ['Noto Sans Regular'],
          'text-size': 11,
          'text-anchor': 'top',
          'text-offset': [0, 1.2],
          'text-optional': true,
          'text-max-width': 9,
        },
        paint: halo,
      },
      {
        id: 'wind-stations',
        type: 'symbol',
        source: 'wind-stations',
        layout: {
          visibility: 'none',
          'icon-image': ['get', 'icon'],
          'icon-rotate': ['get', 'rot'],
          'icon-rotation-alignment': 'map',
          'icon-pitch-alignment': 'viewport',
          'icon-allow-overlap': true,
          'icon-size': ['interpolate', ['linear'], ['zoom'], 7, 0.75, 11, 1],
          'text-field': ['get', 'label'],
          'text-font': ['Noto Sans Bold'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 7, 11, 11, 13],
          'text-allow-overlap': true,
        },
        // Dark figures on a light wind colour, white on a dark one (fly.ts picks).
        paint: { 'text-color': ['coalesce', ['get', 'ink'], '#fff'] },
      },
      // Snow depth at the stations (snow.ts): the depth, and its change over a day in blue when it grew.
      {
        id: 'snow-station-dots',
        type: 'circle',
        source: 'snow-stations',
        minzoom: 7,
        layout: hidden,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, 3.5, 12, 6],
          'circle-color': '#fff',
          'circle-stroke-color': '#0c4a6e',
          'circle-stroke-width': 1.5,
        },
      },
      {
        id: 'snow-station-labels',
        type: 'symbol',
        source: 'snow-stations',
        minzoom: 8,
        layout: {
          ...hidden,
          'text-field': [
            'format',
            ['get', 'd'],
            {},
            ['concat', ' ', ['get', 'c']],
            { 'font-scale': 0.85, 'text-color': ['case', ['get', 'up'], '#7dd3fc', '#fda4af'] },
          ],
          'text-font': ['Noto Sans Bold'],
          'text-size': 12,
          'text-anchor': 'left',
          'text-offset': [0.8, 0],
          'text-optional': true,
        },
        paint: halo,
      },
      {
        id: 'water-labels',
        type: 'symbol',
        source: 'labels',
        'source-layer': 'water_name',
        minzoom: 11,
        layout: { 'text-field': nameField, 'text-font': ['Noto Sans Italic'], 'text-size': 11 },
        paint: { ...halo, 'text-color': '#d7ebff' },
      },
      {
        id: 'peak-labels',
        type: 'symbol',
        source: 'labels',
        'source-layer': 'mountain_peak',
        minzoom: 11,
        filter: ['in', ['get', 'class'], ['literal', ['peak', 'volcano']]],
        layout: {
          'text-field': [
            'case',
            ['has', 'ele'],
            ['format', nameField, {}, '\n', {}, ['concat', eleText(), ` ${heightUnit()}`], { 'font-scale': 0.85 }],
            nameField,
          ],
          'text-font': ['Noto Sans Regular'],
          'text-size': 11.5,
          'text-anchor': 'bottom',
          'text-offset': [0, -0.4],
          'symbol-sort-key': ['get', 'rank'],
          'text-max-width': 9,
          'text-padding': 6, // fewer names, with air between them: the mountain stays the picture
        },
        paint: halo,
      },
      {
        id: 'pass-labels',
        type: 'symbol',
        source: 'labels',
        'source-layer': 'mountain_peak',
        minzoom: 12,
        filter: ['==', ['get', 'class'], 'saddle'],
        layout: {
          'text-field': ['case', ['has', 'ele'], ['concat', nameField, '\n', eleText()], nameField],
          'text-font': ['Noto Sans Italic'],
          'text-size': 10.5,
          'text-max-width': 8,
          'text-padding': 6,
        },
        paint: halo,
      },
      {
        id: 'peak-dots',
        type: 'circle',
        source: 'labels',
        'source-layer': 'mountain_peak',
        minzoom: 11,
        filter: ['in', ['get', 'class'], ['literal', ['peak', 'volcano']]],
        paint: {
          'circle-radius': 2.2,
          'circle-color': '#fff',
          'circle-stroke-color': 'rgba(12,18,28,0.7)',
          'circle-stroke-width': 1,
        },
      },
      {
        id: 'place-labels',
        type: 'symbol',
        source: 'labels',
        'source-layer': 'place',
        filter: ['in', ['get', 'class'], ['literal', ['city', 'town', 'village', 'hamlet']]],
        layout: {
          // Towns from afar, villages from zoom 11, hamlets only close in: a valley seen whole is not a list of names.
          'text-field': [
            'step',
            ['zoom'],
            ['match', ['get', 'class'], ['city', 'town'], nameField, ''],
            11,
            ['match', ['get', 'class'], 'hamlet', '', nameField],
            13,
            nameField,
          ],
          'text-font': ['Noto Sans Bold'],
          'text-size': ['match', ['get', 'class'], 'city', 15, 'town', 13.5, 12],
          'symbol-sort-key': ['get', 'rank'],
        },
        paint: halo,
      },
    ],
    terrain: { source: 'dem', exaggeration: 1 }, // true heights: exaggeration is what makes 3D maps look fake
    sky: SKY.summer,
  };
}

/** Draws the image a layer asks for by name, the first time the map needs it. Null: not one of its own. */
type ImageMaker = (id: string) => ImageData | null;
// MapLibre takes one resolver for the whole map; each feature that draws its own icons adds its maker here.
const imageMakers: ImageMaker[] = [];
export const drawImages = (make: ImageMaker): void => void imageMakers.push(make);

// The summit mark of the topographic map: a small dark triangle, drawn at twice its size for sharp screens.
drawImages((id) => {
  if (id !== 'topo-peak') return null;
  const g = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!g) return null;
  g.canvas.width = g.canvas.height = 18;
  g.fillStyle = '#2a2420';
  g.strokeStyle = 'rgba(255, 255, 255, 0.85)';
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(9, 3);
  g.lineTo(15.5, 14.5);
  g.lineTo(2.5, 14.5);
  g.closePath();
  g.stroke();
  g.fill();
  return g.getImageData(0, 0, 18, 18);
});

// The way a GPS track went (selected-arrows): a white chevron pointing right, which MapLibre turns along the
// line, with a dark edge so it reads on snow as on the orange line.
drawImages((id) => {
  const g = id === 'line-arrow' ? document.createElement('canvas').getContext('2d') : null;
  if (!g) return null;
  g.canvas.width = g.canvas.height = 40;
  Object.assign(g, { lineCap: 'round', lineJoin: 'round' });
  const chevron = new Path2D('M14 8l13 12-13 12');
  Object.assign(g, { strokeStyle: 'rgba(80, 30, 10, 0.75)', lineWidth: 10 });
  g.stroke(chevron);
  Object.assign(g, { strokeStyle: '#fff', lineWidth: 5 });
  g.stroke(chevron);
  return g.getImageData(0, 0, 40, 40);
});

// The car parks of OpenStreetMap that Plan shows close in (plan-parkings): a P on road-sign blue.
drawImages((id) => {
  const g = id === 'plan-parking' ? document.createElement('canvas').getContext('2d') : null;
  if (!g) return null;
  g.canvas.width = g.canvas.height = 36;
  g.fillStyle = '#fff';
  g.beginPath();
  g.roundRect(1, 1, 34, 34, 9);
  g.fill();
  Object.assign(g, { fillStyle: '#2f6fdf' });
  g.beginPath();
  g.roundRect(4, 4, 28, 28, 7);
  g.fill();
  Object.assign(g, {
    fillStyle: '#fff',
    font: '700 21px system-ui, sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
  });
  g.fillText('P', 18, 19.5);
  return g.getImageData(0, 0, 36, 36);
});

// The services' marks: a pictogram on its colour, edged white.
drawImages((id) => {
  const kind = id.startsWith('service-') ? id.slice('service-'.length) : '';
  const [colour, ...paths] = kind === 'viewpoint' ? VIEWPOINT : (SERVICES[kind] ?? []);
  const g = colour ? document.createElement('canvas').getContext('2d') : null;
  if (!g || !colour) return null;
  g.canvas.width = g.canvas.height = 36;
  for (const [inset, fill] of [
    [1, '#fff'],
    [4, colour],
  ] as const) {
    g.fillStyle = fill;
    g.beginPath();
    g.roundRect(inset, inset, 36 - 2 * inset, 36 - 2 * inset, 10 - inset);
    g.fill();
  }
  g.translate(5, 5);
  g.scale(26 / 24, 26 / 24);
  Object.assign(g, { strokeStyle: '#fff', lineWidth: 2.2, lineCap: 'round', lineJoin: 'round' });
  for (const d of paths) g.stroke(new Path2D(d));
  return g.getImageData(0, 0, 36, 36);
});

/** A map icon of white strokes, from SVG paths in a 24 grid. */
export function pictogram(paths: readonly string[]): ImageData | null {
  const S = 28;
  const g = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!g) return null;
  g.canvas.width = g.canvas.height = S;
  g.scale(S / 24, S / 24);
  Object.assign(g, { strokeStyle: '#fff', lineWidth: 2.4, lineCap: 'round', lineJoin: 'round' });
  for (const d of paths) g.stroke(new Path2D(d));
  return g.getImageData(0, 0, S, S);
}

/** The map with every source and layer. `showcase`: a picture that moves by itself (the /about/ page's films are filmed on it), which
 *  takes no touch, keeps no address and has no controls but its credits. `embed`: in a frame on another site's page
 *  (embed-page.ts), whose scroll and address it leaves alone. */
export function createMap(
  container: string | HTMLElement,
  view: MapView,
  { showcase = false, embed = false }: { showcase?: boolean; embed?: boolean } = {},
): MapLibreMap {
  const map = new maplibregl.Map({
    container,
    style: style(),
    center: view.center,
    zoom: view.zoom,
    bearing: view.bearing,
    pitch: 66,
    maxPitch: 85,
    hash: !showcase && !embed,
    cooperativeGestures: embed,
    interactive: !showcase,
    attributionControl: { compact: true },
    // MapLibre's own buttons and tooltips.
    locale: {
      'AttributionControl.ToggleAttribution': 'Afficher ou masquer les crédits',
      'CooperativeGesturesHandler.WindowsHelpText': 'Ctrl + molette pour zoomer sur la carte',
      'CooperativeGesturesHandler.MacHelpText': '⌘ + molette pour zoomer sur la carte',
      'CooperativeGesturesHandler.MobileHelpText': 'Deux doigts pour déplacer la carte',
      'GeolocateControl.FindMyLocation': 'Me localiser',
      'GeolocateControl.LocationNotAvailable': 'Position indisponible',
      'NavigationControl.ResetBearing': 'Fais glisser pour tourner la carte, clique pour remettre le nord en haut',
      'NavigationControl.ZoomIn': 'Zoomer',
      'NavigationControl.ZoomOut': 'Dézoomer',
      'Map.Title': 'Carte',
      'Marker.Title': 'Repère sur la carte',
      'Popup.Close': 'Fermer',
    },
    fadeDuration: 0,
    maxZoom: 17.6, // past this the photos have no more detail to give: zooming further only shows blur
    // The screen's own density up to five million pixels, a 13-inch laptop's window, then down to 1.5×, which keeps
    // a large Retina window fluid. At 1.5× everywhere, a phone drew half its pixels each way and the photo came out
    // soft (December 2026: 64% more edge at 2× in a laptop's window, for the same median frame). A phone turning
    // the showcase for minutes keeps its battery with less.
    pixelRatio: Math.min(
      window.devicePixelRatio || 1,
      showcase && window.innerWidth < 760
        ? 1.25
        : Math.max(1.5, Math.sqrt(5.2e6 / (window.innerWidth * window.innerHeight))),
    ),
    // Inside the iPhone app, the tiles it keeps for offline areas are asked through it.
    transformRequest: (url) => ({ url: viaApp(url) }),
  });
  // A tile with no data answers 404 (IGN over Italy, say) and the layer below shows: expected, not an error.
  map.on('error', (e) => {
    if ((e.error as { status?: number }).status !== 404) console.error(e.error);
  });
  if (!showcase) map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
  if (!showcase && !embed) {
    // Fifteen seconds for a first position: a phone indoors may never get one, and the button only pulsed.
    const locate = new maplibregl.GeolocateControl({
      positionOptions: { enableHighAccuracy: true, timeout: 15000 },
      trackUserLocation: true,
    });
    map.addControl(locate, 'top-right');
    // MapLibre greys the button out without a word when the browser refuses (often a link opened inside a
    // messaging app): say so, on the refusal and on a tap on the dead button (style.css lets the tap through).
    const blocked =
      'La localisation est bloquée pour ce site\u00a0: autorise-la dans les réglages de ton navigateur puis recharge la page, ou ouvre le lien dans Safari ou Chrome.';
    locate.on('error', (e) =>
      toast(
        e.code === 1
          ? blocked
          : 'Ta position n’est pas disponible pour l’instant\u00a0: vérifie que la localisation est activée.',
      ),
    );
    map.getContainer().addEventListener('click', (e) => {
      const group = e.target instanceof Element ? e.target.closest('.maplibregl-ctrl-group') : null;
      if (group?.querySelector('.maplibregl-ctrl-geolocate:disabled')) toast(blocked);
    });
    map.addControl(new maplibregl.ScaleControl({ unit: units() }), 'bottom-right');
    // The scale is where one looks for the units, so a click on it switches them, as the guide's setting does.
    const scale = map.getContainer().querySelector<HTMLElement>('.maplibregl-ctrl-scale');
    const other = units() === 'metric' ? 'imperial' : 'metric';
    if (scale) {
      scale.setAttribute('role', 'button');
      scale.tabIndex = 0;
      scale.title = other === 'imperial' ? 'Passer en pieds et miles' : 'Passer en mètres et kilomètres';
      scale.addEventListener('click', () => chooseUnits(other));
      scale.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') chooseUnits(other);
      });
    }
  }
  map.setMissingStyleImageResolver((id) => {
    for (const make of imageMakers) {
      const image = make(id);
      if (image) return void map.addImage(id, image, { pixelRatio: 2 }); // drawn at twice the size
    }
  });
  return map;
}

export function setVisible(map: MapLibreMap, ids: readonly string[], on: boolean): void {
  for (const id of ids) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
}

let lastTip: Popup | null = null;
/** A tap's card as the only one on the map: two tools that answer the same tap (the danger on a slope, the wildlife
 *  zone it lies in) would otherwise stack their cards. Call it before `addTo`. */
export function soleTip(tip: Popup): Popup {
  if (lastTip !== tip) lastTip?.remove();
  lastTip = tip;
  return tip;
}
