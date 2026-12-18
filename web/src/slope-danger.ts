// The day's avalanche danger on each slope: the level a bulletin gives one face (an aspect, a height, an hour),
// Werner Munter's steepness limit for that level, and the pixels of a danger:// tile (terrain-worker.ts draws them).
// Each pixel takes the bulletin of the warning region it lies in: EAWS's region tiles (Mapbox vector tiles) are
// read into outlines here and filled pixel by pixel, so a border between two massifs is drawn where it runs.
import type { Bulletin, Elevation, Problem } from './avalanche.ts';
import type { Aspect, Grid, Rgb, Rgba } from './geo.ts';
import { ASPECTS } from './geo.ts';

/** The danger levels 1 to 5, by the word a bulletin (CAAML) writes for them. */
export const DANGER_LEVEL: Readonly<Record<string, number>> = {
  low: 1,
  moderate: 2,
  considerable: 3,
  high: 4,
  very_high: 5,
};
/** The levels' colours, avalanche.report's, as the regions are tinted (avalanche.ts). */
export const LEVEL_RGB: readonly Rgb[] = [
  [204, 255, 102],
  [255, 255, 0],
  [255, 153, 0],
  [255, 0, 0],
  [0, 0, 0],
];
/** Slopes this steep and steeper are painted: below, slab avalanches hardly start, and the map stays readable. */
export const PAINT_FROM = 20;

/** Werner Munter's reduction method, simplified to its rule of thumb: at level 1 to 5, leave out slopes steeper
 *  than 45, 40, 35, 30, 25 degrees. */
export const munterLimit = (level: number): number => 50 - 5 * level;

/** What a bulletin says of one face. `where`: inside the aspects and heights it names, outside them (one level
 *  less is counted there), or everywhere when it names none. `problems`: those it places on this face. */
export interface FaceDanger {
  level: number;
  where: 'critical' | 'outside' | 'everywhere';
  problems: Problem[];
}

// A problem that warns of nothing in particular puts the danger nowhere.
const QUIET = new Set(['favourable_situation', 'no_distinct_avalanche_problem']);
const metres = (v?: string): number | null => (v && /^\d+$/.test(v) ? Number(v) : null);
// Above `lowerBound`, below `upperBound`. "treeline" has no number: no limit, which counts more ground, never less.
function inBand(e: Elevation | undefined, m: number): boolean {
  const [lo, hi] = [metres(e?.lowerBound), metres(e?.upperBound)];
  return (lo === null || m >= lo) && (hi === null || m < hi);
}
const faces = (aspects: readonly string[] | undefined, a: Aspect): boolean => !aspects?.length || aspects.includes(a);
const named = (aspects: readonly string[] | undefined): boolean => !!aspects?.length && aspects.length < 8;

/** How a bulletin reads, in the morning or the afternoon (`pm`), for the face of `aspect` at `ele` metres: null
 *  where it rates nothing. The level is its rating for that height, or the level of the problems it places on the
 *  face; on a face it leaves out of its problems (or of the aspects its ratings carry, as Météo-France's BERA
 *  does), one level less, never below 1. */
export function dangerOn(b: Bulletin, pm: boolean): (aspect: Aspect, ele: number) => FaceDanger | null {
  const now = (p?: string): boolean => !p || p === 'all_day' || p === (pm ? 'later' : 'earlier');
  const ratings = (b.dangerRatings ?? []).filter((r) => now(r.validTimePeriod) && DANGER_LEVEL[r.mainValue]);
  const problems = (b.avalancheProblems ?? []).filter((p) => now(p.validTimePeriod) && !QUIET.has(p.problemType));
  const level = (word?: string): number => DANGER_LEVEL[word ?? ''] ?? 0;
  return (aspect, ele) => {
    // The ratings for this height; a height none covers takes the highest of them all.
    const atHeight = ratings.filter((r) => inBand(r.elevation, ele));
    const here = atHeight.length ? atHeight : ratings;
    if (!here.length) return null;
    const top = Math.max(...here.map((r) => level(r.mainValue)));
    const lower: FaceDanger = { level: Math.max(1, top - 1), where: 'outside', problems: [] };
    if (problems.length) {
      const on = problems.filter((p) => faces(p.aspects, aspect) && inBand(p.elevation, ele));
      if (!on.length) return lower;
      return { level: Math.max(...on.map((p) => level(p.dangerRatingValue) || top)), where: 'critical', problems: on };
    }
    if (!here.some((r) => named(r.aspects))) return { level: top, where: 'everywhere', problems: [] };
    const facing = here.filter((r) => faces(r.aspects, aspect));
    if (!facing.length) return lower;
    return { level: Math.max(...facing.map((r) => level(r.mainValue))), where: 'critical', problems: [] };
  };
}

/** The level of a face as a lookup by aspect index (into ASPECTS) and whole metres, each worked out once: a tile
 *  asks the same few hundred heights of its region thousands of times. 0 where the bulletin rates nothing. */
export function levelTable(
  face: (aspect: Aspect, ele: number) => FaceDanger | null,
): (a: number, ele: number) => number {
  const TOP = 9000;
  const known = new Uint8Array(ASPECTS.length * TOP); // the level plus one, 0 until asked
  return (a, ele) => {
    const m = Math.min(TOP - 1, Math.max(0, Math.round(ele)));
    const at = a * TOP + m;
    known[at] ||= (face(ASPECTS[a] ?? 'N', m)?.level ?? 0) + 1;
    return known[at]! - 1;
  };
}

// Stripes over a slope too steep for its level: dark ones, white over level 5's black.
const HATCH: Rgb = [40, 24, 48];
const HATCH_LIGHT: Rgb = [255, 255, 255];

/** A danger:// tile `size` pixels wide: each pixel PAINT_FROM degrees or steeper in the colour of its face's level
 *  (`levelAt` its region's index, its aspect's index and its height; 0 leaves it clear), striped where it is
 *  steeper than Munter's limit for that level. `regions` gives each pixel's region plus one, 0 for none. */
export function dangerRGBA(
  slopes: Grid,
  aspects: Uint8Array,
  dem: Grid,
  regions: Uint16Array,
  size: number,
  levelAt: (region: number, aspect: number, ele: number) => number,
): Rgba {
  const out = new Uint8ClampedArray(slopes.length * 4);
  for (let y = 0, i = 0; y < size; y++)
    for (let x = 0; x < size; x++, i++) {
      const s = slopes[i]!;
      const r = regions[i]!;
      if (s < PAINT_FROM || !r) continue;
      const level = levelAt(r - 1, aspects[i]!, dem[i]!);
      const rgb = LEVEL_RGB[level - 1];
      if (!rgb) continue;
      // Diagonal stripes, 2 pixels in 8: a tile is 512 wide, so they run on across its edges.
      const c = s > munterLimit(level) && (x + y) % 8 < 2 ? (level === 5 ? HATCH_LIGHT : HATCH) : rgb;
      out[i * 4] = c[0];
      out[i * 4 + 1] = c[1];
      out[i * 4 + 2] = c[2];
      out[i * 4 + 3] = 255;
    }
  return out;
}

// ---- EAWS's region tiles ----

/** A warning region of a region tile: its id ("FR-03", "CH-4113"), the days it is in force (YYYY-MM-DD, null: no
 *  limit) and its outline, rings of x, y in the tile's units. */
export interface RegionShape {
  id: string;
  start: string | null;
  end: string | null;
  rings: number[][];
}

interface Cursor {
  more(): boolean;
  varint(): number;
  bytes(n: number): Uint8Array;
}
function cursor(buf: Uint8Array): Cursor {
  let at = 0;
  return {
    more: () => at < buf.length,
    varint() {
      let v = 0;
      for (let shift = 0; ; shift += 7) {
        const b = buf[at++];
        if (b === undefined) throw new Error('region tile cut short');
        v += (b & 0x7f) * 2 ** shift;
        if (b < 0x80) return v;
      }
    },
    bytes(n) {
      if (at + n > buf.length) throw new Error('region tile cut short');
      return buf.subarray(at, (at += n));
    },
  };
}
// A protobuf message's fields in order: a varint as its number, anything else as its bytes.
function fields(buf: Uint8Array): [number, number | Uint8Array][] {
  const c = cursor(buf);
  const out: [number, number | Uint8Array][] = [];
  while (c.more()) {
    const tag = c.varint();
    const wire = tag & 7;
    if (wire !== 0 && wire !== 1 && wire !== 2 && wire !== 5) throw new Error('not a vector tile');
    out.push([tag >>> 3, wire === 0 ? c.varint() : c.bytes(wire === 2 ? c.varint() : wire === 1 ? 8 : 4)]);
  }
  return out;
}
function packed(buf: Uint8Array): number[] {
  const c = cursor(buf);
  const out: number[] = [];
  while (c.more()) out.push(c.varint());
  return out;
}
const text = (b: number | Uint8Array): string => (typeof b === 'number' ? '' : new TextDecoder().decode(b));
const zigzag = (n: number): number => (n % 2 ? -(n + 1) / 2 : n / 2);

// A feature's geometry commands as rings: MoveTo starts one, LineTo goes on, ClosePath ends it.
function ringsOf(cmds: readonly number[]): number[][] {
  const rings: number[][] = [];
  let ring: number[] = [];
  let [x, y] = [0, 0];
  for (let i = 0; i < cmds.length;) {
    const cmd = cmds[i++] ?? 0;
    const [id, count] = [cmd & 7, cmd >>> 3];
    if (id === 7 || id === 1) {
      if (ring.length) rings.push(ring);
      ring = [];
      if (id === 7) continue;
    }
    for (let k = 0; k < count; k++) {
      x += zigzag(cmds[i++] ?? 0);
      y += zigzag(cmds[i++] ?? 0);
      ring.push(x, y);
    }
  }
  if (ring.length) rings.push(ring);
  return rings;
}

/** The warning regions in force on `date` (YYYY-MM-DD) in one of EAWS's region tiles, and the tile's width in its
 *  own units. Regions change every autumn and the tiles keep the old ones beside the new. */
export function regionsInForce(tile: Uint8Array, date: string): { extent: number; regions: RegionShape[] } {
  let extent = 4096;
  const regions: RegionShape[] = [];
  for (const [n, layer] of fields(tile)) {
    if (n !== 3 || typeof layer === 'number') continue;
    const parts = fields(layer);
    if (!parts.some(([k, v]) => k === 1 && text(v) === 'micro-regions')) continue;
    const keys = parts.filter(([k]) => k === 3).map(([, v]) => text(v));
    // Only text values are read: the id and the dates.
    const values = parts
      .filter(([k]) => k === 4)
      .map(([, v]) => (typeof v === 'number' ? '' : text(fields(v).find(([k]) => k === 1)?.[1] ?? 0)));
    extent = Number(parts.find(([k]) => k === 5)?.[1] ?? extent);
    for (const [k, feature] of parts) {
      if (k !== 2 || typeof feature === 'number') continue;
      const f = fields(feature);
      const props: Record<string, string> = {};
      const tags = packed((f.find(([j]) => j === 2)?.[1] as Uint8Array | undefined) ?? new Uint8Array());
      for (let t = 0; t + 1 < tags.length; t += 2) props[keys[tags[t]!] ?? ''] = values[tags[t + 1]!] ?? '';
      const geometry = f.find(([j]) => j === 4)?.[1];
      if (!props.id || f.find(([j]) => j === 3)?.[1] !== 3 || typeof geometry !== 'object') continue; // polygons only
      const start = props.start_date || null;
      const end = props.end_date || null;
      if ((start && start > date) || (end && end <= date)) continue;
      regions.push({ id: props.id, start, end, rings: ringsOf(packed(geometry)) });
    }
  }
  return { extent, regions };
}

/** Which region each pixel of a terrain tile `size` wide lies in: its index in `regions` plus one, 0 for none.
 *  The outlines are in the units of a region tile `extent` wide that holds the terrain tile as its part (qx, qy)
 *  of `parts` × `parts`. A pixel goes by its centre; rings by the even-odd rule, so a hole stays a hole. */
export function regionGrid(
  regions: readonly { rings: number[][] }[],
  extent: number,
  size: number,
  parts: number,
  qx: number,
  qy: number,
): Uint16Array {
  const out = new Uint16Array(size * size);
  const step = extent / parts / size;
  const [u0, v0] = [qx * size * step, qy * size * step];
  const xs: number[] = [];
  regions.forEach(({ rings }, n) => {
    // The edges that reach the tile's rows; those left of the tile still count each crossing.
    const edges: number[] = [];
    for (const ring of rings)
      for (let i = 0, j = ring.length - 2; i + 1 < ring.length; j = i, i += 2) {
        const [x0, y0, x1, y1] = [ring[j]!, ring[j + 1]!, ring[i]!, ring[i + 1]!];
        if (Math.max(y0, y1) >= v0 && Math.min(y0, y1) <= v0 + size * step) edges.push(x0, y0, x1, y1);
      }
    if (!edges.length) return;
    for (let py = 0; py < size; py++) {
      const v = v0 + (py + 0.5) * step;
      xs.length = 0;
      for (let e = 0; e < edges.length; e += 4) {
        const [x0, y0, x1, y1] = [edges[e]!, edges[e + 1]!, edges[e + 2]!, edges[e + 3]!];
        if (y0 <= v !== y1 <= v) xs.push(x0 + ((v - y0) * (x1 - x0)) / (y1 - y0));
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const from = Math.min(size, Math.max(0, Math.ceil((xs[k]! - u0) / step - 0.5)));
        const to = Math.min(size, Math.max(0, Math.ceil((xs[k + 1]! - u0) / step - 0.5)));
        if (to > from) out.fill(n + 1, py * size + from, py * size + to);
      }
    }
  });
  return out;
}
