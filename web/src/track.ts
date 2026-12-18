// A recorded GPS track read as the way someone went: what the receiver added at a belay or under a wall is
// left out, and a way back along the way out lies on it. Pure rules, in metres on a flat frame around the
// track's first point.
import { lineParts, pointGap } from './geo.ts';
import type { LngLat } from './geo.ts';
import { simplifyPath } from './pathfind.ts';
import type { DocDetail, DocGeometry } from './types.ts';

type XY = readonly [x: number, y: number];

/** Metres between the samples a track is read at. */
const STEP = 5;
/** A second pass this near the first is on the same path: what two fixes of one path differ by in the mountains. */
const SAME_PATH = 20;
/** The line behind a point, this far along, is where it just came from, not ground it returns to. */
const JUST_BEHIND = 80;
// A stretch on old ground is read as one when it lasts this long (the two legs of a hairpin part sooner)...
const REVISIT = 120;
// ...steps off it no longer than this, and for this share of its length (tight hairpins come near each other
// for less).
const OFF = 40;
const DENSE = 0.7;
/** A way back leaves the stretch of line it follows for another only when that skips this much of the line. */
const CROSSING = 300;
/** Where the receiver wandered, the line takes its mean every so far, and a scribble its mean this far each way. */
const MEAN = 40;
// Three turns back within this distance of each other are the receiver, not the walker: a path's hairpins sit
// farther apart.
const SCRIBBLE_GAP = 30;

const dist = (a: XY, b: XY): number => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** Distance from the start of the line to each of its points. */
function distances(line: readonly XY[]): number[] {
  const along = [0];
  for (let i = 1; i < line.length; i++) along.push(along[i - 1]! + dist(line[i - 1]!, line[i]!));
  return along;
}

/** The point at distance `d` from the line's start, on the segment that ends at point `i`. */
function pointAt(line: readonly XY[], along: readonly number[], i: number, d: number): XY {
  const [a, b] = [line[i - 1]!, line[i]!];
  const t = (d - along[i - 1]!) / (along[i]! - along[i - 1]! || 1);
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** The line between two distances from its start, its own points kept. */
function between(line: readonly XY[], along: readonly number[], from: number, to: number): XY[] {
  const at = (d: number): XY =>
    pointAt(
      line,
      along,
      Math.max(
        1,
        along.findIndex((a) => a >= d),
      ),
      d,
    );
  return [at(from), ...line.filter((_, i) => along[i]! > from && along[i]! < to), at(to)];
}

/** A point every STEP metres along the line, and its last one. */
function samples(line: readonly XY[]): XY[] {
  const along = distances(line);
  const length = along.at(-1) ?? 0;
  const out: XY[] = [];
  let i = 1;
  for (let d = 0; d < length; d += STEP) {
    while (along[i]! < d) i++;
    out.push(pointAt(line, along, i, d));
  }
  out.push(line.at(-1)!);
  return out;
}

/** A stretch of samples that stays on ground the track already covered. */
interface Revisit {
  start: number;
  /** The first of its samples that meets an earlier one: `start`, or a little after it when the track turned round. */
  met: number;
  end: number;
  /** It comes out on the earlier line: a way back. Otherwise the receiver wandered, on the spot or up a wall. */
  back: boolean;
}

/** The track's samples, for each the earliest earlier sample it comes back to (-1: new ground), and the
 *  stretches it spends on old ground. */
function revisits(line: readonly XY[]): { pts: XY[]; first: number[]; stretches: Revisit[] } {
  const pts = samples(line);
  const skip = JUST_BEHIND / STEP;
  // Samples by the SAME_PATH square they fall in: the ground covered so far.
  const ground = new Map<number, number[]>();
  const square = ([x, y]: XY, dx = 0, dy = 0): number =>
    (Math.floor(x / SAME_PATH) + dx + 32768) * 65536 + Math.floor(y / SAME_PATH) + dy + 32768;
  /** The samples within SAME_PATH of a point, among those on the ground so far. */
  const around = (p: XY): number[] => {
    const near: number[] = [];
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const j of ground.get(square(p, dx, dy)) ?? []) if (dist(p, pts[j]!) < SAME_PATH) near.push(j);
    return near;
  };
  const first: number[] = [];
  const latest: number[] = [];
  pts.forEach((p, k) => {
    let [early, late] = [-1, -1];
    for (const j of around(p)) {
      if (j > k - skip) continue;
      if (early < 0 || j < early) early = j;
      if (j > late) late = j;
    }
    first.push(early);
    latest.push(late);
    const here = ground.get(square(p));
    if (here) here.push(k);
    else ground.set(square(p), [k]);
  });

  const stretches: Revisit[] = [];
  let free = 0;
  for (let k = 0; k < pts.length; k++) {
    if (first[k]! < 0) continue;
    let end = k;
    let on = 1;
    for (let i = k + 1; i < pts.length && i - end <= OFF / STEP; i++)
      if (first[i]! >= 0) {
        end = i;
        on++;
      }
    if ((end - k) * STEP >= REVISIT && on >= DENSE * (end - k + 1)) {
      // It turned round where the line just was: the far point is half-way back to the sample it met.
      const turned = k - latest[k]! <= skip + 4;
      let start = turned ? Math.max(free, Math.round((k + latest[k]!) / 2)) : k;
      const back = dist(pts[start]!, pts[end]!) > 2 * SAME_PATH && first[end]! < start;
      if (!back) {
        // The wandering began before the track first crossed itself: as far back as it was already on this ground.
        start = k;
        while (start > Math.max(free, k - skip) && around(pts[start - 1]!).some((j) => j >= k && j <= end)) start--;
      }
      stretches.push({ start, met: k, end, back });
      free = end;
    }
    k = end;
  }
  return { pts, first, stretches };
}

/** The line with each stretch, its two ends included, replaced by what `instead` gives. The line itself when
 *  there is none. */
function replaced(
  line: readonly XY[],
  stretches: readonly Revisit[],
  instead: (stretch: Revisit, part: (from: number, to: number) => XY[]) => XY[],
): readonly XY[] {
  if (!stretches.length) return line;
  const along = distances(line);
  const length = along.at(-1) ?? 0;
  const at = (sample: number): number => Math.min(sample * STEP, length);
  /** The line between two samples, either way round. */
  const part = (from: number, to: number): XY[] => {
    const piece = between(line, along, at(Math.min(from, to)), at(Math.max(from, to)));
    return to < from ? piece.reverse() : piece;
  };
  const out: XY[] = [];
  let from = -1;
  for (const stretch of stretches) {
    out.push(...line.filter((_, i) => along[i]! > from && along[i]! < at(stretch.start)), ...instead(stretch, part));
    from = at(stretch.end);
  }
  return [...out, ...line.filter((_, i) => along[i]! > from)];
}

/** The line through the mean of each stretch where the receiver wandered: one point where it stayed on the
 *  spot, one more for every MEAN metres it got across meanwhile. */
function settled(line: readonly XY[]): readonly XY[] {
  const { pts, stretches } = revisits(line);
  return replaced(
    line,
    stretches.filter((s) => !s.back),
    ({ start, end }) => {
      const count = Math.max(1, Math.round(dist(pts[start]!, pts[end]!) / MEAN));
      const size = end - start + 1;
      return Array.from({ length: count }, (_, c): XY => {
        const chunk = pts.slice(start + Math.floor((c * size) / count), start + Math.floor(((c + 1) * size) / count));
        return [
          chunk.reduce((sum, p) => sum + p[0], 0) / chunk.length,
          chunk.reduce((sum, p) => sum + p[1], 0) / chunk.length,
        ];
      });
    },
  );
}

/** The line with each way back laid on the line it goes back along, point for point: drawn, they are one. */
function retraced(line: readonly XY[]): readonly XY[] {
  const { first, stretches } = revisits(line);
  return replaced(
    line,
    stretches.filter((s) => s.back),
    ({ start, met, end }, part) => {
      const out: XY[] = [];
      let from = start === met ? first[met]! : start;
      let at = from;
      let last = met;
      for (let i = met; i <= end; i++) {
        const to = first[i]!;
        if (to < 0) continue;
        // Far along the earlier line for the steps taken: it crossed to another part of it (past a loop, a
        // spur). Less than CROSSING is the same part, met a little off.
        if (Math.abs(to - at) > Math.max(3 * (i - last) + 8, CROSSING / STEP)) {
          out.push(...part(from, at));
          from = to;
        }
        at = to;
        last = i;
      }
      return [...out, ...part(from, at)];
    },
  );
}

/** Whether the line turns by more than 120° at `b`. */
function turnsBack(a: XY, b: XY, c: XY): boolean {
  const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], c[0] - b[0], c[1] - b[1]];
  return ux * vx + uy * vy < -0.5 * Math.hypot(ux, uy) * Math.hypot(vx, vy);
}

/** Where the line turns back on itself again and again, as [first, last] indices with MEAN of line around. */
function scribbles(line: readonly XY[]): [first: number, last: number][] {
  const along = distances(line);
  const spans: [number, number][] = [];
  let run: number[] = [];
  const close = (): void => {
    const [first, last] = [run[0], run.at(-1)];
    if (run.length >= 3 && first !== undefined && last !== undefined) {
      let a = first;
      let b = last;
      while (a > 0 && along[first]! - along[a]! < MEAN) a--;
      while (b < line.length - 1 && along[b]! - along[last]! < MEAN) b++;
      const before = spans.at(-1);
      if (before && a <= before[1]) before[1] = b;
      else spans.push([a, b]);
    }
    run = [];
  };
  for (let i = 1; i < line.length - 1; i++) {
    if (!turnsBack(line[i - 1]!, line[i]!, line[i + 1]!)) continue;
    const previous = run.at(-1);
    if (previous !== undefined && along[i]! - along[previous]! > SCRIBBLE_GAP) close();
    run.push(i);
  }
  close();
  return spans;
}

/** A scribble as its running mean. An end the line goes on from stays where it is; the track's own end is free. */
function mean(span: readonly XY[], freeStart: boolean, freeEnd: boolean): readonly XY[] {
  const pts = samples(span);
  const sumX = [0];
  const sumY = [0];
  for (const [x, y] of pts) {
    sumX.push(sumX.at(-1)! + x);
    sumY.push(sumY.at(-1)! + y);
  }
  const reach = MEAN / STEP;
  const last = pts.length - 1;
  const out = pts.map((_, k): XY => {
    const half = Math.min(reach, freeStart ? reach : k, freeEnd ? reach : last - k);
    const [a, b] = [Math.max(0, k - half), Math.min(last, k + half) + 1];
    return [(sumX[b]! - sumX[a]!) / (b - a), (sumY[b]! - sumY[a]!) / (b - a)];
  });
  return simplifyPath(out, STEP);
}

/** The line with each scribble read as its mean. The line itself when it has none. */
function unscribbled(line: readonly XY[]): readonly XY[] {
  // What is left of a cloud of fixes takes more than one pass to shrink to a point.
  for (let pass = 0; pass < 4; pass++) {
    const spans = scribbles(line);
    if (!spans.length) break;
    const out: XY[] = [];
    let from = 0;
    for (const [a, b] of spans) {
      out.push(...line.slice(from, a), ...mean(line.slice(a, b + 1), a === 0, b === line.length - 1));
      from = b + 1;
    }
    line = [...out, ...line.slice(from)];
  }
  return line;
}

/** A recorded track as the way to draw and to follow, each part still one line from its start to its end.
 *  Where the receiver wandered (a belay, a wall) the line takes its mean, and a way back along the way out
 *  lies on it exactly. A line drawn by hand or a clean track comes back as it is. */
export function tidyTrack(parts: readonly (readonly LngLat[])[]): LngLat[][] {
  return parts.map((part): LngLat[] => {
    const origin = part[0];
    if (!origin || part.length < 4) return [...part];
    const kx = 111320 * Math.cos((origin[1] * Math.PI) / 180);
    const ky = 110574;
    const line = part.map(([lng, lat]): XY => [(lng - origin[0]) * kx, (lat - origin[1]) * ky]);
    // The way back last: it is laid on a line that is already clean.
    const tidy = retraced(unscribbled(settled(line)));
    if (tidy === line) return [...part];
    return tidy
      .map(([x, y]): LngLat => [
        Math.round((origin[0] + x / kx) * 1e6) / 1e6,
        Math.round((origin[1] + y / ky) * 1e6) / 1e6,
      ])
      .filter((p, i, all) => p[0] !== all[i - 1]?.[0] || p[1] !== all[i - 1]?.[1]);
  });
}

const read = new WeakMap<DocGeometry, LngLat[][]>();

/** A document's line as the app draws and follows it: its parts, tidied (`tidyTrack`), each line read once. */
// shortcut: read on the page, for the one line that is open; the lines all over the map, line.gpx and the
// watches get the track as stored. Tidy it where the server keeps it (geo.rs) when one of them needs it.
export function trackParts(line: DocGeometry | null | undefined): LngLat[][] {
  if (!line) return [];
  let parts = read.get(line);
  if (!parts) read.set(line, (parts = tidyTrack(lineParts(line))));
  return parts;
}

/** Where the line on the map comes from: a GPS track someone recorded, the line of the topo, or a rough sketch. */
export type LineKind = 'track' | 'topo' | 'sketch';

// Measured on 1,500 lines of each kind (December 2026): points sit 51 m apart on average on a Camptocamp outing's track
// and 69 m on a route's line; past 150 m a line is a few clicks (20 % of Camptocamp's routes, 1 % of Skitour's outings).
const SKETCH_GAP = 150;

/** What the line drawn for `doc` is, or null when it has none. A track or topo line drawn in a few clicks is a sketch:
 *  it gives the way, not where to put one's feet. */
export function lineKind(
  doc: { kind: string } & Pick<Partial<DocDetail>, 'line' | 'line_from' | 'source'>,
): LineKind | null {
  const parts = trackParts(doc.line);
  if (!parts.length) return null;
  // Drawn by cartographers: few points on a straight stretch is the simplification, not a sketch.
  const mapped = ['swisstopo', 'skitourenguru', 'geotrek', 'schweizmobil', 'osm'].includes(doc.source ?? '');
  if (!mapped && pointGap(parts) > SKETCH_GAP) return 'sketch';
  return (doc.line_from ? doc.line_from.kind : doc.kind) === 'outing' ? 'track' : 'topo';
}
