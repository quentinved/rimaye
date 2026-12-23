// A recording cut to the day itself: where it starts, reaches the top, starts down, ends. The iPhone app does the
// same with the same numbers (ios/Packages/VersantKit/Sources/VersantKit/Marks.swift).
import { climbStats, haversine } from './geo.ts';
import type { TracePoint } from './geo.ts';

/** The ranks of four points of a trace, always in this order. */
export interface Marks {
  start: number;
  top: number;
  down: number;
  end: number;
}
export type MarkName = keyof Marks;

const CAR_SPEED = 7;
const BIKE_SPEED = 16;
const ROAD_GRADE = 0.12;
const CAR_WINDOW_S = 180;
const REST_RADIUS_M = 60;
const REST_S = 300;

const between = (a: TracePoint, b: TracePoint): number => haversine([a[0], a[1]], [b[0], b[1]]);
const seconds = (a: TracePoint, b: TracePoint): number => (a[3] === null || b[3] === null ? 0 : b[3] - a[3]);

/** The marks a trace suggests: the drive at either end and the wait before and after are left out, the top is the
 *  highest point. Null with fewer than two points. */
export function suggestMarks(points: readonly TracePoint[], activity: string): Marks | null {
  if (points.length < 2) return null;
  const [a, b] = longestOnFoot(points, activity === 'mountain_biking' ? BIKE_SPEED : CAR_SPEED);
  const [start, end] = withoutRests(points, a, b);
  return { start, ...summit(points, start, end), end };
}

/** The stretch between drives that covers the most ground, climbing counted ten times. Faster than legs or skis
 *  over three minutes is a car, unless it is steeper than a road: that is a run down. */
function longestOnFoot(points: readonly TracePoint[], limit: number): [number, number] {
  const last = points.length - 1;
  if (points.some((p) => p[3] === null)) return [0, last]; // a line drawn, not recorded
  const at = (i: number): TracePoint => points[i]!;
  const along = [0];
  for (let i = 1; i <= last; i++) along.push(along[i - 1]! + between(at(i - 1), at(i)));
  const step = (i: number): number => along[i]! - along[i - 1]!;
  const driven = new Set<number>();
  for (let i = 0, j = 0; i <= last; i++) {
    while (j < last && seconds(at(i), at(j)) < CAR_WINDOW_S) j++;
    const time = seconds(at(i), at(j));
    if (time < CAR_WINDOW_S) break;
    const run = along[j]! - along[i]!;
    if (run / time <= limit || Math.abs((at(j)[2] ?? 0) - (at(i)[2] ?? 0)) >= ROAD_GRADE * run) continue;
    // Three minutes that start on foot and end in a car are averaged together: only the fast steps are the car's.
    const fast: number[] = [];
    for (let k = i + 1; k <= j; k++) {
      const s = seconds(at(k - 1), at(k));
      if (s > 0 && step(k) / s > limit / 2) fast.push(k);
    }
    for (let k = fast[0] ?? 1; k <= (fast.at(-1) ?? 0); k++) driven.add(k);
  }
  let best: [number, number] = [0, last];
  let most = -1;
  for (let i = 0, from = 0; i <= last + 1; i++) {
    if (i <= last && !driven.has(i)) continue;
    if (i - from > 1) {
      const { gain, loss } = climbStats(points.slice(from, i).map((p) => p[2] ?? NaN));
      const score = along[i - 1]! - along[from]! + 10 * (gain + loss);
      if (score > most) [best, most] = [[from, i - 1], score];
    }
    from = i + 1;
  }
  return best;
}

/** Without the car park or home: five minutes or more within 60 m of either end. */
function withoutRests(points: readonly TracePoint[], first: number, last: number): [number, number] {
  const from = (origin: number) => (i: number) => between(points[i]!, points[origin]!);
  const arrival = from(last);
  const departure = from(first);
  // Out of the radius is already on the way: back from there to where the walk sets off, or comes in.
  let end = last;
  while (end > first && arrival(end - 1) <= REST_RADIUS_M) end--;
  while (end < last && arrival(end + 1) < arrival(end)) end++;
  if (seconds(points[end]!, points[last]!) < REST_S) end = last;
  let start = first;
  while (start < end && departure(start + 1) <= REST_RADIUS_M) start++;
  while (start > first && departure(start - 1) < departure(start)) start--;
  if (seconds(points[first]!, points[start]!) < REST_S) start = first;
  return start < end ? [start, end] : [first, last];
}

/** The highest point as the time spent there: when it was reached, when it was left. The farthest point from the
 *  start when nothing says how high it is. */
function summit(points: readonly TracePoint[], start: number, end: number): Pick<Marks, 'top' | 'down'> {
  const first = points[start]!;
  const higher = (a: TracePoint, b: TracePoint): boolean =>
    a[2] !== null && b[2] !== null
      ? a[2] > b[2]
      : a[2] !== null || (b[2] === null && between(first, a) > between(first, b));
  let peak = start;
  for (let i = start + 1; i <= end; i++) if (higher(points[i]!, points[peak]!)) peak = i;
  const at = points[peak]!;
  const there = (p: TracePoint): boolean => between(p, at) <= 50 && Math.abs((p[2] ?? 0) - (at[2] ?? 0)) <= 15;
  let [top, down] = [peak, peak];
  while (top > start && there(points[top - 1]!)) top--;
  while (down < end && there(points[down + 1]!)) down++;
  return { top, down };
}

/** The marks with one moved. A start or an end past the top looks for the top again in what is left; the top and the
 *  way down push each other. */
export function moveMark(marks: Marks, name: MarkName, rank: number, points: readonly TracePoint[]): Marks {
  const clamp = (n: number, low: number, high: number): number => Math.min(Math.max(n, low), high);
  const out = { ...marks };
  if (name === 'start') out.start = clamp(rank, 0, marks.end - 1);
  else if (name === 'end') out.end = clamp(rank, marks.start + 1, points.length - 1);
  else {
    out[name] = clamp(rank, marks.start, marks.end);
    if (name === 'top') out.down = Math.max(out.top, marks.down);
    else out.top = Math.min(out.down, marks.top);
  }
  return out.top < out.start || out.down > out.end ? { ...out, ...summit(points, out.start, out.end) } : out;
}

/** The points of the ranks `start` to `end`, in the segments they came in. */
export function cutTrace<P>(segments: readonly (readonly P[])[], { start, end }: Marks): P[][] {
  let first = 0;
  return segments.flatMap((s) => {
    const kept = s.slice(Math.max(start - first, 0), Math.max(end + 1 - first, 0));
    first += s.length;
    return kept.length ? [kept] : [];
  });
}

export interface Phase {
  distance: number;
  gain: number;
  loss: number;
  /** Seconds; null when the trace has no times. */
  time: number | null;
}

/** What was done between two ranks. A pause in the recording is time spent and no distance. */
export function phase(segments: readonly (readonly TracePoint[])[], start: number, end: number): Phase {
  const parts = cutTrace(segments, { start, top: start, down: end, end });
  const out: Phase = { distance: 0, gain: 0, loss: 0, time: null };
  for (const part of parts) {
    for (let i = 1; i < part.length; i++) out.distance += between(part[i - 1]!, part[i]!);
    const { gain, loss } = climbStats(part.map((p) => p[2] ?? NaN));
    out.gain += gain;
    out.loss += loss;
  }
  const [first, last] = [parts[0]?.[0], parts.at(-1)?.at(-1)];
  if (first && last && first[3] !== null && last[3] !== null) out.time = last[3] - first[3];
  return out;
}

/** The trace with at most `most` points, each segment's ends kept: enough to draw and to cut, light to keep. */
export function thinTrace(segments: readonly (readonly TracePoint[])[], most: number): TracePoint[][] {
  const all = segments.reduce((n, s) => n + s.length, 0);
  const every = Math.max(1, all / most);
  return segments.map((s) => {
    const kept: TracePoint[] = [];
    for (let i = 0; i < s.length - 1; i += every) kept.push(s[Math.floor(i)]!);
    const last = s.at(-1);
    return last ? [...kept, last] : kept;
  });
}
