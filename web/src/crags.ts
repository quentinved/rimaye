// Crags: Camptocamp puts every route of a crag (and every line from a summit) on the same point, where 90 dots
// would read as one among many. These rules fold the routes of a spot into one marker that says how many there
// are and how hard.
import { difficulty } from './difficulty.ts';
import type { LngLat } from './geo.ts';
import type { CragFacts, MapCragFeature, MapDocFeature, MapDocProperties } from './types.ts';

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

/** A crag's facts: its own, and what its twin on another site says that it does not, with the names of those
 *  (`lent`), so the page can say where they come from. */
export function lend(own: CragFacts | null | undefined, twin: CragFacts | null | undefined): Lent {
  const facts: CragFacts = { ...own };
  const lent: (keyof CragFacts)[] = [];
  for (const key of Object.keys(twin ?? {}) as (keyof CragFacts)[]) {
    const has = facts[key];
    if (has === undefined || (Array.isArray(has) && !has.length)) {
      Object.assign(facts, { [key]: twin?.[key] });
      lent.push(key);
    }
  }
  return { facts, lent };
}

export interface Lent {
  facts: CragFacts;
  lent: (keyof CragFacts)[];
}

// Camptocamp's words for a crag, which ClimbingAway's are turned into (climbingaway.rs), in ours.
const STYLE: Record<string, string | undefined> = {
  single: 'Single pitch',
  multi: 'Multi-pitch',
  bloc: 'Bouldering',
  psicobloc: 'Deep water solo',
};
const ROCK: Record<string, string | undefined> = {
  calcaire: 'Limestone',
  granit: 'Granite',
  gres: 'Sandstone',
  gneiss: 'Gneiss',
  schiste: 'Schist',
  basalte: 'Basalt',
  conglomerat: 'Conglomerate',
  pouding: 'Puddingstone',
  quartzite: 'Quartzite',
  rhyolite: 'Rhyolite',
  craie: 'Chalk',
  mollasse_calcaire: 'Molasse',
  trachyte: 'Trachyte',
  migmatite: 'Migmatite',
  artificial: 'Artificial',
};
const WALK: Record<string, string | undefined> = {
  'sur du plat': 'flat',
  'en montée': 'uphill',
  'en montée facile': 'gently uphill',
  'en montée raide': 'steeply uphill',
  'en descente': 'downhill',
  'en descente raide': 'steeply downhill',
};
const BASE: Record<string, string | undefined> = {
  confortable: 'comfortable at the foot',
  correct: 'fine at the foot',
  accidenté: 'uneven at the foot',
  dangereux: 'dangerous at the foot',
};
const KIDS: Record<string, string | undefined> = {
  very_safe: 'Very safe at the foot',
  safe: 'Safe at the foot',
  dangerous: 'Unsafe at the foot',
  very_dangerous: 'Dangerous at the foot',
};
const RAIN: Record<string, string | undefined> = {
  exposed: 'Gets wet',
  partly_protected: 'Partly sheltered',
  protected: 'Sheltered',
  inside: 'Under a roof',
};
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const said = (words: Record<string, string | undefined>, list: readonly string[] | undefined): string =>
  (list ?? []).map((w) => words[w] ?? w.charAt(0).toUpperCase() + w.slice(1)).join(' · ');

/** "10–30 min on foot, flat, uneven at the foot". */
export function walkOf(f: CragFacts): string {
  const [lo, hi] = f.approach ?? [];
  const time = lo == null ? '' : `${lo === hi || hi == null ? lo : `${lo}–${hi}`} min on foot`;
  const how = [f.walk && (WALK[f.walk] ?? f.walk), f.base && (BASE[f.base] ?? f.base)].filter(Boolean);
  return [time, ...how].filter(Boolean).join(', ');
}

/** The best months, in a row where they follow on: "Apr–Jun, Sep–Oct". */
export function monthsOf(months: readonly string[] | undefined): string {
  const at = MONTHS.map((m) => (months ?? []).includes(m));
  const name = (i: number): string => {
    const m = MONTHS[i] ?? '';
    return m.charAt(0).toUpperCase() + m.slice(1);
  };
  const runs: string[] = [];
  for (let i = 0; i < 12; i++) {
    if (!at[i] || at[i - 1]) continue;
    let j = i;
    while (at[j + 1]) j++;
    runs.push(j > i ? `${name(i)}–${name(j)}` : name(i));
  }
  return runs.join(', ');
}

/** The facts of a crag as rows of its page, [label, text], in the order a climber reads them. */
export function factRows(f: CragFacts): [label: string, text: string][] {
  const rows: [string, string][] = [
    ['Style', said(STYLE, f.styles)],
    ['Rock', said(ROCK, f.rock)],
    ['Faces', (f.faces ?? []).join(' ')],
    ['Approach', walkOf(f)],
    ['Children', f.kids ? (KIDS[f.kids] ?? f.kids) : ''],
    ['Rain', f.rain ? (RAIN[f.rain] ?? f.rain) : ''],
    ['Best months', monthsOf(f.months)],
  ];
  return rows.filter(([, text]) => text !== '');
}
