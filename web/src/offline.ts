// What an offline area keeps in this browser, and what the kept area answers with no network: the rules shared by
// the Saved tab's offline areas (offline-areas.ts) and the service worker (sw.ts).
//
// The same choices as the iPhone app (ios/Versant/Offline/Tiles.swift and Offline.swift), site by site:
// - kept: Mapterhorn's terrain, IGN's and swisstopo's aerial photos (open data) and OpenFreeMap's names and paths.
//   OpenFreeMap asks for at most 3,000 tiles and 50 MB a download, 4 requests at a time; swisstopo for at most 1,200
//   requests a minute. The browser sends its own User-Agent, which a page cannot change.
// - not kept: Esri's satellite pictures and OpenTopoMap forbid it; basemap.at, the national maps, the trails and
//   pistes are left to the network as on the phone. With no network they are blank and the kept layers show.
import { EARTH_CIRCUMFERENCE, haversine, lngLatToTile, rad } from './geo.ts';
import { FRANCE, IGN_ORTHO, SWISSIMAGE, SWITZERLAND } from './sites/aerial.ts';
import type { Bounds } from './sites/aerial.ts';
import { DEM_URL } from './sites/mapterhorn.ts';
import { KEPT } from './sites/phone.ts';
import { featureId } from './ui.ts';

export interface Tile {
  z: number;
  x: number;
  y: number;
}

// The browser's caches an area fills (Cache Storage): its tiles, its itineraries and the pages opened.
export const TILES = 'offline-tiles';
export const AREAS = 'offline-areas';
export const PAGES = 'offline-pages';

/** Where an area's itineraries are kept: its box is in the address, for the service worker to read back. */
export const areaKey = (id: string, [w, s, e, n]: Bounds): string => `/offline/area/${id}?bbox=${w},${s},${e},${n}`;

/** The box an address carries in its `bbox` parameter, as the API takes it: west,south,east,north. */
export function bboxIn(address: string): Bounds | null {
  const b = (new URL(address, 'https://x').searchParams.get('bbox') ?? '').split(',').map(Number);
  const [w = NaN, s = NaN, e = NaN, n = NaN] = b;
  return b.length === 4 && b.every(Number.isFinite) ? [w, s, e, n] : null;
}

/** What a kept tile is, for its size and how fast its site may be asked. */
export type Layer = 'terrain' | 'photo' | 'names' | 'glyphs';

export interface KeptTile {
  url: string;
  layer: Layer;
}

/** The names' TileJSON: it points at this week's folder of tiles, so it is asked fresh when there is network. */
export const NAMES_TILEJSON = 'https://tiles.openfreemap.org/planet';
const ANY_WEEK = 'https://tiles.openfreemap.org/planet/any/{z}/{x}/{y}.pbf';
// The map's three fonts (`text-font` in map.ts), over Latin, its accents, Greek and punctuation.
const GLYPHS = ['Noto%20Sans%20Regular', 'Noto%20Sans%20Bold', 'Noto%20Sans%20Italic'].flatMap((font) =>
  [0, 256, 512, 768, 7936, 8192, 8448].map((r) => `https://tiles.openfreemap.org/fonts/${font}/${r}-${r + 255}.pbf`),
);

/** Terrain over an area at this zoom: a pixel is about 13 m in the Alps, enough for the 3D map and its contours. */
const DETAIL_ZOOM = 12;
/** The wide view from anywhere in the area: which ridge hides which summit, 40 km around. */
const WIDE_ZOOM = 10;
const SIGHT = 40_000;
/** The most terrain one area may ask for: about 150 km across at the detail zoom, as on the phone. */
export const MAX_TERRAIN = 600;
/** The deepest photo zoom: about 1.6 m a pixel in the Alps. */
export const PHOTO_MAX_ZOOM = 16;

// Measured on the Mont Blanc massif, December 2026: a 512 px terrain tile, a 256 px photo, a names tile, a font range.
const BYTES: Record<Layer, number> = { terrain: 180e3, photo: 25e3, names: 40e3, glyphs: 60e3 };

/** True for a site whose tiles an area may keep. */
export const keepable = (url: string): boolean => url.startsWith('https://') && KEPT.has(new URL(url).host);

/** Where a tile is kept. The names are rebuilt every week in a new folder: a tile kept from an older week still
 *  serves, so the week is left out. */
export const keyOf = (url: string): string =>
  url.replace(/^https:\/\/tiles\.openfreemap\.org\/planet\/[^/]+\//, 'https://tiles.openfreemap.org/planet/any/');

const fill = (template: string, { z, x, y }: Tile): string =>
  template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));

export function tilesOver([west, south, east, north]: Bounds, z: number): Tile[] {
  const a = lngLatToTile(west, north, z);
  const b = lngLatToTile(east, south, z);
  const last = 2 ** z - 1;
  const tiles: Tile[] = [];
  for (let x = Math.max(0, a.x); x <= Math.min(last, b.x); x++)
    for (let y = Math.max(0, a.y); y <= Math.min(last, b.y); y++) tiles.push({ z, x, y });
  return tiles;
}

export function grown([west, south, east, north]: Bounds, metres: number): Bounds {
  const dLat = metres / 111_195;
  const dLon = dLat / Math.cos(rad((south + north) / 2));
  return [west - dLon, south - dLat, east + dLon, north + dLat];
}

/** The part of `a` inside `b`, null when they do not meet. */
export function clipped(a: Bounds, b: Bounds): Bounds | null {
  const c: Bounds = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
  return c[0] < c[2] && c[1] < c[3] ? c : null;
}

/** The tiles of every zoom from `min` to `max`, stopping before the first zoom that would take their number past
 *  `budget`: a larger area keeps a coarser picture instead of none. */
export function pyramid(area: Bounds, min: number, max: number, budget: number): Tile[] {
  const tiles: Tile[] = [];
  for (let z = min; z <= max; z++) {
    const level = tilesOver(area, z);
    if (tiles.length + level.length > budget) break;
    tiles.push(...level);
  }
  return tiles;
}

/** The terrain that makes an area usable with no network: detail inside it, and the wide view from anywhere in it. */
export const terrainCount = (area: Bounds): number =>
  tilesOver(area, DETAIL_ZOOM).length + tilesOver(grown(area, SIGHT), WIDE_ZOOM).length;

/** Every tile an area keeps. Terrain: every zoom over it, so the map has its ground from far out. Photos: IGN's
 *  and swisstopo's over their country, down to `photoZoom`, coarser for a larger area, 8,000 tiles a country at most.
 *  Names: down to zoom 14, 1,500 tiles at most, inside OpenFreeMap's 3,000 tiles and 50 MB. `names`: the names'
 *  tile address of this week, from their TileJSON. */
export function areaTiles(area: Bounds, names = ANY_WEEK, photoZoom = PHOTO_MAX_ZOOM): KeptTile[] {
  const as = (layer: Layer, template: string, tiles: Tile[]): KeptTile[] =>
    tiles.map((t) => ({ url: fill(template, t), layer }));
  const terrain = new Map<string, Tile>();
  for (const t of [
    ...tilesOver(area, DETAIL_ZOOM),
    ...tilesOver(grown(area, SIGHT), WIDE_ZOOM),
    ...pyramid(area, 6, 11, Infinity),
  ])
    terrain.set(`${t.z}/${t.x}/${t.y}`, t);
  const all = as('terrain', DEM_URL, [...terrain.values()]);
  for (const [photo, country] of [
    [IGN_ORTHO, FRANCE],
    [SWISSIMAGE, SWITZERLAND],
  ] as const) {
    const part = clipped(area, country);
    // The map never asks IGN's photos under their minimum zoom (sites/aerial.ts).
    if (part) all.push(...as('photo', photo.tiles, pyramid(part, Math.max(8, photo.minzoom ?? 0), photoZoom, 8000)));
  }
  all.push(...as('names', names, pyramid(area, 6, 14, 1500)));
  return [...all, ...GLYPHS.map((url): KeptTile => ({ url, layer: 'glyphs' }))];
}

/** Bytes an area's tiles should take, from a typical tile of each layer. */
export const estimate = (tiles: readonly KeptTile[]): number => tiles.reduce((sum, t) => sum + BYTES[t.layer], 0);

/** What the map's camera is looking at, as MapLibre's hash writes it. */
export interface Camera {
  zoom: number;
  lat: number;
  lon: number;
  pitch: number;
}

/** The ground worth keeping for what a screen `width` × `height` pixels shows: a square around the middle of the
 *  map, as wide as the screen's longer side seen from above, stretched as the map tilts towards the horizon. The
 *  same reading as the iPhone app's (MapView.ground in VersantKit). */
export function groundOf({ zoom, lat, lon, pitch }: Camera, width: number, height: number): Bounds {
  const metresPerPx = (EARTH_CIRCUMFERENCE / 512) * Math.cos(rad(lat)) * 2 ** -zoom;
  const side = (Math.max(width, height) * metresPerPx) / Math.cos(rad(Math.min(pitch, 70)));
  return grown([lon, lat, lon, lat], side / 2);
}

/** Kilometres across an area, east to west through its middle. */
export const kmAcross = ([west, south, east, north]: Bounds): number =>
  ((east - west) * 111.195 * Math.cos(rad((south + north) / 2))) | 0;

// ---- The itineraries an area keeps, answered with no network ----

type Json = Record<string, unknown>;

/** One itinerary of an area, as `/api/area` gives it (store::area_routes). */
export interface PackRoute {
  card: Json;
  box?: number[];
  line?: Json | null;
  rank?: number;
  ratings?: Record<string, string | null>;
  summary?: string | null;
  own?: boolean;
  line_from?: Json;
}

/** What `/api/area` gives for an area: its itineraries and its places to sleep. */
export interface AreaPack {
  routes: PackRoute[];
  stays: { features: Json[] };
}

/** The area's best known name: the massif most of its itineraries are filed under. */
export function areaName(pack: AreaPack): string | null {
  const count = new Map<string, number>();
  for (const { card } of pack.routes) {
    const first = Array.isArray(card.areas) ? card.areas[0] : null;
    if (typeof first === 'string') count.set(first, (count.get(first) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

// Climbing and alpine grades as Camptocamp writes them, easiest first (ROCK and ALPINE in server/src/store.rs).
const ROCK =
  '2 3a 3b 3c 4a 4b 4c 5a 5a+ 5b 5b+ 5c 5c+ 6a 6a+ 6b 6b+ 6c 6c+ 7a 7a+ 7b 7b+ 7c 7c+ 8a 8a+ 8b 8b+ 8c 8c+ 9a 9a+ 9b 9b+ 9c'.split(
    ' ',
  );
const ALPINE = 'F F+ PD- PD PD+ AD- AD AD+ D- D D+ TD- TD TD+ ED- ED ED+ ED4 ED5 ED6 ED7'.split(' ');

/** Accents and case left out, as the server's search reads names. */
const folded = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const overlaps = (a: Bounds, b: Bounds): boolean => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);

function boxOf(r: PackRoute): Bounds {
  const [w, s, e, n] = r.box ?? [];
  if (w !== undefined && s !== undefined && e !== undefined && n !== undefined) return [w, s, e, n];
  const lon = num(r.card.lon) ?? 0;
  const lat = num(r.card.lat) ?? 0;
  return [lon, lat, lon, lat];
}

/** The server's filters (`Filters` in server/src/api.rs and its SQL): a route without the value does not match a
 *  filter that is set. Outings are not kept. */
function matches(r: PackRoute, q: URLSearchParams, bbox: Bounds | null): boolean {
  const text = (k: string): string | null => q.get(k) || null;
  const set = (k: string): Set<string> | null => {
    const v = text(k);
    return v ? new Set(v.split(',')) : null;
  };
  const within = (v: number | null, lo: string | null, hi: string | null): boolean =>
    (lo === null && hi === null) || (v !== null && v >= Number(lo ?? -Infinity) && v <= Number(hi ?? Infinity));
  const atMost = (key: string, max: string | null, scale?: string[]): boolean => {
    if (!max) return true;
    const grade = r.ratings?.[key];
    if (!grade) return false;
    if (!scale) return grade <= max;
    const a = scale.indexOf(grade);
    const b = scale.indexOf(max);
    return a >= 0 && b >= 0 && a <= b;
  };
  const meets = (wanted: Set<string> | null, has: string[]): boolean => !wanted || has.some((v) => wanted.has(v));
  const { card } = r;
  const line = text('line');
  return (
    (!bbox || overlaps(boxOf(r), bbox)) &&
    meets(set('act'), list(card.activities)) &&
    within(num(card.height_diff_up), text('dmin'), text('dmax')) &&
    within(num(card.elevation_max), text('emin'), text('emax')) &&
    meets(set('asp'), list(card.orientations)) &&
    atMost('ski_rating', text('ski_max')) &&
    atMost('hiking_rating', text('hike_max')) &&
    atMost('rock_free_rating', text('rock_max'), ROCK) &&
    atMost('global_rating', text('alp_max'), ALPINE) &&
    meets(set('src'), [String(card.source)]) &&
    (line === null || (line === 'true') === (card.has_line === true))
  );
}

/** The route as `/api/map` draws it: a point zoomed out, its line closer in, with the server's feature id. */
function feature(r: PackRoute, lines: boolean): Json {
  const { card } = r;
  const point = { type: 'Point', coordinates: [num(card.lon) ?? 0, num(card.lat) ?? 0] };
  const geometry = lines && r.line ? r.line : point;
  const field = (k: string): unknown => card[k] ?? null;
  return {
    type: 'Feature',
    id: featureId({ source: String(card.source), kind: 'route', id: num(card.id) ?? 0 }),
    geometry,
    properties: {
      source: field('source'),
      kind: field('kind'),
      id: field('id'),
      title: field('title'),
      activity: list(card.activities)[0] ?? null,
      grade: field('grade'),
      date: field('date'),
      condition: field('condition'),
      rank: r.rank ?? 0,
      line: geometry !== point,
      own: r.own ?? false,
      up: field('height_diff_up'),
      top: field('elevation_max'),
      asp: list(card.orientations).join(' '),
      author: field('author'),
    },
  };
}

/** A kept area: its box and what `/api/area` gave for it. */
export interface KeptPack {
  bounds: Bounds;
  pack: AreaPack;
}

/** What the API would answer to `/api/map`, `/api/search`, `/api/stays` or `/api/doc/<source>/<kind>/<id>`, from
 *  the kept areas, worked out as the server works it out (as the iPhone app's OfflineCatalog does). Null for any
 *  other call, for a box outside every area and for a page no area holds: the page then says there is no network
 *  instead of showing an empty map as if there were nothing there. */
export function offlineAnswer(path: string, q: URLSearchParams, packs: readonly KeptPack[]): unknown {
  const bbox = bboxIn(`/?${q}`);
  if (bbox && !packs.some((p) => overlaps(p.bounds, bbox))) return null;
  const seen = new Set<string>();
  const routes = packs
    .flatMap((p) => p.pack.routes)
    .filter((r) => {
      const ref = `${String(r.card.source)}/${String(r.card.kind)}/${String(r.card.id)}`;
      return !seen.has(ref) && !!seen.add(ref);
    });
  if (path === '/api/map') {
    const lines = Number(q.get('z') ?? 12) >= 10;
    const found = (q.get('kind') ?? 'route,outing').split(',').includes('route')
      ? routes.filter((r) => matches(r, q, bbox))
      : [];
    const order = (r: PackRoute): number => (r.line ? 1e6 : 0) + (r.rank ?? 0);
    found.sort((x, y) => order(y) - order(x));
    return {
      type: 'FeatureCollection',
      features: found.slice(0, lines ? 1500 : 4000).map((r) => feature(r, lines)),
    };
  }
  if (path === '/api/search') {
    if (!(q.get('kind') ?? 'route,outing').split(',').includes('route')) return [];
    const phrase = folded(q.get('q') ?? '');
    const words = phrase.split(' ').filter(Boolean);
    const text = (r: PackRoute): string => folded([r.card.title, ...list(r.card.areas)].join(' '));
    const [w = 0, s = 0, e = 0, n = 0] = bbox ?? [];
    // Nearer the middle of the box ranks higher, as on the server.
    const score = (r: PackRoute): number => {
      const rank = r.rank ?? 0;
      const at: [number, number] = [num(r.card.lon) ?? 0, num(r.card.lat) ?? 0];
      const near = bbox ? 1.5 / (1 + haversine(at, [(w + e) / 2, (s + n) / 2]) / 25_000) : 0;
      return (words.length ? (text(r).includes(phrase) ? 1.5 : 0) + rank * 0.15 : rank) + near;
    };
    const limit = Math.min(Math.max(Number(q.get('limit')) || 40, 1), 100);
    return routes
      .filter((r) => matches(r, q, words.length ? null : bbox) && words.every((word) => text(r).includes(word)))
      .map((r) => ({ r, score: score(r) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({ r }) => r.card);
  }
  if (path === '/api/stays') {
    const stays = new Map<unknown, Json>();
    for (const p of packs) for (const f of p.pack.stays.features) stays.set(f.id, f);
    const inside = (f: Json): boolean => {
      const [lon = NaN, lat = NaN] = ((f.geometry as Json | undefined)?.coordinates as number[] | undefined) ?? [];
      return !bbox || (lon >= bbox[0] && lon <= bbox[2] && lat >= bbox[1] && lat <= bbox[3]);
    };
    return { type: 'FeatureCollection', features: [...stays.values()].filter(inside) };
  }
  const doc = /^\/api\/doc\/([^/]+)\/([^/]+)\/(\d+)$/.exec(path);
  const r =
    doc && routes.find((r) => r.card.source === doc[1] && r.card.kind === doc[2] && r.card.id === Number(doc[3]));
  if (!r) return null;
  // What Camptocamp sends live (the description, photos, latest outings) needs the network; a page opened with
  // network is kept whole by the service worker.
  return {
    ...r.card,
    line: r.line ?? null,
    ratings: r.ratings ?? {},
    summary: r.summary ?? null,
    ...(r.own === false && r.line_from && { line_from: r.line_from }),
  };
}
