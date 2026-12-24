// The same outing or route on Camptocamp or Skitour, without typing it twice. Camptocamp's form fills itself from its
// address, the trace in the fragment (their src/views/wiki/edition/utils/prefill-from-query.ts); Skitour's has no such
// thing, so its texts are laid out one by one, to copy.
import { formatDuration } from './geo.ts';
import type { TracePoint } from './geo.ts';
import { cutTrace, phase } from './marks.ts';
import type { Marks, Phase } from './marks.ts';

/** A recording being turned into an outing, or into a route others can follow. */
export interface Outing {
  id: string;
  kind: 'outing' | 'route';
  title: string;
  /** As Camptocamp names it. */
  activity: string;
  /** YYYY-MM-DD, or '' when nothing says it. */
  day: string;
  text: string;
  condition: string;
  grade: string;
  trace: TracePoint[][];
  marks: Marks;
  /** The itinerary the recording followed, as "source/kind/id". */
  followed?: string;
  /** Its number once sent to Rimaye, and what the owner made of it. */
  sent?: number;
  state?: 'new' | 'accepted' | 'refused';
}

export interface Figures {
  up: Phase;
  rest: Phase;
  down: Phase;
  whole: Phase;
  low: number | null;
  high: number | null;
}
export function figures({ trace, marks }: Pick<Outing, 'trace' | 'marks'>): Figures {
  const heights = cutTrace(trace, marks)
    .flat()
    .flatMap((p) => (p[2] === null ? [] : [p[2]]));
  return {
    up: phase(trace, marks.start, marks.top),
    rest: phase(trace, marks.top, marks.down),
    down: phase(trace, marks.down, marks.end),
    whole: phase(trace, marks.start, marks.end),
    low: heights.length ? heights.reduce((a, b) => Math.min(a, b)) : null,
    high: heights.length ? heights.reduce((a, b) => Math.max(a, b)) : null,
  };
}

const span = (seconds: number): string => formatDuration(seconds / 3600);
export const clock = (seconds: number): string =>
  new Date(seconds * 1000).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

/** How long each part took, with no hour of the day: "Montée 3 h 53 · pause 27 min · descente 1 h 38". */
export function durations(o: Outing): string {
  const { up, rest, down } = figures(o);
  if (up.time === null || rest.time === null || down.time === null) return '';
  return [
    up.time >= 60 && `Montée ${span(up.time)}`,
    rest.time >= 60 && `pause ${span(rest.time)}`,
    down.time >= 60 && `descente ${span(down.time)}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The same with the hours, for one's own page elsewhere. */
export function timing(o: Outing): string {
  const points = o.trace.flat();
  const at = (i: number): string | null => {
    const time = points[i]?.[3];
    return time == null ? null : clock(time);
  };
  const { start, top, down, end } = o.marks;
  if (!at(start) || !at(end)) return '';
  return `Départ ${at(start)}, sommet ${at(top)}, début de la descente ${at(down)}, arrivée ${at(end)}. ${durations(o)}`;
}

/** At most `most` points of the part kept, as one line. */
function line(o: Outing, most: number): TracePoint[] {
  const all = cutTrace(o.trace, o.marks).flat();
  const every = Math.max(1, (all.length - 1) / (most - 1));
  return Array.from({ length: Math.min(all.length, most) }, (_, i) => all[Math.round(i * every)]!);
}

/** The name Camptocamp gives the grade of each activity, as the server's `rating_of` (api.rs). */
const RATING: Record<string, string | undefined> = {
  skitouring: 'ski_rating',
  snowshoeing: 'snowshoe_rating',
  hiking: 'hiking_rating',
  mountain_biking: 'mtb_down_rating',
  rock_climbing: 'rock_free_rating',
  ice_climbing: 'ice_rating',
  via_ferrata: 'via_ferrata_rating',
  mountain_climbing: 'global_rating',
  snow_ice_mixed: 'global_rating',
};
// Their web server refuses an address past 8 KB, the fragment not counted: the browser keeps that to itself.
const LONGEST_QUERY = 7000;

/** Camptocamp's form for a new outing or route, filled. `text`: false when the account was too long to go along. The
 *  trace goes with an outing only: their route form reads none, it takes the GPX. */
export function camptocamp(o: Outing): { href: string; text: boolean } {
  const { whole, low, high } = figures(o);
  const outing = o.kind === 'outing';
  const query = new URLSearchParams({ act: o.activity, title: o.title.trim() });
  const add = (name: string, value: string | number | null | undefined): void => {
    if (value || value === 0) query.set(name, String(typeof value === 'number' ? Math.round(value) : value));
  };
  add('elevation_max', high);
  add('elevation_min', low);
  if (high !== null) {
    add('height_diff_up', whole.gain);
    add('height_diff_down', whole.loss);
  }
  add(RATING[o.activity] ?? '', RATING[o.activity] && o.grade);
  if (outing) {
    add('date_start', o.day);
    add('length_total', whole.distance);
    add('condition_rating', o.condition);
    add('timing', timing(o));
    add('r', /^c2c\/route\/(\d+)$/.exec(o.followed ?? '')?.[1]);
  }
  const short = query.toString();
  add('description', o.text.trim());
  const text = query.toString().length <= LONGEST_QUERY;
  const track = {
    type: 'LineString',
    coordinates: line(o, 600).map(([lon, lat, ele, time]) => point(lon, lat, ele, time)),
  };
  const geom = outing ? `#geom=${encodeURIComponent(JSON.stringify(track))}` : '';
  return {
    href: `https://www.camptocamp.org/${outing ? 'outings' : 'routes'}/add/fr?${text ? query : short}${geom}`,
    text,
  };
}
const point = (lon: number, lat: number, ele: number | null, time: number | null): number[] => {
  const at = [+lon.toFixed(6), +lat.toFixed(6)];
  if (ele === null) return at;
  return time === null ? [...at, Math.round(ele)] : [...at, Math.round(ele), Math.round(time)];
};

/** Skitour's form for a new outing or route, and what goes in each of its boxes. */
export function skitour(o: Outing): { href: string; boxes: [label: string, text: string][] } {
  const { whole, high } = figures(o);
  const outing = o.kind === 'outing';
  const boxes: [string, string][] = [
    ['Titre', o.title.trim()],
    ['Dénivelé (m)', high === null ? '' : String(Math.round(whole.gain))],
    ['Cotation', o.grade],
    [outing ? 'Récit et conditions' : 'Itinéraire', o.text.trim()],
    ['Horaires', outing ? timing(o) : durations(o)],
  ];
  return {
    href: `https://skitour.fr/${outing ? 'sorties' : 'topos'}/add`,
    boxes: boxes.filter(([, text]) => text),
  };
}
