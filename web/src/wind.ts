// Wind for take-offs: which wind a launch needs and whether a reading fits it. Pure helpers, no DOM
// (tested in test/wind.test.ts). Sectors are bit masks over geo.ts ASPECTS, like the terrain filter's.
import { ASPECTS, aspectLabel, haversine } from './geo.ts';
import type { Aspect, SunPosition } from './geo.ts';
import { height, speed, speedOf, temperature, units } from './units.ts';

export type Level = 'good' | 'ok' | 'bad' | 'unknown';
/** A wind reading or forecast, km/h, `dir` where it comes from in degrees. A value the source did not give is NaN. */
export interface Wind {
  dir: number;
  avg: number;
  gust: number;
}
export interface Verdict {
  level: Level;
  label: string;
}
/** Where the wind comes from, seen from a launch. */
export type Side = 'calm' | 'any' | 'on' | 'cross' | 'behind';
/** A place to take off from: the sectors it takes (`ok`) and must avoid (`nok`) as masks, the way it faces and
 *  its slope in degrees (null when unknown), and whether it is an official site. */
export interface Launch {
  ok: number;
  nok: number;
  facing: number | null;
  slope: number | null;
  alt: number;
  site: boolean;
}
/** One hour of forecast at a launch; `up` is the free-air wind above it. Missing values are NaN. */
export interface Hour extends Wind {
  time: string;
  h: number;
  up: { dir: number; avg: number; alt: number } | null;
  temp: number;
  dew: number;
  cloud: number;
  low: number;
  rain: number;
  cape: number;
  zero: number;
}
export interface Check {
  key: string;
  title: string;
  level: Level | 'info';
  text: string;
  label?: string;
}
export interface LaunchVerdict extends Verdict {
  checks: Check[];
}
export interface Located {
  lon: number;
  lat: number;
  alt: number;
}
export interface Nearest<S> {
  station: S;
  km: number;
  score: number;
}
export interface DaySummary extends Verdict {
  /** Where the wind came from most of the day; null when no reading gives a direction. */
  dir: Aspect | null;
  min: number;
  max: number;
  gust: number;
  flyable: [from: number, to: number][];
}

// km/h, for a paraglider on foot. brisk and gusty are SpotAir's free-flight preset (orange above 15 average or
// 25 in gusts); above maxAvg / maxGust nobody should be laying a wing out.
export const LIMITS = { calm: 3, light: 5, brisk: 15, gusty: 25, maxAvg: 25, maxGust: 35 };

export const sectorOf = (deg: number): number => Math.round((((deg % 360) + 360) % 360) / 45) % 8;
/** The compass point a bearing falls in. */
export const compass = (deg: number): Aspect => ASPECTS[sectorOf(deg)]!;

// "N;O;NO" (FFVL writes west as O) or "N NE" -> mask.
const FRENCH: Record<string, string> = { O: 'W', SO: 'SW', NO: 'NW' };
export function sectorMask(text: string | null | undefined): number {
  return String(text ?? '')
    .toUpperCase()
    .split(/[^A-Z]+/)
    .reduce((mask, s) => {
      const i = (ASPECTS as readonly string[]).indexOf(FRENCH[s] ?? s);
      return i < 0 ? mask : mask | (1 << i);
    }, 0);
}

export type SiteKind = 'takeoff' | 'landing' | 'school';
/** What a flying site is for, from FFVL's list of its uses ("décollage;atterrissage"): one with a take-off
 *  is a take-off. Null when it is none of the three. */
export function siteKind(uses: string | null | undefined): SiteKind | null {
  const text = uses ?? '';
  if (text.includes('décollage')) return 'takeoff';
  if (text.includes('atterrissage')) return 'landing';
  return text.includes('pente-école') ? 'school' : null;
}

const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const USES_IN_ENGLISH: [string, string][] = [
  ['décollage', 'take-off takeoff'],
  ['atterrissage', 'landing'],
  ['pente-école', 'training slope'],
];

/** Whether a flying site goes by what was typed: every word is in its name, its town or its uses, as FFVL
 *  writes them ("décollage;atterrissage") or in English, accents and case aside. */
export function siteNamed(typed: string, site: { name: string; city: string; uses?: string | null }): boolean {
  const uses = site.uses ?? '';
  const english = USES_IN_ENGLISH.filter(([fr]) => uses.includes(fr)).map(([, en]) => en);
  const text = fold([site.name, site.city, uses, ...english].join(' '));
  const words = fold(typed).split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every((w) => text.includes(w));
}

// Mask -> "O–N", "S, O–NO", "toutes directions". Arcs read clockwise.
export function sectorLabel(mask: number): string {
  mask &= 255;
  if (!mask) return '';
  if (mask === 255) return 'toutes directions';
  const arcs: string[] = [];
  for (const [i, start] of ASPECTS.entries()) {
    if (!(mask & (1 << i)) || mask & (1 << ((i + 7) % 8))) continue; // an arc starts after a clear sector
    let j = i;
    while (mask & (1 << ((j + 1) % 8))) j = (j + 1) % 8;
    arcs.push(i === j ? aspectLabel(start) : `${aspectLabel(start)}–${aspectLabel(ASPECTS[j]!)}`);
  }
  return arcs.join(', ');
}

/** The gusts of a reading, or its average when the source gives none. */
export const gustOf = (w: Wind): number => (Number.isFinite(w.gust) ? w.gust : w.avg);

// 0 calm, 1 fine, 2 brisk, 3 strong: the colour of a station on the map.
export function speedClass(avg: number, gust: number = avg): 0 | 1 | 2 | 3 {
  if (avg > LIMITS.maxAvg || gust > LIMITS.maxGust) return 3;
  if (avg > LIMITS.brisk || gust > LIMITS.gusty) return 2;
  return avg < LIMITS.light ? 0 : 1;
}

// Where the wind comes from, seen from the launch: calm (no direction worth reading), any (no orientation
// known), on (a good sector), cross (one sector beside a good one), behind (anything else, or a sector the
// site lists as unfavourable).
function windSide(w: Wind, ok = 0, nok = 0): Side {
  const gust = gustOf(w);
  if (w.avg < LIMITS.calm && gust < 2 * LIMITS.light) return 'calm';
  if (!ok || !Number.isFinite(w.dir)) return 'any';
  const bit = 1 << sectorOf(w.dir);
  const beside = ((ok << 1) | (ok >> 7) | (ok >> 1) | (ok << 7)) & 255;
  return ok & bit ? 'on' : nok & bit || !(beside & bit) ? 'behind' : 'cross';
}

// Does this wind suit a launch that takes the `ok` sectors and must avoid the `nok` ones? `ok` is marginal.
// With no known orientation (ok = 0) only strength is judged.
export function windVerdict(w: Wind | null | undefined, ok = 0, nok = 0): Verdict {
  if (!w || !Number.isFinite(w.avg)) return { level: 'unknown', label: 'Pas de mesure' };
  const gust = gustOf(w);
  if (speedClass(w.avg, gust) === 3) return { level: 'bad', label: 'Trop fort' };
  const brisk = speedClass(w.avg, gust) === 2;
  const light = w.avg < LIMITS.light;
  const side = windSide(w, ok, nok);
  if (side === 'calm') return { level: 'good', label: 'Calme' };
  // Without the launch's side, a wind that is not calm may as well blow from behind: never green.
  if (side === 'any') return { level: 'ok', label: brisk ? 'Fort' : 'Orientation inconnue' };
  // Even a breath of tailwind matters on a launch: light and from behind is marginal, not good.
  if (side === 'behind')
    return light ? { level: 'ok', label: 'Faible, mal orienté' } : { level: 'bad', label: 'Mal orienté' };
  if (light) return { level: 'good', label: 'Faible' };
  if (side === 'cross') return { level: 'ok', label: 'Vent de travers' };
  return brisk ? { level: 'ok', label: 'Fort' } : { level: 'good', label: 'Bon' };
}

// The bearing a set of sectors points to on the whole, or null when they pull apart (N and S) or go all round.
export function maskBearing(mask: number): number | null {
  let x = 0,
    y = 0,
    n = 0;
  for (let i = 0; i < 8; i++) {
    if (!(mask & (1 << i))) continue;
    x += Math.sin((i * Math.PI) / 4);
    y += Math.cos((i * Math.PI) / 4);
    n++;
  }
  return n && Math.hypot(x, y) / n > 0.5 ? ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360 : null;
}

export const angleBetween = (a: number, b: number): number => Math.abs(((a - b + 540) % 360) - 180);

/** The launch a slope makes by itself: it takes the wind from the side it faces. Under 5° the ground has no side. */
export function slopeLaunch(
  slope: number,
  aspect: Aspect | undefined,
): Pick<Launch, 'ok' | 'nok' | 'facing' | 'slope'> {
  const sector = slope >= 5 && aspect ? ASPECTS.indexOf(aspect) : -1;
  return { ok: sector < 0 ? 0 : 1 << sector, nok: 0, facing: sector < 0 ? null : sector * 45, slope };
}

/** A pressure level of the forecast and the altitude it usually sits at, in metres. */
export interface AirLevel {
  hpa: number;
  alt: number;
}
const HIGHEST: AirLevel = { hpa: 500, alt: 5600 };
const AIR_LEVELS: readonly AirLevel[] = [
  { hpa: 900, alt: 1000 },
  { hpa: 850, alt: 1500 },
  { hpa: 800, alt: 1900 },
  { hpa: 700, alt: 3000 },
  { hpa: 600, alt: 4200 },
  HIGHEST,
];
/** The free-air wind that matters to a launch is the one above it: the first level 300 m or more over it. */
export const levelAbove = (alt: number): AirLevel => AIR_LEVELS.find((l) => l.alt >= alt + 300) ?? HIGHEST;

// Hours are keyed as Open-Meteo names them ("2026-11-28T14:00"): the place's time under `offset`, the one offset
// (seconds against UTC) of the whole answer. Past a change of summer time the key is an hour off the wall clock,
// so keys find hours and `wallClock` names them.
export const hourKey = (ms: number, offset: number): string =>
  `${new Date(ms + offset * 1000).toISOString().slice(0, 13)}:00`;
export const keyDate = (key: string, offset: number): Date => new Date(Date.parse(`${key}:00Z`) - offset * 1000);

const clocks = new Map<string, Intl.DateTimeFormat>();
/** The hour of a key as a clock shows it in `zone`, an IANA name ("Europe/Paris"), in the key's own shape. */
export function wallClock(key: string, offset: number, zone: string): string {
  let clock = clocks.get(zone);
  try {
    clock ??= new Intl.DateTimeFormat('en', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  } catch {
    return key; // a zone this browser does not know: the answer's own offset
  }
  clocks.set(zone, clock);
  const at = Object.fromEntries(clock.formatToParts(keyDate(key, offset)).map((p) => [p.type, p.value]));
  return `${at.year}-${at.month}-${at.day}T${at.hour}:${at.minute}`;
}

// How squarely the sun hits a slope (cosine of its angle to the ground), 0 when it is down or behind.
// Flat horizon: a ridge across the valley casts no shadow here.
export function sunOnSlope(sun: SunPosition, facing: number, slope: number): number {
  if (sun.altitude <= 0) return 0;
  const r = Math.PI / 180;
  return Math.max(
    0,
    Math.sin(slope * r) * Math.cos(sun.altitude * r) * Math.cos((sun.azimuth - facing) * r) +
      Math.cos(slope * r) * Math.sin(sun.altitude * r),
  );
}

// Where cumulus would form above a point: 125 m for each degree between temperature and dew point.
export const cloudBase = (alt: number, temp: number, dew: number): number => alt + 125 * Math.max(0, temp - dew);

/** Does this wind invite a launch from this slope? A good launch angle (15 to 35 degrees), daylight, and the
 *  wind coming up the slope (within 45 degrees of the way it faces) at a strength that helps without
 *  fighting: 5 to 15 km/h, gusts under 25 and no more than 15 over the average. Stricter than the launch
 *  card's "good", which also accepts a nil-wind launch: this marks where the wind is on your side. */
export function launchable(slope: number, facing: number, wind: Wind, sun: SunPosition | null): boolean {
  if (!(slope >= 15 && slope <= 35) || (sun !== null && sun.altitude <= 0)) return false;
  if (!(wind.avg >= LIMITS.light && wind.avg <= LIMITS.brisk) || !Number.isFinite(wind.dir)) return false;
  const gust = gustOf(wind);
  return gust <= LIMITS.gusty && gust - wind.avg < 15 && angleBetween(wind.dir, facing) <= 45;
}

// Everything that decides a take-off at one hour, as a checklist; `sun` is where the sun is at that hour.
// The overall level is the worst check's, under that check's label. On an official site the sectors are
// known and the slope is not in question.
export function launchCheck(launch: Launch, hour: Hour | null | undefined, sun: SunPosition | null): LaunchVerdict {
  const checks: Check[] = [];
  const add = (key: string, title: string, level: Check['level'], text: string, label?: string): void =>
    void checks.push({ key, title, level, text, label });
  const from = (deg: number): string => (Number.isFinite(deg) ? aspectLabel(compass(deg)) : '?');
  const n = Math.round;
  if (!hour || !Number.isFinite(hour.avg)) return { level: 'unknown', label: 'Pas de prévision', checks };
  const gust = gustOf(hour);
  const light = hour.avg < LIMITS.light;
  const gentle = launch.slope != null && launch.slope < 15;

  const side = windSide(hour, launch.ok, launch.nok);
  const axis = launch.site ? 'bien orienté pour ce site' : 'dans l’axe de la pente';
  if (side === 'calm') add('dir', 'Direction', 'good', 'Presque pas de vent\u00a0: sa direction ne compte pas');
  else if (side === 'any')
    add(
      'dir',
      'Direction',
      'info',
      `Secteur ${from(hour.dir)}. Aucune orientation de décollage connue ici pour comparer`,
    );
  else if (side === 'on') add('dir', 'Direction', 'good', `Secteur ${from(hour.dir)}\u00a0: ${axis}`);
  else if (side === 'cross')
    add('dir', 'Direction', light ? 'good' : 'ok', `Secteur ${from(hour.dir)}\u00a0: de travers`, 'Vent de travers');
  else
    add(
      'dir',
      'Direction',
      light ? 'ok' : 'bad',
      `Secteur ${from(hour.dir)}\u00a0: vent arrière`,
      light ? 'Léger vent arrière' : 'Mal orienté',
    );

  if (hour.avg > LIMITS.maxAvg)
    add('speed', 'Force', 'bad', `${speed(hour.avg)}\u00a0: trop fort pour décoller`, 'Trop fort');
  else if (hour.avg > LIMITS.brisk)
    add('speed', 'Force', 'ok', `${speed(hour.avg)}\u00a0: fort, la voile monte brutalement`, 'Vent fort');
  else if (!light) add('speed', 'Force', 'good', `${speed(hour.avg)}\u00a0: gonflage facile`);
  else
    add(
      'speed',
      'Force',
      gentle ? 'ok' : 'good',
      `${speed(hour.avg)}\u00a0: pas de vent pour aider, ${gentle ? 'une longue course sur cette pente douce' : 'une course engagée'}`,
      'Pas de vent sur une pente douce',
    );

  if (gust > LIMITS.maxGust) add('gust', 'Rafales', 'bad', `${speed(gust)}\u00a0: trop fortes`, 'Rafales trop fortes');
  else if (gust > LIMITS.gusty || gust - hour.avg >= 15)
    add(
      'gust',
      'Rafales',
      'ok',
      `${speed(gust)}, ${speedOf(gust - hour.avg)} de plus que la moyenne\u00a0: rafaleux`,
      'Rafaleux',
    );
  else add('gust', 'Rafales', 'good', `${speed(gust)}\u00a0: régulier`);

  const up = hour.up;
  if (up && Number.isFinite(up.avg)) {
    const title = `Vent à ${height(up.alt)}`;
    // The wind higher up coming from behind the slope spills over the ridge above it: rotor on the launch.
    if (launch.facing != null && up.avg >= 15 && angleBetween(up.dir, launch.facing) > 100)
      add(
        'aloft',
        title,
        up.avg >= 25 ? 'bad' : 'ok',
        `${from(up.dir)} ${speed(up.avg)}, dans le dos de cette pente\u00a0: elle est sous le vent, rotors probables`,
        'Sous le vent',
      );
    else if (up.avg > 45)
      add(
        'aloft',
        title,
        'bad',
        `${from(up.dir)} ${speed(up.avg)}\u00a0: beaucoup trop fort en altitude`,
        'Trop fort en altitude',
      );
    else if (up.avg > 30)
      add(
        'aloft',
        title,
        'ok',
        `${from(up.dir)} ${speed(up.avg)}\u00a0: fort en altitude, turbulent près des crêtes`,
        'Fort en altitude',
      );
    else add('aloft', title, 'good', `${from(up.dir)} ${speed(up.avg)}\u00a0: calme en altitude`);
  } else if (up)
    // Some models give no wind aloft at all: say what was left out rather than read good without it.
    add(
      'aloft',
      `Vent à ${height(up.alt)}`,
      'info',
      'Absent de cette prévision\u00a0: le côté sous le vent n’est pas vérifié',
    );

  if (!launch.site && launch.slope != null) {
    const deg = `${n(launch.slope)}°`;
    if (launch.slope < 8)
      add(
        'slope',
        'Pente',
        'ok',
        `${deg}\u00a0: presque plat, il faut du vent ou une rupture de pente où courir`,
        'Presque plat',
      );
    else if (launch.slope < 15)
      add('slope', 'Pente', 'ok', `${deg}\u00a0: douce, une longue course avant que ça porte`, 'Pente douce');
    else if (launch.slope <= 35) add('slope', 'Pente', 'good', `${deg}\u00a0: un bon angle de décollage`);
    else if (launch.slope <= 45)
      add('slope', 'Pente', 'ok', `${deg}\u00a0: raide, impossible de s’arrêter une fois lancé`, 'Raide');
    else add('slope', 'Pente', 'bad', `${deg}\u00a0: trop raide pour étaler une voile`, 'Trop raide');
  }

  if (sun) {
    if (sun.altitude < -6) add('sun', 'Lumière', 'bad', 'Nuit', 'Nuit');
    else if (sun.altitude <= 0)
      add(
        'sun',
        'Lumière',
        'ok',
        'Soleil sous l’horizon\u00a0: peu de lumière, et l’air descend le long des pentes',
        'Crépuscule',
      );
    else if (launch.facing == null || launch.slope == null)
      add('sun', 'Lumière', 'info', `Soleil à ${n(sun.altitude)}° de hauteur, côté ${from(sun.azimuth)}`);
    else if (sunOnSlope(sun, launch.facing, launch.slope) > 0.15)
      add('sun', 'Soleil sur la pente', 'good', 'Au soleil\u00a0: la brise devrait remonter la pente');
    else
      add(
        'sun',
        'Soleil sur la pente',
        'info',
        'À l’ombre\u00a0: l’air froid descend la pente, un léger vent arrière est probable',
      );
  }

  if (Number.isFinite(hour.temp) && Number.isFinite(hour.dew)) {
    const low = hour.low || 0; // NaN when the model gives none
    const base = Math.round(cloudBase(launch.alt, hour.temp, hour.dew) / 100) * 100;
    if (hour.temp - hour.dew < 1 && low >= 50)
      add(
        'cloud',
        'Nuages',
        'bad',
        `Air saturé et ${n(low)} % de nuages bas\u00a0: le décollage est sans doute dans le nuage`,
        'Dans le nuage',
      );
    else if (low >= 60 && base - launch.alt < 300)
      add(
        'cloud',
        'Nuages',
        'ok',
        `${n(low)} % de nuages bas, base vers ${height(base)}\u00a0: juste au-dessus du décollage`,
        'Nuages bas',
      );
    else
      add(
        'cloud',
        'Nuages',
        'good',
        (hour.cloud || 0) < 10
          ? 'Ciel dégagé'
          : `Ciel couvert à ${n(hour.cloud)} %, base vers ${height(base)} (estimation)`,
      );
  }

  if (hour.rain > 0.2)
    add('rain', 'Pluie, orages', 'bad', `${hour.rain} mm de pluie ou de neige dans l’heure`, 'Pluie ou neige');
  else if (hour.cape > 1500)
    add('rain', 'Pluie, orages', 'bad', 'Air très instable\u00a0: des orages peuvent se former vite', 'Risque d’orage');
  else if (hour.cape > 600)
    add('rain', 'Pluie, orages', 'ok', 'Air instable\u00a0: averses ou orages possibles', 'Air instable');
  else if (Number.isFinite(hour.rain))
    add('rain', 'Pluie, orages', 'good', Number.isFinite(hour.cape) ? 'Sec et stable' : 'Sec');

  if (Number.isFinite(hour.temp))
    add(
      'cold',
      'Froid',
      'info',
      `${temperature(hour.temp)} au décollage${Number.isFinite(hour.zero) ? `, isotherme 0 °C à ${height(hour.zero, units(), 100)}` : ''}`,
    );

  // A steep or gentle slope is a remark on the place, the same at every hour: it does not downgrade an hour
  // (a slope too steep to launch from does).
  const counts = checks.filter((c) => !(c.key === 'slope' && c.level === 'ok'));
  const worst: Level =
    (['bad', 'ok', 'good'] as const).find((level) => counts.some((c) => c.level === level)) ?? 'unknown';
  return {
    level: worst,
    label: worst === 'good' ? 'Bon' : (counts.find((c) => c.level === worst)?.label ?? 'Pas de prévision'),
    checks,
  };
}

/** What the sky adds to a wind forecast, as Open-Meteo names it. */
export const SKY_VARS = 'temperature_2m,dew_point_2m,cloud_cover,cloud_cover_low,precipitation,cape';
export type Sky = Pick<Hour, 'temp' | 'dew' | 'cloud' | 'low' | 'rain' | 'cape'>;

/** The sky of hour `i` in a forecast asked with SKY_VARS. */
export function skyAt(hourly: Record<string, unknown[]>, i: number): Sky {
  const num = (key: string): number => {
    const v = hourly[key]?.[i];
    return typeof v === 'number' ? v : NaN;
  };
  return {
    temp: num('temperature_2m'),
    dew: num('dew_point_2m'),
    cloud: num('cloud_cover'),
    low: num('cloud_cover_low'),
    rain: num('precipitation'),
    cape: num('cape'),
  };
}

/** An hour at a take-off for the lists: the wind, or the cloud, rain or storms when they are worse. */
export function hourVerdict(hour: Wind & Sky & { h: number }, alt: number, ok = 0, nok = 0): Verdict {
  const rank: Record<Check['level'], number> = { unknown: 0, info: 0, good: 1, ok: 2, bad: 3 };
  const launch: Launch = { ok, nok, facing: null, slope: null, alt, site: true };
  let worst = windVerdict(hour, ok, nok);
  if (worst.level === 'unknown') return worst;
  for (const c of launchCheck(launch, { ...hour, time: '', up: null, zero: NaN }, null).checks)
    if ((c.key === 'cloud' || c.key === 'rain') && c.level !== 'info' && rank[c.level] > rank[worst.level])
      worst = { level: c.level, label: c.label ?? c.title };
  return worst;
}

// The station that says most about a launch: close, and at a similar altitude (100 m of height counts as
// 1 km: a valley-floor station tells little about a summit). `km` is the real distance.
export function nearestStation<S extends Located>(
  place: Located,
  stations: readonly S[],
  maxKm = 15,
): Nearest<S> | null {
  let best: Nearest<S> | null = null;
  for (const s of stations) {
    const km = haversine([place.lon, place.lat], [s.lon, s.lat]) / 1000;
    if (km > maxKm) continue;
    const score = km + Math.abs(s.alt - place.alt) / 100;
    if (!best || score < best.score) best = { station: s, km, score };
  }
  return best;
}

// A station speaks for a launch up to this score (nearestStation's): 6 km away at the same height, or 3 km
// and 300 m above or below. Further off it measures another slope's wind.
export const STATION_REACH = 6;

/** The wind verdict for a launch from both what a station there measures and what the model forecasts: the
 *  worse of the two, so that a calm reading never hides a forecast tailwind, nor a good forecast a measured one.
 *  `by` says which decided; with one missing, the other does. */
export function launchVerdict(
  measured: Wind | null,
  forecast: Wind | null,
  ok = 0,
  nok = 0,
): Verdict & { by: 'measured' | 'forecast' } {
  const rank: Record<Level, number> = { unknown: 0, good: 1, ok: 2, bad: 3 };
  const m = { ...windVerdict(measured, ok, nok), by: 'measured' as const };
  const f = { ...windVerdict(forecast, ok, nok), by: 'forecast' as const };
  return rank[f.level] > rank[m.level] ? f : m;
}

// One day of readings against a launch: the wind in a line and the hours that fly.
// `judge` rates one reading; by default on wind alone, the launch card passes the full check.
export function daySummary<T extends Wind & { h: number }>(
  hours: readonly T[],
  ok = 0,
  nok = 0,
  judge: (r: T) => Verdict = (r) => windVerdict(r, ok, nok),
): DaySummary | null {
  const rows = hours.filter((r) => Number.isFinite(r.avg));
  if (!rows.length) return null;
  let dir: Aspect | null = null;
  let most = 0;
  for (const [sector, aspect] of ASPECTS.entries()) {
    const n = rows.filter((r) => sectorOf(r.dir) === sector).length;
    if (n > most) [dir, most] = [aspect, n];
  }
  const verdicts = rows.map(judge);
  // An hour flies when every reading in it does.
  const byHour = new Map<number, boolean>();
  rows.forEach((r, i) => byHour.set(r.h, (byHour.get(r.h) ?? true) && verdicts[i]!.level === 'good'));
  const flyable: DaySummary['flyable'] = [];
  for (const h of [...byHour.keys()].sort((a, b) => a - b)) {
    if (!byHour.get(h)) continue;
    const last = flyable.at(-1);
    if (last && last[1] === h - 1) last[1] = h;
    else flyable.push([h, h]);
  }
  const tally: Record<string, number> = {};
  verdicts.forEach((v) => (tally[v.label] = (tally[v.label] ?? 0) + 1));
  const [usual] = Object.entries(tally).reduce((top, entry) => (entry[1] > top[1] ? entry : top));
  const level: Level = flyable.length ? 'good' : verdicts.some((v) => v.level === 'ok') ? 'ok' : 'bad';
  return {
    dir,
    min: Math.min(...rows.map((r) => r.avg)),
    max: Math.max(...rows.map((r) => r.avg)),
    gust: Math.max(...rows.map(gustOf)),
    flyable,
    level,
    label: flyable.length ? `Vent adapté ${flyable.map(([a, b]) => `${a}–${b + 1} h`).join(', ')}` : usual,
  };
}

/** Distance at which a take-off counts for half: six flyable hours 40 km away weigh as three next door. */
export const AROUND_HALF_KM = 40;

/**
 * How high a take-off ranks among those around: its flyable hours of the day, halved every `AROUND_HALF_KM` of
 * distance. A day that is borderline at best counts a quarter of an hour, so it stays above one that does not
 * suit at all; 0 for those, which then go by distance.
 */
export function aroundScore(day: DaySummary | null, km: number): number {
  const hours = day?.flyable.reduce((n, [a, b]) => n + b - a + 1, 0) ?? 0;
  const worth = hours || (day?.level === 'ok' ? 0.25 : 0);
  return worth * 0.5 ** (km / AROUND_HALF_KM);
}
