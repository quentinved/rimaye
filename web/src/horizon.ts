// What the terrain hides of the sky: the skyline around a spot, the hours its sun clears it, the light of the day,
// and where to stand to see the sun or the moon right behind a summit. Pure: the ground comes in as a function.
import { destination } from './geo.ts';
import type { LngLat } from './geo.ts';
import { moonPosition, sunSky } from './sky.ts';
import type { SkyPosition } from './sky.ts';

/** The ground's height in metres at a point `d` metres from where it is read around (a far point may be read off
 *  coarser terrain); NaN where it is not known. */
export type Ground = (lng: number, lat: number, d: number) => number;

/** The skyline around a spot: its elevation angle (degrees) every `step` degrees of azimuth from north. */
export interface Horizon {
  step: number;
  angles: number[];
}

/** Minutes after local midnight, on the clock: [from, to). */
export type Span = [from: number, to: number];

export type Light = 'night' | 'blue' | 'golden' | 'day';

export interface LightSpan {
  light: Light;
  from: number;
  to: number;
}

/** A moment the sun or the moon is right behind a summit, and where to stand then: `d` metres from the top. */
export interface Sighting {
  at: Date;
  stand: LngLat;
  d: number;
}

/** One sitting of the sun or the moon on a summit, rising or setting, moment by moment. */
export interface Alignment {
  body: 'sun' | 'moon';
  rising: boolean;
  sightings: Sighting[];
}

const EARTH_RADIUS = 6371008.8;
// Light bends down along the ground and lifts what is far: 0.13 of the Earth's curve, the surveyors' coefficient.
const REFRACTION_K = 0.13;
/** How far below a level line of sight the ground at `d` metres is, from the curve of the Earth and refraction. */
export const curveDrop = (d: number): number => (d * d * (1 - REFRACTION_K)) / (2 * EARTH_RADIUS);

// Distances along a ray: dense close by, where a few metres of ground make a large angle, sparser far out.
function steps(reach: number, from = 30): number[] {
  const out: number[] = [];
  for (let d = from; d <= reach; d += Math.max(20, d * 0.025)) out.push(d);
  return out;
}

/** The skyline seen from `at`, eyes `eye` metres above sea level, out to `reach` metres. Never lower than the
 *  horizon of a plain at sea level: the ground past `reach` is at least that high. */
export function horizonFrom(ground: Ground, at: LngLat, eye: number, step = 2, reach = 80000): Horizon {
  const ds = steps(reach);
  const dip = -Math.atan(Math.sqrt((2 * Math.max(0, eye) * (1 - REFRACTION_K)) / EARTH_RADIUS));
  const angles: number[] = [];
  for (let az = 0; az < 360; az += step) {
    let best = dip;
    for (const d of ds) {
      const [lng, lat] = destination(at, az, d);
      const e = ground(lng, lat, d);
      if (Number.isFinite(e)) best = Math.max(best, Math.atan2(e - eye - curveDrop(d), d));
    }
    angles.push((best * 180) / Math.PI);
  }
  return { step, angles };
}

/** The skyline's elevation angle (degrees) at an azimuth, between the two read around it. */
export function horizonAt({ step, angles }: Horizon, azimuth: number): number {
  const x = (((azimuth % 360) + 360) % 360) / step;
  const i = Math.floor(x);
  const a = angles[i % angles.length] ?? 0;
  const b = angles[(i + 1) % angles.length] ?? 0;
  return a + (b - a) * (x - i);
}

/** How high a body looks (degrees), the air bending its light: Sæmundsson's formula, most of a degree at the
 *  horizon, nothing overhead. */
export function apparent(altitude: number): number {
  const h = Math.max(-1, altitude);
  return altitude + 1.02 / Math.tan(((h + 10.3 / (h + 5.11)) * Math.PI) / 180) / 60;
}

// The sun's upper edge, half its width above its centre: where a sunrise is counted from.
const SUN_RADIUS = 0.27;

function spans(on: readonly boolean[]): Span[] {
  const out: Span[] = [];
  on.forEach((v, m) => {
    const last = out.at(-1);
    if (v && last && last[1] === m) last[1] = m + 1;
    else if (v) out.push([m, m + 1]);
  });
  return out;
}

/** When the sun shines on a spot on the day of `day` (local clock), minute by minute: over its skyline (`lit`)
 *  and over a flat horizon (`flat`), its top edge counted, as sunrise is. */
export function sunOnSpot(h: Horizon, day: Date, lat: number, lng: number): { lit: Span[]; flat: Span[] } {
  const lit: boolean[] = [];
  const flat: boolean[] = [];
  for (let m = 0; m < 1440; m++) {
    const sun = sunSky(new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, m), lat, lng);
    const top = apparent(sun.altitude) + SUN_RADIUS;
    lit.push(top > horizonAt(h, sun.azimuth));
    flat.push(top > 0);
  }
  return { lit: spans(lit), flat: spans(flat) };
}

/** The light a sun at this altitude (degrees, its centre) gives, as photographers count it: night below -6°, the
 *  blue hour to -4°, the golden hour to 6° above the horizon, then day. */
export const lightOf = (altitude: number): Light =>
  altitude < -6 ? 'night' : altitude < -4 ? 'blue' : altitude < 6 ? 'golden' : 'day';

/** The day of `day` (local clock) as its stretches of light, over a flat horizon. */
export function lightStrip(day: Date, lat: number, lng: number): LightSpan[] {
  const out: LightSpan[] = [];
  for (let m = 0; m < 1440; m++) {
    const light = lightOf(sunSky(new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, m), lat, lng).altitude);
    const last = out.at(-1);
    if (last?.light === light) last.to = m + 1;
    else out.push({ light, from: m, to: m + 1 });
  }
  return out;
}

/** Where to stand to see a body at `azimuth`, `altitude` (as it looks, refraction counted) with the summit `top`
 *  (`topE` metres) right in front of its middle: on the ground along the line from the summit away from the body,
 *  where that line of sight meets it. Null when it meets the ground nearer than `near` metres (on the summit's own
 *  flank or a flat top), not within `reach`, or when farther ground behind the summit hides the body anyway. */
export function standingSpot(
  ground: Ground,
  top: LngLat,
  topE: number,
  azimuth: number,
  altitude: number,
  near = 1000,
  reach = 25000,
  eye = 2,
): Omit<Sighting, 'at'> | null {
  const tan = Math.tan((altitude * Math.PI) / 180);
  const back = (azimuth + 180) % 360;
  let stand: LngLat | null = null;
  let d = 0;
  let standE = 0;
  for (const s of steps(reach, 60)) {
    const at = destination(top, back, s);
    const e = ground(at[0], at[1], s);
    if (!Number.isFinite(e)) return null;
    if (e + eye >= topE - s * tan - curveDrop(s)) {
      [stand, d, standE] = [at, s, e + eye];
      break;
    }
  }
  if (!stand || d < near) return null;
  // Seen from there, the summit at this angle: nothing beyond it may rise higher.
  const angle = (topE - standE - curveDrop(d)) / d;
  for (const s of steps(reach, 60)) {
    const [lng, lat] = destination(top, azimuth, s);
    const e = ground(lng, lat, s);
    if (Number.isFinite(e) && (e - standE - curveDrop(d + s)) / (d + s) >= angle) return null;
  }
  return { stand, d };
}

/** The sittings of the sun or the moon on a summit for `days` days from `from`, low in the sky (`low` to `high`
 *  degrees as it looks), read every `every` minutes; for the moon, only when at least `full` of it is lit. */
export function alignments(
  ground: Ground,
  top: LngLat,
  topE: number,
  body: Alignment['body'],
  from: Date,
  days: number,
  { low = 1, high = 15, every = 4, full = 0.95 } = {},
): Alignment[] {
  const out: Alignment[] = [];
  let current: Alignment | null = null;
  for (let t = from.getTime(); t < from.getTime() + days * 86400000; t += every * 60000) {
    const at = new Date(t);
    const sky: SkyPosition & { lit?: number } =
      body === 'sun' ? sunSky(at, top[1], top[0]) : moonPosition(at, top[1], top[0]);
    const alt = apparent(sky.altitude);
    const rising = sky.azimuth < 180;
    const spot =
      alt >= low && alt <= high && (sky.lit ?? 1) >= full ? standingSpot(ground, top, topE, sky.azimuth, alt) : null;
    if (!spot) {
      current = null;
      continue;
    }
    if (!current || current.rising !== rising) out.push((current = { body, rising, sightings: [] }));
    current.sightings.push({ at, ...spot });
  }
  return out.filter((a) => a.sightings.length > 1);
}
