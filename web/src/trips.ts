// Trips of several days with nights in huts: up to a hut on the first day, on to the next hut or a day out and
// back from it, and down on the last, strung from the routes that pass by each hut (/api/trips).
import { haversine } from './geo.ts';
import type { LngLat } from './geo.ts';
import { openOn } from './nights.ts';
import type { Keeping, Open } from './nights.ts';
import type { DocCard, DocGeometry, Place } from './types.ts';

/** A place to sleep as /api/trips gives it, with when it is kept. */
export interface TripStay extends Place, Keeping {
  warden: string | null;
}

/** A route as /api/trips gives it: its card, how well its page is written (0 to 4), the trip reports on it, and
 *  its line at about 30 m. */
export interface TripRoute extends DocCard {
  rank: number;
  reports: number;
  line: DocGeometry;
}

/** Route `route` passes place `stay` `along` metres from its start, of `length`. */
export type Touch = [route: number, stay: number, along: number, length: number];

export interface TripParts {
  stays: TripStay[];
  routes: TripRoute[];
  touches: Touch[];
}

/** What a day does. `up`: from the valley to a hut. `over`: from one hut to another. `around`: out from a hut
 *  and back to it. `down`: from a hut to the valley, by way of the rest of the route when it goes on above. */
export type Leg = 'up' | 'over' | 'around' | 'down';

export interface TripDay {
  leg: Leg;
  route: TripRoute;
  from: TripStay | null;
  to: TripStay | null;
  /** The stretch of the route walked, in metres along it. */
  span: [number, number];
}

export interface Trip {
  key: string;
  /** The first hut. */
  at: LngLat;
  days: TripDay[];
  /** Where each night is spent, and what a night there is on the day asked. */
  nights: { stay: TripStay; open: Open }[];
  score: number;
}

// Huts, shelters and bivouacs: a gîte or a camp site is in the valley, where a day starts rather than ends.
const MOUNTAIN = /^(hut|shelter|bivouac|base_camp)$/;
// A hut this near a route's end is where the route starts or stops.
const END_M = 500;
// Two places this near are one house listed twice: a winter room, a second source.
const SAME_M = 300;
// Two huts on one route this near are one stop, not a day apart.
const APART_M = 1500;
// A day out and back from a hut shorter than this is a stroll round it.
const AROUND_MIN_M = 2000;
// The moves of each kind looked at from each hut, the best documented first: enough to vary the trips, few
// enough to try them all.
const BRANCH = 4;

const quality = (r: TripRoute): number => 0.6 * Math.log2(1 + r.reports) + 0.25 * r.rank;

/** The trips of `days` days (2 or more), the best first, sleeping only where `keep` says. `day` is the day of the
 *  year asked (`dayOf`): a hut closed then with no room open is left out. */
export function planTrips(
  parts: TripParts,
  days: number,
  day: number,
  keep: (s: TripStay) => boolean = () => true,
): Trip[] {
  if (days < 2) return [];
  // One stop per house: the best documented of those within SAME_M stands for the others.
  const stops: TripStay[] = [];
  const stopOf = new Map<number, number>();
  parts.stays.forEach((s, i) => {
    if (!MOUNTAIN.test(s.kind) || openOn(s, day) === 'closed' || !keep(s)) return;
    const same = stops.findIndex((o) => haversine([o.lon, o.lat], [s.lon, s.lat]) < SAME_M);
    stopOf.set(i, same >= 0 ? same : stops.push({ ...s, name: s.name.trim() }) - 1);
  });

  type Move = { leg: Leg; route: number; from: number | null; to: number | null; span: [number, number] };
  const moves: Move[] = [];
  const byRoute = new Map<number, { stop: number; along: number; length: number }[]>();
  for (const [route, stay, along, length] of parts.touches) {
    const stop = stopOf.get(stay);
    if (stop === undefined) continue;
    const list = byRoute.get(route) ?? [];
    list.push({ stop, along, length });
    byRoute.set(route, list);
  }
  for (const [route, list] of byRoute) {
    list.sort((a, b) => a.along - b.along);
    const passed = list.filter((t, i) => list.findIndex((o) => o.stop === t.stop) === i);
    const first = passed[0];
    if (!first) continue;
    const length = first.length;
    if (first.along > END_M) {
      moves.push({ leg: 'up', route, from: null, to: first.stop, span: [0, first.along] });
      moves.push({ leg: 'down', route, from: first.stop, to: null, span: [0, length] });
      // A route that goes on above its only hut: the summit from the hut, and back, is a day of its own.
      if (passed.length === 1 && length - first.along >= AROUND_MIN_M)
        moves.push({ leg: 'around', route, from: first.stop, to: first.stop, span: [first.along, length] });
    } else if (passed.length === 1 && length >= AROUND_MIN_M) {
      moves.push({ leg: 'around', route, from: first.stop, to: first.stop, span: [0, length] });
    }
    for (let i = 1; i < passed.length; i++) {
      const [a, b] = [passed[i - 1]!, passed[i]!];
      const [sa, sb] = [stops[a.stop]!, stops[b.stop]!];
      if (haversine([sa.lon, sa.lat], [sb.lon, sb.lat]) < APART_M) continue;
      // A route between two huts is walked either way.
      moves.push({ leg: 'over', route, from: a.stop, to: b.stop, span: [a.along, b.along] });
      moves.push({ leg: 'over', route, from: b.stop, to: a.stop, span: [b.along, a.along] });
    }
  }

  const best = (leg: Leg, at: number | null, key: 'from' | 'to'): Move[] =>
    moves
      .filter((m) => m.leg === leg && m[key] === at)
      .sort((a, b) => quality(parts.routes[b.route]!) - quality(parts.routes[a.route]!))
      .slice(0, BRANCH);

  const found: Move[][] = [];
  const extend = (path: Move[], at: number): void => {
    if (path.length === days - 1) {
      for (const down of best('down', at, 'from')) found.push([...path, down]);
      return;
    }
    const slept = new Set(path.map((m) => m.to));
    for (const over of best('over', at, 'from')) if (!slept.has(over.to)) extend([...path, over], over.to!);
    for (const around of best('around', at, 'from'))
      if (path.every((m) => m.leg !== 'around' || m.route !== around.route)) extend([...path, around], at);
  };
  for (const stop of new Set(moves.flatMap((m) => (m.leg === 'up' && m.to !== null ? [m.to] : []))))
    for (const up of best('up', stop, 'to')) extend([up], stop);

  const kept = new Set<string>();
  return found
    .map((path): Trip => {
      const routes = path.map((m) => parts.routes[m.route]!);
      const nights = path.slice(0, -1).map((m) => {
        const stay = stops[m.to!]!;
        return { stay, open: openOn(stay, day) };
      });
      const huts = new Set(path.slice(0, -1).map((m) => m.to)).size;
      const reused = path.length - new Set(path.map((m) => m.route)).size;
      const score =
        routes.reduce((sum, r) => sum + quality(r), 0) +
        2 * path.filter((m) => m.leg === 'over').length +
        (huts - 1) -
        1.5 * reused -
        nights.reduce((sum, n) => sum + (n.open === 'key' ? 1 : n.open === 'unknown' ? 0.5 : 0), 0);
      const first = nights[0]?.stay;
      return {
        key: path.map((m) => `${m.route}:${m.from}>${m.to}`).join(','),
        at: first ? [first.lon, first.lat] : [0, 0],
        days: path.map((m, i) => ({
          leg: m.leg,
          route: routes[i]!,
          from: m.from === null ? null : stops[m.from]!,
          to: m.to === null ? null : stops[m.to]!,
          span: m.span,
        })),
        nights,
        score,
      };
    })
    .sort((a, b) => b.score - a.score)
    .filter((t) => {
      // The same nights in the same huts and the same days out from them, the other way round or by other ways
      // between them: the best of them only.
      const same = [
        ...t.nights.map((n) => `${n.stay.source}/${n.stay.id}`),
        ...t.days.flatMap((d) => (d.leg === 'around' ? [`${d.route.source}/${d.route.id}`] : [])),
      ]
        .sort()
        .join();
      return !kept.has(same) && !!kept.add(same);
    });
}

// Degrees to metres as the server measures `along` (plan.rs): flat around the line's first point.
const M_PER_DEG_LAT = 110_574;
const M_PER_DEG_LON = 111_320;

/** The stretch of a line between `from` and `to` metres along it, its parts end to end, as one line; reversed
 *  when `to` comes first. */
export function stretch(line: DocGeometry, [from, to]: [number, number]): LngLat[] {
  const parts =
    line.type === 'LineString' ? [line.coordinates] : line.type === 'MultiLineString' ? line.coordinates : [];
  const origin = parts[0]?.[0];
  if (!origin) return [];
  const kx = M_PER_DEG_LON * Math.cos((origin[1] * Math.PI) / 180);
  const [lo, hi] = from <= to ? [from, to] : [to, from];
  const out: LngLat[] = [];
  const at = (a: LngLat, b: LngLat, t: number): LngLat => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
  let walked = 0;
  for (const part of parts)
    for (let i = 1; i < part.length; i++) {
      const [a, b] = [part[i - 1]!, part[i]!];
      const step = Math.hypot((b[0] - a[0]) * kx, (b[1] - a[1]) * M_PER_DEG_LAT);
      const [start, end] = [walked, walked + step];
      walked = end;
      if (end < lo || start > hi) continue;
      const t = (m: number): number => (step ? Math.min(1, Math.max(0, (m - start) / step)) : 0);
      if (!out.length) out.push(at(a, b, t(lo)));
      out.push(at(a, b, t(hi)));
    }
  return from <= to ? out : out.reverse();
}
