// Where the sun and the moon are in the sky, and how full the moon: Meeus' "Astronomical Algorithms" (2nd ed.),
// chapter 25 for the sun, 47 with its largest terms and 48 for the moon, good to a few hundredths of a degree:
// closer than sunPosition (geo.ts), which is a fifth of a degree out near the horizon. Pure, for the sun or moon
// behind a summit.
import { deg, rad } from './geo.ts';

/** Seen from a place: azimuth clockwise from north and altitude above the horizon (degrees, no refraction). */
export interface SkyPosition {
  azimuth: number;
  altitude: number;
}

export interface MoonPosition extends SkyPosition {
  /** How much of the disc is lit, 0 (new) to 1 (full). */
  lit: number;
  /** Ecliptic longitude and latitude (degrees) and distance (km), from the Earth's centre. */
  lon: number;
  lat: number;
  km: number;
}

// Days since 2000 January 1.5 (J2000), and Julian centuries. Terrestrial and universal time are taken as one:
// they are a minute apart, a thirtieth of a degree of the moon's path.
const days = (date: Date): number => date.getTime() / 86400000 + 2440587.5 - 2451545;

/** A body's place in the sky of a point on Earth, from its right ascension and declination (degrees). */
export function horizontal(ra: number, dec: number, date: Date, lat: number, lng: number): SkyPosition {
  const d = days(date);
  const t = d / 36525;
  const sidereal = 280.46061837 + 360.98564736629 * d + 0.000387933 * t * t;
  const h = rad(sidereal + lng - ra);
  const phi = rad(lat);
  const dl = rad(dec);
  const altitude = Math.asin(Math.sin(phi) * Math.sin(dl) + Math.cos(phi) * Math.cos(dl) * Math.cos(h));
  const azimuth = Math.atan2(Math.sin(h), Math.cos(h) * Math.sin(phi) - Math.tan(dl) * Math.cos(phi));
  return { azimuth: (deg(azimuth) + 540) % 360, altitude: deg(altitude) };
}

/** Right ascension and declination (degrees) of a point of the ecliptic. */
export function equatorial(lon: number, lat: number, date: Date): { ra: number; dec: number } {
  const e = rad(23.4392911 - (0.0130042 * days(date)) / 36525);
  const l = rad(lon);
  const b = rad(lat);
  return {
    ra: deg(Math.atan2(Math.sin(l) * Math.cos(e) - Math.tan(b) * Math.sin(e), Math.cos(l))),
    dec: deg(Math.asin(Math.sin(b) * Math.cos(e) + Math.cos(b) * Math.sin(e) * Math.sin(l))),
  };
}

/** The sun's ecliptic longitude (degrees) and distance (km), Meeus chapter 25's low accuracy. */
export function sunEcliptic(date: Date): { lon: number; km: number } {
  const t = days(date) / 36525;
  const m = rad(357.52911 + 35999.05029 * t);
  const c = (1.914602 - 0.004817 * t) * Math.sin(m) + 0.019993 * Math.sin(2 * m) + 0.000289 * Math.sin(3 * m);
  const e = 0.016708634 - 0.000042037 * t;
  const v = m + rad(c);
  return {
    lon: (280.46646 + 36000.76983 * t + c) % 360,
    km: (149597870.7 * 1.000001018 * (1 - e * e)) / (1 + e * Math.cos(v)),
  };
}

// Table 47.A and 47.B: multiples of D, M, M', F; the sine term of the longitude (1e-6°) and the cosine term of
// the distance (metres). Terms in M are multiplied by E for each power of M.
// prettier-ignore
const LR: readonly (readonly [number, number, number, number, number, number])[] = [
  [0, 0, 1, 0, 6288774, -20905355], [2, 0, -1, 0, 1274027, -3699111], [2, 0, 0, 0, 658314, -2955968],
  [0, 0, 2, 0, 213618, -569925], [0, 1, 0, 0, -185116, 48888], [0, 0, 0, 2, -114332, -3149],
  [2, 0, -2, 0, 58793, 246158], [2, -1, -1, 0, 57066, -152138], [2, 0, 1, 0, 53322, -170733],
  [2, -1, 0, 0, 45758, -204586], [0, 1, -1, 0, -40923, -129620], [1, 0, 0, 0, -34720, 108743],
  [0, 1, 1, 0, -30383, 104755], [2, 0, 0, -2, 15327, 10321], [0, 0, 1, 2, -12528, 0],
  [0, 0, 1, -2, 10980, 79661], [4, 0, -1, 0, 10675, -34782], [0, 0, 3, 0, 10034, -23210],
  [4, 0, -2, 0, 8548, -21636], [2, 1, -1, 0, -7888, 24208], [2, 1, 0, 0, -6766, 30824],
  [1, 0, -1, 0, -5163, -8379], [1, 1, 0, 0, 4987, -16675], [2, -1, 1, 0, 4036, -12831],
  [2, 0, 2, 0, 3994, -10445], [4, 0, 0, 0, 3861, -11650], [2, 0, -3, 0, 3665, 14403],
  [0, 1, -2, 0, -2689, -7003], [2, 0, -1, 2, -2602, 0], [2, -1, -2, 0, 2390, 10056],
  [1, 0, 1, 0, -2348, 6322], [2, -2, 0, 0, 2236, -9884],
];
// Table 47.B: the latitude's sine terms (1e-6°).
// prettier-ignore
const B: readonly (readonly [number, number, number, number, number])[] = [
  [0, 0, 0, 1, 5128122], [0, 0, 1, 1, 280602], [0, 0, 1, -1, 277693], [2, 0, 0, -1, 173237],
  [2, 0, -1, 1, 55413], [2, 0, -1, -1, 46271], [2, 0, 0, 1, 32573], [0, 0, 2, 1, 17198],
  [2, 0, 1, -1, 9266], [0, 0, 2, -1, 8822], [2, -1, 0, -1, 8216], [2, 0, -2, -1, 4324],
  [2, 0, 1, 1, 4200], [2, 1, 0, -1, -3359], [2, -1, -1, 1, 2463], [2, -1, 0, 1, 2211],
  [2, -1, -1, -1, 2065], [0, 1, -1, -1, -1870], [4, 0, -1, -1, 1828], [0, 1, 0, 1, -1794],
];

/** The moon from the Earth's centre: ecliptic longitude and latitude (degrees) and distance (km). */
export function moonEcliptic(date: Date): { lon: number; lat: number; km: number } {
  const t = days(date) / 36525;
  const lp = 218.3164477 + 481267.88123421 * t - 0.0015786 * t * t;
  const d = 297.8501921 + 445267.1114034 * t - 0.0018819 * t * t;
  const m = 357.5291092 + 35999.0502909 * t - 0.0001536 * t * t;
  const mp = 134.9633964 + 477198.8675055 * t + 0.0087414 * t * t;
  const f = 93.272095 + 483202.0175233 * t - 0.0036539 * t * t;
  const e = 1 - 0.002516 * t - 0.0000074 * t * t;
  const arg = (a: number, b: number, c: number, g: number): number => rad(a * d + b * m + c * mp + g * f);
  let sl = 0;
  let sr = 0;
  let sb = 0;
  for (const [a, b, c, g, l, r] of LR) {
    const k = e ** Math.abs(b);
    sl += l * k * Math.sin(arg(a, b, c, g));
    sr += r * k * Math.cos(arg(a, b, c, g));
  }
  for (const [a, b, c, g, s] of B) sb += s * e ** Math.abs(b) * Math.sin(arg(a, b, c, g));
  const a1 = rad(119.75 + 131.849 * t);
  const a2 = rad(53.09 + 479264.29 * t);
  const a3 = rad(313.45 + 481266.484 * t);
  sl += 3958 * Math.sin(a1) + 1962 * Math.sin(rad(lp - f)) + 318 * Math.sin(a2);
  sb +=
    -2235 * Math.sin(rad(lp)) +
    382 * Math.sin(a3) +
    175 * Math.sin(a1 - rad(f)) +
    175 * Math.sin(a1 + rad(f)) +
    127 * Math.sin(rad(lp - mp)) -
    115 * Math.sin(rad(lp + mp));
  return { lon: (((lp + sl / 1e6) % 360) + 360) % 360, lat: sb / 1e6, km: 385000.56 + sr / 1000 };
}

/** The sun seen from a point on Earth. */
export function sunSky(date: Date, lat: number, lng: number): SkyPosition {
  const { ra, dec } = equatorial(sunEcliptic(date).lon, 0, date);
  return horizontal(ra, dec, date, lat, lng);
}

/** The moon seen from a point on Earth: its altitude is the one seen from there, the parallax taken off
 *  (nearly a degree near the horizon). */
export function moonPosition(date: Date, lat: number, lng: number): MoonPosition {
  const moon = moonEcliptic(date);
  const { ra, dec } = equatorial(moon.lon, moon.lat, date);
  const sky = horizontal(ra, dec, date, lat, lng);
  const parallax = Math.asin(6378.14 / moon.km);
  const sun = sunEcliptic(date);
  // Chapter 48: the phase angle from the elongation.
  const psi = Math.acos(Math.cos(rad(moon.lat)) * Math.cos(rad(moon.lon - sun.lon)));
  const i = Math.atan2(sun.km * Math.sin(psi), moon.km - sun.km * Math.cos(psi));
  return {
    ...moon,
    azimuth: sky.azimuth,
    altitude: sky.altitude - deg(parallax * Math.cos(rad(sky.altitude))),
    lit: (1 + Math.cos(i)) / 2,
  };
}
