// One leg of a planned itinerary, drawn the way its discipline moves: along paths (BRouter, OpenStreetMap),
// across open terrain (pathfind.ts, in the worker), or straight.
import { haversine, lineParts } from './geo.ts';
import type { Discipline, LngLat } from './geo.ts';
import { routeBetween } from './sites/brouter.ts';
import { api } from './sites/versant.ts';
import { findTerrainPath } from './terrain.ts';
import { crossesTerrain, MAX_TERRAIN_LEG } from './pathfind.ts';
import type { MapDocCollection } from './types.ts';
import { distance } from './units.ts';

/** How a leg is drawn: along paths, across open terrain, or exactly where the person clicks. */
export type Mode = 'trail' | 'terrain' | 'straight';

export interface DisciplineInfo {
  label: string;
  color: string;
  /** The modes it offers, the default first. */
  modes: readonly Mode[];
  /** The Camptocamp activities whose itineraries Plan lists, and a line across terrain is drawn towards. */
  known: string;
  /** The person chooses how steep the terrain may be (snow: avalanche terrain). */
  limit?: boolean;
}

/** A stretch of a leg's coords, as the indices of its first and last points. */
export type Stretch = [first: number, last: number];

/** One leg of a planned itinerary. `off`: the stretches that follow no mapped path (drawn dashed).
 *  `note`: what to tell the person, if anything. */
export interface Leg {
  coords: LngLat[];
  off: Stretch[];
  note?: string;
}

export interface LegOptions {
  discipline: Discipline;
  mode: Mode;
  /** Degrees: the steepest terrain a line across it may take. */
  limit?: number;
  /** On foot along paths: the hardest path allowed, 1 to 6 on the Swiss hiking scale (T1 to T6). */
  sac?: number;
}

export const DISCIPLINES: Record<Discipline, DisciplineInfo> = {
  hike: {
    label: 'Randonnée',
    color: '#f0772a',
    modes: ['trail', 'terrain', 'straight'],
    known: 'hiking,mountain_climbing',
  },
  run: { label: 'Trail', color: '#eab308', modes: ['trail', 'terrain', 'straight'], known: 'hiking' },
  mtb: { label: 'VTT', color: '#1f9d55', modes: ['trail', 'straight'], known: 'mountain_biking' },
  skitour: {
    label: 'Ski de rando',
    color: '#2f6fec',
    modes: ['terrain', 'trail', 'straight'],
    known: 'skitouring',
    limit: true,
  },
  snowshoe: {
    label: 'Raquettes',
    color: '#8b5cf6',
    modes: ['terrain', 'trail', 'straight'],
    known: 'snowshoeing,skitouring',
    limit: true,
  },
};

export const MODES: Record<Mode, { label: string; hint: (discipline: Discipline) => string }> = {
  trail: {
    label: 'Sentiers',
    hint: () =>
      'Suit les sentiers et les chemins. Là où ton point est loin de tout sentier, la ligne traverse le terrain pour le rejoindre (en pointillés).',
  },
  terrain: {
    label: 'Terrain',
    hint: (d) =>
      DISCIPLINES[d].limit
        ? 'Cherche la ligne à travers le terrain\u00a0: une trace en pente douce, à l’écart des pentes au-dessus de ta limite, le long des itinéraires connus là où il y en a.'
        : 'Cherche une ligne praticable à pied à travers le terrain, le long des itinéraires connus là où il y en a.',
  },
  straight: {
    label: 'Ligne droite',
    hint: () => 'Trace exactement là où tu cliques, sans tenir compte des sentiers. Choisis Sentiers pour les suivre.',
  },
};

// Itineraries of the discipline around the leg, the ones a line across the terrain follows first. Routes'
// own lines only: theirs are CC BY-SA / ODbL, while the outing track a route without one borrows is
// no-derivatives.
async function knownLines(a: LngLat, b: LngLat, discipline: Discipline): Promise<LngLat[][]> {
  const act = DISCIPLINES[discipline].known;
  const pad = 0.03;
  const bbox = [
    Math.min(a[0], b[0]) - pad,
    Math.min(a[1], b[1]) - pad,
    Math.max(a[0], b[0]) + pad,
    Math.max(a[1], b[1]) + pad,
  ];
  // An API that does not answer rejects: the caller then finds the line without known itineraries.
  const found = await api<MapDocCollection>(
    '/api/map',
    { bbox: bbox.map((v) => v.toFixed(4)).join(','), z: 13, kind: 'route', act },
    AbortSignal.timeout(8000),
  );
  return found.features.flatMap((f) => (f.properties.own ? lineParts(f.geometry) : []));
}

const straight = (a: LngLat, b: LngLat, note?: string): Leg => ({ coords: [a, b], off: [[0, 1]], note });

async function acrossTerrain(
  a: LngLat,
  b: LngLat,
  { discipline, limit }: Pick<LegOptions, 'discipline' | 'limit'>,
): Promise<LngLat[] | null> {
  if (!crossesTerrain(discipline) || haversine(a, b) > MAX_TERRAIN_LEG) return null;
  const lines = await knownLines(a, b, discipline).catch((): LngLat[][] => []);
  return findTerrainPath({ from: a, to: b, model: discipline, limit, lines }).catch(() => null);
}

// `alt`: which of the router's ways (0 its best). Null when it finds none.
async function alongTrails(a: LngLat, b: LngLat, { discipline, limit, sac }: LegOptions, alt = 0): Promise<Leg | null> {
  const trail = await routeBetween(a, b, discipline, sac, alt).catch(() => null);
  const start = trail?.[0];
  const end = trail?.at(-1);
  if (!trail || !start || !end || trail.length < 2) return null;
  // The trail starts and ends on the nearest path: reach each clicked point across the terrain when
  // it is further than a few steps away.
  const join = async (from: LngLat, to: LngLat): Promise<LngLat[] | null> =>
    haversine(from, to) < 30 ? null : ((await acrossTerrain(from, to, { discipline, limit })) ?? [from, to]);
  const head = await join(a, start);
  const tail = await join(end, b);
  const coords = [...(head ?? [a]), ...trail.slice(head ? 1 : 0), ...(tail ? tail.slice(1) : [b])];
  const off: Stretch[] = [];
  if (head) off.push([0, head.length - 1]);
  if (tail) off.push([coords.length - tail.length, coords.length - 1]);
  return { coords, off };
}

/** Other ways between the same two points than the one `routeLeg` draws, all along paths: the router's
 *  next ways for a leg along trails, its ways along paths for one across the terrain. Each costs the
 *  router a request. */
export async function otherWays(a: LngLat, b: LngLat, how: LegOptions): Promise<Leg[]> {
  const alts = { trail: [1, 2, 3], terrain: [0, 1, 2], straight: [] }[how.mode];
  const found = await Promise.all(alts.map((alt) => alongTrails(a, b, how, alt)));
  return found.filter((leg) => leg !== null);
}

export async function routeLeg(a: LngLat, b: LngLat, how: LegOptions): Promise<Leg> {
  const { discipline, mode, limit } = how;
  if (mode === 'straight') return straight(a, b);
  let note: string | undefined;
  if (mode === 'trail') {
    const trail = await alongTrails(a, b, how);
    if (trail) return trail;
    if (!crossesTerrain(discipline))
      return straight(a, b, 'Aucun chemin roulable entre ces points\u00a0: ligne droite.');
    note = 'Aucun sentier entre ces points\u00a0: une ligne à travers le terrain à la place.';
  }
  const path = await acrossTerrain(a, b, { discipline, limit });
  if (path) return { coords: path, off: [[0, path.length - 1]], note };
  return straight(
    a,
    b,
    haversine(a, b) > MAX_TERRAIN_LEG
      ? `Ces points sont à plus de ${distance(MAX_TERRAIN_LEG)} l’un de l’autre\u00a0: ligne droite. Ajoute un point entre les deux.`
      : 'Aucun passage trouvé à travers ce terrain\u00a0: ligne droite.',
  );
}
