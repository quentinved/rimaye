// Contour lines from the terrain, as the vector tiles MapLibre draws: traced on a terrain tile by marching
// squares, joined into lines, thinned, and written in the Mapbox Vector Tile format (one layer, `contours`).
import type { Grid } from './geo.ts';

/** The lines of one height, each a flat list of x, y in the tile's pixels (0 at the tile's edge). */
export type Contours = Map<number, number[][]>;

/** Metres between two contours, and between two thicker, labelled ones, for a tile zoom: about three pixels
 *  apart on a 45° slope, as on a 1:25 000 sheet at zoom 14. */
export function contourInterval(z: number): { step: number; index: number } {
  if (z >= 14) return { step: 10, index: 50 };
  if (z === 13) return { step: 20, index: 100 };
  if (z === 12) return { step: 50, index: 250 };
  if (z === 11) return { step: 100, index: 500 };
  return { step: 200, index: 1000 };
}

/** The grid at half its resolution, each height the mean of four: contours smoothed over a few metres lose nothing
 *  from it, and cost a quarter. `side` must be even. */
export function halve(dem: Grid, side: number): Grid {
  const half = side / 2;
  const out = new Float32Array(half * half);
  for (let j = 0; j < half; j++)
    for (let i = 0; i < half; i++) {
      const k = 2 * j * side + 2 * i;
      out[j * half + i] = (dem[k]! + dem[k + 1]! + dem[k + side]! + dem[k + side + 1]!) / 4;
    }
  return out;
}

/** The terrain with its cliffs (steeper than `steepest` degrees) left out: there the map draws rock, and ten
 *  contours in a few pixels would only read as a dark smear, so lines stop at the foot of the wall as on a
 *  Swiss sheet. `cell`: metres between two heights. */
export function withoutCliffs(dem: Grid, side: number, cell: number, steepest = 52): Grid {
  const out = Float32Array.from(dem);
  const most = Math.tan((steepest * Math.PI) / 180) * 2 * cell; // the height step across two cells
  for (let j = 1; j < side - 1; j++)
    for (let i = 1; i < side - 1; i++) {
      const k = j * side + i;
      const dx = dem[k + 1]! - dem[k - 1]!;
      const dy = dem[k + side]! - dem[k - side]!;
      if (dx * dx + dy * dy > most * most) out[k] = NaN;
    }
  return out;
}

/**
 * Traces every contour `step` metres apart over a padded terrain tile: `side` × `side` heights with `pad` of them
 * beyond each edge, a height standing for its pixel's centre. Lines run on past the edge by `reach` pixels, so a
 * line is unbroken where two tiles meet. NaN (no data) cuts the lines through it.
 */
export function traceContours(dem: Grid, side: number, pad: number, step: number, reach = 2): Contours {
  const from = Math.max(0, pad - reach);
  const to = Math.min(side - 1, side - pad + reach);
  const at = (i: number, j: number): number => dem[j * side + i]!;
  // A crossing sits on a cell's edge: the edge from (i, j) to the right is 2(j·side + i), the one down from it + 1.
  const point = (edge: number, level: number): [number, number] => {
    const down = edge & 1;
    const k = edge >> 1;
    const i = k % side;
    const j = (k - i) / side;
    const a = at(i, j);
    const b = down ? at(i, j + 1) : at(i + 1, j);
    const t = (level - a) / (b - a);
    return [i + (down ? 0 : t) - pad + 0.5, j + (down ? t : 0) - pad + 0.5];
  };
  const segments = new Map<number, number[]>(); // level → edge pairs
  for (let j = from; j < to; j++)
    for (let i = from; i < to; i++) {
      const tl = at(i, j);
      const tr = at(i + 1, j);
      const br = at(i + 1, j + 1);
      const bl = at(i, j + 1);
      const lo = Math.min(tl, tr, br, bl);
      const hi = Math.max(tl, tr, br, bl);
      if (!(hi > lo)) continue; // flat, or a NaN corner
      const top = 2 * (j * side + i);
      const left = top + 1;
      const bottom = 2 * ((j + 1) * side + i);
      const right = 2 * (j * side + i + 1) + 1;
      for (let level = Math.floor(lo / step + 1) * step; level <= hi; level += step) {
        // A corner exactly on the level counts as above it, so a line never passes through a corner twice.
        const c = (tl >= level ? 8 : 0) | (tr >= level ? 4 : 0) | (br >= level ? 2 : 0) | (bl >= level ? 1 : 0);
        if (c === 0 || c === 15) continue;
        let list = segments.get(level);
        if (!list) segments.set(level, (list = []));
        const centreUp = (tl + tr + br + bl) / 4 >= level;
        switch (c) {
          case 1:
          case 14:
            list.push(left, bottom);
            break;
          case 2:
          case 13:
            list.push(bottom, right);
            break;
          case 3:
          case 12:
            list.push(left, right);
            break;
          case 4:
          case 11:
            list.push(top, right);
            break;
          case 6:
          case 9:
            list.push(top, bottom);
            break;
          case 7:
          case 8:
            list.push(left, top);
            break;
          case 5: // a saddle: the centre says which corners the low ground joins
            if (centreUp) list.push(left, top, bottom, right);
            else list.push(left, bottom, top, right);
            break;
          case 10:
            if (centreUp) list.push(top, right, left, bottom);
            else list.push(left, top, bottom, right);
            break;
        }
      }
    }
  const out: Contours = new Map();
  for (const [level, pairs] of segments)
    out.set(
      level,
      joinSegments(pairs).map((edges) => thin(edges.flatMap((e) => point(e, level)))),
    );
  return out;
}

/** Joins segments given as pairs of edge ids into the longest runs: each edge is shared by at most two. */
function joinSegments(pairs: readonly number[]): number[][] {
  const ends = new Map<number, number[]>(); // edge → the segments touching it
  const n = pairs.length / 2;
  for (let s = 0; s < n; s++)
    for (const e of [pairs[2 * s]!, pairs[2 * s + 1]!]) {
      const list = ends.get(e);
      if (list) list.push(s);
      else ends.set(e, [s]);
    }
  const used = new Uint8Array(n);
  const other = (s: number, e: number): number => (pairs[2 * s] === e ? pairs[2 * s + 1]! : pairs[2 * s]!);
  const walk = (from: number, edge: number, line: number[]): void => {
    let s = from;
    let e = edge;
    for (;;) {
      const next = ends.get(e)?.find((t) => t !== s && !used[t]);
      if (next === undefined) return;
      used[next] = 1;
      e = other(next, e);
      line.push(e);
      s = next;
    }
  };
  const lines: number[][] = [];
  for (let s = 0; s < n; s++) {
    if (used[s]) continue;
    used[s] = 1;
    const a = pairs[2 * s]!;
    const b = pairs[2 * s + 1]!;
    const forward = [a, b];
    walk(s, b, forward);
    const back: number[] = [];
    walk(s, a, back);
    lines.push([...back.reverse(), ...forward]);
  }
  return lines;
}

/** Drops the points of a flat x, y list that stray less than `tolerance` pixels from the line (Douglas–Peucker). */
export function thin(xy: readonly number[], tolerance = 0.25): number[] {
  const n = xy.length / 2;
  if (n < 3) return [...xy];
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = xy[2 * a]!;
    const ay = xy[2 * a + 1]!;
    const dx = xy[2 * b]! - ax;
    const dy = xy[2 * b + 1]! - ay;
    const len = Math.hypot(dx, dy);
    let far = -1;
    let most = tolerance;
    for (let k = a + 1; k < b; k++) {
      const px = xy[2 * k]! - ax;
      const py = xy[2 * k + 1]! - ay;
      const d = len > 0 ? Math.abs(px * dy - py * dx) / len : Math.hypot(px, py);
      if (d > most) [far, most] = [k, d];
    }
    if (far < 0) continue;
    keep[far] = 1;
    stack.push([a, far], [far, b]);
  }
  const out: number[] = [];
  for (let k = 0; k < n; k++) if (keep[k]) out.push(xy[2 * k]!, xy[2 * k + 1]!);
  return out;
}

// Protocol buffers, as much of them as a vector tile of lines needs.
function varint(out: number[], v: number): void {
  while (v > 127) {
    out.push((v % 128) | 128);
    v = Math.floor(v / 128);
  }
  out.push(v);
}
const zigzag = (v: number): number => (v < 0 ? -2 * v - 1 : 2 * v);
function field(out: number[], key: number, bytes: readonly number[] | Uint8Array): void {
  varint(out, key);
  varint(out, bytes.length);
  for (const b of bytes) out.push(b);
}

/**
 * The contours of a tile `size` pixels wide as a Mapbox Vector Tile: layer `contours`, a line per run with
 * `ele` (metres) and `idx` (1 on the thicker, labelled heights, every `index` metres).
 */
export function contourTile(lines: Contours, size: number, index: number, extent = 4096): Uint8Array {
  const scale = extent / size;
  const levels = [...lines.keys()];
  const layer: number[] = [];
  varint(layer, 120); // version
  varint(layer, 2);
  field(layer, 10, new TextEncoder().encode('contours'));
  levels.forEach((level, at) => {
    const idx = level % index === 0 ? 1 : 0;
    for (const run of lines.get(level)!) {
      const geometry: number[] = [];
      let [cx, cy, count] = [0, 0, 0];
      const moves: number[] = [];
      for (let k = 0; k < run.length; k += 2) {
        const x = Math.round(run[k]! * scale);
        const y = Math.round(run[k + 1]! * scale);
        if (count && x === cx && y === cy) continue; // the same point once rounded
        moves.push(zigzag(x - cx), zigzag(y - cy));
        [cx, cy] = [x, y];
        count++;
      }
      if (count < 2) continue;
      varint(geometry, 9); // MoveTo, one point
      varint(geometry, moves[0]!);
      varint(geometry, moves[1]!);
      varint(geometry, 2 | ((count - 1) << 3)); // LineTo, the rest
      for (const m of moves.slice(2)) varint(geometry, m);
      const tags: number[] = [];
      for (const v of [0, 2 + at, 1, idx]) varint(tags, v); // ele → its height, idx → 0 or 1
      const feature: number[] = [];
      field(feature, 18, tags);
      varint(feature, 24); // type: line
      varint(feature, 2);
      field(feature, 34, geometry);
      field(layer, 18, feature);
    }
  });
  for (const key of ['ele', 'idx']) field(layer, 26, new TextEncoder().encode(key));
  for (const v of [0, 1]) {
    const value: number[] = [];
    varint(value, 40); // uint
    varint(value, v);
    field(layer, 34, value);
  }
  for (const level of levels) {
    const value: number[] = [];
    varint(value, 48); // sint: heights below the sea exist
    varint(value, zigzag(level));
    field(layer, 34, value);
  }
  varint(layer, 40); // extent
  varint(layer, extent);
  const tile: number[] = [];
  field(tile, 26, layer);
  return Uint8Array.from(tile);
}
