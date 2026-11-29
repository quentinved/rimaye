// Crags: Camptocamp puts every route of a crag (and every line from a summit) on the same point, where 90 dots
// would read as one among many. These rules fold the routes of a spot into one marker that says how many there
// are and how hard.
import { difficulty } from './difficulty.ts';
import type { LngLat } from './geo.ts';
import type { MapCragFeature, MapDocFeature, MapDocProperties } from './types.ts';

const CLIMBING = new Set(['rock_climbing', 'mountain_climbing', 'snow_ice_mixed']);
const ALPINE = ['F', 'PD', 'AD', 'D', 'TD', 'ED'];
// Map feature ids of the server stay under 4e9 (api.rs offsets Skitour's by 2e9 and 3e9).
const CRAG_ID = 4_000_000_000;

/** Pictograms of the crag marker, in a 24 grid: a climber reaching up for rock, a peak for alpine routes. */
export const CRAG_ICON = {
  rock: [
    'M15.5 3.2a1.9 1.9 0 1 0 0 .1Z',
    'M14.5 7 12 13.5',
    'M14.3 8 19 4.5M13.6 9.6 8.5 8',
    'M12 13.5l4 3v4M12 13.5l-4 2.5-1.5 3.5',
  ],
  alpine: ['m3 19 7-12 4 6 2-3 5 9H3Z'],
};

/** Where a climbing grade sits, easiest first: free grades (2 to 9c) under 100, alpine ones (F to ED7) from 100,
 *  NaN for anything else. */
export function gradeRank(g: string | null | undefined): number {
  const [, digit, letter, plus] = /^(\d)([abc])?(\+)?$/.exec(g ?? '') ?? [];
  if (digit) return +digit * 10 + (letter ? 'abc'.indexOf(letter) * 3 : 0) + (plus ? 1 : 0);
  const [, alpine, s] = /^(F|PD|AD|D|TD|ED)([+-]|\d)?$/.exec(g ?? '') ?? [];
  if (!alpine) return NaN;
  return 100 + ALPINE.indexOf(alpine) * 10 + (s === '-' ? 0 : !s ? 1 : s === '+' ? 2 : +s - 1);
}

const climbingRoute = (p: MapDocProperties): boolean => p.kind === 'route' && CLIMBING.has(p.activity ?? '');
// Rounded to about a metre: the same waypoint, written by the same source.
const spot = (at: LngLat): string => at.map((c) => c.toFixed(5)).join();

// "5a–7b", "6a", or '' for grades of one scale, easiest first.
function span(grades: string[]): string {
  const g = [...new Set(grades)].sort((a, b) => gradeRank(a) - gradeRank(b));
  return g.length > 1 ? `${g[0]}–${g[g.length - 1]}` : (g[0] ?? '');
}

/** The routes of a spot as one crag: how many, their grades on each scale ("5a–7b · AD–TD"), the median
 *  difficulty of those graded, and the crag's name when the titles give one ("Gaillands : Fissure" → Gaillands). */
export function crag(routes: MapDocProperties[]): Pick<MapDocProperties, 'n' | 'grades' | 'diff' | 'title'> {
  const ranked = routes.filter((r) => !Number.isNaN(gradeRank(r.grade)));
  const grades = [
    span(ranked.filter((r) => gradeRank(r.grade) < 100).map((r) => r.grade ?? '')),
    span(ranked.filter((r) => gradeRank(r.grade) >= 100).map((r) => r.grade ?? '')),
  ];
  const diffs = routes
    .map((r) => difficulty(r.activity ?? undefined, r.grade))
    .filter((d) => d > 0)
    .sort((a, b) => a - b);
  const name = routes.map((r) => r.title.split(' : ')).find((t) => t.length > 1)?.[0];
  return {
    n: routes.length,
    grades: grades.filter(Boolean).join(' · '),
    diff: diffs[Math.floor(diffs.length / 2)] ?? 0,
    title: name ?? `${routes.length} climbing routes`,
  };
}

/** The map's features with the climbing routes that have no line folded by spot: one marker per spot, carrying
 *  `n`, and for a crag of several its routes, easiest first, under the marker's id in `routes`. A spot of a
 *  single route stays that route (with `n` 1). Everything else passes through as it came. */
export function foldCrags(features: MapDocFeature[]): {
  features: MapDocFeature[];
  routes: Map<number, MapDocProperties[]>;
} {
  const spots = new Map<string, MapDocFeature[]>();
  const rest: MapDocFeature[] = [];
  for (const f of features) {
    const p = f.properties;
    if (f.geometry.type !== 'Point' || !climbingRoute(p)) {
      rest.push(f);
      continue;
    }
    const key = spot(f.geometry.coordinates);
    spots.set(key, [...(spots.get(key) ?? []), f]);
  }
  const routes = new Map<number, MapDocProperties[]>();
  for (const group of spots.values()) {
    const props = group
      .map((f) => f.properties)
      .sort((a, b) => (gradeRank(a.grade) || 999) - (gradeRank(b.grade) || 999));
    const [first] = group;
    if (!first) continue;
    if (group.length === 1) {
      rest.push({ ...first, properties: { ...first.properties, n: 1 } });
      continue;
    }
    const id = CRAG_ID + first.id;
    const rock = props.filter((p) => p.activity === 'rock_climbing').length;
    routes.set(id, props);
    rest.push({
      ...first,
      id,
      properties: {
        ...first.properties,
        ...crag(props),
        activity: rock * 2 >= props.length ? 'rock_climbing' : 'mountain_climbing',
        rank: Math.max(...props.map((p) => p.rank)),
      },
    });
  }
  return { features: rest, routes };
}

/** The map's features without the climbing routes standing on a crag of the mountain index: Camptocamp puts a
 *  crag's routes on its point, so the crag's marker stands for them, and its page lists them. */
export function withoutCragRoutes(features: MapDocFeature[], crags: MapCragFeature[]): MapDocFeature[] {
  const at = new Set(crags.map((c) => spot(c.geometry.coordinates)));
  return features.filter(
    (f) => !(f.geometry.type === 'Point' && climbingRoute(f.properties) && at.has(spot(f.geometry.coordinates))),
  );
}
