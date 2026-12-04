import { test } from 'node:test';
import assert from 'node:assert/strict';
import { equatorial, horizontal, moonEcliptic, moonPosition, sunSky } from '../web/src/sky.ts';

const near = (a: number, b: number, tol: number, what: string): void =>
  assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not within ${tol} of ${b}`);

// Meeus, Astronomical Algorithms, example 47.a: 1992 April 12 at 0h.
const MEEUS = new Date(Date.UTC(1992, 3, 12));

test('the moon is where Meeus’ worked example puts it', () => {
  const m = moonEcliptic(MEEUS);
  near(m.lon, 133.162655, 0.02, 'longitude');
  near(m.lat, -3.229126, 0.01, 'latitude');
  near(m.km, 368409.7, 30, 'distance');
  const { ra, dec } = equatorial(m.lon, m.lat, MEEUS);
  near(ra, 134.68847, 0.03, 'right ascension');
  near(dec, 13.768368, 0.02, 'declination');
});

test('the lit part of the disc follows the phases', () => {
  near(moonPosition(MEEUS, 0, 0).lit, 0.6786, 0.005, 'Meeus example 48.a');
  assert.ok(moonPosition(new Date('2024-12-15T09:02Z'), 46, 7).lit > 0.995, 'full moon');
  assert.ok(moonPosition(new Date('2024-12-30T22:27Z'), 46, 7).lit < 0.005, 'new moon');
});

// Seen from Chamonix (45.92 N, 6.87 E), without refraction, as PyEphem 4.2 (the VSOP87 and ELP theories) gives it.
const EPHEM: [iso: string, sunAz: number, sunAlt: number, moonAz: number, moonAlt: number, lit: number][] = [
  ['2026-12-03T08:00Z', 133.74, 7.989, 198.106, 36.03, 0.2874],
  ['2026-06-21T12:00Z', 195.165, 66.925, 98.469, 7.249, 0.4604],
  ['2026-03-20T17:30Z', 268.255, 1.75, 262.914, 22.543, 0.038],
];

test('the sun and the moon stand where a full ephemeris puts them', () => {
  for (const [iso, sunAz, sunAlt, moonAz, moonAlt, lit] of EPHEM) {
    const date = new Date(iso);
    const sun = sunSky(date, 45.92, 6.87);
    near(sun.azimuth, sunAz, 0.03, `sun azimuth ${iso}`);
    near(sun.altitude, sunAlt, 0.03, `sun altitude ${iso}`);
    const moon = moonPosition(date, 45.92, 6.87);
    near(moon.azimuth, moonAz, 0.05, `moon azimuth ${iso}`);
    near(moon.altitude, moonAlt, 0.05, `moon altitude ${iso}`);
    near(moon.lit, lit, 0.005, `moon lit ${iso}`);
  }
});

test('the moon seen from the ground sits lower than from the Earth’s centre', () => {
  const date = new Date('2026-12-24T17:00Z');
  const m = moonPosition(date, 45.92, 6.87);
  near(m.azimuth, 59.079, 0.05, 'azimuth');
  near(m.altitude, 5.817, 0.05, 'altitude');
  const { ra, dec } = equatorial(m.lon, m.lat, date);
  const centre = horizontal(ra, dec, date, 45.92, 6.87);
  const drop = centre.altitude - m.altitude;
  assert.ok(drop > 0.8 && drop < 1.1, String(drop));
});
