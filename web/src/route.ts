// The planned route as data, and what is done to it without finding a new leg. Pure: no DOM, no map, no
// network, so `node --test` runs it. planner.ts holds the route, asks routing.ts for its legs and draws.
import { encodeLine, haversine, lineLength } from './geo.ts';
import type { Coord, LngLat } from './geo.ts';
import { simplifyPath } from './pathfind.ts';
import type { Mode, Stretch } from './routing.ts';
import type { Source } from './types.ts';

/** The documented line a leg follows: the itinerary it comes from, credited beside the leg, and the colour
 *  its card had among the ways found. */
export interface Followed {
  source: Source;
  id: number;
  title: string;
  color: string;
}

/** One leg of the planned route, from a waypoint to the next. `fixed`: geometry from a file or a catalogue
 *  itinerary, kept as is. `gap`: a break in that geometry, which starts a new continuous part. `off`: the
 *  stretches of its coords that follow no mapped path. `mode`: how it was drawn, so moving one of its ends
 *  draws it the same way again. `line`: the documented line a fixed leg follows. `was`: on a leg Versant drew
 *  instead of a documented one, that line, to follow again. */
export interface Segment {
  coords: LngLat[];
  off?: Stretch[];
  fixed: boolean;
  gap?: boolean;
  mode?: Mode;
  line?: Followed;
  was?: { coords: LngLat[]; line: Followed };
}

/** The drive to the first waypoint (`to`), by OpenStreetMap roads without traffic: metres and seconds. */
export interface Drive {
  from: LngLat;
  name: string | null;
  to: LngLat;
  coords: LngLat[];
  distance: number;
  duration: number;
}

/** The planned route: its waypoints, the name of each (null: none yet), and the legs that join them:
 *  segments[i] goes from waypoints[i] to waypoints[i + 1]. `toward`: its one waypoint is where it goes,
 *  not where it starts, so the next point comes before it. `drive`: how the car gets to its start. */
export interface Route {
  waypoints: LngLat[];
  names: (string | null)[];
  segments: Segment[];
  toward?: boolean;
  drive?: Drive;
}

/** A point given by where it is and, when it has one, its name. */
export interface Named {
  at: LngLat;
  name: string | null;
}

/** A route still to be drawn in part: `draw` lists the legs left for Versant, each a straight placeholder
 *  between its two waypoints until the planner finds its line. */
export interface Draft {
  route: Route;
  draw: number[];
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

/** One leg walked the other way. */
function turned(seg: Segment): Segment {
  const last = seg.coords.length - 1;
  return {
    ...seg,
    coords: [...seg.coords].reverse(),
    off: (seg.off ?? []).map(([a, b]): Stretch => [last - b, last - a]),
    ...(seg.was && { was: { ...seg.was, coords: [...seg.was.coords].reverse() } }),
  };
}

/** The same route walked the other way. A break is marked on the leg that follows it, so each mark moves
 *  to the leg on its other side. The drive goes: it led to the other end. */
export function reversed(r: Route): Route {
  return {
    waypoints: [...r.waypoints].reverse(),
    names: [...r.names].reverse(),
    segments: [...r.segments].reverse().map((seg, k, legs) => ({ ...turned(seg), gap: !!legs[k - 1]?.gap })),
    // One point has no other end: reversing it turns the start into the destination, and back.
    toward: r.waypoints.length === 1 && !r.toward,
  };
}

/** Waypoint `from` moved to place `to`. A leg whose two ends still follow each other keeps its line, turned
 *  round when they swapped; the others are left for Versant: their indices are given back. */
export function reorder(route: Route, from: number, to: number): number[] {
  const { waypoints, names, segments } = route;
  const n = waypoints.length;
  if (from === to || Math.min(from, to) < 0 || Math.max(from, to) >= n) return [];
  const order = [...waypoints.keys()];
  order.splice(to, 0, ...order.splice(from, 1));
  const draw: number[] = [];
  route.segments = order.slice(1).map((b, k): Segment => {
    const a = order[k]!;
    const ahead = segments[a];
    const back = segments[b];
    if (b === a + 1 && ahead) return { ...ahead, gap: k > 0 && !!ahead.gap };
    if (a === b + 1 && back) return { ...turned(back), gap: false };
    draw.push(k);
    return { coords: [waypoints[a]!, waypoints[b]!], fixed: false };
  });
  route.waypoints = order.map((i) => waypoints[i]!);
  route.names = order.map((i) => names[i] ?? null);
  return draw;
}

/** A stop added on the way, on the leg that passes nearest it: that leg is left for Versant to draw again
 *  through the stop, as two legs (their indices given back). A documented line stays on both, to follow
 *  again. None when that leg is a line from a file or the catalogue kept as it is: drawn again, it would be lost. */
export function addStop(route: Route, stop: LngLat, name: string | null): number[] {
  let at = -1;
  let best = Infinity;
  route.segments.forEach((seg, i) => {
    for (const c of seg.coords) {
      const d = haversine(c, stop);
      if (d < best) [best, at] = [d, i];
    }
  });
  const seg = route.segments[at];
  const [a, b] = [route.waypoints[at], route.waypoints[at + 1]];
  if (!seg || !a || !b || (seg.fixed && !seg.line)) return [];
  const was = seg.line ? { coords: seg.coords, line: seg.line } : seg.was;
  const leg = (coords: LngLat[]): Segment => ({ coords, fixed: false, mode: seg.mode, ...(was && { was }) });
  route.segments.splice(at, 1, { ...leg([a, stop]), gap: !!seg.gap }, leg([stop, b]));
  route.waypoints.splice(at + 1, 0, stop);
  route.names.splice(at + 1, 0, name);
  return [at, at + 1];
}

/** The stretch of a documented line between its points nearest `a` and `b`, the way from a to b; a null end
 *  is the line's own start or end. Its parts are taken end to end. A line that comes back to where it
 *  started (a loop) is taken the way it was drawn. */
export function stretch(parts: readonly (readonly LngLat[])[], a: LngLat | null, b: LngLat | null): LngLat[] {
  const line: LngLat[] = [];
  for (const c of parts.flat()) {
    const prev = line.at(-1);
    if (!prev || !samePoint(prev, c)) line.push(c);
  }
  const last = line.length - 1;
  const nearest = (p: LngLat, from: number, to: number): number => {
    let best = from;
    for (let i = from + 1; i <= to; i++) if (haversine(line[i]!, p) < haversine(line[best]!, p)) best = i;
    return best;
  };
  if (last < 1) return line;
  const j = b ? nearest(b, 0, last) : last;
  const before = a ? nearest(a, 0, j) : 0;
  const after = a ? nearest(a, j, last) : 0;
  const i = a && haversine(line[after]!, a) < haversine(line[before]!, a) ? after : before;
  return i <= j ? line.slice(i, j + 1) : line.slice(j, i + 1).reverse();
}

/** A trip along a documented line (`coords`, already cut to the trip) from `from` to `to`, a null end being
 *  the line's own: the line kept as it is, joined straight to an end within `gap` metres of it, and a leg
 *  left for Versant to an end further off. */
export function followLine(
  coords: readonly LngLat[],
  line: Followed,
  from: Named | null,
  to: Named | null,
  gap = 150,
): Draft {
  const route: Route = { waypoints: [], names: [], segments: [] };
  const draw: number[] = [];
  const start = coords[0];
  const end = coords.at(-1);
  if (!start || !end) return { route, draw };
  const head = from && haversine(from.at, start) > gap ? from : null;
  const tail = to && haversine(to.at, end) > gap ? to : null;
  const point = (at: LngLat, name: string | null): void => {
    route.waypoints.push(at);
    route.names.push(name);
  };
  const reach = (a: LngLat, b: LngLat): void => {
    draw.push(route.segments.length);
    route.segments.push({ coords: [a, b], fixed: false });
  };
  const first = from && !head && !samePoint(from.at, start) ? from.at : start;
  const final = to && !tail && !samePoint(to.at, end) ? to.at : end;
  if (head) {
    point(head.at, head.name);
    reach(head.at, start);
  }
  point(first, head ? null : (from?.name ?? null));
  route.segments.push({
    coords: [...(first === start ? [] : [first]), ...coords, ...(final === end ? [] : [final])],
    fixed: true,
    line,
  });
  point(final, tail ? null : (to?.name ?? null));
  if (tail) {
    reach(end, tail.at);
    point(tail.at, tail.name);
  }
  return { route, draw };
}

/** Leg `i` left for Versant to draw instead of the documented line it follows, which it keeps to follow again.
 *  A leg Versant draws next to it, met at a point with no name (where the line started or stopped), comes
 *  into it: Versant draws on from there in one go. Gives back the index of the leg to draw. */
export function leaveLine(route: Route, i: number): number | null {
  const seg = route.segments[i];
  if (!seg?.line) return null;
  const drawn = (k: number): boolean => route.segments[k]?.fixed === false;
  const first = i > 0 && !route.names[i] && drawn(i - 1) ? i - 1 : i;
  const last = i + 2 < route.waypoints.length && !route.names[i + 1] && drawn(i + 1) ? i + 2 : i + 1;
  const [a, b] = [route.waypoints[first], route.waypoints[last]];
  if (!a || !b) return null;
  const gap = !!route.segments[first]?.gap;
  route.segments.splice(first, last - first, {
    coords: [a, b],
    fixed: false,
    gap,
    was: { coords: seg.coords, line: seg.line },
  });
  route.waypoints.splice(first + 1, last - first - 1);
  route.names.splice(first + 1, last - first - 1);
  return first;
}

/** Leg `i`, which Versant drew instead of a documented line, back on that line: the stretch of it between the
 *  leg's two ends, as `followLine` joins them. Gives back the legs left for Versant. */
export function followAgain(route: Route, i: number, gap = 150): number[] {
  const seg = route.segments[i];
  const [a, b] = [route.waypoints[i], route.waypoints[i + 1]];
  if (!seg?.was || !a || !b) return [];
  const coords = stretch([seg.was.coords], a, b);
  if (coords.length < 2) return [];
  const names = route.names.slice(i, i + 2);
  const { route: sub, draw } = followLine(
    coords,
    seg.was.line,
    { at: a, name: names[0] ?? null },
    { at: b, name: names[1] ?? null },
    gap,
  );
  if (seg.gap && sub.segments[0]) sub.segments[0].gap = true;
  route.segments.splice(i, 1, ...sub.segments);
  route.waypoints.splice(i, 2, ...sub.waypoints);
  route.names.splice(i, 2, ...sub.names);
  return draw.map((k) => k + i);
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
