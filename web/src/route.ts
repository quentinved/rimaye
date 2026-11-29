// The planned route as data, and what is done to it without finding a new leg. Pure: no DOM, no map, no
// network, so `node --test` runs it. planner.ts holds the route, asks routing.ts for its legs and draws.
import { encodeLine, haversine, lineLength } from './geo.ts';
import type { Coord, LngLat } from './geo.ts';
import { simplifyPath } from './pathfind.ts';
import type { Mode, Stretch } from './routing.ts';

/** One leg of the planned route, from a waypoint to the next. `fixed`: geometry from a file or a catalogue
 *  itinerary, kept as is. `gap`: a break in that geometry, which starts a new continuous part. `off`: the
 *  stretches of its coords that follow no mapped path. `mode`: how it was drawn, so moving one of its ends
 *  draws it the same way again. */
export interface Segment {
  coords: LngLat[];
  off?: Stretch[];
  fixed: boolean;
  gap?: boolean;
  mode?: Mode;
}

/** The planned route: its waypoints, the name of each (null: none yet), and the legs that join them:
 *  segments[i] goes from waypoints[i] to waypoints[i + 1]. `toward`: its one waypoint is where it goes,
 *  not where it starts, so the next point comes before it. */
export interface Route {
  waypoints: LngLat[];
  names: (string | null)[];
  segments: Segment[];
  toward?: boolean;
}

/** A run of one leg drawn one way: solid, or dashed (`off`) where nothing says a path is there. */
export interface Piece {
  seg: number;
  off: boolean;
  coords: LngLat[];
}

export const samePoint = (a: Coord, b: Coord): boolean => a[0] === b[0] && a[1] === b[1];

/** The route's line as continuous pieces: a new one starts at each gap, a point shared by two legs comes once. */
export function routeParts(route: Route): LngLat[][] {
  const out: LngLat[][] = [];
  let part: LngLat[] | undefined;
  for (const seg of route.segments) {
    if (seg.gap || !part) out.push((part = []));
    for (const c of seg.coords) {
      const last = part[part.length - 1];
      if (!last || !samePoint(last, c)) part.push(c);
    }
  }
  return out.filter((p) => p.length > 1);
}

// Stretches that leave the paths in a leg meant to follow them, and straight legs: nothing was looked
// at there, so they are drawn dashed. A leg found across the terrain is a line in its own right.
const offPath = (seg: Segment): Stretch[] => (seg.mode === 'terrain' ? [] : (seg.off ?? []));

export function pieces(route: Route): Piece[] {
  const out: Piece[] = [];
  route.segments.forEach((seg, i) => {
    const add = (from: number, to: number, off: boolean): void => {
      if (to > from) out.push({ seg: i, off, coords: seg.coords.slice(from, to + 1) });
    };
    let at = 0;
    for (const [a, b] of [...offPath(seg)].sort((x, y) => x[0] - y[0])) {
      add(at, a, false);
      add(a, b, true);
      at = b;
    }
    add(at, seg.coords.length - 1, false);
  });
  return out;
}

/** Metres of the route drawn dashed. */
export const offPathLength = (route: Route): number =>
  route.segments.reduce(
    (sum, seg) => sum + offPath(seg).reduce((s, [a, b]) => s + lineLength(seg.coords.slice(a, b + 1)), 0),
    0,
  );

/** Adds a waypoint on leg `i`, at its vertex nearest to `p`: the leg is cut in two there, nothing is drawn
 *  again. A leg of two points has nowhere to be cut and is left alone. */
export function bend(route: Route, i: number, p: LngLat): void {
  const seg = route.segments[i];
  if (!seg || seg.coords.length < 3) return;
  let k = 1;
  for (let j = 1, best = Infinity; j < seg.coords.length - 1; j++) {
    const d = haversine(seg.coords[j]!, p);
    if (d < best) {
      best = d;
      k = j;
    }
  }
  const cut = (from: number, to: number): Stretch[] =>
    (seg.off ?? [])
      .map(([a, b]): Stretch => [Math.max(a, from) - from, Math.min(b, to) - from])
      .filter(([a, b]) => b > a);
  route.segments.splice(
    i,
    1,
    { ...seg, coords: seg.coords.slice(0, k + 1), off: cut(0, k) },
    { ...seg, coords: seg.coords.slice(k), off: cut(k, seg.coords.length - 1), gap: false },
  );
  route.waypoints.splice(i + 1, 0, seg.coords[k]!);
  route.names.splice(i + 1, 0, null);
}

/** The same route walked the other way. A break is marked on the leg that follows it, so each mark moves
 *  to the leg on its other side. */
export function reversed(r: Route): Route {
  return {
    waypoints: [...r.waypoints].reverse(),
    names: [...r.names].reverse(),
    segments: [...r.segments].reverse().map((seg, k, legs) => {
      const last = seg.coords.length - 1;
      return {
        ...seg,
        coords: [...seg.coords].reverse(),
        off: (seg.off ?? []).map(([a, b]): Stretch => [last - b, last - a]),
        gap: !!legs[k - 1]?.gap,
      };
    }),
    // One point has no other end: reversing it turns the start into the destination, and back.
    toward: r.waypoints.length === 1 && !r.toward,
  };
}

/** A line from a file or from the catalogue as a route to edit: each continuous part (two points or more)
 *  is one leg kept as it is, with a waypoint at the start and at the end of every part. */
export function fixedRoute(parts: readonly LngLat[][]): Route {
  const waypoints = [parts[0]?.[0], ...parts.map((part) => part.at(-1))].filter((p) => p !== undefined);
  return {
    waypoints,
    names: waypoints.map(() => null),
    segments: parts.map((coords, i) => ({ coords, fixed: true, gap: i > 0 })),
  };
}

/** The line as the text a shared link carries, under `maxLength` characters (what every server accepts):
 *  points are dropped until it fits, 3 m of detail at first, then twice as much each time. Null for a line
 *  that no outline makes short enough. */
export function linkText(parts: readonly (readonly LngLat[])[], maxLength = 6000): string | null {
  // shortcut: simplifyPath is quadratic on a line that turns at every point (seconds for 20,000 of them, on
  // the page's own thread); thin such a track with a fixed step first if Share ever stalls on an imported one.
  for (let tolerance = 0.00003; tolerance < 1; tolerance *= 2) {
    const text = encodeLine(parts.map((p) => simplifyPath(p, tolerance)));
    if (text.length < maxLength) return text;
  }
  return null;
}
