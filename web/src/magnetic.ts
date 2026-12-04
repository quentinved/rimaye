// Where a compass points: the magnetic declination from the World Magnetic Model 2025 (NOAA NCEI and the British
// Geological Survey, public domain), valid 2025.0 to 2030.0. Pure, for the bearings on a place's page.
import { deg, rad } from './geo.ts';

const EPOCH = 2025.0;
// g, h (nT) and their yearly change for each degree n = 1..12 and order m = 0..n, in that order (WMM2025.COF).
// prettier-ignore
const COF = [
  -29351.8, 0, 12, 0,
  -1410.8, 4545.4, 9.7, -21.5,
  -2556.6, 0, -11.6, 0,
  2951.1, -3133.6, -5.2, -27.7,
  1649.3, -815.1, -8, -12.1,
  1361, 0, -1.3, 0,
  -2404.1, -56.6, -4.2, 4,
  1243.8, 237.5, 0.4, -0.3,
  453.6, -549.5, -15.6, -4.1,
  895, 0, -1.6, 0,
  799.5, 278.6, -2.4, -1.1,
  55.7, -133.9, -6, 4.1,
  -281.1, 212, 5.6, 1.6,
  12.1, -375.6, -7, -4.4,
  -233.2, 0, 0.6, 0,
  368.9, 45.4, 1.4, -0.5,
  187.2, 220.2, 0, 2.2,
  -138.7, -122.9, 0.6, 0.4,
  -142, 43, 2.2, 1.7,
  20.9, 106.1, 0.9, 1.9,
  64.4, 0, -0.2, 0,
  63.8, -18.4, -0.4, 0.3,
  76.9, 16.8, 0.9, -1.6,
  -115.7, 48.8, 1.2, -0.4,
  -40.9, -59.8, -0.9, 0.9,
  14.9, 10.9, 0.3, 0.7,
  -60.7, 72.7, 0.9, 0.9,
  79.5, 0, 0, 0,
  -77, -48.9, -0.1, 0.6,
  -8.8, -14.4, -0.1, 0.5,
  59.3, -1, 0.5, -0.8,
  15.8, 23.4, -0.1, 0,
  2.5, -7.4, -0.8, -1,
  -11.1, -25.1, -0.8, 0.6,
  14.2, -2.3, 0.8, -0.2,
  23.2, 0, -0.1, 0,
  10.8, 7.1, 0.2, -0.2,
  -17.5, -12.6, 0, 0.5,
  2, 11.4, 0.5, -0.4,
  -21.7, -9.7, -0.1, 0.4,
  16.9, 12.7, 0.3, -0.5,
  15, 0.7, 0.2, -0.6,
  -16.8, -5.2, 0, 0.3,
  0.9, 3.9, 0.2, 0.2,
  4.6, 0, 0, 0,
  7.8, -24.8, -0.1, -0.3,
  3, 12.2, 0.1, 0.3,
  -0.2, 8.3, 0.3, -0.3,
  -2.5, -3.3, -0.3, 0.3,
  -13.1, -5.2, 0, 0.2,
  2.4, 7.2, 0.3, -0.1,
  8.6, -0.6, -0.1, -0.2,
  -8.7, 0.8, 0.1, 0.4,
  -12.9, 10, -0.1, 0.1,
  -1.3, 0, 0.1, 0,
  -6.4, 3.3, 0, 0,
  0.2, 0, 0.1, 0,
  2, 2.4, 0.1, -0.2,
  -1, 5.3, 0, 0.1,
  -0.6, -9.1, -0.3, -0.1,
  -0.9, 0.4, 0, 0.1,
  1.5, -4.2, -0.1, 0,
  0.9, -3.8, -0.1, -0.1,
  -2.7, 0.9, 0, 0.2,
  -3.9, -9.1, 0, 0,
  2.9, 0, 0, 0,
  -1.5, 0, 0, 0,
  -2.5, 2.9, 0, 0.1,
  2.4, -0.6, 0, 0,
  -0.6, 0.2, 0, 0.1,
  -0.1, 0.5, -0.1, 0,
  -0.6, -0.3, 0, 0,
  -0.1, -1.2, 0, 0.1,
  1.1, -1.7, -0.1, 0,
  -1, -2.9, -0.1, 0,
  -0.2, -1.8, -0.1, 0,
  2.6, -2.3, -0.1, 0,
  -2, 0, 0, 0,
  -0.2, -1.3, 0, 0,
  0.3, 0.7, 0, 0,
  1.2, 1, 0, -0.1,
  -1.3, -1.4, 0, 0.1,
  0.6, 0, 0, 0,
  0.6, 0.6, 0.1, 0,
  0.5, -0.1, 0, 0,
  -0.1, 0.8, 0, 0,
  -0.4, 0.1, 0, 0,
  -0.2, -1, -0.1, 0,
  -1.3, 0.1, 0, 0,
  -0.7, 0.2, -0.1, -0.1,
];
const MAX = 12;

// The Schmidt semi-normalisation factor of each (n, m).
const SCHMIDT: number[][] = [];
for (let n = 0; n <= MAX; n++) {
  SCHMIDT[n] = [];
  for (let m = 0; m <= n; m++)
    SCHMIDT[n]![m] =
      n === 0
        ? 1
        : m === 0
          ? (SCHMIDT[n - 1]![0]! * (2 * n - 1)) / n
          : SCHMIDT[n]![m - 1]! * Math.sqrt(((n - m + 1) * (m === 1 ? 2 : 1)) / (n + m));
}

/** The year as a decimal, as the model's time runs: 2025.5 is the start of July 2025. */
export function decimalYear(date: Date): number {
  const y = date.getUTCFullYear();
  const start = Date.UTC(y, 0, 1);
  return y + (date.getTime() - start) / (Date.UTC(y + 1, 0, 1) - start);
}

/** Degrees between true north and the compass's north at a point (east positive), `km` above the ellipsoid, at a
 *  decimal year (see decimalYear). */
export function declination(lat: number, lon: number, year: number, km = 0): number {
  // Geodetic latitude to geocentric, WGS84.
  const a = 6378.137;
  const e2 = (1 / 298.257223563) * (2 - 1 / 298.257223563);
  const phi = rad(lat);
  const rc = a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
  const p = (rc + km) * Math.cos(phi);
  const z = (rc * (1 - e2) + km) * Math.sin(phi);
  const r = Math.hypot(p, z);
  const psi = Math.asin(z / r) - phi;
  // Gauss-normalised Legendre functions of the colatitude and their derivatives.
  const ct = z / r;
  const st = p / r;
  const P: number[][] = [[1]];
  const dP: number[][] = [[0]];
  for (let n = 1; n <= MAX; n++) {
    P[n] = [];
    dP[n] = [];
    for (let m = 0; m <= n; m++) {
      if (m === n) {
        P[n]![m] = st * P[n - 1]![m - 1]!;
        dP[n]![m] = st * dP[n - 1]![m - 1]! + ct * P[n - 1]![m - 1]!;
      } else {
        const k = n > 1 ? ((n - 1) ** 2 - m * m) / ((2 * n - 1) * (2 * n - 3)) : 0;
        P[n]![m] = ct * P[n - 1]![m]! - k * (P[n - 2]?.[m] ?? 0);
        dP[n]![m] = ct * dP[n - 1]![m]! - st * P[n - 1]![m]! - k * (dP[n - 2]?.[m] ?? 0);
      }
    }
  }
  const dt = year - EPOCH;
  const lam = rad(lon);
  let x = 0;
  let y = 0;
  let z2 = 0;
  let i = 0;
  for (let n = 1; n <= MAX; n++) {
    const ar = (6371.2 / r) ** (n + 2);
    for (let m = 0; m <= n; m++, i += 4) {
      const s = SCHMIDT[n]![m]!;
      const g = (COF[i]! + dt * COF[i + 2]!) * s;
      const h = (COF[i + 1]! + dt * COF[i + 3]!) * s;
      const cos = Math.cos(m * lam);
      const sin = Math.sin(m * lam);
      x += ar * (g * cos + h * sin) * dP[n]![m]!;
      y += ar * m * (g * sin - h * cos) * P[n]![m]!;
      z2 -= ar * (n + 1) * (g * cos + h * sin) * P[n]![m]!;
    }
  }
  // At the poles the east component's division by sin(colatitude) is taken as its limit.
  y /= st || 1e-12;
  // Back from geocentric to geodetic north.
  const north = x * Math.cos(psi) - z2 * Math.sin(psi);
  return deg(Math.atan2(y, north));
}
