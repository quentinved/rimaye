// The air above a launch, the way a pilot reads a windgram: the wind at each height, how high thermals rise and
// how strong, where cumulus forms, and whether the weather models agree. Pure: test/air.test.ts.
import { aspectLabel } from './geo.ts';
import { angleBetween, cloudBase, compass } from './wind.ts';
import type { Level, Wind } from './wind.ts';
import { height, speed, speedOf, units } from './units.ts';

/** A pressure level at one hour: its height above the sea (m), temperature (°C) and wind (km/h, `dir` from). */
export interface Layer {
  hpa: number;
  alt: number;
  temp: number;
  dir: number;
  avg: number;
}
/** The air above a point at one hour: the ground's height, the temperature and dew point 2 m above it, the sun
 *  reaching it (W/m²), and the levels above it, lowest first. */
export interface Column {
  alt: number;
  temp: number;
  dew: number;
  sun: number;
  layers: readonly Layer[];
}
export interface Thermals {
  /** Where a thermal stops rising (m): the ground when the air does not let it rise at all. */
  top: number;
  /** Where cumulus would form (m). */
  base: number;
  /** The highest a glider can climb: the top, or the cloud base when it is lower. */
  ceiling: number;
  cumulus: boolean;
  /** How fast the air in a thermal rises, m/s: an estimate. A paraglider climbs about 1 m/s slower. */
  lift: number;
}

// Dry air cools 9.8 °C for every kilometre it rises.
const DRY = 0.0098;
// The share of the sunshine that warms the air above dry mountain ground at midday (the rest warms the ground,
// dries it, or is reflected): 0.2 to 0.4 in the literature.
const HEATING = 0.3;

const finite = (l: Layer): boolean => [l.alt, l.temp, l.avg, l.dir].every(Number.isFinite);

/** The levels of a column that are well above the ground (150 m: a level just over it is the ground's own air). */
export const above = (c: Column): Layer[] =>
  c.layers.filter((l) => finite(l) && l.alt > c.alt + 150).sort((a, b) => a.alt - b.alt);

/**
 * How high air warmed to the ground's temperature rises: it cools as it climbs, and stops where it is no warmer
 * than the air around it. The air between the ground and each level is taken to change evenly with height.
 */
export function thermalTop(alt: number, temp: number, layers: readonly Pick<Layer, 'alt' | 'temp'>[]): number {
  let lo = { alt, excess: 0 };
  for (const l of layers) {
    if (l.alt <= alt) continue;
    const excess = temp - DRY * (l.alt - alt) - l.temp;
    // Stopped between the two: where the warmth it carries runs out, along a straight line.
    if (excess <= 0) return lo.alt + (lo.excess > 0 ? lo.excess / (lo.excess - excess) : 0) * (l.alt - lo.alt);
    lo = { alt: l.alt, excess };
  }
  return lo.alt;
}

/** The speed of the air rising in thermals over `depth` metres of warmed air, m/s: Deardorff's convective
 *  velocity, with the heat the air takes from `sun` W/m² of sunshine at `temp` °C. */
export function lift(depth: number, sun: number, temp: number): number {
  if (!(depth > 0) || !(sun > 0)) return 0;
  const flux = (HEATING * sun) / 1100; // K·m/s: the heat flux over the air's heat capacity, ρ·cp ≈ 1.1 kJ/(m³·K)
  return Math.cbrt((9.81 / (temp + 273.15)) * flux * depth);
}

/** The thermals of one hour, or null when the model gives no level above the ground to read them from. */
export function thermals(c: Column): Thermals | null {
  const layers = above(c);
  if (!layers.length || ![c.temp, c.dew].every(Number.isFinite)) return null;
  const top = thermalTop(c.alt, c.temp, layers);
  const base = cloudBase(c.alt, c.temp, c.dew);
  const cumulus = base < top;
  const ceiling = Math.min(top, base);
  return { top, base, ceiling, cumulus, lift: lift(ceiling - c.alt, c.sun, c.temp) };
}

/** The strongest wind between the ground and `ceiling`, and the level just above the ground, km/h. A thermal
 *  drifts with it and the air around it is rough. NaN without a level. */
export function windInLift(c: Column, ceiling: number): number {
  const layers = above(c);
  const inside = layers.filter((l, i) => i === 0 || l.alt <= ceiling);
  return inside.length ? Math.max(...inside.map((l) => l.avg)) : NaN;
}

/** One hour of a day's reading: the hour of the day, the column above, rain (mm) and CAPE (J/kg). */
export interface AirHour {
  h: number;
  col: Column;
  rain: number;
  cape: number;
}
/** What a day's air holds for a flight between 11 and 17 h, when thermals work. */
export interface AirDay {
  /** The hour the thermals reach highest, and those thermals; null when the model gives no profile. */
  best: (Thermals & { h: number }) | null;
  /** The strongest wind among the thermals at that hour, km/h. */
  windAloft: number;
  storms: boolean;
  rain: boolean;
}
const NOON = [11, 17] as const;

export function airDay(hours: readonly AirHour[]): AirDay {
  const day = hours.filter((r) => r.h >= NOON[0] && r.h <= NOON[1]);
  let best: AirDay['best'] = null;
  for (const r of day) {
    const t = thermals(r.col);
    if (t && (!best || t.ceiling > best.ceiling)) best = { ...t, h: r.h };
  }
  const at = best ? day.find((r) => r.h === best.h) : undefined;
  return {
    best,
    windAloft: at && best ? windInLift(at.col, best.ceiling) : NaN,
    storms: day.some((r) => r.cape > 600),
    rain: day.some((r) => r.rain > 0.2),
  };
}

const round100 = (m: number): string => height(m, units(), 100);

/**
 * The day in a few sentences, from the hours the launch check passes (`flyable`, as daySummary gives them) and
 * what the air holds. `ground` is the launch's height; `usual` the verdict of most hours when none fits.
 */
export function airLine(
  day: AirDay,
  { flyable, ground, usual }: { flyable: readonly [from: number, to: number][]; ground: number; usual: string },
): { level: Level; text: string } {
  const longest = [...flyable].sort((a, b) => b[1] - b[0] - (a[1] - a[0]))[0];
  const said: string[] = [
    longest
      ? `Le vent convient à ce décollage de ${longest[0]} à ${longest[1] + 1} h.`
      : `Aucune heure entre 8 et 19 h ne convient à ce décollage\u00a0: ${usual.toLowerCase()} presque toute la journée.`,
  ];
  const t = day.best;
  if (t && t.ceiling - ground < 300)
    said.push('Presque pas de thermiques\u00a0: air stable, un vol calme jusqu’en bas.');
  else if (t && t.cumulus)
    said.push(
      `Thermiques d’environ ${t.lift.toFixed(1)} m/s à ${t.h} h, jusqu’à la base des cumulus vers ${round100(t.base)}.`,
    );
  else if (t)
    said.push(
      `Thermiques d’environ ${t.lift.toFixed(1)} m/s à ${t.h} h, jusqu’à ${round100(t.top)} environ, sans cumulus pour les signaler.`,
    );
  if (day.windAloft > 30)
    said.push(
      `Le vent atteint ${speed(day.windAloft)} dans les thermiques\u00a0: ils dérivent, et l’air est turbulent.`,
    );
  if (day.storms) said.push('Air instable\u00a0: averses ou orages possibles l’après-midi.');
  else if (day.rain) said.push('Pluie ou neige l’après-midi.');
  const level: Level = !longest ? 'bad' : day.storms || day.rain || day.windAloft > 30 ? 'ok' : 'good';
  return { level, text: said.join(' ') };
}

/** One model's afternoon at a launch: the wind there at each hour, with rain (mm) and gusts. */
export interface ModelAfternoon {
  name: string;
  hours: readonly (Wind & { rain: number })[];
}
/** What a model says of the afternoon, for the comparison table. */
export interface ModelSays {
  name: string;
  /** The mean wind, km/h, and where most of it comes from (null in a calm or without directions). */
  avg: number;
  dir: number | null;
  low: number;
  high: number;
  gust: number;
  rain: number;
}

/** A model's afternoon summed up; null when it gave no wind for those hours. */
export function modelSays(m: ModelAfternoon): ModelSays | null {
  const rows = m.hours.filter((r) => Number.isFinite(r.avg));
  if (!rows.length) return null;
  const avgs = rows.map((r) => r.avg);
  let x = 0;
  let y = 0;
  for (const r of rows) {
    if (!Number.isFinite(r.dir)) continue;
    x += r.avg * Math.sin((r.dir * Math.PI) / 180);
    y += r.avg * Math.cos((r.dir * Math.PI) / 180);
  }
  const mean = avgs.reduce((a, b) => a + b, 0) / avgs.length;
  return {
    name: m.name,
    avg: mean,
    // A calm, or winds from every side, has no direction worth comparing.
    dir: mean >= 4 && Math.hypot(x, y) / rows.length >= 2 ? ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360 : null,
    low: Math.min(...avgs),
    high: Math.max(...avgs),
    gust: Math.max(...rows.map((r) => (Number.isFinite(r.gust) ? r.gust : r.avg))),
    rain: rows.reduce((a, r) => a + (Number.isFinite(r.rain) ? r.rain : 0), 0),
  };
}

/** Where the models agree and where they do not, in plain sentences: the afternoon wind, where it comes from,
 *  and rain. Two models or more; fewer give nothing to compare. */
export function agreement(says: readonly ModelSays[]): string[] {
  if (says.length < 2) return [];
  const avgs = says.map((s) => s.avg);
  const lo = Math.round(Math.min(...avgs));
  const hi = Math.round(Math.max(...avgs));
  // Two models a few km/h apart say the same thing to a pilot; at 30 km/h a third apart is a different day.
  const agree = hi - lo <= Math.max(6, 0.35 * hi);
  const out = [
    agree
      ? lo === hi
        ? `Les modèles s’accordent sur le vent de l’après-midi\u00a0: environ ${speed(hi)}.`
        : `Les modèles s’accordent sur le vent de l’après-midi\u00a0: ${speedOf(lo)} à ${speed(hi)}.`
      : `Les modèles divergent sur le vent de l’après-midi\u00a0: ${speedOf(lo)} à ${speed(hi)}.`,
  ];
  const dirs = says.filter((s): s is ModelSays & { dir: number } => s.dir !== null);
  const apart = dirs.some((a) => dirs.some((b) => angleBetween(a.dir, b.dir) > 60));
  if (apart)
    out.push(
      `Ils divergent sur sa direction\u00a0: ${dirs.map((s) => `${aspectLabel(compass(s.dir))} pour ${s.name}`).join(', ')}.`,
    );
  const wet = says.filter((s) => s.rain >= 0.5).length;
  if (wet === says.length) out.push('Tous annoncent de la pluie ou de la neige.');
  else if (wet) out.push(`${wet} sur ${says.length} ${wet > 1 ? 'annoncent' : 'annonce'} de la pluie ou de la neige.`);
  return out;
}
